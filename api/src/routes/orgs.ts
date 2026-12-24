import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv, MemberDoc, OrgDoc, Role } from "../lib/types";
import { ApiError, nowIso, randomId, todayKey } from "../lib/http";
import { commit, createWrite, docName, getDoc, listCollection, runCount, updateWrite, type Write } from "../lib/firebase";
import { withId, idOf } from "../lib/firebase";
import { getCaller, requireCaller, requireOrg } from "../lib/auth";
import { bumpStats, createNotification, requireModule, requirePermission, writeAudit } from "../lib/access";
import { getConfig } from "../lib/config";

const app = new Hono<AppEnv>();

const ROLES: Role[] = ["owner", "admin", "manager", "sales", "viewer"];

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function countMembers(env: AppEnv["Bindings"], orgId: string): Promise<number> {
  return runCount(env, { from: [{ collectionId: "members" }], where: { fieldFilter: { field: { fieldPath: "status" }, op: "EQUAL", value: { stringValue: "active" } } } }, `orgs/${orgId}`);
}

// ---------------------------------------------------------------------------
// Members
// ---------------------------------------------------------------------------

app.get("/orgs/members", async (c) => {
  const caller = await requireOrg(c);
  requirePermission(caller, "crm.read");
  const members = await listCollection(c.env, `orgs/${caller.orgId}/members`, 100);
  return c.json({
    members: members.docs.map((d) => (Object.assign(withId(d), { uid: String(d.data.uid || idOf(d)) }))),
  });
});

app.patch("/orgs/members/:uid", async (c) => {
  const caller = await requireOrg(c);
  requirePermission(caller, "team.manage");
  const targetUid = c.req.param("uid");
  const body = z
    .object({ role: z.enum(["admin", "manager", "sales", "viewer"]).optional(), status: z.enum(["active", "suspended"]).optional() })
    .parse(await c.req.json().catch(() => ({})));
  const memberDoc = await getDoc(c.env, `orgs/${caller.orgId}/members/${targetUid}`);
  if (!memberDoc) throw new ApiError(404, "NOT_FOUND", "Member not found.");
  const member = memberDoc.data as unknown as MemberDoc;
  if (member.role === "owner") throw new ApiError(403, "OWNER_PROTECTED", "The workspace owner cannot be changed here.");
  if (targetUid === caller.uid && body.status === "suspended") {
    throw new ApiError(400, "INVALID_ACTION", "You cannot suspend yourself.");
  }
  const updates: Record<string, unknown> = {};
  if (body.role) updates.role = body.role;
  if (body.status) updates.status = body.status;
  await commit(c.env, [updateWrite(c.env, `orgs/${caller.orgId}/members/${targetUid}`, updates)]);
  if (body.status) {
    const userDoc = await getDoc(c.env, `users/${targetUid}`);
    if (userDoc) {
      await commit(c.env, [updateWrite(c.env, `users/${targetUid}`, { orgId: body.status === "suspended" ? null : caller.orgId, updatedAt: nowIso() })]);
    }
  }
  await writeAudit(c.env, caller.orgId, caller, "member.updated", targetUid, updates);
  return c.json({ ok: true });
});

app.delete("/orgs/members/:uid", async (c) => {
  const caller = await requireOrg(c);
  requirePermission(caller, "team.manage");
  const targetUid = c.req.param("uid");
  if (targetUid === caller.uid) throw new ApiError(400, "INVALID_ACTION", "Remove yourself from workspace settings instead.");
  const memberDoc = await getDoc(c.env, `orgs/${caller.orgId}/members/${targetUid}`);
  if (!memberDoc) throw new ApiError(404, "NOT_FOUND", "Member not found.");
  if (memberDoc.data.role === "owner") throw new ApiError(403, "OWNER_PROTECTED", "Transfer ownership before removing the owner.");
  const userDoc = await getDoc(c.env, `users/${targetUid}`);
  const writes: Write[] = [{ delete: docName(c.env, `orgs/${caller.orgId}/members/${targetUid}`) }];
  if (userDoc && userDoc.data.orgId === caller.orgId) {
    writes.push(updateWrite(c.env, `users/${targetUid}`, { orgId: null, updatedAt: nowIso() }));
  }
  await commit(c.env, writes);
  await writeAudit(c.env, caller.orgId, caller, "member.removed", targetUid);
  return c.json({ ok: true });
});

