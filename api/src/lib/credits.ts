// Credit wallet, immutable ledger, commission engine, and the atomic unlock engine.
//
// Every balance change uses an atomic Firestore commit with optimistic
// preconditions:
//   * customer wallet, organization and contributor wallet updateTimes,
//   * ledger/commission IDs are deterministic and must not exist,
//   * the unlock document must not exist.
// A concurrent or replayed request therefore fails its precondition and is
// re-evaluated: an existing unlock returns without a charge, and a retry with
// the same idempotency key returns the original result.

import type { Env } from "../env";
import type { Caller, OrgDoc, PartnerWalletDoc, WalletDoc } from "./types";
import type { ContactField } from "./config";
import { ApiError, nowIso, randomId } from "./http";
import {
  commit,
  createWrite,
  deleteDoc,
  docName,
  FsError,
  getDoc,
  getDocs,
  incrementTransform,
  runQuery,
  updateWrite,
  type Write,
} from "./firebase";
import { CONTACT_FIELDS, allFieldsMap, availableFieldsOf, contactFromPrivate, hashKey, projectPublicProspect, unlockedFieldsOf, type ContactDetails, type PublicProspect } from "./prospects";
import { fieldPriceFor, getConfig, unlockCostFor, type PlatformConfig } from "./config";
import { bumpStats, writeAudit } from "./access";
import {
  calcCommissionForPartner,
  calcPurchaseCommissionUnits,
  customerReferralRateBps,
  customerReferralRecurringAllowed,
  defaultWallet,
  financialTxWrite,
  getPartnerWallet,
  isRecurringPurchaseType,
  partnerLedgerWrite,
  type PartnerDoc,
} from "./referral";

export type LedgerType = "unlock" | "starter" | "purchase" | "admin_grant" | "promotional" | "admin_adjustment" | "refund" | "reversal" | "enrichment" | "enrichment_reserve";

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
  unlockId?: string;
  partnerId?: string;
  commissionRateBps?: number;
  commissionUnits?: number;
  platformRetainedUnits?: number;
  currency?: string;
  conversionRate?: number;
  fields?: ContactField[];
  fieldCosts?: Array<{ field: ContactField; credits: number }>;
  purchaseType?: string;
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

interface CommissionPlan {
  partner: PartnerDoc;
  attribution: Record<string, unknown>;
  commissionUnits: number;
  platformRetainedUnits: number;
  rateBps: number;
  totalUnits: number;
  autoApprove: boolean;
  effectiveRateSource: string;
  tierId: string;
}

