import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env";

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
    commit: vi.fn(async (_env: unknown, writes: Array<Record<string, any>>) => {
      for (const write of writes) {
        if (!write.update) continue;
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
        fs.docs.set(path, { data: { ...(existing?.data || {}), ...incoming }, updateTime: fs.nextTime() });
      }
    }),
  };
});

import { withIdempotency } from "../src/lib/idempotency";

const env = { FIREBASE_PROJECT_ID: "test-project", FIREBASE_SERVICE_ACCOUNT: "" } as Env;

describe("withIdempotency", () => {
  beforeEach(() => {
    fs.docs.clear();
  });

  it("runs the operation once and returns the stored result for a duplicate key", async () => {
    let calls = 0;
    const fn = async () => {
      calls += 1;
      return { ok: true, ledgerId: "led_1" };
    };
    const first = await withIdempotency(env, { scope: "admin:1:org:o1", operation: "credits.adjust", key: "key-1" }, fn);
    const second = await withIdempotency(env, { scope: "admin:1:org:o1", operation: "credits.adjust", key: "key-1" }, fn);
    expect(first).toEqual({ ok: true, ledgerId: "led_1" });
    expect(second).toEqual(first);
    expect(calls).toBe(1);
  });

  it("runs separate operations for different keys", async () => {
    let calls = 0;
    const fn = async () => {
      calls += 1;
      return { ok: true, n: calls };
    };
    await withIdempotency(env, { scope: "s", operation: "op", key: "k1" }, fn);
    await withIdempotency(env, { scope: "s", operation: "op", key: "k2" }, fn);
    expect(calls).toBe(2);
  });

  it("derives a stable key from the request when no header key is provided", async () => {
    let calls = 0;
    const fn = async () => {
      calls += 1;
      return { ok: true };
    };
    const opts = { scope: "s", operation: "op", request: { orgId: "o1", credits: 10 } };
    await withIdempotency(env, opts, fn);
    await withIdempotency(env, { scope: "s", operation: "op", request: { credits: 10, orgId: "o1" } }, fn);
    expect(calls).toBe(1);
  });

  it("allows a safe retry after a failure", async () => {
    let calls = 0;
    const fn = async () => {
      calls += 1;
      if (calls === 1) throw new Error("temporary");
      return { ok: true };
    };
    await expect(withIdempotency(env, { scope: "s", operation: "op", key: "retry" }, fn)).rejects.toThrow("temporary");
    await expect(withIdempotency(env, { scope: "s", operation: "op", key: "retry" }, fn)).resolves.toEqual({ ok: true });
    expect(calls).toBe(2);
  });

  it("rejects a duplicate while the first request is still processing", async () => {
    const key = "in-flight";
    let release: (v: any) => void = () => undefined;
    const fn = () => new Promise<any>((resolve) => { release = resolve; });
    const first = withIdempotency(env, { scope: "s", operation: "op", key }, fn);
    await new Promise((r) => setTimeout(r, 5));
    await expect(withIdempotency(env, { scope: "s", operation: "op", key }, fn)).rejects.toMatchObject({ code: "IDEMPOTENCY_IN_PROGRESS" });
    release({ ok: true });
    await expect(first).resolves.toEqual({ ok: true });
  });
});
