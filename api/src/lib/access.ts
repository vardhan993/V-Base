import type { Env } from "../env";
import { ApiError, randomId, nowIso, todayKey } from "./http";
import { commit, createWrite, FsError, getDoc, incrementTransform, updateWrite } from "./firebase";
import type { Caller, OrgDoc, Permission } from "./types";
import { can } from "./types";
import { getConfig } from "./config";
import { apiKeyAllows } from "./apikey";

// Best-effort per-isolate sliding window. Cloudflare isolates are per-location,
// so this is a first line of defence; durable usage counters below enforce the
// per-workspace daily limits.
const buckets = new Map<string, { count: number; resetAt: number }>();

export function rateLimit(key: string, limit: number, windowMs: number): void {
  const now = Date.now();
  const b = buckets.get(key);
  if (b && b.resetAt > now) {
    if (b.count >= limit) {
      const retryAfter = Math.max(1, Math.ceil((b.resetAt - now) / 1000));
      throw new ApiError(429, "RATE_LIMITED", "Too many requests. Wait a moment and try again.", { retryAfter });
    }
    b.count += 1;
  } else {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
  }
  if (buckets.size > 5000) {
    for (const [k, v] of buckets) if (v.resetAt <= now) buckets.delete(k);
  }
}

export function requirePermission(caller: Caller, perm: Permission): void {
  if (caller.apiKeyScopes) {
    if (!apiKeyAllows(caller.apiKeyScopes, perm)) {
      throw new ApiError(403, "SCOPE_FORBIDDEN", "This API key does not have the required scope for this action.");
    }
    return;
  }
  if (caller.supportAccess && caller.isPlatformAdmin) return;
  if (!can(caller.role, perm)) {
    throw new ApiError(403, "FORBIDDEN", "Your role does not allow this action.");
  }
}

// Workspace owners, admins and platform support staff can manage settings.
export function requireWorkspaceAdmin(caller: Caller, message: string): void {
  if (caller.supportAccess && caller.isPlatformAdmin) return;
  if (caller.role !== "owner" && caller.role !== "admin") {
    throw new ApiError(403, "FORBIDDEN", message);
  }
}

export async function requireModule(env: Env, name: string): Promise<void> {
  const config = await getConfig(env);
  if (config.modules[name] === false) {
    throw new ApiError(403, "MODULE_DISABLED", "This module is disabled by the platform administrator.");
  }
  if (config.maintenance.enabled) {
    throw new ApiError(503, "MAINTENANCE", config.maintenance.message || "V-Base is under maintenance.");
  }
}

export interface UsageKind {
  kind: "searches" | "unlocks" | "exports";
  limit: number;
}

export async function checkAndCountUsage(env: Env, org: OrgDoc & { id: string }, kind: UsageKind["kind"], limit: number, unlimited = false): Promise<void> {
  if (unlimited) return;
  const day = todayKey();
  const usage = org.usage && org.usage.day === day ? org.usage : { day, searches: 0, unlocks: 0, exports: 0 };
  if (usage[kind] >= limit) {
    throw new ApiError(429, "LIMIT_REACHED", `Daily ${kind} limit reached (${limit}). Try again tomorrow or contact support.`, {
      limit,
      used: usage[kind],
    });
  }
  for (let attempt = 0; attempt < 5; attempt++) {
    const current = await getDoc(env, `orgs/${org.id}`);
    if (!current) return;
    const currentData = current.data as unknown as OrgDoc;
    const base = currentData.usage && currentData.usage.day === day ? currentData.usage : { day, searches: 0, unlocks: 0, exports: 0 };
    if (base[kind] >= limit) {
      throw new ApiError(429, "LIMIT_REACHED", `Daily ${kind} limit reached (${limit}). Try again tomorrow or contact support.`, {
        limit,
        used: base[kind],
      });
    }
    const next = { ...base, day, [kind]: (base[kind] || 0) + 1 };
    try {
      await commit(env, [updateWrite(env, `orgs/${org.id}`, { usage: next }, { updateTime: current.updateTime })]);
      return;
    } catch (err) {
      if (
        err instanceof FsError &&
        (err.status === 409 || err.status === 400 || err.status === 412 || err.code === "ABORTED" || err.code === "FAILED_PRECONDITION")
      ) {
        continue;
      }
      throw err;
    }
  }
  throw new ApiError(409, "USAGE_CONFLICT", "The request could not be completed because of concurrent activity. Try again.");
}

export async function writeAudit(
  env: Env,
  orgId: string,
  actor: { uid: string; email: string },
  action: string,
  target?: string,
  meta?: Record<string, unknown>
): Promise<void> {
  const id = randomId("aud");
  try {
    await commit(env, [
      createWrite(env, `orgs/${orgId}/audit_logs/${id}`, {
        actorId: actor.uid,
        actorEmail: actor.email,
        action,
        target: target || "",
        meta: meta || {},
        createdAt: nowIso(),
      }),
    ]);
  } catch {
    // Audit failures must not break the user's request; log for Workers observability.
    console.error("audit_write_failed", { orgId, action });
  }
}

export async function bumpStats(env: Env, deltas: Record<string, number>): Promise<void> {
  try {
    const doc = await getDoc(env, "platform_stats/global");
    if (!doc) {
      const seed: Record<string, unknown> = { createdAt: nowIso() };
      for (const k of Object.keys(deltas)) seed[k] = 0;
      try {
        await commit(env, [createWrite(env, "platform_stats/global", seed)]);
      } catch {
        // created concurrently
      }
    }
    await commit(env, [incrementTransform(env, "platform_stats/global", { ...deltas, ...(Object.keys(deltas).length ? { updatedAt: 0 } : {}) })]);
  } catch {
    console.error("stats_bump_failed", { deltas });
  }
}

export async function createNotification(env: Env, orgId: string, data: { title: string; body: string; kind?: string; link?: string }): Promise<void> {
  const id = randomId("ntf");
  try {
    await commit(env, [
      createWrite(env, `orgs/${orgId}/notifications/${id}`, {
        title: data.title,
        body: data.body,
        kind: data.kind || "info",
        link: data.link || "",
        read: false,
        createdAt: nowIso(),
      }),
    ]);
  } catch {
    // ignore
  }
}
