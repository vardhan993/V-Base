import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv, Caller, PartnerWalletDoc } from "../lib/types";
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
import { requireAdmin } from "../lib/admin-auth";
import { getConfig, MAX_PARTNER_CREDIT_PAISE } from "../lib/config";
import { withIdempotency } from "../lib/idempotency";
import {
  approvePartnerCommission,
} from "../lib/credits";
import {
  availablePaise,
  availableUnits,
  buildDedupeKeys,
  collectCollection,
  csvResponse,
  defaultWallet,
  extractDomain,
  findDuplicates,
  financialTxWrite,
  formatPaise,
  formatUnits,
  getPartnerWallet,
  partnerLedgerWrite,
  payoutSummary,
  registryDocId,
  runSingleQuery,
  tierEligibility,
  unitsToPaise,
  writePlatformAudit,
  type PartnerDoc,
  type PayoutDetails,
} from "../lib/referral";
import { buildProspectDocs } from "../lib/prospects";

const app = new Hono<AppEnv>();

type LeadRow = Record<string, unknown> & { id: string };
type WithdrawalRow = Record<string, unknown> & { id: string };
type LedgerRow = Record<string, unknown> & { id: string };

interface ReferralDataset {
  partners: PartnerDoc[];
  leads: LeadRow[];
  withdrawals: WithdrawalRow[];
  wallets: Record<string, PartnerWalletDoc>;
  ledgers: Record<string, LedgerRow[]>;
}

async function loadDataset(env: AppEnv["Bindings"]): Promise<ReferralDataset> {
  const [partnersRaw, leads, withdrawals] = await Promise.all([
    collectCollection(env, "partners", 1000),
    collectCollection(env, "partner_leads", 2000),
    collectCollection(env, "partner_withdrawals", 1000),
  ]);
  const partners = partnersRaw as unknown as PartnerDoc[];
  const wallets: Record<string, PartnerWalletDoc> = {};
  const ledgers: Record<string, LedgerRow[]> = {};
  await Promise.all(
    partners.map(async (p) => {
      const pw = await getPartnerWallet(env, p.id, false);
      wallets[p.id] = { ...defaultWallet(), ...pw.wallet };
      ledgers[p.id] = (await collectCollection(env, `partners/${p.id}/ledger`, 1000)) as LedgerRow[];
    })
  );
  return { partners, leads, withdrawals, wallets, ledgers };
}

function partnerLedgerTotals(entries: Array<Record<string, unknown>>) {
  const commissions = entries.filter((e) => e.type === "contributor_commission");
  const reversals = entries.filter((e) => e.type === "reversal");
  const grossCommissionUnits = commissions.reduce((s, e) => s + Number(e.commissionUnits || 0), 0);
  const reversedCommissionUnits = reversals.reduce((s, e) => s + Math.abs(Number(e.partnerEarningsUnits || 0)), 0);
  const netCommissionUnits = grossCommissionUnits - reversedCommissionUnits;
  const creditsBurned = commissions.reduce((s, e) => s + Number(e.creditsDeducted || 0), 0);
  const platformRetainedUnits = [...commissions, ...reversals].reduce((s, e) => s + Number(e.platformRetainedUnits || 0), 0);
  return {
    totalUnlocks: commissions.length,
    creditsBurned,
    grossCommissionUnits,
    reversedCommissionUnits,
    netCommissionUnits,
    platformRetainedUnits,
  };
}

function partnerStats(ds: ReferralDataset, partnerId: string) {
  const leads = ds.leads.filter((l) => String(l.contributorId || "") === partnerId);
  const wallet = ds.wallets[partnerId] || defaultWallet();
  const totals = partnerLedgerTotals(ds.ledgers[partnerId] || []);
  const approvedLeads = leads.filter((l) => l.status === "approved").length;
  return {
    totalLeads: leads.length,
    approvedLeads,
    pendingLeads: leads.filter((l) => l.status === "submitted" || l.status === "under_review").length,
    rejectedLeads: leads.filter((l) => l.status === "rejected").length,
    duplicateLeads: leads.filter((l) => l.status === "duplicate").length,
    suspendedLeads: leads.filter((l) => l.status === "suspended").length,
    ...totals,
    pendingUnits: wallet.pendingUnits || 0,
    approvedUnits: wallet.approvedUnits || 0,
    availableUnits: availableUnits(wallet),
    lifetimeUnits: wallet.lifetimeUnits || 0,
    reversedUnits: wallet.reversedUnits || 0,
    paidUnits: wallet.paidUnits || 0,
    reservedUnits: wallet.reservedUnits || 0,
    paidPaise: wallet.paidPaise || 0,
    frozen: Boolean(wallet.frozen),
  };
}

function walletResponse(wallet: PartnerWalletDoc, ref: { creditToInrPaise: number }) {
  const av = availableUnits(wallet);
  return {
    pendingUnits: wallet.pendingUnits || 0,
    approvedUnits: wallet.approvedUnits || 0,
    reservedUnits: wallet.reservedUnits || 0,
    availableUnits: av,
    lifetimeUnits: wallet.lifetimeUnits || 0,
    paidUnits: wallet.paidUnits || 0,
    reversedUnits: wallet.reversedUnits || 0,
    paidPaise: wallet.paidPaise || 0,
    frozen: Boolean(wallet.frozen),
    frozenReason: wallet.frozenReason || "",
    frozenAt: wallet.frozenAt || null,
    frozenBy: wallet.frozenBy || null,
    pendingPaise: unitsToPaise(wallet.pendingUnits || 0, ref.creditToInrPaise),
    approvedPaise: unitsToPaise(wallet.approvedUnits || 0, ref.creditToInrPaise),
    availablePaise: availablePaise(wallet, ref),
    lifetimePaise: unitsToPaise(wallet.lifetimeUnits || 0, ref.creditToInrPaise),
    reversedPaise: unitsToPaise(wallet.reversedUnits || 0, ref.creditToInrPaise),
    updatedAt: wallet.updatedAt,
  };
}

async function loadPayout(env: AppEnv["Bindings"], partnerId: string): Promise<PayoutDetails | null> {
  const doc = await getDoc(env, `partners/${partnerId}/private/payout`);
  return doc ? (doc.data as unknown as PayoutDetails) : null;
}

function appendHistory(lead: Record<string, unknown>, status: string, by: string, reason?: string) {
  const current = Array.isArray(lead.statusHistory) ? (lead.statusHistory as Array<Record<string, unknown>>) : [];
  return [...current, { status, at: nowIso(), by, ...(reason ? { reason } : {}) }];
}

// ---------------------------------------------------------------------------
// Overview and analytics
// ---------------------------------------------------------------------------

app.get("/admin/referrals/overview", async (c) => {
  await requireAdmin(c);
  const [ds, config, auditList] = await Promise.all([loadDataset(c.env), getConfig(c.env), listCollection(c.env, "platform_audit", 100)]);
  const wallets = Object.values(ds.wallets);
  const totals = ds.partners.reduce(
    (acc, p) => {
      const t = partnerLedgerTotals(ds.ledgers[p.id] || []);
      acc.totalUnlocks += t.totalUnlocks;
      acc.creditsBurned += t.creditsBurned;
      acc.grossCommissionUnits += t.grossCommissionUnits;
      acc.reversedCommissionUnits += t.reversedCommissionUnits;
      acc.platformRetainedUnits += t.platformRetainedUnits;
      return acc;
    },
    { totalUnlocks: 0, creditsBurned: 0, grossCommissionUnits: 0, reversedCommissionUnits: 0, platformRetainedUnits: 0 }
  );
  const paidWithdrawals = ds.withdrawals.filter((w) => w.status === "paid");
  const pendingWithdrawals = ds.withdrawals.filter((w) => w.status === "pending" || w.status === "approved");
  const referralAudit = auditList.docs
    .map((d) => withId(d))
    .filter((a) => /^(partner|lead|commission|withdrawal|wallet)\./.test(String(a.action || "")))
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
    .slice(0, 25);
  return c.json({
    stats: {
      partnersTotal: ds.partners.length,
      partnersActive: ds.partners.filter((p) => p.status === "active").length,
      partnersPending: ds.partners.filter((p) => p.status === "pending").length,
      partnersSuspended: ds.partners.filter((p) => p.status === "suspended").length,
      partnersRejected: ds.partners.filter((p) => p.status === "rejected").length,
      totalSubmittedLeads: ds.leads.length,
      pendingReviewLeads: ds.leads.filter((l) => l.status === "submitted" || l.status === "under_review").length,
      approvedLeads: ds.leads.filter((l) => l.status === "approved").length,
      rejectedLeads: ds.leads.filter((l) => l.status === "rejected").length,
      duplicateLeads: ds.leads.filter((l) => l.status === "duplicate").length,
      suspendedLeads: ds.leads.filter((l) => l.status === "suspended").length,
      flaggedLeads: ds.leads.filter((l) => l.flagged === true).length,
      totalContactUnlocks: totals.totalUnlocks,
      totalCreditsBurned: totals.creditsBurned,
      grossContributorCommissionsUnits: totals.grossCommissionUnits,
      reversedCommissionsUnits: totals.reversedCommissionUnits,
      netContributorCommissionsUnits: totals.grossCommissionUnits - totals.reversedCommissionUnits,
      totalPlatformRetainedUnits: totals.platformRetainedUnits,
      pendingEarningsUnits: wallets.reduce((s, w) => s + Number(w.pendingUnits || 0), 0),
      approvedEarningsUnits: wallets.reduce((s, w) => s + Number(w.approvedUnits || 0), 0),
      availableEarningsUnits: wallets.reduce((s, w) => s + availableUnits(w), 0),
      paidUnits: wallets.reduce((s, w) => s + Number(w.paidUnits || 0), 0),
      reversedUnits: wallets.reduce((s, w) => s + Number(w.reversedUnits || 0), 0),
      withdrawalRequestsPending: pendingWithdrawals.length,
      withdrawalRequestsTotal: ds.withdrawals.length,
      totalPaidWithdrawalsPaise: paidWithdrawals.reduce((s, w) => s + Number(w.amountPaise || 0), 0),
      pendingWithdrawalsPaise: pendingWithdrawals.reduce((s, w) => s + Number(w.amountPaise || 0), 0),
    },
    referral: config.referral,
    recentAudit: referralAudit,
  });
});