app.post("/orgs/transfer-ownership", async (c) => {
  const caller = await requireOrg(c);
  if (caller.role !== "owner") throw new ApiError(403, "FORBIDDEN", "Only the workspace owner can transfer ownership.");
  const body = z.object({ newOwnerId: z.string().min(1) }).parse(await c.req.json().catch(() => ({})));
  if (body.newOwnerId === caller.uid) throw new ApiError(400, "INVALID_ACTION", "You already own this workspace.");
  const targetDoc = await getDoc(c.env, `orgs/${caller.orgId}/members/${body.newOwnerId}`);
  if (!targetDoc || targetDoc.data.status !== "active") throw new ApiError(404, "NOT_FOUND", "The new owner must be an active member.");
  const now = nowIso();
  await commit(c.env, [
    updateWrite(c.env, `orgs/${caller.orgId}`, { ownerId: body.newOwnerId, updatedAt: now }),
    updateWrite(c.env, `orgs/${caller.orgId}/members/${body.newOwnerId}`, { role: "owner" }),
    updateWrite(c.env, `orgs/${caller.orgId}/members/${caller.uid}`, { role: "admin" }),
  ]);
  await writeAudit(c.env, caller.orgId, caller, "org.ownership_transferred", body.newOwnerId);
  await createNotification(c.env, caller.orgId, { title: "Workspace ownership changed", body: "You are now the workspace owner.", kind: "info", link: "/app/team" });
  return c.json({ ok: true });
});

// ---------------------------------------------------------------------------
// Invitations
// ---------------------------------------------------------------------------

app.get("/orgs/invitations", async (c) => {
  const caller = await requireOrg(c);
  requirePermission(caller, "team.manage");
  const list = await listCollection(c.env, `orgs/${caller.orgId}/invitations`, 100);
  return c.json({
    invitations: list.docs.map((d) => {
      const item: Record<string, unknown> = withId(d);
      delete item.tokenHash;
      return item;
    }),
  });
});

app.post("/orgs/invitations", async (c) => {
  const caller = await requireOrg(c);
  requirePermission(caller, "team.manage");
  const body = z
    .object({
      email: z.string().email().max(200),
      role: z.enum(["admin", "manager", "sales", "viewer"]).default("sales"),
      name: z.string().max(120).optional().default(""),
    })
    .parse(await c.req.json().catch(() => ({})));
  const email = body.email.toLowerCase();
  if (email === caller.email.toLowerCase()) throw new ApiError(400, "INVALID_ACTION", "You are already a member.");
  const config = await getConfig(c.env);
  const memberCount = await countMembers(c.env, caller.orgId);
  const limit = Math.min(caller.org.seatLimit || config.packages.find((p) => p.id === caller.org.planId)?.seats || 3, 500);
  if (memberCount >= limit) {
    throw new ApiError(403, "SEAT_LIMIT", `Your plan allows ${limit} active members. Upgrade or remove a member first.`);
  }
  const existing = await listCollection(c.env, `orgs/${caller.orgId}/invitations`, 100);
  for (const d of existing.docs) {
    if (d.data.email === email && d.data.status === "pending") {
      throw new ApiError(409, "ALREADY_INVITED", "This email already has a pending invitation.");
    }
  }
  const inviteId = randomId("inv");
  const rawToken = randomId("tok");
  const tokenHash = await sha256Hex(rawToken);
  const now = nowIso();
  const expiresAt = new Date(Date.now() + 7 * 86400_000).toISOString();
  await commit(c.env, [
    createWrite(c.env, `orgs/${caller.orgId}/invitations/${inviteId}`, {
      email,
      role: body.role,
      name: body.name || "",
      invitedBy: caller.uid,
      invitedByName: caller.user.name,
      status: "pending",
      tokenHash,
      createdAt: now,
      expiresAt,
    }),
    createWrite(c.env, `invite_index/${email}`, {
      orgId: caller.orgId,
      orgName: caller.org.name,
      inviteId,
      role: body.role,
      invitedByName: caller.user.name,
      createdAt: now,
    }),
  ]);
  await writeAudit(c.env, caller.orgId, caller, "invitation.created", email, { role: body.role });
  return c.json({ ok: true, inviteId, token: rawToken, expiresAt, inviteUrl: `/invite/${caller.orgId}/${inviteId}?token=${rawToken}` }, 201);
});

