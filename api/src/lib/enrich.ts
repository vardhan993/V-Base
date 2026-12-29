// CSV enrichment logic: column mapping, validation, duplicate detection and
// matching against data the workspace is allowed to see (its own CRM records
// and already-unlocked V-Base prospects). No external enrichment provider is
// called, and protected contact fields are never exposed without an unlock.

import type { EnrichField, EnrichVerificationPolicy } from "./config";
import { validateEmailFormat, validatePhoneFormat } from "./verify";

export const INPUT_FIELDS = [
  "firstName",
  "lastName",
  "fullName",
  "company",
  "website",
  "domain",
  "jobTitle",
  "linkedinUrl",
  "email",
  "phone",
  "country",
  "city",
  "industry",
] as const;
export type InputField = (typeof INPUT_FIELDS)[number];

export const INPUT_FIELD_LABELS: Record<InputField, string> = {
  firstName: "First name",
  lastName: "Last name",
  fullName: "Full name",
  company: "Company",
  website: "Website",
  domain: "Company domain",
  jobTitle: "Job title",
  linkedinUrl: "LinkedIn URL",
  email: "Business email",
  phone: "Business phone",
  country: "Country",
  city: "City",
  industry: "Industry",
};

const ALIASES: Record<InputField, string[]> = {
  firstName: ["firstname", "first", "fname", "givenname"],
  lastName: ["lastname", "last", "lname", "surname", "familyname"],
  fullName: ["fullname", "name", "contactname", "person", "fullnamecontact"],
  company: ["company", "companyname", "organization", "organisation", "account", "employer", "org"],
  website: ["website", "url", "companywebsite", "web", "site", "weburl"],
  domain: ["domain", "companydomain", "website_domain"],
  jobTitle: ["jobtitle", "title", "role", "position", "designation", "job"],
  linkedinUrl: ["linkedin", "linkedinurl", "linkedinprofile", "linkedinprofileurl", "linkedinlink"],
  email: ["email", "emailaddress", "businessemail", "workemail", "mail", "emailid"],
  phone: ["phone", "phonenumber", "businessphone", "mobile", "telephone", "mobilenumber", "contactnumber"],
  country: ["country", "nation"],
  city: ["city", "town", "location"],
  industry: ["industry", "sector", "vertical"],
};

export function normalizeHeader(header: string): string {
  return String(header || "").trim().toLowerCase().replace(/[^a-z0-9]/g, "");
}

// Guesses which uploaded column maps to each V-Base input field.
export function guessMapping(headers: string[]): Partial<Record<InputField, string>> {
  const mapping: Partial<Record<InputField, string>> = {};
  const used = new Set<string>();
  for (const field of INPUT_FIELDS) {
    const aliases = [normalizeHeader(field), ...ALIASES[field]];
    const match = headers.find((h) => !used.has(h) && aliases.includes(normalizeHeader(h)));
    if (match) {
      mapping[field] = match;
      used.add(match);
    }
  }
  return mapping;
}

export interface InputRecord {
  firstName: string;
  lastName: string;
  fullName: string;
  company: string;
  website: string;
  domain: string;
  jobTitle: string;
  linkedinUrl: string;
  email: string;
  phone: string;
  country: string;
  city: string;
  industry: string;
}

function clean(value: unknown, max = 240): string {
  return String(value ?? "").trim().slice(0, max);
}