app.get("/admin/referrals/analytics", async (c) => {
  await requireAdmin(c);
  const [ds, config] = await Promise.all([loadDataset(c.env), getConfig(c.env)]);
  const partnerById = new Map(ds.partners.map((p) => [p.id, p]));
  const leadByProspect = new Map<string, LeadRow>();
  for (const l of ds.leads) if (l.prospectId) leadByProspect.set(String(l.prospectId), l);

  const partnerEarnings = new Map<string, number>();
  const byMonth = new Map<string, { earningsUnits: number; platformRetainedUnits: number; unlocks: number }>();
  const byIndustry = new Map<string, { earningsUnits: number; unlocks: number }>();
  const byCountry = new Map<string, { earningsUnits: number; unlocks: number }>();
  let totalCommissionUnits = 0;
  let totalPlatformRetainedUnits = 0;
  let totalReversedUnits = 0;
  let totalUnlocks = 0;
  let totalCreditsBurned = 0;
  for (const p of ds.partners) {
    for (const e of ds.ledgers[p.id] || []) {
      const type = String(e.type || "");
      if (type !== "contributor_commission" && type !== "reversal") continue;
      const delta = Number(e.partnerEarningsUnits || 0);
      partnerEarnings.set(p.id, (partnerEarnings.get(p.id) || 0) + delta);
      if (type === "contributor_commission") {
        totalCommissionUnits += Number(e.commissionUnits || 0);
        totalUnlocks += 1;
        totalCreditsBurned += Number(e.creditsDeducted || 0);
      } else {
        totalReversedUnits += Math.abs(delta);
      }
      totalPlatformRetainedUnits += Number(e.platformRetainedUnits || 0);
      const month = String(e.createdAt || "").slice(0, 7) || "unknown";
      const m = byMonth.get(month) || { earningsUnits: 0, platformRetainedUnits: 0, unlocks: 0 };
      m.earningsUnits += delta;
      m.platformRetainedUnits += Number(e.platformRetainedUnits || 0);
      if (type === "contributor_commission") m.unlocks += 1;
      byMonth.set(month, m);
      const lead = leadByProspect.get(String(e.leadId || ""));
      if (lead) {
        const ind = String(lead.industry || "Unspecified");
        const country = String(lead.country || "Unspecified");
        const i = byIndustry.get(ind) || { earningsUnits: 0, unlocks: 0 };
        i.earningsUnits += delta;
        if (type === "contributor_commission") i.unlocks += 1;
        byIndustry.set(ind, i);
        const co = byCountry.get(country) || { earningsUnits: 0, unlocks: 0 };
        co.earningsUnits += delta;
        if (type === "contributor_commission") co.unlocks += 1;
        byCountry.set(country, co);
      }
    }
  }

  const approvedLeads = ds.leads.filter((l) => l.status === "approved");
  const prospectIds = approvedLeads.map((l) => String(l.prospectId || "")).filter(Boolean);
  const prospectDocs = await getDocs(c.env, prospectIds.slice(0, 200).map((id) => `prospects/${id}`));
  const unlockCountByProspect = new Map<string, number>();
  prospectIds.slice(0, 200).forEach((id, i) => {
    unlockCountByProspect.set(id, Number(prospectDocs[i]?.data.unlockCount || 0));
  });
  const leadPerformance = approvedLeads.map((l) => ({
    leadId: l.id,
    prospectId: l.prospectId || "",
    companyName: l.companyName || "",
    contactName: l.contactName || "",
    industry: l.industry || "",
    country: l.country || "",
    partnerId: l.contributorId || "",
    partnerName: partnerById.get(String(l.contributorId || ""))?.name || l.contributorName || "",
    unlocks: unlockCountByProspect.get(String(l.prospectId || "")) || 0,
    approvedAt: l.approvedAt || "",
    submittedAt: l.submittedAt || "",
  }));
  const leadsWithUnlock = leadPerformance.filter((l) => l.unlocks > 0).length;
  const conversionRate = approvedLeads.length > 0 ? Number(((leadsWithUnlock / approvedLeads.length) * 100).toFixed(2)) : 0;

  const partnerQuality = ds.partners
    .map((p) => {
      const stats = partnerStats(ds, p.id);
      return {
        partnerId: p.id,
        partnerCode: p.partnerCode,
        name: p.name,
        email: p.email,
        status: p.status,
        tier: p.tier,
        totalLeads: stats.totalLeads,
        approvedLeads: stats.approvedLeads,
        rejectedLeads: stats.rejectedLeads,
        duplicateLeads: stats.duplicateLeads,
        totalUnlocks: stats.totalUnlocks,
        netCommissionUnits: stats.netCommissionUnits,
        approvalRate: stats.totalLeads > 0 ? Number(((stats.approvedLeads / stats.totalLeads) * 100).toFixed(2)) : 0,
      };
    })
    .sort((a, b) => b.netCommissionUnits - a.netCommissionUnits);

  return c.json({
    referral: config.referral,
    summary: {
      totalUnlocks,
      totalCreditsBurned,
      grossCommissionUnits: totalCommissionUnits,
      reversedCommissionUnits: totalReversedUnits,
      netCommissionUnits: totalCommissionUnits - totalReversedUnits,
      platformRetainedUnits: totalPlatformRetainedUnits,
      approvedLeads: approvedLeads.length,
      leadsWithUnlock,
      unlockConversionRatePercent: conversionRate,
      commissionCostPercent: totalCreditsBurned > 0 ? Number(((totalCommissionUnits / (totalCreditsBurned * 100)) * 100).toFixed(2)) : 0,
    },
    highestEarningPartners: partnerQuality.slice().sort((a, b) => b.netCommissionUnits - a.netCommissionUnits).slice(0, 10),
    mostUnlockedLeads: leadPerformance.sort((a, b) => b.unlocks - a.unlocks).slice(0, 10),
    zeroUnlockLeads: leadPerformance.filter((l) => l.unlocks === 0).slice(0, 50),
    earningsByMonth: [...byMonth.entries()].map(([month, v]) => ({ month, ...v })).sort((a, b) => a.month.localeCompare(b.month)),
    earningsByIndustry: [...byIndustry.entries()].map(([industry, v]) => ({ industry, ...v })).sort((a, b) => b.earningsUnits - a.earningsUnits),
    earningsByCountry: [...byCountry.entries()].map(([country, v]) => ({ country, ...v })).sort((a, b) => b.earningsUnits - a.earningsUnits),
    partnerLeadQuality: partnerQuality,
  });
});

// ---------------------------------------------------------------------------
// Partners administration
// ---------------------------------------------------------------------------