app.delete("/orgs/invitations/:id", async (c) => {
  const caller = await requireOrg(c);
  requirePermission(caller, "team.manage");
  const id = c.req.param("id");
  const inviteDoc = await getDoc(c.env, `orgs/${caller.orgId}/invitations/${id}`);
  if (!inviteDoc) throw new ApiError(404, "NOT_FOUND", "Invitation not found.");
  if (inviteDoc.data.status === "pending") {
    await commit(c.env, [
      updateWrite(c.env, `orgs/${caller.orgId}/invitations/${id}`, { status: "revoked", respondedAt: nowIso() }),
      { delete: docName(c.env, `invite_index/${String(inviteDoc.data.email || "").toLowerCase()}`) },
    ]);
  }
  await writeAudit(c.env, caller.orgId, caller, "invitation.revoked", id);
  return c.json({ ok: true });
});

app.post("/orgs/invitations/accept", async (c) => {
  const caller = await requireCaller(c);
  if (caller.orgId) throw new ApiError(409, "ALREADY_IN_ORG", "Leave your current workspace before joining another.");
  const body = z
    .object({ orgId: z.string().min(1), inviteId: z.string().min(1), token: z.string().min(8), reject: z.boolean().optional() })
    .parse(await c.req.json().catch(() => ({})));
  const inviteDoc = await getDoc(c.env, `orgs/${body.orgId}/invitations/${body.inviteId}`);
  if (!inviteDoc) throw new ApiError(404, "NOT_FOUND", "Invitation not found.");
  const invite = inviteDoc.data as Record<string, unknown>;
  if (invite.status !== "pending") throw new ApiError(409, "INVITE_USED", "This invitation is no longer valid.");
  if (Date.parse(String(invite.expiresAt)) < Date.now()) throw new ApiError(410, "INVITE_EXPIRED", "This invitation has expired.");
  if (String(invite.email).toLowerCase() !== caller.email.toLowerCase()) {
    throw new ApiError(403, "EMAIL_MISMATCH", "This invitation was sent to a different email address.");
  }
  const tokenHash = await sha256Hex(body.token);
  if (tokenHash !== invite.tokenHash) throw new ApiError(403, "INVALID_TOKEN", "The invitation link is invalid.");
  if (body.reject) {
    await commit(c.env, [updateWrite(c.env, `orgs/${body.orgId}/invitations/${body.inviteId}`, { status: "rejected", respondedAt: nowIso() })]);
    await commit(c.env, [{ delete: docName(c.env, `invite_index/${String(invite.email).toLowerCase()}`) }]);
    return c.json({ ok: true, rejected: true });
  }
  const orgDoc = await getDoc(c.env, `orgs/${body.orgId}`);
  if (!orgDoc) throw new ApiError(404, "NOT_FOUND", "Workspace not found.");
  const org = orgDoc.data as unknown as OrgDoc;
  if (org.status === "suspended") throw new ApiError(403, "WORKSPACE_SUSPENDED", "This workspace is suspended.");
  const config = await getConfig(c.env);
  const count = await countMembers(c.env, body.orgId);
  const seatLimit = Math.min(org.seatLimit || config.packages.find((p) => p.id === org.planId)?.seats || 3, 500);
  if (count >= seatLimit) throw new ApiError(403, "SEAT_LIMIT", "This workspace has no free seats.");
  const now = nowIso();
  await commit(c.env, [
    createWrite(c.env, `orgs/${body.orgId}/members/${caller.uid}`, {
      uid: caller.uid,
      email: caller.email,
      name: String(invite.name || caller.user.name),
      role: invite.role,
      status: "active",
      joinedAt: now,
      invitedBy: String(invite.invitedBy || ""),
    }),
    updateWrite(c.env, `orgs/${body.orgId}/invitations/${body.inviteId}`, { status: "accepted", acceptedBy: caller.uid, respondedAt: now }),
    updateWrite(c.env, `users/${caller.uid}`, { orgId: body.orgId, updatedAt: now }),
    { delete: docName(c.env, `invite_index/${String(invite.email).toLowerCase()}`) },
  ]);
  await writeAudit(c.env, body.orgId, caller, "invitation.accepted", caller.uid, { role: invite.role });
  await createNotification(c.env, body.orgId, { title: "New team member", body: `${caller.user.name} joined as ${invite.role}.`, kind: "info", link: "/app/team" });
  return c.json({ ok: true, orgId: body.orgId });
});

