import { Hono } from "hono";
import { z } from "zod";
import type { AppContext, AppEnv, Caller, PartnerWalletDoc } from "../lib/types";
import { ApiError, nowIso, randomId } from "../lib/http";
import {
  commit,
  createWrite,
  docName,
  FsError,
  getDoc,
  getDocs,
  listCollection,
  updateWrite,
  withId,
  type Write,
} from "../lib/firebase";
import { requireCaller } from "../lib/auth";
import { rateLimit } from "../lib/access";
import { getConfig, type ReferralConfig } from "../lib/config";
import {
  availablePaise,
  availableUnits,
  buildDedupeKeys,
  calcCommissionForPartner,
  collectCollection,
  csvResponse,
  defaultWallet,
  extractDomain,
  findDuplicates,
  formatPaise,
  formatUnits,
  getPartnerForUser,
  getPartnerWallet,
  normalizeEmail,
  partnerLedgerWrite,
  payoutSummary,
  registryDocId,
  reservationUnits,
  runSingleQuery,
  tierEligibility,
  unitsToPaise,
  writePlatformAudit,
  type PartnerDoc,
  type PayoutDetails,
} from "../lib/referral";

const app = new Hono<AppEnv>();

interface PartnerContext {
  caller: Caller;
  partner: PartnerDoc;
}

async function requirePartner(c: AppContext, opts: { active?: boolean } = {}): Promise<PartnerContext> {
  const caller = await requireCaller(c);
  if (!caller.emailVerified) {
    throw new ApiError(403, "EMAIL_NOT_VERIFIED", "Verify your email address before you continue.");
  }
  const partner = await getPartnerForUser(c.env, caller.uid);
  if (!partner) throw new ApiError(404, "PARTNER_NOT_FOUND", "Create a referral partner profile first.");
  if (opts.active && partner.status !== "active") {
    const reason =
      partner.status === "pending"
        ? "Your partner application is still waiting for administrator approval."
        : partner.status === "rejected"
          ? "Your partner application was not approved. Contact support for a review."
          : "Your partner account is suspended. Contact support.";
    throw new ApiError(403, "PARTNER_NOT_ACTIVE", reason);
  }
  return { caller, partner };
}

async function requireVerifiedCaller(c: AppContext): Promise<Caller> {
  const caller = await requireCaller(c);
  if (!caller.emailVerified) {
    throw new ApiError(403, "EMAIL_NOT_VERIFIED", "Verify your email address before you continue.");
  }
  return caller;
}

// ---------------------------------------------------------------------------
// Registration and profile
// ---------------------------------------------------------------------------

const RegisterSchema = z.object({
  name: z.string().trim().min(1).max(120),
  phone: z.string().trim().min(5).max(30),
  companyName: z.string().trim().max(160).optional().default(""),
  country: z.string().trim().max(80).optional().default(""),
  city: z.string().trim().max(80).optional().default(""),
  acceptPartnerTerms: z.literal(true),
  dataSourceDeclaration: z.literal(true),
  privacyNoticeAcknowledged: z.literal(true),
});

app.post("/partner/register", async (c) => {
  const caller = await requireVerifiedCaller(c);
  const config = await getConfig(c.env);
  if (!config.referral.enabled) {
    throw new ApiError(403, "REFERRAL_DISABLED", "The referral partner program is not open right now.");
  }
  const body = RegisterSchema.parse(await c.req.json().catch(() => ({})));
  const existing = await getPartnerForUser(c.env, caller.uid);
  if (existing && existing.status !== "rejected") {
    throw new ApiError(409, "PARTNER_EXISTS", "You already have a partner profile.", { partnerId: existing.id, status: existing.status });
  }
  const now = nowIso();
  if (existing) {
    const updates: Record<string, unknown> = {
      name: body.name,
      phone: body.phone,
      companyName: body.companyName,
      country: body.country,
      city: body.city,
      status: "pending",
      statusReason: "",
      appliedAt: now,
      reviewedAt: null,
      reviewedBy: null,
      declarationAcceptedAt: now,
      updatedAt: now,
    };
    await commit(c.env, [updateWrite(c.env, `partners/${existing.id}`, updates)]);
    await writePlatformAudit(c.env, { uid: caller.uid, email: caller.email }, "partner.reapplied", existing.id, { name: body.name });
    return c.json({ ok: true, partner: { ...existing, ...updates }, status: "pending" }, 201);
  }
  const partnerId = randomId("pt");
  const partnerCode = `VP-${partnerId.replace(/[^a-zA-Z0-9]/g, "").slice(-6).toUpperCase()}`;
  const tier = config.referral.tiers[0]?.id || "starter";
  const partner = {
    uid: caller.uid,
    email: caller.email.toLowerCase(),
    name: body.name,
    phone: body.phone,
    companyName: body.companyName,
    country: body.country,
    city: body.city,
    partnerCode,
    status: "pending",
    tier,
    statusReason: "",
    appliedAt: now,
    reviewedAt: null,
    reviewedBy: null,
    declarationAcceptedAt: now,
    updatedAt: now,
  };
  const wallet = defaultWallet(now);
  try {
    await commit(c.env, [
      createWrite(c.env, `partners/${partnerId}`, partner),
      createWrite(c.env, `partners/${partnerId}/wallet/current`, wallet as unknown as Record<string, unknown>),
      createWrite(c.env, `partner_uids/${caller.uid}`, { uid: caller.uid, partnerId, createdAt: now }),
      updateWrite(c.env, `users/${caller.uid}`, { partnerId, updatedAt: now }),
    ]);
  } catch (err) {
    if (err instanceof FsError && (err.status === 409 || err.status === 400 || err.code === "ALREADY_EXISTS")) {
      throw new ApiError(409, "PARTNER_EXISTS", "You already have a partner profile.");
    }
    throw err;
  }
  await writePlatformAudit(c.env, { uid: caller.uid, email: caller.email }, "partner.registered", partnerId, { partnerCode });
  await writePlatformAudit(c.env, { uid: caller.uid, email: caller.email }, "partner.registered", partnerId, { partnerCode, name: body.name });
  return c.json(
    {
      ok: true,
      partner: { ...partner, id: partnerId },
      partnerId,
      partnerCode,
      status: "pending",
      message: "Your partner application is submitted. An administrator must approve it before you can submit leads.",
    },
    201
  );
});

const ProfileSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  phone: z.string().trim().max(30).optional(),
  companyName: z.string().trim().max(160).optional(),
  country: z.string().trim().max(80).optional(),
  city: z.string().trim().max(80).optional(),
});

app.patch("/partner/me", async (c) => {
  const { caller, partner } = await requirePartner(c);
  const body = ProfileSchema.parse(await c.req.json().catch(() => ({})));
  const updates: Record<string, unknown> = { updatedAt: nowIso() };
  for (const key of ["name", "phone", "companyName", "country", "city"] as const) {
    if (body[key] !== undefined) updates[key] = body[key];
  }
  await commit(c.env, [updateWrite(c.env, `partners/${partner.id}`, updates)]);
  await writePlatformAudit(c.env, { uid: caller.uid, email: caller.email }, "partner.profile_updated", partner.id, { keys: Object.keys(body) });
  return c.json({ ok: true });
});

function safePartnerLedger(entries: Array<Record<string, unknown>>): Array<Record<string, unknown>> {
  return entries.map((e) => ({
    id: e.id,
    type: e.type,
    status: e.status,
    leadId: e.leadId || "",
    unlockId: e.unlockId || "",
    creditsDeducted: e.creditsDeducted || 0,
    commissionRateBps: e.commissionRateBps || 0,
    commissionUnits: e.commissionUnits || 0,
    partnerEarningsUnits: e.partnerEarningsUnits || 0,
    currency: e.currency || "INR",
    conversionRatePaisePerCredit: e.conversionRatePaisePerCredit || 0,
    amountPaise: e.amountPaise || 0,
    reservationUnits: e.reservationUnits || 0,
    reservedUnits: e.reservedUnits || 0,
    reason: e.reason || "",
    relatedId: e.relatedId || "",
    reverses: e.reverses || "",
    createdAt: e.createdAt || "",
    createdBy: e.createdBy || "",
  }));
}

function safeWithdrawal(w: Record<string, unknown>): Record<string, unknown> {
  return {
    id: w.id,
    amountPaise: w.amountPaise || 0,
    reservedUnits: w.reservedUnits || 0,
    conversionRatePaisePerCredit: w.conversionRatePaisePerCredit || 0,
    currency: w.currency || "INR",
    status: w.status,
    payoutSummary: w.payoutSummary || null,
    requestedAt: w.requestedAt || "",
    reviewedAt: w.reviewedAt || null,
    reviewedBy: w.reviewedBy || null,
    paymentReference: w.paymentReference || "",
    paidAt: w.paidAt || null,
    updatedAt: w.updatedAt || "",
  };
}

async function loadPayout(env: AppEnv["Bindings"], partnerId: string): Promise<PayoutDetails | null> {
  const doc = await getDoc(env, `partners/${partnerId}/private/payout`);
  return doc ? (doc.data as unknown as PayoutDetails) : null;
}

function publicReferralConfig(ref: ReferralConfig) {
  return {
    enabled: ref.enabled,
    defaultCommissionBps: ref.defaultCommissionBps,
    tiers: ref.tiers,
    categoryRates: ref.categoryRates,
    minCommissionUnits: ref.minCommissionUnits,
    maxCommissionUnits: ref.maxCommissionUnits,
    allowFractionalCredits: ref.allowFractionalCredits,
    creditToInrPaise: ref.creditToInrPaise,
    minWithdrawalPaise: ref.minWithdrawalPaise,
    commissionApprovalRequired: ref.commissionApprovalRequired,
    dataSourceNotice: ref.dataSourceNotice,
  };
}