app.get("/admin/partners", async (c) => {
  await requireAdmin(c);
  const [ds, config] = await Promise.all([loadDataset(c.env), getConfig(c.env)]);
  const q = (c.req.query("q") || "").toLowerCase().trim();
  const status = (c.req.query("status") || "").trim();
  let partners = ds.partners;
  if (status) partners = partners.filter((p) => p.status === status);
  if (q) partners = partners.filter((p) => `${p.name} ${p.email} ${p.partnerCode} ${p.id}`.toLowerCase().includes(q));
  const rows = await Promise.all(
    partners.map(async (p) => {
      const stats = partnerStats(ds, p.id);
      const payout = await loadPayout(c.env, p.id);
      return {
        ...p,
        stats,
        wallet: walletResponse(ds.wallets[p.id] || defaultWallet(), config.referral),
        eligibleTier: tierEligibility(config.referral, stats.approvedLeads, stats.totalUnlocks),
        payoutConfigured: Boolean(payout),
        payout: payoutSummary(payout),
      };
    })
  );
  return c.json({ partners: rows.sort((a, b) => String(b.appliedAt).localeCompare(String(a.appliedAt))), referral: config.referral });
});

app.get("/admin/partners/:id", async (c) => {
  await requireAdmin(c);
  const id = c.req.param("id");
  const [ds, config, partnerDoc, payout] = await Promise.all([loadDataset(c.env), getConfig(c.env), getDoc(c.env, `partners/${id}`), loadPayout(c.env, id)]);
  if (!partnerDoc) throw new ApiError(404, "NOT_FOUND", "Partner not found.");
  const partner = { ...(partnerDoc.data as unknown as PartnerDoc), id };
  const stats = partnerStats(ds, id);
  const wallet = ds.wallets[id] || defaultWallet();
  const tickets = await runSingleQuery(c.env, "partner_tickets", "partnerId", id, 100);
  return c.json({
    partner: { ...partner, payoutConfigured: Boolean(payout), payout: payoutSummary(payout) },
    wallet: walletResponse(wallet, config.referral),
    stats,
    eligibleTier: tierEligibility(config.referral, stats.approvedLeads, stats.totalUnlocks),
    leads: ds.leads.filter((l) => String(l.contributorId || "") === id).sort((a, b) => String(b.submittedAt).localeCompare(String(a.submittedAt))),
    ledger: (ds.ledgers[id] || []).slice().sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))),
    withdrawals: ds.withdrawals.filter((w) => String(w.partnerId || "") === id).sort((a, b) => String(b.requestedAt).localeCompare(String(a.requestedAt))),
    tickets,
  });
});

app.get("/admin/partners/:id/payout", async (c) => {
  await requireAdmin(c);
  const id = c.req.param("id");
  const partnerDoc = await getDoc(c.env, `partners/${id}`);
  if (!partnerDoc) throw new ApiError(404, "NOT_FOUND", "Partner not found.");
  const payout = await loadPayout(c.env, id);
  return c.json({ partnerId: id, configured: Boolean(payout), payout: payout ? { ...payout } : null });
});

app.patch("/admin/partners/:id/status", async (c) => {
  const admin = await requireAdmin(c);
  const id = c.req.param("id");
  const body = z
    .object({
      status: z.enum(["active", "rejected", "suspended"]),
      reason: z.string().trim().max(500).optional().default(""),
    })
    .parse(await c.req.json().catch(() => ({})));
  const partnerDoc = await getDoc(c.env, `partners/${id}`);
  if (!partnerDoc) throw new ApiError(404, "NOT_FOUND", "Partner not found.");
  const partner = { ...(partnerDoc.data as unknown as PartnerDoc), id };
  if (partner.status === body.status) return c.json({ ok: true, status: body.status, unchanged: true });
  const allowed =
    body.status === "active"
      ? ["pending", "suspended", "rejected"].includes(partner.status)
      : body.status === "rejected"
        ? partner.status === "pending"
        : partner.status === "active";
  if (!allowed) {
    throw new ApiError(409, "INVALID_STATUS_TRANSITION", `Cannot change partner status from ${partner.status} to ${body.status}.`);
  }
  const now = nowIso();
  const reason = body.reason.trim() || `Partner status changed to ${body.status} by administrator`;
  const updates: Record<string, unknown> = {
    status: body.status,
    statusReason: reason,
    reviewedAt: now,
    reviewedBy: admin.uid,
    updatedAt: now,
  };
  const writes: Write[] = [updateWrite(c.env, `partners/${id}`, updates)];
  if (body.status === "active") {
    const pw = await getPartnerWallet(c.env, id, false);
    if (!pw.doc) {
      const w = defaultWallet(now);
      writes.push(createWrite(c.env, `partners/${id}/wallet/current`, w as unknown as Record<string, unknown>));
    }
  }
  await commit(c.env, writes);

  if (body.status === "rejected") {
    // Release any registry claims for leads of a rejected partner.
    const leads = dsLeadsFallback(await runSingleQuery(c.env, "partner_leads", "contributorId", id, 500));
    for (const lead of leads) {
      if (["submitted", "under_review", "duplicate"].includes(String(lead.status))) {
        const rel = await releaseRegistryWrites(c.env, lead);
        await commit(c.env, [
          ...rel,
          updateWrite(c.env, `partner_leads/${lead.id}`, {
            status: "rejected",
            statusReason: "Partner application rejected",
            updatedAt: now,
            statusHistory: appendHistory(lead, "rejected", admin.uid, "Partner application rejected"),
          }),
        ]);
      }
    }
  }

  if (body.status === "suspended") {
    // Suspend active leads so a suspended contributor cannot earn new commission.
    const leads = dsLeadsFallback(await runSingleQuery(c.env, "partner_leads", "contributorId", id, 500));
    for (const lead of leads) {
      if (String(lead.status) !== "approved") continue;
      const leadWrites: Write[] = [
        updateWrite(c.env, `partner_leads/${lead.id}`, {
          status: "suspended",
          statusReason: reason,
          updatedAt: now,
          statusHistory: appendHistory(lead, "suspended", admin.uid, reason),
        }),
      ];
      if (lead.prospectId) {
        leadWrites.push(updateWrite(c.env, `prospects/${String(lead.prospectId)}`, { active: false, updatedAt: now }));
        leadWrites.push(updateWrite(c.env, `lead_attribution/${String(lead.prospectId)}`, { status: "suspended", updatedAt: now }));
      }
      await commit(c.env, leadWrites);
    }
  }

  await writePlatformAudit(c.env, { uid: admin.uid, email: admin.email }, "partner.status_changed", id, {
    from: partner.status,
    to: body.status,
    reason,
    partnerCode: partner.partnerCode,
  });
  return c.json({ ok: true, status: body.status });
});

function dsLeadsFallback(rows: Array<Record<string, unknown> & { id: string }>): LeadRow[] {
  return rows as LeadRow[];
}

app.patch("/admin/partners/:id/tier", async (c) => {
  const admin = await requireAdmin(c);
  const id = c.req.param("id");
  const body = z.object({ tier: z.string().trim().min(1).max(40), reason: z.string().trim().max(300).optional().default("") }).parse(await c.req.json().catch(() => ({})));
  const config = await getConfig(c.env);
  const tier = config.referral.tiers.find((t) => t.id === body.tier);
  if (!tier) throw new ApiError(404, "TIER_NOT_FOUND", "That partner tier is not configured.");
  const partnerDoc = await getDoc(c.env, `partners/${id}`);
  if (!partnerDoc) throw new ApiError(404, "NOT_FOUND", "Partner not found.");
  const previous = String(partnerDoc.data.tier || "");
  const now = nowIso();
  await commit(c.env, [updateWrite(c.env, `partners/${id}`, { tier: tier.id, updatedAt: now })]);
  await writePlatformAudit(c.env, { uid: admin.uid, email: admin.email }, "partner.tier_changed", id, {
    from: previous,
    to: tier.id,
    reason: body.reason,
    futureUnlocksOnly: true,
  });
  return c.json({ ok: true, tier: tier.id });
});

app.post("/admin/partners/:id/wallet/freeze", async (c) => {
  const admin = await requireAdmin(c);
  const id = c.req.param("id");
  const body = z.object({ frozen: z.boolean(), reason: z.string().trim().min(3).max(300) }).parse(await c.req.json().catch(() => ({})));
  const partnerDoc = await getDoc(c.env, `partners/${id}`);
  if (!partnerDoc) throw new ApiError(404, "NOT_FOUND", "Partner not found.");
  const pw = await getPartnerWallet(c.env, id, false);
  if (!pw.doc) throw new ApiError(404, "NOT_FOUND", "Partner wallet not found.");
  const now = nowIso();
  const updates: Record<string, unknown> = {
    frozen: body.frozen,
    frozenReason: body.frozen ? body.reason : "",
    frozenAt: body.frozen ? now : null,
    frozenBy: body.frozen ? admin.uid : null,
    updatedAt: now,
  };
  await commit(c.env, [updateWrite(c.env, `partners/${id}/wallet/current`, updates, { updateTime: pw.doc.updateTime })]);
  await writePlatformAudit(c.env, { uid: admin.uid, email: admin.email }, body.frozen ? "wallet.frozen" : "wallet.unfrozen", id, {
    reason: body.reason,
    partnerCode: partnerDoc.data.partnerCode || "",
  });
  return c.json({ ok: true, frozen: body.frozen });
});

