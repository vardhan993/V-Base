// Referral partner helpers: partner identity, duplicate keys, commission math,
// payout masking and CSV helpers. All money and earnings use integers.

import type { Env } from "../env";
import type { PartnerWalletDoc, UserDoc } from "./types";
import type { PlatformConfig, ReferralConfig } from "./config";
import { mergeReferralConfig } from "./config";
import { nowIso, randomId } from "./http";
import { commit, createWrite, FsError, getDoc, listCollection, runQuery, updateWrite, docName, type ListResult, type Write } from "./firebase";
import { hashKey } from "./prospects";

export const UNITS_PER_CREDIT = 100; // 1 credit = 100 earnings units (0.01 credit)

export type PartnerStatus = "pending" | "active" | "rejected" | "suspended";
export type PartnerLeadStatus = "submitted" | "under_review" | "approved" | "rejected" | "duplicate" | "suspended";
export type WithdrawalStatus = "pending" | "approved" | "rejected" | "paid" | "failed";

export interface PartnerDoc {
  id: string;
  uid: string;
  email: string;
  name: string;
  phone?: string;
  companyName?: string;
  country?: string;
  city?: string;
  partnerCode: string;
  status: PartnerStatus;
  tier: string;
  statusReason?: string;
  appliedAt: string;
  reviewedAt?: string | null;
  reviewedBy?: string | null;
  declarationAcceptedAt?: string;
  updatedAt: string;
}

export interface PartnerLeadDoc {
  id: string;
  contributorId: string;
  contributorUid: string;
  contributorEmail: string;
  contributorName: string;
  companyName: string;
  website: string;
  domain: string;
  industry: string;
  companySize: string;
  country: string;
  state: string;
  city: string;
  contactName: string;
  jobTitle: string;
  email: string;
  phone: string;
  linkedinUrl: string;
  source: string;
  description: string;
  category: string;
  dataSourceDeclaration: boolean;
  privacyNoticeAcknowledged: boolean;
  prohibitedDataConfirmed: boolean;
  declarationVersion: string;
  declaredAt: string;
  status: PartnerLeadStatus;
  statusReason?: string;
  duplicateOf?: string;
  duplicateMatches?: string[];
  prospectId?: string;
  flagged?: boolean;
  flagReason?: string;
  flaggedAt?: string;
  submittedAt: string;
  updatedAt: string;
  approvedAt?: string;
  approvedBy?: string;
  statusHistory?: Array<{ status: string; at: string; by: string; reason?: string }>;
}

export interface PayoutDetails {
  method: "bank" | "upi";
  accountHolderName: string;
  bankName?: string;
  accountNumber?: string;
  ifsc?: string;
  upiId?: string;
  updatedAt: string;
}

export function defaultWallet(now = nowIso()): PartnerWalletDoc {
  return {
    pendingUnits: 0,
    approvedUnits: 0,
    reservedUnits: 0,
    lifetimeUnits: 0,
    paidUnits: 0,
    reversedUnits: 0,
    paidPaise: 0,
    frozen: false,
    updatedAt: now,
  };
}

export async function getPartnerWallet(env: Env, partnerId: string, create = false): Promise<{ wallet: PartnerWalletDoc; doc: Awaited<ReturnType<typeof getDoc>> }> {
  const doc = await getDoc(env, `partners/${partnerId}/wallet/current`);
  if (doc) {
    const raw = doc.data as unknown as Partial<PartnerWalletDoc>;
    const wallet: PartnerWalletDoc = { ...defaultWallet(String(raw.updatedAt || nowIso())), ...raw };
    return { wallet, doc };
  }
  const wallet = defaultWallet();
  if (create) {
    try {
      await commit(env, [createWrite(env, `partners/${partnerId}/wallet/current`, wallet as unknown as Record<string, unknown>)]);
    } catch (err) {
      if (!(err instanceof FsError && (err.status === 409 || err.status === 400))) throw err;
    }
  }
  return { wallet, doc: null };
}

export function availableUnits(wallet: PartnerWalletDoc): number {
  return Math.max(0, (wallet.approvedUnits || 0) - (wallet.reservedUnits || 0));
}

