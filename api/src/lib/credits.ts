// Credit wallet, immutable ledger, and the atomic unlock engine.
//
// Every balance change uses an atomic Firestore commit with optimistic
// preconditions:
//   * the wallet and org documents must still have the updateTime we read,
//   * the ledger entry ID is the idempotency key and must not exist,
//   * the unlock document must not exist.
// A concurrent or replayed request therefore fails its precondition and is
// re-evaluated: an existing unlock returns without a charge, and a retry with
// the same idempotency key returns the original result.

import type { Env } from "../env";
import type { Caller, OrgDoc, WalletDoc } from "./types";
import { ApiError, nowIso, randomId } from "./http";
import {
  commit,
  createWrite,
  deleteDoc,
  docName,
  FsError,
  getDoc,
  runQuery,
  updateWrite,
  type Write,
} from "./firebase";
import { contactFromPrivate, projectPublicProspect, type ContactDetails, type PublicProspect } from "./prospects";
import { getConfig, unlockCostFor } from "./config";
import { bumpStats, writeAudit } from "./access";

export type LedgerType = "unlock" | "starter" | "purchase" | "admin_grant" | "promotional" | "admin_adjustment" | "refund" | "reversal";

export interface LedgerEntry {
  orgId: string;
  userId: string;
  prospectId: string;
  credits: number;
  previousBalance: number;
  newBalance: number;
  type: LedgerType;
  reference: string;
  reason: string;
  paymentReference?: string;
  reverses?: string;
  createdAt: string;
}

export interface UnlockOutcome {
  prospect: PublicProspect;
  contact: ContactDetails | null;
  alreadyUnlocked: boolean;
  charged: number;
  balance: number;
  ledgerId: string;
}

const IDEMPOTENCY_RE = /^[A-Za-z0-9_.:-]{8,128}$/;

export function assertIdempotencyKey(key: string | undefined | null): string {
  const value = String(key || "").trim();
  if (!IDEMPOTENCY_RE.test(value)) {
    throw new ApiError(400, "IDEMPOTENCY_KEY_REQUIRED", "A valid Idempotency-Key header (8-128 characters) is required.");
  }
  return value;
}

export async function getWallet(env: Env, orgId: string, fallbackBalance = 0): Promise<WalletDoc> {
  const doc = await getDoc(env, `orgs/${orgId}/wallet/current`);
  if (doc) return doc.data as unknown as WalletDoc;
  const fresh: WalletDoc = {
    balance: fallbackBalance,
    purchased: 0,
    consumed: 0,
    promotional: 0,
    granted: 0,
    updatedAt: nowIso(),
  };
  try {
    await commit(env, [createWrite(env, `orgs/${orgId}/wallet/current`, fresh as unknown as Record<string, unknown>)]);
  } catch {
    // created concurrently
  }
  return fresh;
}

function isRetryable(err: unknown): boolean {
  return err instanceof FsError && (err.status === 409 || err.status === 400 || err.code === "ABORTED" || err.code === "FAILED_PRECONDITION" || err.status === 412);
}

async function findLedgerByKey(env: Env, orgId: string, key: string): Promise<LedgerEntry | null> {
  const doc = await getDoc(env, `orgs/${orgId}/credit_ledger/${key}`);
  return doc ? (doc.data as unknown as LedgerEntry) : null;
}