app.post("/admin/partners/:id/wallet/adjust", async (c) => {
  const admin = await requireAdmin(c);
  const id = c.req.param("id");
  const body = z
    .object({
      action: z.enum(["grant", "deduct"]),
      units: z.number().int().min(1).max(1_000_000_000),
      reason: z.string().trim().min(3).max(300),
    })
    .parse(await c.req.json().catch(() => ({})));
  const result = await withIdempotency(
    c.env,
    {
      scope: `admin:${admin.uid}:partner:${id}`,
      operation: "partner.wallet.adjust",
      key: c.req.header("Idempotency-Key"),
      request: body,
    },
    async () => {
  const partnerDoc = await getDoc(c.env, `partners/${id}`);
  if (!partnerDoc) throw new ApiError(404, "NOT_FOUND", "Partner not found.");
  const partner = { ...(partnerDoc.data as unknown as PartnerDoc), id };
  const config = await getConfig(c.env);
  const ledgerId = randomId("adj");
  for (let attempt = 0; attempt < 5; attempt++) {
    const pw = await getPartnerWallet(c.env, id, false);
    if (!pw.doc) throw new ApiError(404, "NOT_FOUND", "Partner wallet not found.");
    const current: PartnerWalletDoc = { ...defaultWallet(), ...pw.wallet };
    const now = nowIso();
    let next: PartnerWalletDoc;
    if (body.action === "grant") {
      next = {
        ...current,
        approvedUnits: (current.approvedUnits || 0) + body.units,
        lifetimeUnits: (current.lifetimeUnits || 0) + body.units,
        updatedAt: now,
      };
    } else {
      if (availableUnits(current) < body.units) {
        throw new ApiError(402, "INSUFFICIENT_WITHDRAWABLE_BALANCE", "The partner's available balance is lower than this deduction.", {
          availableUnits: availableUnits(current),
          requestedUnits: body.units,
        });
      }
      next = { ...current, approvedUnits: (current.approvedUnits || 0) - body.units, updatedAt: now };
    }
    const signed = body.action === "grant" ? body.units : -body.units;
    const writes: Write[] = [
      updateWrite(c.env, `partners/${id}/wallet/current`, next as unknown as Record<string, unknown>, { updateTime: pw.doc.updateTime }),
      partnerLedgerWrite(c.env, id, ledgerId, {
        uid: partner.uid,
        orgId: "",
        customerUserId: admin.uid,
        leadId: "",
        unlockId: "",
        type: "admin_adjustment",
        status: "completed",
        creditsDeducted: 0,
        commissionRateBps: 0,
        commissionUnits: 0,
        platformRetainedUnits: 0,
        partnerEarningsUnits: signed,
        currency: "INR",
        conversionRatePaisePerCredit: config.referral.creditToInrPaise,
        reason: body.reason,
        relatedId: "",
        createdAt: now,
        createdBy: admin.uid,
      }),
      financialTxWrite(c.env, {
        id: `ft_${ledgerId}`,
        type: "admin_adjustment",
        status: "completed",
        userId: admin.uid,
        partnerId: id,
        partnerEarningsUnits: signed,
        currency: "INR",
        conversionRate: config.referral.creditToInrPaise,
        reason: body.reason,
        createdAt: now,
        createdBy: admin.uid,
      }),
    ];
    try {
      await commit(c.env, writes);
    } catch (err) {
      if (err instanceof FsError && (err.status === 409 || err.status === 400 || err.status === 412 || err.code === "ABORTED" || err.code === "FAILED_PRECONDITION")) continue;
      throw err;
    }
    await writePlatformAudit(c.env, { uid: admin.uid, email: admin.email }, "wallet.adjusted", id, {
      action: body.action,
      units: body.units,
      credits: formatUnits(body.units),
      reason: body.reason,
      ledgerId,
    });
    return { ok: true, ledgerId, wallet: walletResponse(next, config.referral) };
  }
  throw new ApiError(409, "ADJUST_RETRY", "The adjustment hit concurrent activity. Try again.");
    }
  );
  return c.json(result);
});

app.post("/admin/partners/:id/commissions/:entryId/approve", async (c) => {
  const admin = await requireAdmin(c);
  const id = c.req.param("id");
  const entryId = c.req.param("entryId");
  const body = z.object({ reason: z.string().trim().max(300).optional().default("Commission approved by administrator") }).parse(await c.req.json().catch(() => ({})));
  const result = await withIdempotency(
    c.env,
    {
      scope: `admin:${admin.uid}:partner:${id}`,
      operation: "partner.commission.approve",
      key: c.req.header("Idempotency-Key"),
      request: { entryId, ...body },
    },
    async () => {
      const outcome = await approvePartnerCommission(c.env, { uid: admin.uid, email: admin.email }, id, entryId, body.reason);
      await writePlatformAudit(c.env, { uid: admin.uid, email: admin.email }, "commission.approved", entryId, {
        partnerId: id,
        commissionUnits: outcome.commissionUnits,
        alreadyApproved: Boolean(outcome.alreadyApproved),
        reason: body.reason,
      });
      return { ...outcome, ok: true };
    }
  );
  return c.json(result);
});

// ---------------------------------------------------------------------------
// Partner leads moderation and publishing
// ---------------------------------------------------------------------------

async function releaseRegistryWrites(env: AppEnv["Bindings"], lead: Record<string, unknown>): Promise<Write[]> {
  const keys = Array.isArray(lead.dedupeKeys) ? (lead.dedupeKeys as unknown[]).map(String).filter(Boolean) : [];
  if (keys.length === 0) return [];
  const paths = keys.map((k) => `lead_registry/${registryDocId(k)}`);
  const docs = await getDocs(env, paths);
  const writes: Write[] = [];
  docs.forEach((d, i) => {
    if (d && String(d.data.leadId || "") === String(lead.id || "")) {
      writes.push({ delete: docName(env, paths[i]) });
    }
  });
  return writes;
}

async function claimRegistryForApproval(env: AppEnv["Bindings"], lead: LeadRow, partner: PartnerDoc, keys: string[], prospectId: string, now: string): Promise<Write[]> {
  const paths = keys.map((k) => `lead_registry/${registryDocId(k)}`);
  const docs = await getDocs(env, paths);
  const writes: Write[] = [];
  for (let i = 0; i < keys.length; i++) {
    const path = paths[i];
    const doc = docs[i];
    if (!doc) {
      writes.push(
        createWrite(env, path, {
          key: keys[i],
          leadId: lead.id,
          partnerId: partner.id,
          partnerUid: partner.uid,
          status: "approved",
          prospectId,
          createdAt: now,
        })
      );
    } else if (String(doc.data.leadId || "") === lead.id) {
      writes.push(
        updateWrite(env, path, {
          key: keys[i],
          leadId: lead.id,
          partnerId: partner.id,
          partnerUid: partner.uid,
          status: "approved",
          prospectId,
          updatedAt: now,
        })
      );
    } else {
      throw new ApiError(409, "DUPLICATE_LEAD", "This lead matches a lead already owned by another contributor.");
    }
  }
  return writes;
}

