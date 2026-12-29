import { createRemoteJWKSet, jwtVerify } from "jose";
import type { AppContext, Caller, MemberDoc, OrgDoc, Role, UserDoc } from "./types";
import { ApiError, nowIso } from "./http";
import { getDoc, commit, createWrite, updateWrite } from "./firebase";
import { hashApiKey } from "./apikey";

const JWKS = createRemoteJWKSet(
  new URL("https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com")
);

export interface FirebaseToken {
  sub: string;
  email?: string;
  email_verified?: boolean;
  name?: string;
}

export async function verifyIdToken(env: AppContext["env"], token: string): Promise<FirebaseToken> {
  if (!env.FIREBASE_PROJECT_ID || env.FIREBASE_PROJECT_ID.startsWith("REPLACE_")) {
    throw new ApiError(503, "NOT_CONFIGURED", "Firebase project is not configured on the API.");
  }
  try {
    const { payload } = await jwtVerify(token, JWKS, {
      issuer: `https://securetoken.google.com/${env.FIREBASE_PROJECT_ID}`,
      audience: env.FIREBASE_PROJECT_ID,
    });
    if (!payload.sub) throw new Error("missing sub");
    return {
      sub: payload.sub,
      email: typeof payload.email === "string" ? payload.email : undefined,
      email_verified: payload.email_verified === true,
      name: typeof payload.name === "string" ? payload.name : undefined,
    };
  } catch {
    throw new ApiError(401, "UNAUTHENTICATED", "Your session is invalid or expired. Sign in again.");
  }
}

// lastUsedAt is informational only. Update it at most once per interval, only
// for documents that exist, and never let a failed write affect the request.
const LAST_USED_INTERVAL_MS = 5 * 60 * 1000;

function touchApiKeyLastUsed(c: AppContext, hash: string, orgId: string, apiKeyId: string, lastUsedAt: unknown): void {
  if (!apiKeyId) return;
  const previous = typeof lastUsedAt === "string" ? Date.parse(lastUsedAt) : NaN;
  if (Number.isFinite(previous) && Date.now() - previous < LAST_USED_INTERVAL_MS) return;
  const now = nowIso();
  const writes = Promise.all([
    commit(c.env, [updateWrite(c.env, `api_keys/${hash}`, { lastUsedAt: now }, { exists: true })]).catch(() => undefined),
    commit(c.env, [updateWrite(c.env, `orgs/${orgId}/api_keys/${apiKeyId}`, { lastUsedAt: now }, { exists: true })]).catch(() => undefined),
  ]).then(() => undefined);
  try {
    c.executionCtx.waitUntil(writes);
  } catch {
    // No execution context (for example in tests). The writes are best effort.
  }
}

async function requireApiKeyCaller(c: AppContext, rawKey: string): Promise<Caller> {
  const hash = await hashApiKey(rawKey);
  const keyDoc = await getDoc(c.env, `api_keys/${hash}`);
  if (!keyDoc || keyDoc.data.revokedAt) {
    throw new ApiError(401, "INVALID_API_KEY", "This API key is invalid or has been revoked.");
  }
  if (keyDoc.data.expiresAt && Date.parse(String(keyDoc.data.expiresAt)) < Date.now()) {
    throw new ApiError(401, "API_KEY_EXPIRED", "This API key has expired.");
  }
  const orgId = String(keyDoc.data.orgId || "");
  if (!orgId) throw new ApiError(401, "INVALID_API_KEY", "This API key is not linked to a workspace.");
  const orgDoc = await getDoc(c.env, `orgs/${orgId}`);
  if (!orgDoc) throw new ApiError(403, "NO_ORG", "Workspace not found.");
  const orgData = orgDoc.data as unknown as OrgDoc;
  if (orgData.status === "suspended") throw new ApiError(403, "WORKSPACE_SUSPENDED", "This workspace is suspended. Contact support.");
  const org = { ...orgData, id: orgId };
  const scopes = Array.isArray(keyDoc.data.scopes) ? (keyDoc.data.scopes as unknown[]).map(String) : ["read"];
  const createdBy = String(keyDoc.data.createdBy || "api-key");
  const creatorEmail = String(keyDoc.data.createdByEmail || "api-key");
  const creatorName = String(keyDoc.data.createdByName || "API key");
  const userDoc = createdBy && !createdBy.startsWith("api-key") ? await getDoc(c.env, `users/${createdBy}`) : null;
  const user: UserDoc = userDoc
    ? (userDoc.data as unknown as UserDoc)
    : { uid: createdBy, email: creatorEmail, name: creatorName, orgId, status: "active", createdAt: String(keyDoc.data.createdAt || nowIso()), updatedAt: nowIso() };
  const canWrite = scopes.includes("crm.write") || scopes.includes("unlock");
  const role: Role = canWrite ? "manager" : "viewer";
  const member: MemberDoc = {
    uid: createdBy,
    email: creatorEmail,
    name: creatorName,
    role,
    status: "active",
    joinedAt: orgData.createdAt,
  };
  const caller: Caller = {
    uid: createdBy,
    email: creatorEmail,
    emailVerified: true,
    user: { ...user, orgId },
    orgId,
    org,
    member,
    role,
    isPlatformAdmin: false,
    isPlatformOwner: false,
    platformRole: null,
    unlimitedCredits: false,
    supportAccess: false,
    apiKeyId: String(keyDoc.data.keyId || ""),
    apiKeyScopes: scopes,
  };
  c.set("caller", caller);
  touchApiKeyLastUsed(c, hash, orgId, caller.apiKeyId || "", keyDoc.data.lastUsedAt);
  return caller;
}

