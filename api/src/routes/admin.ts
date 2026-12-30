import { Hono } from "hono";
import { z } from "zod";
import type { AppContext, AppEnv, Caller, WalletDoc } from "../lib/types";
import { ApiError, nowIso, randomId } from "../lib/http";
import {
  commit,
  createWrite,
  deleteDoc,
  docName,
  getDoc,
  getDocs,
  listCollection,
  runCount,
  runQuery,
  updateWrite,
  type Write,
} from "../lib/firebase";
import { withId, idOf } from "../lib/firebase";
import { requireCaller } from "../lib/auth";
import { requirePlatformOwner } from "../lib/admin-auth";
import { bumpStats, createNotification } from "../lib/access";
import {
  DEFAULT_CONFIG,
  MAX_COMMISSION_BPS,
  MAX_PARTNER_CREDIT_PAISE,
  getConfig,
  mergeEnrichmentConfig,
  mergeFieldPrices,
  mergeFreePlan,
  mergeReferralConfig,
  normalizePackages,
  packageProfitability,
  type PackageDef,
  type PlatformConfig,
} from "../lib/config";
import { invalidatePublicConfigCache } from "../lib/cache";
import { withIdempotency } from "../lib/idempotency";
import { adjustCredits, reverseLedgerEntry } from "../lib/credits";

const app = new Hono<AppEnv>();

async function requireAdmin(c: AppContext): Promise<Caller> {
  const caller = await requireCaller(c);
  if (!caller.isPlatformAdmin || (caller.supportAccess && !caller.isPlatformOwner)) {
    throw new ApiError(403, "FORBIDDEN", "Platform administrator access is required.");
  }
  return caller;
}

async function platformAudit(env: AppEnv["Bindings"], actor: { uid: string; email: string }, action: string, target = "", meta?: Record<string, unknown>) {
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
// Overview and analytics
// ---------------------------------------------------------------------------

app.get("/admin/overview", async (c) => {
  await requireAdmin(c);
  const [statsDoc, config, orgsList, delDoc, reqList, auditList, txList, adminsList] = await Promise.all([
    getDoc(c.env, "platform_stats/global"),
    getConfig(c.env),
    listCollection(c.env, "orgs", 100),
    listCollection(c.env, "data_deletion_requests", 50),
    listCollection(c.env, "credit_requests", 100),
    listCollection(c.env, "platform_audit", 20),
    listCollection(c.env, "financial_transactions", 20, undefined, "createdAt desc"),
    listCollection(c.env, "platform_admins", 100),
  ]);
  let users = 0;
  let openTickets = 0;
  let partners = 0;
  let transactions = 0;
  let pendingWithdrawals = 0;
  let approvedPartnerLeads = 0;
  try {
    users = await runCount(c.env, { from: [{ collectionId: "users" }] });
    pendingWithdrawals = await runCount(c.env, {
      from: [{ collectionId: "partner_withdrawals" }],
      where: { fieldFilter: { field: { fieldPath: "status" }, op: "EQUAL", value: { stringValue: "pending" } } },
    });
    approvedPartnerLeads = await runCount(c.env, {
      from: [{ collectionId: "partner_leads" }],
      where: { fieldFilter: { field: { fieldPath: "status" }, op: "EQUAL", value: { stringValue: "approved" } } },
    });
    openTickets = await runCount(c.env, {
      from: [{ collectionId: "support_tickets" }],
      where: {
        fieldFilter: {
          field: { fieldPath: "status" },
          op: "IN",
          value: { arrayValue: { values: [{ stringValue: "Open" }, { stringValue: "In Progress" }, { stringValue: "Waiting for Customer" }] } },
        },
      },
    });
    partners = await runCount(c.env, { from: [{ collectionId: "partners" }] });
    transactions = await runCount(c.env, { from: [{ collectionId: "financial_transactions" }] });
  } catch {
    // counts are best effort
  }
  const orgs = orgsList.docs.map((d) => (withId(d)));
  const activeOrgs = orgs.filter((o) => o.status === "active").length;
  const admins = adminsList.docs
    .map((d) => withId(d))
    .filter((a) => a.active === true)
    .map((a) => ({ ...a, role: a.role === "owner" ? "owner" : "admin" }));
  const stats = (statsDoc?.data as Record<string, number>) || {};
  return c.json({
    stats: {
      orgs: orgs.length,
      orgsActive: activeOrgs,
      orgsSuspended: orgs.length - activeOrgs,
      users,
      platformAdmins: admins.length,
      partners,
      transactions,
      searches: Number(stats.searches || 0),
      unlocks: Number(stats.unlocks || 0),
      creditsConsumed: Number(stats.creditsConsumed || 0),
      creditsIssued: Number(stats.creditsIssued || 0),
      revenueRecorded: Number(stats.revenueRecorded || 0),
      tickets: Number(stats.tickets || 0),
      openTickets,
      pendingWithdrawals,
      approvedPartnerLeads,
      retainedCredits: Number(stats.retainedCredits || 0),
      partnerCommissionUnits: Number(stats.partnerCommissions || 0),
      freePlanUsers: orgs.filter((o) => String(o.planId || "") === "free").length,
      paidPlanUsers: orgs.filter((o) => String(o.planId || "") !== "free").length,
    },
    orgs,
    config,
    admins,
    deletionRequests: delDoc.docs.map((d) => (withId(d))),
    creditRequests: reqList.docs.map((d) => (withId(d))).filter((r) => r.status === "pending"),
    recentAudit: auditList.docs.map((d) => (withId(d))).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))),
    recentTransactions: txList.docs.map((d) => (withId(d))).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))),
  });
});

app.get("/admin/analytics", async (c) => {
  await requireAdmin(c);
  const [statsDoc, orgsList, config] = await Promise.all([getDoc(c.env, "platform_stats/global"), listCollection(c.env, "orgs", 100), getConfig(c.env)]);
  const orgs = orgsList.docs.map((d) => (withId(d)));
  const usageToday = orgs.map((o) => ({
    orgId: o.id,
    name: o.name,
    planId: o.planId,
    status: o.status,
    creditBalance: Number(o.creditBalance || 0),
    usage: o.usage || { day: "", searches: 0, unlocks: 0, exports: 0 },
  }));
  const totals = usageToday.reduce(
    (acc, o) => {
      const u = (o.usage || {}) as { searches?: number; unlocks?: number; exports?: number };
      acc.searchesToday += Number(u.searches || 0);
      acc.unlocksToday += Number(u.unlocks || 0);
      acc.exportsToday += Number(u.exports || 0);
      return acc;
    },
    { searchesToday: 0, unlocksToday: 0, exportsToday: 0 }
  );
  return c.json({
    stats: statsDoc?.data || {},
    totals,
    orgUsage: usageToday,
    config: {
      modules: config.modules,
      packages: config.packages,
      unlockCost: config.unlockCost,
      searchLimitPerDay: config.searchLimitPerDay,
      unlockLimitPerDay: config.unlockLimitPerDay,
      exportLimitPerDay: config.exportLimitPerDay,
    },
  });
});

// ---------------------------------------------------------------------------
// Super Admin audited account switcher (view-as organisation)
// ---------------------------------------------------------------------------

