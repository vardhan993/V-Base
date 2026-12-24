import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv, Caller } from "../lib/types";
import { ApiError, nowIso } from "../lib/http";
import { commit, createWrite, getDocs, runQuery, type Write } from "../lib/firebase";
import { requireCaller, requireOrg } from "../lib/auth";
import { rateLimit, requireModule, requirePermission, writeAudit } from "../lib/access";
import { getConfig } from "../lib/config";
import { buildProspectDocs, hashKey } from "../lib/prospects";
import { phoneKey, tokenize } from "../lib/mask";

const app = new Hono<AppEnv>();

const MAX_IMPORT_ROWS = 2000;

const ImportType = z.enum(["contacts", "companies", "leads", "prospects"]);

const ALLOWED_FIELDS: Record<string, string[]> = {
  contacts: ["fullName", "email", "phone", "linkedinUrl", "company", "companyId", "title", "industry", "city", "country", "notes", "tags", "source", "leadStatus", "followUpDate", "ownerId"],
  companies: ["name", "domain", "website", "industry", "size", "city", "country", "notes", "tags", "ownerId"],
  leads: ["name", "email", "phone", "company", "title", "status", "source", "value", "currency", "notes", "tags", "nextFollowUpDate", "ownerId"],
  prospects: ["fullName", "name", "email", "phone", "linkedinUrl", "title", "company", "domain", "industry", "companySize", "city", "state", "country", "seniority", "department", "tags", "source", "verificationStatus", "category"],
};

function cleanTags(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((t) => String(t).trim()).filter(Boolean).slice(0, 30);
  return String(value || "")
    .split(/[;,]/)
    .map((t) => t.trim())
    .filter(Boolean)
    .slice(0, 30);
}

function normalizeRow(type: string, raw: Record<string, unknown>): { errors: string[]; doc: Record<string, unknown>; dedupe: string; dedupeField: string | null } {
  const errors: string[] = [];
  const doc: Record<string, unknown> = {};
  for (const field of ALLOWED_FIELDS[type]) {
    if (raw[field] !== undefined && raw[field] !== null && raw[field] !== "") doc[field] = typeof raw[field] === "string" ? raw[field].trim() : raw[field];
  }
  if (doc.tags !== undefined) doc.tags = cleanTags(doc.tags);
  if (doc.ownerId) delete doc.ownerId;
  if (type === "contacts") {
    if (!doc.fullName) errors.push("fullName is required");
    doc.email = String(doc.email || "").toLowerCase();
    doc.leadStatus = doc.leadStatus || "New";
    const key = String(doc.email || phoneKey(String(doc.phone || "")) || `${String(doc.fullName)}|${String(doc.company || "")}`);
    return { errors, doc, dedupe: hashKey(key), dedupeField: doc.email ? "emailLower" : null };
  }
  if (type === "companies") {
    if (!doc.name) errors.push("name is required");
    const domain = String(doc.domain || "").toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "");
    doc.domain = domain;
    return { errors, doc, dedupe: hashKey(domain || String(doc.name).toLowerCase()), dedupeField: domain ? "domainLower" : null };
  }
  if (type === "leads") {
    if (!doc.name) errors.push("name is required");
    doc.email = String(doc.email || "").toLowerCase();
    doc.status = doc.status || "New";
    doc.value = Number(doc.value || 0) || 0;
    const key = String(doc.email || phoneKey(String(doc.phone || "")) || `${String(doc.name)}|${String(doc.company || "")}`);
    return { errors, doc, dedupe: hashKey(key), dedupeField: doc.email ? "emailLower" : null };
  }
  // prospects
  if (!doc.fullName && !doc.name) errors.push("fullName is required");
  if (!doc.email && !doc.phone && !doc.linkedinUrl) errors.push("At least one of email, phone or linkedinUrl is required");
  return { errors, doc, dedupe: "", dedupeField: null };
}

