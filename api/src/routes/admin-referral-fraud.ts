import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../lib/types";
import { ApiError, nowIso } from "../lib/http";
import { commit, getDoc, createWrite, updateWrite } from "../lib/firebase";
import { requireAdmin } from "../lib/admin-auth";
import { collectCollection, writePlatformAudit } from "../lib/referral";
import { paginateByField, parsePageParams } from "../lib/pagination";
import { hashKey } from "../lib/prospects";

const app = new Hono<AppEnv>();

function riskLevel(score: number): string {
  if (score >= 75) return "critical";
  if (score >= 50) return "high";
  if (score >= 25) return "moderate";
  return "low";
}

app.get("/admin/referrals/fraud-alerts", async (c) => {
  await requireAdmin(c);
  const statusFilter = (c.req.query("status") || "").trim();
  const orgs = await collectCollection(c.env, "orgs", 2000);
  const partners = await collectCollection(c.env, "partners", 1000);
  const partnerMap = new Map(partners.map((p) => [String(p.id), p]));

  // commission/reversal totals per partner
  const partnerStats: Record<string, { gross: number; reversed: number; commissions: number }> = {};
  for (const p of partners) {
    const pid = String(p.id);
    const ledger = await collectCollection(c.env, `partners/${pid}/ledger`, 2000);
    let gross = 0, reversed = 0, commissions = 0;
    for (const e of ledger) {
      if (String(e.type) === "customer_referral_commission") {
        gross += Number(e.partnerEarningsUnits || e.commissionUnits || 0);
        commissions += 1;
      } else if (String(e.type) === "reversal") {
        reversed += Math.abs(Number(e.partnerEarningsUnits || 0));
      }
    }
    partnerStats[pid] = { gross, reversed, commissions };
  }

  // email -> orgs
  const emailToOrgs: Record<string, string[]> = {};
  for (const o of orgs) {
    const email = String(o.ownerEmail || o.email || "").trim().toLowerCase();
    if (!email) continue;
    (emailToOrgs[email] = emailToOrgs[email] || []).push(String(o.id));
  }

  const alerts: Array<Record<string, unknown>> = [];
  const now = nowIso();

  for (const o of orgs) {
    const orgId = String(o.id);
    const pid = String(o.referredByPartnerId || "").trim();
    if (!pid) continue;
    const partner = partnerMap.get(pid);
    if (!partner) continue;

    let score = 0;
    const flags: string[] = [];
    const evidence: string[] = [];

    // self-referral
    const partnerUid = String(partner.uid || "").trim();
    const partnerEmail = String(partner.email || "").trim().toLowerCase();
    const ownerUid = String(o.ownerId || "").trim();
    const ownerEmail = String(o.ownerEmail || o.email || "").trim().toLowerCase();
    if (partnerUid && ownerUid && partnerUid === ownerUid) {
      score += 40;
      flags.push("self_referral_uid");
      evidence.push("Partner UID matches organisation owner UID.");
    }
    if (partnerEmail && ownerEmail && partnerEmail === ownerEmail) {
      score += 40;
      flags.push("self_referral_email");
      evidence.push("Partner email matches organisation owner email.");
    }

    // duplicate email across orgs
    if (ownerEmail && (emailToOrgs[ownerEmail] || []).length > 1) {
      score += 15;
      flags.push("duplicate_email");
      evidence.push(`Email used across ${(emailToOrgs[ownerEmail] || []).length} organisations.`);
    }

    // high reversal ratio
    const stats = partnerStats[pid] || { gross: 0, reversed: 0, commissions: 0 };
    if (stats.gross > 0 && stats.reversed / stats.gross > 0.3) {
      score += 20;
      flags.push("high_reversal_ratio");
      evidence.push(`Reversed ${Math.round((stats.reversed / stats.gross) * 100)}% of gross commissions.`);
    }

    // many registrations in short window (simple: > 10 referred orgs)
    const referredCount = orgs.filter((x) => String(x.referredByPartnerId || "") === pid).length;
    if (referredCount > 10) {
      score += 10;
      flags.push("high_registration_volume");
      evidence.push(`${referredCount} referred organisations for this partner.`);
    }

    if (flags.length === 0) continue;

    score = Math.min(100, score);
    const alertId = `fra_${hashKey(`${orgId}|${pid}|${flags.join(",")}`)}`;
    const alert = {
      id: alertId,
      orgId,
      partnerId: pid,
      partnerName: String(partner.name || ""),
      riskScore: score,
      riskLevel: riskLevel(score),
      flags,
      evidence,
      status: "open",
      detectedAt: now,
      reviewedBy: "",
      reviewedAt: "",
      reviewNote: "",
    };

    const existing = await getDoc(c.env, `referral_fraud_alerts/${alertId}`);
    if (!existing) {
      await commit(c.env, [createWrite(c.env, `referral_fraud_alerts/${alertId}`, alert as Record<string, unknown>)]);
    } else if (String(existing.data.status || "") === "open") {
      // keep existing open alert
    }

    if (statusFilter && String(existing?.data?.status || alert.status) !== statusFilter) continue;
    alerts.push(existing ? { id: alertId, ...existing.data } : alert);
  }

  alerts.sort((a, b) => Number(b.riskScore || 0) - Number(a.riskScore || 0) || String(a.id).localeCompare(String(b.id)));
  const params = parsePageParams(new URL(c.req.url).searchParams);
  const page = paginateByField(alerts as Array<Record<string, any>>, params, "id");
  return c.json({
    alerts: page.items,
    total: alerts.length,
    pageSize: params.pageSize,
    nextCursor: page.nextCursor || null,
    hasMore: page.hasMore,
  });
});

const resolveSchema = z.object({
  status: z.enum(["reviewed", "dismissed", "escalated"]),
  note: z.string().trim().min(1).max(1000),
});

app.post("/admin/referrals/fraud-alerts/:id/resolve", async (c) => {
  const admin = await requireAdmin(c);
  const id = c.req.param("id");
  const body = resolveSchema.parse(await c.req.json().catch(() => ({})));
  const doc = await getDoc(c.env, `referral_fraud_alerts/${id}`);
  if (!doc) throw new ApiError(404, "NOT_FOUND", "Fraud alert not found.");
  const now = nowIso();
  await commit(c.env, [updateWrite(c.env, `referral_fraud_alerts/${id}`, {
    status: body.status,
    reviewedBy: admin.uid,
    reviewedAt: now,
    reviewNote: body.note,
    updatedAt: now,
  })]);
  await writePlatformAudit(c.env, { uid: admin.uid, email: admin.email }, "referral.fraud_alert_resolved", id, {
    status: body.status,
    note: body.note,
  });
  return c.json({ ok: true, id, status: body.status });
});

export default app;
