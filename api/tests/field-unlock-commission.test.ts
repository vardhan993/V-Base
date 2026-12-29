import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env";
import type { Caller } from "../src/lib/types";
import { buildProspectDocs } from "../src/lib/prospects";

const fs = vi.hoisted(() => {
  const docs = new Map<string, { data: Record<string, unknown>; updateTime: string }>();
  let clock = 0;
  return {
    docs,
    nextTime: () => new Date(Date.UTC(2026, 0, 1, 0, 0, ++clock)).toISOString(),
  };
});

vi.mock("../src/lib/firebase", async () => {
  const actual = await vi.importActual<typeof import("../src/lib/firebase")>("../src/lib/firebase");
  const prefix = "projects/test-project/databases/(default)/documents/";
  const pathFromName = (name: string) => (name.startsWith(prefix) ? name.slice(prefix.length) : name);
  const asDoc = (path: string) => {
    const d = fs.docs.get(path);
    return d ? { name: prefix + path, updateTime: d.updateTime, data: { ...d.data } } : null;
  };
  return {
    ...actual,
    getDoc: vi.fn(async (_env: unknown, path: string) => asDoc(path)),
    getDocs: vi.fn(async (_env: unknown, paths: string[]) => paths.map((p) => asDoc(p))),
    runQuery: vi.fn(async () => []),
    commit: vi.fn(async (_env: unknown, writes: Array<Record<string, any>>) => {
      const staged: Array<{ path: string; data: Record<string, unknown> }> = [];
      for (const write of writes) {
        if (write.transform) {
          const path = pathFromName(write.transform.document);
          const next = { ...(fs.docs.get(path)?.data || {}) };
          for (const t of write.transform.fieldTransforms || []) {
            const delta = Number(t.increment?.integerValue ?? t.increment?.doubleValue ?? 0);
            next[t.fieldPath] = (Number(next[t.fieldPath]) || 0) + delta;
          }
          staged.push({ path, data: next });
          continue;
        }
        if (write.update) {
          const path = pathFromName(write.update.name);
          const existing = fs.docs.get(path);
          const pre = write.currentDocument;
          if (pre?.exists === false && existing) throw new actual.FsError(409, "ALREADY_EXISTS", "Document already exists.");
          if (pre?.exists === true && !existing) throw new actual.FsError(404, "NOT_FOUND", "Document does not exist.");
          if (pre?.updateTime && existing?.updateTime !== pre.updateTime) throw new actual.FsError(409, "ABORTED", "Document changed.");
          const incoming = actual.fromFsFields(write.update.fields);
          staged.push({ path, data: { ...(existing?.data || {}), ...incoming } });
        }
      }
      for (const item of staged) {
        if (Object.keys(item.data).length === 0) fs.docs.delete(item.path);
        else fs.docs.set(item.path, { data: item.data, updateTime: fs.nextTime() });
      }
    }),
  };
});

import { unlockProspectFields } from "../src/lib/credits";

const env = {
  FIREBASE_PROJECT_ID: "test-project",
  FIREBASE_SERVICE_ACCOUNT: "",
  ENVIRONMENT: "test",
} as unknown as Env;

const built = buildProspectDocs({
  fullName: "Ravi Shah",
  email: "ravi@beta.example",
  phone: "+91 90000 11111",
  linkedinUrl: "https://linkedin.com/in/ravishah",
  title: "CTO",
  company: "Beta Labs",
});

function caller(): Caller {
  return {
    uid: "owner1",
    email: "owner@example.com",
    emailVerified: true,
    user: { uid: "owner1", email: "owner@example.com", name: "Owner", orgId: "org1", status: "active", createdAt: "", updatedAt: "" },
    orgId: "org1",
    org: {
      id: "org1",
      name: "Test Org",
      ownerId: "owner1",
      status: "active",
      planId: "free",
      creditBalance: 50,
      seatLimit: 2,
      exportAllowed: false,
      bulkUnlockAllowed: false,
      settings: {},
      usage: { day: "2026-01-01", searches: 0, unlocks: 0, exports: 0 },
      createdAt: "",
      updatedAt: "",
    },
    member: null,
    role: "owner",
    isPlatformAdmin: false,
    isPlatformOwner: false,
    platformRole: null,
    unlimitedCredits: false,
    supportAccess: false,
  };
}

