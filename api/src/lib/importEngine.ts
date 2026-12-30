import type { Env } from "../env";
import { ApiError, nowIso, randomId } from "./http";
import { commit, createWrite, getDoc, getDocs, runQuery, updateWrite, type Write } from "./firebase";
import { validateEmailFormat, validatePhoneFormat } from "./verify";
import { phoneKey, tokenize } from "./mask";
import { hashKey } from "./prospects";
import { guessMapping } from "./enrich";

export const MAX_IMPORT_ROWS = 5000;
export const MAX_IMPORT_FILE_BYTES = 5 * 1024 * 1024;
export const CHUNK_SIZE = 50;

export type ImportDestination = "contacts" | "companies" | "accounts" | "leads" | "opportunities";

export interface ImportFieldDef {
  key: string;
  label: string;
  required?: boolean;
  aliases: string[];
  type?: "string" | "number" | "email" | "phone" | "url" | "tags";
}

export interface ImportDestinationDef {
  key: ImportDestination;
  label: string;
  collection: string;
  fields: ImportFieldDef[];
}

export const IMPORT_DESTINATIONS: Record<ImportDestination, ImportDestinationDef> = {
  contacts: {
    key: "contacts",
    label: "Contacts",
    collection: "contacts",
    fields: [
      { key: "fullName", label: "Contact name", aliases: ["fullname", "name", "contactname", "person", "fullnamecontact"] },
      { key: "firstName", label: "First name", aliases: ["firstname", "first", "fname", "givenname"] },
      { key: "lastName", label: "Last name", aliases: ["lastname", "last", "lname", "surname", "familyname"] },
      { key: "email", label: "Business email", aliases: ["email", "emailaddress", "businessemail", "workemail", "mail", "emailid"], type: "email" },
      { key: "phone", label: "Phone", aliases: ["phone", "phonenumber", "businessphone", "mobile", "telephone", "mobilenumber", "contactnumber"], type: "phone" },
      { key: "linkedinUrl", label: "LinkedIn profile", aliases: ["linkedin", "linkedinurl", "linkedinprofile", "linkedinprofileurl", "linkedinlink"], type: "url" },
      { key: "company", label: "Company name", aliases: ["company", "companyname", "organization", "organisation", "account", "employer", "org"] },
      { key: "title", label: "Designation", aliases: ["jobtitle", "title", "role", "position", "designation", "job"] },
      { key: "industry", label: "Industry", aliases: ["industry", "sector", "vertical"] },
      { key: "city", label: "City", aliases: ["city", "town", "location"] },
      { key: "state", label: "State", aliases: ["state", "province", "region"] },
      { key: "country", label: "Country", aliases: ["country", "nation"] },
      { key: "notes", label: "Notes", aliases: ["notes", "note", "description", "remarks"] },
      { key: "tags", label: "Tags", aliases: ["tags", "tag", "labels"], type: "tags" },
      { key: "source", label: "Lead source", aliases: ["source", "leadsource", "origin"] },
      { key: "leadStatus", label: "Lead status", aliases: ["leadstatus", "status"] },
      { key: "externalId", label: "External record ID", aliases: ["externalid", "recordid", "crmid", "id"] },
    ],
  },
  companies: {
    key: "companies",
    label: "Companies",
    collection: "companies",
    fields: [
      { key: "name", label: "Company name", required: true, aliases: ["name", "company", "companyname", "organization", "organisation", "account"] },
      { key: "domain", label: "Website domain", aliases: ["domain", "companydomain", "website_domain"] },
      { key: "website", label: "Company website", aliases: ["website", "url", "companywebsite", "web", "site", "weburl"], type: "url" },
      { key: "industry", label: "Industry", aliases: ["industry", "sector", "vertical"] },
      { key: "size", label: "Company size", aliases: ["employees", "companysize", "size", "headcount", "employeeCount"] },
      { key: "city", label: "City", aliases: ["city", "town", "location"] },
      { key: "state", label: "State", aliases: ["state", "province", "region"] },
      { key: "country", label: "Country", aliases: ["country", "nation"] },
      { key: "notes", label: "Notes", aliases: ["notes", "note", "description", "remarks"] },
      { key: "tags", label: "Tags", aliases: ["tags", "tag", "labels"], type: "tags" },
      { key: "externalId", label: "External record ID", aliases: ["externalid", "recordid", "crmid", "id"] },
    ],
  },
  accounts: {
    key: "accounts",
    label: "Accounts",
    collection: "companies",
    fields: [
      { key: "name", label: "Account name", required: true, aliases: ["name", "account", "accountname", "company", "companyname", "organization"] },
      { key: "domain", label: "Website domain", aliases: ["domain", "companydomain", "website_domain"] },
      { key: "website", label: "Account website", aliases: ["website", "url", "web", "site"], type: "url" },
      { key: "industry", label: "Industry", aliases: ["industry", "sector", "vertical"] },
      { key: "size", label: "Company size", aliases: ["employees", "companysize", "size", "headcount"] },
      { key: "city", label: "City", aliases: ["city", "town", "location"] },
      { key: "state", label: "State", aliases: ["state", "province", "region"] },
      { key: "country", label: "Country", aliases: ["country", "nation"] },
      { key: "notes", label: "Notes", aliases: ["notes", "note", "description"] },
      { key: "tags", label: "Tags", aliases: ["tags", "tag"], type: "tags" },
      { key: "externalId", label: "External record ID", aliases: ["externalid", "recordid", "crmid", "id"] },
    ],
  },
  leads: {
    key: "leads",
    label: "Leads",
    collection: "leads",
    fields: [
      { key: "name", label: "Lead name", required: true, aliases: ["name", "fullname", "leadname", "contactname", "person"] },
      { key: "email", label: "Business email", aliases: ["email", "emailaddress", "businessemail", "workemail", "mail"], type: "email" },
      { key: "phone", label: "Phone", aliases: ["phone", "phonenumber", "mobile", "telephone", "contactnumber"], type: "phone" },
      { key: "company", label: "Company name", aliases: ["company", "companyname", "organization", "organisation", "employer"] },
      { key: "title", label: "Designation", aliases: ["jobtitle", "title", "role", "position", "designation"] },
      { key: "status", label: "Lead status", aliases: ["status", "leadstatus"] },
      { key: "source", label: "Lead source", aliases: ["source", "leadsource", "origin"] },
      { key: "value", label: "Deal value", aliases: ["value", "dealvalue", "amount", "revenue"], type: "number" },
      { key: "currency", label: "Currency", aliases: ["currency", "curr"] },
      { key: "notes", label: "Notes", aliases: ["notes", "note", "description", "remarks"] },
      { key: "tags", label: "Tags", aliases: ["tags", "tag", "labels"], type: "tags" },
      { key: "externalId", label: "External record ID", aliases: ["externalid", "recordid", "crmid", "id"] },
    ],
  },
  opportunities: {
    key: "opportunities",
    label: "Opportunities",
    collection: "opportunities",
    fields: [
      { key: "name", label: "Opportunity name", required: true, aliases: ["name", "opportunity", "opportunityname", "dealname", "deals"] },
      { key: "company", label: "Company name", aliases: ["company", "companyname", "account", "accountname", "organization"] },
      { key: "companyId", label: "Company ID", aliases: ["companyid", "accountid"] },
      { key: "contactId", label: "Contact ID", aliases: ["contactid"] },
      { key: "stage", label: "Pipeline stage", aliases: ["stage", "pipeline", "pipelinestage", "status"] },
      { key: "value", label: "Deal value", aliases: ["value", "dealvalue", "amount", "revenue"], type: "number" },
      { key: "currency", label: "Currency", aliases: ["currency", "curr"] },
      { key: "probability", label: "Probability (%)", aliases: ["probability", "prob", "winprobability"], type: "number" },
      { key: "expectedCloseDate", label: "Expected close date", aliases: ["expectedclosedate", "closedate", "closingdate", "expectedclose"] },
      { key: "notes", label: "Notes", aliases: ["notes", "note", "description"] },
      { key: "externalId", label: "External record ID", aliases: ["externalid", "recordid", "crmid", "id"] },
    ],
  },
};

