import { Hono } from "hono";
import type { AppEnv } from "../lib/types";
import { getDoc } from "../lib/firebase";
import { requireAdmin } from "../lib/admin-auth";
import { collectCollection } from "../lib/referral";

const app = new Hono<AppEnv>();

app.get("/admin/referrals/payout-eligibility", async (c) => {
  await requireAdmin(c);
  const minThresholdUnits = Number(c.req.query("minUnits") || "0");
  const partners = await collectCollection(c.env, "partners", 1000);
  const eligible: Array<Record<string, unknown>> = [];
  for (const p of partners) {
    const pid = String(p.id);
    const walletDoc = await getDoc(c.env, `partners/${pid}/wallet/current`);
    const wallet = (walletDoc?.data as Record<string, unknown>) || {};
    const available = Number(wallet.availableUnits || wallet.approvedUnits || 0) - Number(wallet.reservedUnits || 0);
    const status = String(p.status || "");
    const riskScore = Number(p.riskScore || 0);
    if (status !== "active") continue;
    if (riskScore >= 75) continue;
    if (available < minThresholdUnits) continue;
    eligible.push({
      partnerId: pid,
      partnerName: String(p.name || ""),
      partnerCode: String(p.partnerCode || ""),
      tier: String(p.tier || "starter"),
      availableUnits: Math.max(0, available),
      reservedUnits: Number(wallet.reservedUnits || 0),
      riskScore,
      status: "eligible",
    });
  }
  eligible.sort((a, b) => Number(b.availableUnits || 0) - Number(a.availableUnits || 0));
  return c.json({ eligible, total: eligible.length });
});

export default app;