beforeEach(() => {
  fs.docs.clear();
  // Auto-approve commission so the test can check the paid (approved) wallet.
  fs.docs.set("settings/platform", {
    data: { referral: { commissionApprovalRequired: false } },
    updateTime: "t0",
  });
  fs.docs.set("prospects/p1", {
    data: {
      ...built.publicDoc,
      active: true,
      category: "default",
      contributorPartnerId: "partner1",
      leadStatus: "approved",
    },
    updateTime: "t0",
  });
  fs.docs.set("prospect_private/p1", { data: { ...built.privateDoc }, updateTime: "t0" });
  fs.docs.set("lead_attribution/p1", {
    data: { locked: true, status: "active", partnerId: "partner1" },
    updateTime: "t0",
  });
  fs.docs.set("partners/partner1", {
    data: {
      id: "partner1",
      uid: "partner-uid",
      email: "partner@example.com",
      name: "Partner One",
      partnerCode: "P1",
      status: "active",
      tier: "starter",
      appliedAt: "t0",
      updatedAt: "t0",
    },
    updateTime: "t0",
  });
  fs.docs.set("orgs/org1", {
    data: {
      name: "Test Org",
      ownerId: "owner1",
      status: "active",
      planId: "free",
      creditBalance: 50,
      seatLimit: 2,
      exportAllowed: false,
      bulkUnlockAllowed: false,
      settings: {},
      usage: { day: "2026-01-01", searches: 0, unlocks: 0, exports: 0 },
      createdAt: "t0",
      updatedAt: "t0",
    },
    updateTime: "t0",
  });
  fs.docs.set("orgs/org1/wallet/current", {
    data: { balance: 50, purchased: 0, consumed: 0, promotional: 0, granted: 0, updatedAt: "t0" },
    updateTime: "t0",
  });
});

function partnerLedgerEntries(): Array<Record<string, unknown>> {
  return [...fs.docs.entries()]
    .filter(([p]) => p.startsWith("partners/partner1/ledger/"))
    .map(([, v]) => v.data);
}

describe("field-by-field unlock partner commission", () => {
  it("charges and credits commission only for newly unlocked fields", async () => {
    const c = caller();

    // Unlock email only: 2 credits -> 20% = 40 units (0.4 credits).
    const first = await unlockProspectFields(env, c, "p1", ["email"], "fields-key-0001");
    expect(first.charged).toBe(2);
    expect(first.chargedFields).toEqual(["email"]);
    expect(first.unlockedFields).toEqual(["email"]);

    const firstLedger = fs.docs.get("orgs/org1/credit_ledger/fields-key-0001")?.data as Record<string, unknown>;
    expect(firstLedger.credits).toBe(2);
    expect(firstLedger.fields).toEqual(["email"]);
    expect(firstLedger.commissionUnits).toBe(40);

    let wallet = fs.docs.get("partners/partner1/wallet/current")?.data as Record<string, unknown>;
    expect(wallet.approvedUnits).toBe(40);
    expect(wallet.pendingUnits).toBe(0);
    expect(wallet.lifetimeUnits).toBe(40);

    const commissionTxs = () =>
      [...fs.docs.entries()]
        .filter(([p, v]) => p.startsWith("financial_transactions/ft_comm_") && v.data.type === "contributor_commission")
        .map(([, v]) => v.data);
    expect(commissionTxs()).toHaveLength(1);
    expect(commissionTxs()[0].creditsDeducted).toBe(2);
    expect(commissionTxs()[0].partnerEarningsUnits).toBe(40);
    expect(commissionTxs()[0].status).toBe("approved");

    // Request email and phone. Email is already unlocked, so only phone is
    // charged: 3 credits -> 20% = 60 units, not 20% of 5 credits (100 units).
    const second = await unlockProspectFields(env, c, "p1", ["email", "phone"], "fields-key-0002");
    expect(second.charged).toBe(3);
    expect(second.chargedFields).toEqual(["phone"]);
    expect(second.unlockedFields).toEqual(["email", "phone"]);

    const secondLedger = fs.docs.get("orgs/org1/credit_ledger/fields-key-0002")?.data as Record<string, unknown>;
    expect(secondLedger.credits).toBe(3);
    expect(secondLedger.fields).toEqual(["phone"]);
    expect(secondLedger.commissionUnits).toBe(60);

    const secondCommission = commissionTxs().find((tx) => tx.creditsDeducted === 3);
    expect(secondCommission?.partnerEarningsUnits).toBe(60);
    expect(secondCommission?.status).toBe("approved");

    // Total commission is 40 + 60 = 100 units, not 140.
    wallet = fs.docs.get("partners/partner1/wallet/current")?.data as Record<string, unknown>;
    expect(wallet.approvedUnits).toBe(100);
    expect(wallet.pendingUnits).toBe(0);

    const commissionLedger = partnerLedgerEntries().filter((e) => e.type === "contributor_commission");
    expect(commissionLedger).toHaveLength(2);
    expect(commissionLedger.map((e) => e.fields)).toEqual([["email"], ["phone"]]);
    expect(commissionLedger.map((e) => e.partnerEarningsUnits)).toEqual([40, 60]);
    expect(commissionLedger.every((e) => e.status === "approved")).toBe(true);

    // Replaying already-unlocked fields with a new key is free and pays no commission.
    const third = await unlockProspectFields(env, c, "p1", ["phone"], "fields-key-0003");
    expect(third.alreadyUnlocked).toBe(true);
    expect(third.charged).toBe(0);
    wallet = fs.docs.get("partners/partner1/wallet/current")?.data as Record<string, unknown>;
    expect(wallet.approvedUnits).toBe(100);
    expect(commissionTxs()).toHaveLength(2);
  });
});