app.post("/admin/view-as", async (c) => {
  const owner = await requirePlatformOwner(c);
  const body = z.object({ orgId: z.string().min(1).nullable() }).parse(await c.req.json().catch(() => ({})));
  if (!body.orgId) {
    const currentOrgId = c.req.header("X-Support-Org") || owner.orgId || "";
    if (currentOrgId) {
      const grantDoc = await getDoc(c.env, `orgs/${currentOrgId}/support_grants/${owner.uid}`);
      if (grantDoc && !grantDoc.data.revokedAt) {
        await commit(c.env, [
          updateWrite(c.env, `orgs/${currentOrgId}/support_grants/${owner.uid}`, { revokedAt: nowIso() }),
          createWrite(c.env, `orgs/${currentOrgId}/audit_logs/${randomId("aud")}`, {
            actorId: owner.uid,
            actorEmail: owner.email,
            action: "superadmin.view_as_stopped",
            target: currentOrgId,
            meta: {},
            createdAt: nowIso(),
          }),
        ]);
      }
    }
    await platformAudit(c.env, owner, "superadmin.view_as_stopped", currentOrgId, {});
    return c.json({ ok: true, active: false });
  }
  const orgDoc = await getDoc(c.env, `orgs/${body.orgId}`);
  if (!orgDoc) throw new ApiError(404, "NOT_FOUND", "Organization not found.");
  const now = nowIso();
  const expiresAt = new Date(Date.now() + 60 * 60_000).toISOString();
  await platformAudit(c.env, owner, "superadmin.view_as_started", body.orgId, { orgName: orgDoc.data.name });
  await commit(c.env, [
    updateWrite(c.env, `orgs/${body.orgId}/support_grants/${owner.uid}`, {
      uid: owner.uid,
      email: owner.email,
      reason: "Super Admin view-as (audited account switcher)",
      kind: "superadmin_view_as",
      createdAt: now,
      expiresAt,
      createdBy: owner.uid,
    }),
    createWrite(c.env, `orgs/${body.orgId}/audit_logs/${randomId("aud")}`, {
      actorId: owner.uid,
      actorEmail: owner.email,
      action: "superadmin.view_as_started",
      target: body.orgId,
      meta: { orgName: String(orgDoc.data.name || ""), expiresAt },
      createdAt: now,
    }),
  ]);
  return c.json({ ok: true, active: true, org: { id: body.orgId, name: String(orgDoc.data.name || "") } });
});

// Correct a partner's display name or public code. Internal partner IDs and
// historical attribution stay unchanged.
app.patch("/admin/partners/:id/profile", async (c) => {
  const admin = await requireAdmin(c);
  const id = c.req.param("id");
  const body = z
    .object({
      name: z.string().trim().min(2).max(120).optional(),
      partnerCode: z.string().trim().regex(/^[A-Za-z0-9_-]{3,24}$/).optional(),
    })
    .parse(await c.req.json().catch(() => ({})));
  if (!body.name && !body.partnerCode) throw new ApiError(400, "NO_CHANGES", "Enter a display name or public partner code.");
  const doc = await getDoc(c.env, `partners/${id}`);
  if (!doc) throw new ApiError(404, "NOT_FOUND", "Partner not found.");
  const updates: Record<string, unknown> = { updatedAt: nowIso() };
  if (body.name) updates.name = body.name;
  if (body.partnerCode) {
    const code = body.partnerCode.toUpperCase();
    const all = await listCollection(c.env, "partners", 500);
    const clash = all.docs.find((d) => idOf(d) !== id && String(d.data.partnerCode || "").toUpperCase() === code);
    if (clash) throw new ApiError(409, "PARTNER_CODE_TAKEN", "That public partner code is already in use.");
    updates.partnerCode = code;
  }
  await commit(c.env, [updateWrite(c.env, `partners/${id}`, updates, { updateTime: doc.updateTime })]);
  await platformAudit(c.env, admin, "partner.profile_corrected", id, updates);
  return c.json({ ok: true, ...updates });
});

// ---------------------------------------------------------------------------
// App health, global transactions and owner data views
// ---------------------------------------------------------------------------

app.get("/admin/health", async (c) => {
  const admin = await requireAdmin(c);
  const started = Date.now();
  const checks: Array<{ name: string; status: "ok" | "warn" | "error"; detail: string; latencyMs?: number }> = [];

  try {
    const t = Date.now();
    const statsDoc = await getDoc(c.env, "platform_stats/global");
    checks.push({
      name: "Firestore",
      status: "ok",
      detail: statsDoc ? "Platform stats are reachable." : "Platform stats document does not exist yet.",
      latencyMs: Date.now() - t,
    });
  } catch (err) {
    checks.push({ name: "Firestore", status: "error", detail: err instanceof Error ? err.message : "Read failed." });
  }

  let config = null;
  try {
    config = await getConfig(c.env);
    checks.push({ name: "Platform configuration", status: "ok", detail: `Loaded ${config.packages.length} packages and ${Object.keys(config.modules).length} modules.` });
  } catch (err) {
    checks.push({ name: "Platform configuration", status: "error", detail: err instanceof Error ? err.message : "Could not load configuration." });
  }

  checks.push({ name: "Worker API", status: "ok", detail: `Running in ${c.env.ENVIRONMENT || "development"} mode.` });
  checks.push({
    name: "Firebase Admin credentials",
    status: c.env.FIREBASE_SERVICE_ACCOUNT ? "ok" : "error",
    detail: c.env.FIREBASE_SERVICE_ACCOUNT ? "Service-account binding is present." : "Service-account binding is missing.",
  });
  checks.push({
    name: "Maintenance mode",
    status: config?.maintenance.enabled ? "warn" : "ok",
    detail: config?.maintenance.enabled ? config.maintenance.message || "Maintenance mode is enabled." : "Disabled.",
  });

  const status = checks.some((x) => x.status === "error") ? "unhealthy" : checks.some((x) => x.status === "warn") ? "degraded" : "healthy";
  return c.json({ status, checks, checkedAt: nowIso(), checkedBy: admin.email, responseMs: Date.now() - started });
});

app.get("/admin/transactions", async (c) => {
  await requireAdmin(c);
  const pageSize = Math.min(100, Math.max(1, Number(c.req.query("pageSize") || 50)));
  const pageToken = c.req.query("pageToken") || undefined;
  const q = (c.req.query("q") || "").toLowerCase().trim();
  const type = c.req.query("type") || "";
  const status = c.req.query("status") || "";
  const list = await listCollection(c.env, "financial_transactions", pageSize, pageToken, "createdAt desc");
  let transactions = list.docs.map((d) => withId(d));
  if (type) transactions = transactions.filter((t) => String(t.type || "") === type);
  if (status) transactions = transactions.filter((t) => String(t.status || "") === status);
  if (q) {
    transactions = transactions.filter((t) =>
      `${t.id || ""} ${t.orgId || ""} ${t.userId || ""} ${t.partnerId || ""} ${t.reason || ""} ${t.paymentReference || ""}`.toLowerCase().includes(q)
    );
  }
  return c.json({ transactions, nextPageToken: list.nextPageToken || null });
});

app.get("/admin/transactions/:id", async (c) => {
  await requireAdmin(c);
  const doc = await getDoc(c.env, `financial_transactions/${c.req.param("id")}`);
  if (!doc) throw new ApiError(404, "NOT_FOUND", "Transaction not found.");
  return c.json({ transaction: withId(doc) });
});

const ADMIN_DATA_COLLECTIONS = new Set([
  "contacts",
  "companies",
  "leads",
  "opportunities",
  "tasks",
  "activities",
  "products",
  "quotes",
  "campaigns",
  "sequences",
  "unlocks",
]);

