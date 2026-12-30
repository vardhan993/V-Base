import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv, WalletDoc } from "../lib/types";
import { ApiError, nowIso, randomId, todayKey } from "../lib/http";
import { commit, createWrite, docName, getDoc, updateWrite } from "../lib/firebase";
import { requireCaller } from "../lib/auth";
import { bumpStats, requireModule, writeAudit } from "../lib/access";
import { getConfig } from "../lib/config";
import { getPartnerForUser, isSelfReferral, runSingleQuery } from "../lib/referral";
import { currentFreePlanPeriod, listFreeWorkspaces } from "../lib/freePlan";

const app = new Hono<AppEnv>();

app.get("/me", async (c) => {
  const caller = await requireCaller(c);
  const [config, partnerProfile] = await Promise.all([getConfig(c.env), getPartnerForUser(c.env, caller.uid)]);
  let wallet: WalletDoc | null = null;
  if (caller.orgId) {
    const w = await getDoc(c.env, `orgs/${caller.orgId}/wallet/current`);
    wallet = w ? (w.data as unknown as WalletDoc) : { balance: 0, purchased: 0, consumed: 0, promotional: 0, granted: 0, updatedAt: nowIso() };
  }
  let pendingInvites: unknown[] = [];
  if (!caller.orgId && caller.email) {
    const invite = await getDoc(c.env, `invite_index/${caller.email.toLowerCase()}`);
    if (invite) pendingInvites = [invite.data];
  }
  const safeOrg = (caller.org || {}) as unknown as Record<string, unknown>;
  return c.json({
    user: {
      uid: caller.uid,
      email: caller.email,
      name: caller.user.name,
      emailVerified: caller.emailVerified,
      status: caller.user.status,
      onboardingComplete: Boolean(caller.user.onboardingComplete),
      onboarding: caller.user.onboarding || null,
      createdAt: caller.user.createdAt,
    },
    org: caller.org
      ? {
          id: caller.org.id,
          name: String(safeOrg.name || ""),
          status: String(safeOrg.status || "active"),
          planId: String(safeOrg.planId || "starter"),
          ownerId: String(safeOrg.ownerId || ""),
          industry: String(safeOrg.industry || ""),
          businessType: String(safeOrg.businessType || ""),
          teamSize: String(safeOrg.teamSize || ""),
          creditBalance: caller.org.creditBalance ?? wallet?.balance ?? 0,
          seatLimit: caller.org.seatLimit,
          exportAllowed: caller.org.exportAllowed,
          bulkUnlockAllowed: caller.org.bulkUnlockAllowed,
          supportLevel: caller.org.supportLevel || "",
          settings: caller.org.settings || {},
          usage: caller.org.usage || { day: todayKey(), searches: 0, unlocks: 0, exports: 0 },
          createdAt: caller.org.createdAt,
        }
      : null,
    member: caller.member
      ? {
          role: caller.member.role,
          status: caller.member.status,
          joinedAt: caller.member.joinedAt,
          supportAccess: caller.supportAccess,
        }
      : null,
    role: caller.role,
    isPlatformAdmin: caller.isPlatformAdmin,
    isPlatformOwner: caller.isPlatformOwner,
    platformRole: caller.platformRole,
    unlimitedCredits: caller.unlimitedCredits,
    wallet,
    pendingInvites,
    partner: partnerProfile
      ? {
          id: partnerProfile.id,
          partnerCode: partnerProfile.partnerCode,
          status: partnerProfile.status,
          tier: partnerProfile.tier,
          name: partnerProfile.name,
        }
      : null,
    platform: {
      unlockCost: config.unlockCost,
      fieldPrices: config.fieldPrices,
      freePlan: config.freePlan,
      starterCredits: config.starterCredits,
      modules: config.modules,
      maintenance: config.maintenance,
      announcements: config.announcements.filter((a) => a.active),
      supportEmail: config.supportEmail,
      bulkUnlockMax: config.bulkUnlockMax,
      festivalTheme: config.festivalTheme,
    },
  });
});

const OnboardingSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  companyName: z.string().trim().min(2).max(120),
  industry: z.string().trim().max(80).optional().default(""),
  businessType: z.string().trim().max(80).optional().default(""),
  intendedUsage: z.string().trim().max(500).optional().default(""),
  teamSize: z.string().trim().max(40).optional().default(""),
  referralCode: z.string().trim().max(40).optional().default(""),
  ref: z.string().trim().max(40).optional().default(""),
});