function withInternal(type: string, doc: Record<string, unknown>, caller: Caller, now: string): Record<string, unknown> {
  const out: Record<string, unknown> = {
    ...doc,
    ownerId: caller.uid,
    createdAt: now,
    updatedAt: now,
  };
  if (type === "contacts" || type === "leads") {
    out.emailLower = String(doc.email || "").toLowerCase();
    out.phoneKey = phoneKey(String(doc.phone || ""));
  }
  if (type === "companies") {
    out.domainLower = String(doc.domain || "").toLowerCase();
  }
  out.tokens = tokenize(doc.fullName, doc.name, doc.title, doc.company, doc.email, doc.tags ? (doc.tags as string[]).join(" ") : "");
  return out;
}

interface PreparedRow {
  index: number;
  ok: boolean;
  errors: string[];
  id: string;
  type: string;
  publicDoc?: Record<string, unknown>;
  privateDoc?: Record<string, unknown>;
  doc?: Record<string, unknown>;
  duplicate?: boolean;
  existing?: boolean;
}

async function prepare(env: AppEnv["Bindings"], orgId: string, type: string, rows: unknown[], caller: Caller): Promise<PreparedRow[]> {
  const now = nowIso();
  const out: PreparedRow[] = [];
  const seenIds = new Set<string>();
  for (let i = 0; i < rows.length; i++) {
    const raw = rows[i];
    if (!raw || typeof raw !== "object") {
      out.push({ index: i, ok: false, errors: ["Row is not an object"], id: "", type });
      continue;
    }
    const norm = normalizeRow(type, raw as Record<string, unknown>);
    if (norm.errors.length > 0) {
      out.push({ index: i, ok: false, errors: norm.errors, id: "", type });
      continue;
    }
    if (type === "prospects") {
      const built = buildProspectDocs(norm.doc);
      const dupInFile = seenIds.has(built.prospectId);
      seenIds.add(built.prospectId);
      out.push({ index: i, ok: true, errors: [], id: built.prospectId, type, publicDoc: built.publicDoc, privateDoc: built.privateDoc, duplicate: dupInFile });
    } else {
      const id = `imp_${norm.dedupe}`;
      const dupInFile = seenIds.has(id);
      seenIds.add(id);
      out.push({ index: i, ok: true, errors: [], id, type, doc: withInternal(type, norm.doc, caller, now), duplicate: dupInFile });
    }
  }
  // Existing-record check.
  const valid = out.filter((r) => r.ok && !r.duplicate);
  if (type === "prospects") {
    for (let i = 0; i < valid.length; i += 100) {
      const chunk = valid.slice(i, i + 100);
      const existing = await getDocs(env, chunk.map((r) => `prospects/${r.id}`));
      chunk.forEach((r, j) => {
        if (existing[j]) r.existing = true;
      });
    }
  } else {
    // Deterministic import IDs catch earlier imports; an email/domain query also
    // catches records that were created manually in the CRM.
    for (let i = 0; i < valid.length; i += 100) {
      const chunk = valid.slice(i, i + 100);
      const existing = await getDocs(env, chunk.map((r) => `orgs/${orgId}/${type}/${r.id}`));
      chunk.forEach((r, j) => {
        if (existing[j]) r.existing = true;
      });
    }
    if (type === "contacts" || type === "leads") {
      const emails = valid.map((r) => String(r.doc?.email || "").toLowerCase()).filter(Boolean);
      const found = new Set<string>();
      for (let i = 0; i < emails.length; i += 30) {
        const batch = emails.slice(i, i + 30);
        try {
          const rowsFound = await runQuery(
            env,
            {
              from: [{ collectionId: type }],
              where: { fieldFilter: { field: { fieldPath: "emailLower" }, op: "IN", value: { arrayValue: { values: batch.map((e) => ({ stringValue: e })) } } } },
              limit: 30,
            },
            `orgs/${orgId}`
          );
          for (const f of rowsFound) found.add(String(f.data.emailLower || ""));
        } catch {
          // ignore
        }
      }
      for (const r of valid) {
        const e = String(r.doc?.email || "").toLowerCase();
        if (e && found.has(e)) r.existing = true;
      }
    }
    void orgId;
  }
  return out;
}

/* eslint-disable @typescript-eslint/no-explicit-any */