app.get("/admin/orgs/:id/data", async (c) => {
  await requireAdmin(c);
  const orgId = c.req.param("id");
  const collection = String(c.req.query("collection") || "contacts").trim();
  if (!ADMIN_DATA_COLLECTIONS.has(collection)) {
    throw new ApiError(400, "INVALID_COLLECTION", "Unknown workspace data collection.");
  }
  const pageSize = Math.min(100, Math.max(1, Number(c.req.query("pageSize") || 50)));
  const pageToken = c.req.query("pageToken") || undefined;
  const list = await listCollection(c.env, `orgs/${orgId}/${collection}`, pageSize, pageToken);
  const records = list.docs.map((d) => withId(d)).sort((a, b) => String(b.createdAt || b.unlockedAt || "").localeCompare(String(a.createdAt || a.unlockedAt || "")));
  return c.json({ collection, records, nextPageToken: list.nextPageToken || null });
});

// ---------------------------------------------------------------------------
// Customers / organizations
// ---------------------------------------------------------------------------

app.get("/admin/orgs", async (c) => {
  await requireAdmin(c);
  const q = (c.req.query("q") || "").toLowerCase().trim();
  const pageToken = c.req.query("pageToken") || undefined;
  const list = await listCollection(c.env, "orgs", 50, pageToken);
  let orgs = list.docs.map((d) => (withId(d)));
  if (q) {
    orgs = orgs.filter((o) => String(o.name || "").toLowerCase().includes(q) || String(o.id || "").toLowerCase().includes(q));
  }
  const withOwner = await Promise.all(
    orgs.map(async (o) => {
      const owner = o.ownerId ? await getDoc(c.env, `orgs/${o.id}/members/${o.ownerId}`) : null;
      return { ...o, ownerEmail: owner ? String(owner.data.email || "") : "" };
    })
  );
  return c.json({ orgs: withOwner, nextPageToken: list.nextPageToken || null });
});

app.get("/admin/orgs/:id", async (c) => {
  await requireAdmin(c);
  const orgId = c.req.param("id");
  const [orgDoc, walletDoc, members, ledger, tickets, grants] = await Promise.all([
    getDoc(c.env, `orgs/${orgId}`),
    getDoc(c.env, `orgs/${orgId}/wallet/current`),
    listCollection(c.env, `orgs/${orgId}/members`, 100),
    listCollection(c.env, `orgs/${orgId}/credit_ledger`, 30, undefined, "createdAt desc"),
    listCollection(c.env, `orgs/${orgId}/support_tickets`, 30),
    listCollection(c.env, `orgs/${orgId}/support_grants`, 20),
  ]);
  if (!orgDoc) throw new ApiError(404, "NOT_FOUND", "Organization not found.");
  const wallet = (walletDoc?.data as unknown as WalletDoc) || { balance: Number(orgDoc.data.creditBalance || 0), purchased: 0, consumed: 0, promotional: 0, granted: 0 };
  return c.json({
    org: { id: orgId, ...orgDoc.data },
    wallet,
    members: members.docs.map((d) => d.data),
    ledger: ledger.docs.map((d) => (withId(d))),
    tickets: tickets.docs.map((d) => (withId(d))),
    grants: grants.docs.map((d) => (Object.assign(withId(d), { uid: idOf(d) }))),
  });
});

app.patch("/admin/orgs/:id", async (c) => {
  const admin = await requireAdmin(c);
  const orgId = c.req.param("id");
  const body = z
    .object({
      status: z.enum(["active", "suspended"]).optional(),
      planId: z.string().max(60).optional(),
      seatLimit: z.number().int().min(1).max(10000).optional(),
      exportAllowed: z.boolean().optional(),
      bulkUnlockAllowed: z.boolean().optional(),
      supportLevel: z.string().max(80).optional(),
    })
    .parse(await c.req.json().catch(() => ({})));
  const orgDoc = await getDoc(c.env, `orgs/${orgId}`);
  if (!orgDoc) throw new ApiError(404, "NOT_FOUND", "Organization not found.");
  const updates: Record<string, unknown> = { updatedAt: nowIso() };
  if (body.status) updates.status = body.status;
  if (body.seatLimit) updates.seatLimit = body.seatLimit;
  if (body.exportAllowed !== undefined) updates.exportAllowed = body.exportAllowed;
  if (body.bulkUnlockAllowed !== undefined) updates.bulkUnlockAllowed = body.bulkUnlockAllowed;
  if (body.planId) {
    const config = await getConfig(c.env);
    const pkg = config.packages.find((p) => p.id === body.planId);
    if (!pkg) throw new ApiError(404, "PACKAGE_NOT_FOUND", "Plan package not found.");
    updates.planId = pkg.id;
    updates.seatLimit = body.seatLimit ?? pkg.seats;
    updates.exportAllowed = body.exportAllowed ?? pkg.exportAllowed;
    updates.bulkUnlockAllowed = body.bulkUnlockAllowed ?? pkg.bulkUnlockAllowed;
    updates.supportLevel = body.supportLevel ?? pkg.supportLevel;
    updates.planActivatedAt = nowIso();
  } else if (body.supportLevel) {
    updates.supportLevel = body.supportLevel;
  }
  await commit(c.env, [updateWrite(c.env, `orgs/${orgId}`, updates, { updateTime: orgDoc.updateTime })]);
  await platformAudit(c.env, admin, "org.updated", orgId, updates);
  if (body.status) {
    await createNotification(c.env, orgId, {
      title: body.status === "active" ? "Workspace reactivated" : "Workspace suspended",
      body: body.status === "active" ? "Your workspace is active again." : "Your workspace is suspended. Contact support.",
      kind: body.status === "active" ? "success" : "warning",
    });
  }
  return c.json({ ok: true });
});

app.patch("/admin/orgs/:id/members/:uid", async (c) => {
  const admin = await requireAdmin(c);
  const orgId = c.req.param("id");
  const uid = c.req.param("uid");
  const body = z
    .object({
      role: z.enum(["owner", "admin", "manager", "sales", "viewer"]).optional(),
      status: z.enum(["active", "suspended"]).optional(),
    })
    .parse(await c.req.json().catch(() => ({})));
  if (!body.role && !body.status) throw new ApiError(400, "NO_CHANGES", "Choose a role or status to update.");
  const [orgDoc, memberDoc] = await Promise.all([getDoc(c.env, `orgs/${orgId}`), getDoc(c.env, `orgs/${orgId}/members/${uid}`)]);
  if (!orgDoc) throw new ApiError(404, "NOT_FOUND", "Organization not found.");
  if (!memberDoc) throw new ApiError(404, "NOT_FOUND", "Workspace member not found.");
  const ownerId = String(orgDoc.data.ownerId || "");
  if (body.role === "owner" && uid !== ownerId) {
    throw new ApiError(400, "OWNER_TRANSFER_REQUIRED", "Use the workspace ownership transfer action to assign the owner role.");
  }
  if (uid === ownerId) {
    if ((body.role && body.role !== "owner") || (body.status && body.status !== "active")) {
      throw new ApiError(400, "OWNER_PROTECTED", "The workspace owner must keep the owner role and active status.");
    }
  }
  const updates: Record<string, unknown> = { updatedAt: nowIso() };
  if (body.role) updates.role = body.role;
  if (body.status) updates.status = body.status;
  await commit(c.env, [updateWrite(c.env, `orgs/${orgId}/members/${uid}`, updates)]);
  await platformAudit(c.env, admin, "org.member_updated", orgId, { uid, ...updates });
  return c.json({ ok: true });
});