export const DESTINATION_KEYS = Object.keys(IMPORT_DESTINATIONS) as ImportDestination[];

export function getDestination(key: string): ImportDestinationDef {
  const def = IMPORT_DESTINATIONS[key as ImportDestination];
  if (!def) throw new ApiError(400, "INVALID_DESTINATION", "Choose a supported import destination.");
  return def;
}

// ---------------------------------------------------------------------------
// File parsing
// ---------------------------------------------------------------------------

export function detectDelimiter(firstLine: string): string {
  const candidates = [",", "\t", ";"];
  let best = ",";
  let bestCount = -1;
  for (const d of candidates) {
    let count = 0;
    let inQuotes = false;
    for (const ch of firstLine) {
      if (ch === '"') inQuotes = !inQuotes;
      else if (!inQuotes && ch === d) count += 1;
    }
    if (count > bestCount) {
      best = d;
      bestCount = count;
    }
  }
  return best;
}

export function parseDelimited(text: string, delimiter?: string): Array<Record<string, string>> {
  const input = String(text || "").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const delim = delimiter || detectDelimiter(input.split("\n")[0] || "");
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delim) {
      row.push(cell);
      cell = "";
    } else if (ch === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  const nonEmpty = rows.filter((r) => r.some((c) => String(c).trim() !== ""));
  if (nonEmpty.length < 2) return [];
  const headers = nonEmpty[0].map((h, i) => String(h || `Column ${i + 1}`).trim());
  // Make duplicate headers safe and deterministic.
  const seen = new Map<string, number>();
  const safeHeaders = headers.map((h) => {
    const base = h || "Column";
    const n = (seen.get(base) || 0) + 1;
    seen.set(base, n);
    return n === 1 ? base : `${base} (${n})`;
  });
  return nonEmpty.slice(1).map((r) => {
    const obj: Record<string, string> = {};
    safeHeaders.forEach((h, i) => {
      obj[h] = String(r[i] ?? "");
    });
    return obj;
  });
}

