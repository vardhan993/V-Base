import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env";

const state = vi.hoisted(() => ({
  getDoc: vi.fn(async () => null),
  commit: vi.fn(async () => undefined),
  collect: vi.fn(async (_env: unknown, _path: string) => [] as Array<Record<string, any>>),
  requireAdmin: vi.fn(async () => ({ uid: "admin-1", email: "admin@example.com" })),
  requireOrg: vi.fn(async () => ({ uid: "user-1", email: "user@example.com", orgId: "org-1", org: { name: "Org" }, role: "owner", emailVerified: true })),
}));

vi.mock("../src/lib/firebase", async () => {
  const actual = await vi.importActual<typeof import("../src/lib/firebase")>("../src/lib/firebase");
  return { ...actual, getDoc: state.getDoc, commit: state.commit };
});

vi.mock("../src/lib/admin-auth", async () => {
  const actual = await vi.importActual<typeof import("../src/lib/admin-auth")>("../src/lib/admin-auth");
  return { ...actual, requireAdmin: state.requireAdmin };
});

vi.mock("../src/lib/auth", async () => {
  const actual = await vi.importActual<typeof import("../src/lib/auth")>("../src/lib/auth");
  return { ...actual, requireOrg: state.requireOrg };
});

vi.mock("../src/lib/referral", async () => {
  const actual = await vi.importActual<typeof import("../src/lib/referral")>("../src/lib/referral");
  return { ...actual, collectCollection: state.collect, writePlatformAudit: vi.fn(async () => undefined) };
});

import publicRoutes from "../src/routes/public";
import fraudRoutes from "../src/routes/admin-referral-fraud";
import verifyRoutes from "../src/routes/verify";
import { defaultCache, PUBLIC_CONFIG_CACHE_KEY } from "../src/lib/cache";
import { resetCircuitBreakers } from "../src/lib/circuitBreaker";

const env = { FIREBASE_PROJECT_ID: "test-project", FIREBASE_SERVICE_ACCOUNT: "" } as Env;

describe("route usage of resilience helpers", () => {
  beforeEach(() => {
    state.getDoc.mockClear();
    state.commit.mockClear();
    state.collect.mockClear();
    defaultCache.clear();
    resetCircuitBreakers();
  });

  it("caches public config so repeated requests do not re-read Firestore", async () => {
    state.getDoc.mockResolvedValue(null);
    const first = await publicRoutes.request("/public/config", {}, env as any);
    const second = await publicRoutes.request("/public/config", {}, env as any);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(state.getDoc).toHaveBeenCalledTimes(1);
    expect(await defaultCache.get(PUBLIC_CONFIG_CACHE_KEY)).toBeDefined();
  });

  it("paginates admin fraud alerts with cursor metadata", async () => {
    const partners = [{ id: "p1", uid: "u1", email: "p@example.com", name: "Partner One" }];
    const orgs = [
      { id: "o1", referredByPartnerId: "p1", ownerId: "u1", ownerEmail: "p@example.com" },
      { id: "o2", referredByPartnerId: "p1", ownerId: "u2", ownerEmail: "p@example.com" },
    ];
    state.collect.mockImplementation(async (_env: unknown, path: string) => {
      if (path === "orgs") return orgs;
      if (path === "partners") return partners;
      return [];
    });
    state.getDoc.mockResolvedValue(null);

    const res1 = await fraudRoutes.request("/admin/referrals/fraud-alerts?pageSize=1", {}, env as any);
    const body1 = (await res1.json()) as any;
    expect(res1.status).toBe(200);
    expect(body1.alerts).toHaveLength(1);
    expect(body1.total).toBe(2);
    expect(body1.hasMore).toBe(true);
    expect(body1.pageSize).toBe(1);
    expect(body1.nextCursor).toBeTruthy();

    const res2 = await fraudRoutes.request(
      `/admin/referrals/fraud-alerts?pageSize=1&cursor=${encodeURIComponent(body1.nextCursor)}`,
      {},
      env as any
    );
    const body2 = (await res2.json()) as any;
    expect(body2.alerts).toHaveLength(1);
    expect(body2.alerts[0].id).not.toBe(body1.alerts[0].id);
    expect(body2.hasMore).toBe(false);
  });

  it("opens the DNS circuit breaker through the verify email route", async () => {
    const fetchMock = vi.fn(async () => {
      throw new Error("network down");
    });
    vi.stubGlobal("fetch", fetchMock);

    for (let i = 0; i < 4; i++) {
      const res = await verifyRoutes.request(
        "/verify/email",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email: "person@example.com" }),
        },
        env as any
      );
      expect(res.status).toBe(200);
    }

    // Threshold is 3 failures; the 4th call is stopped by the open circuit.
    expect(fetchMock).toHaveBeenCalledTimes(3);
    vi.unstubAllGlobals();
  });
});
