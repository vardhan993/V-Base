import { Hono } from "hono";
import type { AppEnv } from "../lib/types";
import { getConfig, publicConfig } from "../lib/config";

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
  const config = await getConfig(c.env);
  return c.json({ config: publicConfig(config) });
});

export default app;
