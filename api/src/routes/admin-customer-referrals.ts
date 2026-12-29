import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../lib/types";
import { ApiError, nowIso } from "../lib/http";
import { commit, getDoc, updateWrite } from "../lib/firebase";
import { requireAdmin } from "../lib/admin-auth";
import { getConfig } from "../lib/config";
import { collectCollection, writePlatformAudit } from "../lib/referral";

const app = new Hono<AppEnv>();

app.get("/admin/referrals/customers", async (c) => {
  await requireAdmin(c);
  const partnerId = (c.req.query("partnerId") || "").trim();
  const status = (c.req.query("status") || "").trim();
  const q = (c.req.query("q") || "").trim().toLowerCase();
  const orgs = await collectCollection(c.env, "orgs", 2000);
  const referred = orgs.filter((o) => String(o.referredByPartnerId || "").trim());
  // commission totals by org
  const partners = await collectCollection(c.env, "partners", 1000);
  const commByOrg: Record<string, { gross: number; pending: number; approved: number; reversed: number; renewals: number }> = {};
  for (const p of partners) {
    const pid = String(p.id || "");
    const ledger = await collectCollection(c.env, `partners/${pid}/ledger`, 2000);
    for (const e of ledger) {
      if (String(e.type || "") !== "customer_referral_commission" && String(e.type || "") !== "reversal") continue;
      const oid = String(e.orgId || "");
      if (!oid) continue;
      if (!commByOrg[oid]) commByOrg[oid] = { gross: 0, pending: 0, approved: 0, reversed: 0, renewals: 0 };
      if (String(e.type) === "customer_referral_commission") {
        const units = Number(e.partnerEarningsUnits || e.commissionUnits || 0);
        commByOrg[oid].gross += units;
        if (String(e.status) === "pending") commByOrg[oid].pending += units;
        if (String(e.status) === "approved") commByOrg[oid].approved += units;
        if (String(e.purchaseType || "").toLowerCase().includes("renewal") || String(e.purchaseType || "").toLowerCase().includes("subscription")) {
          commByOrg[oid].renewals += 1;
        }
      } else {
        commByOrg[oid].reversed += Math.abs(Number(e.partnerEarningsUnits || 0));
      }
    }
  }
  let rows = referred.map((o) => {
    const pid = String(o.referredByPartnerId || "");
    const partner = partners.find((p) => String(p.id) === pid);
    const c = commByOrg[String(o.id)] || { gross: 0, pending: 0, approved: 0, reversed: 0, renewals: 0 };
    return {
      orgId: String(o.id),
      orgName: String(o.name || ""),
      planId: String(o.planId || ""),
      referredByPartnerId: pid,
      referredByCode: String(o.referredByCode || ""),
      referralStatus: String(o.referralStatus || "registered"),
      referralAttributedAt: String(o.referralAttributedAt || ""),
      renewalCount: Number(o.referralRenewalCount || 0),
      lastRenewalAt: String(o.referralLastRenewalAt || ""),
      partnerName: String(partner?.name || ""),
      partnerCode: String(partner?.partnerCode || ""),
      commissions: c,
      netCommissionUnits: c.gross - c.reversed,
    };
  });
  if (partnerId) rows = rows.filter((r) => r.referredByPartnerId === partnerId);
  if (status) rows = rows.filter((r) => r.referralStatus === status);
  if (q) rows = rows.filter((r) => `${r.orgName} ${r.orgId} ${r.partnerName} ${r.partnerCode}`.toLowerCase().includes(q));
  rows.sort((a, b) => String(b.referralAttributedAt).localeCompare(String(a.referralAttributedAt)));
  return c.json({ customers: rows, total: rows.length });
});