app.post("/admin/orgs/:id/support-grants", async (c) => {
  const admin = await requireAdmin(c);
  const orgId = c.req.param("id");
  const body = z.object({ reason: z.string().trim().min(5).max(300), minutes: z.number().int().min(5).max(120).default(30) }).parse(await c.req.json().catch(() => ({})));
  const orgDoc = await getDoc(c.env, `orgs/${orgId}`);
  if (!orgDoc) throw new ApiError(404, "NOT_FOUND", "Organization not found.");
  const now = nowIso();
  const expiresAt = new Date(Date.now() + body.minutes * 60_000).toISOString();
  const grant = { uid: admin.uid, email: admin.email, reason: body.reason, createdAt: now, expiresAt, createdBy: admin.uid };
  await commit(c.env, [
    updateWrite(c.env, `orgs/${orgId}/support_grants/${admin.uid}`, grant),
    createWrite(c.env, `orgs/${orgId}/audit_logs/${randomId("aud")}`, {
      actorId: admin.uid,
      actorEmail: admin.email,
      action: "support.access_granted",
      target: orgId,
      meta: { reason: body.reason, expiresAt },
      createdAt: now,
    }),
  ]);
  await platformAudit(c.env, admin, "support.grant_created", orgId, { reason: body.reason, minutes: body.minutes });
  return c.json({ ok: true, grant });
});

app.delete("/admin/orgs/:id/support-grants", async (c) => {
  const admin = await requireAdmin(c);
  const orgId = c.req.param("id");
  await commit(c.env, [updateWrite(c.env, `orgs/${orgId}/support_grants/${admin.uid}`, { revokedAt: nowIso() })]);
  await platformAudit(c.env, admin, "support.grant_revoked", orgId);
  return c.json({ ok: true });
});

const PURGE_COLLECTIONS = [
  "contacts",
  "companies",
  "leads",
  "opportunities",
  "tasks",
  "activities",
  "unlocks",
  "saved_searches",
  "audit_logs",
  "notifications",
  "credit_requests",
  "credit_ledger",
  "support_tickets",
  "members",
  "invitations",
  "support_grants",
];

app.post("/admin/orgs/:id/purge", async (c) => {
  const admin = await requireAdmin(c);
  const orgId = c.req.param("id");
  const body = z.object({ confirmName: z.string().min(1), confirmDelete: z.literal(true) }).parse(await c.req.json().catch(() => ({})));
  const orgDoc = await getDoc(c.env, `orgs/${orgId}`);
  if (!orgDoc) throw new ApiError(404, "NOT_FOUND", "Organization not found.");
  if (String(orgDoc.data.name || "") !== body.confirmName.trim()) {
    throw new ApiError(400, "CONFIRM_MISMATCH", "The workspace name does not match.");
  }
  let deleted = 0;
  for (const col of PURGE_COLLECTIONS) {
    for (let page = 0; page < 20; page++) {
      const list = await listCollection(c.env, `orgs/${orgId}/${col}`, 100);
      if (list.docs.length === 0) break;
      const writes: Write[] = list.docs.map((d) => ({ delete: d.name }));
      for (let i = 0; i < writes.length; i += 400) {
        await commit(c.env, writes.slice(i, i + 400));
      }
      deleted += list.docs.length;
      if (list.docs.length < 100) break;
    }
  }
  await deleteDoc(c.env, `orgs/${orgId}/wallet/current`);
  await deleteDoc(c.env, `orgs/${orgId}`);
  try {
    await updateWrite(c.env, `data_deletion_requests/${orgId}`, { status: "completed", completedAt: nowIso(), completedBy: admin.uid });
    await commit(c.env, [updateWrite(c.env, `data_deletion_requests/${orgId}`, { status: "completed", completedAt: nowIso(), completedBy: admin.uid })]);
  } catch {
    // no pending request record
  }
  await platformAudit(c.env, admin, "org.purged", orgId, { name: orgDoc.data.name, deletedDocs: deleted });
  await bumpStats(c.env, { orgsPurged: 1 });
  return c.json({ ok: true, deletedDocs: deleted });
});

// ---------------------------------------------------------------------------
// Users and platform administrators
// ---------------------------------------------------------------------------

app.get("/admin/users", async (c) => {
  await requireAdmin(c);
  const q = (c.req.query("q") || "").toLowerCase().trim();
  const list = await listCollection(c.env, "users", 100);
  let users = list.docs.map((d) => (Object.assign(withId(d), { uid: String(d.data.uid || idOf(d)) })));
  if (q) users = users.filter((u) => `${u.email || ""} ${u.name || ""}`.toLowerCase().includes(q));
  users = users.slice(0, 80);
  const adminDocs = await getDocs(c.env, users.map((u) => `platform_admins/${u.uid}`));
  return c.json({
    users: users.map((u, i) => {
      const active = Boolean(adminDocs[i]?.data.active);
      const role = active ? (adminDocs[i]?.data.role === "owner" ? "owner" : "admin") : null;
      return { ...u, isPlatformAdmin: active, isPlatformOwner: role === "owner", platformRole: role };
    }),
  });
});

app.patch("/admin/users/:uid", async (c) => {
  const admin = await requireAdmin(c);
  const uid = c.req.param("uid");
  if (uid === admin.uid) throw new ApiError(400, "INVALID_ACTION", "You cannot disable your own account.");
  const body = z.object({ status: z.enum(["active", "disabled"]) }).parse(await c.req.json().catch(() => ({})));
  const userDoc = await getDoc(c.env, `users/${uid}`);
  if (!userDoc) throw new ApiError(404, "NOT_FOUND", "User not found.");
  await commit(c.env, [updateWrite(c.env, `users/${uid}`, { status: body.status, updatedAt: nowIso() })]);
  await platformAudit(c.env, admin, "user.status_changed", uid, { status: body.status });
  return c.json({ ok: true });
});

app.get("/admin/admins", async (c) => {
  await requireAdmin(c);
  const list = await listCollection(c.env, "platform_admins", 100);
  return c.json({
    admins: list.docs.map((d) => (Object.assign(withId(d), { uid: idOf(d), role: d.data.role === "owner" ? "owner" : "admin" }))),
  });
});

