import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv, Caller } from "../lib/types";
import { ApiError, nowIso, randomId } from "../lib/http";
import { commit, createWrite, deleteDoc, getDoc, getDocs, runQuery, updateWrite, type Write } from "../lib/firebase";
import { requireCaller, requireOrg } from "../lib/auth";
import { rateLimit, requireModule, requirePermission, writeAudit } from "../lib/access";
import { getConfig } from "../lib/config";
import { buildProspectDocs, hashKey } from "../lib/prospects";
import { phoneKey, tokenize } from "../lib/mask";
import { collectCollection } from "../lib/referral";
import {
  analyzeImport,
  collectImportErrors,
  DESTINATION_KEYS,
  errorReportCsv,
  getDestination,
  IMPORT_DESTINATIONS,
  isUnsafeFileName,
  MAX_IMPORT_FILE_BYTES,
  parseImportFile,
  processImportJob,
  safeFileName,
  type ImportDestination,
  type ImportJobDoc,
  type ImportRowPrepared,
} from "../lib/importEngine";

const app = new Hono<AppEnv>();

const LEGACY_IMPORT_ROWS = 2000;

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
  const parsed = z.object({ type: ImportType, records: z.array(z.unknown()).min(1).max(LEGACY_IMPORT_ROWS) }).safeParse(raw);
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
    .object({ type: ImportType, records: z.array(z.unknown()).min(1).max(LEGACY_IMPORT_ROWS), confirm: z.literal(true), includeDuplicates: z.boolean().optional().default(false) })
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

// ---------------------------------------------------------------------------
// Bulk Import Engine (job-based, chunked, confirmation-gated)
// ---------------------------------------------------------------------------

async function importCaller(c: Parameters<typeof requireOrg>[0], write: boolean) {
  const caller = await requireOrg(c);
  requirePermission(caller, write ? "crm.write" : "crm.read");
  await requireModule(c.env, "crm");
  if (!caller.orgId) throw new ApiError(401, "NO_WORKSPACE", "Join or create a workspace first.");
  return { caller, orgId: caller.orgId };
}

function canManageAllImports(caller: Caller): boolean {
  return Boolean(caller.isPlatformAdmin) || ["owner", "admin", "manager"].includes(String(caller.role || ""));
}

function parseJsonInput(value: unknown): Record<string, unknown> {
  if (!value) return {};
  if (typeof value === "object") return value as Record<string, unknown>;
  try {
    const parsed = JSON.parse(String(value));
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } catch {
    throw new ApiError(400, "VALIDATION_ERROR", "Provide valid JSON options.");
  }
}

async function previewRows(env: AppEnv["Bindings"], job: ImportJobDoc, limit = 20) {
  const chunkDoc = await getDoc(env, `import_jobs/${job.id}/chunks/0`);
  const rows = ((chunkDoc?.data?.rows as ImportRowPrepared[]) || []).slice(0, limit);
  return rows.map((r) => ({
    rowNumber: r.rowNumber,
    raw: r.raw,
    cleaned: r.doc,
    errors: r.errors,
    duplicate: Boolean(r.duplicateInFile || r.existingMatch),
    duplicateInFile: Boolean(r.duplicateInFile),
    existingMatch: Boolean(r.existingMatch),
    status: (r as unknown as { status?: string }).status || "pending",
  }));
}

async function getJobForCaller(env: AppEnv["Bindings"], caller: Caller, id: string): Promise<ImportJobDoc> {
  const doc = await getDoc(env, `import_jobs/${id}`);
  if (!doc) throw new ApiError(404, "NOT_FOUND", "Import job not found.");
  const job = { ...(doc.data as unknown as ImportJobDoc), id };
  if (job.orgId !== caller.orgId && !caller.isPlatformAdmin) throw new ApiError(404, "NOT_FOUND", "Import job not found.");
  return job;
}

function triggerImport(c: Parameters<typeof requireOrg>[0], jobId: string): void {
  const work = processImportJob(c.env, jobId).catch(() => undefined);
  try {
    c.executionCtx.waitUntil(work);
  } catch {
    void work;
  }
}