async function buildPartnerDashboard(caller: Caller, partner: PartnerDoc, env: AppEnv["Bindings"]) {
  void caller;
  const config = await getConfig(env);
  const pw = await getPartnerWallet(env, partner.id, false);
  const wallet: PartnerWalletDoc = { ...defaultWallet(), ...pw.wallet };
  const payout = await loadPayout(env, partner.id);
  const [leads, ledger, withdrawals] = await Promise.all([
    runSingleQuery(env, "partner_leads", "contributorId", partner.id, 1000),
    collectCollection(env, `partners/${partner.id}/ledger`, 1000),
    runSingleQuery(env, "partner_withdrawals", "partnerId", partner.id, 300),
  ]);
  const ledgerSorted = ledger.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  const commissions = ledgerSorted.filter((e) => e.type === "contributor_commission");
  const totalUnlocks = commissions.length;
  const approvedLeads = leads.filter((l) => l.status === "approved").length;
  const earningsByLead: Record<string, number> = {};
  const monthlyMap: Record<string, number> = {};
  for (const e of ledgerSorted) {
    const leadId = String(e.leadId || "");
    const delta = Number(e.partnerEarningsUnits || 0);
    if (leadId && (e.type === "contributor_commission" || e.type === "reversal")) {
      earningsByLead[leadId] = (earningsByLead[leadId] || 0) + delta;
      const month = String(e.createdAt || "").slice(0, 7);
      if (month) monthlyMap[month] = (monthlyMap[month] || 0) + delta;
    }
  }
  const leadRows: Array<Record<string, unknown> & { id: string; unlocks: number; earningsUnits: number }> = leads
    .map((l) => {
      const pid = String(l.prospectId || "");
      return {
        ...l,
        unlocks: pid ? commissions.filter((c) => String(c.leadId || "") === pid).length : 0,
        earningsUnits: pid ? earningsByLead[pid] || 0 : 0,
      } as Record<string, unknown> & { id: string; unlocks: number; earningsUnits: number };
    })
    .sort((a, b) => String(b.submittedAt || "").localeCompare(String(a.submittedAt || "")));
  const ref = config.referral;
  const eligibleTier = tierEligibility(ref, approvedLeads, totalUnlocks);
  const currentTier = ref.tiers.find((t) => t.id === partner.tier) || ref.tiers[0];
  const tiers = ref.tiers.map((t) => ({
    ...t,
    eligible: approvedLeads >= t.minApprovedLeads && totalUnlocks >= t.minUnlocks,
    current: t.id === partner.tier,
  }));
  const monthly = Object.entries(monthlyMap)
    .map(([month, earningsUnits]) => ({ month, earningsUnits }))
    .sort((a, b) => a.month.localeCompare(b.month));
  const avUnits = availableUnits(wallet);
  return {
    partner: {
      id: partner.id,
      uid: partner.uid,
      email: partner.email,
      name: partner.name,
      phone: partner.phone || "",
      companyName: partner.companyName || "",
      country: partner.country || "",
      city: partner.city || "",
      partnerCode: partner.partnerCode,
      status: partner.status,
      tier: partner.tier,
      tierName: currentTier?.name || partner.tier,
      statusReason: partner.statusReason || "",
      appliedAt: partner.appliedAt,
      reviewedAt: partner.reviewedAt || null,
      updatedAt: partner.updatedAt,
    },
    wallet: {
      pendingUnits: wallet.pendingUnits || 0,
      approvedUnits: wallet.approvedUnits || 0,
      reservedUnits: wallet.reservedUnits || 0,
      availableUnits: avUnits,
      lifetimeUnits: wallet.lifetimeUnits || 0,
      paidUnits: wallet.paidUnits || 0,
      reversedUnits: wallet.reversedUnits || 0,
      paidPaise: wallet.paidPaise || 0,
      frozen: Boolean(wallet.frozen),
      frozenReason: wallet.frozenReason || "",
      pendingPaise: unitsToPaise(wallet.pendingUnits || 0, ref.creditToInrPaise),
      approvedPaise: unitsToPaise(wallet.approvedUnits || 0, ref.creditToInrPaise),
      availablePaise: availablePaise(wallet, ref),
      lifetimePaise: unitsToPaise(wallet.lifetimeUnits || 0, ref.creditToInrPaise),
      paidInrPaise: wallet.paidPaise || 0,
      reversedPaise: unitsToPaise(wallet.reversedUnits || 0, ref.creditToInrPaise),
      updatedAt: wallet.updatedAt,
    },
    stats: {
      totalLeads: leads.length,
      approvedLeads,
      pendingLeads: leads.filter((l) => l.status === "submitted" || l.status === "under_review").length,
      rejectedLeads: leads.filter((l) => l.status === "rejected").length,
      duplicateLeads: leads.filter((l) => l.status === "duplicate").length,
      suspendedLeads: leads.filter((l) => l.status === "suspended").length,
      totalUnlocks,
      pendingCommissionUnits: wallet.pendingUnits || 0,
      approvedCommissionUnits: wallet.approvedUnits || 0,
    },
    tier: {
      current: currentTier || null,
      eligibleTier,
      eligibleUpgrade: eligibleTier !== partner.tier,
      tiers,
      requirements: currentTier
        ? { minApprovedLeads: currentTier.minApprovedLeads, minUnlocks: currentTier.minUnlocks, commissionBps: currentTier.commissionBps }
        : null,
    },
    referral: publicReferralConfig(ref),
    leads: leadRows,
    ledger: safePartnerLedger(ledgerSorted),
    withdrawals: withdrawals.map(safeWithdrawal).sort((a, b) => String(b.requestedAt).localeCompare(String(a.requestedAt))),
    payout: payoutSummary(payout),
    payoutConfigured: Boolean(payout),
    monthly,
  };
}

app.get("/partner/me", async (c) => {
  const { caller, partner } = await requirePartner(c);
  const data = await buildPartnerDashboard(caller, partner, c.env);
  return c.json(data);
});

// ---------------------------------------------------------------------------
// Payout details (sensitive: full details never returned to the partner)
// ---------------------------------------------------------------------------

const PayoutSchema = z
  .object({
    method: z.enum(["bank", "upi"]),
    accountHolderName: z.string().trim().min(2).max(120),
    bankName: z.string().trim().max(120).optional().default(""),
    accountNumber: z.string().trim().max(40).optional().default(""),
    ifsc: z.string().trim().max(20).optional().default(""),
    upiId: z.string().trim().max(120).optional().default(""),
  })
  .superRefine((v, ctx) => {
    if (v.method === "bank") {
      if (v.bankName.trim().length < 2) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["bankName"], message: "Bank name is required." });
      if (!/^\d{6,34}$/.test(v.accountNumber.replace(/\s+/g, ""))) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["accountNumber"], message: "Enter a valid bank account number (6-34 digits)." });
      }
      if (!/^[A-Za-z]{4}0[A-Za-z0-9]{6}$/.test(v.ifsc.trim().toUpperCase())) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["ifsc"], message: "Enter a valid IFSC code." });
      }
    } else if (!/^[A-Za-z0-9._-]{2,}@[A-Za-z]{2,}$/.test(v.upiId.trim())) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["upiId"], message: "Enter a valid UPI ID." });
    }
  });