export function availablePaise(wallet: PartnerWalletDoc, config: Pick<ReferralConfig, "creditToInrPaise">): number {
  return Math.floor((availableUnits(wallet) * config.creditToInrPaise) / UNITS_PER_CREDIT);
}

export function reservationUnits(amountPaise: number, config: Pick<ReferralConfig, "creditToInrPaise">): number {
  return Math.ceil((amountPaise * UNITS_PER_CREDIT) / Math.max(1, config.creditToInrPaise));
}

export function unitsToPaise(units: number, paisePerCredit: number): number {
  return Math.floor((Math.max(0, units) * Math.max(0, paisePerCredit)) / UNITS_PER_CREDIT);
}

export function effectiveRateBps(config: ReferralConfig, tierId: string | undefined, category: string | undefined): { rateBps: number; source: "category" | "tier" | "default"; tierId: string } {
  const tier = config.tiers.find((t) => t.id === tierId) || config.tiers[0];
  const resolvedTierId = tier?.id || "starter";
  const cat = String(category || "").trim();
  if (cat && typeof config.categoryRates[cat] === "number") {
    return { rateBps: clampBps(config.categoryRates[cat]), source: "category", tierId: resolvedTierId };
  }
  if (tier) return { rateBps: clampBps(tier.commissionBps), source: "tier", tierId: resolvedTierId };
  return { rateBps: clampBps(config.defaultCommissionBps), source: "default", tierId: resolvedTierId };
}

function clampBps(value: number): number {
  const n = Number.isFinite(value) ? Math.round(value) : 0;
  return Math.min(10_000, Math.max(0, n));
}

export interface CommissionCalcInput {
  credits: number;
  rateBps: number;
  allowFractionalCredits: boolean;
  minUnits?: number;
  maxUnits?: number | null;
}

export interface CommissionCalcResult {
  totalUnits: number;
  commissionUnits: number;
  platformRetainedUnits: number;
  rateBps: number;
}

// Integer-only commission calculation. A customer payment of `credits` credits
// is `credits * 100` smallest units. No floating-point money arithmetic.
export function calcCommissionUnits(input: CommissionCalcInput): CommissionCalcResult {
  const credits = Math.max(0, Math.round(Number(input.credits) || 0));
  const totalUnits = credits * UNITS_PER_CREDIT;
  const rateBps = clampBps(input.rateBps);
  let units = Math.floor((totalUnits * rateBps) / 10_000);
  if (!input.allowFractionalCredits) {
    units = Math.floor(units / UNITS_PER_CREDIT) * UNITS_PER_CREDIT;
  }
  if (typeof input.minUnits === "number" && input.minUnits > 0) {
    units = Math.max(units, Math.round(input.minUnits));
  }
  if (typeof input.maxUnits === "number" && input.maxUnits >= 0) {
    units = Math.min(units, Math.round(input.maxUnits));
  }
  units = Math.min(Math.max(0, units), totalUnits);
  return { totalUnits, commissionUnits: units, platformRetainedUnits: totalUnits - units, rateBps };
}

export function calcCommissionForPartner(
  config: PlatformConfig,
  partner: Pick<PartnerDoc, "tier">,
  category: string | undefined,
  credits: number
): CommissionCalcResult & { effectiveRateSource: string; tierId: string } {
  const ref = config.referral;
  const rate = effectiveRateBps(ref, partner.tier, category);
  const result = calcCommissionUnits({
    credits,
    rateBps: rate.rateBps,
    allowFractionalCredits: ref.allowFractionalCredits,
    minUnits: ref.minCommissionUnits,
    maxUnits: ref.maxCommissionUnits,
  });
  return { ...result, effectiveRateSource: rate.source, tierId: rate.tierId };
}

export function tierEligibility(config: ReferralConfig, approvedLeads: number, totalUnlocks: number) {
  const eligible = [...config.tiers]
    .filter((t) => approvedLeads >= t.minApprovedLeads && totalUnlocks >= t.minUnlocks)
    .sort((a, b) => b.commissionBps - a.commissionBps || b.minApprovedLeads - a.minApprovedLeads || b.minUnlocks - a.minUnlocks)[0];
  return eligible?.id || config.tiers[0]?.id || "starter";
}

// ---------------------------------------------------------------------------
// Duplicate detection keys and registry
// ---------------------------------------------------------------------------