async function resolveCommission(
  env: Env,
  config: PlatformConfig,
  pubData: Record<string, unknown>,
  prospectId: string,
  credits: number,
  attrDoc: Awaited<ReturnType<typeof getDoc>> = null,
  partnerDoc: Awaited<ReturnType<typeof getDoc>> = null
): Promise<CommissionPlan | null> {
  if (!config.referral.enabled || credits <= 0) return null;
  const partnerId = String(pubData.contributorPartnerId || "");
  if (!partnerId) return null;
  if (String(pubData.leadStatus || "") !== "approved") return null;
  if (pubData.active === false) return null;
  const attr = attrDoc ? attrDoc.data : (await getDoc(env, `lead_attribution/${prospectId}`))?.data;
  if (!attr || attr.locked !== true || attr.status !== "active" || String(attr.partnerId || "") !== partnerId) return null;
  const resolvedPartnerDoc = partnerDoc || (await getDoc(env, `partners/${partnerId}`));
  if (!resolvedPartnerDoc) return null;
  const partner = { ...(resolvedPartnerDoc.data as unknown as PartnerDoc), id: partnerId };
  if (partner.status !== "active") return null;
  const calc = calcCommissionForPartner(config, partner, String(pubData.category || "default"), credits);
  if (calc.commissionUnits <= 0) return null;
  return {
    partner,
    attribution: attr,
    commissionUnits: calc.commissionUnits,
    platformRetainedUnits: calc.platformRetainedUnits,
    rateBps: calc.rateBps,
    totalUnits: calc.totalUnits,
    autoApprove: config.referral.commissionApprovalRequired === false,
    effectiveRateSource: calc.effectiveRateSource,
    tierId: calc.tierId,
  };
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

  const pubDoc = await getDoc(env, `prospects/${prospectId}`);
  if (!pubDoc || pubDoc.data.active === false) {
    throw new ApiError(404, "PROSPECT_NOT_FOUND", "This prospect is not available for unlocking.");
  }
  const prospect = projectPublicProspect(prospectId, pubDoc.data, config);
  const cost = caller.unlimitedCredits ? 0 : unlockCostFor(config, String(pubDoc.data.category || "default"));
  const partnerIdFromPub = String(pubDoc.data.contributorPartnerId || "");
  const initialPaths = [`prospect_private/${prospectId}`, `lead_attribution/${prospectId}`];
  if (partnerIdFromPub) initialPaths.push(`partners/${partnerIdFromPub}`);
  const initialDocs = await getDocs(env, initialPaths);
  const privDoc = initialDocs[0];
  const attrDoc = initialDocs[1];
  const partnerDoc = partnerIdFromPub ? initialDocs[2] : null;
  if (!privDoc) {
    throw new ApiError(404, "PROSPECT_NOT_FOUND", "This prospect is not available for unlocking.");
  }
  const contact = contactFromPrivate(privDoc.data);

  const commissionPlan = await resolveCommission(env, config, pubDoc.data, prospectId, cost, attrDoc, partnerDoc);

  // Idempotency replay: if this key already produced an entry, return the result.
  const prior = await findLedgerByKey(env, orgId, key);
  if (prior) {
    if (prior.prospectId !== prospectId || prior.type !== "unlock") {
      throw new ApiError(409, "IDEMPOTENCY_CONFLICT", "This Idempotency-Key was already used for a different request.");
    }
    const walletNow = await getWallet(env, orgId, caller.org.creditBalance || 0);
    return { prospect, contact, alreadyUnlocked: true, charged: 0, balance: walletNow.balance, ledgerId: key };
  }

  // Already unlocked by this workspace: never charge or pay commission again by default.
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

  for (let attempt = 0; attempt < 6; attempt++) {
    const loopDocs = await getDocs(env, [
      `orgs/${orgId}/wallet/current`,
      `orgs/${orgId}`,
      `orgs/${orgId}/unlocks/${prospectId}`,
      `orgs/${orgId}/credit_ledger/${key}`,
    ]);
    const walletDoc = loopDocs[0];
    const orgDoc = loopDocs[1];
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
    const raceUnlock = loopDocs[2];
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
    const raceLedger = loopDocs[3] ? (loopDocs[3].data as unknown as LedgerEntry) : null;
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
    const newBalance = (Number(wallet.balance) || 0) - cost;
    const unlockId = `un_${hashKey(`${orgId}|${prospectId}|${key}`)}`;
    const commissionId = commissionPlan ? `comm_${hashKey(`${orgId}|${prospectId}|${key}`)}` : "";
    const approvalId = commissionPlan && commissionPlan.autoApprove ? `apr_${commissionId}` : "";
    const commissionUnits = commissionPlan?.commissionUnits || 0;
    const retainedUnits = commissionPlan?.platformRetainedUnits || 0;
    const rateBps = commissionPlan?.rateBps || 0;
    const conversionRate = config.referral.creditToInrPaise;
    const partnerId = commissionPlan?.partner.id || "";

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
      unlockId,
      partnerId,
      commissionRateBps: rateBps,
      commissionUnits,
      platformRetainedUnits: retainedUnits,
      currency: "INR",
      conversionRate,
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
      walletDoc ? updateWrite(env, `orgs/${orgId}/wallet/current`, walletPre, { updateTime: walletDoc.updateTime }) : createWrite(env, `orgs/${orgId}/wallet/current`, walletPre),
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
        unlockId,
        partnerId,
        commissionId,
        commissionRateBps: rateBps,
        commissionUnits,
        platformRetainedUnits: retainedUnits,
        fields: allFieldsMap(),
        currency: "INR",
        conversionRate,
      }),
      financialTxWrite(env, {
        id: `ft_${unlockId}`,
        type: "contact_unlock",
        status: "completed",
        userId: caller.uid,
        orgId,
        partnerId,
        leadId: prospectId,
        unlockId,
        creditsDeducted: cost,
        commissionRateBps: rateBps,
        partnerEarningsUnits: commissionUnits,
        platformRetainedUnits: retainedUnits,
        currency: "INR",
        conversionRate,
        reason: `Unlock prospect ${prospect.maskedName || prospectId}`,
        relatedTransactionId: commissionId,
        createdAt: now,
      }),
    ];

    if (commissionPlan) {
      // Contributor wallet update must be part of the same atomic commit as the
      // customer charge. A missing wallet is created; an existing wallet uses
      // its updateTime precondition so concurrent changes are retried.
      const pw = await getPartnerWallet(env, partnerId);
      const previous: PartnerWalletDoc = { ...defaultWallet(now), ...pw.wallet };
      const nextWallet: PartnerWalletDoc = {
        ...previous,
        pendingUnits: (previous.pendingUnits || 0) + (commissionPlan.autoApprove ? 0 : commissionUnits),
        approvedUnits: (previous.approvedUnits || 0) + (commissionPlan.autoApprove ? commissionUnits : 0),
        lifetimeUnits: (previous.lifetimeUnits || 0) + commissionUnits,
        updatedAt: now,
      };
      writes.push(
        pw.doc
          ? updateWrite(env, `partners/${partnerId}/wallet/current`, nextWallet as unknown as Record<string, unknown>, { updateTime: pw.doc.updateTime })
          : createWrite(env, `partners/${partnerId}/wallet/current`, nextWallet as unknown as Record<string, unknown>)
      );
      writes.push(
        partnerLedgerWrite(env, partnerId, commissionId, {
          uid: commissionPlan.partner.uid,
          orgId,
          customerUserId: caller.uid,
          leadId: prospectId,
          unlockId,
          type: "contributor_commission",
          status: commissionPlan.autoApprove ? "approved" : "pending",
          creditsDeducted: cost,
          commissionRateBps: rateBps,
          commissionUnits,
          platformRetainedUnits: retainedUnits,
          partnerEarningsUnits: commissionUnits,
          totalUnits: commissionPlan.totalUnits,
          currency: "INR",
          conversionRatePaisePerCredit: conversionRate,
          rateSource: commissionPlan.effectiveRateSource,
          tierId: commissionPlan.tierId,
          reason: `Commission for paid unlock of lead ${prospectId}`,
          relatedId: "",
          createdAt: now,
          createdBy: "system",
        })
      );
      writes.push(
        financialTxWrite(env, {
          id: `ft_${commissionId}`,
          type: "contributor_commission",
          status: commissionPlan.autoApprove ? "approved" : "pending",
          userId: caller.uid,
          orgId,
          partnerId,
          leadId: prospectId,
          unlockId,
          creditsDeducted: cost,
          commissionRateBps: rateBps,
          partnerEarningsUnits: commissionUnits,
          platformRetainedUnits: retainedUnits,
          currency: "INR",
          conversionRate,
          reason: `Contributor commission for unlock ${unlockId}`,
          createdAt: now,
        })
      );
      if (commissionPlan.autoApprove) {
        writes.push(
          partnerLedgerWrite(env, partnerId, approvalId, {
            uid: commissionPlan.partner.uid,
            orgId,
            customerUserId: caller.uid,
            leadId: prospectId,
            unlockId,
            type: "commission_approval",
            status: "approved",
            creditsDeducted: 0,
            commissionRateBps: rateBps,
            commissionUnits,
            platformRetainedUnits: 0,
            partnerEarningsUnits: 0,
            currency: "INR",
            conversionRatePaisePerCredit: conversionRate,
            reason: "Auto-approved by configured commission rules",
            relatedId: commissionId,
            createdAt: now,
            createdBy: "system:auto",
          })
        );
        writes.push(
          financialTxWrite(env, {
            id: `ft_${approvalId}`,
            type: "commission_approval",
            status: "approved",
            userId: caller.uid,
            orgId,
            partnerId,
            leadId: prospectId,
            unlockId,
            commissionRateBps: rateBps,
            commissionUnits,
            partnerEarningsUnits: 0,
            platformRetainedUnits: 0,
            currency: "INR",
            conversionRate,
            reason: "Auto-approved by configured commission rules",
            relatedTransactionId: commissionId,
            createdAt: now,
            createdBy: "system:auto",
          })
        );
      }
      writes.push(
        incrementTransform(env, `prospects/${prospectId}`, {
          unlockCount: 1,
          totalCommissionUnits: commissionUnits,
          totalPlatformRetainedUnits: retainedUnits,
        })
      );
    }

    try {
      await commit(env, writes);
    } catch (err) {
      console.error("unlock commit failed", err);
      if (isRetryable(err)) continue;
      throw err;
    }

    await writeAudit(env, orgId, caller, "prospect.unlocked", prospectId, {
      credits: cost,
      balance: newBalance,
      idempotencyKey: key,
      unlockId,
      partnerId,
      commissionUnits,
      platformRetainedUnits: retainedUnits,
    });
    await bumpStats(env, { unlocks: 1, creditsConsumed: cost, retainedCredits: retainedUnits, partnerCommissions: commissionUnits });
    return { prospect, contact, alreadyUnlocked: false, charged: cost, balance: newBalance, ledgerId: key };
  }
  throw new ApiError(409, "UNLOCK_RETRY", "The unlock could not be completed because of concurrent activity. Try again.");
}


