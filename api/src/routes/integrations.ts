// Integration marketplace catalogue plus working signed outbound webhooks.
// Third-party connectors are listed honestly: they need credentials and are
// not advertised as active. Webhooks deliver real workspace events with signed
// payloads, retry logging and manual retry.

import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../lib/types";
import { ApiError, nowIso, randomId } from "../lib/http";
import { commit, createWrite, getDoc, listCollection, updateWrite } from "../lib/firebase";
import { requireOrg } from "../lib/auth";
import { rateLimit, requireWorkspaceAdmin, writeAudit } from "../lib/access";
import { fetchWithTimeout } from "../lib/timeout";
import { getCircuitBreaker } from "../lib/circuitBreaker";
import {
  MAX_WEBHOOK_ATTEMPTS,
  WEBHOOK_EVENTS,
  attemptWebhookDelivery,
  getWebhookConfig,
  signWebhookPayload,
} from "../lib/webhooks";

const app = new Hono<AppEnv>();

interface CatalogItem {
  id: string;
  name: string;
  category: string;
  description: string;
  status: "available" | "configurable" | "requires_credentials";
  requiredConfig: string[];
}

const CATALOG: CatalogItem[] = [
  { id: "webhook", name: "Webhooks", category: "Automation", description: "Send signed workspace events to your HTTPS endpoint with automatic retries and delivery logs.", status: "configurable", requiredConfig: ["HTTPS URL", "Signing secret"] },
  { id: "rest-api", name: "V-Base REST API", category: "API", description: "Call V-Base endpoints with a scoped API key from your own apps.", status: "available", requiredConfig: ["API key"] },
  { id: "mcp-server", name: "V-Base MCP Server", category: "AI providers", description: "Connect MCP-compatible AI clients to read-only prospect and CRM tools.", status: "available", requiredConfig: ["API key"] },
  { id: "hubspot", name: "HubSpot", category: "CRM", description: "Two-way CRM sync connector. Needs a HubSpot private app token and scopes.", status: "requires_credentials", requiredConfig: ["Private app token"] },
  { id: "salesforce", name: "Salesforce", category: "CRM", description: "CRM sync via Salesforce REST API. Needs a connected app or OAuth client.", status: "requires_credentials", requiredConfig: ["Connected app credentials"] },
  { id: "pipedrive", name: "Pipedrive", category: "CRM", description: "CRM sync connector. Needs a Pipedrive API token.", status: "requires_credentials", requiredConfig: ["API token"] },
  { id: "zoho", name: "Zoho CRM", category: "CRM", description: "CRM sync connector. Needs a Zoho OAuth client.", status: "requires_credentials", requiredConfig: ["OAuth client ID and secret"] },
  { id: "google-workspace", name: "Google Workspace", category: "Email platforms", description: "Gmail and Calendar integration. Needs a Google OAuth client.", status: "requires_credentials", requiredConfig: ["OAuth client ID and secret"] },
  { id: "microsoft-365", name: "Microsoft 365", category: "Email platforms", description: "Outlook mail and calendar integration. Needs an Entra app registration.", status: "requires_credentials", requiredConfig: ["Tenant ID, client ID and secret"] },
  { id: "slack", name: "Slack", category: "Communication systems", description: "Send CRM notifications to Slack. Needs a Slack app and bot token.", status: "requires_credentials", requiredConfig: ["Bot token"] },
  { id: "zapier", name: "Zapier", category: "Automation platforms", description: "Automation connector. Needs a Zapier app key and webhook endpoint.", status: "requires_credentials", requiredConfig: ["Zapier credentials"] },
  { id: "make", name: "Make", category: "Automation platforms", description: "Automation connector. Needs a Make webhook or API key.", status: "requires_credentials", requiredConfig: ["Webhook URL or API key"] },
  { id: "n8n", name: "n8n", category: "Automation platforms", description: "Automation connector. Needs an n8n instance URL and API key.", status: "requires_credentials", requiredConfig: ["Instance URL and API key"] },
  { id: "whatsapp-business", name: "WhatsApp Business Platform", category: "Communication systems", description: "Messaging connector. Needs a Meta app, phone number ID and token.", status: "requires_credentials", requiredConfig: ["Meta access token and phone number ID"] },
  { id: "email-smtp", name: "Email sending provider", category: "Email platforms", description: "Outbound email for campaigns. V-Base does not send bulk email without a configured provider.", status: "requires_credentials", requiredConfig: ["Provider API key and verified sender domain"] },
  { id: "data-provider", name: "Contact data provider", category: "Data providers", description: "External email/phone enrichment and verification. Needs a provider API key.", status: "requires_credentials", requiredConfig: ["Provider API key"] },
  { id: "ai-provider", name: "AI model provider", category: "AI providers", description: "Optional hosted AI for summaries and drafting. V-Base works with the built-in rule-based assistant without it.", status: "requires_credentials", requiredConfig: ["Provider API key"] },
];