export async function unlockProspect(
  env: Env,
  caller: Caller,
  prospectId: string,
  idempotencyKey: string
): Promise<UnlockOutcome> {
  if (!caller.orgId || !caller.org) throw new ApiError(403, "NO_WORKSPACE", "Create or join a workspace first.");
  const orgId = caller.orgId;
  const key = assertIdempotencyKey(idempotencyKey);
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(prospectId)) throw new ApiError(400, "INVALID_ID", "Invalid prospect ID.");

  const config = await getConfig(env);
  if (config.modules.prospects === false) throw new ApiError(403, "MODULE_DISABLED", "Prospect discovery is disabled by the platform administrator.");

  const [pubDoc, privDoc] = await Promise.all([
    getDoc(env, `prospects/${prospectId}`),
    getDoc(env, `prospect_private/${prospectId}`),
  ]);
  if (!pubDoc || !privDoc || pubDoc.data.active === false) {
    throw new ApiError(404, "PROSPECT_NOT_FOUND", "This prospect is not available for unlocking.");
  }
  const prospect = projectPublicProspect(prospectId, pubDoc.data, config);
  const cost = unlockCostFor(config, String(pubDoc.data.category || "default"));
  const contact = contactFromPrivate(privDoc.data);

  // Idempotency replay: if this key already produced an entry, return the result.
  const prior = await findLedgerByKey(env, orgId, key);
  if (prior) {
    if (prior.prospectId !== prospectId || prior.type !== "unlock") {
      throw new ApiError(409, "IDEMPOTENCY_CONFLICT", "This Idempotency-Key was already used for a different request.");
    }
    const walletNow = await getWallet(env, orgId, caller.org.creditBalance || 0);
    return { prospect, contact, alreadyUnlocked: true, charged: 0, balance: walletNow.balance, ledgerId: key };
  }

  // Already unlocked by this workspace: never charge again.
  const existingUnlock = await getDoc(env, `orgs/${orgId}/unlocks/${prospectId}`);
  if (existingUnlock) {
    const walletNow = await getWallet(env, orgId, caller.org.creditBalance || 0);
    return {
      prospect,
      contact,
      alreadyUnlocked: true,
      charged: 0,
      balance: walletNow.balance,
      ledgerId: String(existingUnlock.data.ledgerId || ""),
    };
  }

  for (let attempt = 0; attempt < 4; attempt++) {
    const [walletDoc, orgDoc] = await Promise.all([
      getDoc(env, `orgs/${orgId}/wallet/current`),
      getDoc(env, `orgs/${orgId}`),
    ]);
    if (!orgDoc) throw new ApiError(404, "NO_WORKSPACE", "Workspace not found.");
    const orgData = orgDoc.data as unknown as OrgDoc;
    if (orgData.status === "suspended") throw new ApiError(403, "WORKSPACE_SUSPENDED", "This workspace is suspended.");
    const wallet = (walletDoc?.data as unknown as WalletDoc) || {
      balance: orgData.creditBalance || 0,
      purchased: 0,
      consumed: 0,
      promotional: 0,
      granted: 0,
      updatedAt: nowIso(),
    };

    // Re-check under the loop: a concurrent request may have completed the unlock.
    const raceUnlock = await getDoc(env, `orgs/${orgId}/unlocks/${prospectId}`);
    if (raceUnlock) {
      const walletNow = await getWallet(env, orgId, orgData.creditBalance || 0);
      return {
        prospect,
        contact,
        alreadyUnlocked: true,
        charged: 0,
        balance: walletNow.balance,
        ledgerId: String(raceUnlock.data.ledgerId || ""),
      };
    }
    const raceLedger = await findLedgerByKey(env, orgId, key);
    if (raceLedger) {
      if (raceLedger.prospectId !== prospectId || raceLedger.type !== "unlock") {
        throw new ApiError(409, "IDEMPOTENCY_CONFLICT", "This Idempotency-Key was already used for a different request.");
      }
      const walletNow = await getWallet(env, orgId, orgData.creditBalance || 0);
      return { prospect, contact, alreadyUnlocked: true, charged: 0, balance: walletNow.balance, ledgerId: key };
    }

    if (wallet.balance < cost) {
      throw new ApiError(402, "INSUFFICIENT_CREDITS", "Not enough credits to unlock this prospect.", {
        required: cost,
        balance: wallet.balance,
      });
    }

    const now = nowIso();
    const newBalance = wallet.balance - cost;
    const entry: LedgerEntry = {
      orgId,
      userId: caller.uid,
      prospectId,
      credits: cost,
      previousBalance: wallet.balance,
      newBalance,
      type: "unlock",
      reference: key,
      reason: `Unlock prospect ${prospect.maskedName || prospectId}`,
      createdAt: now,
    };
    const walletPre: Record<string, unknown> = {
      balance: newBalance,
      consumed: (wallet.consumed || 0) + cost,
      purchased: wallet.purchased || 0,
      promotional: wallet.promotional || 0,
      granted: wallet.granted || 0,
      updatedAt: now,
    };
    const writes: Write[] = [
      walletDoc
        ? updateWrite(env, `orgs/${orgId}/wallet/current`, walletPre, { updateTime: walletDoc.updateTime })
        : createWrite(env, `orgs/${orgId}/wallet/current`, walletPre),
      updateWrite(env, `orgs/${orgId}`, { creditBalance: newBalance, updatedAt: now }, { updateTime: orgDoc.updateTime }),
      createWrite(env, `orgs/${orgId}/credit_ledger/${key}`, entry as unknown as Record<string, unknown>),
      createWrite(env, `orgs/${orgId}/unlocks/${prospectId}`, {
        prospectId,
        userId: caller.uid,
        userEmail: caller.email,
        credits: cost,
        ledgerId: key,
        unlockedAt: now,
        idempotencyKey: key,
      }),
    ];
    try {
      await commit(env, writes);
    } catch (err) {
      if (isRetryable(err)) continue;
      throw err;
    }

    await writeAudit(env, orgId, caller, "prospect.unlocked", prospectId, { credits: cost, balance: newBalance, idempotencyKey: key });
    await bumpStats(env, { unlocks: 1, creditsConsumed: cost });
    return { prospect, contact, alreadyUnlocked: false, charged: cost, balance: newBalance, ledgerId: key };
  }
  throw new ApiError(409, "UNLOCK_RETRY", "The unlock could not be completed because of concurrent activity. Try again.");
}

