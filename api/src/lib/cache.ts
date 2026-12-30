// Cache abstraction. The default driver is an isolate-local memory cache.
// A Redis-compatible REST driver can be enabled with environment variables
// without changing any route or caller. Cache only non-sensitive,
// non-authoritative data.

import { fetchWithTimeout } from "./timeout";

export interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

export interface CacheDriver {
  get<T>(key: string): Promise<T | undefined>;
  set<T>(key: string, value: T, ttlMs: number): Promise<void>;
  delete(key: string): Promise<void>;
  clear(prefix?: string): Promise<void>;
}

export interface CacheOptions {
  namespace?: string;
  version?: string;
  ttlMs?: number;
}

export interface CacheEnv {
  REDIS_REST_URL?: string;
  REDIS_REST_TOKEN?: string;
  REDIS_KEY_PREFIX?: string;
}

export function cacheKey(parts: Array<string | number>, options: CacheOptions = {}): string {
  const ns = options.namespace || "default";
  const version = options.version || "v1";
  return `vbase:${ns}:${parts.map((p) => encodeURIComponent(String(p))).join(":")}:${version}`;
}

export class MemoryCacheDriver implements CacheDriver {
  private store = new Map<string, CacheEntry<unknown>>();
  private hits = 0;
  private misses = 0;

  async get<T>(key: string): Promise<T | undefined> {
    const entry = this.store.get(key);
    if (!entry) {
      this.misses += 1;
      return undefined;
    }
    if (entry.expiresAt <= Date.now()) {
      this.store.delete(key);
      this.misses += 1;
      return undefined;
    }
    this.hits += 1;
    return entry.value as T;
  }

  async set<T>(key: string, value: T, ttlMs: number): Promise<void> {
    this.store.set(key, { value, expiresAt: Date.now() + Math.max(1, ttlMs) });
  }

  async delete(key: string): Promise<void> {
    this.store.delete(key);
  }

  async clear(prefix?: string): Promise<void> {
    if (!prefix) {
      this.store.clear();
      return;
    }
    for (const key of this.store.keys()) {
      if (key.startsWith(prefix)) this.store.delete(key);
    }
  }

  stats() {
    return { hits: this.hits, misses: this.misses, size: this.store.size };
  }
}

export interface RedisDriverOptions {
  restUrl: string;
  token: string;
  keyPrefix?: string;
  timeoutMs?: number;
  fallback?: CacheDriver;
}

// Works with a Redis REST endpoint such as Upstash Redis REST. It never stores
// secrets in cache values; the token is sent only in the Authorization header.
export class RedisRestCacheDriver implements CacheDriver {
  private baseUrl: string;
  private token: string;
  private prefix: string;
  private timeoutMs: number;
  private fallback?: CacheDriver;

  constructor(opts: RedisDriverOptions) {
    this.baseUrl = opts.restUrl.replace(/\/+$/, "");
    this.token = opts.token;
    this.prefix = opts.keyPrefix || "vbase:";
    this.timeoutMs = opts.timeoutMs ?? 3000;
    this.fallback = opts.fallback;
  }

  private fullKey(key: string): string {
    return `${this.prefix}${key}`;
  }

  private headers(extra: Record<string, string> = {}): Record<string, string> {
    return { Authorization: `Bearer ${this.token}`, ...extra };
  }

  async get<T>(key: string): Promise<T | undefined> {
    try {
      const res = await fetchWithTimeout(`${this.baseUrl}/get/${encodeURIComponent(this.fullKey(key))}`, {
        headers: this.headers(),
      }, this.timeoutMs);
      if (!res.ok) throw new Error(`cache get ${res.status}`);
      const json = (await res.json()) as { result?: string | null };
      if (json.result === null || json.result === undefined) return undefined;
      return JSON.parse(json.result) as T;
    } catch {
      return this.fallback?.get<T>(key);
    }
  }

  async set<T>(key: string, value: T, ttlMs: number): Promise<void> {
    try {
      const ttlSeconds = Math.max(1, Math.ceil(ttlMs / 1000));
      const res = await fetchWithTimeout(`${this.baseUrl}/set/${encodeURIComponent(this.fullKey(key))}?EX=${ttlSeconds}`, {
        method: "POST",
        headers: this.headers({ "Content-Type": "text/plain" }),
        body: JSON.stringify(value),
      }, this.timeoutMs);
      if (!res.ok) throw new Error(`cache set ${res.status}`);
    } catch {
      await this.fallback?.set(key, value, ttlMs);
    }
  }

  async delete(key: string): Promise<void> {
    try {
      const res = await fetchWithTimeout(`${this.baseUrl}/del/${encodeURIComponent(this.fullKey(key))}`, {
        method: "POST",
        headers: this.headers(),
      }, this.timeoutMs);
      if (!res.ok) throw new Error(`cache del ${res.status}`);
    } catch {
      await this.fallback?.delete(key);
    }
  }

  async clear(prefix?: string): Promise<void> {
    try {
      const pattern = encodeURIComponent(`${this.prefix}${prefix || ""}*`);
      const res = await fetchWithTimeout(`${this.baseUrl}/keys/${pattern}`, { headers: this.headers() }, this.timeoutMs);
      if (!res.ok) throw new Error(`cache keys ${res.status}`);
      const json = (await res.json()) as { result?: string[] };
      for (const key of json.result || []) {
        await fetchWithTimeout(`${this.baseUrl}/del/${encodeURIComponent(key)}`, {
          method: "POST",
          headers: this.headers(),
        }, this.timeoutMs);
      }
    } catch {
      await this.fallback?.clear(prefix);
    }
  }
}

export const defaultCache = new MemoryCacheDriver();
let activeDriver: CacheDriver = defaultCache;
let configuredSignature = "";

export function getCacheDriver(): CacheDriver {
  return activeDriver;
}

export function setCacheDriver(driver: CacheDriver): void {
  activeDriver = driver;
}

// Selects Redis when both URL and token are configured; otherwise keeps the
// safe in-memory driver. Repeated calls with the same config are a no-op.
export function configureCacheFromEnv(env: CacheEnv): CacheDriver {
  const url = String(env.REDIS_REST_URL || "").trim();
  const token = String(env.REDIS_REST_TOKEN || "").trim();
  const prefix = String(env.REDIS_KEY_PREFIX || "vbase:").trim() || "vbase:";
  const signature = url && token ? `${url}|${prefix}` : "memory";
  if (signature !== configuredSignature) {
    configuredSignature = signature;
    activeDriver = url && token
      ? new RedisRestCacheDriver({ restUrl: url, token, keyPrefix: prefix, fallback: defaultCache })
      : defaultCache;
  }
  return activeDriver;
}

export async function cacheAside<T>(
  key: string,
  ttlMs: number,
  loader: () => Promise<T>,
  driver: CacheDriver = getCacheDriver()
): Promise<T> {
  const cached = await driver.get<T>(key);
  if (cached !== undefined) return cached;
  const value = await loader();
  if (value !== undefined && value !== null) {
    await driver.set(key, value, ttlMs);
  }
  return value;
}

export async function invalidateOrgCache(orgId: string, driver: CacheDriver = getCacheDriver()): Promise<void> {
  await driver.clear(`vbase:org:${encodeURIComponent(orgId)}:`);
}

export const PUBLIC_CONFIG_CACHE_KEY = cacheKey(["public", "config"], { namespace: "public", version: "v1" });

export async function invalidatePublicConfigCache(driver: CacheDriver = getCacheDriver()): Promise<void> {
  await driver.delete(PUBLIC_CONFIG_CACHE_KEY);
}
