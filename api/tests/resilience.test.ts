import { describe, it, expect, vi } from "vitest";
import { MemoryCacheDriver, RedisRestCacheDriver, cacheKey, cacheAside, invalidateOrgCache, configureCacheFromEnv, setCacheDriver, defaultCache, getCacheDriver } from "../src/lib/cache";
import { CircuitBreaker } from "../src/lib/circuitBreaker";
import { paginateByField, encodeCursor, decodeCursor, parsePageParams } from "../src/lib/pagination";
import { withTimeout, retryWithBackoff } from "../src/lib/timeout";

describe("cache abstraction", () => {
  it("stores and returns cached values", async () => {
    const cache = new MemoryCacheDriver();
    const key = cacheKey(["org-1", "dashboard"], { namespace: "org", version: "v1" });
    await cache.set(key, { ok: true }, 1000);
    expect(await cache.get(key)).toEqual({ ok: true });
  });

  it("returns undefined after ttl expiry", async () => {
    const cache = new MemoryCacheDriver();
    await cache.set("k", "v", 1);
    await new Promise((r) => setTimeout(r, 5));
    expect(await cache.get("k")).toBeUndefined();
  });

  it("cacheAside loads once and hits cache later", async () => {
    const cache = new MemoryCacheDriver();
    let calls = 0;
    const loader = async () => {
      calls += 1;
      return "value";
    };
    expect(await cacheAside("k", 1000, loader, cache)).toBe("value");
    expect(await cacheAside("k", 1000, loader, cache)).toBe("value");
    expect(calls).toBe(1);
  });

  it("invalidates org namespace only", async () => {
    const cache = new MemoryCacheDriver();
    await cache.set(cacheKey(["org-1", "a"], { namespace: "org" }), "one", 1000);
    await cache.set(cacheKey(["org-2", "a"], { namespace: "org" }), "two", 1000);
    await invalidateOrgCache("org-1", cache);
    expect(await cache.get(cacheKey(["org-1", "a"], { namespace: "org" }))).toBeUndefined();
    expect(await cache.get(cacheKey(["org-2", "a"], { namespace: "org" }))).toBe("two");
  });
});

describe("circuit breaker", () => {
  it("opens after failures and recovers after window", async () => {
    const b = new CircuitBreaker("test", { failureThreshold: 2, recoveryMs: 10 });
    const fail = async () => {
      throw new Error("down");
    };
    await expect(b.execute(fail)).rejects.toThrow("down");
    await expect(b.execute(fail)).rejects.toThrow("down");
    expect(b.getState()).toBe("open");
    expect(b.canExecute()).toBe(false);
    await new Promise((r) => setTimeout(r, 15));
    expect(b.getState()).toBe("half_open");
    b.recordSuccess();
    expect(b.getState()).toBe("closed");
  });
});

describe("pagination", () => {
  it("encodes and decodes cursors", () => {
    const c = encodeCursor({ v: "abc" });
    expect(decodeCursor(c)).toEqual({ v: "abc" });
  });

  it("parses page size with max and default", () => {
    expect(parsePageParams(new URLSearchParams("pageSize=500")).pageSize).toBe(100);
    expect(parsePageParams(new URLSearchParams("")).pageSize).toBe(25);
  });

  it("slices rows by cursor", () => {
    const rows = Array.from({ length: 5 }, (_, i) => ({ id: `r${i}` }));
    const first = paginateByField(rows, { pageSize: 2 }, "id");
    expect(first.items.map((r) => r.id)).toEqual(["r0", "r1"]);
    expect(first.hasMore).toBe(true);
    const second = paginateByField(rows, { pageSize: 2, cursor: first.nextCursor }, "id");
    expect(second.items.map((r) => r.id)).toEqual(["r2", "r3"]);
  });
});

describe("timeouts and retries", () => {
  it("rejects when timeout wins", async () => {
    const slow = new Promise((resolve) => setTimeout(resolve, 50));
    await expect(withTimeout(slow, 5)).rejects.toThrow("timed out");
  });

  it("retries until success", async () => {
    let attempts = 0;
    const fn = vi.fn(async () => {
      attempts += 1;
      if (attempts < 3) throw new Error("retry");
      return "ok";
    });
    expect(await retryWithBackoff(fn, { attempts: 3, baseMs: 1 })).toBe("ok");
    expect(attempts).toBe(3);
  });
});

describe("Redis-compatible cache driver", () => {
  it("uses Redis REST commands and falls back to memory on failure", async () => {
    const calls: string[] = [];
    const fetchMock = vi.fn(async (input: any, init?: any) => {
      const url = String(input);
      calls.push(url);
      expect(init?.headers?.Authorization).toBe("Bearer secret-token");
      if (decodeURIComponent(url).includes("/get/vbase:bad")) throw new Error("redis down");
      if (url.includes("/get/")) return new Response(JSON.stringify({ result: JSON.stringify("value") }), { status: 200 });
      if (url.includes("/set/")) return new Response(JSON.stringify({ result: "OK" }), { status: 200 });
      if (url.includes("/keys/")) return new Response(JSON.stringify({ result: ["vbase:k1", "vbase:k2"] }), { status: 200 });
      if (url.includes("/del/")) return new Response(JSON.stringify({ result: 1 }), { status: 200 });
      return new Response("not found", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const fallback = new MemoryCacheDriver();
    const driver = new RedisRestCacheDriver({ restUrl: "https://redis.example", token: "secret-token", fallback });

    expect(await driver.get("k1")).toBe("value");
    await driver.set("k1", { a: 1 }, 5000);
    await driver.clear("k");
    expect(calls.some((u) => u.includes("redis.example/set/vbase%3Ak1?EX=5"))).toBe(true);
    expect(calls.some((u) => u.includes("redis.example/keys/vbase%3Ak*"))).toBe(true);

    await fallback.set("bad", "cached", 1000);
    expect(await driver.get("bad")).toBe("cached");
    vi.unstubAllGlobals();
  });

  it("selects Redis only when URL and token are configured", () => {
    setCacheDriver(defaultCache);
    const memory = configureCacheFromEnv({});
    expect(memory).toBe(defaultCache);
    const redis = configureCacheFromEnv({ REDIS_REST_URL: "https://redis.example", REDIS_REST_TOKEN: "token" });
    expect(redis).toBeInstanceOf(RedisRestCacheDriver);
    expect(getCacheDriver()).toBe(redis);
    setCacheDriver(defaultCache);
  });
});
