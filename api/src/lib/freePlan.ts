// Free plan monthly credit reset. Runs from the Worker scheduled handler.
// Only active free workspaces inside the workspace cap receive the allowance.
// The free part of the wallet is reset each UTC month; it is not topped up.

import type { Env } from "../env";
import { commit, createWrite, getDoc, listCollection, updateWrite } from "./firebase";
import { getConfig } from "./config";
import { nowIso } from "./http";

export function currentFreePlanPeriod(now = new Date()): string {
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
}

export interface FreeWorkspaceCandidate {
  id: string;
  createdAt: string;
}

// Returns active free workspaces that hold the free allowance, oldest first.
// Workspaces with freePlanEligible === false (repeat free accounts) are skipped.
export async function listFreeWorkspaces(env: Env): Promise<{ eligible: FreeWorkspaceCandidate[]; activeFreeCount: number }> {
  const eligible: FreeWorkspaceCandidate[] = [];
  let activeFreeCount = 0;
  let token: string | undefined;
  for (let page = 0; page < 50; page++) {
    const res = await listCollection(env, "orgs", 100, token);
    for (const doc of res.docs) {
      const id = doc.name.split("/").pop() || "";
      const org = doc.data as Record<string, unknown>;
      if (String(org.planId || "") !== "free") continue;
      if (String(org.status || "active") !== "active") continue;
      if (org.closing === true) continue;
      activeFreeCount++;
      if (org.freePlanEligible === false) continue;
      eligible.push({ id, createdAt: String(org.createdAt || "") });
    }
    if (!res.nextPageToken || res.docs.length === 0) break;
    token = res.nextPageToken;
  }
  eligible.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  return { eligible, activeFreeCount };
}

export async function processMonthlyFreeGrants(env: Env, now = new Date()): Promise<{ granted: number; scanned: number }> {
  const config = await getConfig(env);
  if (config.freePlan.enabled === false) return { granted: 0, scanned: 0 };
  const credits = Math.max(0, Math.round(config.freePlan.monthlyCredits));
  const cap = Math.max(0, Math.round(config.freePlan.maxWorkspaces));
  if (credits <= 0 || cap <= 0) return { granted: 0, scanned: 0 };
  const period = currentFreePlanPeriod(now);
  const ledgerId = `free_${period.replace("-", "")}`;
  const { eligible } = await listFreeWorkspaces(env);
  // Hard cap: only the oldest active free workspaces receive the monthly reset.
  const selected = eligible.slice(0, cap);
  let granted = 0;
  for (const { id } of selected) {
    try {
      const ts = nowIso();
      const existingLedger = await getDoc(env, `orgs/${id}/credit_ledger/${ledgerId}`);
      if (existingLedger) {
        const orgDoc = await getDoc(env, `orgs/${id}`);
        if (orgDoc && String(orgDoc.data.freePlanPeriod || "") !== period) {
          await commit(env, [updateWrite(env, `orgs/${id}`, { freePlanPeriod: period, updatedAt: ts })]);
        }
        continue;
      }
      const orgDoc = await getDoc(env, `orgs/${id}`);
      const org = (orgDoc?.data || {}) as Record<string, unknown>;
      if (String(org.freePlanPeriod || "") === period) continue;
      const walletDoc = await getDoc(env, `orgs/${id}/wallet/current`);
      const wallet = (walletDoc?.data || {}) as Record<string, unknown>;
      const before = Number(wallet.balance ?? org.creditBalance ?? 0) || 0;
      const promoBefore = Math.max(0, Number(wallet.promotional) || 0);
      // Keep purchased or admin-granted credits; reset the free allowance.
      const nonPromo = Math.max(0, before - promoBefore);
      const after = nonPromo + credits;
      const writes = [
        walletDoc
          ? updateWrite(
              env,
              `orgs/${id}/wallet/current`,
              { balance: after, promotional: credits, updatedAt: ts },
              { updateTime: walletDoc.updateTime }
            )
          : createWrite(env, `orgs/${id}/wallet/current`, {
              balance: after,
              purchased: 0,
              consumed: 0,
              promotional: credits,
              granted: 0,
              updatedAt: ts,
            }),
        updateWrite(env, `orgs/${id}`, { creditBalance: after, freePlanPeriod: period, freePlanGrantedAt: ts, updatedAt: ts }),
        createWrite(env, `orgs/${id}/credit_ledger/${ledgerId}`, {
          orgId: id,
          userId: "",
          prospectId: "",
          credits,
          previousBalance: before,
          newBalance: after,
          type: "promotional",
          reference: `free-plan-${period}-reset`,
          reason: `Free plan monthly reset (${period})`,
          createdAt: ts,
        }),
      ];
      await commit(env, writes);
      granted++;
    } catch (err) {
      console.error("free_plan_grant_failed", { orgId: id, message: err instanceof Error ? err.message : String(err) });
    }
  }
  return { granted, scanned: selected.length };
}
