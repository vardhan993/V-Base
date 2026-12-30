# Cache driver configuration

The API uses a cache abstraction in `src/lib/cache.ts`.

Callers use:

- `cacheAside(key, ttlMs, loader)`
- `invalidateOrgCache(orgId)`
- `invalidatePublicConfigCache()`

No caller needs to change when the driver changes.

## Default: in-memory cache

Without Redis settings, the API uses `MemoryCacheDriver`.

This is safe and needs no extra service. It is local to each Worker isolate, so it is not shared between locations.

## Optional: Redis-compatible REST cache

The API includes `RedisRestCacheDriver`. It works with a Redis REST endpoint such as Upstash Redis REST.

Enable it with environment variables:

| Variable | Type | Use |
| --- | --- | --- |
| `REDIS_REST_URL` | Worker variable | Base URL of the Redis REST endpoint |
| `REDIS_REST_TOKEN` | Worker secret | Bearer token for the REST endpoint |
| `REDIS_KEY_PREFIX` | Optional Worker variable | Key prefix. Default: `vbase:` |

Set the URL and optional prefix in `wrangler.jsonc`:

```jsonc
"vars": {
  "REDIS_REST_URL": "https://your-redis-rest-endpoint",
  "REDIS_KEY_PREFIX": "vbase:"
}
```

Set the token as a secret. Never put it in `wrangler.jsonc` or git:

```bash
cd api
npx wrangler secret put REDIS_REST_TOKEN
```

Then redeploy:

```bash
npm run deploy
```

At request time, `configureCacheFromEnv(c.env)` selects the Redis driver when both `REDIS_REST_URL` and `REDIS_REST_TOKEN` are present. If either is missing, it keeps the in-memory driver.

## Fallback behavior

If the Redis endpoint fails or times out, the Redis driver falls back to the in-memory driver for that operation. Core requests keep working.

## What to cache

Cache only non-sensitive, non-authoritative data:

- Public configuration and pricing.
- Reference data.
- Repeated non-sensitive summaries.

Do not cache as the source of truth:

- Wallet balances.
- Payment status.
- Commission ledgers.
- Auth tokens or secrets.
- Protected contact details before authorisation.

## Invalidation

- `invalidatePublicConfigCache()` is called after admin config and package changes.
- `invalidateOrgCache(orgId)` clears keys for one organisation.
- Keys include a version segment so a format change can use a new version.

## Cost note

Redis is optional. No paid service is enabled by this code. Configure a Redis provider only after approval.