async function approvePartnerLead(env: AppEnv["Bindings"], admin: Caller, lead: LeadRow): Promise<{ prospectId: string; alreadyApproved?: boolean }> {
  if (lead.status === "approved" && lead.prospectId) return { prospectId: String(lead.prospectId), alreadyApproved: true };
  const partnerId = String(lead.contributorId || "");
  const partnerDoc = await getDoc(env, `partners/${partnerId}`);
  if (!partnerDoc) throw new ApiError(409, "PARTNER_NOT_FOUND", "The lead contributor no longer exists.");
  const partner = { ...(partnerDoc.data as unknown as PartnerDoc), id: partnerId };
  if (partner.status !== "active") throw new ApiError(409, "PARTNER_NOT_ACTIVE", "Only leads from active, approved partners can be published.");
  const config = await getConfig(env);
  if (!config.referral.enabled) throw new ApiError(403, "REFERRAL_DISABLED", "The referral partner program is not open right now.");

  const keys = buildDedupeKeys({
    email: String(lead.email || ""),
    phone: String(lead.phone || ""),
    linkedinUrl: String(lead.linkedinUrl || ""),
    website: String(lead.website || ""),
    companyName: String(lead.companyName || ""),
  });
  const now = nowIso();
  const duplicate = await findDuplicates(env, keys, lead.id, {
    email: String(lead.email || ""),
    phone: String(lead.phone || ""),
    linkedinUrl: String(lead.linkedinUrl || ""),
    website: String(lead.website || ""),
    companyName: String(lead.companyName || ""),
  });
  if (duplicate) {
    const reason = `Possible duplicate (${duplicate.source}: ${duplicate.key})`;
    await commit(env, [
      updateWrite(env, `partner_leads/${lead.id}`, {
        status: "duplicate",
        statusReason: reason,
        duplicateOf: duplicate.leadId,
        duplicateMatches: [duplicate.key],
        updatedAt: now,
        statusHistory: appendHistory(lead, "duplicate", admin.uid, reason),
      }),
    ]);
    throw new ApiError(409, "DUPLICATE_LEAD", "This lead matches a lead already owned by another contributor.", {
      duplicateOf: duplicate.leadId,
      source: duplicate.source,
    });
  }

  const category = String(lead.category || lead.industry || "default").trim() || "default";
  const built = buildProspectDocs({
    fullName: lead.contactName,
    title: lead.jobTitle,
    company: lead.companyName,
    domain: String(lead.domain || extractDomain(String(lead.website || ""))),
    industry: lead.industry,
    companySize: lead.companySize,
    city: lead.city,
    state: lead.state,
    country: lead.country,
    email: lead.email,
    phone: lead.phone,
    linkedinUrl: lead.linkedinUrl,
    source: lead.source || "partner-submitted",
    verificationStatus: "partner-submitted",
    category,
    tags: ["partner-contributed", category].filter(Boolean),
  });
  const prospectId = built.prospectId;
  const existing = await getDoc(env, `prospects/${prospectId}`);
  if (existing) {
    const reason = "This lead already exists in the V-Base prospect database";
    await commit(env, [
      updateWrite(env, `partner_leads/${lead.id}`, {
        status: "duplicate",
        statusReason: reason,
        duplicateOf: prospectId,
        duplicateMatches: ["existing-prospect"],
        updatedAt: now,
        statusHistory: appendHistory(lead, "duplicate", admin.uid, reason),
      }),
    ]);
    throw new ApiError(409, "DUPLICATE_LEAD", reason, { duplicateOf: prospectId });
  }
  const publicDoc = {
    ...built.publicDoc,
    contributorPartnerId: partnerId,
    contributorId: partnerId,
    leadId: lead.id,
    leadStatus: "approved",
    category,
    unlockCount: 0,
    totalCommissionUnits: 0,
    totalPlatformRetainedUnits: 0,
    approvedAt: now,
    approvedBy: admin.uid,
  };
  const privateDoc = {
    ...built.privateDoc,
    contributorPartnerId: partnerId,
    leadId: lead.id,
    approvedAt: now,
  };
  const attribution = {
    leadId: lead.id,
    prospectId,
    partnerId,
    partnerUid: partner.uid,
    partnerEmail: partner.email,
    partnerCode: partner.partnerCode,
    submittedAt: lead.submittedAt || now,
    approvedAt: now,
    approvedBy: admin.uid,
    locked: true,
    status: "active",
  };
  const updatedLead = {
    status: "approved",
    prospectId,
    approvedAt: now,
    approvedBy: admin.uid,
    statusReason: "Approved by administrator",
    duplicateOf: "",
    duplicateMatches: [],
    updatedAt: now,
    statusHistory: appendHistory(lead, "approved", admin.uid, "Approved by administrator"),
  };
  try {
    const registryWrites = await claimRegistryForApproval(env, lead, partner, keys.keys, prospectId, now);
    await commit(env, [
      createWrite(env, `prospects/${prospectId}`, publicDoc),
      createWrite(env, `prospect_private/${prospectId}`, privateDoc),
      createWrite(env, `lead_attribution/${prospectId}`, attribution),
      updateWrite(env, `partner_leads/${lead.id}`, updatedLead),
      ...registryWrites,
    ]);
  } catch (err) {
    if (err instanceof FsError && (err.status === 409 || err.status === 400 || err.status === 412 || err.code === "ABORTED" || err.code === "ALREADY_EXISTS")) {
      const recheck = await findDuplicates(env, keys, lead.id, {
        email: String(lead.email || ""),
        phone: String(lead.phone || ""),
        linkedinUrl: String(lead.linkedinUrl || ""),
        website: String(lead.website || ""),
        companyName: String(lead.companyName || ""),
      });
      if (recheck) {
        const reason = `Possible duplicate (${recheck.source}: ${recheck.key})`;
        await commit(env, [
          updateWrite(env, `partner_leads/${lead.id}`, {
            status: "duplicate",
            statusReason: reason,
            duplicateOf: recheck.leadId,
            duplicateMatches: [recheck.key],
            updatedAt: nowIso(),
            statusHistory: appendHistory(lead, "duplicate", admin.uid, reason),
          }),
        ]);
        throw new ApiError(409, "DUPLICATE_LEAD", "This lead matches a lead already owned by another contributor.", {
          duplicateOf: recheck.leadId,
          source: recheck.source,
        });
      }
      throw new ApiError(409, "APPROVAL_CONFLICT", "The lead could not be published because of concurrent activity. Try again.");
    }
    throw err;
  }
  await writePlatformAudit(env, { uid: admin.uid, email: admin.email }, "lead.approved", lead.id, {
    partnerId,
    prospectId,
    companyName: lead.companyName,
    contributorId: partnerId,
  });
  return { prospectId };
}

app.get("/admin/partner-leads", async (c) => {
  await requireAdmin(c);
  const ds = await loadDataset(c.env);
  const status = (c.req.query("status") || "").trim();
  const partnerId = (c.req.query("partnerId") || "").trim();
  const q = (c.req.query("q") || "").toLowerCase().trim();
  let leads = ds.leads.slice();
  if (status) leads = leads.filter((l) => String(l.status) === status);
  if (partnerId) leads = leads.filter((l) => String(l.contributorId) === partnerId);
  if (q) leads = leads.filter((l) => `${l.companyName || ""} ${l.contactName || ""} ${l.email || ""} ${l.contributorName || ""} ${l.contributorId || ""}`.toLowerCase().includes(q));
  const ledgerRows = Object.values(ds.ledgers).flat();
  const enriched: Array<LeadRow & { unlocks: number; earningsUnits: number }> = leads
    .map((l) => {
      const rel = ledgerRows.filter((e) => String(e.leadId || "") === String(l.prospectId || "") || String(e.leadId || "") === String(l.id || ""));
      const commissions = rel.filter((e) => e.type === "contributor_commission");
      const earningsUnits = rel
        .filter((e) => e.type === "contributor_commission" || e.type === "reversal")
        .reduce((s, e) => s + Number(e.partnerEarningsUnits || 0), 0);
      return {
        ...l,
        unlocks: commissions.length,
        earningsUnits,
      } as LeadRow & { unlocks: number; earningsUnits: number };
    })
    .sort((a, b) => String(b.submittedAt || "").localeCompare(String(a.submittedAt || "")));
  return c.json({ leads: enriched, total: enriched.length });
});

app.get("/admin/partner-leads/:id", async (c) => {
  await requireAdmin(c);
  const id = c.req.param("id");
  const doc = await getDoc(c.env, `partner_leads/${id}`);
  if (!doc) throw new ApiError(404, "NOT_FOUND", "Lead not found.");
  const lead: LeadRow = { ...doc.data, id };
  const ds = await loadDataset(c.env);
  const rel = Object.values(ds.ledgers)
    .flat()
    .filter((e) => String(e.leadId || "") === String(lead.prospectId || "") || String(e.leadId || "") === id)
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  const [prospectDoc, privateDoc, attributionDoc] = await Promise.all([
    lead.prospectId ? getDoc(c.env, `prospects/${String(lead.prospectId)}`) : Promise.resolve(null),
    lead.prospectId ? getDoc(c.env, `prospect_private/${String(lead.prospectId)}`) : Promise.resolve(null),
    lead.prospectId ? getDoc(c.env, `lead_attribution/${String(lead.prospectId)}`) : Promise.resolve(null),
  ]);
  const partner = ds.partners.find((p) => p.id === lead.contributorId);
  return c.json({
    lead,
    partner: partner || null,
    prospect: prospectDoc ? { ...prospectDoc.data, id: lead.prospectId } : null,
    privateContact: privateDoc ? privateDoc.data : null,
    attribution: attributionDoc ? attributionDoc.data : null,
    ledger: rel,
  });
});