app.get("/partner/payout", async (c) => {
  const { partner } = await requirePartner(c);
  const payout = await loadPayout(c.env, partner.id);
  return c.json({ configured: Boolean(payout), payout: payoutSummary(payout) });
});

app.put("/partner/payout", async (c) => {
  const { caller, partner } = await requirePartner(c);
  if (partner.status === "rejected" || partner.status === "suspended") {
    throw new ApiError(403, "PARTNER_NOT_ACTIVE", "Update payout details after your partner account is active.");
  }
  const raw = await c.req.json().catch(() => ({}));
  const parsed = PayoutSchema.safeParse(raw);
  if (!parsed.success) {
    throw new ApiError(400, "VALIDATION_ERROR", "Some payout details are invalid.", parsed.error.flatten().fieldErrors);
  }
  const b = parsed.data;
  const now = nowIso();
  const details: PayoutDetails = {
    method: b.method,
    accountHolderName: b.accountHolderName.trim(),
    bankName: b.method === "bank" ? b.bankName.trim() : "",
    accountNumber: b.method === "bank" ? b.accountNumber.replace(/\s+/g, "") : "",
    ifsc: b.method === "bank" ? b.ifsc.trim().toUpperCase() : "",
    upiId: b.method === "upi" ? b.upiId.trim() : "",
    updatedAt: now,
  };
  await commit(c.env, [
    updateWrite(c.env, `partners/${partner.id}/private/payout`, details as unknown as Record<string, unknown>),
    updateWrite(c.env, `partners/${partner.id}`, { updatedAt: now }),
  ]);
  await writePlatformAudit(c.env, { uid: caller.uid, email: caller.email }, "partner.payout_updated", partner.id, { method: details.method });
  return c.json({ ok: true, payout: payoutSummary(details) });
});

// ---------------------------------------------------------------------------
// Lead submission and tracking
// ---------------------------------------------------------------------------

const LeadBaseSchema = z.object({
  companyName: z.string().trim().min(2).max(160),
  website: z.string().trim().max(300).optional().default(""),
  industry: z.string().trim().max(120).optional().default(""),
  companySize: z.string().trim().max(60).optional().default(""),
  country: z.string().trim().max(80).optional().default(""),
  state: z.string().trim().max(80).optional().default(""),
  city: z.string().trim().max(80).optional().default(""),
  contactName: z.string().trim().min(2).max(160),
  jobTitle: z.string().trim().max(120).optional().default(""),
  email: z.string().trim().email().max(200),
  phone: z.string().trim().max(40).optional().default(""),
  linkedinUrl: z.string().trim().max(300).optional().default(""),
  source: z.string().trim().min(2).max(300),
  description: z.string().trim().max(2000).optional().default(""),
  category: z.string().trim().max(80).optional().default(""),
  contributorId: z.string().trim().max(80).optional().default(""),
});

const DeclarationsSchema = z.object({
  dataSourceDeclaration: z.literal(true),
  privacyNoticeAcknowledged: z.literal(true),
  prohibitedDataConfirmed: z.literal(true),
});

const LeadInputSchema = LeadBaseSchema.merge(DeclarationsSchema);

const BulkLeadSchema = z.object({
  records: z.array(LeadBaseSchema).min(1).max(200),
  dataSourceDeclaration: z.literal(true),
  privacyNoticeAcknowledged: z.literal(true),
  prohibitedDataConfirmed: z.literal(true),
});

async function claimRegistryWrites(env: AppEnv["Bindings"], leadId: string, partner: PartnerDoc, keys: string[], now: string, prospectId?: string): Promise<Write[]> {
  const writes: Write[] = [];
  const existing = await getDocs(env, keys.map((k) => `lead_registry/${registryDocId(k)}`));
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    const path = `lead_registry/${registryDocId(key)}`;
    const doc = existing[i];
    if (!doc) {
      writes.push(
        createWrite(env, path, {
          key,
          leadId,
          partnerId: partner.id,
          partnerUid: partner.uid,
          status: prospectId ? "approved" : "submitted",
          ...(prospectId ? { prospectId } : {}),
          createdAt: now,
        })
      );
    } else if (String(doc.data.leadId || "") === leadId) {
      writes.push(
        updateWrite(env, path, {
          status: prospectId ? "approved" : "submitted",
          partnerId: partner.id,
          ...(prospectId ? { prospectId } : {}),
          updatedAt: now,
        })
      );
    } else {
      throw new ApiError(409, "DUPLICATE_LEAD", "This lead matches a lead already owned by another contributor.");
    }
  }
  return writes;
}