export function parseJsonRows(text: string): Array<Record<string, unknown>> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(String(text || "").replace(/^\uFEFF/, ""));
  } catch {
    throw new ApiError(400, "INVALID_JSON", "The JSON file is malformed.");
  }
  if (Array.isArray(parsed)) return parsed.filter((r) => r && typeof r === "object" && !Array.isArray(r)) as Array<Record<string, unknown>>;
  if (parsed && typeof parsed === "object" && Array.isArray((parsed as any).records)) {
    return ((parsed as any).records as unknown[]).filter((r) => r && typeof r === "object" && !Array.isArray(r)) as Array<Record<string, unknown>>;
  }
  throw new ApiError(400, "INVALID_JSON", "JSON must be an array of records or an object with a records array.");
}

export function parseImportFile(fileName: string, content: string, delimiter?: string): Array<Record<string, unknown>> {
  const lower = fileName.toLowerCase();
  if (lower.endsWith(".json")) return parseJsonRows(content);
  if (lower.endsWith(".csv") || lower.endsWith(".tsv")) {
    const defaultDelim = lower.endsWith(".tsv") ? "\t" : undefined;
    const rows = parseDelimited(content, delimiter || defaultDelim);
    if (rows.length === 0) throw new ApiError(400, "EMPTY_FILE", "The file has no data rows.");
    return rows;
  }
  throw new ApiError(400, "UNSUPPORTED_FILE", "Supported upload formats are CSV, TSV and JSON. Use the Excel parser in the app for XLSX.");
}

export function isUnsafeFileName(name: string): boolean {
  return /[\\/]|\.\.|[\u0000-\u001f]/.test(name) || name.length > 200;
}

export function safeFileName(name: string): string {
  const base = String(name || "import").replace(/[\\/]/g, "_").replace(/[\u0000-\u001f]/g, "").trim().slice(0, 180);
  return base || "import";
}

// ---------------------------------------------------------------------------
// Column mapping and normalisation
// ---------------------------------------------------------------------------

function normHeader(h: string): string {
  return String(h || "").trim().toLowerCase().replace(/[^a-z0-9]/g, "");
}

export function suggestMapping(headers: string[], destination: ImportDestination): Record<string, string> {
  const def = getDestination(destination);
  const mapping: Record<string, string> = {};
  const used = new Set<string>();
  if (destination === "contacts" || destination === "leads") {
    const guessed = guessMapping(headers);
    if (destination === "contacts") {
      if (guessed.fullName) { mapping.fullName = guessed.fullName; used.add(guessed.fullName); }
      if (guessed.firstName) { mapping.firstName = guessed.firstName; used.add(guessed.firstName); }
      if (guessed.lastName) { mapping.lastName = guessed.lastName; used.add(guessed.lastName); }
      if (guessed.email) { mapping.email = guessed.email; used.add(guessed.email); }
      if (guessed.phone) { mapping.phone = guessed.phone; used.add(guessed.phone); }
      if (guessed.linkedinUrl) { mapping.linkedinUrl = guessed.linkedinUrl; used.add(guessed.linkedinUrl); }
      if (guessed.company) { mapping.company = guessed.company; used.add(guessed.company); }
      if (guessed.jobTitle) { mapping.title = guessed.jobTitle; used.add(guessed.jobTitle); }
      if (guessed.industry) { mapping.industry = guessed.industry; used.add(guessed.industry); }
      if (guessed.city) { mapping.city = guessed.city; used.add(guessed.city); }
      if (guessed.country) { mapping.country = guessed.country; used.add(guessed.country); }
    } else {
      if (guessed.fullName) { mapping.name = guessed.fullName; used.add(guessed.fullName); }
      if (guessed.email) { mapping.email = guessed.email; used.add(guessed.email); }
      if (guessed.phone) { mapping.phone = guessed.phone; used.add(guessed.phone); }
      if (guessed.company) { mapping.company = guessed.company; used.add(guessed.company); }
      if (guessed.jobTitle) { mapping.title = guessed.jobTitle; used.add(guessed.jobTitle); }
    }
  }
  for (const field of def.fields) {
    if (mapping[field.key]) continue;
    const aliases = [normHeader(field.key), ...field.aliases.map(normHeader)];
    const match = headers.find((h) => !used.has(h) && aliases.includes(normHeader(h)));
    if (match) {
      mapping[field.key] = match;
      used.add(match);
    }
  }
  return mapping;
}

export interface ImportIssue {
  rowNumber: number;
  field: string;
  category: string;
  message: string;
  originalValue: string;
  suggestedCorrection: string;
}

function clean(v: unknown, max = 500): string {
  return String(v ?? "").trim().slice(0, max);
}