app.post("/admin/admins", async (c) => {
  const admin = await requirePlatformOwner(c);
  const body = z
    .object({ email: z.string().email(), note: z.string().max(200).optional().default(""), role: z.enum(["admin", "owner"]).optional().default("admin") })
    .parse(await c.req.json().catch(() => ({})));
  const email = body.email.toLowerCase();
  let rows = await runQuery<Record<string, unknown>>(c.env, {
    from: [{ collectionId: "users" }],
    where: { fieldFilter: { field: { fieldPath: "email" }, op: "EQUAL", value: { stringValue: email } } },
    limit: 1,
  });
  if (rows.length === 0) {
    rows = await runQuery<Record<string, unknown>>(c.env, {
      from: [{ collectionId: "users" }],
      where: { fieldFilter: { field: { fieldPath: "email" }, op: "EQUAL", value: { stringValue: body.email } } },
      limit: 1,
    });
  }
  if (rows.length === 0) throw new ApiError(404, "USER_NOT_FOUND", "That email must sign in to V-Base once before it can be made a platform administrator.");
  const uid = rows[0].id;
  const existing = await getDoc(c.env, `platform_admins/${uid}`);
  if (body.role === "owner" && !(existing?.data.active === true && existing.data.role === "owner")) {
    throw new ApiError(403, "SINGLE_SUPER_ADMIN", "Only the original platform owner is Super Admin. New platform administrators get admin access only.");
  }
  if (existing?.data.active === true && existing.data.role === "owner" && body.role !== "owner") {
    const list = await listCollection(c.env, "platform_admins", 100);
    const owners = list.docs.filter((d) => d.data.active === true && d.data.role === "owner");
    if (owners.length <= 1) {
      throw new ApiError(400, "LAST_OWNER", "At least one platform owner must remain.");
    }
  }
  const safeRole = body.role === "owner" ? "owner" : "admin";
  await commit(c.env, [
    updateWrite(c.env, `platform_admins/${uid}`, {
      uid,
      email,
      note: body.note,
      role: safeRole,
      active: true,
      createdAt: existing?.data.createdAt || nowIso(),
      updatedAt: nowIso(),
      createdBy: admin.uid,
    }),
  ]);
  await platformAudit(c.env, admin, "admin.granted", uid, { email, note: body.note, role: safeRole });
  return c.json({ ok: true, uid, role: safeRole });
});

app.delete("/admin/admins/:uid", async (c) => {
  const admin = await requirePlatformOwner(c);
  const uid = c.req.param("uid");
  if (uid === admin.uid) throw new ApiError(400, "INVALID_ACTION", "You cannot remove your own administrator access.");
  const list = await listCollection(c.env, "platform_admins", 100);
  const target = list.docs.find((d) => idOf(d) === uid);
  if (!target) throw new ApiError(404, "NOT_FOUND", "Platform administrator not found.");
  const active = list.docs.filter((d) => d.data.active === true);
  const activeOwners = active.filter((d) => d.data.role === "owner");
  if (target.data.active === true && target.data.role === "owner") {
    throw new ApiError(403, "OWNER_PROTECTED", "The original Super Admin owner cannot be revoked.");
  }
  if (target.data.active === true && target.data.role === "owner" && activeOwners.length <= 1) {
    throw new ApiError(400, "LAST_OWNER", "At least one platform owner must remain.");
  }
  if (active.length <= 1) throw new ApiError(400, "LAST_ADMIN", "At least one platform administrator must remain.");
  await commit(c.env, [updateWrite(c.env, `platform_admins/${uid}`, { active: false, revokedAt: nowIso(), revokedBy: admin.uid })]);
  await platformAudit(c.env, admin, "admin.revoked", uid);
  return c.json({ ok: true });
});

// ---------------------------------------------------------------------------
// Platform configuration, packages, announcements, legal
// ---------------------------------------------------------------------------

function assertPackagesProfitable(packages: PackageDef[], creditToInrPaise: number): void {
  const bad = packages.find((p) => !packageProfitability(p, creditToInrPaise).profitable);
  if (bad) {
    throw new ApiError(
      400,
      "PACKAGE_NOT_PROFITABLE",
      `Plan ${bad.name} would make a loss after partner commissions. Raise the price, reduce credits, or raise the extra credit price.`
    );
  }
}

const PackageSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]{2,40}$/),
  name: z.string().trim().min(1).max(80),
  price: z.number().min(0).max(10_000_000),
  currency: z.string().trim().min(1).max(8),
  credits: z.number().int().min(0).max(10_000_000),
  validityDays: z.number().int().min(1).max(3650),
  seats: z.number().int().min(1).max(10_000),
  exportAllowed: z.boolean(),
  bulkUnlockAllowed: z.boolean(),
  supportLevel: z.string().max(80),
  extraCreditPrice: z.number().min(0).max(1_000_000),
  features: z.array(z.string().max(160)).max(30),
  popular: z.boolean().optional(),
  active: z.boolean().optional(),
});

const ConfigSchema = z.object({
  companyName: z.string().trim().min(1).max(80).optional(),
  supportEmail: z.string().trim().max(160).optional(),
  supportHours: z.string().trim().max(120).optional(),
  supportNote: z.string().trim().max(500).optional(),
  unlockCost: z.number().int().min(0).max(10_000).optional(),
  fieldPrices: z
    .object({
      fullName: z.number().int().min(0).max(10_000).optional(),
      email: z.number().int().min(0).max(10_000).optional(),
      phone: z.number().int().min(0).max(10_000).optional(),
      linkedin: z.number().int().min(0).max(10_000).optional(),
    })
    .optional(),
  freePlan: z
    .object({
      enabled: z.boolean().optional(),
      monthlyCredits: z.number().int().min(0).max(100_000).optional(),
      seats: z.number().int().min(1).max(1000).optional(),
      savedLeads: z.number().int().min(0).max(100_000).optional(),
      searchLimitPerDay: z.number().int().min(1).max(100_000).optional(),
      unlockLimitPerDay: z.number().int().min(1).max(100_000).optional(),
      maxWorkspaces: z.number().int().min(0).max(100_000).optional(),
    })
    .optional(),
  enrichment: z
    .object({
      fieldPrices: z
        .object({
          email: z.number().int().min(0).max(10_000).optional(),
          phone: z.number().int().min(0).max(10_000).optional(),
          linkedin: z.number().int().min(0).max(10_000).optional(),
          website: z.number().int().min(0).max(10_000).optional(),
          company: z.number().int().min(0).max(10_000).optional(),
          jobTitle: z.number().int().min(0).max(10_000).optional(),
          location: z.number().int().min(0).max(10_000).optional(),
          industry: z.number().int().min(0).max(10_000).optional(),
          companySize: z.number().int().min(0).max(10_000).optional(),
        })
        .optional(),
      verificationPolicy: z.enum(["format_valid", "verified_only"]).optional(),
    })
    .optional(),
  categoryCosts: z.record(z.string(), z.number().int().min(0).max(10_000)).optional(),
  starterCredits: z.number().int().min(0).max(100_000).optional(),
  starterPlanId: z.string().max(60).optional(),
  searchLimitPerDay: z.number().int().min(1).max(100_000).optional(),
  unlockLimitPerDay: z.number().int().min(1).max(100_000).optional(),
  exportLimitPerDay: z.number().int().min(1).max(10_000).optional(),
  bulkUnlockMax: z.number().int().min(1).max(100).optional(),
  maxPageSize: z.number().int().min(1).max(100).optional(),
  modules: z.record(z.string(), z.boolean()).optional(),
  announcements: z
    .array(
      z.object({
        id: z.string().max(60).optional(),
        title: z.string().trim().min(1).max(120),
        body: z.string().trim().max(1000),
        level: z.enum(["info", "warning", "success"]).default("info"),
        active: z.boolean().default(true),
        createdAt: z.string().optional(),
      })
    )
    .max(20)
    .optional(),
  maintenance: z.object({ enabled: z.boolean(), message: z.string().max(500) }).optional(),
  festivalTheme: z
    .object({
      themeId: z.string().trim().max(80).optional(),
      bannerText: z.string().trim().max(200).optional(),
    })
    .optional(),
  legal: z.record(z.string(), z.object({ title: z.string().max(120), body: z.string().max(20000), updatedAt: z.string().optional() })).optional(),
  legalEntity: z
    .object({
      entityName: z.string().trim().max(160).optional(),
      entityType: z.string().trim().max(80).optional(),
      registrationNumber: z.string().trim().max(80).optional(),
      address: z.string().trim().max(500).optional(),
      contactEmail: z.union([z.literal(""), z.string().trim().email().max(200)]).optional(),
      jurisdiction: z.string().trim().max(120).optional(),
    })
    .optional(),
  packages: z.array(PackageSchema).max(30).optional(),
  paymentMode: z.literal("manual").optional(),
  referral: z
    .object({
      enabled: z.boolean().optional(),
      defaultCommissionBps: z.number().int().min(0).max(MAX_COMMISSION_BPS).optional(),
      tiers: z
        .array(
          z.object({
            id: z.string().trim().min(1).max(40),
            name: z.string().trim().min(1).max(80),
            minApprovedLeads: z.number().int().min(0).max(1_000_000),
            minUnlocks: z.number().int().min(0).max(1_000_000),
            commissionBps: z.number().int().min(0).max(MAX_COMMISSION_BPS),
          })
        )
        .max(20)
        .optional(),
      categoryRates: z.record(z.string(), z.number().int().min(0).max(MAX_COMMISSION_BPS)).optional(),
      minCommissionUnits: z.number().int().min(0).max(100_000_000).optional(),
      maxCommissionUnits: z.number().int().min(0).max(100_000_000).nullable().optional(),
      allowFractionalCredits: z.boolean().optional(),
      creditToInrPaise: z.number().int().min(1).max(MAX_PARTNER_CREDIT_PAISE).optional(),
      minWithdrawalPaise: z.number().int().min(0).max(1_000_000_000).optional(),
      commissionApprovalRequired: z.boolean().optional(),
      dataSourceNotice: z.string().trim().max(2000).optional(),
    })
    .optional(),
});