app.post("/import/preview", async (c) => {
  const raw = await c.req.json().catch(() => ({}));
  const parsed = z.object({ type: ImportType, records: z.array(z.unknown()).min(1).max(MAX_IMPORT_ROWS) }).safeParse(raw);
  if (!parsed.success) throw new ApiError(400, "VALIDATION_ERROR", "Provide a type and 1-2000 records.");
  const type = parsed.data.type;
  let caller: Caller;
  if (type === "prospects") {
    caller = await requireCaller(c);
    if (!caller.isPlatformAdmin || caller.supportAccess) throw new ApiError(403, "FORBIDDEN", "Only a platform administrator can import into the prospect database.");
  } else {
    caller = await requireOrg(c);
    requirePermission(caller, "crm.write");
    await requireModule(c.env, "crm");
  }
  const prepared = await prepare(c.env, caller.orgId || "", type, parsed.data.records, caller);
  const valid = prepared.filter((r) => r.ok);
  return c.json({
    type,
    total: prepared.length,
    valid: valid.filter((r) => !r.duplicate && !r.existing).length,
    duplicatesInFile: valid.filter((r) => r.duplicate).length,
    existingDuplicates: valid.filter((r) => r.existing).length,
    invalid: prepared.filter((r) => !r.ok).slice(0, 50).map((r) => ({ row: r.index + 1, errors: r.errors })),
    fieldsDetected: Object.keys((parsed.data.records[0] as Record<string, unknown>) || {}).slice(0, 60),
    sample: valid.slice(0, 5).map((r) => (type === "prospects" ? r.publicDoc : r.doc)),
  });
});

app.post("/import/execute", async (c) => {
  const raw = await c.req.json().catch(() => ({}));
  const parsed = z
    .object({ type: ImportType, records: z.array(z.unknown()).min(1).max(MAX_IMPORT_ROWS), confirm: z.literal(true), includeDuplicates: z.boolean().optional().default(false) })
    .safeParse(raw);
  if (!parsed.success) throw new ApiError(400, "VALIDATION_ERROR", "Confirm the import and provide 1-2000 records.");
  const type = parsed.data.type;
  const caller = type === "prospects" ? await requireCaller(c) : await requireOrg(c);
  if (type === "prospects") {
    if (!caller.isPlatformAdmin || caller.supportAccess) throw new ApiError(403, "FORBIDDEN", "Only a platform administrator can import into the prospect database.");
    await requireModule(c.env, "prospects");
  } else {
    requirePermission(caller, "crm.write");
    await requireModule(c.env, "crm");
  }
  rateLimit(`import:${caller.uid}`, 10, 60_000);
  const prepared = await prepare(c.env, caller.orgId || "", type, parsed.data.records, caller);
  const toWrite = prepared.filter((r) => r.ok && (parsed.data.includeDuplicates || (!r.duplicate && !r.existing)));
  const writes: Write[] = [];
  for (const r of toWrite) {
    if (type === "prospects") {
      writes.push(createWrite(c.env, `prospects/${r.id}`, r.publicDoc || {}));
      writes.push(createWrite(c.env, `prospect_private/${r.id}`, r.privateDoc || {}));
    } else if (caller.orgId) {
      writes.push(createWrite(c.env, `orgs/${caller.orgId}/${type}/${r.id}`, r.doc || {}));
    }
  }
  let written = 0;
  let failed = 0;
  const CHUNK = 200;
  for (let i = 0; i < writes.length; i += CHUNK) {
    const chunk = writes.slice(i, i + CHUNK);
    try {
      await commit(c.env, chunk);
      written += chunk.length;
    } catch {
      // Retry one by one so one bad row does not discard the chunk.
      for (const w of chunk) {
        try {
          await commit(c.env, [w]);
          written += 1;
        } catch {
          failed += 1;
        }
      }
    }
  }
  const createdRecords = type === "prospects" ? written / 2 : written;
  if (caller.orgId) {
    await writeAudit(c.env, caller.orgId, caller, `import.${type}`, "", { created: createdRecords, failed, total: prepared.length });
  }
  return c.json({
    ok: true,
    total: prepared.length,
    created: createdRecords,
    skippedDuplicates: prepared.filter((r) => r.ok && (r.duplicate || r.existing) && !parsed.data.includeDuplicates).length,
    invalid: prepared.filter((r) => !r.ok).length,
    failed,
  });
});

void getConfig;

export default app;