export type AdjustAction = "grant" | "promotional" | "deduct" | "refund" | "purchase";

export interface AdjustInput {
  orgId: string;
  action: AdjustAction;
  credits: number;
  reason: string;
  paymentReference?: string;
  verifiedPayment?: boolean;
  amountPaid?: number;
}

export interface AdjustOutcome {
  balance: number;
  ledgerId: string;
  previousBalance: number;
}

const ACTION_TYPE: Record<AdjustAction, LedgerType> = {
  grant: "admin_grant",
  promotional: "promotional",
  deduct: "admin_adjustment",
  refund: "refund",
  purchase: "purchase",
};

export async function adjustCredits(
  env: Env,
  actor: { uid: string; email: string },
  input: AdjustInput
): Promise<AdjustOutcome> {
  const credits = Math.round(input.credits);
  if (!Number.isFinite(credits) || credits <= 0 || credits > 1_000_000) {
    throw new ApiError(400, "INVALID_CREDITS", "Credits must be a positive whole number.");
  }
  if (!input.reason || input.reason.trim().length < 3) {
    throw new ApiError(400, "REASON_REQUIRED", "A reason is required for every credit adjustment.");
  }
  if (input.action === "purchase" && !input.paymentReference?.trim()) {
    throw new ApiError(400, "PAYMENT_REFERENCE_REQUIRED", "A payment reference is required for a verified purchase.");
  }
  const orgDoc = await getDoc(env, `orgs/${input.orgId}`);
  if (!orgDoc) throw new ApiError(404, "NOT_FOUND", "Organization not found.");
  const org = orgDoc.data as unknown as OrgDoc;

  for (let attempt = 0; attempt < 4; attempt++) {
    const freshOrg = await getDoc(env, `orgs/${input.orgId}`);
    if (!freshOrg) throw new ApiError(404, "NOT_FOUND", "Organization not found.");
    const orgData = freshOrg.data as unknown as OrgDoc;
    const walletDoc = await getDoc(env, `orgs/${input.orgId}/wallet/current`);
    const wallet = (walletDoc?.data as unknown as WalletDoc) || {
      balance: orgData.creditBalance || 0,
      purchased: 0,
      consumed: 0,
      promotional: 0,
      granted: 0,
      updatedAt: nowIso(),
    };
    const delta = input.action === "deduct" ? -credits : credits;
    const newBalance = wallet.balance + delta;
    if (newBalance < 0) {
      throw new ApiError(402, "INSUFFICIENT_CREDITS", "The workspace does not have enough credits for this deduction.", {
        balance: wallet.balance,
        requested: credits,
      });
    }
    const now = nowIso();
    const nextWallet: Record<string, unknown> = {
      balance: newBalance,
      purchased: (wallet.purchased || 0) + (input.action === "purchase" ? credits : 0),
      consumed: (wallet.consumed || 0) + (input.action === "deduct" ? credits : 0),
      promotional: (wallet.promotional || 0) + (input.action === "promotional" ? credits : 0),
      granted: (wallet.granted || 0) + (input.action === "grant" ? credits : 0) + (input.action === "refund" ? credits : 0),
      updatedAt: now,
    };
    const ledgerId = randomId("led");
    const entry: LedgerEntry = {
      orgId: input.orgId,
      userId: actor.uid,
      prospectId: "",
      credits,
      previousBalance: wallet.balance,
      newBalance,
      type: ACTION_TYPE[input.action],
      reference: (input.paymentReference || "").trim() || ledgerId,
      reason: input.reason.trim().slice(0, 300),
      ...(input.paymentReference ? { paymentReference: input.paymentReference.trim().slice(0, 120) } : {}),
      createdAt: now,
    };
    const writes: Write[] = [
      walletDoc
        ? updateWrite(env, `orgs/${input.orgId}/wallet/current`, nextWallet, { updateTime: walletDoc.updateTime })
        : createWrite(env, `orgs/${input.orgId}/wallet/current`, nextWallet),
      updateWrite(env, `orgs/${input.orgId}`, { creditBalance: newBalance, updatedAt: now }, { updateTime: freshOrg.updateTime }),
      createWrite(env, `orgs/${input.orgId}/credit_ledger/${ledgerId}`, entry as unknown as Record<string, unknown>),
    ];
    try {
      await commit(env, writes);
    } catch (err) {
      if (isRetryable(err)) continue;
      throw err;
    }
    const isVerifiedPurchase = input.action === "purchase" && input.verifiedPayment === true && Boolean(input.paymentReference);
    await writeAudit(env, input.orgId, actor, "credits.adjusted", ledgerId, {
      action: input.action,
      credits,
      previousBalance: wallet.balance,
      newBalance,
      reason: input.reason,
      paymentReference: input.paymentReference || "",
      verifiedPayment: isVerifiedPurchase,
    });
    await bumpStats(env, {
      creditsIssued: delta > 0 ? credits : 0,
      creditsConsumed: input.action === "deduct" ? credits : 0,
      ...(isVerifiedPurchase ? { revenueRecorded: Math.max(0, Math.round(input.amountPaid || 0)) } : {}),
    });
    void org;
    return { balance: newBalance, ledgerId, previousBalance: wallet.balance };
  }
  throw new ApiError(409, "ADJUST_RETRY", "The credit adjustment hit concurrent activity. Try again.");
}