async function createLeadRecord(
  env: AppEnv["Bindings"],
  caller: Caller,
  partner: PartnerDoc,
  input: z.infer<typeof LeadInputSchema>
): Promise<{ lead: Record<string, unknown>; duplicate: boolean }> {
  if (input.contributorId && input.contributorId !== partner.id) {
    throw new ApiError(403, "CONTRIBUTOR_MISMATCH", "Contributor ID must match your partner account.");
  }
  const config = await getConfig(env);
  if (!config.referral.enabled) throw new ApiError(403, "REFERRAL_DISABLED", "The referral partner program is not open right now.");
  const now = nowIso();
  const keys = buildDedupeKeys({
    email: input.email,
    phone: input.phone,
    linkedinUrl: input.linkedinUrl,
    website: input.website,
    companyName: input.companyName,
  });
  const duplicateMatch = await findDuplicates(env, keys, undefined, {
    email: input.email,
    phone: input.phone,
    linkedinUrl: input.linkedinUrl,
    website: input.website,
    companyName: input.companyName,
  });
  const leadId = randomId("lead");
  const base: Record<string, unknown> = {
    contributorId: partner.id,
    contributorUid: partner.uid,
    contributorEmail: partner.email,
    contributorName: partner.name,
    companyName: input.companyName,
    website: input.website,
    domain: extractDomain(input.website),
    industry: input.industry,
    companySize: input.companySize,
    country: input.country,
    state: input.state,
    city: input.city,
    contactName: input.contactName,
    jobTitle: input.jobTitle,
    email: normalizeEmail(input.email),
    phone: input.phone,
    linkedinUrl: input.linkedinUrl,
    source: input.source,
    description: input.description,
    category: input.category || input.industry || "default",
    dedupeKeys: keys.keys,
    dataSourceDeclaration: true,
    privacyNoticeAcknowledged: true,
    prohibitedDataConfirmed: true,
    declarationVersion: "v1",
    declaredAt: now,
    flagged: false,
    flagReason: "",
    submittedAt: now,
    updatedAt: now,
  };
  const status = duplicateMatch ? "duplicate" : "submitted";
  const reason = duplicateMatch ? `Possible duplicate (${duplicateMatch.source}: ${duplicateMatch.key})` : "Submitted by partner";
  const lead: Record<string, unknown> = {
    ...base,
    id: leadId,
    status,
    statusReason: reason,
    duplicateOf: duplicateMatch?.leadId || "",
    duplicateMatches: duplicateMatch ? [duplicateMatch.key] : [],
    statusHistory: [{ status, at: now, by: caller.uid, reason }],
  };
  if (duplicateMatch) {
    await commit(env, [createWrite(env, `partner_leads/${leadId}`, lead)]);
    return { lead, duplicate: true };
  }
  try {
    const registryWrites = await claimRegistryWrites(env, leadId, partner, keys.keys, now);
    await commit(env, [createWrite(env, `partner_leads/${leadId}`, lead), ...registryWrites]);
  } catch (err) {
    if (err instanceof FsError && (err.status === 409 || err.status === 400 || err.status === 412 || err.code === "ABORTED" || err.code === "ALREADY_EXISTS")) {
      // A concurrent submission claimed one of the identifiers. Record this one as duplicate.
      const recheck = await findDuplicates(env, keys, undefined, {
        email: input.email,
        phone: input.phone,
        linkedinUrl: input.linkedinUrl,
        website: input.website,
        companyName: input.companyName,
      });
      const dupReason = `Possible duplicate (${recheck?.source || "concurrent"}: ${recheck?.key || "identifier"})`;
      const dupLead = {
        ...base,
        id: leadId,
        status: "duplicate",
        statusReason: dupReason,
        duplicateOf: recheck?.leadId || "",
        duplicateMatches: recheck ? [recheck.key] : [],
        statusHistory: [{ status: "duplicate", at: now, by: caller.uid, reason: dupReason }],
      };
      await commit(env, [createWrite(env, `partner_leads/${leadId}`, dupLead)]);
      return { lead: dupLead, duplicate: true };
    }
    throw err;
  }
  await writePlatformAudit(env, { uid: caller.uid, email: caller.email }, "partner.lead_submitted", leadId, { partnerId: partner.id, company: input.companyName });
  return { lead, duplicate: false };
}

app.post("/partner/leads", async (c) => {
  const { caller, partner } = await requirePartner(c, { active: true });
  rateLimit(`partner-lead:${partner.id}`, 60, 60_000);
  const body = LeadInputSchema.parse(await c.req.json().catch(() => ({})));
  const result = await createLeadRecord(c.env, caller, partner, body);
  return c.json({ ok: true, lead: result.lead, duplicate: result.duplicate, message: result.duplicate ? "This lead looks like a duplicate and was marked Duplicate." : "Lead submitted for review." }, 201);
});

app.post("/partner/leads/bulk", async (c) => {
  const { caller, partner } = await requirePartner(c, { active: true });
  rateLimit(`partner-bulk:${partner.id}`, 20, 60_000);
  const parsed = BulkLeadSchema.safeParse(await c.req.json().catch(() => ({})));
  if (!parsed.success) {
    throw new ApiError(400, "VALIDATION_ERROR", "The CSV import contains invalid rows.", parsed.error.flatten().fieldErrors);
  }
  const body = parsed.data;
  if (body.records.length > 200) throw new ApiError(400, "TOO_MANY_ROWS", "Import at most 200 leads per file.");
  const results: Array<Record<string, unknown>> = [];
  let submitted = 0;
  let duplicates = 0;
  let failed = 0;
  for (const record of body.records) {
    try {
      const input = LeadInputSchema.parse({
        ...record,
        dataSourceDeclaration: true,
        privacyNoticeAcknowledged: true,
        prohibitedDataConfirmed: true,
      });
      const result = await createLeadRecord(c.env, caller, partner, input);
      submitted += 1;
      if (result.duplicate) duplicates += 1;
      results.push({ ok: true, id: result.lead.id, status: result.lead.status, duplicate: result.duplicate, companyName: result.lead.companyName });
    } catch (err) {
      failed += 1;
      const e = err instanceof ApiError ? err : new ApiError(500, "ERROR", "Import row failed.");
      results.push({ ok: false, code: e.code, message: e.message });
    }
  }
  await writePlatformAudit(c.env, { uid: caller.uid, email: caller.email }, "partner.leads_imported", partner.id, {
    total: body.records.length,
    submitted,
    duplicates,
    failed,
  });
  return c.json({ ok: true, total: body.records.length, submitted, duplicates, failed, results }, 201);
});

