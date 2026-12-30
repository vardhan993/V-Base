import { Hono } from "hono";
import { cors } from "hono/cors";
import type { AppEnv } from "./lib/types";
import { ApiError, errorBody } from "./lib/http";
import { FsError } from "./lib/firebase";
import { requireCaller } from "./lib/auth";
import publicRoutes from "./routes/public";
import authRoutes from "./routes/auth";
import orgRoutes from "./routes/orgs";
import prospectRoutes from "./routes/prospects";
import creditRoutes from "./routes/credits";
import crmRoutes from "./routes/crm";
import crmToolsRoutes from "./routes/crm-tools";
import supportRoutes from "./routes/support";
import adminRoutes from "./routes/admin";
import adminReferralRoutes from "./routes/admin-referrals";
import adminCustomerReferralRoutes from "./routes/admin-customer-referrals";
import adminReferralFraudRoutes from "./routes/admin-referral-fraud";
import adminReferralPayoutsRoutes from "./routes/admin-referral-payouts";
import partnerRoutes from "./routes/partner";
import exportRoutes from "./routes/export";
import importRoutes from "./routes/import";
import enrichRoutes from "./routes/enrich";
import aiRoutes from "./routes/ai";
import verifyRoutes from "./routes/verify";
import apiKeyRoutes from "./routes/api-keys";
import mcpRoutes from "./routes/mcp";
import integrationRoutes from "./routes/integrations";
import { processDueWebhookDeliveries } from "./lib/webhooks";
import { processQueuedImportJobs } from "./lib/importEngine";
import { processMonthlyFreeGrants } from "./lib/freePlan";
import { configureCacheFromEnv } from "./lib/cache";

const app = new Hono<AppEnv>();

const PUBLIC_PATHS = new Set(["/api/v1/health", "/api/v1/public/config"]);

function allowedOrigins(env: AppEnv["Bindings"]): string[] {
  const configured = (env.ALLOWED_ORIGINS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  // Local development defaults only apply outside production.
  const local = env.ENVIRONMENT === "production" ? [] : ["http://localhost:5174", "http://localhost:5173", "http://127.0.0.1:5174"];
  return [...new Set([...configured, ...local])];
}

app.use("*", async (c, next) => {
  configureCacheFromEnv(c.env);
  await next();
  c.header("X-Content-Type-Options", "nosniff");
  c.header("X-Frame-Options", "DENY");
  c.header("Referrer-Policy", "no-referrer");
  c.header("Cache-Control", "no-store");
});

app.use("/api/v1/*", async (c, next) => {
  const origins = allowedOrigins(c.env);
  const origin = c.req.header("Origin") || "";
  const allowAll = origins.includes("*");
  return cors({
    origin: allowAll ? "*" : origins.includes(origin) ? origin : origins[0] || "",
    allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowHeaders: ["Authorization", "Content-Type", "Idempotency-Key", "X-Support-Org", "X-Request-Id"],
    exposeHeaders: ["Content-Disposition", "X-Request-Id"],
    maxAge: 600,
  })(c, next);
});

// Authentication and workspace resolution for every protected endpoint.
app.use("/api/v1/*", async (c, next) => {
  if (c.req.method === "OPTIONS" || PUBLIC_PATHS.has(c.req.path)) return next();
  await requireCaller(c);
  return next();
});

app.get("/", (c) => c.json({ name: "V-Base API", version: "1.0.0", health: "/api/v1/health" }));
app.route("/api/v1", publicRoutes);
app.route("/api/v1", authRoutes);
app.route("/api/v1", orgRoutes);
app.route("/api/v1", prospectRoutes);
app.route("/api/v1", creditRoutes);
app.route("/api/v1", crmToolsRoutes);
app.route("/api/v1", crmRoutes);
app.route("/api/v1", supportRoutes);
app.route("/api/v1", adminRoutes);
app.route("/api/v1", adminReferralRoutes);
app.route("/api/v1", adminCustomerReferralRoutes);
app.route("/api/v1", adminReferralFraudRoutes);
app.route("/api/v1", adminReferralPayoutsRoutes);
app.route("/api/v1", partnerRoutes);
app.route("/api/v1", exportRoutes);
app.route("/api/v1", importRoutes);
app.route("/api/v1", enrichRoutes);
app.route("/api/v1", aiRoutes);
app.route("/api/v1", verifyRoutes);
app.route("/api/v1", apiKeyRoutes);
app.route("/api/v1", mcpRoutes);
app.route("/api/v1", integrationRoutes);

app.notFound((c) => c.json(errorBody("NOT_FOUND", "Endpoint not found."), 404));

app.onError((err, c) => {
  if (err instanceof ApiError) {
    const details = err.details as { retryAfter?: number } | undefined;
    if (err.status === 429 && details?.retryAfter) {
      c.header("Retry-After", String(details.retryAfter));
    }
    return c.json(errorBody(err.code, err.message, err.details), err.status as 400);
  }
  if (err instanceof FsError) {
    console.error("firestore_error", { status: err.status, code: err.code });
    if (err.status === 404) return c.json(errorBody("NOT_FOUND", "Record not found."), 404);
    return c.json(errorBody("STORAGE_ERROR", "The data service is temporarily unavailable. Try again."), 503);
  }
  const message = err instanceof Error ? err.message : "Unknown error";
  if (message.toLowerCase().includes("zod") || (err as { name?: string })?.name === "ZodError") {
    return c.json(errorBody("VALIDATION_ERROR", "Some fields are invalid."), 400);
  }
  console.error("unhandled_error", { message });
  return c.json(errorBody("INTERNAL", "Something went wrong. Try again."), 500);
});

export default {
  fetch: app.fetch,
  async scheduled(_controller: ScheduledController, env: AppEnv["Bindings"], ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(
      processDueWebhookDeliveries(env).catch((err) => {
        console.error("webhook_retry_sweep_failed", { message: err instanceof Error ? err.message : String(err) });
      })
    );
    ctx.waitUntil(
      processQueuedImportJobs(env).catch((err) => {
        console.error("import_queue_sweep_failed", { message: err instanceof Error ? err.message : String(err) });
      })
    );
    ctx.waitUntil(
      processMonthlyFreeGrants(env).catch((err) => {
        console.error("free_plan_grant_sweep_failed", { message: err instanceof Error ? err.message : String(err) });
      })
    );
  },
};
