import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../lib/types";
import { ApiError, nowIso, randomId } from "../lib/http";
import { commit, createWrite, getDoc, listCollection } from "../lib/firebase";
import { withId } from "../lib/firebase";
import { requireOrg } from "../lib/auth";
import { rateLimit, requireModule, requirePermission, writeAudit } from "../lib/access";
import { fieldPriceFor, getConfig, nextMonthlyResetIso } from "../lib/config";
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
    monthlyCreditsGranted: isFree ? config.starterCredits : 0,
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
      packageId: z.string().trim().min(1).max(60),
      note: z.string().trim().max(500).optional().default(""),
    })
    .parse(await c.req.json().catch(() => ({})));
  const config = await getConfig(c.env);
  const pkg = config.packages.find((p) => p.id === body.packageId && p.active !== false);
  if (!pkg) throw new ApiError(404, "PACKAGE_NOT_FOUND", "This package is not available.");
  const id = randomId("creq");
  const now = nowIso();
  const record: Record<string, unknown> = {
    id,
    orgId: caller.orgId,
    orgName: caller.org.name,
    packageId: pkg.id,
    packageName: pkg.name,
    credits: pkg.credits,
    price: pkg.price,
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
  await writeAudit(c.env, caller.orgId, caller, "credits.request_created", id, { packageId: pkg.id, credits: pkg.credits });
  return c.json({
    ok: true,
    id,
    status: "pending",
    paymentMode: "manual",
    message: "Your request is recorded. V-Base does not take online payment yet: an administrator will confirm payment details and allocate credits manually after payment is verified.",
  }, 201);
});

void getDoc;

export default app;