export interface FieldUnlockOutcome {
  prospect: PublicProspect;
  contact: ContactDetails | null;
  alreadyUnlocked: boolean;
  charged: number;
  balance: number;
  ledgerId: string;
  unlockedFields: ContactField[];
  chargedFields: ContactField[];
  fieldPrices: Record<ContactField, number>;
}

// Field-by-field unlock engine. Only the selected fields are charged, revealed
// and credited to the contributor. Every unlock is one atomic transaction.
export async function unlockProspectFields(
  env: Env,
  caller: Caller,
  prospectId: string,
  requestedFields: string[],
  idempotencyKey: string
): Promise<FieldUnlockOutcome> {
  if (!caller.orgId || !caller.org) throw new ApiError(403, "NO_WORKSPACE", "Create or join a workspace first.");
  const orgId = caller.orgId;
  const key = assertIdempotencyKey(idempotencyKey);
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(prospectId)) throw new ApiError(400, "INVALID_ID", "Invalid prospect ID.");
  if (!Array.isArray(requestedFields) || requestedFields.length === 0) {
    throw new ApiError(400, "FIELDS_REQUIRED", "Choose at least one contact field to unlock.");
  }
  const unique = Array.from(new Set(requestedFields));
  const invalid = unique.filter((f) => !(CONTACT_FIELDS as string[]).includes(f));
  if (invalid.length > 0 || unique.length !== requestedFields.length) {
    throw new ApiError(400, "INVALID_FIELDS", "One or more selected contact fields are not valid.");
  }
  const requested = unique as ContactField[];

  const config = await getConfig(env);
  if (config.modules.prospects === false) throw new ApiError(403, "MODULE_DISABLED", "Prospect discovery is disabled by the platform administrator.");
  const pubDoc = await getDoc(env, `prospects/${prospectId}`);
  if (!pubDoc || pubDoc.data.active === false) throw new ApiError(404, "PROSPECT_NOT_FOUND", "This prospect is not available for unlocking.");
  const prospect = projectPublicProspect(prospectId, pubDoc.data, config);
  const available = availableFieldsOf(pubDoc.data);
  for (const f of requested) {
    if (!available.includes(f)) throw new ApiError(400, "FIELD_NOT_AVAILABLE", "This prospect does not have the selected contact field.");
  }
  const partnerIdFromPub = String(pubDoc.data.contributorPartnerId || "");
  const initialPaths = [`prospect_private/${prospectId}`, `lead_attribution/${prospectId}`];
  if (partnerIdFromPub) initialPaths.push(`partners/${partnerIdFromPub}`);
  const initialDocs = await getDocs(env, initialPaths);
  const privDoc = initialDocs[0];
  const attrDoc = initialDocs[1];
  const partnerDoc = partnerIdFromPub ? initialDocs[2] : null;
  if (!privDoc) throw new ApiError(404, "PROSPECT_NOT_FOUND", "This prospect is not available for unlocking.");
  const fullContact = contactFromPrivate(privDoc.data);

  const fieldPrices = {} as Record<ContactField, number>;
  for (const f of CONTACT_FIELDS) fieldPrices[f] = caller.unlimitedCredits ? 0 : fieldPriceFor(config, f);
  const priceOf = (f: ContactField) => fieldPrices[f];

  const existingUnlockDoc = await getDoc(env, `orgs/${orgId}/unlocks/${prospectId}`);
  const existingFields = unlockedFieldsOf(existingUnlockDoc?.data);
  const newFields = requested.filter((f) => !existingFields.includes(f));

  const prior = await findLedgerByKey(env, orgId, key);
  if (prior) {
    const priorFields = Array.isArray(prior.fields) ? prior.fields.slice().sort().join(",") : "";
    if (prior.prospectId !== prospectId || prior.type !== "unlock" || priorFields !== requested.slice().sort().join(",")) {
      throw new ApiError(409, "IDEMPOTENCY_CONFLICT", "This Idempotency-Key was already used for a different request.");
    }
    const walletNow = await getWallet(env, orgId, caller.org.creditBalance || 0);
    const nowDoc = await getDoc(env, `orgs/${orgId}/unlocks/${prospectId}`);
    const unlockedNow = unlockedFieldsOf(nowDoc?.data);
    return {
      prospect,
      contact: contactFromPrivate(privDoc.data, unlockedNow),
      alreadyUnlocked: true,
      charged: 0,
      balance: walletNow.balance,
      ledgerId: key,
      unlockedFields: unlockedNow,
      chargedFields: [],
      fieldPrices,
    };
  }

  if (newFields.length === 0) {
    const walletNow = await getWallet(env, orgId, caller.org.creditBalance || 0);
    return {
      prospect,
      contact: contactFromPrivate(privDoc.data, existingFields),
      alreadyUnlocked: true,
      charged: 0,
      balance: walletNow.balance,
      ledgerId: String(existingUnlockDoc?.data.ledgerId || ""),
      unlockedFields: existingFields,
      chargedFields: [],
      fieldPrices,
    };
  }

  const cost = newFields.reduce((sum, f) => sum + priceOf(f), 0);
  const commissionPlan = await resolveCommission(env, config, pubDoc.data, prospectId, cost, attrDoc, partnerDoc);

  for (let attempt = 0; attempt < 6; attempt++) {
    const loopDocs = await getDocs(env, [
      `orgs/${orgId}/wallet/current`,
      `orgs/${orgId}`,
      `orgs/${orgId}/unlocks/${prospectId}`,
      `orgs/${orgId}/credit_ledger/${key}`,
    ]);
    const walletDoc = loopDocs[0];
    const orgDoc = loopDocs[1];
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

    const raceLedger = loopDocs[3] ? (loopDocs[3].data as unknown as LedgerEntry) : null;
    if (raceLedger) {
      const raceFields = Array.isArray(raceLedger.fields) ? raceLedger.fields.slice().sort().join(",") : "";
      if (raceLedger.prospectId !== prospectId || raceLedger.type !== "unlock" || raceFields !== requested.slice().sort().join(",")) {
        throw new ApiError(409, "IDEMPOTENCY_CONFLICT", "This Idempotency-Key was already used for a different request.");
      }
      const walletNow = await getWallet(env, orgId, orgData.creditBalance || 0);
      const nowDoc = await getDoc(env, `orgs/${orgId}/unlocks/${prospectId}`);
      const unlockedNow = unlockedFieldsOf(nowDoc?.data);
      return { prospect, contact: contactFromPrivate(privDoc.data, unlockedNow), alreadyUnlocked: true, charged: 0, balance: walletNow.balance, ledgerId: key, unlockedFields: unlockedNow, chargedFields: [], fieldPrices };
    }

    const loopFields = unlockedFieldsOf(loopDocs[2]?.data);
    const stillNeeded = requested.filter((f) => !loopFields.includes(f));
    if (stillNeeded.length === 0) {
      return { prospect, contact: contactFromPrivate(privDoc.data, loopFields), alreadyUnlocked: true, charged: 0, balance: wallet.balance, ledgerId: String(loopDocs[2]?.data.ledgerId || ""), unlockedFields: loopFields, chargedFields: [], fieldPrices };
    }
    const charge = stillNeeded.reduce((sum, f) => sum + priceOf(f), 0);
    if (wallet.balance < charge) {
      throw new ApiError(402, "INSUFFICIENT_CREDITS", "Not enough credits to unlock the selected contact fields.", {
        required: charge,
        balance: wallet.balance,
      });
    }

    const now = nowIso();
    const newBalance = (Number(wallet.balance) || 0) - charge;
    const unlockId = `un_${hashKey(`${orgId}|${prospectId}|${key}`)}`;
    const commissionId = commissionPlan ? `comm_${hashKey(`${orgId}|${prospectId}|${key}`)}` : "";
    const approvalId = commissionPlan && commissionPlan.autoApprove ? `apr_${commissionId}` : "";
    const commissionUnits = commissionPlan?.commissionUnits || 0;
    const retainedUnits = commissionPlan?.platformRetainedUnits || 0;
    const rateBps = commissionPlan?.rateBps || 0;
    const conversionRate = config.referral.creditToInrPaise;
    const partnerId = commissionPlan?.partner.id || "";
    const mergedFields = Array.from(new Set([...loopFields, ...stillNeeded]));
    const fieldMap: Record<string, boolean> = {};
    for (const f of CONTACT_FIELDS) fieldMap[f] = mergedFields.includes(f);
    const fieldCosts = stillNeeded.map((f) => ({ field: f, credits: priceOf(f) }));
    const fieldLabels = stillNeeded.join(", ");

    const entry: LedgerEntry = {
      orgId,
      userId: caller.uid,
      prospectId,
      credits: charge,
      previousBalance: wallet.balance,
      newBalance,
      type: "unlock",
      reference: key,
      reason: `Unlock ${fieldLabels} for ${prospect.maskedName || prospectId}`,
      unlockId,
      partnerId,
      commissionRateBps: rateBps,
      commissionUnits,
      platformRetainedUnits: retainedUnits,
      currency: "INR",
      conversionRate,
      fields: stillNeeded,
      fieldCosts,
      createdAt: now,
    };
    const walletPre: Record<string, unknown> = {
      balance: newBalance,
      consumed: (wallet.consumed || 0) + charge,
      purchased: wallet.purchased || 0,
      promotional: wallet.promotional || 0,
      granted: wallet.granted || 0,
      updatedAt: now,
    };
    const unlockDoc: Record<string, unknown> = {
      prospectId,
      userId: caller.uid,
      userEmail: caller.email,
      credits: charge,
      ledgerId: key,
      unlockedAt: now,
      idempotencyKey: key,
      unlockId,
      partnerId,
      commissionId,
      commissionRateBps: rateBps,
      commissionUnits,
      platformRetainedUnits: retainedUnits,
      fields: fieldMap,
      currency: "INR",
      conversionRate,
    };
    const writes: Write[] = [
      walletDoc ? updateWrite(env, `orgs/${orgId}/wallet/current`, walletPre, { updateTime: walletDoc.updateTime }) : createWrite(env, `orgs/${orgId}/wallet/current`, walletPre),
      updateWrite(env, `orgs/${orgId}`, { creditBalance: newBalance, updatedAt: now }, { updateTime: orgDoc.updateTime }),
      createWrite(env, `orgs/${orgId}/credit_ledger/${key}`, entry as unknown as Record<string, unknown>),
      loopDocs[2]
        ? updateWrite(env, `orgs/${orgId}/unlocks/${prospectId}`, unlockDoc, { updateTime: loopDocs[2].updateTime })
        : createWrite(env, `orgs/${orgId}/unlocks/${prospectId}`, unlockDoc),
      financialTxWrite(env, {
        id: `ft_${unlockId}`,
        type: "contact_unlock",
        status: "completed",
        userId: caller.uid,
        orgId,
        partnerId,
        leadId: prospectId,
        unlockId,
        creditsDeducted: charge,
        commissionRateBps: rateBps,
        partnerEarningsUnits: commissionUnits,
        platformRetainedUnits: retainedUnits,
        currency: "INR",
        conversionRate,
        reason: entry.reason,
        relatedTransactionId: commissionId,
        createdAt: now,
      }),
    ];

    if (commissionPlan) {
      const pw = await getPartnerWallet(env, partnerId);
      const previous: PartnerWalletDoc = { ...defaultWallet(now), ...pw.wallet };
      const nextWallet: PartnerWalletDoc = {
        ...previous,
        pendingUnits: (previous.pendingUnits || 0) + (commissionPlan.autoApprove ? 0 : commissionUnits),
        approvedUnits: (previous.approvedUnits || 0) + (commissionPlan.autoApprove ? commissionUnits : 0),
        lifetimeUnits: (previous.lifetimeUnits || 0) + commissionUnits,
        updatedAt: now,
      };
      writes.push(
        pw.doc
          ? updateWrite(env, `partners/${partnerId}/wallet/current`, nextWallet as unknown as Record<string, unknown>, { updateTime: pw.doc.updateTime })
          : createWrite(env, `partners/${partnerId}/wallet/current`, nextWallet as unknown as Record<string, unknown>)
      );
      writes.push(
        partnerLedgerWrite(env, partnerId, commissionId, {
          uid: commissionPlan.partner.uid,
          orgId,
          customerUserId: caller.uid,
          leadId: prospectId,
          unlockId,
          type: "contributor_commission",
          status: commissionPlan.autoApprove ? "approved" : "pending",
          creditsDeducted: charge,
          commissionRateBps: rateBps,
          commissionUnits,
          platformRetainedUnits: retainedUnits,
          partnerEarningsUnits: commissionUnits,
          totalUnits: commissionPlan.totalUnits,
          currency: "INR",
          conversionRatePaisePerCredit: conversionRate,
          rateSource: commissionPlan.effectiveRateSource,
          tierId: commissionPlan.tierId,
          reason: `Commission for paid ${fieldLabels} unlock of lead ${prospectId}`,
          relatedId: "",
          fields: stillNeeded,
          createdAt: now,
          createdBy: "system",
        })
      );
      writes.push(
        financialTxWrite(env, {
          id: `ft_${commissionId}`,
          type: "contributor_commission",
          status: commissionPlan.autoApprove ? "approved" : "pending",
          userId: caller.uid,
          orgId,
          partnerId,
          leadId: prospectId,
          unlockId,
          creditsDeducted: charge,
          commissionRateBps: rateBps,
          partnerEarningsUnits: commissionUnits,
          platformRetainedUnits: retainedUnits,
          currency: "INR",
          conversionRate,
          reason: `Contributor commission for ${fieldLabels} unlock ${unlockId}`,
          createdAt: now,
        })
      );
      if (commissionPlan.autoApprove) {
        writes.push(
          partnerLedgerWrite(env, partnerId, approvalId, {
            uid: commissionPlan.partner.uid,
            orgId,
            customerUserId: caller.uid,
            leadId: prospectId,
            unlockId,
            type: "commission_approval",
            status: "approved",
            creditsDeducted: 0,
            commissionRateBps: rateBps,
            commissionUnits,
            platformRetainedUnits: 0,
            partnerEarningsUnits: 0,
            currency: "INR",
            conversionRatePaisePerCredit: conversionRate,
            reason: "Auto-approved by configured commission rules",
            relatedId: commissionId,
            createdAt: now,
            createdBy: "system:auto",
          })
        );
        writes.push(
          financialTxWrite(env, {
            id: `ft_${approvalId}`,
            type: "commission_approval",
            status: "approved",
            userId: caller.uid,
            orgId,
            partnerId,
            leadId: prospectId,
            unlockId,
            commissionRateBps: rateBps,
            commissionUnits,
            partnerEarningsUnits: 0,
            platformRetainedUnits: 0,
            currency: "INR",
            conversionRate,
            reason: "Auto-approved by configured commission rules",
            relatedTransactionId: commissionId,
            createdAt: now,
            createdBy: "system:auto",
          })
        );
      }
      writes.push(
        incrementTransform(env, `prospects/${prospectId}`, {
          unlockCount: 1,
          totalCommissionUnits: commissionUnits,
          totalPlatformRetainedUnits: retainedUnits,
        })
      );
    }

    try {
      await commit(env, writes);
    } catch (err) {
      console.error("field unlock commit failed", err);
      if (isRetryable(err)) continue;
      throw err;
    }

    await writeAudit(env, orgId, caller, "prospect.fields_unlocked", prospectId, {
      fields: stillNeeded,
      credits: charge,
      balance: newBalance,
      idempotencyKey: key,
      unlockId,
      partnerId,
      commissionUnits,
      platformRetainedUnits: retainedUnits,
    });
    await bumpStats(env, { unlocks: 1, creditsConsumed: charge, retainedCredits: retainedUnits, partnerCommissions: commissionUnits });
    void fullContact;
    return {
      prospect,
      contact: contactFromPrivate(privDoc.data, mergedFields),
      alreadyUnlocked: false,
      charged: charge,
      balance: newBalance,
      ledgerId: key,
      unlockedFields: mergedFields,
      chargedFields: stillNeeded,
      fieldPrices,
    };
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
  purchaseType?: string;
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

const GLOBAL_ACTION_TYPE: Record<AdjustAction, string> = {
  grant: "admin_credit_allocation",
  promotional: "admin_credit_allocation",
  deduct: "admin_adjustment",
  refund: "refund",
  purchase: "credit_purchase",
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
  const config = await getConfig(env);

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
      partnerId: String((freshOrg.data as Record<string, unknown>).referredByPartnerId || ""),
      ...(input.paymentReference ? { paymentReference: input.paymentReference.trim().slice(0, 120) } : {}),
      ...(input.purchaseType ? { purchaseType: String(input.purchaseType).trim() } : {}),
      createdAt: now,
    };
    const writes: Write[] = [
      walletDoc ? updateWrite(env, `orgs/${input.orgId}/wallet/current`, nextWallet, { updateTime: walletDoc.updateTime }) : createWrite(env, `orgs/${input.orgId}/wallet/current`, nextWallet),
      updateWrite(env, `orgs/${input.orgId}`, { creditBalance: newBalance, updatedAt: now }, { updateTime: freshOrg.updateTime }),
      createWrite(env, `orgs/${input.orgId}/credit_ledger/${ledgerId}`, entry as unknown as Record<string, unknown>),
      financialTxWrite(env, {
        id: `ft_${ledgerId}`,
        type: GLOBAL_ACTION_TYPE[input.action],
        status: "completed",
        userId: actor.uid,
        orgId: input.orgId,
        creditsDeducted: delta < 0 ? credits : 0,
        currency: "INR",
        reason: entry.reason,
        paymentReference: input.paymentReference || "",
        createdAt: now,
        extra: {
          creditsAdded: delta > 0 ? credits : 0,
          previousBalance: wallet.balance,
          newBalance,
          action: input.action,
          amountPaid: Math.round((input.amountPaid || 0) * 100) / 100,
        },
      }),
    ];
    // Customer referral purchase commission (separate from lead contributor commissions).
    const referredPartnerId = String((freshOrg.data as Record<string, unknown>).referredByPartnerId || "");
    const purchaseType = String(input.purchaseType || "credit").trim() || "credit";
    let generatedCommission = false;
    const isRecurring = isRecurringPurchaseType(purchaseType);
    const verifiedPurchase = input.action === "purchase" && input.verifiedPayment === true && Boolean(input.paymentReference);
    if (verifiedPurchase && referredPartnerId && config.referral.customerReferralEnabled) {
      const attributedAt = String((freshOrg.data as Record<string, unknown>).referralAttributedAt || "");
      const renewalCount = Number((freshOrg.data as Record<string, unknown>).referralRenewalCount || 0);
      const eligible = customerReferralRecurringAllowed(config.referral, attributedAt, renewalCount, purchaseType, now);
      if (eligible) {
        const amountPaise = Math.round((input.amountPaid || 0) * 100);
        const rate = customerReferralRateBps(config.referral, purchaseType);
        const commissionUnits = calcPurchaseCommissionUnits(amountPaise, rate, config.referral.creditToInrPaise);
        if (commissionUnits > 0) {
          const commissionId = `crc_${hashKey(`${input.orgId}|${String(input.paymentReference).trim()}`)}`;
          const existingComm = await getDoc(env, `partners/${referredPartnerId}/ledger/${commissionId}`);
          if (!existingComm) {
            generatedCommission = true;
            const autoApprove = config.referral.customerReferralApprovalRequired === false;
            const pw = await getPartnerWallet(env, referredPartnerId);
            const prevWallet = { ...defaultWallet(now), ...pw.wallet };
            const nextWallet = {
              ...prevWallet,
              pendingUnits: (prevWallet.pendingUnits || 0) + (autoApprove ? 0 : commissionUnits),
              approvedUnits: (prevWallet.approvedUnits || 0) + (autoApprove ? commissionUnits : 0),
              lifetimeUnits: (prevWallet.lifetimeUnits || 0) + commissionUnits,
              updatedAt: now,
            };
            writes.push(
              pw.doc
                ? updateWrite(env, `partners/${referredPartnerId}/wallet/current`, nextWallet as unknown as Record<string, unknown>, { updateTime: pw.doc.updateTime })
                : createWrite(env, `partners/${referredPartnerId}/wallet/current`, nextWallet as unknown as Record<string, unknown>)
            );
            writes.push(
              partnerLedgerWrite(env, referredPartnerId, commissionId, {
                uid: referredPartnerId,
                orgId: input.orgId,
                customerUserId: actor.uid,
                leadId: "",
                unlockId: "",
                type: "customer_referral_commission",
                status: autoApprove ? "approved" : "pending",
                creditsDeducted: 0,
                commissionRateBps: rate,
                commissionUnits,
                platformRetainedUnits: 0,
                partnerEarningsUnits: commissionUnits,
                totalUnits: commissionUnits,
                currency: "INR",
                conversionRatePaisePerCredit: config.referral.creditToInrPaise,
                rateSource: "customer_referral",
                tierId: "",
                reason: `Customer referral commission for purchase ${input.paymentReference}`,
                purchaseType,
                amountPaise,
                relatedId: ledgerId,
                createdAt: now,
                createdBy: "system",
              })
            );
            writes.push(
              financialTxWrite(env, {
                id: `ft_${commissionId}`,
                type: "customer_referral_commission",
                status: autoApprove ? "approved" : "pending",
                userId: actor.uid,
                orgId: input.orgId,
                partnerId: referredPartnerId,
                creditsDeducted: 0,
                commissionRateBps: rate,
                partnerEarningsUnits: commissionUnits,
                platformRetainedUnits: 0,
                currency: "INR",
                conversionRate: config.referral.creditToInrPaise,
                amountPaise,
                reason: `Customer referral commission for purchase ${input.paymentReference}`,
                relatedTransactionId: ledgerId,
                paymentReference: input.paymentReference || "",
                createdAt: now,
                createdBy: "system",
              })
            );
          }
        }
      }
    }
    try {
      await commit(env, writes);
    } catch (err) {
      if (isRetryable(err)) continue;
      throw err;
    }
    if (verifiedPurchase && referredPartnerId) {
      try {
        const renewalCount = Number((freshOrg.data as Record<string, unknown>).referralRenewalCount || 0);
        const updates: Record<string, unknown> = { referralStatus: isRecurring ? "active_subscription" : "paid", updatedAt: now };
        if (generatedCommission && isRecurring) {
          updates.referralRenewalCount = renewalCount + 1;
          updates.referralLastRenewalAt = now;
        }
        await commit(env, [updateWrite(env, `orgs/${input.orgId}`, updates)]);
      } catch {
        // best effort
      }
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
): Promise<{ balance: number; reversalId: string; commissionReversedUnits?: number }> {
  const config = await getConfig(env);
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

  // Commission that belongs to an unlock must be reversed with the refund.
  const unlockDoc = original.type === "unlock" && original.prospectId ? await getDoc(env, `orgs/${orgId}/unlocks/${original.prospectId}`) : null;
  const unlockData = (unlockDoc?.data || {}) as Record<string, unknown>;
  const partnerId = String(original.partnerId || unlockData.partnerId || "");
  const commissionId = partnerId
    ? String(unlockData.commissionId || `comm_${hashKey(`${orgId}|${original.prospectId}|${original.reference}`)}`)
    : "";
  const commissionUnits = Number(original.commissionUnits || unlockData.commissionUnits || 0);
  let commissionEntry: Record<string, unknown> | null = null;
  let approvalExists = false;
  let reversalExists = false;
  if (partnerId && commissionId && commissionUnits > 0) {
    const [commDoc, aprDoc, revDoc] = await getDocs(env, [
      `partners/${partnerId}/ledger/${commissionId}`,
      `partners/${partnerId}/ledger/apr_${commissionId}`,
      `partners/${partnerId}/ledger/rev_${commissionId}`,
    ]);
    commissionEntry = commDoc ? (commDoc.data as Record<string, unknown>) : null;
    approvalExists = Boolean(aprDoc) || String(commissionEntry?.status || "") === "approved";
    reversalExists = Boolean(revDoc);
  }

  // Customer referral purchase commission reversal (if this ledger entry was a purchase).
  const custPartnerId = original.type === "purchase" ? String(original.partnerId || "") : "";
  const custPaymentRef = original.type === "purchase" ? String(original.paymentReference || original.reference || "") : "";
  const custCommissionId = custPartnerId && custPaymentRef ? `crc_${hashKey(`${orgId}|${custPaymentRef}`)}` : "";
  let custCommissionEntry: Record<string, unknown> | null = null;
  let custReversalExists = false;
  if (custCommissionId) {
    const [cd, rd] = await getDocs(env, [
      `partners/${custPartnerId}/ledger/${custCommissionId}`,
      `partners/${custPartnerId}/ledger/rev_${custCommissionId}`,
    ]);
    custCommissionEntry = cd ? (cd.data as Record<string, unknown>) : null;
    custReversalExists = Boolean(rd);
  }
  const isCustReferralPurchase = original.type === "purchase" && Boolean(custPartnerId);
  const custPurchaseType = isCustReferralPurchase
    ? String(original.purchaseType || custCommissionEntry?.purchaseType || "")
    : "";
  const isCustRecurring = isRecurringPurchaseType(custPurchaseType);

  for (let attempt = 0; attempt < 5; attempt++) {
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
      walletDoc ? updateWrite(env, `orgs/${orgId}/wallet/current`, { ...wallet, balance: newBalance, updatedAt: now }, { updateTime: walletDoc.updateTime }) : createWrite(env, `orgs/${orgId}/wallet/current`, { ...wallet, balance: newBalance, updatedAt: now }),
      updateWrite(env, `orgs/${orgId}`, (() => {
        const patch: Record<string, unknown> = { creditBalance: newBalance, updatedAt: now };
        if (isCustReferralPurchase) {
          if (isCustRecurring) {
            const currentCount = Number((orgData as unknown as Record<string, unknown>).referralRenewalCount || 0);
            const newCount = Math.max(0, currentCount - 1);
            patch.referralRenewalCount = newCount;
            patch.referralStatus = newCount > 0 ? "active_subscription" : "cancelled";
          } else {
            patch.referralStatus = "refunded";
          }
        }
        return patch;
      })(), { updateTime: orgDoc.updateTime }),
      createWrite(env, `orgs/${orgId}/credit_ledger/${reversalId}`, entry as unknown as Record<string, unknown>),
      financialTxWrite(env, {
        id: `ft_${reversalId}`,
        type: original.type === "unlock" ? "refund" : "reversal",
        status: "completed",
        userId: actor.uid,
        orgId,
        partnerId,
        leadId: original.prospectId || "",
        unlockId: String(unlockData.unlockId || ""),
        creditsDeducted: delta < 0 ? Math.abs(delta) : 0,
        currency: "INR",
        conversionRate: Number(commissionEntry?.conversionRatePaisePerCredit || 0),
        reason: reason.trim().slice(0, 300),
        relatedTransactionId: ledgerId,
        createdAt: now,
        extra: { creditsAdded: delta > 0 ? delta : 0, reverses: ledgerId },
      }),
    ];

    let reversedUnits = 0;
    if (partnerId && commissionId && commissionUnits > 0 && !reversalExists) {
      const pw = await getPartnerWallet(env, partnerId);
      if (!pw.doc) throw new ApiError(409, "COMMISSION_WALLET_MISSING", "The contributor wallet could not be found for the commission reversal.");
      const current: PartnerWalletDoc = { ...defaultWallet(now), ...pw.wallet };
      const next: PartnerWalletDoc = { ...current };
      if (approvalExists) {
        const available = Math.max(0, (current.approvedUnits || 0) - (current.reservedUnits || 0));
        if (available < commissionUnits) {
          throw new ApiError(409, "COMMISSION_FUNDS_LOCKED", "The contributor commission is reserved or already paid. Resolve that withdrawal before refunding this unlock.");
        }
        next.approvedUnits = (current.approvedUnits || 0) - commissionUnits;
      } else {
        if ((current.pendingUnits || 0) < commissionUnits) {
          throw new ApiError(409, "COMMISSION_FUNDS_LOCKED", "The contributor commission is no longer pending and cannot be reversed automatically.");
        }
        next.pendingUnits = (current.pendingUnits || 0) - commissionUnits;
      }
      next.reversedUnits = (current.reversedUnits || 0) + commissionUnits;
      next.updatedAt = now;
      reversedUnits = commissionUnits;
      const conversionRate = Number(commissionEntry?.conversionRatePaisePerCredit || 0);
      writes.push(updateWrite(env, `partners/${partnerId}/wallet/current`, next as unknown as Record<string, unknown>, { updateTime: pw.doc.updateTime }));
      writes.push(
        partnerLedgerWrite(env, partnerId, `rev_${commissionId}`, {
          uid: String(commissionEntry?.uid || ""),
          orgId,
          customerUserId: actor.uid,
          leadId: original.prospectId || "",
          unlockId: String(unlockData.unlockId || ""),
          type: "reversal",
          status: "completed",
          creditsDeducted: 0,
          commissionRateBps: Number(commissionEntry?.commissionRateBps || 0),
          commissionUnits,
          platformRetainedUnits: -Number(commissionEntry?.platformRetainedUnits || 0),
          partnerEarningsUnits: -commissionUnits,
          currency: "INR",
          conversionRatePaisePerCredit: conversionRate,
          reason: reason.trim().slice(0, 300),
          relatedId: commissionId,
          reverses: commissionId,
          createdAt: now,
          createdBy: actor.uid,
        })
      );
      writes.push(
        financialTxWrite(env, {
          id: `ft_rev_${commissionId}`,
          type: "reversal",
          status: "completed",
          userId: actor.uid,
          orgId,
          partnerId,
          leadId: original.prospectId || "",
          unlockId: String(unlockData.unlockId || ""),
          creditsDeducted: 0,
          commissionRateBps: Number(commissionEntry?.commissionRateBps || 0),
          partnerEarningsUnits: -commissionUnits,
          platformRetainedUnits: -Number(commissionEntry?.platformRetainedUnits || 0),
          currency: "INR",
          conversionRate,
          reason: reason.trim().slice(0, 300),
          relatedTransactionId: commissionId,
          createdAt: now,
          createdBy: actor.uid,
        })
      );
    }

    // Reverse customer referral purchase commission if applicable.
    let custReversedUnits = 0;
    if (custCommissionId && custCommissionEntry && !custReversalExists) {
      const pw = await getPartnerWallet(env, custPartnerId);
      if (pw.doc) {
        const current: PartnerWalletDoc = { ...defaultWallet(now), ...pw.wallet };
        const units = Number(custCommissionEntry.commissionUnits || custCommissionEntry.partnerEarningsUnits || 0);
        const approved = String(custCommissionEntry.status || "") === "approved";
        const next: PartnerWalletDoc = { ...current };
        if (approved) {
          const available = Math.max(0, (current.approvedUnits || 0) - (current.reservedUnits || 0));
          if (available < units) {
            throw new ApiError(409, "COMMISSION_FUNDS_LOCKED", "The customer referral commission is reserved or already paid. Resolve that withdrawal before refunding this purchase.");
          }
          next.approvedUnits = Math.max(0, (current.approvedUnits || 0) - units);
        } else {
          next.pendingUnits = Math.max(0, (current.pendingUnits || 0) - units);
        }
        next.reversedUnits = (current.reversedUnits || 0) + units;
        next.updatedAt = now;
        custReversedUnits = units;
        writes.push(updateWrite(env, `partners/${custPartnerId}/wallet/current`, next as unknown as Record<string, unknown>, { updateTime: pw.doc.updateTime }));
        writes.push(
          partnerLedgerWrite(env, custPartnerId, `rev_${custCommissionId}`, {
            uid: String(custCommissionEntry.uid || custPartnerId),
            orgId,
            customerUserId: actor.uid,
            leadId: "",
            unlockId: "",
            type: "reversal",
            status: "completed",
            creditsDeducted: 0,
            commissionRateBps: Number(custCommissionEntry.commissionRateBps || 0),
            commissionUnits: units,
            platformRetainedUnits: 0,
            partnerEarningsUnits: -units,
            currency: "INR",
            conversionRatePaisePerCredit: Number(custCommissionEntry.conversionRatePaisePerCredit || config.referral.creditToInrPaise),
            reason: reason.trim().slice(0, 300),
            relatedId: custCommissionId,
            reverses: custCommissionId,
            createdAt: now,
            createdBy: actor.uid,
          })
        );
        writes.push(
          financialTxWrite(env, {
            id: `ft_rev_${custCommissionId}`,
            type: "reversal",
            status: "completed",
            userId: actor.uid,
            orgId,
            partnerId: custPartnerId,
            creditsDeducted: 0,
            partnerEarningsUnits: -units,
            platformRetainedUnits: 0,
            currency: "INR",
            conversionRate: Number(custCommissionEntry.conversionRatePaisePerCredit || config.referral.creditToInrPaise),
            reason: reason.trim().slice(0, 300),
            relatedTransactionId: custCommissionId,
            createdAt: now,
            createdBy: actor.uid,
          })
        );
      }
    }

    if (original.type === "unlock" && original.prospectId) {
      const reversedFields = Array.isArray(original.fields) ? original.fields : [];
      if (reversedFields.length > 0) {
        // Field-level unlock: remove only the refunded fields and keep other unlocked fields visible.
        const remaining = unlockedFieldsOf(unlockData).filter((f) => !reversedFields.includes(f));
        if (remaining.length > 0) {
          const nextMap: Record<string, boolean> = {};
          for (const f of CONTACT_FIELDS) nextMap[f] = remaining.includes(f);
          writes.push(updateWrite(env, `orgs/${orgId}/unlocks/${original.prospectId}`, { fields: nextMap, updatedAt: now }));
        } else {
          writes.push({ delete: docName(env, `orgs/${orgId}/unlocks/${original.prospectId}`) });
        }
      } else {
        writes.push({ delete: docName(env, `orgs/${orgId}/unlocks/${original.prospectId}`) });
      }
    }
    try {
      await commit(env, writes);
    } catch (err) {
      if (isRetryable(err)) continue;
      throw err;
    }
    await writeAudit(env, orgId, actor, "credits.reversed", reversalId, {
      originalEntry: ledgerId,
      delta,
      reason,
      partnerId,
      commissionReversedUnits: reversedUnits + custReversedUnits,
    });
    await bumpStats(env, { creditsIssued: delta > 0 ? delta : 0, creditsConsumed: delta < 0 ? -delta : 0 });
    return { balance: newBalance, reversalId, ...((reversedUnits + custReversedUnits) ? { commissionReversedUnits: reversedUnits + custReversedUnits } : {}) };
  }
  throw new ApiError(409, "ADJUST_RETRY", "The reversal hit concurrent activity. Try again.");
}

