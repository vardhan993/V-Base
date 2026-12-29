import type { ContactField, PlatformConfig } from "./config";
import { CONTACT_FIELDS, unlockCostFor } from "./config";
import { maskEmail, maskLinkedIn, maskName, maskPhone, tokenize, phoneKey, completenessScore } from "./mask";

export { CONTACT_FIELDS };
export type { ContactField };

export interface PublicProspect {
  id: string;
  maskedName: string;
  emailMasked: string;
  phoneMasked: string;
  linkedinMasked: string;
  hasEmail: boolean;
  hasPhone: boolean;
  hasLinkedIn: boolean;
  title: string;
  company: string;
  domain: string;
  industry: string;
  companySize: string;
  city: string;
  state: string;
  country: string;
  seniority: string;
  department: string;
  tags: string[];
  source: string;
  verificationStatus: string;
  completeness: number;
  category: string;
  unlockCost: number;
  active: boolean;
}

export interface ContactDetails {
  fullName: string;
  email: string;
  phone: string;
  linkedinUrl: string;
  title: string;
  company: string;
  domain: string;
  industry: string;
  companySize: string;
  city: string;
  state: string;
  country: string;
  source: string;
  verificationStatus: string;
}

// Allowlist projection: only masked/public fields leave the server for a
// locked prospect. Tokens and internal fields are not returned.
export function projectPublicProspect(id: string, data: Record<string, unknown>, config: PlatformConfig): PublicProspect {
  const category = String(data.category || "default");
  return {
    id,
    maskedName: String(data.maskedName || ""),
    emailMasked: String(data.emailMasked || ""),
    phoneMasked: String(data.phoneMasked || ""),
    linkedinMasked: String(data.linkedinMasked || ""),
    hasEmail: data.hasEmail === true,
    hasPhone: data.hasPhone === true,
    hasLinkedIn: data.hasLinkedIn === true,
    title: String(data.title || ""),
    company: String(data.company || ""),
    domain: String(data.domain || ""),
    industry: String(data.industry || ""),
    companySize: String(data.companySize || ""),
    city: String(data.city || ""),
    state: String(data.state || ""),
    country: String(data.country || ""),
    seniority: String(data.seniority || ""),
    department: String(data.department || ""),
    tags: Array.isArray(data.tags) ? (data.tags as unknown[]).map((t) => String(t)).slice(0, 30) : [],
    source: String(data.source || ""),
    verificationStatus: String(data.verificationStatus || "unverified"),
    completeness: Number(data.completeness || 0),
    category,
    unlockCost: unlockCostFor(config, category),
    active: data.active !== false,
  };
}

const FIELD_TO_CONTACT_KEY: Record<ContactField, keyof ContactDetails> = {
  fullName: "fullName",
  email: "email",
  phone: "phone",
  linkedin: "linkedinUrl",
};

// Returns the contact fields released for an unlock. Legacy unlock documents
// without a fields map mean every field was unlocked.
export function unlockedFieldsOf(unlockData: Record<string, unknown> | null | undefined): ContactField[] {
  if (!unlockData) return [];
  const fields = unlockData.fields;
  if (!fields || typeof fields !== "object") return [...CONTACT_FIELDS];
  const map = fields as Record<string, unknown>;
  return CONTACT_FIELDS.filter((f) => map[f] === true);
}

// Returns the fields that actually exist for a prospect (based on public flags).
export function availableFieldsOf(pubData: Record<string, unknown>): ContactField[] {
  const out: ContactField[] = [];
  if (pubData.maskedName || pubData.hasName !== false) out.push("fullName");
  if (pubData.hasEmail === true) out.push("email");
  if (pubData.hasPhone === true) out.push("phone");
  if (pubData.hasLinkedIn === true) out.push("linkedin");
  return out;
}

export function allFieldsMap(): Record<ContactField, boolean> {
  return { fullName: true, email: true, phone: true, linkedin: true };
}

