import { Hono } from "hono";
import type { AppEnv } from "../lib/types";
import { getConfig, publicConfig } from "../lib/config";
import { cacheAside, PUBLIC_CONFIG_CACHE_KEY } from "../lib/cache";

const app = new Hono<AppEnv>();

app.get("/health", (c) =>
  c.json({
    status: "ok",
    service: "vbase-api",
    version: "1.0.0",
    time: new Date().toISOString(),
  })
);

// Public marketing data: pricing packages, unlock cost, legal content, support
// contact and announcements. Contains no customer data and no limits/secrets.
app.get("/public/config", async (c) => {
  // Public, non-sensitive marketing configuration. Cached for 30 seconds.
  const config = await cacheAside(PUBLIC_CONFIG_CACHE_KEY, 30_000, () => getConfig(c.env));
  return c.json({ config: publicConfig(config) });
});

export default app;