app.get("/admin/config", async (c) => {
  await requireAdmin(c);
  return c.json({ config: await getConfig(c.env) });
});

app.put("/admin/config", async (c) => {
  const admin = await requireAdmin(c);
  const raw = await c.req.json().catch(() => ({}));
  const parsed = ConfigSchema.safeParse(raw);
  if (!parsed.success) throw new ApiError(400, "VALIDATION_ERROR", "Some configuration fields are invalid.", parsed.error.flatten().fieldErrors);
  const current = await getConfig(c.env);
  const body = parsed.data;
  const next: PlatformConfig = {
    ...current,
    ...body,
    fieldPrices: mergeFieldPrices(body.fieldPrices ?? current.fieldPrices),
    freePlan: mergeFreePlan(body.freePlan ?? current.freePlan),
    enrichment: mergeEnrichmentConfig(
      body.enrichment
        ? {
            fieldPrices: { ...current.enrichment.fieldPrices, ...(body.enrichment.fieldPrices || {}) },
            verificationPolicy: body.enrichment.verificationPolicy ?? current.enrichment.verificationPolicy,
          }
        : current.enrichment
    ),
    categoryCosts: body.categoryCosts ?? current.categoryCosts,
    modules: { ...current.modules, ...(body.modules || {}) },
    maintenance: body.maintenance ?? current.maintenance,
    legal: Object.fromEntries(
      Object.entries({ ...current.legal, ...(body.legal || {}) }).map(([k, v]) => [k, { ...v, updatedAt: v.updatedAt || nowIso() }])
    ),
    legalEntity: { ...current.legalEntity, ...(body.legalEntity || {}) },
    announcements: (body.announcements ?? current.announcements).map((a) => ({
      id: a.id || randomId("ann"),
      title: a.title,
      body: a.body,
      level: a.level,
      active: a.active,
      createdAt: a.createdAt || nowIso(),
    })),
    packages: body.packages ? normalizePackages(body.packages) : current.packages,
    referral: mergeReferralConfig(body.referral ? { ...current.referral, ...body.referral } : current.referral),
    festivalTheme: {
      ...current.festivalTheme,
      ...(body.festivalTheme || {}),
    },
    paymentMode: "manual",
    updatedAt: nowIso(),
  };
  assertPackagesProfitable(next.packages, next.referral.creditToInrPaise);
  // Free plan monthly credits are the single source of truth for starter grants.
  next.starterCredits = next.freePlan.enabled !== false ? next.freePlan.monthlyCredits : Math.max(0, Math.round(Number(next.starterCredits) || 0));
  const merged: PlatformConfig = { ...DEFAULT_CONFIG, ...next, referral: next.referral };
  await commit(c.env, [updateWrite(c.env, "settings/platform", merged as unknown as Record<string, unknown>)]);
  await invalidatePublicConfigCache();
  await platformAudit(c.env, admin, "config.updated", "settings/platform", { keys: Object.keys(body) });
  return c.json({ ok: true, config: merged });
});

app.post("/admin/packages", async (c) => {
  const admin = await requireAdmin(c);
  const pkg = normalizePackages([PackageSchema.parse(await c.req.json().catch(() => ({})))])[0];
  const current = await getConfig(c.env);
  assertPackagesProfitable([pkg], current.referral.creditToInrPaise);
  if (current.packages.some((p) => p.id === pkg.id)) throw new ApiError(409, "PACKAGE_EXISTS", "A package with this ID already exists.");
  const packages = [...current.packages, pkg];
  await commit(c.env, [updateWrite(c.env, "settings/platform", { ...current, packages, updatedAt: nowIso() } as unknown as Record<string, unknown>)]);
  await invalidatePublicConfigCache();
  await platformAudit(c.env, admin, "package.created", pkg.id);
  return c.json({ ok: true, packages }, 201);
});

app.put("/admin/packages/:id", async (c) => {
  const admin = await requireAdmin(c);
  const id = c.req.param("id");
  const pkg = normalizePackages([PackageSchema.parse({ ...(await c.req.json().catch(() => ({}))), id })])[0];
  const current = await getConfig(c.env);
  assertPackagesProfitable([pkg], current.referral.creditToInrPaise);
  const exists = current.packages.some((p) => p.id === id);
  const packages = exists ? current.packages.map((p) => (p.id === id ? pkg : p)) : [...current.packages, pkg];
  await commit(c.env, [updateWrite(c.env, "settings/platform", { ...current, packages, updatedAt: nowIso() } as unknown as Record<string, unknown>)]);
  await invalidatePublicConfigCache();
  await platformAudit(c.env, admin, "package.updated", id);
  return c.json({ ok: true, packages });
});

app.delete("/admin/packages/:id", async (c) => {
  const admin = await requireAdmin(c);
  const id = c.req.param("id");
  const current = await getConfig(c.env);
  const packages = current.packages.map((p) => (p.id === id ? { ...p, active: false } : p));
  if (!current.packages.some((p) => p.id === id)) throw new ApiError(404, "NOT_FOUND", "Package not found.");
  await commit(c.env, [updateWrite(c.env, "settings/platform", { ...current, packages, updatedAt: nowIso() } as unknown as Record<string, unknown>)]);
  await invalidatePublicConfigCache();
  await platformAudit(c.env, admin, "package.archived", id);
  return c.json({ ok: true, packages });
});

// ---------------------------------------------------------------------------
// Credits administration
// ---------------------------------------------------------------------------