app.get("/admin/referrals/customer-summary", async (c) => {
  await requireAdmin(c);
  const orgs = await collectCollection(c.env, "orgs", 2000);
  const referred = orgs.filter((o) => String(o.referredByPartnerId || "").trim());
  const partners = await collectCollection(c.env, "partners", 1000);
  let gross = 0, pending = 0, approved = 0, reversed = 0, renewals = 0, paidCustomers = 0, activeSubs = 0, expired = 0, cancelled = 0;
  for (const o of referred) {
    const st = String(o.referralStatus || "registered");
    if (st === "paid" || st === "active_subscription") paidCustomers += 1;
    if (st === "active_subscription") activeSubs += 1;
    if (st === "expired") expired += 1;
    if (st === "cancelled") cancelled += 1;
    renewals += Number(o.referralRenewalCount || 0);
  }
  for (const p of partners) {
    const ledger = await collectCollection(c.env, `partners/${String(p.id)}/ledger`, 2000);
    for (const e of ledger) {
      if (String(e.type || "") === "customer_referral_commission") {
        const units = Number(e.partnerEarningsUnits || e.commissionUnits || 0);
        gross += units;
        if (String(e.status) === "pending") pending += units;
        if (String(e.status) === "approved") approved += units;
      } else if (String(e.type) === "reversal") {
        reversed += Math.abs(Number(e.partnerEarningsUnits || 0));
      }
    }
  }
  const config = await getConfig(c.env);
  return c.json({
    referredCustomers: referred.length,
    paidCustomers,
    activeSubscriptions: activeSubs,
    expiredSubscriptions: expired,
    cancelledSubscriptions: cancelled,
    totalRenewals: renewals,
    grossCommissionUnits: gross,
    pendingCommissionUnits: pending,
    approvedCommissionUnits: approved,
    reversedCommissionUnits: reversed,
    netCommissionUnits: gross - reversed,
    liabilitiesUnits: pending + approved,
    config: {
      customerReferralEnabled: config.referral.customerReferralEnabled,
      recurringEnabled: config.referral.customerReferralRecurringEnabled,
      eligibilityDays: config.referral.customerReferralEligibilityDays,
      recurringDurationMonths: config.referral.customerReferralRecurringDurationMonths,
      maxRenewals: config.referral.customerReferralMaxRenewals,
    },
  });
});

app.patch("/admin/referrals/attribution/:orgId", async (c) => {
  const admin = await requireAdmin(c);
  const orgId = c.req.param("orgId");
  const body = z.object({
    partnerId: z.string().trim().min(1).max(80).nullable(),
    reason: z.string().trim().min(3).max(500),
  }).parse(await c.req.json().catch(() => ({})));
  const orgDoc = await getDoc(c.env, `orgs/${orgId}`);
  if (!orgDoc) throw new ApiError(404, "NOT_FOUND", "Organization not found.");
  const orgData = orgDoc.data as Record<string, unknown>;
  let partnerCode = "";
  if (body.partnerId) {
    const partnerDoc = await getDoc(c.env, `partners/${body.partnerId}`);
    if (!partnerDoc) throw new ApiError(404, "NOT_FOUND", "Partner not found.");
    if (String(partnerDoc.data.status || "") !== "active") throw new ApiError(409, "PARTNER_NOT_ACTIVE", "Only active partners can be assigned.");
    partnerCode = String(partnerDoc.data.partnerCode || "");
  }
  const now = nowIso();
  const previousPartnerId = String(orgData.referredByPartnerId || "");
  const updates: Record<string, unknown> = {
    referredByPartnerId: body.partnerId || "",
    referredByCode: partnerCode,
    referralAttributedAt: body.partnerId ? now : orgData.referralAttributedAt || now,
    referralStatus: body.partnerId ? String(orgData.referralStatus || "registered") : "unattributed",
    referralCorrectedBy: admin.uid,
    referralCorrectedAt: now,
    referralCorrectionReason: body.reason,
    updatedAt: now,
  };
  await commit(c.env, [updateWrite(c.env, `orgs/${orgId}`, updates)]);
  // update referral_attributions doc
  if (body.partnerId) {
    await commit(c.env, [updateWrite(c.env, `referral_attributions/${orgId}`, {
      orgId,
      uid: String(orgData.ownerId || ""),
      partnerId: body.partnerId,
      code: partnerCode,
      attributedAt: now,
      status: String(orgData.referralStatus || "registered"),
      locked: true,
      policy: "admin_correction",
      correctedBy: admin.uid,
      correctedAt: now,
      correctionReason: body.reason,
    })]);
  }
  await writePlatformAudit(c.env, { uid: admin.uid, email: admin.email }, "referral.attribution_corrected", orgId, {
    from: previousPartnerId,
    to: body.partnerId || "",
    reason: body.reason,
  });
  return c.json({ ok: true, orgId, partnerId: body.partnerId || null });
});

export default app;
