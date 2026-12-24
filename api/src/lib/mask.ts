// Masking helpers. Protected data is masked on the server, before any response
// is built. The browser never receives the full name, email, phone or LinkedIn URL
// of a locked prospect.

export function maskName(fullName: string): string {
  const parts = String(fullName || "").trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "";
  return parts
    .map((p) => (p.length <= 1 ? p : p[0].toUpperCase() + "*".repeat(Math.min(12, Math.max(1, p.length - 1)))))
    .join(" ");
}

export function maskEmail(email: string): string {
  const value = String(email || "").trim();
  const at = value.indexOf("@");
  if (at <= 0) return "*****";
  const local = value.slice(0, at);
  const domain = value.slice(at + 1);
  const stars = "*".repeat(Math.min(12, Math.max(4, local.length - 1)));
  return `${local[0]}${stars}@${domain}`;
}

export function maskPhone(phone: string): string {
  const raw = String(phone || "").trim();
  const digits = raw.replace(/\D/g, "");
  if (digits.length < 6) return "XXXXX *****";
  const last5 = digits.slice(-5);
  let cc = "";
  if (raw.startsWith("+") && digits.length > 10) cc = digits.slice(0, digits.length - 10);
  else if (raw.startsWith("+") && digits.length > 7) cc = digits.slice(0, Math.max(1, digits.length - 7));
  return `${cc ? `+${cc} ` : ""}XXXXX ${last5}`;
}

export function maskLinkedIn(url: string): string {
  const value = String(url || "").trim();
  if (!value) return "";
  const m = value.match(/linkedin\.com\/in\/([^/?#]+)/i);
  const slug = m ? m[1] : value.split("/").filter(Boolean).pop() || "";
  if (!slug) return "linkedin.com/in/*****";
  return `linkedin.com/in/${slug[0]}${"*".repeat(Math.min(12, Math.max(1, slug.length - 1)))}`;
}

// Normalise a search query into lowercase word tokens for the Firestore
// `tokens` array (array-contains lookup).
export function tokenize(...values: unknown[]): string[] {
  const set = new Set<string>();
  for (const value of values) {
    const s = String(value ?? "").toLowerCase();
    for (const t of s.split(/[^a-z0-9@._+-]+/)) {
      if (t.length >= 2) set.add(t.slice(0, 40));
    }
  }
  return [...set].slice(0, 120);
}

export function phoneKey(phone: string): string {
  const d = String(phone || "").replace(/\D/g, "");
  return d.length >= 7 ? d.slice(-10) : "";
}

export function completenessScore(fields: Record<string, unknown>): number {
  const checks: Array<[boolean, number]> = [
    [Boolean(fields.title), 15],
    [Boolean(fields.company), 15],
    [Boolean(fields.industry), 10],
    [Boolean(fields.city), 10],
    [Boolean(fields.country), 10],
    [Boolean(fields.email), 20],
    [Boolean(fields.phone), 10],
    [Boolean(fields.linkedinUrl), 10],
  ];
  return Math.min(100, checks.reduce((sum, [ok, pts]) => sum + (ok ? pts : 0), 0));
}