// Creates the caller's workspace during onboarding and sets them as owner.
app.post("/onboarding", async (c) => {
  const caller = await requireCaller(c);
  if (caller.orgId) throw new ApiError(409, "ALREADY_IN_ORG", "You already belong to a workspace.");
  if (!caller.emailVerified) throw new ApiError(403, "EMAIL_NOT_VERIFIED", "Verify your email address before you create a workspace.");
  await requireModule(c.env, "prospects");
  const body = OnboardingSchema.parse(await c.req.json().catch(() => ({})));
  const config = await getConfig(c.env);
  const now = nowIso();
  const refCode = String(body.referralCode || body.ref || "").trim();
  let referredByPartnerId = "";
  let referredByCode = "";
  if (refCode) {
    const rows = await runSingleQuery(c.env, "partners", "partnerCode", refCode);
    const partner = rows[0] as Record<string, unknown> | undefined;
    if (!partner || String(partner.status || "") !== "active") {
      throw new ApiError(400, "INVALID_REFERRAL_CODE", "This referral code is not valid.");
    }
    if (isSelfReferral({ uid: String(partner.uid || ""), email: String(partner.email || "") }, caller.uid, caller.email)) {
      throw new ApiError(400, "SELF_REFERRAL_NOT_ALLOWED", "You cannot refer yourself.");
    }
    if (caller.user.referredByPartnerId) {
      throw new ApiError(409, "REFERRAL_ALREADY_ATTRIBUTED", "This account is already attributed to a referral partner.");
    }
    const existingAttr = await runSingleQuery(c.env, "referral_attributions", "uid", caller.uid);
    if (existingAttr.length > 0) {
      throw new ApiError(409, "REFERRAL_ALREADY_ATTRIBUTED", "This account is already attributed to a referral partner.");
    }
    referredByPartnerId = String(partner.id || "");
    referredByCode = refCode;
  }
  const orgId = randomId("org");
  const pkg = config.packages.find((p) => p.id === config.starterPlanId) || config.packages[0];
  const freePlan = config.freePlan;
  const useFree = freePlan.enabled === true;
  // Free allowance rules: one allowance per account and a hard cap on active free workspaces.
  let freeEligible = false;
  let starterCredits = Math.max(0, Math.round(config.starterCredits));
  if (useFree) {
    const alreadyUsed = Boolean(caller.user.freeAllowanceUsedAt);
    let capReached = false;
    if (!alreadyUsed) {
      const { eligible } = await listFreeWorkspaces(c.env);
      capReached = eligible.length >= Math.max(0, Math.round(freePlan.maxWorkspaces));
    }
    freeEligible = !alreadyUsed && !capReached;
    starterCredits = freeEligible ? Math.max(0, Math.round(freePlan.monthlyCredits)) : 0;
  }
  const org: Record<string, unknown> = {
    name: body.companyName,
    ownerId: caller.uid,
    status: "active",
    planId: useFree ? "free" : pkg?.id || "starter",
    industry: body.industry,
    businessType: body.businessType,
    teamSize: body.teamSize,
    creditBalance: starterCredits,
    seatLimit: useFree ? freePlan.seats : pkg?.seats || 3,
    exportAllowed: useFree ? false : pkg?.exportAllowed || false,
    bulkUnlockAllowed: useFree ? false : pkg?.bulkUnlockAllowed || false,
    supportLevel: useFree ? "Community support" : pkg?.supportLevel || "Email support",
    freePlan: useFree,
    ...(useFree ? { freePlanEligible: freeEligible, freePlanPeriod: currentFreePlanPeriod(new Date(now)) } : {}),
    settings: {
      defaultCurrency: pkg?.currency || "INR",
      automationEnabled: true,
      autoFollowUpDays: 3,
      customFields: [],
    },
    usage: { day: todayKey(), searches: 0, unlocks: 0, exports: 0 },
    createdAt: now,
    updatedAt: now,
  };
  if (referredByPartnerId) {
    org.referredByPartnerId = referredByPartnerId;
    org.referredByCode = referredByCode;
    org.referralAttributedAt = now;
    org.referralStatus = "registered";
  }
  const wallet: WalletDoc = {
    balance: starterCredits,
    purchased: 0,
    consumed: 0,
    promotional: starterCredits,
    granted: 0,
    updatedAt: now,
  };
  const writes = [
    createWrite(c.env, `orgs/${orgId}`, org),
    createWrite(c.env, `orgs/${orgId}/wallet/current`, wallet as unknown as Record<string, unknown>),
    createWrite(c.env, `orgs/${orgId}/members/${caller.uid}`, {
      uid: caller.uid,
      email: caller.email,
      name: body.name || caller.user.name,
      role: "owner",
      status: "active",
      joinedAt: now,
    }),
    updateWrite(c.env, `users/${caller.uid}`, {
      name: body.name || caller.user.name,
      orgId,
      ...(referredByPartnerId ? { referredByPartnerId } : {}),
      onboarding: {
        companyName: body.companyName,
        industry: body.industry,
        businessType: body.businessType,
        intendedUsage: body.intendedUsage,
        teamSize: body.teamSize,
      },
      onboardingComplete: true,
      ...(useFree && freeEligible && starterCredits > 0 ? { freeAllowanceUsedAt: now } : {}),
      updatedAt: now,
    }),
  ];
  if (starterCredits > 0) {
    writes.push(
      createWrite(c.env, `orgs/${orgId}/credit_ledger/${randomId("led")}`, {
        orgId,
        userId: caller.uid,
        prospectId: "",
        credits: starterCredits,
        previousBalance: 0,
        newBalance: starterCredits,
        type: "starter",
        reference: "starter-entitlement",
        reason: useFree ? "Free plan starter credits" : `Starter credits on ${pkg?.name || "Starter"} plan`,
        createdAt: now,
      })
    );
  }
  if (referredByPartnerId) {
    writes.push(
      createWrite(c.env, `referral_attributions/${orgId}`, {
        orgId,
        uid: caller.uid,
        partnerId: referredByPartnerId,
        code: referredByCode,
        attributedAt: now,
        status: "registered",
        locked: true,
        policy: "first_valid",
      })
    );
  }
  await commit(c.env, writes);
  await writeAudit(c.env, orgId, caller, "org.created", orgId, { name: body.companyName, starterCredits });
  await bumpStats(c.env, { orgs: 1, creditsIssued: starterCredits });
  return c.json({ ok: true, orgId, starterCredits }, 201);
});