app.post("/admin/credits/adjust", async (c) => {
  const admin = await requireAdmin(c);
  const body = z
    .object({
      orgId: z.string().min(1),
      action: z.enum(["grant", "promotional", "deduct", "refund", "purchase"]),
      credits: z.number().int().min(1).max(1_000_000),
      reason: z.string().trim().min(3).max(300),
      paymentReference: z.string().trim().max(120).optional().default(""),
      verifiedPayment: z.boolean().optional().default(false),
      amountPaid: z.number().min(0).max(1_000_000_000).optional().default(0),
    })
    .parse(await c.req.json().catch(() => ({})));
  if ((body.action === "purchase" || body.verifiedPayment) && !body.paymentReference) {
    throw new ApiError(400, "PAYMENT_REFERENCE_REQUIRED", "A payment reference is required for verified purchases.");
  }
  const result = await withIdempotency(
    c.env,
    {
      scope: `admin:${admin.uid}:org:${body.orgId}`,
      operation: "credits.adjust",
      key: c.req.header("Idempotency-Key"),
      request: body,
    },
    async () => {
      const outcome = await adjustCredits(c.env, admin, body);
      await platformAudit(c.env, admin, "credits.adjusted", body.orgId, { action: body.action, credits: body.credits, reason: body.reason, ledgerId: outcome.ledgerId });
      await createNotification(c.env, body.orgId, {
        title: body.action === "deduct" ? "Credits adjusted" : "Credits added",
        body: `${body.action === "deduct" ? "-" : "+"}${body.credits} credits. New balance: ${outcome.balance}.`,
        kind: body.action === "deduct" ? "warning" : "success",
        link: "/app/credits",
      });
      return { ok: true, ...outcome };
    }
  );
  return c.json(result);
});

app.post("/admin/credits/reverse", async (c) => {
  const admin = await requireAdmin(c);
  const body = z.object({ orgId: z.string().min(1), ledgerId: z.string().min(1), reason: z.string().trim().min(3).max(300) }).parse(await c.req.json().catch(() => ({})));
  const result = await withIdempotency(
    c.env,
    {
      scope: `admin:${admin.uid}:org:${body.orgId}`,
      operation: "credits.reverse",
      key: c.req.header("Idempotency-Key"),
      request: body,
    },
    async () => {
      const outcome = await reverseLedgerEntry(c.env, admin, body.orgId, body.ledgerId, body.reason);
      await platformAudit(c.env, admin, "credits.reversed", body.orgId, { ledgerId: body.ledgerId, reversalId: outcome.reversalId, reason: body.reason });
      return { ok: true, ...outcome };
    }
  );
  return c.json(result);
});

app.get("/admin/credits/ledger", async (c) => {
  await requireAdmin(c);
  const orgId = c.req.query("orgId");
  if (!orgId) throw new ApiError(400, "ORG_REQUIRED", "Select an organization first.");
  const pageToken = c.req.query("pageToken") || undefined;
  const list = await listCollection(c.env, `orgs/${orgId}/credit_ledger`, 50, pageToken, "createdAt desc");
  return c.json({
    entries: list.docs.map((d) => (withId(d))),
    nextPageToken: list.nextPageToken || null,
  });
});

app.get("/admin/credits/requests", async (c) => {
  await requireAdmin(c);
  const status = c.req.query("status");
  const list = await listCollection(c.env, "credit_requests", 100);
  let requests = list.docs.map((d) => (withId(d)));
  if (status) requests = requests.filter((r) => r.status === status);
  return c.json({ requests: requests.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))) });
});

app.patch("/admin/credits/requests/:id", async (c) => {
  const admin = await requireAdmin(c);
  const id = c.req.param("id");
  const body = z
    .object({
      status: z.enum(["pending", "paid", "cancelled"]),
      paymentReference: z.string().trim().max(120).optional().default(""),
      amountPaid: z.number().min(0).max(1_000_000_000).optional().default(0),
    })
    .parse(await c.req.json().catch(() => ({})));
  const result = await withIdempotency(
    c.env,
    {
      scope: `admin:${admin.uid}:credit-request:${id}`,
      operation: "credit_request.update",
      key: c.req.header("Idempotency-Key"),
      request: body,
    },
    async () => {
  const reqDoc = await getDoc(c.env, `credit_requests/${id}`);
  if (!reqDoc) throw new ApiError(404, "NOT_FOUND", "Credit request not found.");
  const reqData = reqDoc.data as Record<string, unknown>;
  if (reqData.status === "paid") throw new ApiError(409, "ALREADY_PAID", "This credit request was already fulfilled.");
  const orgId = String(reqData.orgId);
  const now = nowIso();
  const updates: Record<string, unknown> = { status: body.status, updatedAt: now };
  if (body.status === "paid") {
    if (!body.paymentReference) throw new ApiError(400, "PAYMENT_REFERENCE_REQUIRED", "Enter the payment reference before marking as paid.");
    const credits = Number(reqData.credits || 0);
    const reqKind = String(reqData.kind || "plan");
    const outcome = await adjustCredits(c.env, admin, {
      orgId,
      action: "purchase",
      credits,
      reason: `${reqKind === "extra" ? "Extra credits" : "Package"} ${String(reqData.packageName || reqData.packageId)} — verified payment`,
      paymentReference: body.paymentReference,
      verifiedPayment: true,
      amountPaid: body.amountPaid || Number(reqData.price || 0),
      purchaseType: reqKind === "extra" ? "extra_credits" : "credit",
    });
    updates.status = "paid";
    updates.paymentReference = body.paymentReference;
    updates.amountPaid = body.amountPaid || Number(reqData.price || 0);
    updates.ledgerId = outcome.ledgerId;
    updates.fulfilledAt = now;
    updates.fulfilledBy = admin.uid;
    const config = await getConfig(c.env);
    const pkg = config.packages.find((p) => p.id === String(reqData.packageId));
    const orgDoc = await getDoc(c.env, `orgs/${orgId}`);
    // Extra credit purchases add credits only and keep the current plan unchanged.
    if (reqKind !== "extra" && pkg && orgDoc) {
      await commit(c.env, [
        updateWrite(c.env, `orgs/${orgId}`, {
          planId: pkg.id,
          seatLimit: pkg.seats,
          exportAllowed: pkg.exportAllowed,
          bulkUnlockAllowed: pkg.bulkUnlockAllowed,
          supportLevel: pkg.supportLevel,
          planActivatedAt: now,
          planValidUntil: new Date(Date.now() + pkg.validityDays * 86400_000).toISOString(),
          updatedAt: now,
        }),
      ]);
    }
    await bumpStats(c.env, { verifiedPayments: 1 });
  }
  await commit(c.env, [
    updateWrite(c.env, `credit_requests/${id}`, updates),
    updateWrite(c.env, `orgs/${orgId}/credit_requests/${id}`, updates),
  ]);
  await platformAudit(c.env, admin, "credit_request.updated", id, { status: body.status, paymentReference: body.paymentReference });
  await createNotification(c.env, orgId, {
    title: body.status === "paid" ? "Credits added" : body.status === "cancelled" ? "Credit request cancelled" : "Credit request updated",
    body:
      body.status === "paid"
        ? `${String(reqData.credits)} credits added to your workspace.`
        : body.status === "cancelled"
          ? "Your credit request was cancelled. Contact support for details."
          : "Your credit request is pending.",
    kind: body.status === "paid" ? "success" : "info",
    link: "/app/credits",
  });
  return { ok: true };
    }
  );
  return c.json(result);
});