// Invitation preview used by the /invite/:orgId/:inviteId page after sign-in.
app.get("/orgs/invitations/:orgId/:inviteId", async (c) => {
  const caller = await requireCaller(c);
  const inviteDoc = await getDoc(c.env, `orgs/${c.req.param("orgId")}/invitations/${c.req.param("inviteId")}`);
  if (!inviteDoc) throw new ApiError(404, "NOT_FOUND", "Invitation not found.");
  const inv = inviteDoc.data as Record<string, unknown>;
  return c.json({
    invite: {
      orgName: inv.orgName || "",
      role: inv.role,
      status: inv.status,
      expiresAt: inv.expiresAt,
      emailMatches: String(inv.email).toLowerCase() === caller.email.toLowerCase(),
      invitedByName: inv.invitedByName || "",
    },
  });
});

// ---------------------------------------------------------------------------
// Workspace settings
// ---------------------------------------------------------------------------

app.patch("/orgs/settings", async (c) => {
  const caller = await requireOrg(c);
  requirePermission(caller, "settings.manage");
  const body = z
    .object({
      name: z.string().trim().min(2).max(120).optional(),
      defaultCurrency: z.string().max(8).optional(),
      autoFollowUpDays: z.number().int().min(0).max(60).optional(),
      automationEnabled: z.boolean().optional(),
      customFields: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
    })
    .parse(await c.req.json().catch(() => ({})));
  const current = caller.org.settings || {};
  const settings: Record<string, unknown> = {
    defaultCurrency: body.defaultCurrency ?? (current.defaultCurrency as string) ?? "INR",
    autoFollowUpDays: body.autoFollowUpDays ?? (current.autoFollowUpDays as number) ?? 3,
    automationEnabled: body.automationEnabled ?? (current.automationEnabled as boolean) ?? true,
    customFields: body.customFields ?? (current.customFields as string[]) ?? [],
  };
  const updates: Record<string, unknown> = { settings, updatedAt: nowIso() };
  if (body.name) updates.name = body.name;
  await commit(c.env, [updateWrite(c.env, `orgs/${caller.orgId}`, updates)]);
  await writeAudit(c.env, caller.orgId, caller, "org.settings_updated", caller.orgId, { keys: Object.keys(body) });
  return c.json({ ok: true, settings });
});

// ---------------------------------------------------------------------------
// Audit log, notifications
// ---------------------------------------------------------------------------