export function domainFrom(raw: string): string {
  const s = String(raw || "").trim().toLowerCase();
  if (!s) return "";
  const noScheme = s.replace(/^https?:\/\//, "").replace(/^www\./, "");
  return noScheme.split(/[/?#]/)[0].slice(0, 180);
}

export function normalizeRow(raw: Record<string, unknown>, mapping: Partial<Record<InputField, string>>): InputRecord {
  const pick = (field: InputField): string => {
    const source = mapping[field];
    return source ? clean(raw[source]) : "";
  };
  const firstName = pick("firstName");
  const lastName = pick("lastName");
  const fullName = pick("fullName") || [firstName, lastName].filter(Boolean).join(" ").trim();
  const email = pick("email").toLowerCase();
  const website = pick("website");
  const domain = pick("domain") || domainFrom(website) || (email.includes("@") ? domainFrom(email.split("@").pop() || "") : "");
  return {
    firstName,
    lastName,
    fullName,
    company: pick("company"),
    website,
    domain,
    jobTitle: pick("jobTitle"),
    linkedinUrl: pick("linkedinUrl"),
    email,
    phone: pick("phone"),
    country: pick("country"),
    city: pick("city"),
    industry: pick("industry"),
  };
}

export function normalizeRows(rows: Array<Record<string, unknown>>, mapping?: Partial<Record<InputField, string>>): InputRecord[] {
  return rows.map((raw) => normalizeRow(raw, mapping || {}));
}

export interface ValidationResult {
  valid: boolean;
  errors: string[];
}

export function validateInput(record: InputRecord): ValidationResult {
  const errors: string[] = [];
  if (!record.fullName && !record.email && !record.company) {
    errors.push("Record needs a full name, business email or company.");
  }
  if (record.email && !validateEmailFormat(record.email).syntaxValid) {
    errors.push("Business email format is invalid.");
  }
  if (record.phone && !validatePhoneFormat(record.phone).validFormat) {
    errors.push("Business phone format is invalid.");
  }
  if (record.linkedinUrl && !/^https?:\/\/(www\.)?linkedin\.com\/(in|company)\/[A-Za-z0-9_%.-]+/i.test(record.linkedinUrl) && !/^linkedin\.com\/(in|company)\//i.test(record.linkedinUrl)) {
    errors.push("LinkedIn URL format is invalid.");
  }
  if (record.website && !/^(https?:\/\/)?[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+(\/\S*)?$/.test(record.website)) {
    errors.push("Website format is invalid.");
  }
  const hasValidEmail = Boolean(record.email && validateEmailFormat(record.email).syntaxValid);
  return { valid: Boolean(record.fullName || hasValidEmail || record.company), errors };
}

function phoneDigits(phone: string): string {
  return String(phone || "").replace(/\D/g, "");
}

// Keys used to detect duplicate rows inside the upload.
export function recordDuplicateKeys(record: InputRecord): string[] {
  const keys: string[] = [];
  if (record.email && validateEmailFormat(record.email).syntaxValid) keys.push(`email:${record.email.toLowerCase()}`);
  const digits = phoneDigits(record.phone);
  if (digits.length >= 7) keys.push(`phone:${digits}`);
  if (record.domain && record.fullName) keys.push(`domain_name:${record.domain}|${record.fullName.toLowerCase()}`);
  if (record.linkedinUrl) {
    const slug = record.linkedinUrl.toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/+$/, "");
    keys.push(`linkedin:${slug}`);
  }
  if (!keys.length && record.fullName && record.company) keys.push(`name_company:${record.fullName.toLowerCase()}|${record.company.toLowerCase()}`);
  return keys;
}

export interface ExistingIndex {
  emails: Set<string>;
  phones: Set<string>;
  domains: Set<string>;
  companyNames: Set<string>;
}

export function buildExistingIndex(contacts: Array<Record<string, unknown>>, leads: Array<Record<string, unknown>>, companies: Array<Record<string, unknown>>): ExistingIndex {
  const index: ExistingIndex = { emails: new Set(), phones: new Set(), domains: new Set(), companyNames: new Set() };
  for (const row of [...contacts, ...leads]) {
    const email = clean(row.email).toLowerCase();
    if (email) index.emails.add(email);
    const digits = phoneDigits(clean(row.phone));
    if (digits.length >= 7) index.phones.add(digits);
    const domain = domainFrom(clean(row.domain) || clean(row.website) || (email.includes("@") ? email.split("@").pop() || "" : ""));
    if (domain) index.domains.add(domain);
  }
  for (const row of companies) {
    const name = clean(row.name).toLowerCase();
    if (name) index.companyNames.add(name);
    const domain = domainFrom(clean(row.domain) || clean(row.website));
    if (domain) index.domains.add(domain);
  }
  return index;
}

export function existingDuplicateReason(record: InputRecord, index: ExistingIndex): string {
  if (record.email && index.emails.has(record.email.toLowerCase())) return "existing contact with this email";
  const digits = phoneDigits(record.phone);
  if (digits.length >= 7 && index.phones.has(digits)) return "existing contact with this phone";
  // A named person at an existing company is a new contact, not a duplicate.
  // Company-only rows are duplicates when the company/domain already exists.
  if (!record.fullName && !record.email && !record.phone) {
    if (record.domain && index.domains.has(record.domain)) return "existing company or contact with this domain";
    if (record.company && index.companyNames.has(record.company.toLowerCase())) return "existing company with this name";
  }
  return "";
}

export interface EnrichContext {
  contacts: Array<Record<string, unknown>>;
  leads: Array<Record<string, unknown>>;
  companies: Array<Record<string, unknown>>;
  // Public (masked) V-Base prospect documents. Never contains protected fields.
  prospects: Array<Record<string, unknown> & { id: string }>;
  // Prospects this workspace has unlocked, with only the releaseable fields.
  unlocked: Array<{ prospectId: string; fields: Record<string, unknown>; privateData: Record<string, unknown> }>;
}

export type EnrichedStatus = "enriched" | "already_present" | "not_found" | "unverified";

export interface FieldResult {
  field: EnrichField;
  label: string;
  status: EnrichedStatus;
  value: string;
  source: string;
  verification: "valid_format" | "source_match" | "none";
  chargeable: boolean;
  note: string;
}

export const ENRICH_FIELD_LABELS: Record<EnrichField, string> = {
  email: "Business email",
  phone: "Business phone",
  linkedin: "LinkedIn profile",
  website: "Company website",
  company: "Company",
  jobTitle: "Job title",
  location: "Location",
  industry: "Industry",
  companySize: "Company size",
};

function lower(v: unknown): string {
  return clean(v).toLowerCase();
}

function targetValueOf(record: InputRecord, field: EnrichField): string {
  switch (field) {
    case "email":
      return record.email;
    case "phone":
      return record.phone;
    case "linkedin":
      return record.linkedinUrl;
    case "website":
      return record.website || record.domain;
    case "company":
      return record.company;
    case "jobTitle":
      return record.jobTitle;
    case "location":
      return [record.city, record.country].filter(Boolean).join(", ");
    case "industry":
      return record.industry;
    case "companySize":
      return "";
  }
}

function joinLocation(...parts: unknown[]): string {
  return parts.map((p) => clean(p)).filter(Boolean).join(", ");
}

interface Candidate {
  value: string;
  source: string;
  verification: "valid_format" | "source_match";
}

interface MatchSet {
  company: Record<string, unknown> | null;
  prospect: (Record<string, unknown> & { id: string }) | null;
  contact: Record<string, unknown> | null;
  unlocked: { prospectId: string; fields: Record<string, unknown>; privateData: Record<string, unknown> } | null;
}

function findMatches(record: InputRecord, ctx: EnrichContext): MatchSet {
  const domain = record.domain ? domainFrom(record.domain) : domainFrom(record.website) || domainFrom((record.email.split("@")[1] || ""));
  const companyLower = lower(record.company);
  const fullNameLower = lower(record.fullName);
  const emailLower = lower(record.email);
  const digits = phoneDigits(record.phone);

  const company =
    ctx.companies.find((c) => (domain && domainFrom(clean(c.domain) || clean(c.website)) === domain) || (companyLower && lower(c.name) === companyLower)) || null;

  const publicProspect =
    ctx.prospects.find((p) => (domain && domainFrom(clean(p.domain)) === domain) || (companyLower && lower(p.company) === companyLower)) || null;

  const workspaceContact =
    ctx.contacts.find((c) => {
      if (emailLower && lower(c.email) === emailLower) return true;
      const d = phoneDigits(clean(c.phone));
      if (digits.length >= 7 && d === digits) return true;
      return Boolean(fullNameLower && lower(c.fullName) === fullNameLower && companyLower && lower(c.company) === companyLower);
    }) ||
    ctx.leads.find((c) => {
      if (emailLower && lower(c.email) === emailLower) return true;
      const d = phoneDigits(clean(c.phone));
      if (digits.length >= 7 && d === digits) return true;
      return Boolean(fullNameLower && (lower(c.name) === fullNameLower || lower(c.fullName) === fullNameLower) && companyLower && lower(c.company) === companyLower);
    }) ||
    null;

  const unlocked =
    ctx.unlocked.find((u) => {
      if (publicProspect && u.prospectId === publicProspect.id) return true;
      if (emailLower && lower(u.privateData.email) === emailLower) return true;
      if (digits.length >= 7 && phoneDigits(clean(u.privateData.phone)) === digits) return true;
      const nameMatch = fullNameLower && lower(u.privateData.fullName) === fullNameLower;
      if (!nameMatch) return false;
      const uDomain = domainFrom(clean(u.privateData.domain));
      return Boolean((domain && uDomain === domain) || (companyLower && lower(u.privateData.company) === companyLower));
    }) || null;

  return { company, prospect: publicProspect, contact: workspaceContact, unlocked };
}

function candidateFor(field: EnrichField, match: MatchSet): Candidate | null {
  const { company, prospect, contact, unlocked } = match;
  const unlockedField = (name: "email" | "phone" | "linkedin" | "fullName") => Boolean(unlocked && unlocked.fields[name] === true && unlocked.privateData[name]);
  const priv = unlocked?.privateData || {};

  switch (field) {
    case "email": {
      const fromWorkspace = contact ? clean(contact.email) : "";
      if (fromWorkspace) {
        const v = validateEmailFormat(fromWorkspace);
        if (v.syntaxValid && !v.roleBased) return { value: v.email, source: "workspace_crm", verification: "valid_format" };
      }
      if (unlockedField("email")) {
        const v = validateEmailFormat(clean(priv.email));
        if (v.syntaxValid && !v.roleBased) return { value: v.email, source: "vbase_unlocked_prospect", verification: "valid_format" };
      }
      return null;
    }
    case "phone": {
      const fromWorkspace = contact ? clean(contact.phone) : "";
      if (fromWorkspace && validatePhoneFormat(fromWorkspace).validFormat) {
        return { value: fromWorkspace, source: "workspace_crm", verification: "valid_format" };
      }
      if (unlockedField("phone") && validatePhoneFormat(clean(priv.phone)).validFormat) {
        return { value: clean(priv.phone), source: "vbase_unlocked_prospect", verification: "valid_format" };
      }
      return null;
    }
    case "linkedin": {
      const normalize = (url: string) => (/^https?:\/\//i.test(url) ? url : `https://${url.replace(/^\/+/, "")}`);
      const fromWorkspace = contact ? clean(contact.linkedinUrl) : "";
      if (fromWorkspace) {
        const url = normalize(fromWorkspace);
        if (/^https?:\/\/(www\.)?linkedin\.com\/(in|company)\//i.test(url)) return { value: url, source: "workspace_crm", verification: "valid_format" };
      }
      if (unlockedField("linkedin")) {
        const url = normalize(clean(priv.linkedinUrl));
        if (/^https?:\/\/(www\.)?linkedin\.com\/(in|company)\//i.test(url)) return { value: url, source: "vbase_unlocked_prospect", verification: "valid_format" };
      }
      return null;
    }
    case "website": {
      const domain = domainFrom(clean(company?.domain) || clean(company?.website) || clean(prospect?.domain) || clean(priv.domain));
      const website = clean(company?.website);
      if (website && /^(https?:\/\/)?[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+/.test(website)) {
        return { value: /^https?:\/\//i.test(website) ? website : `https://${website}`, source: "workspace_crm", verification: "source_match" };
      }
      if (domain) return { value: `https://${domain}`, source: company ? "workspace_crm" : "vbase_public_index", verification: "source_match" };
      return null;
    }
    case "company": {
      const name = clean(company?.name) || clean(prospect?.company) || (unlocked ? clean(priv.company) : "");
      if (!name) return null;
      return { value: name, source: company ? "workspace_crm" : unlocked && clean(priv.company) ? "vbase_unlocked_prospect" : "vbase_public_index", verification: "source_match" };
    }
    case "jobTitle": {
      const title = clean(contact?.title) || clean(prospect?.title) || (unlocked ? clean(priv.title) : "");
      if (!title) return null;
      return { value: title, source: contact ? "workspace_crm" : unlocked && clean(priv.title) ? "vbase_unlocked_prospect" : "vbase_public_index", verification: "source_match" };
    }
    case "location": {
      const location =
        joinLocation(company?.city, company?.country) ||
        joinLocation(prospect?.city, prospect?.country) ||
        joinLocation(contact?.city, contact?.country) ||
        joinLocation(priv.city, priv.country);
      if (!location) return null;
      const source = company ? "workspace_crm" : prospect ? "vbase_public_index" : unlocked ? "vbase_unlocked_prospect" : "workspace_crm";
      return { value: location, source, verification: "source_match" };
    }
    case "industry": {
      const industry = clean(company?.industry) || clean(prospect?.industry) || clean(priv.industry);
      if (!industry) return null;
      return { value: industry, source: company ? "workspace_crm" : prospect ? "vbase_public_index" : "vbase_unlocked_prospect", verification: "source_match" };
    }
    case "companySize": {
      const size = clean(company?.size) || clean(company?.companySize) || clean(prospect?.companySize) || clean(priv.companySize);
      if (!size) return null;
      return { value: size, source: company ? "workspace_crm" : prospect ? "vbase_public_index" : "vbase_unlocked_prospect", verification: "source_match" };
    }
  }
}

export function enrichRecord(
  record: InputRecord,
  ctx: EnrichContext,
  selectedFields: EnrichField[],
  overwrite: boolean,
  policy: EnrichVerificationPolicy = "format_valid"
): Partial<Record<EnrichField, FieldResult>> {
  const match = findMatches(record, ctx);
  const out: Partial<Record<EnrichField, FieldResult>> = {};
  for (const field of selectedFields) {
    const label = ENRICH_FIELD_LABELS[field];
    const existing = targetValueOf(record, field);
    if (existing && !overwrite) {
      out[field] = { field, label, status: "already_present", value: existing, source: "uploaded_csv", verification: "none", chargeable: false, note: "Existing value kept. Enable overwrite to replace it." };
      continue;
    }
    const candidate = candidateFor(field, match);
    if (!candidate) {
      out[field] = { field, label, status: "not_found", value: "", source: "none", verification: "none", chargeable: false, note: "No matching value in workspace data or unlocked prospects." };
      continue;
    }
    if (existing && candidate.value.trim().toLowerCase() === existing.trim().toLowerCase()) {
      out[field] = { field, label, status: "already_present", value: existing, source: candidate.source, verification: candidate.verification, chargeable: false, note: "Matched value is identical to the uploaded value." };
      continue;
    }
    const verifiedOk = policy === "format_valid" ? true : candidate.verification === "source_match";
    const note =
      field === "email" || field === "phone" || field === "linkedin"
        ? "Enriched from authorised V-Base data. Format checked; no external provider verified it."
        : "Enriched from authorised V-Base or workspace data.";
    out[field] = {
      field,
      label,
      status: "enriched",
      value: candidate.value,
      source: candidate.source,
      verification: candidate.verification,
      chargeable: verifiedOk,
      note,
    };
  }
  return out;
}

export function targetPresent(record: InputRecord, field: EnrichField): boolean {
  return Boolean(targetValueOf(record, field));
}
