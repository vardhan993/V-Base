// CRM Enrich: CSV preview, validation, duplicate detection, field-level
// enrichment, credit reservation/refund, result export and optional CRM save.
// Only authorised data is used: workspace CRM records, public prospect fields
// and prospect fields this workspace already unlocked. No external provider is
// contacted, and no credit is kept for a field that was not enriched.

import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv, Caller, OrgDoc, WalletDoc } from "../lib/types";
import { ApiError, nowIso } from "../lib/http";
import {
  commit,
  createWrite,
  FsError,
  getDoc,
  getDocs,
  listCollection,
  runQuery,
  updateWrite,
  type Write,
} from "../lib/firebase";
import { requireOrg } from "../lib/auth";
import { bumpStats, rateLimit, requireModule, requirePermission, writeAudit } from "../lib/access";
import { ENRICH_FIELDS, enrichPriceFor, getConfig, type EnrichField, type PlatformConfig } from "../lib/config";
import {
  ENRICH_FIELD_LABELS,
  INPUT_FIELDS,
  INPUT_FIELD_LABELS,
  buildExistingIndex,
  enrichRecord,
  existingDuplicateReason,
  guessMapping,
  normalizeRows,
  recordDuplicateKeys,
  targetPresent,
  validateInput,
  type EnrichContext,
  type InputField,
  type InputRecord,
} from "../lib/enrich";
import { assertIdempotencyKey } from "../lib/credits";
import { unlockedFieldsOf } from "../lib/prospects";
import { collectCollection, financialTxWrite } from "../lib/referral";
import { phoneKey, tokenize } from "../lib/mask";
import { dispatchWebhookEvent } from "../lib/webhooks";

const app = new Hono<AppEnv>();

const EnrichFieldSchema = z.enum(ENRICH_FIELDS as [EnrichField, ...EnrichField[]]);

const MappingSchema = z.record(z.string().max(120)).optional();

const PreviewSchema = z.object({
  rows: z.array(z.record(z.unknown())).min(1).max(200),
  headers: z.array(z.string().max(200)).optional(),
  mapping: MappingSchema,
});
const ProcessSchema = z.object({
  rows: z.array(z.record(z.unknown())).min(1).max(100),
  mapping: MappingSchema,
  selectedFields: z.array(EnrichFieldSchema).min(1),
  overwrite: z.boolean().optional().default(false),
  saveToCrm: z.boolean().optional().default(false),
  idempotencyKey: z.string().min(8).max(100).optional(),
});

function sanitizeMapping(input: Record<string, string> | undefined, headers: string[]): Partial<Record<InputField, string>> {
  const out: Partial<Record<InputField, string>> = {};
  if (!input) return out;
  for (const field of INPUT_FIELDS) {
    const source = input[field];
    if (source && headers.includes(source)) out[field] = source;
  }
  return out;
}

function headersOf(rows: Array<Record<string, unknown>>, provided?: string[]): string[] {
  if (provided && provided.length > 0) return Array.from(new Set(provided));
  const set: string[] = [];
  for (const row of rows) {
    for (const key of Object.keys(row)) if (!set.includes(key)) set.push(key);
  }
  return set;
}

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

function inFilter(field: string, values: string[]) {
  return {
    fieldFilter: {
      field: { fieldPath: field },
      op: "IN",
      value: { arrayValue: { values: values.map((v) => ({ stringValue: v })) } },
    },
  };
}