export async function approvePartnerCommission(
  env: Env,
  actor: { uid: string; email: string },
  partnerId: string,
  entryId: string,
  reason = "Commission approved"
): Promise<{ ok: true; alreadyApproved?: boolean; commissionUnits: number }> {
  if (!partnerId || !entryId) throw new ApiError(400, "INVALID_REQUEST", "partnerId and entryId are required.");
  const commissionDoc = await getDoc(env, `partners/${partnerId}/ledger/${entryId}`);
  if (!commissionDoc) throw new ApiError(404, "NOT_FOUND", "Commission entry not found.");
  const commission = commissionDoc.data as Record<string, unknown>;
  if (commission.type !== "contributor_commission") throw new ApiError(400, "INVALID_ACTION", "This ledger entry is not a contributor commission.");
  const units = Number(commission.commissionUnits || 0);
  if (units <= 0) throw new ApiError(400, "INVALID_ACTION", "This commission has no earnings to approve.");
  const [approvalDoc, reversalDoc] = await getDocs(env, [`partners/${partnerId}/ledger/apr_${entryId}`, `partners/${partnerId}/ledger/rev_${entryId}`]);
  if (reversalDoc || commission.status === "reversed") throw new ApiError(409, "ALREADY_REVERSED", "This commission was reversed and cannot be approved.");
  if (approvalDoc || commission.status === "approved") return { ok: true, alreadyApproved: true, commissionUnits: units };

  const partnerDoc = await getDoc(env, `partners/${partnerId}`);
  if (!partnerDoc) throw new ApiError(404, "NOT_FOUND", "Partner not found.");
  const partner = { ...(partnerDoc.data as unknown as PartnerDoc), id: partnerId };
  if (partner.status !== "active") throw new ApiError(409, "PARTNER_NOT_ACTIVE", "Only commissions for active partners can be approved.");
  if (String(commission.status || "pending") !== "pending") throw new ApiError(409, "INVALID_STATUS", "This commission is not pending approval.");

  for (let attempt = 0; attempt < 5; attempt++) {
    const pw = await getPartnerWallet(env, partnerId);
    if (!pw.doc) throw new ApiError(404, "NOT_FOUND", "Partner wallet not found.");
    const current: PartnerWalletDoc = { ...defaultWallet(), ...pw.wallet };
    if ((current.pendingUnits || 0) < units) throw new ApiError(409, "INSUFFICIENT_PENDING", "Pending earnings are lower than this commission.");
    const now = nowIso();
    const next: PartnerWalletDoc = {
      ...current,
      pendingUnits: (current.pendingUnits || 0) - units,
      approvedUnits: (current.approvedUnits || 0) + units,
      updatedAt: now,
    };
    const approvalId = `apr_${entryId}`;
    const conversionRate = Number(commission.conversionRatePaisePerCredit || 0);
    const writes: Write[] = [
      updateWrite(env, `partners/${partnerId}/wallet/current`, next as unknown as Record<string, unknown>, { updateTime: pw.doc.updateTime }),
      partnerLedgerWrite(env, partnerId, approvalId, {
        uid: partner.uid,
        orgId: String(commission.orgId || ""),
        customerUserId: String(commission.customerUserId || ""),
        leadId: String(commission.leadId || ""),
        unlockId: String(commission.unlockId || ""),
        type: "commission_approval",
        status: "approved",
        creditsDeducted: 0,
        commissionRateBps: Number(commission.commissionRateBps || 0),
        commissionUnits: units,
        platformRetainedUnits: 0,
        partnerEarningsUnits: 0,
        currency: "INR",
        conversionRatePaisePerCredit: conversionRate,
        reason: reason.trim().slice(0, 300),
        relatedId: entryId,
        createdAt: now,
        createdBy: actor.uid,
      }),
      financialTxWrite(env, {
        id: `ft_${approvalId}`,
        type: "commission_approval",
        status: "approved",
        userId: actor.uid,
        orgId: String(commission.orgId || ""),
        partnerId,
        leadId: String(commission.leadId || ""),
        unlockId: String(commission.unlockId || ""),
        commissionRateBps: Number(commission.commissionRateBps || 0),
        commissionUnits: units,
        partnerEarningsUnits: 0,
        platformRetainedUnits: 0,
        currency: "INR",
        conversionRate,
        reason: reason.trim().slice(0, 300),
        relatedTransactionId: entryId,
        createdAt: now,
        createdBy: actor.uid,
      }),
    ];
    try {
      await commit(env, writes);
    } catch (err) {
      if (isRetryable(err)) continue;
      throw err;
    }
    return { ok: true, commissionUnits: units };
  }
  throw new ApiError(409, "ADJUST_RETRY", "The approval hit concurrent activity. Try again.");
}

void deleteDoc;
