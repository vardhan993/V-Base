import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env";
import { adjustCredits, reverseLedgerEntry } from "../src/lib/credits";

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
  const evalFilter = (data: Record<string, unknown>, f: any): boolean => {
    if (!f) return true;
    if (f.compositeFilter) {
      const op = f.compositeFilter.op;
      const filters = f.compositeFilter.filters || [];
      if (op === "AND") return filters.every((x: any) => evalFilter(data, x));
      if (op === "OR") return filters.some((x: any) => evalFilter(data, x));
      return true;
    }
    if (f.fieldFilter) {
      const ff = f.fieldFilter;
      const val = data[ff.field.fieldPath];
      const target = ff.value?.stringValue ?? ff.value?.integerValue ?? ff.value?.booleanValue ?? ff.value?.doubleValue;
      switch (ff.op) {
        case "EQUAL": return String(val) === String(target);
        case "GREATER_THAN_OR_EQUAL": return Number(val) >= Number(target);
        default: return true;
      }
    }
    return true;
  };
  return {
    ...actual,
    getDoc: vi.fn(async (_env: unknown, path: string) => asDoc(path)),
    getDocs: vi.fn(async (_env: unknown, paths: string[]) => paths.map((p) => asDoc(p))),
    runQuery: vi.fn(async (_env: unknown, q: any, parent?: string) => {
      const collectionId = q?.from?.[0]?.collectionId;
      const base = parent ? `${parent}/` : "";
      const out: any[] = [];
      for (const [p, d] of fs.docs.entries()) {
        if (!p.startsWith(base + collectionId + "/") && p !== base + collectionId) continue;
        // ensure direct child
        const rest = p.slice(base.length);
        if (!rest.startsWith(collectionId + "/")) continue;
        if (rest.slice(collectionId.length + 1).includes("/")) continue;
        if (evalFilter(d.data, q.where)) {
          out.push({ id: rest.slice(collectionId.length + 1), data: { ...d.data } });
        }
      }
      return out.slice(0, q.limit || 100);
    }),
    commit: vi.fn(async (_env: unknown, writes: Array<Record<string, any>>) => {
      const staged: Array<{ path: string; data: Record<string, unknown>; delete?: boolean }> = [];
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
        if (write.delete) {
          const path = pathFromName(write.delete);
          staged.push({ path, data: {}, delete: true });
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
        if (write.create) {
          const path = pathFromName(write.create.name);
          const existing = fs.docs.get(path);
          const pre = write.currentDocument;
          if (pre?.exists === false && existing) throw new actual.FsError(409, "ALREADY_EXISTS", "Document already exists.");
          if (pre?.exists === true && !existing) throw new actual.FsError(404, "NOT_FOUND", "Document does not exist.");
          if (pre?.updateTime && existing?.updateTime !== pre.updateTime) throw new actual.FsError(409, "ABORTED", "Document changed.");
          const incoming = actual.fromFsFields(write.create.fields);
          staged.push({ path, data: incoming });
        }
      }
      for (const item of staged) {
        if (item.delete) fs.docs.delete(item.path);
        else if (Object.keys(item.data).length === 0) fs.docs.delete(item.path);
        else fs.docs.set(item.path, { data: item.data, updateTime: fs.nextTime() });
      }
    }),
  };
});

import { hashKey } from "../src/lib/prospects";

const env = {
  FIREBASE_PROJECT_ID: "test-project",
  FIREBASE_SERVICE_ACCOUNT: "",
  ENVIRONMENT: "test",
} as unknown as Env;

function makeOrg(overrides: Record<string, unknown> = {}) {
  return {
    name: "Test Org",
    ownerId: "owner1",
    status: "active",
    planId: "free",
    creditBalance: 100,
    seatLimit: 2,
    exportAllowed: false,
    bulkUnlockAllowed: false,
    settings: {},
    usage: { day: "2026-01-01", searches: 0, unlocks: 0, exports: 0 },
    referredByPartnerId: "partner1",
    referralAttributedAt: new Date(Date.now() - 30 * 86400_000).toISOString(),
    referralRenewalCount: 0,
    referralStatus: "registered",
    createdAt: "t0",
    updatedAt: "t0",
    ...overrides,
  };
}

beforeEach(() => {
  fs.docs.clear();
  fs.docs.set("settings/platform", {
    data: {
      referral: {
        enabled: true,
        customerReferralEnabled: true,
        customerReferralRateBps: 1000,
        customerReferralEligibilityDays: 365,
        customerReferralApprovalRequired: false,
        customerReferralRecurringEnabled: true,
        customerReferralRecurringDurationMonths: 12,
        customerReferralMaxRenewals: 5,
        creditToInrPaise: 1000,
      },
    },
    updateTime: "t0",
  });
  fs.docs.set("orgs/org1", { data: makeOrg(), updateTime: "t0" });
  fs.docs.set("orgs/org1/wallet/current", { data: { balance: 100, purchased: 0, consumed: 0, promotional: 0, granted: 0, updatedAt: "t0" }, updateTime: "t0" });
  fs.docs.set("partners/partner1", {
    data: { id: "partner1", uid: "partner-uid", email: "p@x.com", name: "Partner", partnerCode: "P1", status: "active", tier: "starter", appliedAt: "t0", updatedAt: "t0" },
    updateTime: "t0",
  });
  fs.docs.set("partners/partner1/wallet/current", {
    data: { balance: 0, pendingUnits: 0, approvedUnits: 0, lifetimeUnits: 0, reversedUnits: 0, reservedUnits: 0, updatedAt: "t0" },
    updateTime: "t0",
  });
});

