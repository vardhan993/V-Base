// Contact verification helpers. These checks never claim that a mailbox or
// phone is active unless a real verification provider confirmed it. Free
// checks are limited to syntax, format, role/disposable classification and
// DNS MX lookups (through DNS-over-HTTPS). No external provider is called.

import { fetchWithTimeout } from "./timeout";
import { getCircuitBreaker } from "./circuitBreaker";

export type EmailStatus = "verified" | "valid_format" | "risky" | "invalid" | "unverified" | "not_found";
export type PhoneStatus = "verified" | "valid_format" | "invalid" | "unverified" | "not_found";

const EMAIL_RE = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;

const DISPOSABLE_DOMAINS = new Set([
  "mailinator.com",
  "guerrillamail.com",
  "10minutemail.com",
  "tempmail.com",
  "temp-mail.org",
  "yopmail.com",
  "throwawaymail.com",
  "trashmail.com",
  "sharklasers.com",
  "getnada.com",
  "dispostable.com",
  "maildrop.cc",
  "fakeinbox.com",
  "mintemail.com",
  "moakt.com",
  "emailondeck.com",
  "spamgourmet.com",
  "mailnesia.com",
]);

const ROLE_PREFIXES = new Set([
  "admin",
  "info",
  "sales",
  "support",
  "contact",
  "hello",
  "help",
  "billing",
  "accounts",
  "hr",
  "jobs",
  "careers",
  "marketing",
  "office",
  "team",
  "noreply",
  "no-reply",
  "postmaster",
  "webmaster",
  "abuse",
  "enquiry",
  "enquiries",
  "service",
  "services",
]);

export const EMAIL_STATUS_LABELS: Record<EmailStatus, string> = {
  verified: "Verified",
  valid_format: "Valid format",
  risky: "Risky",
  invalid: "Invalid",
  unverified: "Unverified",
  not_found: "Not found",
};

export const PHONE_STATUS_LABELS: Record<PhoneStatus, string> = {
  verified: "Verified",
  valid_format: "Valid format",
  invalid: "Invalid",
  unverified: "Unverified",
  not_found: "Not found",
};

export interface EmailFormatResult {
  email: string;
  syntaxValid: boolean;
  status: EmailStatus;
  label: string;
  domain: string;
  disposable: boolean;
  roleBased: boolean;
  reason: string;
  mailboxVerified: false;
}

export function validateEmailFormat(raw: string): EmailFormatResult {
  const email = String(raw || "").trim().toLowerCase();
  const at = email.lastIndexOf("@");
  const local = at > 0 ? email.slice(0, at) : "";
  const domain = at > 0 ? email.slice(at + 1) : "";
  const base: EmailFormatResult = {
    email,
    syntaxValid: false,
    status: "invalid",
    label: EMAIL_STATUS_LABELS.invalid,
    domain,
    disposable: false,
    roleBased: false,
    reason: "Email address is empty or has an invalid format.",
    mailboxVerified: false,
  };
  if (!email || email.length > 254 || !at || !EMAIL_RE.test(email)) return base;
  const disposable = DISPOSABLE_DOMAINS.has(domain.toLowerCase());
  const roleBased = ROLE_PREFIXES.has(local.toLowerCase());
  base.syntaxValid = true;
  base.disposable = disposable;
  base.roleBased = roleBased;
  if (disposable) {
    base.status = "risky";
    base.label = EMAIL_STATUS_LABELS.risky;
    base.reason = "Disposable email domains are risky for outreach.";
  } else if (roleBased) {
    base.status = "risky";
    base.label = EMAIL_STATUS_LABELS.risky;
    base.reason = "Role-based address (not a named person).";
  } else {
    base.status = "valid_format";
    base.label = EMAIL_STATUS_LABELS.valid_format;
    base.reason = "Syntax and domain format are valid. Mailbox is not verified.";
  }
  return base;
}

export interface MxResult {
  checked: boolean;
  hasMx: boolean;
  records: string[];
  error: string;
}