export async function reverseLedgerEntry(
  env: Env,
  actor: { uid: string; email: string },
  orgId: string,
  ledgerId: string,
  reason: string
): Promise<{ balance: number; reversalId: string }> {
  if (!reason || reason.trim().length < 3) throw new ApiError(400, "REASON_REQUIRED", "A reason is required to reverse an entry.");
  const originalDoc = await getDoc(env, `orgs/${orgId}/credit_ledger/${ledgerId}`);
  if (!originalDoc) throw new ApiError(404, "NOT_FOUND", "Ledger entry not found.");
  const original = originalDoc.data as unknown as LedgerEntry;
  if (original.type === "reversal") throw new ApiError(400, "INVALID_ACTION", "A reversal entry cannot be reversed.");
  const already = await runQuery(
    env,
    {
      from: [{ collectionId: "credit_ledger" }],
      where: { fieldFilter: { field: { fieldPath: "reverses" }, op: "EQUAL", value: { stringValue: ledgerId } } },
      limit: 1,
    },
    `orgs/${orgId}`
  );
  if (already.length > 0) throw new ApiError(409, "ALREADY_REVERSED", "This ledger entry was already reversed.");

  for (let attempt = 0; attempt < 4; attempt++) {
    const walletDoc = await getDoc(env, `orgs/${orgId}/wallet/current`);
    const orgDoc = await getDoc(env, `orgs/${orgId}`);
    if (!orgDoc) throw new ApiError(404, "NOT_FOUND", "Organization not found.");
    const orgData = orgDoc.data as unknown as OrgDoc;
    const wallet = (walletDoc?.data as unknown as WalletDoc) || {
      balance: orgData.creditBalance || 0,
      purchased: 0,
      consumed: 0,
      promotional: 0,
      granted: 0,
      updatedAt: nowIso(),
    };
    // Unlock and deduct entries took credits away, so reversing them adds back.
    // Grants/promotional/purchase/refund entries added credits, so reversing removes.
    const delta = original.type === "unlock" || original.type === "admin_adjustment" ? original.credits : -original.credits;
    const newBalance = wallet.balance + delta;
    if (newBalance < 0) {
      throw new ApiError(402, "INSUFFICIENT_CREDITS", "The workspace balance is too low to reverse this entry.", {
        balance: wallet.balance,
        required: -delta,
      });
    }
    const now = nowIso();
    const reversalId = randomId("led");
    const entry: LedgerEntry = {
      orgId,
      userId: actor.uid,
      prospectId: original.prospectId || "",
      credits: Math.abs(delta),
      previousBalance: wallet.balance,
      newBalance,
      type: "reversal",
      reference: ledgerId,
      reverses: ledgerId,
      reason: reason.trim().slice(0, 300),
      createdAt: now,
    };
    const writes: Write[] = [
      walletDoc
        ? updateWrite(env, `orgs/${orgId}/wallet/current`, { ...wallet, balance: newBalance, updatedAt: now }, { updateTime: walletDoc.updateTime })
        : createWrite(env, `orgs/${orgId}/wallet/current`, { ...wallet, balance: newBalance, updatedAt: now }),
      updateWrite(env, `orgs/${orgId}`, { creditBalance: newBalance, updatedAt: now }, { updateTime: orgDoc.updateTime }),
      createWrite(env, `orgs/${orgId}/credit_ledger/${reversalId}`, entry as unknown as Record<string, unknown>),
    ];
    if (original.type === "unlock" && original.prospectId) {
      writes.push({ delete: docName(env, `orgs/${orgId}/unlocks/${original.prospectId}`) });
    }
    try {
      await commit(env, writes);
    } catch (err) {
      if (isRetryable(err)) continue;
      throw err;
    }
    await writeAudit(env, orgId, actor, "credits.reversed", reversalId, { originalEntry: ledgerId, delta, reason });
    await bumpStats(env, { creditsIssued: delta > 0 ? delta : 0, creditsConsumed: delta < 0 ? -delta : 0 });
    return { balance: newBalance, reversalId };
  }
  throw new ApiError(409, "ADJUST_RETRY", "The reversal hit concurrent activity. Try again.");
}

void deleteDoc;