app.get("/orgs/audit", async (c) => {
  const caller = await requireOrg(c);
  requirePermission(caller, "audit.view");
  const list = await listCollection(c.env, `orgs/${caller.orgId}/audit_logs`, 100);
  const logs = list.docs
    .map((d) => (withId(d)))
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  return c.json({ logs });
});

app.get("/notifications", async (c) => {
  const caller = await requireOrg(c);
  const list = await listCollection(c.env, `orgs/${caller.orgId}/notifications`, 30);
  return c.json({
    notifications: list.docs
      .map((d) => (withId(d)))
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
      .slice(0, 30),
  });
});

app.post("/notifications/:id/read", async (c) => {
  const caller = await requireOrg(c);
  await commit(c.env, [updateWrite(c.env, `orgs/${caller.orgId}/notifications/${c.req.param("id")}`, { read: true })]);
  return c.json({ ok: true });
});

// ---------------------------------------------------------------------------
// Workspace closure (owner only): 30-day retention window, then Super Admin purge.
// ---------------------------------------------------------------------------

app.post("/orgs/close", async (c) => {
  const caller = await requireOrg(c);
  if (caller.role !== "owner") throw new ApiError(403, "FORBIDDEN", "Only the workspace owner can close the workspace.");
  const body = z.object({ confirmName: z.string().min(1) }).parse(await c.req.json().catch(() => ({})));
  if (body.confirmName.trim() !== caller.org.name) {
    throw new ApiError(400, "CONFIRM_MISMATCH", "Type the exact workspace name to confirm closure.");
  }
  await requireModule(c.env, "prospects");
  const now = nowIso();
  const scheduledFor = new Date(Date.now() + 30 * 86400_000).toISOString();
  const members = await listCollection(c.env, `orgs/${caller.orgId}/members`, 100);
  const writes = [
    updateWrite(c.env, `orgs/${caller.orgId}`, {
      status: "suspended",
      closing: true,
      deletionRequestedAt: now,
      scheduledDeletionAt: scheduledFor,
      updatedAt: now,
    }),
    updateWrite(c.env, `users/${caller.uid}`, { orgId: null, updatedAt: now }),
    createWrite(c.env, `data_deletion_requests/${caller.orgId}`, {
      kind: "org",
      orgId: caller.orgId,
      requestedBy: caller.uid,
      name: caller.org.name,
      requestedAt: now,
      scheduledFor,
      status: "pending",
      retentionNote: "Workspace access is closed immediately. Records are kept for 30 days for recovery, then purged by the platform administrator.",
    }),
  ];
  for (const m of members.docs) {
    const uid = String(m.data.uid || m.name.split("/").pop());
    const userDoc = await getDoc(c.env, `users/${uid}`);
    if (userDoc && userDoc.data.orgId === caller.orgId) {
      writes.push(updateWrite(c.env, `users/${uid}`, { orgId: null, updatedAt: now }));
    }
  }
  await commit(c.env, writes);
  await writeAudit(c.env, caller.orgId, caller, "org.closure_requested", caller.orgId, { scheduledFor });
  await bumpStats(c.env, { orgsClosed: 1 });
  return c.json({ ok: true, scheduledFor });
});

// Leave workspace as a non-owner member.
app.post("/orgs/leave", async (c) => {
  const caller = await requireOrg(c);
  if (caller.role === "owner") throw new ApiError(409, "OWNER_MUST_TRANSFER", "Transfer ownership before leaving the workspace.");
  await commit(c.env, [
    { delete: docName(c.env, `orgs/${caller.orgId}/members/${caller.uid}`) },
    updateWrite(c.env, `users/${caller.uid}`, { orgId: null, updatedAt: nowIso() }),
  ]);
  await writeAudit(c.env, caller.orgId, caller, "member.left", caller.uid);
  return c.json({ ok: true });
});

void ROLES;
void getCaller;
void todayKey;

export default app;