const LeadPatchSchema = z.object({
  status: z.enum(["submitted", "under_review", "approved", "rejected", "duplicate", "suspended"]),
  reason: z.string().trim().max(500).optional().default(""),
  duplicateOf: z.string().trim().max(120).optional().default(""),
});

app.patch("/admin/partner-leads/:id", async (c) => {
  const admin = await requireAdmin(c);
  const id = c.req.param("id");
  const body = LeadPatchSchema.parse(await c.req.json().catch(() => ({})));
  const doc = await getDoc(c.env, `partner_leads/${id}`);
  if (!doc) throw new ApiError(404, "NOT_FOUND", "Lead not found.");
  const lead: LeadRow = { ...doc.data, id };
  const current = String(lead.status || "");
  const target = body.status;
  const reason = body.reason.trim() || `Administrator changed status to ${target}`;
  const now = nowIso();
  if (current === target) {
    return c.json({ ok: true, status: target, unchanged: true, prospectId: lead.prospectId || "" });
  }

  if (target === "approved") {
    if (lead.prospectId && current === "suspended") {
      const partnerDoc = await getDoc(c.env, `partners/${String(lead.contributorId || "")}`);
      if (!partnerDoc || partnerDoc.data.status !== "active") throw new ApiError(409, "PARTNER_NOT_ACTIVE", "Reactivate the partner before restoring this lead.");
      if (!lead.prospectId) throw new ApiError(409, "NOT_PUBLISHED", "This lead has no published prospect to restore.");
      await commit(c.env, [
        updateWrite(c.env, `partner_leads/${id}`, {
          status: "approved",
          statusReason: reason,
          updatedAt: now,
          statusHistory: appendHistory(lead, "approved", admin.uid, reason),
        }),
        updateWrite(c.env, `prospects/${String(lead.prospectId)}`, { active: true, updatedAt: now }),
        updateWrite(c.env, `lead_attribution/${String(lead.prospectId)}`, { status: "active", updatedAt: now }),
      ]);
      await writePlatformAudit(c.env, { uid: admin.uid, email: admin.email }, "lead.approved", id, { prospectId: lead.prospectId, reactivated: true, reason });
      return c.json({ ok: true, status: "approved", prospectId: lead.prospectId });
    }
    if (!["submitted", "under_review"].includes(current)) {
      throw new ApiError(409, "INVALID_STATUS_TRANSITION", `Cannot approve a lead with status ${current}. Move it to Under Review first if needed.`);
    }
    const outcome = await approvePartnerLead(c.env, admin, lead);
    return c.json({ ok: true, status: "approved", prospectId: outcome.prospectId });
  }

  if (target === "under_review") {
    if (!["submitted", "duplicate"].includes(current)) {
      throw new ApiError(409, "INVALID_STATUS_TRANSITION", `Cannot move a lead from ${current} to Under Review.`);
    }
    const updates: Record<string, unknown> = {
      status: "under_review",
      statusReason: reason,
      updatedAt: now,
      statusHistory: appendHistory(lead, "under_review", admin.uid, reason),
    };
    await commit(c.env, [updateWrite(c.env, `partner_leads/${id}`, updates)]);
    await writePlatformAudit(c.env, { uid: admin.uid, email: admin.email }, "lead.status_changed", id, { from: current, to: target, reason });
    return c.json({ ok: true, status: target });
  }

  if (target === "rejected" || target === "duplicate") {
    const allowed = target === "rejected" ? ["submitted", "under_review", "duplicate"] : ["submitted", "under_review"];
    if (!allowed.includes(current)) {
      throw new ApiError(409, "INVALID_STATUS_TRANSITION", `Cannot change a lead from ${current} to ${target}.`);
    }
    const rel = await releaseRegistryWrites(c.env, lead);
    const updates: Record<string, unknown> = {
      status: target,
      statusReason: reason,
      updatedAt: now,
      statusHistory: appendHistory(lead, target, admin.uid, reason),
    };
    if (target === "duplicate") {
      const keys = buildDedupeKeys({
        email: String(lead.email || ""),
        phone: String(lead.phone || ""),
        linkedinUrl: String(lead.linkedinUrl || ""),
        website: String(lead.website || ""),
        companyName: String(lead.companyName || ""),
      });
      const match = await findDuplicates(c.env, keys, id, {
        email: String(lead.email || ""),
        phone: String(lead.phone || ""),
        linkedinUrl: String(lead.linkedinUrl || ""),
        website: String(lead.website || ""),
        companyName: String(lead.companyName || ""),
      });
      updates.duplicateOf = body.duplicateOf || match?.leadId || "";
      updates.duplicateMatches = match ? [match.key] : [];
    }
    await commit(c.env, [updateWrite(c.env, `partner_leads/${id}`, updates), ...rel]);
    await writePlatformAudit(c.env, { uid: admin.uid, email: admin.email }, "lead.status_changed", id, { from: current, to: target, reason });
    return c.json({ ok: true, status: target });
  }

  if (target === "suspended") {
    if (!["approved", "under_review", "submitted"].includes(current)) {
      throw new ApiError(409, "INVALID_STATUS_TRANSITION", `Cannot suspend a lead with status ${current}.`);
    }
    const writes: Write[] = [
      updateWrite(c.env, `partner_leads/${id}`, {
        status: "suspended",
        statusReason: reason,
        updatedAt: now,
        statusHistory: appendHistory(lead, "suspended", admin.uid, reason),
      }),
    ];
    if (lead.prospectId) {
      writes.push(updateWrite(c.env, `prospects/${String(lead.prospectId)}`, { active: false, updatedAt: now }));
      writes.push(updateWrite(c.env, `lead_attribution/${String(lead.prospectId)}`, { status: "suspended", updatedAt: now }));
    }
    await commit(c.env, writes);
    await writePlatformAudit(c.env, { uid: admin.uid, email: admin.email }, "lead.suspended", id, { reason, prospectId: lead.prospectId || "" });
    return c.json({ ok: true, status: target });
  }

  throw new ApiError(409, "INVALID_STATUS_TRANSITION", "That status change is not allowed.");
});

// ---------------------------------------------------------------------------
// Withdrawals administration
// ---------------------------------------------------------------------------

app.get("/admin/withdrawals", async (c) => {
  await requireAdmin(c);
  const status = (c.req.query("status") || "").trim();
  let rows = await collectCollection(c.env, "partner_withdrawals", 500);
  if (status) rows = rows.filter((w) => String(w.status) === status);
  return c.json({
    withdrawals: rows.sort((a, b) => String(b.requestedAt).localeCompare(String(a.requestedAt))),
  });
});

app.get("/admin/withdrawals/:id", async (c) => {
  await requireAdmin(c);
  const id = c.req.param("id");
  const [doc, payoutDoc] = await Promise.all([getDoc(c.env, `partner_withdrawals/${id}`), getDoc(c.env, `partner_withdrawals/${id}/private/payout`)]);
  if (!doc) throw new ApiError(404, "NOT_FOUND", "Withdrawal not found.");
  return c.json({
    withdrawal: { ...doc.data, id },
    payout: payoutDoc ? { ...payoutDoc.data } : null,
  });
});

const WithdrawalPatchSchema = z.object({
  status: z.enum(["approved", "rejected", "paid", "failed"]),
  reason: z.string().trim().max(500).optional().default(""),
  paymentReference: z.string().trim().max(160).optional().default(""),
});