export function normalizeEmail(email: string): string {
  return String(email || "").trim().toLowerCase();
}

export function normalizePhone(phone: string): string {
  const digits = String(phone || "").replace(/\D/g, "");
  return digits.length >= 7 ? digits.slice(-10) : "";
}

export function extractDomain(website: string): string {
  const raw = String(website || "").trim().toLowerCase();
  if (!raw) return "";
  try {
    const withProto = /^https?:\/\//.test(raw) ? raw : `https://${raw}`;
    const host = new URL(withProto).hostname.toLowerCase();
    return host.replace(/^www\./, "");
  } catch {
    return raw.replace(/^https?:\/\//, "").replace(/^www\./, "").split("/")[0];
  }
}

export function normalizeLinkedIn(url: string): string {
  const raw = String(url || "").trim().toLowerCase();
  if (!raw) return "";
  const match = raw.match(/linkedin\.com\/(?:in|pub)\/([^/?#]+)/);
  if (match) return match[1].replace(/\/+$/, "");
  return raw.replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/+$/, "");
}

export function normalizeCompany(name: string): string {
  return String(name || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .slice(0, 120);
}

export interface LeadDedupeKeys {
  keys: string[];
  emailKey: string;
  phoneKey: string;
  linkedinKey: string;
  domainKey: string;
  companyKey: string;
}

export function buildDedupeKeys(input: { email?: string; phone?: string; linkedinUrl?: string; website?: string; companyName?: string }): LeadDedupeKeys {
  const email = normalizeEmail(input.email || "");
  const phone = normalizePhone(input.phone || "");
  const linkedin = normalizeLinkedIn(input.linkedinUrl || "");
  const domain = extractDomain(input.website || "");
  const company = normalizeCompany(input.companyName || "");
  const emailKey = email ? `email:${email}` : "";
  const phoneKey = phone ? `phone:${phone}` : "";
  const linkedinKey = linkedin ? `linkedin:${linkedin}` : "";
  const domainKey = domain ? `domain:${domain}` : "";
  const companyKey = company ? `company:${company}` : "";
  return {
    emailKey,
    phoneKey,
    linkedinKey,
    domainKey,
    companyKey,
    keys: [emailKey, phoneKey, linkedinKey, domainKey, companyKey].filter(Boolean),
  };
}

export function registryDocId(key: string): string {
  return `key_${hashKey(key)}`;
}

export async function findRegistryMatch(
  env: Env,
  keys: LeadDedupeKeys,
  ownLeadId?: string
): Promise<{ leadId: string; partnerId: string; key: string; status: string } | null> {
  const paths = keys.keys.map((k) => `lead_registry/${registryDocId(k)}`);
  if (paths.length === 0) return null;
  const { getDocs } = await import("./firebase");
  const docs = await getDocs(env, paths);
  for (let i = 0; i < docs.length; i++) {
    const d = docs[i];
    if (!d) continue;
    const leadId = String(d.data.leadId || "");
    if (ownLeadId && leadId === ownLeadId) continue;
    return {
      leadId,
      partnerId: String(d.data.partnerId || ""),
      key: String(d.data.key || keys.keys[i]),
      status: String(d.data.status || ""),
    };
  }
  return null;
}

// Check existing imported/admin prospects too, so partner submissions cannot
// claim contacts that are already in the global database.
export async function findProspectDuplicate(
  env: Env,
  input: { email?: string; phone?: string; linkedinUrl?: string; website?: string; companyName?: string }
): Promise<{ id: string; source: string } | null> {
  const email = normalizeEmail(input.email || "");
  const phone = String(input.phone || "").trim();
  const linkedin = String(input.linkedinUrl || "").trim();
  const domain = extractDomain(input.website || "");
  const checks: Array<{ collection: string; field: string; value: string; source: string }> = [];
  if (email) checks.push({ collection: "prospect_private", field: "email", value: email, source: "email" });
  if (phone) checks.push({ collection: "prospect_private", field: "phone", value: phone, source: "phone" });
  if (linkedin) checks.push({ collection: "prospect_private", field: "linkedinUrl", value: linkedin, source: "linkedin" });
  if (domain) checks.push({ collection: "prospects", field: "domain", value: domain, source: "domain" });
  for (const c of checks) {
    try {
      const rows = await runQuery<Record<string, unknown>>(env, {
        from: [{ collectionId: c.collection }],
        where: { fieldFilter: { field: { fieldPath: c.field }, op: "EQUAL", value: { stringValue: c.value } } },
        limit: 1,
      });
      if (rows.length > 0) return { id: rows[0].id, source: c.source };
    } catch {
      // Best effort; the registry enforces partner-to-partner uniqueness.
    }
  }
  return null;
}

export async function findDuplicates(
  env: Env,
  keys: LeadDedupeKeys,
  ownLeadId?: string,
  input?: { email?: string; phone?: string; linkedinUrl?: string; website?: string; companyName?: string }
): Promise<{ leadId: string; partnerId: string; key: string; source: string } | null> {
  const reg = await findRegistryMatch(env, keys, ownLeadId);
  if (reg) return { ...reg, source: "partner-lead" };
  if (input) {
    const existing = await findProspectDuplicate(env, input);
    if (existing) return { leadId: existing.id, partnerId: "", key: existing.source, source: "prospect" };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Partner lookup / auth helpers
// ---------------------------------------------------------------------------

export async function getPartnerForUser(env: Env, uid: string): Promise<PartnerDoc | null> {
  let partnerId = "";
  const map = await getDoc(env, `partner_uids/${uid}`);
  if (map) partnerId = String(map.data.partnerId || "");
  if (!partnerId) {
    const user = await getDoc(env, `users/${uid}`);
    partnerId = String((user?.data as Partial<UserDoc> | undefined)?.partnerId || "");
  }
  if (!partnerId) return null;
  const doc = await getDoc(env, `partners/${partnerId}`);
  if (!doc) return null;
  return { ...(doc.data as unknown as PartnerDoc), id: partnerId };
}

export function partnerAgent(partner: PartnerDoc) {
  return { uid: partner.uid, email: partner.email, partnerId: partner.id };
}

export async function writePlatformAudit(
  env: Env,
  actor: { uid: string; email: string },
  action: string,
  target = "",
  meta?: Record<string, unknown>
): Promise<void> {
  try {
    await commit(env, [
      createWrite(env, `platform_audit/${randomId("paud")}`, {
        actorId: actor.uid,
        actorEmail: actor.email,
        action,
        target,
        meta: meta || {},
        createdAt: nowIso(),
      }),
    ]);
  } catch {
    console.error("platform_audit_failed", { action });
  }
}

// ---------------------------------------------------------------------------
// Financial transaction + partner ledger helpers
// ---------------------------------------------------------------------------

export interface FinancialTxInput {
  id: string;
  type: string;
  status: string;
  userId?: string;
  orgId?: string;
  partnerId?: string;
  leadId?: string;
  unlockId?: string;
  creditsDeducted?: number;
  commissionRateBps?: number;
  commissionUnits?: number;
  partnerEarningsUnits?: number;
  platformRetainedUnits?: number;
  currency?: string;
  conversionRate?: number;
  amountPaise?: number;
  reason?: string;
  relatedTransactionId?: string;
  paymentReference?: string;
  createdAt?: string;
  createdBy?: string;
  extra?: Record<string, unknown>;
}

export function financialTxWrite(env: Env, input: FinancialTxInput): Write {
  const now = input.createdAt || nowIso();
  return createWrite(env, `financial_transactions/${input.id}`, {
    id: input.id,
    transactionId: input.id,
    type: input.type,
    status: input.status,
    userId: input.userId || "",
    orgId: input.orgId || "",
    partnerId: input.partnerId || "",
    leadId: input.leadId || "",
    unlockId: input.unlockId || "",
    creditsDeducted: Math.max(0, Math.round(input.creditsDeducted || 0)),
    commissionRateBps: Math.max(0, Math.round(input.commissionRateBps || 0)),
    commissionUnits: Math.max(0, Math.round(input.commissionUnits || 0)),
    partnerEarningsUnits: Math.round(input.partnerEarningsUnits || 0),
    platformRetainedUnits: Math.round(input.platformRetainedUnits || 0),
    currency: input.currency || "INR",
    conversionRate: Math.max(0, Math.round(input.conversionRate || 0)),
    amountPaise: Math.round(input.amountPaise || 0),
    reason: input.reason || "",
    relatedTransactionId: input.relatedTransactionId || "",
    paymentReference: input.paymentReference || "",
    createdAt: now,
    createdBy: input.createdBy || input.userId || "",
    ...(input.extra || {}),
  });
}

export function partnerLedgerWrite(env: Env, partnerId: string, entryId: string, data: Record<string, unknown>): Write {
  return createWrite(env, `partners/${partnerId}/ledger/${entryId}`, {
    id: entryId,
    partnerId,
    ...data,
  });
}

export function partnerWalletWrite(env: Env, partnerId: string, data: Record<string, unknown>, precondition?: { updateTime: string }): Write {
  return updateWrite(env, `partners/${partnerId}/wallet/current`, data, precondition);
}

// ---------------------------------------------------------------------------
// Payout masking / validation
// ---------------------------------------------------------------------------

export function maskAccountNumber(value: string): string {
  const s = String(value || "").replace(/\s+/g, "");
  if (!s) return "";
  return s.length <= 4 ? "****" : `${"*".repeat(Math.max(4, s.length - 4))}${s.slice(-4)}`;
}

export function maskUpi(value: string): string {
  const s = String(value || "").trim();
  const at = s.indexOf("@");
  if (at <= 0) return s ? "****" : "";
  const user = s.slice(0, at);
  const visible = user.length <= 2 ? user.slice(0, 1) : user.slice(0, 2);
  return `${visible}${"*".repeat(Math.max(3, user.length - visible.length))}${s.slice(at)}`;
}

export function payoutSummary(payout: PayoutDetails | null | undefined): Record<string, unknown> | null {
  if (!payout) return null;
  if (payout.method === "upi") {
    return { method: "upi", accountHolderName: payout.accountHolderName, upiIdMasked: maskUpi(payout.upiId || "") };
  }
  return {
    method: "bank",
    accountHolderName: payout.accountHolderName,
    bankName: payout.bankName || "",
    accountNumberMasked: maskAccountNumber(payout.accountNumber || ""),
    ifscMasked: payout.ifsc ? maskAccountNumber(payout.ifsc) : "",
  };
}

// ---------------------------------------------------------------------------
// Generic collection reader (bounded pages) and CSV helper
// ---------------------------------------------------------------------------

export async function collectCollection(env: Env, path: string, max = 1000): Promise<Array<Record<string, unknown> & { id: string }>> {
  const out: Array<Record<string, unknown> & { id: string }> = [];
  let token: string | undefined;
  for (let page = 0; page < Math.ceil(max / 100) + 1 && out.length < max; page++) {
    const res: ListResult = await listCollection(env, path, Math.min(100, max - out.length), token);
    for (const d of res.docs) {
      const id = d.name.split("/").pop() || "";
      out.push({ ...d.data, id });
      if (out.length >= max) break;
    }
    if (!res.nextPageToken || res.docs.length === 0) break;
    token = res.nextPageToken;
  }
  return out;
}

export async function runSingleQuery(env: Env, collectionId: string, field: string, value: string, max = 100): Promise<Array<Record<string, unknown> & { id: string }>> {
  const rows = await runQuery<Record<string, unknown>>(env, {
    from: [{ collectionId }],
    where: { fieldFilter: { field: { fieldPath: field }, op: "EQUAL", value: { stringValue: value } } },
    limit: max,
  });
  return rows.map((r) => ({ ...r.data, id: r.id }));
}

function csvEscape(value: unknown): string {
  if (value === null || value === undefined) return "";
  const s = typeof value === "object" ? JSON.stringify(value) : String(value);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(rows: Array<Record<string, unknown>>): string {
  if (rows.length === 0) return "\uFEFF";
  const headers = new Set<string>();
  for (const row of rows) for (const k of Object.keys(row)) headers.add(k);
  const cols = [...headers];
  const lines = [cols.map(csvEscape).join(",")];
  for (const row of rows) lines.push(cols.map((c) => csvEscape(row[c])).join(","));
  return `\uFEFF${lines.join("\r\n")}\r\n`;
}

export function csvResponse(rows: Array<Record<string, unknown>>, filename: string): Response {
  return new Response(toCsv(rows), {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "no-store",
    },
  });
}

export function formatUnits(units: number): string {
  const n = Math.round(Number(units) || 0);
  const sign = n < 0 ? "-" : "";
  const abs = Math.abs(n);
  const whole = Math.floor(abs / UNITS_PER_CREDIT);
  const frac = abs % UNITS_PER_CREDIT;
  return `${sign}${whole}${frac ? `.${String(frac).padStart(2, "0").replace(/0$/, "")}` : ""}`;
}

export function formatPaise(paise: number): string {
  const n = Math.round(Number(paise) || 0);
  const sign = n < 0 ? "-" : "";
  const abs = Math.abs(n);
  const whole = Math.floor(abs / 100);
  const frac = abs % 100;
  return `${sign}${whole}.${String(frac).padStart(2, "0")}`;
}

// ---------------------------------------------------------------------------
// Customer acquisition (referral purchase) helpers
// ---------------------------------------------------------------------------

export function isSelfReferral(
  partner: Pick<PartnerDoc, "uid" | "email">,
  callerUid: string,
  callerEmail: string
): boolean {
  if (partner.uid && callerUid && partner.uid === callerUid) return true;
  if (partner.email && callerEmail && partner.email.toLowerCase() === callerEmail.toLowerCase()) return true;
  return false;
}

export function customerReferralRateBps(config: ReferralConfig, purchaseType = "credit"): number {
  const type = String(purchaseType || "credit").trim().toLowerCase();
  const rates = (config.customerReferralRatesByType || {}) as Record<string, number>;
  if (typeof rates[type] === "number") return clampBps(rates[type]);
  if (typeof rates[purchaseType] === "number") return clampBps(rates[purchaseType]);
  return clampBps(Number(config.customerReferralRateBps ?? 0));
}

export function isWithinCustomerReferralEligibility(
  attributedAt: string | undefined | null,
  eligibilityDays: number,
  now = nowIso()
): boolean {
  if (!attributedAt) return false;
  const start = Date.parse(String(attributedAt));
  if (!Number.isFinite(start)) return false;
  const days = Math.max(0, Math.round(Number(eligibilityDays) || 0));
  const end = start + days * 86400_000;
  const current = Date.parse(now);
  if (!Number.isFinite(current)) return false;
  return current <= end;
}

export function isRecurringPurchaseType(purchaseType: string): boolean {
  const t = String(purchaseType || "").trim().toLowerCase();
  return t.includes("renewal") || t.includes("subscription");
}

export function isWithinRecurringDuration(
  attributedAt: string | undefined | null,
  durationMonths: number,
  now = nowIso()
): boolean {
  if (!attributedAt) return false;
  const start = Date.parse(String(attributedAt));
  if (!Number.isFinite(start)) return false;
  const months = Math.max(0, Math.round(Number(durationMonths) || 0));
  const end = start + months * 30 * 86400_000;
  const current = Date.parse(now);
  if (!Number.isFinite(current)) return false;
  return current <= end;
}

export function customerReferralRecurringAllowed(
  config: ReferralConfig,
  attributedAt: string | undefined | null,
  renewalCount: number,
  purchaseType: string,
  now = nowIso()
): boolean {
  if (!isRecurringPurchaseType(purchaseType)) return true;
  if (!config.customerReferralRecurringEnabled) return false;
  if (!isWithinCustomerReferralEligibility(attributedAt, config.customerReferralEligibilityDays, now)) return false;
  if (!isWithinRecurringDuration(attributedAt, config.customerReferralRecurringDurationMonths, now)) return false;
  const cap = Math.max(0, Math.round(Number(config.customerReferralMaxRenewals) || 0));
  if (renewalCount >= cap) return false;
  return true;
}

export function calcPurchaseCommissionUnits(
  amountPaise: number,
  rateBps: number,
  creditToInrPaise: number
): number {
  const amount = Math.max(0, Math.round(Number(amountPaise) || 0));
  const rate = clampBps(rateBps);
  const commissionPaise = Math.floor((amount * rate) / 10_000);
  const units = Math.floor((commissionPaise * UNITS_PER_CREDIT) / Math.max(1, Math.round(Number(creditToInrPaise) || 1)));
  return Math.max(0, units);
}

void mergeReferralConfig;
void updateWrite;
void docName;