app.get("/partner/leads", async (c) => {
  const { caller, partner } = await requirePartner(c);
  const data = await buildPartnerDashboard(caller, partner, c.env);
  const status = (c.req.query("status") || "").trim();
  let leads = data.leads;
  if (status) leads = leads.filter((l) => String(l.status) === status);
  return c.json({ leads, total: leads.length, config: data.referral });
});

app.get("/partner/leads/:id", async (c) => {
  const { partner } = await requirePartner(c);
  const id = c.req.param("id");
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) throw new ApiError(400, "INVALID_ID", "Invalid lead ID.");
  const doc = await getDoc(c.env, `partner_leads/${id}`);
  if (!doc || String(doc.data.contributorId || "") !== partner.id) {
    throw new ApiError(404, "NOT_FOUND", "Lead not found.");
  }
  const ledger = await collectCollection(c.env, `partners/${partner.id}/ledger`, 1000);
  const related = ledger.filter((e) => String(e.leadId || "") === id || (doc.data.prospectId && String(e.leadId || "") === String(doc.data.prospectId)));
  const earningsUnits = related
    .filter((e) => e.type === "contributor_commission" || e.type === "reversal")
    .reduce((sum, e) => sum + Number(e.partnerEarningsUnits || 0), 0);
  return c.json({
    lead: { ...doc.data, id, unlocks: related.filter((e) => e.type === "contributor_commission").length, earningsUnits },
    activity: safePartnerLedger(related.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))),
  });
});

app.post("/partner/leads/:id/flag", async (c) => {
  const { caller, partner } = await requirePartner(c);
  const id = c.req.param("id");
  const body = z.object({ reason: z.string().trim().min(3).max(500) }).parse(await c.req.json().catch(() => ({})));
  const doc = await getDoc(c.env, `partner_leads/${id}`);
  if (!doc || String(doc.data.contributorId || "") !== partner.id) {
    throw new ApiError(404, "NOT_FOUND", "Lead not found.");
  }
  const now = nowIso();
  await commit(c.env, [
    updateWrite(c.env, `partner_leads/${id}`, {
      flagged: true,
      flagReason: body.reason,
      flaggedAt: now,
      flagSource: "partner",
      updatedAt: now,
    }),
  ]);
  await writePlatformAudit(c.env, { uid: caller.uid, email: caller.email }, "partner.lead_flagged", id, { reason: body.reason, partnerId: partner.id });
  return c.json({ ok: true });
});

// ---------------------------------------------------------------------------
// Earnings history
// ---------------------------------------------------------------------------

app.get("/partner/earnings", async (c) => {
  const { caller, partner } = await requirePartner(c);
  const data = await buildPartnerDashboard(caller, partner, c.env);
  return c.json({
    wallet: data.wallet,
    stats: data.stats,
    tier: data.tier,
    referral: data.referral,
    ledger: data.ledger,
    monthly: data.monthly,
  });
});

// ---------------------------------------------------------------------------
// Withdrawals
// ---------------------------------------------------------------------------

app.get("/partner/withdrawals", async (c) => {
  const { partner } = await requirePartner(c);
  const rows = await runSingleQuery(c.env, "partner_withdrawals", "partnerId", partner.id, 300);
  const config = await getConfig(c.env);
  const pw = await getPartnerWallet(c.env, partner.id, false);
  return c.json({
    withdrawals: rows.map(safeWithdrawal).sort((a, b) => String(b.requestedAt).localeCompare(String(a.requestedAt))),
    wallet: {
      availableUnits: availableUnits(pw.wallet),
      availablePaise: availablePaise(pw.wallet, config.referral),
      reservedUnits: pw.wallet.reservedUnits || 0,
      paidPaise: pw.wallet.paidPaise || 0,
      frozen: Boolean(pw.wallet.frozen),
    },
    minWithdrawalPaise: config.referral.minWithdrawalPaise,
    creditToInrPaise: config.referral.creditToInrPaise,
  });
});

