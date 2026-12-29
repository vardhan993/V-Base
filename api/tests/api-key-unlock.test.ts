import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env";
import type { Caller } from "../src/lib/types";
import { buildProspectDocs } from "../src/lib/prospects";
import { DEFAULT_CONFIG } from "../src/lib/config";

const fs = vi.hoisted(() => {
  const docs = new Map<string, { data: Record<string, unknown>; updateTime: string }>();
  let clock = 0;
  return {
    docs,
    commits: 0,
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
      fs.commits += 1;
      const staged: Array<{ path: string; data: Record<string, unknown> }> = [];
      for (const write of writes) {
        if (write.delete) {
          staged.push({ path: pathFromName(write.delete), data: {} });
          continue;
        }
        if (write.transform) {
          const path = pathFromName(write.transform.document);
          const current = fs.docs.get(path)?.data || {};
          const next = { ...current };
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
          if (pre?.exists === false && existing) {
            throw new actual.FsError(409, "ALREADY_EXISTS", "Document already exists.");
          }
          if (pre?.exists === true && !existing) {
            throw new actual.FsError(404, "NOT_FOUND", "Document does not exist.");
          }
          if (pre?.updateTime && existing?.updateTime !== pre.updateTime) {
            throw new actual.FsError(409, "ABORTED", "Document changed.");
          }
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

import { unlockProspect } from "../src/lib/credits";
import { requirePermission } from "../src/lib/access";
import { apiKeyAllows } from "../src/lib/apikey";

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

function apiKeyCaller(scopes: string[]): Caller {
  return {
    uid: "api-key-user",
    email: "key@example.com",
    emailVerified: true,
    user: { uid: "api-key-user", email: "key@example.com", name: "API key", orgId: "org1", status: "active", createdAt: "", updatedAt: "" },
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
    role: scopes.includes("crm.write") || scopes.includes("unlock") ? "manager" : "viewer",
    isPlatformAdmin: false,
    isPlatformOwner: false,
    platformRole: null,
    unlimitedCredits: false,
    supportAccess: false,
    apiKeyId: "key1",
    apiKeyScopes: scopes,
  };
}

beforeEach(() => {
  fs.docs.clear();
  fs.commits = 0;
  fs.docs.set("prospects/p1", {
    data: { ...built.publicDoc, active: true, category: "default" },
    updateTime: "t0",
  });
  fs.docs.set("prospect_private/p1", { data: { ...built.privateDoc }, updateTime: "t0" });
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

describe("API key with only the unlock scope", () => {
  it("allows the unlock permission and blocks other permissions", () => {
    expect(apiKeyAllows(["unlock"], "prospect.unlock")).toBe(true);
    expect(apiKeyAllows(["unlock"], "prospect.search")).toBe(false);
    expect(apiKeyAllows(["unlock"], "crm.write")).toBe(false);
    const caller = apiKeyCaller(["unlock"]);
    expect(() => requirePermission(caller, "prospect.unlock")).not.toThrow();
    expect(() => requirePermission(caller, "crm.write")).toThrow();
  });

  it("charges the first unlock once and keeps the replay free", async () => {
    const caller = apiKeyCaller(["unlock"]);
    const key = "unlock-replay-0001";

    const first = await unlockProspect(env, caller, "p1", key);
    expect(first.alreadyUnlocked).toBe(false);
    expect(first.charged).toBe(DEFAULT_CONFIG.unlockCost);
    expect(first.balance).toBe(50 - first.charged);

    const ledgerAfterFirst = [...fs.docs.keys()].filter((p) => p.startsWith("orgs/org1/credit_ledger/"));
    expect(ledgerAfterFirst).toEqual([`orgs/org1/credit_ledger/${key}`]);

    const replay = await unlockProspect(env, caller, "p1", key);
    expect(replay.alreadyUnlocked).toBe(true);
    expect(replay.charged).toBe(0);
    expect(replay.balance).toBe(first.balance);

    // A fresh key for the same already-unlocked prospect is also free.
    const again = await unlockProspect(env, caller, "p1", "unlock-fresh-0002");
    expect(again.alreadyUnlocked).toBe(true);
    expect(again.charged).toBe(0);
    expect(again.balance).toBe(first.balance);

    const ledgerAfterReplay = [...fs.docs.keys()].filter((p) => p.startsWith("orgs/org1/credit_ledger/"));
    expect(ledgerAfterReplay).toEqual(ledgerAfterFirst);
    expect(fs.docs.get("orgs/org1/wallet/current")?.data.balance).toBe(first.balance);
  });
});
