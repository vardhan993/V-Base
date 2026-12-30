import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../lib/types";
import { ApiError, nowIso, randomId } from "../lib/http";
import { commit, createWrite, getDoc, listCollection } from "../lib/firebase";
import { withId } from "../lib/firebase";
import { requireOrg } from "../lib/auth";
import { rateLimit, requireModule, requirePermission, writeAudit } from "../lib/access";
import { fieldPriceFor, getConfig, nextMonthlyResetIso, type PackageDef } from "../lib/config";
import { getWallet } from "../lib/credits";

const app = new Hono<AppEnv>();

app.get("/credits", async (c) => {
  const caller = await requireOrg(c);
  requirePermission(caller, "credits.view");
  const config = await getConfig(c.env);
  const wallet = await getWallet(c.env, caller.orgId, caller.org.creditBalance || 0);
  const ledger = await listCollection(c.env, `orgs/${caller.orgId}/credit_ledger`, 10);
  const entries = ledger.docs
    .map((d) => (withId(d)))
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
    .slice(0, 10);
  const fieldPrices = {
    fullName: fieldPriceFor(config, "fullName"),
    email: fieldPriceFor(config, "email"),
    phone: fieldPriceFor(config, "phone"),
    linkedin: fieldPriceFor(config, "linkedin"),
  };
  const isFree = caller.org.planId === "free";
  return c.json({
    wallet,
    unlockCost: config.unlockCost,
    fieldPrices,
    freePlan: config.freePlan,
    isFreePlan: isFree,
    monthlyResetAt: nextMonthlyResetIso(),
    monthlyCreditsGranted: isFree ? config.freePlan.monthlyCredits : 0,
    freePlanPeriod: isFree ? String((caller.org as unknown as Record<string, unknown>).freePlanPeriod || "") : "",
    lowBalanceThreshold: Math.max(10, config.unlockCost * 3),
    packages: config.packages.filter((p) => p.active !== false),
    recentLedger: entries,
    planId: caller.org.planId,
    exportAllowed: caller.org.exportAllowed,
    bulkUnlockAllowed: caller.org.bulkUnlockAllowed,
    paymentMode: config.paymentMode,
    supportEmail: config.supportEmail,
  });
});

app.get("/credits/ledger", async (c) => {
  const caller = await requireOrg(c);
  requirePermission(caller, "credits.view");
  const pageSize = Math.min(100, Math.max(1, Number(c.req.query("pageSize") || 25)));
  const pageToken = c.req.query("pageToken") || undefined;
  const list = await listCollection(c.env, `orgs/${caller.orgId}/credit_ledger`, pageSize, pageToken, "createdAt desc");
  const entries = list.docs
    .map((d) => (withId(d)))
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  return c.json({ entries, nextPageToken: list.nextPageToken || null });
});

app.get("/credits/requests", async (c) => {
  const caller = await requireOrg(c);
  requirePermission(caller, "credits.view");
  const list = await listCollection(c.env, `orgs/${caller.orgId}/credit_requests`, 50);
  return c.json({
    requests: list.docs
      .map((d) => (withId(d)))
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))),
  });
});

app.post("/credits/requests", async (c) => {
  const caller = await requireOrg(c);
  requirePermission(caller, "credits.request");
  await requireModule(c.env, "prospects");
  rateLimit(`credit-req:${caller.orgId}`, 10, 3600_000);
  const body = z
    .object({
      packageId: z.string().trim().min(1).max(60).optional(),
      extraCredits: z.number().int().min(1).max(100_000).optional(),
      note: z.string().trim().max(500).optional().default(""),
    })
    .parse(await c.req.json().catch(() => ({})));
  const config = await getConfig(c.env);
  let pkg: PackageDef | undefined;
  let kind: "plan" | "extra" = "plan";
  let credits = 0;
  let price = 0;
  let unitPrice = 0;
  if (body.extraCredits) {
    // Extra credits are a paid-plan top-up priced by the workspace's own plan.
    if (caller.org.planId === "free") {
      throw new ApiError(400, "EXTRA_CREDITS_PAID_ONLY", "Extra credits are available on paid plans. Choose a plan to upgrade.");
    }
    pkg = config.packages.find((p) => p.id === caller.org.planId && p.active !== false);
    if (!pkg) throw new ApiError(404, "PACKAGE_NOT_FOUND", "Your current plan is not available for extra credits.");
    kind = "extra";
    credits = body.extraCredits;
    unitPrice = pkg.extraCreditPrice;
    price = Math.round(credits * unitPrice * 100) / 100;
  } else {
    if (!body.packageId) throw new ApiError(400, "PACKAGE_REQUIRED", "Choose a package to request.");
    pkg = config.packages.find((p) => p.id === body.packageId && p.active !== false);
    if (!pkg) throw new ApiError(404, "PACKAGE_NOT_FOUND", "This package is not available.");
    credits = pkg.credits;
    price = pkg.price;
    unitPrice = Math.round((pkg.price / Math.max(1, pkg.credits)) * 100) / 100;
  }
  const id = randomId("creq");
  const now = nowIso();
  const record: Record<string, unknown> = {
    id,
    orgId: caller.orgId,
    orgName: caller.org.name,
    kind,
    packageId: pkg.id,
    packageName: kind === "extra" ? `Extra credits — ${pkg.name}` : pkg.name,
    credits,
    price,
    unitPrice,
    currency: pkg.currency,
    requestedBy: caller.uid,
    requestedByEmail: caller.email,
    note: body.note,
    status: "pending",
    paymentReference: "",
    createdAt: now,
    updatedAt: now,
  };
  await commit(c.env, [
    createWrite(c.env, `credit_requests/${id}`, record),
    createWrite(c.env, `orgs/${caller.orgId}/credit_requests/${id}`, record),
  ]);
  await writeAudit(c.env, caller.orgId, caller, "credits.request_created", id, { packageId: pkg.id, credits, kind });
  return c.json({
    ok: true,
    id,
    status: "pending",
    paymentMode: "manual",
    message:
      kind === "extra"
        ? `Your extra credit request for ${credits.toLocaleString()} credits (${pkg.currency} ${price}) is recorded. V-Base does not take online payment yet: an administrator will confirm payment details and add the credits after payment is verified.`
        : "Your request is recorded. V-Base does not take online payment yet: an administrator will confirm payment details and allocate credits manually after payment is verified.",
  }, 201);
});

void getDoc;

export default app;