async function loadContext(
  env: AppEnv["Bindings"],
  orgId: string,
  records: InputRecord[],
  contacts: EnrichContext["contacts"],
  leads: EnrichContext["leads"],
  companies: EnrichContext["companies"]
): Promise<EnrichContext> {
  const domains = Array.from(
    new Set(
      records
        .map((r) => r.domain || (r.website || "").replace(/^https?:\/\//i, "").replace(/^www\./i, "").split("/")[0] || (r.email.split("@")[1] || ""))
        .map((d) => d.trim().toLowerCase())
        .filter(Boolean)
    )
  ).slice(0, 80);
  const companyNames = Array.from(new Set(records.map((r) => r.company.trim()).filter(Boolean))).slice(0, 80);

  const prospectsById = new Map<string, Record<string, unknown> & { id: string }>();
  const runIn = async (field: string, values: string[]) => {
    for (const valuesChunk of chunk(values, 10)) {
      try {
        const rows = await runQuery<Record<string, unknown>>(env, {
          from: [{ collectionId: "prospects" }],
          where: inFilter(field, valuesChunk),
          limit: 50,
        });
        for (const row of rows) {
          prospectsById.set(row.id, { ...row.data, id: row.id });
        }
      } catch {
        // Missing index or unsupported filter: continue with other sources.
      }
    }
  };
  if (domains.length) await runIn("domain", domains);
  if (companyNames.length) await runIn("company", companyNames);

  const prospects = [...prospectsById.values()].slice(0, 200);
  const unlockPaths = prospects.map((p) => `orgs/${orgId}/unlocks/${p.id}`);
  const unlockDocs = await getDocs(env, unlockPaths);
  const unlockedIds: Array<{ id: string; fields: Record<string, unknown> }> = [];
  unlockDocs.forEach((doc, i) => {
    if (!doc) return;
    const fieldsMap: Record<string, boolean> = {};
    const released = unlockedFieldsOf(doc.data);
    for (const f of released) fieldsMap[f] = true;
    unlockedIds.push({ id: prospects[i].id, fields: fieldsMap });
  });
  const privateDocs = await getDocs(
    env,
    unlockedIds.map((u) => `prospect_private/${u.id}`)
  );
  const unlocked: EnrichContext["unlocked"] = [];
  privateDocs.forEach((doc, i) => {
    if (!doc) return;
    unlocked.push({ prospectId: unlockedIds[i].id, fields: unlockedIds[i].fields, privateData: doc.data });
  });
  // Also allow matching by workspace-unlocked prospects outside this CSV's domains.
  try {
    const unlocks = await listCollection(env, `orgs/${orgId}/unlocks`, 200);
    const extra = unlocks.docs
      .map((d) => ({ id: d.name.split("/").pop() || "", data: d.data }))
      .filter((u) => u.id && !unlocked.some((x) => x.prospectId === u.id));
    if (extra.length) {
      const extraPrivate = await getDocs(env, extra.map((u) => `prospect_private/${u.id}`));
      extraPrivate.forEach((doc, i) => {
        if (!doc) return;
        const fieldsMap: Record<string, boolean> = {};
        for (const f of unlockedFieldsOf(extra[i].data)) fieldsMap[f] = true;
        unlocked.push({ prospectId: extra[i].id, fields: fieldsMap, privateData: doc.data });
      });
    }
  } catch {
    // ignore extra unlocked lookup failures
  }

  return { contacts, leads, companies, prospects, unlocked };
}

function priceMap(config: PlatformConfig, caller: Caller): Record<EnrichField, number> {
  const out = {} as Record<EnrichField, number>;
  for (const f of ENRICH_FIELDS) out[f] = caller.unlimitedCredits ? 0 : enrichPriceFor(config, f);
  return out;
}

function providersInfo() {
  return {
    enrichmentProvider: "internal_only",
    emailVerification: "format_and_dns_only",
    phoneVerification: "format_only",
    note: "No paid enrichment or verification provider is configured. Enrichment uses workspace CRM records, V-Base public company fields and fields this workspace already unlocked. Format checks are not mailbox or phone-activity verification.",
  };
}

app.get("/enrich/config", async (c) => {
  const caller = await requireOrg(c);
  requirePermission(caller, "crm.read");
  const config = await getConfig(c.env);
  return c.json({
    fields: ENRICH_FIELDS.map((f) => ({ key: f, label: ENRICH_FIELD_LABELS[f], price: caller.unlimitedCredits ? 0 : enrichPriceFor(config, f) })),
    inputFields: INPUT_FIELDS.map((f) => ({ key: f, label: INPUT_FIELD_LABELS[f] })),
    fieldPrices: priceMap(config, caller),
    verificationPolicy: config.enrichment.verificationPolicy,
    providers: providersInfo(),
    limits: { previewRows: 200, processRows: 100 },
  });
});

app.post("/enrich/preview", async (c) => {
  const caller = await requireOrg(c);
  requirePermission(caller, "crm.write");
  await requireModule(c.env, "crm");
  rateLimit(`enrich-preview:${caller.uid}`, 30, 60_000);
  const body = PreviewSchema.parse(await c.req.json().catch(() => ({})));
  const headers = headersOf(body.rows, body.headers);
  const mapping = body.mapping && Object.keys(body.mapping).length > 0 ? sanitizeMapping(body.mapping, headers) : guessMapping(headers);
  const records = normalizeRows(body.rows, mapping);
  if (records.length === 0) throw new ApiError(400, "ROWS_REQUIRED", "Upload at least one data row.");
  const [index, config] = await Promise.all([
    Promise.all([
      collectCollection(c.env, `orgs/${caller.orgId}/contacts`, 500),
      collectCollection(c.env, `orgs/${caller.orgId}/leads`, 500),
      collectCollection(c.env, `orgs/${caller.orgId}/companies`, 500),
    ]).then(([contacts, leads, companies]) => buildExistingIndex(contacts, leads, companies)),
    getConfig(c.env),
  ]);
  const seen = new Set<string>();
  const missingByField: Record<string, number> = Object.fromEntries(ENRICH_FIELDS.map((f) => [f, 0]));
  const costsByField: Record<string, number> = Object.fromEntries(ENRICH_FIELDS.map((f) => [f, 0]));
  let invalid = 0;
  let duplicatesInFile = 0;
  let duplicatesExisting = 0;
  const previewRows: Array<Record<string, unknown>> = [];
  for (let i = 0; i < records.length; i++) {
    const record = records[i];
    const validation = validateInput(record);
    const keys = recordDuplicateKeys(record);
    const isDupFile = keys.some((k) => seen.has(k));
    keys.forEach((k) => seen.add(k));
    const existingReason = existingDuplicateReason(record, index);
    const duplicateExisting = Boolean(existingReason);
    if (!validation.valid) invalid += 1;
    if (isDupFile) duplicatesInFile += 1;
    if (duplicateExisting) duplicatesExisting += 1;
    const missingFields = ENRICH_FIELDS.filter((f) => !targetPresent(record, f));
    if (validation.valid && !isDupFile && !duplicateExisting) {
      for (const f of missingFields) {
        missingByField[f] += 1;
        costsByField[f] += caller.unlimitedCredits ? 0 : enrichPriceFor(config, f);
      }
    }
    // Only the first 50 rows are returned, but every row is counted in the summary.
    if (i < 50) {
      previewRows.push({
        index: i,
        input: record,
        valid: validation.valid,
        errors: validation.errors,
        duplicateInFile: isDupFile,
        duplicateExisting,
        duplicateReason: existingReason,
        missingFields,
      });
    }
  }
  return c.json({
    headers,
    mapping,
    inputFields: INPUT_FIELDS.map((f) => ({ key: f, label: INPUT_FIELD_LABELS[f] })),
    fields: ENRICH_FIELDS.map((f) => ({ key: f, label: ENRICH_FIELD_LABELS[f], price: caller.unlimitedCredits ? 0 : enrichPriceFor(config, f) })),
    fieldPrices: priceMap(config, caller),
    rows: previewRows,
    summary: {
      total: records.length,
      valid: records.length - invalid,
      invalid,
      duplicatesInFile,
      duplicatesExisting,
      missingByField,
      costsByField,
    },
    verificationPolicy: config.enrichment.verificationPolicy,
    providers: providersInfo(),
  });
});

interface ProcessResult {
  index: number;
  status: "enriched" | "completed_no_charge" | "skipped_duplicate" | "failed";
  input: InputRecord;
  enriched: Record<string, unknown>;
  fields: Record<string, unknown>;
  credits: number;
  errors: string[];
  duplicateReason?: string;
}

function emptyFieldResults(selectedFields: EnrichField[]) {
  const out: Record<string, unknown> = {};
  for (const f of selectedFields) {
    out[f] = { field: f, label: ENRICH_FIELD_LABELS[f], status: "not_found", value: "", source: "none", verification: "none", chargeable: false, note: "Not processed." };
  }
  return out;
}

function buildEnrichedRow(input: InputRecord, fieldResults: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {
    firstName: input.firstName,
    lastName: input.lastName,
    fullName: input.fullName,
    company: input.company,
    website: input.website || (input.domain ? `https://${input.domain}` : ""),
    domain: input.domain,
    jobTitle: input.jobTitle,
    linkedinUrl: input.linkedinUrl,
    email: input.email,
    phone: input.phone,
    country: input.country,
    city: input.city,
    industry: input.industry,
    location: "",
    companySize: "",
  };
  const target: Record<string, string> = {
    email: "email",
    phone: "phone",
    linkedin: "linkedinUrl",
    website: "website",
    company: "company",
    jobTitle: "jobTitle",
    location: "location",
    industry: "industry",
    companySize: "companySize",
  };
  for (const [field, raw] of Object.entries(fieldResults)) {
    const result = raw as { status?: string; value?: string };
    if ((result.status === "enriched" || result.status === "already_present") && result.value) {
      const key = target[field];
      if (key) out[key] = result.value;
      if (field === "website") {
        const domain = result.value.replace(/^https?:\/\//i, "").replace(/^www\./i, "").split("/")[0];
        if (domain) out.domain = domain;
      }
    }
  }
  if (!out.website && out.domain) out.website = `https://${String(out.domain)}`;
  return out;
}

function isRetryableFs(err: unknown): boolean {
  return err instanceof FsError && (err.status === 409 || err.status === 400 || err.status === 412 || err.code === "ABORTED" || err.code === "FAILED_PRECONDITION");
}

async function placeReservation(
  env: AppEnv["Bindings"],
  caller: Caller & { orgId: string; org: NonNullable<Caller["org"]> },
  key: string,
  reserve: number,
  jobBase: Record<string, unknown>
): Promise<{ balanceBefore: number; balanceAfter: number }> {
  const orgId = caller.orgId;
  const jobPath = `orgs/${orgId}/enrich_jobs/${key}`;
  for (let attempt = 0; attempt < 5; attempt++) {
    const walletDoc = await getDoc(env, `orgs/${orgId}/wallet/current`);
    const orgDoc = await getDoc(env, `orgs/${orgId}`);
    if (!orgDoc) throw new ApiError(404, "NO_WORKSPACE", "Workspace not found.");
    const orgData = orgDoc.data as unknown as OrgDoc;
    const wallet: WalletDoc = (walletDoc?.data as unknown as WalletDoc) || {
      balance: orgData.creditBalance || 0,
      purchased: 0,
      consumed: 0,
      promotional: 0,
      granted: 0,
      updatedAt: nowIso(),
    };
    const balanceBefore = Number(wallet.balance) || 0;
    if (balanceBefore < reserve) {
      throw new ApiError(402, "INSUFFICIENT_CREDITS", "Not enough credits for the estimated enrichment cost.", {
        required: reserve,
        balance: balanceBefore,
      });
    }
    const now = nowIso();
    const balanceAfter = balanceBefore - reserve;
    const job = {
      ...jobBase,
      jobId: key,
      status: "processing",
      walletBalanceBefore: balanceBefore,
      creditsReserved: reserve,
      creditsCharged: 0,
      creditsRefunded: 0,
      balanceAfterReserve: balanceAfter,
      createdAt: now,
      updatedAt: now,
      createdBy: caller.uid,
      createdByEmail: caller.email,
    };
    const writes: Write[] = [];
    if (reserve > 0) {
      const nextWallet = {
        balance: balanceAfter,
        purchased: wallet.purchased || 0,
        consumed: wallet.consumed || 0,
        promotional: wallet.promotional || 0,
        granted: wallet.granted || 0,
        updatedAt: now,
      };
      writes.push(
        walletDoc
          ? updateWrite(env, `orgs/${orgId}/wallet/current`, nextWallet, { updateTime: walletDoc.updateTime })
          : createWrite(env, `orgs/${orgId}/wallet/current`, nextWallet)
      );
      writes.push(updateWrite(env, `orgs/${orgId}`, { creditBalance: balanceAfter, updatedAt: now }, { updateTime: orgDoc.updateTime }));
      writes.push(
        createWrite(env, `orgs/${orgId}/credit_ledger/${key}:reserve`, {
          orgId,
          userId: caller.uid,
          prospectId: "",
          credits: reserve,
          previousBalance: balanceBefore,
          newBalance: balanceAfter,
          type: "enrichment_reserve",
          reference: key,
          reason: `Enrichment credit reservation for job ${key}`,
          createdAt: now,
        })
      );
    } else {
      writes.push(updateWrite(env, `orgs/${orgId}`, { updatedAt: now }, { updateTime: orgDoc.updateTime }));
    }
    writes.push(createWrite(env, jobPath, job));
    try {
      await commit(env, writes);
      return { balanceBefore, balanceAfter };
    } catch (err) {
      if (isRetryableFs(err)) continue;
      throw err;
    }
  }
  throw new ApiError(409, "ENRICH_RETRY", "The enrichment job hit concurrent wallet activity. Try again.");
}

async function refundOnFailure(env: AppEnv["Bindings"], orgId: string, caller: Caller, key: string, reserve: number, reason: string): Promise<void> {
  if (reserve <= 0) return;
  for (let attempt = 0; attempt < 3; attempt++) {
    const walletDoc = await getDoc(env, `orgs/${orgId}/wallet/current`);
    const orgDoc = await getDoc(env, `orgs/${orgId}`);
    if (!orgDoc) return;
    const orgData = orgDoc.data as unknown as OrgDoc;
    const wallet: WalletDoc = (walletDoc?.data as unknown as WalletDoc) || {
      balance: orgData.creditBalance || 0,
      purchased: 0,
      consumed: 0,
      promotional: 0,
      granted: 0,
      updatedAt: nowIso(),
    };
    const now = nowIso();
    const nextBalance = (Number(wallet.balance) || 0) + reserve;
    const writes: Write[] = [
      walletDoc
        ? updateWrite(env, `orgs/${orgId}/wallet/current`, { ...wallet, balance: nextBalance, updatedAt: now }, { updateTime: walletDoc.updateTime })
        : createWrite(env, `orgs/${orgId}/wallet/current`, { balance: nextBalance, purchased: 0, consumed: 0, promotional: 0, granted: 0, updatedAt: now }),
      updateWrite(env, `orgs/${orgId}`, { creditBalance: nextBalance, updatedAt: now }, { updateTime: orgDoc.updateTime }),
      createWrite(env, `orgs/${orgId}/credit_ledger/${key}:refund`, {
        orgId,
        userId: caller.uid,
        prospectId: "",
        credits: reserve,
        previousBalance: wallet.balance,
        newBalance: nextBalance,
        type: "refund",
        reference: key,
        reason,
        createdAt: now,
      }),
    ];
    try {
      await commit(env, writes);
      return;
    } catch (err) {
      if (isRetryableFs(err)) continue;
      return;
    }
  }
}

app.post("/enrich/process", async (c) => {
  const env = c.env;
  const caller = await requireOrg(c);
  requirePermission(caller, "crm.write");
  await requireModule(c.env, "crm");
  rateLimit(`enrich-process:${caller.uid}`, 8, 60_000);
  const body = ProcessSchema.parse(await c.req.json().catch(() => ({})));
  const key = assertIdempotencyKey(c.req.header("Idempotency-Key") || body.idempotencyKey);
  const orgId = caller.orgId;

  const existingJob = await getDoc(c.env, `orgs/${orgId}/enrich_jobs/${key}`);
  if (existingJob) return c.json({ ok: true, replay: true, job: { ...existingJob.data, jobId: key } });

  const headers = headersOf(body.rows);
  const mapping = body.mapping && Object.keys(body.mapping).length > 0 ? sanitizeMapping(body.mapping, headers) : guessMapping(headers);
  const records = normalizeRows(body.rows, mapping);
  const selectedFields = Array.from(new Set(body.selectedFields));
  const config = await getConfig(c.env);
  const prices = priceMap(config, caller);
  const [contacts, leads, companies] = await Promise.all([
    collectCollection(c.env, `orgs/${orgId}/contacts`, 500),
    collectCollection(c.env, `orgs/${orgId}/leads`, 500),
    collectCollection(c.env, `orgs/${orgId}/companies`, 500),
  ]);
  const index = buildExistingIndex(contacts, leads, companies);
  const ctx = await loadContext(c.env, orgId, records, contacts, leads, companies);

  // Decide duplicates up front so no credits are reserved for skipped rows.
  const seen = new Set<string>();
  const duplicateFlags: Array<{ duplicateInFile: boolean; duplicateReason: string }> = records.map((record) => {
    const keys = recordDuplicateKeys(record);
    const dupFile = keys.some((k) => seen.has(k));
    keys.forEach((k) => seen.add(k));
    return { duplicateInFile: dupFile, duplicateReason: dupFile ? "duplicate row in this CSV" : existingDuplicateReason(record, index) };
  });

  let reserve = 0;
  records.forEach((record, i) => {
    const validation = validateInput(record);
    if (!validation.valid) return;
    if (duplicateFlags[i].duplicateInFile || duplicateFlags[i].duplicateReason) return;
    for (const f of selectedFields) {
      if (!targetPresent(record, f) || body.overwrite) reserve += prices[f] || 0;
    }
  });

  const jobBase = {
    source: "csv",
    totalRows: records.length,
    selectedFields,
    overwrite: body.overwrite,
    saveToCrm: body.saveToCrm,
    mapping,
    verificationPolicy: config.enrichment.verificationPolicy,
    providers: providersInfo(),
  };
  const placed = await placeReservation(c.env, caller, key, reserve, jobBase);
  const balanceBefore = placed.balanceBefore;
  let balanceAfter = placed.balanceAfter;

  const results: ProcessResult[] = [];
  let totalCharged = 0;
  let failed = 0;
  let duplicatesSkipped = 0;
  let successful = 0;
  let unverifiedResults = 0;
  let enrichedFields = 0;
  let notFoundFields = 0;

  try {
    for (let i = 0; i < records.length; i++) {
      const record = records[i];
      const validation = validateInput(record);
      if (!validation.valid) {
        failed += 1;
        results.push({
          index: i,
          status: "failed",
          input: record,
          enriched: buildEnrichedRow(record, {}),
          fields: emptyFieldResults(selectedFields),
          credits: 0,
          errors: validation.errors,
        });
        continue;
      }
      const dup = duplicateFlags[i];
      if (dup.duplicateInFile || dup.duplicateReason) {
        duplicatesSkipped += 1;
        results.push({
          index: i,
          status: "skipped_duplicate",
          input: record,
          enriched: buildEnrichedRow(record, {}),
          fields: emptyFieldResults(selectedFields),
          credits: 0,
          errors: [],
          duplicateReason: dup.duplicateReason || "duplicate row in this CSV",
        });
        continue;
      }
      try {
        const fieldResults = enrichRecord(record, ctx, selectedFields, body.overwrite, config.enrichment.verificationPolicy);
        let rowCharge = 0;
        for (const f of selectedFields) {
          const r = fieldResults[f];
          if (!r) continue;
          if (r.status === "enriched" && r.chargeable) {
            rowCharge += prices[f] || 0;
            enrichedFields += 1;
          } else if (r.status === "not_found" || r.status === "unverified") {
            notFoundFields += 1;
            if (r.status === "unverified") unverifiedResults += 1;
          }
        }
        totalCharged += rowCharge;
        if (rowCharge > 0 || Object.values(fieldResults).some((r) => r && (r.status === "enriched" || r.status === "already_present"))) successful += 1;
        results.push({
          index: i,
          status: rowCharge > 0 ? "enriched" : "completed_no_charge",
          input: record,
          enriched: buildEnrichedRow(record, fieldResults as Record<string, unknown>),
          fields: fieldResults as Record<string, unknown>,
          credits: rowCharge,
          errors: [],
        });
      } catch (err) {
        failed += 1;
        results.push({
          index: i,
          status: "failed",
          input: record,
          enriched: buildEnrichedRow(record, {}),
          fields: emptyFieldResults(selectedFields),
          credits: 0,
          errors: [err instanceof Error ? err.message : "Record enrichment failed."],
        });
      }
    }
  } catch (err) {
    await refundOnFailure(c.env, orgId, caller, key, reserve, "Enrichment job failed before completion; reservation refunded.");
    await commit(c.env, [
      updateWrite(c.env, `orgs/${orgId}/enrich_jobs/${key}`, {
        status: "failed",
        creditsCharged: 0,
        creditsRefunded: reserve,
        error: err instanceof Error ? err.message : "Enrichment job failed.",
        completedAt: nowIso(),
        updatedAt: nowIso(),
      }),
    ]).catch(() => undefined);
    throw new ApiError(500, "ENRICH_FAILED", "The enrichment job failed. Reserved credits were refunded.");
  }

  const refund = Math.max(0, reserve - totalCharged);

  // Optional CRM save: create contacts/companies that do not exist yet.
  const saveContacts: Write[] = [];
  const saveCompanies: Write[] = [];
  let savedContacts = 0;
  let savedCompanies = 0;
  const contactEmails = new Set(index.emails);
  const contactPhones = new Set(index.phones);
  const companyDomains = new Set(index.domains);
  const companyNames = new Set(index.companyNames);
  if (body.saveToCrm) {
    const now = nowIso();
    for (const result of results) {
      if (result.status === "failed" || result.status === "skipped_duplicate") continue;
      const row = result.enriched;
      const email = String(row.email || "").trim().toLowerCase();
      const phone = String(row.phone || "").trim();
      const fullName = String(row.fullName || "").trim();
      const company = String(row.company || "").trim();
      const domain = String(row.domain || "").trim().toLowerCase();
      if (fullName || email) {
        const pKey = phoneKey(phone);
        const emailDup = Boolean(email && contactEmails.has(email));
        const phoneDup = Boolean(pKey.length >= 7 && contactPhones.has(pKey));
        if (!emailDup && !phoneDup) {
          const id = `con_${Math.random().toString(36).slice(2, 12)}${Date.now().toString(36)}`;
          const title = String(row.jobTitle || "");
          const city = String(row.city || "");
          const country = String(row.country || "");
          const tags = ["enriched", "csv_enrich"];
          const doc = {
            fullName: fullName || email,
            title,
            company,
            email,
            phone,
            linkedinUrl: String(row.linkedinUrl || ""),
            website: String(row.website || ""),
            domain,
            city,
            country,
            source: "csv_enrich",
            leadStatus: "New",
            tags,
            notes: `Enriched by CSV job ${key}. Credits charged: ${result.credits}.`,
            tokens: tokenize(fullName, email, title, company, domain, city, country, tags.join(" ")),
            emailLower: email,
            phoneKey: pKey,
            createdBy: caller.uid,
            createdAt: now,
            updatedAt: now,
          };
          saveContacts.push(createWrite(c.env, `orgs/${orgId}/contacts/${id}`, doc));
          savedContacts += 1;
          if (email) contactEmails.add(email);
          if (pKey.length >= 7) contactPhones.add(pKey);
        }
      }
      if (company && (domain || row.website)) {
        const nameDup = companyNames.has(company.toLowerCase());
        const domainDup = Boolean(domain && companyDomains.has(domain));
        if (!nameDup && !domainDup) {
          const id = `com_${Math.random().toString(36).slice(2, 12)}${Date.now().toString(36)}`;
          const doc = {
            name: company,
            domain,
            website: String(row.website || (domain ? `https://${domain}` : "")),
            industry: String(row.industry || ""),
            size: String(row.companySize || ""),
            city: String(row.city || ""),
            country: String(row.country || ""),
            tags: ["enriched", "csv_enrich"],
            source: "csv_enrich",
            tokens: tokenize(company, domain, String(row.industry || ""), String(row.city || ""), String(row.country || "")),
            domainLower: domain,
            createdBy: caller.uid,
            createdAt: now,
            updatedAt: now,
          };
          saveCompanies.push(createWrite(c.env, `orgs/${orgId}/companies/${id}`, doc));
          savedCompanies += 1;
          companyNames.add(company.toLowerCase());
          if (domain) companyDomains.add(domain);
        }
      }
    }
  }

  const now = nowIso();
  const newBalance = balanceAfter + refund;
  const summary = {
    totalUploaded: records.length,
    recordsProcessed: records.length,
    successfulEnrichments: successful,
    failedEnrichments: failed,
    duplicatesSkipped,
    unverifiedResults,
    fieldsEnriched: enrichedFields,
    fieldsNotFound: notFoundFields,
    creditsReserved: reserve,
    creditsCharged: totalCharged,
    creditsRefunded: refund,
    finalWalletBalance: newBalance,
    savedContacts,
    savedCompanies,
  };

  const jobDoc = {
    ...jobBase,
    jobId: key,
    status: "completed",
    results,
    summary,
    walletBalanceBefore: balanceBefore,
    creditsReserved: reserve,
    creditsCharged: totalCharged,
    creditsRefunded: refund,
    finalBalance: newBalance,
    savedContacts,
    savedCompanies,
    completedAt: now,
    updatedAt: now,
    createdBy: caller.uid,
    createdByEmail: caller.email,
  };

  try {
    for (let attempt = 0; attempt < 4; attempt++) {
      const walletDoc = await getDoc(c.env, `orgs/${orgId}/wallet/current`);
      const orgDoc = await getDoc(c.env, `orgs/${orgId}`);
      if (!orgDoc) throw new Error("Workspace not found while finalising the job.");
      const orgData = orgDoc.data as unknown as OrgDoc;
      const wallet: WalletDoc = (walletDoc?.data as unknown as WalletDoc) || {
        balance: orgData.creditBalance || 0,
        purchased: 0,
        consumed: 0,
        promotional: 0,
        granted: 0,
        updatedAt: now,
      };
      const walletBefore = Number(wallet.balance) || 0;
      const finalBalance = walletBefore + refund;
      const writes: Write[] = [
        walletDoc
          ? updateWrite(env, `orgs/${orgId}/wallet/current`, {
              balance: finalBalance,
              purchased: wallet.purchased || 0,
              consumed: (wallet.consumed || 0) + totalCharged,
              promotional: wallet.promotional || 0,
              granted: wallet.granted || 0,
              updatedAt: now,
            }, { updateTime: walletDoc.updateTime })
          : createWrite(env, `orgs/${orgId}/wallet/current`, {
              balance: finalBalance,
              purchased: 0,
              consumed: totalCharged,
              promotional: 0,
              granted: 0,
              updatedAt: now,
            }),
        updateWrite(env, `orgs/${orgId}`, { creditBalance: finalBalance, updatedAt: now }, { updateTime: orgDoc.updateTime }),
      ];
      if (totalCharged > 0) {
        writes.push(
          createWrite(env, `orgs/${orgId}/credit_ledger/${key}:charge`, {
            orgId,
            userId: caller.uid,
            prospectId: "",
            credits: totalCharged,
            previousBalance: balanceBefore,
            newBalance: balanceBefore - totalCharged,
            type: "enrichment",
            reference: key,
            reason: `CSV enrichment charges for job ${key} (${enrichedFields} fields)`,
            createdAt: now,
          })
        );
        writes.push(
          financialTxWrite(c.env, {
            id: `ft_enrich_${key}`,
            type: "enrichment",
            status: "completed",
            userId: caller.uid,
            orgId,
            creditsDeducted: totalCharged,
            currency: "INR",
            conversionRate: config.referral.creditToInrPaise,
            reason: `CSV enrichment job ${key}`,
            createdAt: now,
          })
        );
      }
      if (refund > 0) {
        writes.push(
          createWrite(env, `orgs/${orgId}/credit_ledger/${key}:refund`, {
            orgId,
            userId: caller.uid,
            prospectId: "",
            credits: refund,
            previousBalance: walletBefore,
            newBalance: finalBalance,
            type: "refund",
            reference: key,
            reason: `Unused enrichment reservation refunded for job ${key}`,
            createdAt: now,
          })
        );
      }
      writes.push(...saveContacts, ...saveCompanies);
      const jobFinal = { ...jobDoc, summary: { ...summary, finalWalletBalance: finalBalance }, finalBalance };
      writes.push(updateWrite(env, `orgs/${orgId}/enrich_jobs/${key}`, jobFinal as unknown as Record<string, unknown>));
      try {
        await commit(c.env, writes);
        await writeAudit(c.env, orgId, caller, "enrich.completed", key, {
          rows: records.length,
          creditsReserved: reserve,
          creditsCharged: totalCharged,
          creditsRefunded: refund,
          savedContacts,
          savedCompanies,
        });
        if (totalCharged > 0) await bumpStats(c.env, { creditsConsumed: totalCharged });
        await dispatchWebhookEvent(c, orgId, "enrichment.completed", {
          jobId: key,
          rows: records.length,
          creditsCharged: totalCharged,
          creditsRefunded: refund,
          savedContacts,
          savedCompanies,
        });
        // Persist final balance in the response summary.
        (jobFinal.summary as typeof summary).finalWalletBalance = finalBalance;
        return c.json({ ok: true, job: jobFinal });
      } catch (err) {
        if (isRetryableFs(err)) continue;
        throw err;
      }
    }
    throw new Error("Concurrent wallet activity prevented the final commit.");
  } catch (err) {
    await refundOnFailure(c.env, orgId, caller, key, reserve, "Enrichment job could not be finalised; reservation refunded.");
    await commit(c.env, [
      updateWrite(c.env, `orgs/${orgId}/enrich_jobs/${key}`, {
        status: "failed",
        creditsCharged: 0,
        creditsRefunded: reserve,
        error: err instanceof Error ? err.message : "Enrichment finalisation failed.",
        completedAt: nowIso(),
        updatedAt: nowIso(),
      }),
    ]).catch(() => undefined);
    throw new ApiError(500, "ENRICH_FINALISE_FAILED", "The enrichment job could not be finalised. Reserved credits were refunded.");
  }
});

app.get("/enrich/jobs", async (c) => {
  const caller = await requireOrg(c);
  requirePermission(caller, "crm.read");
  const list = await listCollection(c.env, `orgs/${caller.orgId}/enrich_jobs`, 30);
  const jobs = list.docs
    .map((d) => {
      const data = d.data as Record<string, unknown>;
      return {
        jobId: String(data.jobId || d.name.split("/").pop() || ""),
        status: data.status,
        source: data.source,
        totalRows: data.totalRows,
        summary: data.summary || null,
        createdAt: data.createdAt,
        completedAt: data.completedAt || "",
      };
    })
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
    .slice(0, 25);
  return c.json({ jobs });
});

app.get("/enrich/jobs/:id", async (c) => {
  const caller = await requireOrg(c);
  requirePermission(caller, "crm.read");
  const id = c.req.param("id");
  if (!/^[A-Za-z0-9_.:-]{8,128}$/.test(id)) throw new ApiError(400, "INVALID_ID", "Invalid job ID.");
  const doc = await getDoc(c.env, `orgs/${caller.orgId}/enrich_jobs/${id}`);
  if (!doc) throw new ApiError(404, "NOT_FOUND", "Enrichment job not found.");
  return c.json({ job: { ...doc.data, jobId: id } });
});

export default app;