app.patch("/admin/withdrawals/:id", async (c) => {
  const admin = await requireAdmin(c);
  const id = c.req.param("id");
  const body = WithdrawalPatchSchema.parse(await c.req.json().catch(() => ({})));
  const result = await withIdempotency(
    c.env,
    {
      scope: `admin:${admin.uid}:withdrawal:${id}`,
      operation: "withdrawal.update",
      key: c.req.header("Idempotency-Key"),
      request: body,
    },
    async () => {
  const initialDoc = await getDoc(c.env, `partner_withdrawals/${id}`);
  if (!initialDoc) throw new ApiError(404, "NOT_FOUND", "Withdrawal not found.");
  const initial = initialDoc.data as WithdrawalRow;
  const current = String(initial.status || "");
  const target = body.status;
  const allowed =
    current === "pending" ? ["approved", "rejected"].includes(target) : current === "approved" ? ["paid", "failed"].includes(target) : false;
  if (!allowed) throw new ApiError(409, "INVALID_STATUS_TRANSITION", `Cannot change withdrawal from ${current} to ${target}.`);
  if (target === "paid" && body.paymentReference.trim().length < 2) {
    throw new ApiError(400, "PAYMENT_REFERENCE_REQUIRED", "Enter the payment reference before marking this withdrawal paid.");
  }
  const partnerId = String(initial.partnerId || "");
  const reservedUnits = Number(initial.reservedUnits || 0);
  const amountPaise = Number(initial.amountPaise || 0);
  const reason = body.reason.trim() || `Withdrawal ${target} by administrator`;

  if (target === "approved" || target === "paid") {
    const partnerDoc = await getDoc(c.env, `partners/${partnerId}`);
    if (!partnerDoc) throw new ApiError(404, "NOT_FOUND", "Partner not found.");
    if (partnerDoc.data.status !== "active") throw new ApiError(409, "PARTNER_NOT_ACTIVE", "Reactivate the partner before approving or paying this withdrawal.");
  }

  for (let attempt = 0; attempt < 5; attempt++) {
    const [wdDoc, pw] = await Promise.all([getDoc(c.env, `partner_withdrawals/${id}`), getPartnerWallet(c.env, partnerId, false)]);
    if (!wdDoc) throw new ApiError(404, "NOT_FOUND", "Withdrawal not found.");
    if (!pw.doc) throw new ApiError(409, "WALLET_MISSING", "The partner wallet was not found.");
    const wd = wdDoc.data as WithdrawalRow;
    if (String(wd.status || "") !== current) throw new ApiError(409, "INVALID_STATUS_TRANSITION", "The withdrawal status changed. Refresh and try again.");
    const wallet: PartnerWalletDoc = { ...defaultWallet(), ...pw.wallet };
    if ((target === "approved" || target === "paid") && wallet.frozen) {
      throw new ApiError(403, "WALLET_FROZEN", "The partner wallet is frozen. Unfreeze it before approving or paying withdrawals.");
    }
    const now = nowIso();
    const next: PartnerWalletDoc = { ...wallet, updatedAt: now };
    if (target === "rejected" || target === "failed") {
      if ((next.reservedUnits || 0) < reservedUnits) throw new ApiError(409, "WALLET_MISMATCH", "Reserved balance is lower than this withdrawal.");
      next.reservedUnits = (next.reservedUnits || 0) - reservedUnits;
    } else if (target === "paid") {
      if ((next.reservedUnits || 0) < reservedUnits) throw new ApiError(409, "WALLET_MISMATCH", "Reserved balance is lower than this withdrawal.");
      if ((next.approvedUnits || 0) < reservedUnits) throw new ApiError(409, "WALLET_MISMATCH", "Approved earnings are lower than this withdrawal.");
      next.reservedUnits = (next.reservedUnits || 0) - reservedUnits;
      next.approvedUnits = (next.approvedUnits || 0) - reservedUnits;
      next.paidUnits = (next.paidUnits || 0) + reservedUnits;
      next.paidPaise = (next.paidPaise || 0) + amountPaise;
    }
    const history = Array.isArray(wd.statusHistory) ? (wd.statusHistory as Array<Record<string, unknown>>) : [];
    const updates: Record<string, unknown> = {
      status: target,
      statusReason: reason,
      updatedAt: now,
      statusHistory: [...history, { status: target, at: now, by: admin.uid, reason, ...(body.paymentReference ? { paymentReference: body.paymentReference.trim() } : {}) }],
    };
    if (target === "approved" || target === "rejected") {
      updates.reviewedAt = now;
      updates.reviewedBy = admin.uid;
    }
    if (target === "paid") {
      updates.paymentReference = body.paymentReference.trim();
      updates.paidAt = now;
      updates.paidBy = admin.uid;
      updates.reviewedAt = wd.reviewedAt || now;
      updates.reviewedBy = wd.reviewedBy || admin.uid;
    }
    if (target === "failed") {
      updates.failedAt = now;
      updates.failedBy = admin.uid;
    }
    const prefix = target === "approved" ? "wdapprove" : target === "rejected" ? "wdreject" : target === "paid" ? "wdpaid" : "wdfailed";
    const ledgerEntryId = `${prefix}_${id}`;
    const ledgerType = target === "paid" || target === "failed" ? "withdrawal_payment" : "withdrawal_approval";
    const conversionRate = Number(wd.conversionRatePaisePerCredit || 0);
    const writes: Write[] = [
      updateWrite(c.env, `partner_withdrawals/${id}`, updates, { updateTime: wdDoc.updateTime }),
      updateWrite(c.env, `partners/${partnerId}/wallet/current`, next as unknown as Record<string, unknown>, { updateTime: pw.doc.updateTime }),
      partnerLedgerWrite(c.env, partnerId, ledgerEntryId, {
        uid: String(wd.partnerUid || ""),
        orgId: "",
        customerUserId: admin.uid,
        leadId: "",
        unlockId: "",
        type: ledgerType,
        status: target,
        creditsDeducted: 0,
        commissionRateBps: 0,
        commissionUnits: 0,
        platformRetainedUnits: 0,
        partnerEarningsUnits: 0,
        amountPaise,
        reservedUnits,
        currency: "INR",
        conversionRatePaisePerCredit: conversionRate,
        reason,
        relatedId: id,
        createdAt: now,
        createdBy: admin.uid,
      }),
      financialTxWrite(c.env, {
        id: `ft_${ledgerEntryId}`,
        type: ledgerType,
        status: target,
        userId: admin.uid,
        partnerId,
        creditsDeducted: 0,
        currency: "INR",
        conversionRate,
        amountPaise,
        reason,
        relatedTransactionId: id,
        paymentReference: target === "paid" ? body.paymentReference.trim() : "",
        createdAt: now,
        createdBy: admin.uid,
      }),
    ];
    try {
      await commit(c.env, writes);
    } catch (err) {
      if (err instanceof FsError && (err.status === 409 || err.status === 400 || err.status === 412 || err.code === "ABORTED" || err.code === "FAILED_PRECONDITION")) continue;
      throw err;
    }
    await writePlatformAudit(c.env, { uid: admin.uid, email: admin.email }, "withdrawal.updated", id, {
      partnerId,
      from: current,
      to: target,
      amountPaise,
      reason,
      paymentReference: body.paymentReference.trim(),
    });
    return { ok: true, status: target, amountPaise, wallet: walletResponse(next, { creditToInrPaise: conversionRate || MAX_PARTNER_CREDIT_PAISE }) };
  }
  throw new ApiError(409, "WITHDRAWAL_RETRY", "The withdrawal update hit concurrent activity. Try again.");
    }
  );
  return c.json(result);
});

// ---------------------------------------------------------------------------
// Partner support tickets administration
// ---------------------------------------------------------------------------

app.get("/admin/partner-tickets", async (c) => {
  await requireAdmin(c);
  const rows = await collectCollection(c.env, "partner_tickets", 500);
  return c.json({ tickets: rows.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt))) });
});

app.get("/admin/partner-tickets/:id", async (c) => {
  await requireAdmin(c);
  const id = c.req.param("id");
  const ticket = await getDoc(c.env, `partner_tickets/${id}`);
  if (!ticket) throw new ApiError(404, "NOT_FOUND", "Ticket not found.");
  const messages = await listCollection(c.env, `partner_tickets/${id}/messages`, 200);
  return c.json({
    ticket: { ...ticket.data, id },
    messages: messages.docs.map((d) => withId(d)).sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt))),
  });
});

app.post("/admin/partner-tickets/:id/reply", async (c) => {
  const admin = await requireAdmin(c);
  const id = c.req.param("id");
  const ticket = await getDoc(c.env, `partner_tickets/${id}`);
  if (!ticket) throw new ApiError(404, "NOT_FOUND", "Ticket not found.");
  const body = z
    .object({
      body: z.string().trim().min(1).max(5000),
      status: z.enum(["open", "in_progress", "closed"]).optional(),
    })
    .parse(await c.req.json().catch(() => ({})));
  const now = nowIso();
  const mid = randomId("msg");
  const nextStatus = body.status || (ticket.data.status === "open" ? "in_progress" : ticket.data.status);
  await commit(c.env, [
    createWrite(c.env, `partner_tickets/${id}/messages/${mid}`, {
      authorType: "admin",
      authorId: admin.uid,
      authorName: "V-Base Support",
      authorEmail: admin.email,
      body: body.body,
      createdAt: now,
    }),
    updateWrite(c.env, `partner_tickets/${id}`, {
      status: nextStatus,
      updatedAt: now,
      lastReplyBy: "admin",
      lastReplyAt: now,
      ...(nextStatus === "closed" ? { closedAt: now } : {}),
    }),
  ]);
  await writePlatformAudit(c.env, { uid: admin.uid, email: admin.email }, "partner.ticket_replied", id, { partnerId: ticket.data.partnerId || "", status: nextStatus });
  return c.json({ ok: true });
});