app.post("/import/upload", async (c) => {
  const { caller, orgId } = await importCaller(c, true);
  rateLimit(`import:${caller.uid}`, 20, 60_000);
  const body = await c.req.parseBody();
  const file = body.file as { size?: number; name?: string; text?: () => Promise<string> } | undefined;
  if (!file || typeof file.text !== "function") throw new ApiError(400, "VALIDATION_ERROR", "Attach a file to import.");
  const rawName = String(body.fileName || file.name || "import.csv");
  if (isUnsafeFileName(rawName) && /[\\/]|\.\./.test(rawName)) throw new ApiError(400, "INVALID_FILE_NAME", "The file name is not allowed.");
  const fileName = safeFileName(rawName);
  if (!/\.(csv|tsv|json)$/i.test(fileName)) {
    throw new ApiError(400, "UNSUPPORTED_FILE", "Supported upload formats are CSV, TSV and JSON. Excel files are parsed in the app.");
  }
  if (Number(file.size || 0) > MAX_IMPORT_FILE_BYTES) {
    throw new ApiError(413, "FILE_TOO_LARGE", `The file is larger than ${Math.round(MAX_IMPORT_FILE_BYTES / 1024 / 1024)} MB.`);
  }
  const destination = String(body.destination || "contacts") as ImportDestination;
  getDestination(destination);
  const options = parseJsonInput(body.options) as Partial<ImportJobDoc["options"]>;
  const mapping = parseJsonInput(body.mapping) as Record<string, string>;
  const delimiter = body.delimiter ? String(body.delimiter) : undefined;
  const content = await file.text!();
  if (content.length > MAX_IMPORT_FILE_BYTES * 2) throw new ApiError(413, "FILE_TOO_LARGE", "The file content is too large.");
  const rows = parseImportFile(fileName, content, delimiter);
  const job = await analyzeImport(c.env, {
    orgId,
    userId: caller.uid,
    userEmail: caller.email || "",
    destination,
    fileName,
    sourceType: fileName.toLowerCase().slice(fileName.lastIndexOf(".") + 1),
    rows,
    mapping: Object.keys(mapping).length ? mapping : undefined,
    options,
  });
  await writeAudit(c.env, orgId, caller, "import.analyse", job.id, { destination, rows: job.totalRows });
  return c.json({ ok: true, job, preview: await previewRows(c.env, job) });
});

app.post("/import/jobs", async (c) => {
  const { caller, orgId } = await importCaller(c, true);
  rateLimit(`import:${caller.uid}`, 20, 60_000);
  const raw = await c.req.json().catch(() => ({}));
  const parsed = z
    .object({
      destination: z.enum(DESTINATION_KEYS as [ImportDestination, ...ImportDestination[]]),
      fileName: z.string().min(1).max(200),
      sourceType: z.string().max(20).optional(),
      records: z.array(z.record(z.string(), z.unknown())).min(1).max(5000),
      mapping: z.record(z.string(), z.string()).optional(),
      options: z.record(z.string(), z.unknown()).optional(),
    })
    .safeParse(raw);
  if (!parsed.success) throw new ApiError(400, "VALIDATION_ERROR", "Provide a destination, file name and 1-5000 records.");
  const destination = parsed.data.destination;
  getDestination(destination);
  const fileName = safeFileName(parsed.data.fileName);
  const job = await analyzeImport(c.env, {
    orgId,
    userId: caller.uid,
    userEmail: caller.email || "",
    destination,
    fileName,
    sourceType: parsed.data.sourceType || "xlsx",
    rows: parsed.data.records,
    mapping: parsed.data.mapping,
    options: parsed.data.options as Partial<ImportJobDoc["options"]>,
  });
  await writeAudit(c.env, orgId, caller, "import.analyse", job.id, { destination, rows: job.totalRows });
  return c.json({ ok: true, job, preview: await previewRows(c.env, job) });
});