// ---------------------------------------------------------------------------
// Support tickets
// ---------------------------------------------------------------------------

app.get("/admin/tickets", async (c) => {
  await requireAdmin(c);
  const status = c.req.query("status");
  const pageToken = c.req.query("pageToken") || undefined;
  const list = await listCollection(c.env, "support_tickets", 50, pageToken, "updatedAt desc");
  let tickets = list.docs.map((d) => (withId(d)));
  if (status) tickets = tickets.filter((t) => t.status === status);
  return c.json({ tickets, nextPageToken: list.nextPageToken || null });
});

app.get("/admin/tickets/:id", async (c) => {
  await requireAdmin(c);
  const id = c.req.param("id");
  const orgId = c.req.query("orgId");
  if (!orgId) throw new ApiError(400, "ORG_REQUIRED", "orgId is required.");
  const [ticket, messages] = await Promise.all([
    getDoc(c.env, `orgs/${orgId}/support_tickets/${id}`),
    listCollection(c.env, `orgs/${orgId}/support_tickets/${id}/messages`, 200),
  ]);
  if (!ticket) throw new ApiError(404, "NOT_FOUND", "Ticket not found.");
  return c.json({
    ticket: { ...ticket.data, id, orgId },
    messages: messages.docs.map((d) => (withId(d))).sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt))),
  });
});

async function syncTicket(env: AppEnv["Bindings"], orgId: string, id: string, updates: Record<string, unknown>) {
  await commit(env, [
    updateWrite(env, `orgs/${orgId}/support_tickets/${id}`, updates),
    updateWrite(env, `support_tickets/${id}`, updates),
  ]);
}

app.post("/admin/tickets/:id/reply", async (c) => {
  const admin = await requireAdmin(c);
  const id = c.req.param("id");
  const body = z
    .object({
      orgId: z.string().min(1),
      body: z.string().trim().min(1).max(5000),
      status: z.enum(["Open", "In Progress", "Waiting for Customer", "Resolved", "Closed"]).optional(),
      resolution: z.string().trim().max(2000).optional().default(""),
    })
    .parse(await c.req.json().catch(() => ({})));
  const ticket = await getDoc(c.env, `orgs/${body.orgId}/support_tickets/${id}`);
  if (!ticket) throw new ApiError(404, "NOT_FOUND", "Ticket not found.");
  const now = nowIso();
  const nextStatus = body.status || "In Progress";
  await commit(c.env, [
    createWrite(c.env, `orgs/${body.orgId}/support_tickets/${id}/messages/${randomId("msg")}`, {
      authorType: "admin",
      authorId: admin.uid,
      authorName: "V-Base Support",
      authorEmail: admin.email,
      body: body.body,
      createdAt: now,
    }),
  ]);
  await syncTicket(c.env, body.orgId, id, {
    status: nextStatus,
    ...(body.resolution ? { resolution: body.resolution } : {}),
    updatedAt: now,
    lastReplyBy: "admin",
    lastReplyAt: now,
  });
  await createNotification(c.env, body.orgId, {
    title: `Support reply: ${String(ticket.data.subject || "ticket")}`,
    body: body.body.slice(0, 160),
    kind: "info",
    link: `/app/support/${id}`,
  });
  await platformAudit(c.env, admin, "ticket.replied", id, { orgId: body.orgId, status: nextStatus });
  return c.json({ ok: true });
});

app.patch("/admin/tickets/:id", async (c) => {
  const admin = await requireAdmin(c);
  const id = c.req.param("id");
  const body = z
    .object({
      orgId: z.string().min(1),
      status: z.enum(["Open", "In Progress", "Waiting for Customer", "Resolved", "Closed"]).optional(),
      priority: z.enum(["low", "normal", "high", "urgent"]).optional(),
      resolution: z.string().trim().max(2000).optional(),
    })
    .parse(await c.req.json().catch(() => ({})));
  const updates: Record<string, unknown> = { updatedAt: nowIso() };
  if (body.status) updates.status = body.status;
  if (body.priority) updates.priority = body.priority;
  if (body.resolution !== undefined) updates.resolution = body.resolution;
  const ticket = await getDoc(c.env, `orgs/${body.orgId}/support_tickets/${id}`);
  if (!ticket) throw new ApiError(404, "NOT_FOUND", "Ticket not found.");
  await syncTicket(c.env, body.orgId, id, updates);
  await platformAudit(c.env, admin, "ticket.updated", id, { orgId: body.orgId, ...updates });
  return c.json({ ok: true });
});

// ---------------------------------------------------------------------------
// Deletion requests and platform audit
// ---------------------------------------------------------------------------

app.get("/admin/deletion-requests", async (c) => {
  await requireAdmin(c);
  const list = await listCollection(c.env, "data_deletion_requests", 100);
  return c.json({ requests: list.docs.map((d) => (withId(d))) });
});

app.patch("/admin/deletion-requests/:id", async (c) => {
  const admin = await requireAdmin(c);
  const id = c.req.param("id");
  const body = z.object({ status: z.enum(["pending", "completed", "rejected"]) }).parse(await c.req.json().catch(() => ({})));
  const reqDoc = await getDoc(c.env, `data_deletion_requests/${id}`);
  if (!reqDoc) throw new ApiError(404, "NOT_FOUND", "Deletion request not found.");
  if (reqDoc.data.kind === "org" && body.status === "completed") {
    throw new ApiError(400, "USE_PURGE", "Purge the workspace with the purge endpoint first.");
  }
  if (reqDoc.data.kind === "user" && body.status === "completed") {
    const uid = String(reqDoc.data.userId || "");
    if (uid) {
      const userDoc = await getDoc(c.env, `users/${uid}`);
      if (userDoc) await deleteDoc(c.env, `users/${uid}`);
    }
    await bumpStats(c.env, { usersPurged: 1 });
  }
  await commit(c.env, [updateWrite(c.env, `data_deletion_requests/${id}`, { status: body.status, reviewedAt: nowIso(), reviewedBy: admin.uid })]);
  await platformAudit(c.env, admin, "deletion_request.updated", id, { status: body.status });
  return c.json({ ok: true });
});

app.get("/admin/audit", async (c) => {
  await requireAdmin(c);
  const list = await listCollection(c.env, "platform_audit", 100);
  return c.json({
    logs: list.docs.map((d) => (withId(d))).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))),
  });
});

// Platform configuration export (no workspace CRM data, no secrets).
app.get("/admin/export", async (c) => {
  const admin = await requireAdmin(c);
  const [config, orgsList, statsDoc] = await Promise.all([getConfig(c.env), listCollection(c.env, "orgs", 100), getDoc(c.env, "platform_stats/global")]);
  const payload = {
    manifest: {
      app: "V-Base",
      kind: "platform-configuration",
      exportedAt: nowIso(),
      exportedBy: admin.email,
      version: 1,
      includes: ["platform config", "credit packages", "legal texts", "organization summaries", "platform stats"],
    },
    config,
    stats: statsDoc?.data || {},
    organizations: orgsList.docs.map((d) => ({
      id: d.name.split("/").pop(),
      name: d.data.name,
      status: d.data.status,
      planId: d.data.planId,
      creditBalance: d.data.creditBalance || 0,
      createdAt: d.data.createdAt,
    })),
  };
  await platformAudit(c.env, admin, "platform.exported", "", { orgs: payload.organizations.length });
  return c.json(payload);
});

void docName;
void createNotification;

export default app;