// Projects only the unlocked fields. Locked fields are returned as empty strings.
export function contactFromPrivate(data: Record<string, unknown>, allowedFields?: ContactField[]): ContactDetails {
  const allowed = allowedFields ? new Set<ContactField>(allowedFields) : null;
  const pick = (field: ContactField, raw: unknown) => (allowed && !allowed.has(field) ? "" : String(raw || ""));
  void FIELD_TO_CONTACT_KEY;
  return {
    fullName: pick("fullName", data.fullName),
    email: pick("email", data.email),
    phone: pick("phone", data.phone),
    linkedinUrl: pick("linkedin", data.linkedinUrl),
    title: String(data.title || ""),
    company: String(data.company || ""),
    domain: String(data.domain || ""),
    industry: String(data.industry || ""),
    companySize: String(data.companySize || ""),
    city: String(data.city || ""),
    state: String(data.state || ""),
    country: String(data.country || ""),
    source: String(data.source || ""),
    verificationStatus: String(data.verificationStatus || "unverified"),
  };
}

// Build the two Firestore documents for one imported prospect:
//   - public doc: masked preview only (safe to return before unlock)
//   - private doc: protected contact details (never returned before unlock)
export function buildProspectDocs(input: Record<string, unknown>): {
  prospectId: string;
  publicDoc: Record<string, unknown>;
  privateDoc: Record<string, unknown>;
} {
  const fullName = String(input.fullName || input.name || "").trim();
  const email = String(input.email || "").trim().toLowerCase();
  const phone = String(input.phone || "").trim();
  const linkedinUrl = String(input.linkedinUrl || input.linkedin || "").trim();
  const title = String(input.title || "").trim();
  const company = String(input.company || "").trim();
  const domain = String(input.domain || "").trim().toLowerCase();
  const industry = String(input.industry || "").trim();
  const companySize = String(input.companySize || input.size || "").trim();
  const city = String(input.city || "").trim();
  const state = String(input.state || "").trim();
  const country = String(input.country || "").trim();
  const seniority = String(input.seniority || "").trim();
  const department = String(input.department || "").trim();
  const tags = Array.isArray(input.tags)
    ? (input.tags as unknown[]).map((t) => String(t).trim()).filter(Boolean).slice(0, 30)
    : String(input.tags || "")
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean)
        .slice(0, 30);
  const source = String(input.source || "import").trim();
  const verificationStatus = String(input.verificationStatus || "unverified").trim();
  const category = String(input.category || "default").trim();
  const completeness = completenessScore({ title, company, industry, city, country, email, phone, linkedinUrl });
  const now = new Date().toISOString();
  const prospectId =
    String(input.id || "").trim() ||
    (email
      ? `p_${phoneKey(email).slice(0, 6)}${hashKey(email).slice(0, 16)}`
      : `p_${hashKey([fullName, company, phone, linkedinUrl].join("|")).slice(0, 20)}`);

  const publicDoc: Record<string, unknown> = {
    maskedName: maskName(fullName),
    emailMasked: email ? maskEmail(email) : "",
    phoneMasked: phone ? maskPhone(phone) : "",
    linkedinMasked: linkedinUrl ? maskLinkedIn(linkedinUrl) : "",
    hasEmail: Boolean(email),
    hasPhone: Boolean(phone),
    hasLinkedIn: Boolean(linkedinUrl),
    title,
    company,
    domain,
    industry,
    companySize,
    city,
    state,
    country,
    seniority,
    department,
    tags,
    source,
    verificationStatus,
    completeness,
    category,
    tokens: tokenize(fullName, title, company, domain, industry, city, state, country, seniority, department, tags.join(" ")),
    active: input.active !== false,
    createdAt: now,
    updatedAt: now,
  };
  const privateDoc: Record<string, unknown> = {
    prospectId,
    fullName,
    email,
    phone,
    linkedinUrl,
    title,
    company,
    domain,
    industry,
    companySize,
    city,
    state,
    country,
    seniority,
    department,
    tags,
    source,
    verificationStatus,
    updatedAt: now,
  };
  return { prospectId, publicDoc, privateDoc };
}

// Deterministic short hash (FNV-1a, 64-bit-ish) for stable document IDs.
export function hashKey(value: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < value.length; i++) {
    const c = value.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 + c, 0x85ebca6b) >>> 0;
  }
  return (h1.toString(16).padStart(8, "0") + h2.toString(16).padStart(8, "0")).slice(0, 24);
}