app.post("/import/jobs/:id/confirm", async (c) => {
  const { caller, orgId } = await importCaller(c, true);
  const job = await getJobForCaller(c.env, caller, c.req.param("id"));
  if (job.orgId !== orgId) throw new ApiError(403, "FORBIDDEN", "This import belongs to another organisation.");
  if (job.status !== "awaiting_confirmation" && job.status !== "failed") {
    throw new ApiError(409, "INVALID_STATE", "This import cannot be confirmed now.");
  }
  await commit(c.env, [updateWrite(c.env, `import_jobs/${job.id}`, { status: "queued", updatedAt: nowIso() })]);
  triggerImport(c, job.id);
  await writeAudit(c.env, orgId, caller, "import.confirm", job.id, { destination: job.destination, rows: job.totalRows });
  return c.json({ ok: true, job: { ...job, status: "queued" } });
});

app.post("/import/jobs/:id/cancel", async (c) => {
  const { caller } = await importCaller(c, true);
  const job = await getJobForCaller(c.env, caller, c.req.param("id"));
  if (["completed", "cancelled"].includes(job.status)) {
    throw new ApiError(409, "INVALID_STATE", "This import is already finished.");
  }
  await commit(c.env, [updateWrite(c.env, `import_jobs/${job.id}`, { status: "cancelled", completedAt: nowIso(), updatedAt: nowIso() })]);
  await writeAudit(c.env, job.orgId, caller, "import.cancel", job.id, {});
  return c.json({ ok: true, job: { ...job, status: "cancelled" } });
});

app.post("/import/jobs/:id/retry", async (c) => {
  const { caller } = await importCaller(c, true);
  const job = await getJobForCaller(c.env, caller, c.req.param("id"));
  if (!["failed", "partially_completed", "cancelled"].includes(job.status)) {
    throw new ApiError(409, "INVALID_STATE", "Only failed or partial imports can be retried.");
  }
  let failedChunks = 0;
  for (let i = 0; i < job.totalChunks; i++) {
    const chunkDoc = await getDoc(c.env, `import_jobs/${job.id}/chunks/${i}`);
    if (chunkDoc && chunkDoc.data.status === "failed") {
      await commit(c.env, [updateWrite(c.env, `import_jobs/${job.id}/chunks/${i}`, { status: "pending", updatedAt: nowIso() })]);
      failedChunks += 1;
    }
  }
  const failedRows = Number(job.failedRows || 0);
  await commit(c.env, [
    updateWrite(c.env, `import_jobs/${job.id}`, {
      status: "queued",
      failedRows: 0,
      processedRows: Math.max(0, Number(job.processedRows || 0) - failedRows),
      completedAt: "",
      retryCount: Number(job.retryCount || 0) + 1,
      updatedAt: nowIso(),
    }),
  ]);
  triggerImport(c, job.id);
  await writeAudit(c.env, job.orgId, caller, "import.retry", job.id, { failedChunks, failedRows });
  return c.json({ ok: true, failedChunks, failedRows });
});

app.get("/import/jobs", async (c) => {
  const { caller, orgId } = await importCaller(c, false);
  const page = Math.max(1, Number(c.req.query("page") || 1));
  const pageSize = Math.min(50, Math.max(1, Number(c.req.query("pageSize") || 20)));
  const q = (c.req.query("q") || "").trim().toLowerCase();
  const all = await collectCollection(c.env, "import_jobs", 500);
  let jobs = all.filter((j) => String(j.orgId || "") === orgId);
  if (!canManageAllImports(caller)) jobs = jobs.filter((j) => String(j.userId || "") === caller.uid);
  if (q) jobs = jobs.filter((j) => [j.id, j.fileName, j.destination].some((v) => String(v || "").toLowerCase().includes(q)));
  jobs.sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
  const total = jobs.length;
  const items = jobs.slice((page - 1) * pageSize, page * pageSize);
  return c.json({ ok: true, items, total, page, pageSize });
});