export async function requireCaller(c: AppContext): Promise<Caller> {
  const cached = c.get("caller") as Caller | undefined;
  if (cached) return cached;
  const header = c.req.header("Authorization") || "";
  if (!header.startsWith("Bearer ")) {
    throw new ApiError(401, "UNAUTHENTICATED", "Sign in to continue.");
  }
  const rawToken = header.slice(7).trim();
  if (rawToken.startsWith("vb_live_")) {
    return requireApiKeyCaller(c, rawToken);
  }
  const token = await verifyIdToken(c.env, rawToken);
  const uid = token.sub;

  let userDoc = await getDoc(c.env, `users/${uid}`);
  if (!userDoc) {
    const now = nowIso();
    const fresh: UserDoc = {
      uid,
      email: token.email || "",
      name: token.name || token.email?.split("@")[0] || "User",
      orgId: null,
      status: "active",
      createdAt: now,
      updatedAt: now,
    };
    try {
      await commit(c.env, [createWrite(c.env, `users/${uid}`, fresh as unknown as Record<string, unknown>)]);
    } catch {
      // Another concurrent request created it; fall through and re-read.
    }
    userDoc = await getDoc(c.env, `users/${uid}`);
    if (!userDoc) throw new ApiError(500, "PROFILE_ERROR", "Could not create the user profile.");
  }
  const user = userDoc.data as unknown as UserDoc;
  if (user.status === "disabled") {
    throw new ApiError(403, "ACCOUNT_DISABLED", "Your account is disabled. Contact support.");
  }

  const adminDoc = await getDoc(c.env, `platform_admins/${uid}`);
  const platformRole: "owner" | "admin" | null =
    adminDoc && adminDoc.data.active === true ? (adminDoc.data.role === "owner" ? "owner" : "admin") : null;
  const isPlatformAdmin = platformRole !== null;
  const isPlatformOwner = platformRole === "owner";
  const unlimitedCredits = isPlatformOwner;

  let orgId = user.orgId || null;
  let supportAccess = false;
  if (isPlatformAdmin) {
    const override = c.req.header("X-Support-Org");
    if (override && override !== orgId) {
      // Every platform admin, including the Super Admin owner, needs an active
      // grant. The audited /admin/view-as switch endpoint writes this grant.
      const grant = await getDoc(c.env, `orgs/${override}/support_grants/${uid}`);
      if (!grant || grant.data.revokedAt) {
        throw new ApiError(403, "NO_SUPPORT_GRANT", "No active support-access grant for this workspace.");
      }
      if (Date.parse(String(grant.data.expiresAt || "")) < Date.now()) {
        throw new ApiError(403, "SUPPORT_GRANT_EXPIRED", "The support-access grant has expired.");
      }
      orgId = override;
      supportAccess = true;
    }
  }

  let org: Caller["org"] = null;
  let member: MemberDoc | null = null;
  let role: Role | null = null;
  if (orgId) {
    const orgDoc = await getDoc(c.env, `orgs/${orgId}`);
    if (!orgDoc) throw new ApiError(403, "NO_ORG", "Workspace not found.");
    const orgData = orgDoc.data as unknown as OrgDoc;
    if (orgData.status === "suspended") {
      throw new ApiError(403, "WORKSPACE_SUSPENDED", "This workspace is suspended. Contact support.");
    }
    org = { ...orgData, id: orgId };
    const memberDoc = supportAccess ? null : await getDoc(c.env, `orgs/${orgId}/members/${uid}`);
    if (supportAccess) {
      member = {
        uid,
        email: user.email,
        name: user.name,
        role: "owner",
        status: "active",
        joinedAt: orgData.createdAt,
      };
    } else {
      if (!memberDoc) throw new ApiError(403, "NOT_A_MEMBER", "You are not a member of this workspace.");
      member = memberDoc.data as unknown as MemberDoc;
      if (member.status === "suspended") {
        throw new ApiError(403, "MEMBER_SUSPENDED", "Your workspace access is suspended.");
      }
    }
    role = supportAccess ? "owner" : member.role;
  }

  const caller: Caller = {
    uid,
    email: user.email || token.email || "",
    emailVerified: token.email_verified === true,
    user,
    orgId,
    org,
    member,
    role,
    isPlatformAdmin,
    isPlatformOwner,
    platformRole,
    unlimitedCredits,
    supportAccess,
  };
  c.set("caller", caller);
  return caller;
}

export async function requireOrg(c: AppContext): Promise<Caller & { org: NonNullable<Caller["org"]>; role: Role; orgId: string }> {
  const caller = c.get("caller") as Caller;
  if (!caller.emailVerified && !caller.supportAccess) {
    throw new ApiError(403, "EMAIL_NOT_VERIFIED", "Verify your email address before you continue.");
  }
  if (!caller.orgId || !caller.org || !caller.role) {
    throw new ApiError(403, "NO_WORKSPACE", "Create or join a workspace first.");
  }
  return caller as Caller & { org: NonNullable<Caller["org"]>; role: Role; orgId: string };
}

export async function getCaller(c: AppContext): Promise<Caller> {
  return c.get("caller") as Caller;
}