function requireWebhookManager(caller: Parameters<typeof requireWorkspaceAdmin>[0]): void {
  requireWorkspaceAdmin(caller, "Only workspace owners and administrators can change integrations.");
}

function maskSecret(secret: string): string {
  if (!secret) return "";
  return secret.length <= 4 ? "••••" : `••••${secret.slice(-4)}`;
}

function safeDelivery(data: Record<string, unknown>, fallbackId: string) {
  return {
    id: String(data.id || fallbackId),
    event: String(data.event || ""),
    status: String(data.status || "pending"),
    attempts: Number(data.attempts || 0),
    maxAttempts: Number(data.maxAttempts || MAX_WEBHOOK_ATTEMPTS),
    lastStatus: Number(data.lastStatus || 0),
    lastError: String(data.lastError || ""),
    createdAt: String(data.createdAt || ""),
    lastAttemptAt: String(data.lastAttemptAt || ""),
    nextAttemptAt: String(data.nextAttemptAt || ""),
    deliveredAt: String(data.deliveredAt || ""),
  };
}

app.get("/integrations", async (c) => {
  const caller = await requireOrg(c);
  const [webhook, logs, deliveries] = await Promise.all([
    getWebhookConfig(c.env, caller.orgId),
    listCollection(c.env, `orgs/${caller.orgId}/integration_logs`, 20),
    listCollection(c.env, `orgs/${caller.orgId}/webhook_deliveries`, 30),
  ]);
  const logList: Array<Record<string, unknown>> = logs.docs
    .map((d) => {
      const data = d.data as Record<string, unknown>;
      return { ...data, id: String(data.id || d.name.split("/").pop() || "") } as Record<string, unknown>;
    })
    .sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")))
    .slice(0, 20);
  const deliveryList = deliveries.docs
    .map((d) => safeDelivery(d.data as Record<string, unknown>, d.name.split("/").pop() || ""))
    .sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")))
    .slice(0, 25);
  return c.json({
    catalog: CATALOG,
    webhook: webhook
      ? {
          url: String(webhook.url || ""),
          enabled: webhook.enabled === true,
          secretMasked: maskSecret(String(webhook.secret || "")),
          hasSecret: Boolean(webhook.secret),
          updatedAt: webhook.updatedAt || "",
          updatedByEmail: webhook.updatedByEmail || "",
        }
      : null,
    logs: logList,
    deliveries: deliveryList,
    events: WEBHOOK_EVENTS,
    note: "Third-party connectors are architecture-ready and require credentials. V-Base does not claim working connectors that are not configured.",
  });
});

const WebhookSchema = z.object({
  url: z.string().trim().url().max(500),
  secret: z.string().trim().min(8).max(120).optional().or(z.literal("")),
  enabled: z.boolean().optional().default(true),
});