app.get("/import/jobs/:id", async (c) => {
  const { caller } = await importCaller(c, false);
  const job = await getJobForCaller(c.env, caller, c.req.param("id"));
  if (!canManageAllImports(caller) && job.userId !== caller.uid) throw new ApiError(404, "NOT_FOUND", "Import job not found.");
  const preview = await previewRows(c.env, job, 20);
  const chunks: Array<{ index: number; status: string; error: string }> = [];
  for (let i = 0; i < job.totalChunks; i++) {
    const chunkDoc = await getDoc(c.env, `import_jobs/${job.id}/chunks/${i}`);
    if (chunkDoc) chunks.push({ index: i, status: String(chunkDoc.data.status || "pending"), error: String(chunkDoc.data.error || "") });
  }
  return c.json({ ok: true, job, preview, chunks });
});

app.get("/import/jobs/:id/errors", async (c) => {
  const { caller } = await importCaller(c, false);
  const job = await getJobForCaller(c.env, caller, c.req.param("id"));
  if (!canManageAllImports(caller) && job.userId !== caller.uid) throw new ApiError(404, "NOT_FOUND", "Import job not found.");
  const issues = await collectImportErrors(c.env, job.id);
  if (c.req.query("format") === "json") return c.json({ ok: true, issues, total: issues.length });
  const csv = errorReportCsv(issues);
  return new Response(csv, {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="import-${safeFileName(job.id)}-errors.csv"`,
      "cache-control": "no-store",
    },
  });
});

app.get("/import/analytics", async (c) => {
  const { caller, orgId } = await importCaller(c, false);
  const all = await collectCollection(c.env, "import_jobs", 500);
  let jobs = all.filter((j) => String(j.orgId || "") === orgId);
  if (!canManageAllImports(caller)) jobs = jobs.filter((j) => String(j.userId || "") === caller.uid);
  const byMember: Record<string, number> = {};
  const byModule: Record<string, number> = {};
  let rows = 0, created = 0, updated = 0, duplicates = 0, invalid = 0, failedJobs = 0, doneJobs = 0, durationSum = 0, durationCount = 0;
  for (const j of jobs) {
    rows += Number(j.totalRows || 0);
    created += Number(j.importedRows || 0);
    updated += Number(j.updatedRows || 0);
    duplicates += Number(j.duplicateRows || 0);
    invalid += Number(j.invalidRows || 0);
    if (j.status === "failed") failedJobs += 1;
    if (j.status === "completed" || j.status === "partially_completed") {
      doneJobs += 1;
      const start = Date.parse(String(j.startedAt || ""));
      const end = Date.parse(String(j.completedAt || ""));
      if (Number.isFinite(start) && Number.isFinite(end) && end >= start) {
        durationSum += end - start;
        durationCount += 1;
      }
    }
    const email = String(j.userEmail || j.userId || "unknown");
    byMember[email] = (byMember[email] || 0) + 1;
    const dest = String(j.destination || "unknown");
    byModule[dest] = (byModule[dest] || 0) + 1;
  }
  const total = jobs.length;
  return c.json({
    ok: true,
    analytics: {
      totalImports: total,
      totalRowsProcessed: rows,
      newRecords: created,
      updatedRecords: updated,
      duplicateRows: duplicates,
      invalidRows: invalid,
      failedJobs,
      successRate: total ? Math.round((doneJobs / total) * 100) : 0,
      averageProcessingMs: durationCount ? Math.round(durationSum / durationCount) : 0,
      byMember,
      byModule,
      generatedAt: nowIso(),
    },
  });
});

app.get("/import/fields/:destination", async (c) => {
  await importCaller(c, false);
  const def = getDestination(c.req.param("destination"));
  return c.json({ ok: true, destination: def.key, label: def.label, fields: def.fields });
});

function standardTemplates() {
  return DESTINATION_KEYS.map((key) => {
    const def = IMPORT_DESTINATIONS[key];
    return {
      id: `standard-${key}`,
      name: `${def.label} import template`,
      destination: key,
      standard: true,
      headers: def.fields.map((f) => f.label),
      requiredFields: def.fields.filter((f) => f.required).map((f) => f.key),
      fields: def.fields.map((f) => ({ key: f.key, label: f.label, required: Boolean(f.required), type: f.type || "string" })),
      csv: def.fields.map((f) => f.label).join(","),
    };
  });
}

app.get("/import/templates", async (c) => {
  const { orgId } = await importCaller(c, false);
  const custom = await collectCollection(c.env, `orgs/${orgId}/import_templates`, 100);
  return c.json({ ok: true, standard: standardTemplates(), custom });
});

app.post("/import/templates", async (c) => {
  const { caller, orgId } = await importCaller(c, true);
  if (!canManageAllImports(caller)) throw new ApiError(403, "FORBIDDEN", "Only workspace admins can create import templates.");
  const raw = await c.req.json().catch(() => ({}));
  const parsed = z
    .object({ name: z.string().trim().min(1).max(120), destination: z.enum(DESTINATION_KEYS as [ImportDestination, ...ImportDestination[]]), mapping: z.record(z.string(), z.string()).optional(), options: z.record(z.string(), z.unknown()).optional() })
    .safeParse(raw);
  if (!parsed.success) throw new ApiError(400, "VALIDATION_ERROR", "Provide a template name and destination.");
  const id = randomId("imptpl");
  const doc = { id, ...parsed.data, createdBy: caller.uid, createdAt: nowIso() };
  await commit(c.env, [createWrite(c.env, `orgs/${orgId}/import_templates/${id}`, doc)]);
  return c.json({ ok: true, template: doc });
});

app.delete("/import/templates/:id", async (c) => {
  const { caller, orgId } = await importCaller(c, true);
  if (!canManageAllImports(caller)) throw new ApiError(403, "FORBIDDEN", "Only workspace admins can delete import templates.");
  await deleteDoc(c.env, `orgs/${orgId}/import_templates/${c.req.param("id")}`);
  return c.json({ ok: true });
});

app.get("/import/mapping-templates", async (c) => {
  const { orgId } = await importCaller(c, false);
  const destination = c.req.query("destination") || "";
  const all = await collectCollection(c.env, `orgs/${orgId}/import_mapping_templates`, 100);
  return c.json({ ok: true, items: destination ? all.filter((t) => t.destination === destination) : all });
});

app.post("/import/mapping-templates", async (c) => {
  const { orgId } = await importCaller(c, true);
  const raw = await c.req.json().catch(() => ({}));
  const parsed = z
    .object({ name: z.string().trim().min(1).max(120), destination: z.enum(DESTINATION_KEYS as [ImportDestination, ...ImportDestination[]]), mapping: z.record(z.string(), z.string()), headers: z.array(z.string()).optional() })
    .safeParse(raw);
  if (!parsed.success) throw new ApiError(400, "VALIDATION_ERROR", "Provide a template name, destination and mapping.");
  const id = randomId("map");
  const doc = { id, ...parsed.data, createdAt: nowIso() };
  await commit(c.env, [createWrite(c.env, `orgs/${orgId}/import_mapping_templates/${id}`, doc)]);
  return c.json({ ok: true, template: doc });
});

app.delete("/import/mapping-templates/:id", async (c) => {
  const { orgId } = await importCaller(c, true);
  await deleteDoc(c.env, `orgs/${orgId}/import_mapping_templates/${c.req.param("id")}`);
  return c.json({ ok: true });
});

app.get("/import/admin/jobs", async (c) => {
  const caller = await requireCaller(c);
  if (!caller.isPlatformAdmin || caller.supportAccess) throw new ApiError(403, "FORBIDDEN", "Platform administrator access is required.");
  const jobs = await collectCollection(c.env, "import_jobs", 500);
  jobs.sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
  return c.json({ ok: true, items: jobs.slice(0, 200), total: jobs.length });
});

void getConfig;

export default app;