app.post("/partner/withdrawals", async (c) => {
  const { caller, partner } = await requirePartner(c, { active: true });
  rateLimit(`partner-withdraw:${partner.id}`, 5, 600_000);
  const body = z.object({ amountPaise: z.number().int().min(1).max(1_000_000_000) }).parse(await c.req.json().catch(() => ({})));
  const config = await getConfig(c.env);
  const ref = config.referral;
  if (!ref.enabled) throw new ApiError(403, "REFERRAL_DISABLED", "The referral partner program is not open right now.");
  const payout = await loadPayout(c.env, partner.id);
  if (!payout) throw new ApiError(400, "PAYOUT_REQUIRED", "Save your payout details before requesting a withdrawal.");
  if (body.amountPaise < ref.minWithdrawalPaise) {
    throw new ApiError(400, "BELOW_MINIMUM_WITHDRAWAL", `The minimum withdrawal is INR ${formatPaise(ref.minWithdrawalPaise)}.`, {
      minWithdrawalPaise: ref.minWithdrawalPaise,
    });
  }
  const reserveNeeded = reservationUnits(body.amountPaise, ref);
  if (reserveNeeded <= 0) throw new ApiError(400, "INVALID_AMOUNT", "Enter a valid withdrawal amount.");
  const withdrawalId = randomId("wd");
  const now = nowIso();
  for (let attempt = 0; attempt < 5; attempt++) {
    const pw = await getPartnerWallet(c.env, partner.id, false);
    if (!pw.doc) throw new ApiError(409, "WALLET_MISSING", "Your earnings wallet is not ready. Contact support.");
    const wallet: PartnerWalletDoc = { ...defaultWallet(now), ...pw.wallet };
    if (wallet.frozen) throw new ApiError(403, "WALLET_FROZEN", "Your wallet is frozen. Contact support for a review.");
    const avUnits = availableUnits(wallet);
    const avPaise = availablePaise(wallet, ref);
    if (body.amountPaise > avPaise || reserveNeeded > avUnits) {
      throw new ApiError(402, "INSUFFICIENT_WITHDRAWABLE_BALANCE", "The requested amount is more than your available withdrawal balance.", {
        availablePaise: avPaise,
        availableUnits: avUnits,
        requestedPaise: body.amountPaise,
      });
    }
    const nextWallet: PartnerWalletDoc = {
      ...wallet,
      reservedUnits: (wallet.reservedUnits || 0) + reserveNeeded,
      updatedAt: now,
    };
    const withdrawal = {
      id: withdrawalId,
      partnerId: partner.id,
      partnerUid: partner.uid,
      partnerName: partner.name,
      partnerEmail: partner.email,
      partnerCode: partner.partnerCode,
      amountPaise: body.amountPaise,
      reservedUnits: reserveNeeded,
      conversionRatePaisePerCredit: ref.creditToInrPaise,
      currency: "INR",
      status: "pending",
      payoutSummary: payoutSummary(payout),
      requestedAt: now,
      updatedAt: now,
      reviewedAt: null,
      reviewedBy: null,
      paymentReference: "",
      paidAt: null,
      statusHistory: [{ status: "pending", at: now, by: caller.uid, reason: "Withdrawal requested by partner" }],
    };
    const ledgerEntryId = `wdreq_${withdrawalId}`;
    const writes: Write[] = [
      createWrite(c.env, `partner_withdrawals/${withdrawalId}`, withdrawal),
      createWrite(c.env, `partner_withdrawals/${withdrawalId}/private/payout`, { ...payout }),
      updateWrite(c.env, `partners/${partner.id}/wallet/current`, nextWallet as unknown as Record<string, unknown>, { updateTime: pw.doc.updateTime }),
      partnerLedgerWrite(c.env, partner.id, ledgerEntryId, {
        uid: partner.uid,
        orgId: "",
        customerUserId: caller.uid,
        leadId: "",
        unlockId: "",
        type: "withdrawal_request",
        status: "pending",
        creditsDeducted: 0,
        commissionRateBps: 0,
        commissionUnits: 0,
        platformRetainedUnits: 0,
        partnerEarningsUnits: 0,
        amountPaise: body.amountPaise,
        reservationUnits: reserveNeeded,
        currency: "INR",
        conversionRatePaisePerCredit: ref.creditToInrPaise,
        reason: "Partner withdrawal request",
        relatedId: withdrawalId,
        createdAt: now,
        createdBy: caller.uid,
      }),
      {
        ...createWrite(c.env, `financial_transactions/ft_${ledgerEntryId}`, {
          id: `ft_${ledgerEntryId}`,
          transactionId: `ft_${ledgerEntryId}`,
          type: "withdrawal_request",
          status: "pending",
          userId: partner.uid,
          orgId: "",
          partnerId: partner.id,
          leadId: "",
          unlockId: "",
          creditsDeducted: 0,
          commissionRateBps: 0,
          partnerEarningsUnits: 0,
          platformRetainedUnits: 0,
          currency: "INR",
          conversionRate: ref.creditToInrPaise,
          amountPaise: body.amountPaise,
          reason: "Partner withdrawal request",
          relatedTransactionId: withdrawalId,
          paymentReference: "",
          createdAt: now,
          createdBy: partner.uid,
        }),
      },
    ];
    try {
      await commit(c.env, writes);
    } catch (err) {
      if (err instanceof FsError && (err.status === 409 || err.status === 400 || err.status === 412 || err.code === "ABORTED" || err.code === "FAILED_PRECONDITION")) continue;
      throw err;
    }
    await writePlatformAudit(c.env, { uid: caller.uid, email: caller.email }, "partner.withdrawal_requested", withdrawalId, {
      partnerId: partner.id,
      amountPaise: body.amountPaise,
      reservedUnits: reserveNeeded,
    });
    return c.json({ ok: true, id: withdrawalId, status: "pending", amountPaise: body.amountPaise, reservedUnits: reserveNeeded }, 201);
  }
  throw new ApiError(409, "WITHDRAWAL_RETRY", "The withdrawal request hit concurrent activity. Try again.");
});

// ---------------------------------------------------------------------------
// Partner support tickets
// ---------------------------------------------------------------------------