const ProfileSchema = z.object({
  name: z.string().trim().min(1).max(120),
});

app.patch("/me", async (c) => {
  const caller = await requireCaller(c);
  const body = ProfileSchema.parse(await c.req.json().catch(() => ({})));
  await commit(c.env, [updateWrite(c.env, `users/${caller.uid}`, { name: body.name, updatedAt: nowIso() })]);
  if (caller.orgId) {
    try {
      await commit(c.env, [updateWrite(c.env, `orgs/${caller.orgId}/members/${caller.uid}`, { name: body.name })]);
    } catch {
      // member doc may not exist for support access
    }
  }
  return c.json({ ok: true });
});

// User-initiated account deletion request. The account is disabled immediately.
// A workspace owner must close the workspace first (POST /orgs/close).
app.post("/me/delete", async (c) => {
  const caller = await requireCaller(c);
  if (caller.orgId && caller.role === "owner") {
    throw new ApiError(409, "OWNER_MUST_CLOSE_WORKSPACE", "Transfer ownership or close the workspace before deleting your account.");
  }
  const now = nowIso();
  const id = randomId("del");
  const writes = [
    updateWrite(c.env, `users/${caller.uid}`, { status: "disabled", updatedAt: now }),
    createWrite(c.env, `data_deletion_requests/${id}`, {
      kind: "user",
      userId: caller.uid,
      orgId: caller.orgId || "",
      email: caller.email,
      requestedAt: now,
      scheduledFor: new Date(Date.now() + 30 * 86400_000).toISOString(),
      status: "pending",
      retentionNote: "Account disabled immediately. Data purged by the platform administrator after 30 days.",
    }),
  ];
  if (caller.orgId) writes.push({ delete: docName(c.env, `orgs/${caller.orgId}/members/${caller.uid}`) });
  await commit(c.env, writes);
  if (caller.orgId) await writeAudit(c.env, caller.orgId, caller, "account.deletion_requested", caller.uid);
  return c.json({ ok: true, scheduledFor: new Date(Date.now() + 30 * 86400_000).toISOString() });
});

export default app;
