// Lightweight cache abstraction. The default driver is an isolate-local
// memory cache. A Redis-compatible driver can be added later without changing
// callers. Cache only non-sensitive, non-authoritative data.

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

export const defaultCache = new MemoryCacheDriver();

export async function cacheAside<T>(
  key: string,
  ttlMs: number,
  loader: () => Promise<T>,
  driver: CacheDriver = defaultCache
): Promise<T> {
  const cached = await driver.get<T>(key);
  if (cached !== undefined) return cached;
  const value = await loader();
  if (value !== undefined && value !== null) {
    await driver.set(key, value, ttlMs);
  }
  return value;
}

export async function invalidateOrgCache(orgId: string, driver: CacheDriver = defaultCache): Promise<void> {
  await driver.clear(`vbase:org:${encodeURIComponent(orgId)}:`);
}

export const PUBLIC_CONFIG_CACHE_KEY = cacheKey(["public", "config"], { namespace: "public", version: "v1" });

export async function invalidatePublicConfigCache(driver: CacheDriver = defaultCache): Promise<void> {
  await driver.delete(PUBLIC_CONFIG_CACHE_KEY);
}