// DNS-over-HTTPS MX lookup using Cloudflare's public resolver. This only shows
// that the domain can receive mail; it does not prove that a mailbox exists.
export async function checkDomainMx(domain: string): Promise<MxResult> {
  const clean = String(domain || "").trim().toLowerCase();
  if (!/^[a-z0-9.-]{2,253}$/.test(clean) || clean.startsWith("-") || clean.endsWith("-")) {
    return { checked: false, hasMx: false, records: [], error: "Invalid domain." };
  }
  const breaker = getCircuitBreaker("dns-mx", { failureThreshold: 3, recoveryMs: 30_000 });
  if (!breaker.canExecute()) {
    return { checked: false, hasMx: false, records: [], error: "DNS lookup is temporarily paused. Try again shortly." };
  }
  try {
    const res = await fetchWithTimeout(
      `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(clean)}&type=MX`,
      { headers: { Accept: "application/dns-json" } },
      5000
    );
    if (!res.ok) {
      breaker.recordFailure();
      return { checked: false, hasMx: false, records: [], error: `DNS lookup failed (${res.status}).` };
    }
    const json = (await res.json()) as { Status?: number; Answer?: Array<{ type?: number; data?: string }> };
    const records = (json.Answer || [])
      .filter((a) => a.type === 15 && typeof a.data === "string")
      .map((a) => String(a.data).trim())
      .slice(0, 10);
    breaker.recordSuccess();
    return { checked: true, hasMx: records.length > 0, records, error: "" };
  } catch {
    breaker.recordFailure();
    return { checked: false, hasMx: false, records: [], error: "DNS lookup could not be completed." };
  }
}

export interface EmailVerifyResult extends EmailFormatResult {
  mx: MxResult;
  provider: "format_and_dns_only";
  note: string;
  checkedAt: string;
}

export async function verifyEmailAddress(raw: string): Promise<EmailVerifyResult> {
  const format = validateEmailFormat(raw);
  const mx: MxResult = format.domain
    ? await checkDomainMx(format.domain)
    : { checked: false, hasMx: false, records: [], error: "Missing domain." };
  if (!format.syntaxValid) return { ...format, mx, provider: "format_and_dns_only", note: format.reason, checkedAt: new Date().toISOString() };
  if (format.disposable || format.roleBased) {
    return { ...format, mx, provider: "format_and_dns_only", note: `${format.reason} ${mx.checked ? (mx.hasMx ? "Domain has MX records." : "Domain has no MX records.") : mx.error}`, checkedAt: new Date().toISOString() };
  }
  let status: EmailStatus = format.status;
  let reason = format.reason;
  if (mx.checked && !mx.hasMx) {
    status = "invalid";
    reason = "The domain has no MX records, so it cannot receive email.";
  } else if (!mx.checked) {
    status = "unverified";
    reason = `Format is valid, but the MX lookup failed. ${mx.error}`;
  } else {
    reason = "Syntax is valid and the domain has MX records. No mailbox provider is configured, so the inbox is not verified.";
  }
  return {
    ...format,
    mx,
    status,
    label: EMAIL_STATUS_LABELS[status],
    reason,
    note: reason,
    provider: "format_and_dns_only",
    checkedAt: new Date().toISOString(),
  };
}

export interface PhoneFormatResult {
  input: string;
  normalized: string;
  status: PhoneStatus;
  label: string;
  validFormat: boolean;
  countryCode: string;
  digits: string;
  numberType: "unknown";
  reason: string;
}

export function validatePhoneFormat(raw: string): PhoneFormatResult {
  const input = String(raw || "").trim();
  const compact = input.replace(/[\s().-]/g, "");
  const hasPlus = compact.startsWith("+");
  const digits = compact.replace(/\D/g, "");
  // Common country calling codes (longest first) for basic identification.
  const codes = ["971", "966", "65", "61", "49", "44", "91", "81", "86", "1", "7", "33", "39", "34", "31", "41", "46", "47", "48", "27", "62", "60", "63", "66", "84", "92", "880", "94", "977", "234", "254", "353", "358", "45", "43", "32", "36", "30", "972", "968", "974", "973", "965"];
  let countryCode = "";
  if (hasPlus) {
    countryCode = codes.find((c) => digits.startsWith(c)) || "";
  }
  const base = {
    input,
    normalized: hasPlus ? `+${digits}` : digits,
    validFormat: false,
    countryCode,
    digits,
    numberType: "unknown" as const,
  };
  if (!digits || digits.length < 7 || digits.length > 15 || (!hasPlus && !/^[+\d\s().-]+$/.test(input))) {
    return { ...base, status: "invalid", label: PHONE_STATUS_LABELS.invalid, reason: "Phone number has an invalid format or length." };
  }
  if (hasPlus && !countryCode) {
    return { ...base, status: "unverified", label: PHONE_STATUS_LABELS.unverified, reason: "Country calling code is not in the supported list." };
  }
  if (digits.length < 10) {
    return { ...base, status: "invalid", label: PHONE_STATUS_LABELS.invalid, reason: "Phone number is too short to be a complete international number." };
  }
  return {
    ...base,
    validFormat: true,
    status: "valid_format",
    label: PHONE_STATUS_LABELS.valid_format,
    reason: hasPlus
      ? "Country code and number format look valid. Number activity is not verified."
      : "Number format looks valid. Add a + country code for identification. Number activity is not verified.",
  };
}