function normalizeUrl(v: string): string {
  const s = v.trim();
  if (!s) return "";
  if (/^https?:\/\//i.test(s)) return s;
  if (/^[a-z0-9.-]+\.[a-z]{2,}/i.test(s)) return `https://${s}`;
  return s;
}

function normalizeDomain(v: string): string {
  return String(v || "")
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .split(/[/?#]/)[0]
    .slice(0, 180);
}

export function buildMappedRecord(
  raw: Record<string, unknown>,
  mapping: Record<string, string>,
  destination: ImportDestination
): { doc: Record<string, unknown>; errors: ImportIssue[]; rowNumber: number } {
  const def = getDestination(destination);
  const errors: ImportIssue[] = [];
  const doc: Record<string, unknown> = {};
  const rowNumber = Number(raw.__rowNumber || 0);
  const rawFor = (key: string) => (mapping[key] ? raw[mapping[key]] : undefined);
  for (const field of def.fields) {
    let value: unknown = rawFor(field.key);
    if (value === undefined || value === null) continue;
    if (field.type === "tags") {
      const tags = Array.isArray(value)
        ? value
        : String(value).split(/[;,]/);
      const cleaned = tags.map((t) => clean(t, 40)).filter(Boolean).slice(0, 30);
      if (cleaned.length) doc[field.key] = cleaned;
      continue;
    }
    if (field.type === "number") {
      const n = Number(String(value).replace(/[,₹$€£\s]/g, ""));
      if (!Number.isFinite(n)) {
        errors.push({ rowNumber, field: field.key, category: "invalid_type", message: `${field.label} must be a number.`, originalValue: clean(value), suggestedCorrection: "" });
      } else {
        doc[field.key] = n;
      }
      continue;
    }
    let s = clean(value, field.key === "notes" ? 4000 : 300);
    if (!s) continue;
    if (field.type === "email") {
      s = s.toLowerCase();
      if (!validateEmailFormat(s).syntaxValid) {
        errors.push({ rowNumber, field: field.key, category: "invalid_email", message: "Email address format is invalid.", originalValue: s, suggestedCorrection: "" });
      }
    }
    if (field.type === "phone") {
      if (!validatePhoneFormat(s).validFormat) {
        errors.push({ rowNumber, field: field.key, category: "invalid_phone", message: "Phone number format is invalid.", originalValue: s, suggestedCorrection: "" });
      }
    }
    if (field.type === "url") {
      s = normalizeUrl(s);
      if (field.key === "website" && !/^https?:\/\/[^\s]+$/i.test(s)) {
        errors.push({ rowNumber, field: field.key, category: "invalid_url", message: "Website URL format is invalid.", originalValue: s, suggestedCorrection: "" });
      }
      if (field.key === "linkedinUrl" && !/linkedin\.com\/(in|company)\//i.test(s)) {
        errors.push({ rowNumber, field: field.key, category: "invalid_url", message: "LinkedIn URL format is invalid.", originalValue: s, suggestedCorrection: "" });
      }
    }
    if (field.key === "domain") s = normalizeDomain(s);
    if (field.key === "currency") s = s.toUpperCase().slice(0, 8);
    doc[field.key] = s;
  }

  if (destination === "contacts") {
    if (!doc.fullName && (doc.firstName || doc.lastName)) doc.fullName = [doc.firstName, doc.lastName].filter(Boolean).join(" ").trim();
    delete doc.firstName;
    delete doc.lastName;
    if (!doc.fullName) errors.push({ rowNumber, field: "fullName", category: "missing_required", message: "Contact name is required.", originalValue: "", suggestedCorrection: "" });
    doc.leadStatus = doc.leadStatus || "New";
    if (!doc.source) doc.source = "Bulk import";
  }
  if (destination === "companies" || destination === "accounts") {
    if (!doc.name) errors.push({ rowNumber, field: "name", category: "missing_required", message: "Company name is required.", originalValue: "", suggestedCorrection: "" });
    if (!doc.domain && doc.website) doc.domain = normalizeDomain(String(doc.website));
  }
  if (destination === "leads") {
    if (!doc.name) errors.push({ rowNumber, field: "name", category: "missing_required", message: "Lead name is required.", originalValue: "", suggestedCorrection: "" });
    doc.status = doc.status || "New";
    if (!doc.source) doc.source = "Bulk import";
    doc.value = Number(doc.value || 0) || 0;
  }
  if (destination === "opportunities") {
    if (!doc.name) errors.push({ rowNumber, field: "name", category: "missing_required", message: "Opportunity name is required.", originalValue: "", suggestedCorrection: "" });
    doc.stage = doc.stage || "New Opportunity";
    doc.value = Number(doc.value || 0) || 0;
    if (doc.probability !== undefined) doc.probability = Math.min(100, Math.max(0, Number(doc.probability) || 0));
  }
  return { doc, errors, rowNumber };
}

export function internalRecord(type: ImportDestination, doc: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...doc };
  if (type === "contacts" || type === "leads") {
    out.emailLower = String(doc.email || "").trim().toLowerCase();
    out.phoneKey = phoneKey(String(doc.phone || ""));
  }
  if (type === "companies" || type === "accounts") {
    out.domainLower = normalizeDomain(String(doc.domain || ""));
  }
  out.tokens = tokenize(
    doc.fullName,
    doc.name,
    doc.title,
    doc.company,
    doc.email,
    doc.notes,
    doc.industry,
    doc.city,
    doc.country,
    Array.isArray(doc.tags) ? doc.tags.join(" ") : doc.tags
  );
  return out;
}

export function rowKey(type: ImportDestination, doc: Record<string, unknown>): string {
  const external = clean(doc.externalId, 120);
  if (external) return `ext:${external.toLowerCase()}`;
  if (type === "contacts" || type === "leads") {
    const email = clean(doc.email, 200).toLowerCase();
    const phone = phoneKey(clean(doc.phone, 60));
    const name = clean(type === "contacts" ? doc.fullName : doc.name, 200).toLowerCase();
    const company = clean(doc.company, 200).toLowerCase();
    return email ? `email:${email}` : phone ? `phone:${phone}` : `name:${name}|${company}`;
  }
  if (type === "companies" || type === "accounts") {
    const domain = normalizeDomain(clean(doc.domain, 180));
    return domain ? `domain:${domain}` : `name:${clean(doc.name, 200).toLowerCase()}`;
  }
  return `name:${clean(doc.name, 200).toLowerCase()}|${clean(doc.company, 200).toLowerCase()}`;
}

// ---------------------------------------------------------------------------
// Job analysis and storage
// ---------------------------------------------------------------------------

export interface ImportOptions {
  duplicateAction: "skip" | "update" | "upsert" | "create";
  updateMode: "all" | "empty" | "selected";
  updateFields: string[];
  ownerId?: string;
  source?: string;
  tags?: string[];
  defaultStage?: string;
}

export const DEFAULT_IMPORT_OPTIONS: ImportOptions = {
  duplicateAction: "skip",
  updateMode: "all",
  updateFields: [],
};

export interface ImportRowPrepared {
  rowNumber: number;
  raw: Record<string, unknown>;
  doc: Record<string, unknown>;
  errors: ImportIssue[];
  duplicateInFile: boolean;
  existingId: string;
  existingMatch: boolean;
  importId: string;
}

export interface ImportJobDoc {
  id: string;
  orgId: string;
  userId: string;
  userEmail: string;
  destination: ImportDestination;
  collection: string;
  fileName: string;
  sourceType: string;
  status: string;
  options: ImportOptions;
  mapping: Record<string, string>;
  fields: Array<{ key: string; label: string; required: boolean; mappedTo: string }>;
  headers: string[];
  totalRows: number;
  totalChunks: number;
  processedRows: number;
  importedRows: number;
  updatedRows: number;
  duplicateRows: number;
  skippedRows: number;
  invalidRows: number;
  failedRows: number;
  expectedNew: number;
  expectedUpdates: number;
  createdAt: string;
  startedAt: string;
  completedAt: string;
  updatedAt: string;
  error: string;
  retryCount: number;
}

function importIdFor(def: ImportDestinationDef, row: ImportRowPrepared): string {
  const key = rowKey(def.key, row.doc);
  return `imp_${hashKey(key)}`;
}

export async function analyzeImport(
  env: Env,
  input: {
    orgId: string;
    userId: string;
    userEmail: string;
    destination: ImportDestination;
    fileName: string;
    sourceType: string;
    rows: Array<Record<string, unknown>>;
    mapping?: Record<string, string>;
    options?: Partial<ImportOptions>;
  }
): Promise<ImportJobDoc> {
  const def = getDestination(input.destination);
  if (!Array.isArray(input.rows) || input.rows.length === 0) throw new ApiError(400, "EMPTY_FILE", "The file has no data rows.");
  if (input.rows.length > MAX_IMPORT_ROWS) {
    throw new ApiError(413, "IMPORT_TOO_LARGE", `This import has ${input.rows.length} rows. The current limit is ${MAX_IMPORT_ROWS} rows per import.`);
  }
  const headers = Object.keys(input.rows[0] || {}).slice(0, 100);
  const mapping = input.mapping && Object.keys(input.mapping).length > 0 ? input.mapping : suggestMapping(headers, input.destination);
  const options: ImportOptions = { ...DEFAULT_IMPORT_OPTIONS, ...(input.options || {}) };
  options.updateFields = Array.isArray(options.updateFields) ? options.updateFields.map(String) : [];
  const now = nowIso();
  const jobId = randomId("impjob");

  const prepared: ImportRowPrepared[] = [];
  const seen = new Map<string, number>();
  for (let i = 0; i < input.rows.length; i++) {
    const raw = { ...input.rows[i], __rowNumber: i + 2 };
    const { doc, errors } = buildMappedRecord(raw, mapping, input.destination);
    const key = rowKey(input.destination, doc);
    const previousRow = seen.get(key);
    const duplicateInFile = previousRow !== undefined;
    if (!previousRow) seen.set(key, i + 2);
    const row: ImportRowPrepared = {
      rowNumber: i + 2,
      raw: { ...input.rows[i] },
      doc,
      errors,
      duplicateInFile,
      existingId: "",
      existingMatch: false,
      importId: "",
    };
    row.importId = importIdFor(def, row);
    prepared.push(row);
  }

  // Detect existing CRM records within the same organisation only.
  const validRows = prepared.filter((r) => r.errors.length === 0 && !r.duplicateInFile);
  const existingIds = new Set<string>();
  for (let i = 0; i < validRows.length; i += 100) {
    const batch = validRows.slice(i, i + 100);
    const docs = await getDocs(env, batch.map((r) => `orgs/${input.orgId}/${def.collection}/${r.importId}`));
    docs.forEach((d, idx) => {
      if (d) {
        batch[idx].existingMatch = true;
        batch[idx].existingId = batch[idx].importId;
        existingIds.add(batch[idx].importId);
      }
    });
  }
  // Catch manually created records by email/domain.
  if (input.destination === "contacts" || input.destination === "leads") {
    const emails = validRows.map((r) => String(r.doc.email || "").toLowerCase()).filter(Boolean);
    const found = new Map<string, string>();
    for (let i = 0; i < emails.length; i += 30) {
      const batch = emails.slice(i, i + 30);
      try {
        const rowsFound = await runQuery<Record<string, unknown>>(
          env,
          {
            from: [{ collectionId: def.collection }],
            where: { fieldFilter: { field: { fieldPath: "emailLower" }, op: "IN", value: { arrayValue: { values: batch.map((e) => ({ stringValue: e })) } } } },
            limit: 30,
          },
          `orgs/${input.orgId}`
        );
        for (const f of rowsFound) found.set(String(f.data.emailLower || ""), String(f.id));
      } catch {
        // Query may need an index or fail in tests; deterministic IDs still work.
      }
    }
    for (const r of validRows) {
      const e = String(r.doc.email || "").toLowerCase();
      if (e && found.has(e) && !r.existingMatch) {
        r.existingMatch = true;
        r.existingId = found.get(e) || "";
      }
    }
  }
  if (input.destination === "companies" || input.destination === "accounts") {
    const domains = validRows.map((r) => String(r.doc.domainLower || "")).filter(Boolean);
    const found = new Map<string, string>();
    for (let i = 0; i < domains.length; i += 30) {
      const batch = domains.slice(i, i + 30);
      try {
        const rowsFound = await runQuery<Record<string, unknown>>(
          env,
          {
            from: [{ collectionId: def.collection }],
            where: { fieldFilter: { field: { fieldPath: "domainLower" }, op: "IN", value: { arrayValue: { values: batch.map((d) => ({ stringValue: d })) } } } },
            limit: 30,
          },
          `orgs/${input.orgId}`
        );
        for (const f of rowsFound) found.set(String(f.data.domainLower || ""), String(f.id));
      } catch {
        // ignore
      }
    }
    for (const r of validRows) {
      const d = String(r.doc.domainLower || "");
      if (d && found.has(d) && !r.existingMatch) {
        r.existingMatch = true;
        r.existingId = found.get(d) || "";
      }
    }
  }

  const invalidRows = prepared.filter((r) => r.errors.length > 0).length;
  const duplicateRows = prepared.filter((r) => r.errors.length === 0 && (r.duplicateInFile || r.existingMatch)).length;
  const expectedUpdates = prepared.filter((r) => r.errors.length === 0 && r.existingMatch).length;
  const expectedNew = prepared.filter((r) => r.errors.length === 0 && !r.existingMatch && !r.duplicateInFile).length;

  const job: ImportJobDoc = {
    id: jobId,
    orgId: input.orgId,
    userId: input.userId,
    userEmail: input.userEmail,
    destination: input.destination,
    collection: def.collection,
    fileName: safeFileName(input.fileName),
    sourceType: input.sourceType,
    status: "awaiting_confirmation",
    options,
    mapping,
    fields: def.fields.map((f) => ({ key: f.key, label: f.label, required: Boolean(f.required), mappedTo: mapping[f.key] || "" })),
    headers,
    totalRows: prepared.length,
    totalChunks: Math.ceil(prepared.length / CHUNK_SIZE),
    processedRows: 0,
    importedRows: 0,
    updatedRows: 0,
    duplicateRows,
    skippedRows: 0,
    invalidRows,
    failedRows: 0,
    expectedNew,
    expectedUpdates,
    createdAt: now,
    startedAt: "",
    completedAt: "",
    updatedAt: now,
    error: "",
    retryCount: 0,
  };

  const jobWrites: Write[] = [createWrite(env, `import_jobs/${jobId}`, job as unknown as Record<string, unknown>)];
  for (let i = 0; i < prepared.length; i += CHUNK_SIZE) {
    const chunkIndex = Math.floor(i / CHUNK_SIZE);
    const rows = prepared.slice(i, i + CHUNK_SIZE);
    jobWrites.push(
      createWrite(env, `import_jobs/${jobId}/chunks/${chunkIndex}`, {
        index: chunkIndex,
        status: "pending",
        rows,
        error: "",
        updatedAt: now,
      })
    );
  }
  // Firestore batches support 500 writes; 5000 rows create at most 102 writes.
  for (let i = 0; i < jobWrites.length; i += 400) {
    await commit(env, jobWrites.slice(i, i + 400));
  }
  return job;
}

export async function processImportJob(env: Env, jobId: string): Promise<void> {
  const jobDoc = await getDoc(env, `import_jobs/${jobId}`);
  if (!jobDoc) return;
  const job = { ...(jobDoc.data as unknown as ImportJobDoc), id: jobId };
  if (job.status === "cancelled" || job.status === "completed" || job.status === "awaiting_confirmation") return;
  const def = getDestination(job.destination);
  const startedAt = job.startedAt || nowIso();
  await commit(env, [updateWrite(env, `import_jobs/${jobId}`, { status: "processing", startedAt, updatedAt: nowIso() })]);

  for (let chunkIndex = 0; chunkIndex < job.totalChunks; chunkIndex++) {
    const fresh = await getDoc(env, `import_jobs/${jobId}`);
    if (fresh && ["cancelled", "completed"].includes(String(fresh.data.status || ""))) {
      return;
    }
    const chunkDoc = await getDoc(env, `import_jobs/${jobId}/chunks/${chunkIndex}`);
    if (!chunkDoc) continue;
    const chunk = chunkDoc.data as { index: number; status: string; rows: ImportRowPrepared[] };
    if (chunk.status === "completed") continue;

    const rows = Array.isArray(chunk.rows) ? chunk.rows : [];
    const existingIdsToFetch = rows.filter((r) => r.existingId && r.errors.length === 0).map((r) => `orgs/${job.orgId}/${def.collection}/${r.existingId}`);
    const existingDocs = existingIdsToFetch.length ? await getDocs(env, existingIdsToFetch) : [];
    const existingById = new Map<string, Record<string, unknown>>();
    existingIdsToFetch.forEach((path, idx) => {
      const d = existingDocs[idx];
      if (d) existingById.set(path.split("/").pop() || "", d.data as Record<string, unknown>);
    });

    const pending: Array<{ write: Write; row: ImportRowPrepared; kind: "imported" | "updated" }> = [];
    const updates: Record<string, number> = { processed: 0, imported: 0, updated: 0, duplicate: 0, skipped: 0, invalid: 0, failed: 0 };
    const errorsOut: ImportIssue[] = [];
    const now = nowIso();

    for (const row of rows) {
      if (["done", "invalid", "skipped"].includes(String((row as any).status || ""))) continue;
      updates.processed += 1;
      if (row.errors.length > 0) {
        updates.invalid += 1;
        (row as any).status = "invalid";
        errorsOut.push(...row.errors);
        continue;
      }
      const isDuplicate = row.duplicateInFile || row.existingMatch;
      if (isDuplicate) updates.duplicate += 1;

      const existing = row.existingId ? existingById.get(row.existingId) : undefined;
      const action = job.options.duplicateAction || "skip";
      let targetId = row.existingId || row.importId;
      let isUpdate = Boolean(existing);
      if (isDuplicate && action === "skip") {
        updates.skipped += 1;
        (row as any).status = "skipped";
        continue;
      }
      if (isDuplicate && action === "update" && !existing) {
        updates.skipped += 1;
        (row as any).status = "skipped";
        continue;
      }
      if (isDuplicate && action === "create") {
        targetId = randomId("imp");
        isUpdate = false;
      }
      if (isDuplicate && action === "upsert" && !existing) {
        isUpdate = false;
      }

      let doc: Record<string, unknown> = { ...row.doc };
      const allowedKeys = new Set(def.fields.map((f) => f.key).filter((k) => !["externalId", "firstName", "lastName"].includes(k)));
      if (job.options.ownerId) doc.ownerId = job.options.ownerId;
      if (job.options.source) doc.source = job.options.source;
      if (job.options.tags && job.options.tags.length) {
        const existingTags = Array.isArray(doc.tags) ? doc.tags.map(String) : [];
        doc.tags = Array.from(new Set([...existingTags, ...job.options.tags])).slice(0, 30);
      }
      if (job.options.defaultStage && job.destination === "opportunities") doc.stage = job.options.defaultStage;

      let write: Write;
      if (isUpdate && existing) {
        const merged: Record<string, unknown> = { ...existing };
        const updateFields = new Set(job.options.updateFields || []);
        for (const [k, v] of Object.entries(doc)) {
          if (!allowedKeys.has(k)) continue;
          if (job.options.updateMode === "selected" && !updateFields.has(k)) continue;
          if (job.options.updateMode === "empty") {
            const cur = existing[k];
            const empty = cur === undefined || cur === null || (typeof cur === "string" && cur.trim() === "") || (Array.isArray(cur) && cur.length === 0);
            if (!empty) continue;
          }
          merged[k] = v;
        }
        merged.importJobId = job.id;
        merged.importSourceFile = job.fileName;
        merged.importSourceRow = row.rowNumber;
        merged.importedBy = job.userId;
        merged.importedAt = now;
        merged.sourceType = job.sourceType;
        merged.orgId = job.orgId;
        merged.updatedAt = now;
        write = updateWrite(env, `orgs/${job.orgId}/${def.collection}/${targetId}`, internalRecord(job.destination, merged));
      } else {
        doc.importJobId = job.id;
        doc.importSourceFile = job.fileName;
        doc.importSourceRow = row.rowNumber;
        doc.importedBy = job.userId;
        doc.importedAt = now;
        doc.sourceType = job.sourceType;
        doc.orgId = job.orgId;
        doc.createdAt = now;
        doc.updatedAt = now;
        if (job.destination === "contacts") doc.leadStatus = doc.leadStatus || "New";
        if (job.destination === "leads") doc.status = doc.status || "New";
        if (job.destination === "opportunities") doc.stage = doc.stage || "New Opportunity";
        write = createWrite(env, `orgs/${job.orgId}/${def.collection}/${targetId}`, internalRecord(job.destination, doc));
      }
      if (isUpdate) updates.updated += 1;
      else updates.imported += 1;
      pending.push({ write, row, kind: isUpdate ? "updated" : "imported" });
    }

    if (pending.length) {
      try {
        await commit(env, pending.map((p) => p.write));
        pending.forEach((p) => ((p.row as any).status = "done"));
      } catch {
        // Retry one by one so one bad row does not discard the whole chunk.
        for (const p of pending) {
          try {
            await commit(env, [p.write]);
            (p.row as any).status = "done";
          } catch {
            (p.row as any).status = "failed";
            updates.failed += 1;
            updates[p.kind] -= 1;
          }
        }
      }
    }

    const current = await getDoc(env, `import_jobs/${jobId}`);
    const curData = (current?.data as unknown as ImportJobDoc) || job;
    const next = {
      processedRows: (Number(curData.processedRows) || 0) + updates.processed,
      importedRows: (Number(curData.importedRows) || 0) + updates.imported,
      updatedRows: (Number(curData.updatedRows) || 0) + updates.updated,
      duplicateRows: Number(curData.duplicateRows) || 0,
      skippedRows: (Number(curData.skippedRows) || 0) + updates.skipped,
      invalidRows: Number(curData.invalidRows) || 0,
      failedRows: (Number(curData.failedRows) || 0) + updates.failed,
      updatedAt: now,
    };
    await commit(env, [
      updateWrite(env, `import_jobs/${jobId}/chunks/${chunkIndex}`, { status: updates.failed > 0 ? "failed" : "completed", rows, error: errorsOut.length ? errorsOut[0].message : "", updatedAt: now }),
      updateWrite(env, `import_jobs/${jobId}`, next),
    ]);
    if (errorsOut.length) {
      await commit(env, [createWrite(env, `import_jobs/${jobId}/errors/chunk_${chunkIndex}`, { rows: errorsOut, createdAt: now })]);
    }
  }

  const finalDoc = await getDoc(env, `import_jobs/${jobId}`);
  if (!finalDoc) return;
  const finalData = finalDoc.data as unknown as ImportJobDoc;
  if (String(finalData.status || "") === "cancelled") return;
  const failed = Number(finalData.failedRows || 0) > 0;
  const invalid = Number(finalData.invalidRows || 0) > 0;
  await commit(env, [
    updateWrite(env, `import_jobs/${jobId}`, {
      status: failed || invalid ? "partially_completed" : "completed",
      completedAt: nowIso(),
      updatedAt: nowIso(),
    }),
  ]);
}

export async function processQueuedImportJobs(env: Env): Promise<void> {
  try {
    const rows = await runQuery<Record<string, unknown>>(env, { from: [{ collectionId: "import_jobs" }], limit: 20 }, "");
    for (const row of rows) {
      const job = row.data as unknown as ImportJobDoc;
      if (job.status === "queued" || (job.status === "processing" && Number(job.processedRows || 0) < Number(job.totalRows || 0))) {
        await processImportJob(env, String(row.id));
      }
    }
  } catch {
    // Best effort; the next scheduled run retries.
  }
}

export async function collectImportErrors(env: Env, jobId: string, limit = 5000): Promise<ImportIssue[]> {
  const jobDoc = await getDoc(env, `import_jobs/${jobId}`);
  if (!jobDoc) return [];
  const totalChunks = Number((jobDoc.data as any).totalChunks || 0);
  const issues: ImportIssue[] = [];
  for (let i = 0; i < totalChunks && issues.length < limit; i++) {
    const chunkDoc = await getDoc(env, `import_jobs/${jobId}/chunks/${i}`);
    if (!chunkDoc) continue;
    const rows = (chunkDoc.data.rows as ImportRowPrepared[]) || [];
    for (const row of rows) {
      if (row.errors?.length) issues.push(...row.errors);
      if (issues.length >= limit) break;
    }
    const errDoc = await getDoc(env, `import_jobs/${jobId}/errors/chunk_${i}`);
    const stored = (errDoc?.data?.rows as ImportIssue[]) || [];
    if (stored.length && !rows.some((r) => r.errors?.length)) issues.push(...stored);
  }
  return issues;
}

export function csvCell(value: unknown): string {
  let s = String(value ?? "");
  if (/^[=+\-@]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function errorReportCsv(issues: ImportIssue[]): string {
  const header = ["rowNumber", "field", "category", "message", "originalValue", "suggestedCorrection"];
  const lines = [header.join(",")];
  for (const issue of issues) {
    lines.push(header.map((k) => csvCell((issue as unknown as Record<string, unknown>)[k])).join(","));
  }
  return lines.join("\n");
}