app.put("/integrations/webhook", async (c) => {
  const caller = await requireOrg(c);
  requireWebhookManager(caller);
  const body = WebhookSchema.parse(await c.req.json().catch(() => ({})));
  if (!/^https:\/\//i.test(body.url)) throw new ApiError(400, "HTTPS_REQUIRED", "Webhook URL must start with https://");
  const existing = await getWebhookConfig(c.env, caller.orgId);
  const secret = body.secret?.trim() || String(existing?.secret || "");
  if (!secret || secret.length < 8) throw new ApiError(400, "SECRET_REQUIRED", "A signing secret of at least 8 characters is required.");
  const now = nowIso();
  const doc = {
    url: body.url,
    secret,
    enabled: body.enabled,
    updatedAt: now,
    updatedBy: caller.uid,
    updatedByEmail: caller.email,
  };
  const existingDoc = await getDoc(c.env, `orgs/${caller.orgId}/integrations/webhook`);
  await commit(c.env, [
    existingDoc
      ? updateWrite(c.env, `orgs/${caller.orgId}/integrations/webhook`, doc, { updateTime: existingDoc.updateTime })
      : createWrite(c.env, `orgs/${caller.orgId}/integrations/webhook`, doc),
  ]);
  await writeAudit(c.env, caller.orgId, caller, "integration.webhook_updated", "webhook", { url: body.url, enabled: body.enabled });
  return c.json({ ok: true, webhook: { url: doc.url, enabled: doc.enabled, secretMasked: maskSecret(secret), hasSecret: true, updatedAt: now } });
});

app.delete("/integrations/webhook", async (c) => {
  const caller = await requireOrg(c);
  requireWebhookManager(caller);
  const existingDoc = await getDoc(c.env, `orgs/${caller.orgId}/integrations/webhook`);
  if (existingDoc) {
    await commit(c.env, [updateWrite(c.env, `orgs/${caller.orgId}/integrations/webhook`, { enabled: false, updatedAt: nowIso(), updatedBy: caller.uid }, { updateTime: existingDoc.updateTime })]);
  }
  await writeAudit(c.env, caller.orgId, caller, "integration.webhook_disabled", "webhook");
  return c.json({ ok: true });
});

app.post("/integrations/webhook/test", async (c) => {
  const caller = await requireOrg(c);
  requireWebhookManager(caller);
  rateLimit(`webhook-test:${caller.orgId}`, 10, 60_000);
  const cfg = await getWebhookConfig(c.env, caller.orgId);
  if (!cfg || !cfg.url || cfg.enabled !== true) throw new ApiError(400, "WEBHOOK_NOT_CONFIGURED", "Save and enable a webhook URL first.");
  const payload = JSON.stringify({ event: "webhook.test", orgId: caller.orgId, orgName: caller.org.name, at: nowIso() });
  const timestamp = nowIso();
  const signature = await signWebhookPayload(String(cfg.secret || ""), timestamp, payload);
  let ok = false;
  let status = 0;
  let error = "";
  const host = (() => {
    try {
      return new URL(String(cfg.url)).host;
    } catch {
      return "invalid";
    }
  })();
  const breaker = getCircuitBreaker(`webhook:${host}`, { failureThreshold: 3, recoveryMs: 30_000 });
  if (!breaker.canExecute()) {
    error = "This webhook endpoint is temporarily paused after repeated failures.";
  } else {
    try {
      const res = await fetchWithTimeout(
        String(cfg.url),
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "User-Agent": "V-Base-Webhooks/1.0",
            "X-V-Base-Event": "webhook.test",
            "X-V-Base-Timestamp": timestamp,
            "X-V-Base-Signature": `sha256=${signature}`,
          },
          body: payload,
        },
        8000
      );
      status = res.status;
      ok = res.ok;
      if (!res.ok) {
        breaker.recordFailure();
        error = `Endpoint returned HTTP ${res.status}.`;
      } else {
        breaker.recordSuccess();
      }
    } catch {
      breaker.recordFailure();
      error = "The webhook endpoint could not be reached within 8 seconds.";
    }
  }
  const now = nowIso();
  const logId = randomId("intlog");
  await commit(c.env, [
    createWrite(c.env, `orgs/${caller.orgId}/integration_logs/${logId}`, {
      id: logId,
      integration: "webhook",
      event: "webhook.test",
      url: String(cfg.url),
      ok,
      status,
      error,
      createdAt: now,
      createdBy: caller.uid,
    }),
  ]);
  await writeAudit(c.env, caller.orgId, caller, "integration.webhook_tested", "webhook", { ok, status, error });
  return c.json({ ok, status, error, logId });
});

app.post("/integrations/webhook/deliveries/:id/retry", async (c) => {
  const caller = await requireOrg(c);
  requireWebhookManager(caller);
  rateLimit(`webhook-retry:${caller.orgId}`, 30, 60_000);
  const id = c.req.param("id");
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) throw new ApiError(400, "INVALID_ID", "Invalid delivery ID.");
  const cfg = await getWebhookConfig(c.env, caller.orgId);
  if (!cfg || !cfg.url || cfg.enabled !== true) throw new ApiError(400, "WEBHOOK_NOT_CONFIGURED", "Save and enable a webhook URL first.");
  const existing = await getDoc(c.env, `orgs/${caller.orgId}/webhook_deliveries/${id}`);
  if (!existing) throw new ApiError(404, "NOT_FOUND", "Delivery not found.");
  const status = String(existing.data.status || "");
  if (status === "delivered") throw new ApiError(409, "ALREADY_DELIVERED", "This event was already delivered.");
  if (status === "pending" && Date.now() - Date.parse(String(existing.data.createdAt || "")) < 120_000) {
    throw new ApiError(409, "DELIVERY_IN_PROGRESS", "The first delivery attempt is still in progress. Wait and try again.");
  }
  const updated = await attemptWebhookDelivery(c.env, caller.orgId, id);
  if (!updated) throw new ApiError(409, "DELIVERY_CONFLICT", "The delivery changed during the retry. Refresh and try again.");
  await writeAudit(c.env, caller.orgId, caller, "integration.webhook_retried", id, {
    event: updated.event,
    ok: updated.status === "delivered",
    status: updated.lastStatus,
    attempts: updated.attempts,
  });
  return c.json({
    ok: updated.status === "delivered",
    delivery: safeDelivery(updated as unknown as Record<string, unknown>, id),
  });
});

export default app;
