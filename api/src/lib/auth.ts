import { createRemoteJWKSet, jwtVerify } from "jose";
import type { AppContext, Caller, MemberDoc, OrgDoc, Role, UserDoc } from "./types";
import { ApiError, nowIso } from "./http";
import { getDoc, commit, createWrite } from "./firebase";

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

export async function requireCaller(c: AppContext): Promise<Caller> {
  const cached = c.get("caller") as Caller | undefined;
  if (cached) return cached;
  const header = c.req.header("Authorization") || "";
  if (!header.startsWith("Bearer ")) {
    throw new ApiError(401, "UNAUTHENTICATED", "Sign in to continue.");
  }
  const token = await verifyIdToken(c.env, header.slice(7).trim());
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