app.post("/partner/tickets", async (c) => {
  const { caller, partner } = await requirePartner(c);
  rateLimit(`partner-ticket:${partner.id}`, 10, 3600_000);
  const body = z
    .object({
      subject: z.string().trim().min(3).max(160),
      message: z.string().trim().min(5).max(5000),
    })
    .parse(await c.req.json().catch(() => ({})));
  const id = randomId("ptkt");
  const mid = randomId("msg");
  const now = nowIso();
  const ticket = {
    id,
    partnerId: partner.id,
    partnerName: partner.name,
    partnerEmail: partner.email,
    partnerCode: partner.partnerCode,
    subject: body.subject,
    status: "open",
    createdAt: now,
    updatedAt: now,
    lastReplyBy: "partner",
  };
  await commit(c.env, [
    createWrite(c.env, `partner_tickets/${id}`, ticket),
    createWrite(c.env, `partner_tickets/${id}/messages/${mid}`, {
      authorType: "partner",
      authorId: caller.uid,
      authorName: partner.name,
      authorEmail: partner.email,
      body: body.message,
      createdAt: now,
    }),
  ]);
  await writePlatformAudit(c.env, { uid: caller.uid, email: caller.email }, "partner.ticket_created", id, { partnerId: partner.id });
  return c.json({ ok: true, id }, 201);
});

app.get("/partner/tickets", async (c) => {
  const { partner } = await requirePartner(c);
  const rows = await runSingleQuery(c.env, "partner_tickets", "partnerId", partner.id, 200);
  return c.json({ tickets: rows.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt))) });
});

app.get("/partner/tickets/:id", async (c) => {
  const { partner } = await requirePartner(c);
  const id = c.req.param("id");
  const ticket = await getDoc(c.env, `partner_tickets/${id}`);
  if (!ticket || String(ticket.data.partnerId || "") !== partner.id) throw new ApiError(404, "NOT_FOUND", "Ticket not found.");
  const messages = await listCollection(c.env, `partner_tickets/${id}/messages`, 200);
  return c.json({
    ticket: { ...ticket.data, id },
    messages: messages.docs.map((d) => withId(d)).sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt))),
  });
});

app.post("/partner/tickets/:id/messages", async (c) => {
  const { caller, partner } = await requirePartner(c);
  const id = c.req.param("id");
  const ticket = await getDoc(c.env, `partner_tickets/${id}`);
  if (!ticket || String(ticket.data.partnerId || "") !== partner.id) throw new ApiError(404, "NOT_FOUND", "Ticket not found.");
  if (ticket.data.status === "closed") throw new ApiError(409, "TICKET_CLOSED", "This ticket is closed. Create a new ticket for more help.");
  const body = z.object({ body: z.string().trim().min(1).max(5000) }).parse(await c.req.json().catch(() => ({})));
  const now = nowIso();
  const mid = randomId("msg");
  await commit(c.env, [
    createWrite(c.env, `partner_tickets/${id}/messages/${mid}`, {
      authorType: "partner",
      authorId: caller.uid,
      authorName: partner.name,
      authorEmail: partner.email,
      body: body.body,
      createdAt: now,
    }),
    updateWrite(c.env, `partner_tickets/${id}`, { status: "open", updatedAt: now, lastReplyBy: "partner" }),
  ]);
  return c.json({ ok: true });
});

// ---------------------------------------------------------------------------
// Partner CSV exports (own data only)
// ---------------------------------------------------------------------------

app.get("/partner/export", async (c) => {
  const { caller, partner } = await requirePartner(c);
  const type = (c.req.query("type") || "leads").toLowerCase();
  const data = await buildPartnerDashboard(caller, partner, c.env);
  let rows: Array<Record<string, unknown>> = [];
  if (type === "leads") {
    rows = data.leads.map((l) => ({
      id: l.id,
      status: l.status,
      companyName: l.companyName,
      website: l.website,
      industry: l.industry,
      companySize: l.companySize,
      country: l.country,
      state: l.state,
      city: l.city,
      contactName: l.contactName,
      jobTitle: l.jobTitle,
      email: l.email,
      phone: l.phone,
      linkedinUrl: l.linkedinUrl,
      source: l.source,
      description: l.description,
      category: l.category,
      contributorId: partner.id,
      submittedAt: l.submittedAt,
      approvedAt: l.approvedAt || "",
      prospectId: l.prospectId || "",
      unlocks: l.unlocks,
      earningsUnits: l.earningsUnits,
      earningsCredits: formatUnits(Number(l.earningsUnits || 0)),
      flagged: Boolean(l.flagged),
      flagReason: l.flagReason || "",
    }));
  } else if (type === "earnings" || type === "ledger") {
    rows = data.ledger.map((e) => ({
      id: e.id,
      type: e.type,
      status: e.status,
      leadId: e.leadId,
      unlockId: e.unlockId,
      creditsDeducted: e.creditsDeducted,
      commissionRatePercent: Number(e.commissionRateBps || 0) / 100,
      commissionCredits: formatUnits(Number(e.commissionUnits || 0)),
      partnerEarningsCredits: formatUnits(Number(e.partnerEarningsUnits || 0)),
      amountInr: Number(e.amountPaise || 0) / 100,
      reason: e.reason,
      createdAt: e.createdAt,
    }));
  } else if (type === "withdrawals") {
    rows = data.withdrawals.map((w) => ({
      id: w.id,
      amountInr: Number(w.amountPaise || 0) / 100,
      status: w.status,
      requestedAt: w.requestedAt,
      reviewedAt: w.reviewedAt || "",
      paymentReference: w.paymentReference || "",
      paidAt: w.paidAt || "",
      payout: JSON.stringify(w.payoutSummary || {}),
    }));
  } else {
    throw new ApiError(400, "INVALID_TYPE", "Export type must be leads, earnings or withdrawals.");
  }
  await writePlatformAudit(c.env, { uid: caller.uid, email: caller.email }, "partner.exported", partner.id, { type, rows: rows.length });
  return csvResponse(rows, `vbase-partner-${partner.partnerCode}-${type}-${new Date().toISOString().slice(0, 10)}.csv`);
});

void calcCommissionForPartner;
void docName;

export default app;