describe("customer referral purchase reversal", () => {
  it("reverses a purchase commission on refund", async () => {
    const outcome = await adjustCredits(env, { uid: "owner1", email: "owner@example.com" }, {
      orgId: "org1",
      action: "purchase",
      credits: 10,
      reason: "manual purchase",
      paymentReference: "PAY-1",
      verifiedPayment: true,
      amountPaid: 100,
      purchaseType: "credit",
    });
    const ledgerId = outcome.ledgerId;
    // commission created
    const commId = `crc_${hashKey("org1|PAY-1")}`;
    const commDoc = fs.docs.get(`partners/partner1/ledger/${commId}`);
    expect(commDoc).toBeTruthy();
    const walletAfter = fs.docs.get("partners/partner1/wallet/current")?.data as any;
    const units = Number(commDoc?.data.commissionUnits);
    expect(walletAfter.approvedUnits).toBe(units);

    const orgAfter = fs.docs.get("orgs/org1")?.data as any;
    expect(orgAfter.referralStatus).toBe("paid");

    const rev = await reverseLedgerEntry(env, { uid: "owner1", email: "owner@example.com" }, "org1", ledgerId, "refund requested");
    expect(rev.commissionReversedUnits).toBe(units);
    const walletRev = fs.docs.get("partners/partner1/wallet/current")?.data as any;
    expect(walletRev.approvedUnits).toBe(0);
    expect(walletRev.reversedUnits).toBe(units);
    const orgRev = fs.docs.get("orgs/org1")?.data as any;
    expect(orgRev.referralStatus).toBe("refunded");
    // reversal ledger entry created
    const revDoc = fs.docs.get(`partners/partner1/ledger/rev_${commId}`);
    expect(revDoc).toBeTruthy();
  });

  it("rejects duplicate reversal", async () => {
    const outcome = await adjustCredits(env, { uid: "owner1", email: "owner@example.com" }, {
      orgId: "org1",
      action: "purchase",
      credits: 10,
      reason: "manual purchase",
      paymentReference: "PAY-2",
      verifiedPayment: true,
      amountPaid: 100,
      purchaseType: "credit",
    });
    await reverseLedgerEntry(env, { uid: "owner1", email: "owner@example.com" }, "org1", outcome.ledgerId, "refund");
    await expect(
      reverseLedgerEntry(env, { uid: "owner1", email: "owner@example.com" }, "org1", outcome.ledgerId, "refund again")
    ).rejects.toThrow(/already reversed/i);
  });

  it("blocks reversal when commission funds are locked", async () => {
    const outcome = await adjustCredits(env, { uid: "owner1", email: "owner@example.com" }, {
      orgId: "org1",
      action: "purchase",
      credits: 10,
      reason: "manual purchase",
      paymentReference: "PAY-3",
      verifiedPayment: true,
      amountPaid: 100,
      purchaseType: "credit",
    });
    // lock funds by reserving them
    const w = fs.docs.get("partners/partner1/wallet/current")!;
    (w.data as any).reservedUnits = (w.data as any).approvedUnits;
    fs.docs.set("partners/partner1/wallet/current", { data: { ...w.data }, updateTime: "t999" });
    await expect(
      reverseLedgerEntry(env, { uid: "owner1", email: "owner@example.com" }, "org1", outcome.ledgerId, "refund")
    ).rejects.toThrow(/reserved/i);
  });

  it("reverses a recurring renewal commission", async () => {
    const outcome = await adjustCredits(env, { uid: "owner1", email: "owner@example.com" }, {
      orgId: "org1",
      action: "purchase",
      credits: 10,
      reason: "renewal",
      paymentReference: "PAY-4",
      verifiedPayment: true,
      amountPaid: 100,
      purchaseType: "renewal_monthly",
    });
    const commId = `crc_${hashKey("org1|PAY-4")}`;
    const commDoc = fs.docs.get(`partners/partner1/ledger/${commId}`);
    expect(commDoc).toBeTruthy();
    const orgAfter = fs.docs.get("orgs/org1")?.data as any;
    expect(orgAfter.referralStatus).toBe("active_subscription");
    expect(orgAfter.referralRenewalCount).toBe(1);

    const rev = await reverseLedgerEntry(env, { uid: "owner1", email: "owner@example.com" }, "org1", outcome.ledgerId, "refund renewal");
    expect(rev.commissionReversedUnits).toBeGreaterThan(0);
    const orgRev = fs.docs.get("orgs/org1")?.data as any;
    expect(orgRev.referralRenewalCount).toBe(0);
    expect(orgRev.referralStatus).toBe("cancelled");
  });
});