// ---------------------------------------------------------------------------
// Commission approval queue
// ---------------------------------------------------------------------------

app.get("/admin/commissions", async (c) => {
  await requireAdmin(c);
  const ds = await loadDataset(c.env);
  const statusFilter = (c.req.query("status") || "").trim();
  const rows: Array<Record<string, unknown>> = [];
  for (const p of ds.partners) {
    const ledger = ds.ledgers[p.id] || [];
    const approvals = new Map(ledger.filter((e) => e.type === "commission_approval").map((e) => [String(e.relatedId || ""), e]));
    const reversals = new Map(ledger.filter((e) => e.type === "reversal" && e.reverses).map((e) => [String(e.reverses || ""), e]));
    for (const e of ledger) {
      if (e.type !== "contributor_commission") continue;
      const approval = approvals.get(String(e.id));
      const reversal = reversals.get(String(e.id));
      const commissionStatus = reversal ? "reversed" : approval || e.status === "approved" ? "approved" : "pending";
      if (statusFilter && commissionStatus !== statusFilter) continue;
      rows.push({
        ...e,
        partnerName: p.name,
        partnerCode: p.partnerCode,
        partnerEmail: p.email,
        partnerStatus: p.status,
        commissionStatus,
        approvalId: approval?.id || "",
        approvedAt: approval?.createdAt || (e.status === "approved" ? e.createdAt : ""),
        reversedAt: reversal?.createdAt || "",
        reversalId: reversal?.id || "",
      });
    }
  }
  return c.json({ commissions: rows.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))) });
});

// ---------------------------------------------------------------------------
// Financial reports CSV export
// ---------------------------------------------------------------------------

app.get("/admin/referrals/export", async (c) => {
  const admin = await requireAdmin(c);
  const type = (c.req.query("type") || "leads").toLowerCase();
  const [ds, config] = await Promise.all([loadDataset(c.env), getConfig(c.env)]);
  let rows: Array<Record<string, unknown>> = [];
  if (type === "partners") {
    rows = await Promise.all(
      ds.partners.map(async (p) => {
        const s = partnerStats(ds, p.id);
        return {
          partnerId: p.id,
          partnerCode: p.partnerCode,
          name: p.name,
          email: p.email,
          status: p.status,
          tier: p.tier,
          totalLeads: s.totalLeads,
          approvedLeads: s.approvedLeads,
          rejectedLeads: s.rejectedLeads,
          duplicateLeads: s.duplicateLeads,
          totalUnlocks: s.totalUnlocks,
          grossCommissionCredits: formatUnits(s.grossCommissionUnits),
          reversedCommissionCredits: formatUnits(s.reversedCommissionUnits),
          pendingEarningsCredits: formatUnits(s.pendingUnits),
          approvedEarningsCredits: formatUnits(s.approvedUnits),
          availableCredits: formatUnits(s.availableUnits),
          paidCredits: formatUnits(s.paidUnits),
          paidInr: formatPaise(s.paidPaise),
          frozen: s.frozen,
          appliedAt: p.appliedAt,
          reviewedAt: p.reviewedAt || "",
        };
      })
    );
  } else if (type === "leads") {
    rows = ds.leads.map((l) => ({
      leadId: l.id,
      prospectId: l.prospectId || "",
      status: l.status,
      contributorId: l.contributorId || "",
      contributorName: l.contributorName || "",
      contributorEmail: l.contributorEmail || "",
      companyName: l.companyName || "",
      website: l.website || "",
      industry: l.industry || "",
      companySize: l.companySize || "",
      country: l.country || "",
      state: l.state || "",
      city: l.city || "",
      contactName: l.contactName || "",
      jobTitle: l.jobTitle || "",
      email: l.email || "",
      phone: l.phone || "",
      linkedinUrl: l.linkedinUrl || "",
      source: l.source || "",
      description: l.description || "",
      category: l.category || "",
      statusReason: l.statusReason || "",
      duplicateOf: l.duplicateOf || "",
      submittedAt: l.submittedAt || "",
      approvedAt: l.approvedAt || "",
      approvedBy: l.approvedBy || "",
      flagged: Boolean(l.flagged),
      flagReason: l.flagReason || "",
    }));
  } else if (type === "commissions") {
    for (const p of ds.partners) {
      for (const e of ds.ledgers[p.id] || []) {
        if (!["contributor_commission", "commission_approval", "reversal", "admin_adjustment", "withdrawal_request", "withdrawal_approval", "withdrawal_payment"].includes(String(e.type))) continue;
        rows.push({
          partnerId: p.id,
          partnerCode: p.partnerCode,
          partnerName: p.name,
          transactionId: e.id,
          type: e.type,
          status: e.status,
          leadId: e.leadId || "",
          unlockId: e.unlockId || "",
          creditsDeducted: e.creditsDeducted || 0,
          commissionRatePercent: Number(e.commissionRateBps || 0) / 100,
          commissionCredits: formatUnits(Number(e.commissionUnits || 0)),
          platformRetainedCredits: formatUnits(Number(e.platformRetainedUnits || 0)),
          partnerEarningsCredits: formatUnits(Number(e.partnerEarningsUnits || 0)),
          amountInr: Number(e.amountPaise || 0) / 100,
          currency: e.currency || "INR",
          conversionRatePaisePerCredit: e.conversionRatePaisePerCredit || "",
          reason: e.reason || "",
          relatedId: e.relatedId || "",
          createdAt: e.createdAt || "",
        });
      }
    }
  } else if (type === "withdrawals") {
    rows = ds.withdrawals.map((w) => ({
      withdrawalId: w.id,
      partnerId: w.partnerId || "",
      partnerCode: w.partnerCode || "",
      partnerName: w.partnerName || "",
      partnerEmail: w.partnerEmail || "",
      amountInr: Number(w.amountPaise || 0) / 100,
      reservedUnits: w.reservedUnits || 0,
      conversionRatePaisePerCredit: w.conversionRatePaisePerCredit || "",
      status: w.status || "",
      payoutSummary: JSON.stringify(w.payoutSummary || {}),
      paymentReference: w.paymentReference || "",
      requestedAt: w.requestedAt || "",
      reviewedAt: w.reviewedAt || "",
      paidAt: w.paidAt || "",
      reason: w.statusReason || "",
    }));
  } else if (type === "monthly") {
    const byMonth = new Map<string, { earningsUnits: number; platformRetainedUnits: number; unlocks: number; creditsBurned: number }>();
    for (const p of ds.partners) {
      for (const e of ds.ledgers[p.id] || []) {
        if (e.type !== "contributor_commission" && e.type !== "reversal") continue;
        const month = String(e.createdAt || "").slice(0, 7) || "unknown";
        const m = byMonth.get(month) || { earningsUnits: 0, platformRetainedUnits: 0, unlocks: 0, creditsBurned: 0 };
        m.earningsUnits += Number(e.partnerEarningsUnits || 0);
        m.platformRetainedUnits += Number(e.platformRetainedUnits || 0);
        if (e.type === "contributor_commission") {
          m.unlocks += 1;
          m.creditsBurned += Number(e.creditsDeducted || 0);
        }
        byMonth.set(month, m);
      }
    }
    rows = [...byMonth.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([month, v]) => ({
        month,
        unlocks: v.unlocks,
        creditsBurned: v.creditsBurned,
        commissionCredits: formatUnits(v.earningsUnits),
        platformRetainedCredits: formatUnits(v.platformRetainedUnits),
        commissionInr: formatPaise(unitsToPaise(Math.max(0, v.earningsUnits), config.referral.creditToInrPaise)),
        platformRetainedInr: formatPaise(unitsToPaise(Math.max(0, v.platformRetainedUnits), config.referral.creditToInrPaise)),
      }));
  } else {
    throw new ApiError(400, "INVALID_TYPE", "Export type must be partners, leads, commissions, withdrawals or monthly.");
  }
  await writePlatformAudit(c.env, { uid: admin.uid, email: admin.email }, "referrals.exported", type, { rows: rows.length });
  return csvResponse(rows, `vbase-referrals-${type}-${new Date().toISOString().slice(0, 10)}.csv`);
});



export default app;
