// Signed outbound webhooks for real workspace events.
//
// Each event creates a delivery record in orgs/{orgId}/webhook_deliveries with
// the exact JSON payload that is sent. Delivery is attempted in the background
// (waitUntil), signed with HMAC-SHA256, and failed attempts are retried with
// backoff by the scheduled Worker sweep. Retrying deliveries are indexed in the
// top-level webhook_retries collection so the sweep does not scan every org.
//
// Signature scheme (same for test pings and real events):
//   X-V-Base-Signature: sha256=hex(HMAC_SHA256(secret, `${X-V-Base-Timestamp}.${rawBody}`))

import type { Env } from "../env";
import type { AppContext } from "./types";
import { nowIso, randomId } from "./http";
import { fetchWithTimeout } from "./timeout";
import { getCircuitBreaker } from "./circuitBreaker";
import {
  commit,
  createWrite,
  deleteDoc,
  docName,
  FsError,
  getDoc,
  idOf,
  listCollection,
  updateWrite,
} from "./firebase";

export type WebhookEvent =
  | "lead.created"
  | "contact.created"
  | "company.created"
  | "opportunity.created"
  | "opportunity.won"
  | "opportunity.lost"
  | "prospect.unlocked"
  | "email.unlocked"
  | "enrichment.completed"
  | "webhook.test";

export const WEBHOOK_EVENTS: Array<{ id: WebhookEvent; label: string; description: string }> = [
  { id: "lead.created", label: "Lead created", description: "A CRM lead record was created." },
  { id: "contact.created", label: "Contact created", description: "A CRM contact was created, including from an unlocked prospect." },
  { id: "company.created", label: "Company created", description: "A CRM company record was created." },
  { id: "opportunity.created", label: "Opportunity created", description: "A CRM opportunity record was created." },
  { id: "opportunity.won", label: "Opportunity won", description: "An opportunity stage changed to Won." },
  { id: "opportunity.lost", label: "Opportunity lost", description: "An opportunity stage changed to Lost." },
  { id: "prospect.unlocked", label: "Prospect unlocked", description: "A workspace unlocked a prospect (full or selected fields)." },
  { id: "email.unlocked", label: "Email unlocked", description: "A workspace unlocked the email field of a prospect." },
  { id: "enrichment.completed", label: "Enrichment completed", description: "A CSV enrichment job was finalised." },
  { id: "webhook.test", label: "Test event", description: "Sent from the Integrations page to check the endpoint." },
];

export const MAX_WEBHOOK_ATTEMPTS = 6;
// Delay after failed attempt 1, 2, 3, 4 and 5 (seconds). Attempt 6 is final.
export const RETRY_DELAYS_SECONDS = [60, 300, 1800, 7200, 21600];

export function nextRetryDelaySeconds(attemptsMade: number): number | null {
  if (!Number.isFinite(attemptsMade) || attemptsMade >= MAX_WEBHOOK_ATTEMPTS) return null;
  const index = Math.max(0, Math.min(RETRY_DELAYS_SECONDS.length - 1, attemptsMade - 1));
  return RETRY_DELAYS_SECONDS[index];
}

export function buildWebhookEnvelope(
  deliveryId: string,
  event: WebhookEvent,
  orgId: string,
  createdAt: string,
  data: Record<string, unknown>
): string {
  return JSON.stringify({ id: deliveryId, event, orgId, createdAt, data });
}

export async function signWebhookPayload(secret: string, timestamp: string, payload: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${timestamp}.${payload}`));
  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export interface WebhookConfigDoc {
  url?: string;
  secret?: string;
  enabled?: boolean;
  updatedAt?: string;
  updatedBy?: string;
  updatedByEmail?: string;
}

export async function getWebhookConfig(env: Env, orgId: string): Promise<WebhookConfigDoc | null> {
  const doc = await getDoc(env, `orgs/${orgId}/integrations/webhook`);
  return doc ? (doc.data as WebhookConfigDoc) : null;
}

export interface WebhookDeliveryDoc {
  id: string;
  orgId: string;
  event: WebhookEvent;
  payload: string;
  status: "pending" | "delivered" | "retrying" | "failed";
  attempts: number;
  maxAttempts: number;
  lastStatus: number;
  lastError: string;
  createdAt: string;
  lastAttemptAt: string;
  nextAttemptAt: string;
  deliveredAt: string;
  updatedAt: string;
}

function isRetryableFsError(err: unknown): boolean {
  return err instanceof FsError && (err.status === 409 || err.status === 400 || err.code === "ABORTED" || err.code === "FAILED_PRECONDITION");
}

async function clearRetryIndex(env: Env, deliveryId: string): Promise<void> {
  try {
    await deleteDoc(env, `webhook_retries/${deliveryId}`);
  } catch {
    // Retry index cleanup is best effort; the delivery record is authoritative.
  }
}

async function setRetryIndex(env: Env, deliveryId: string, data: Record<string, unknown>): Promise<void> {
  const path = `webhook_retries/${deliveryId}`;
  for (let attempt = 0; attempt < 3; attempt++) {
    const existing = await getDoc(env, path);
    try {
      await commit(env, [
        existing ? updateWrite(env, path, data, { updateTime: existing.updateTime }) : createWrite(env, path, data),
      ]);
      return;
    } catch (err) {
      if (isRetryableFsError(err)) continue;
      throw err;
    }
  }
}

export interface EnqueuedDelivery {
  id: string;
  orgId: string;
  event: WebhookEvent;
  payload: string;
}

export async function enqueueWebhookEvent(
  env: Env,
  orgId: string,
  event: WebhookEvent,
  data: Record<string, unknown>
): Promise<EnqueuedDelivery | null> {
  const cfg = await getWebhookConfig(env, orgId);
  const url = String(cfg?.url || "");
  if (!cfg || cfg.enabled !== true || !/^https:\/\//i.test(url) || !cfg.secret) return null;
  const id = randomId("whd");
  const createdAt = nowIso();
  const payload = buildWebhookEnvelope(id, event, orgId, createdAt, data);
  const doc: WebhookDeliveryDoc = {
    id,
    orgId,
    event,
    payload,
    status: "pending",
    attempts: 0,
    maxAttempts: MAX_WEBHOOK_ATTEMPTS,
    lastStatus: 0,
    lastError: "",
    createdAt,
    lastAttemptAt: "",
    nextAttemptAt: createdAt,
    deliveredAt: "",
    updatedAt: createdAt,
  };
  await commit(env, [createWrite(env, `orgs/${orgId}/webhook_deliveries/${id}`, doc as unknown as Record<string, unknown>)]);
  return { id, orgId, event, payload };
}

async function writeAttemptLog(
  env: Env,
  orgId: string,
  delivery: { id: string; event: string },
  url: string,
  ok: boolean,
  status: number,
  error: string,
  attempt: number,
  now: string
): Promise<void> {
  const logId = randomId("intlog");
  try {
    await commit(env, [
      createWrite(env, `orgs/${orgId}/integration_logs/${logId}`, {
        id: logId,
        integration: "webhook",
        event: delivery.event,
        url,
        ok,
        status,
        error,
        attempt,
        deliveryId: delivery.id,
        createdAt: now,
        createdBy: "system",
      }),
    ]);
  } catch {
    // Logging must never break delivery.
  }
}

export async function attemptWebhookDelivery(
  env: Env,
  orgId: string,
  deliveryId: string
): Promise<WebhookDeliveryDoc | null> {
  const path = `orgs/${orgId}/webhook_deliveries/${deliveryId}`;
  const doc = await getDoc(env, path);
  if (!doc) {
    await clearRetryIndex(env, deliveryId);
    return null;
  }
  const delivery = doc.data as unknown as WebhookDeliveryDoc;
  if (delivery.status === "delivered") {
    await clearRetryIndex(env, deliveryId);
    return delivery;
  }

  const cfg = await getWebhookConfig(env, orgId);
  const url = String(cfg?.url || "");
  const secret = String(cfg?.secret || "");
  if (!cfg || cfg.enabled !== true || !/^https:\/\//i.test(url) || !secret) {
    const now = nowIso();
    try {
      await commit(env, [
        updateWrite(
          env,
          path,
          { status: "failed", lastError: "The webhook is disabled or removed.", nextAttemptAt: "", updatedAt: now },
          { updateTime: doc.updateTime }
        ),
      ]);
    } catch (err) {
      if (isRetryableFsError(err)) return null;
      throw err;
    }
    await clearRetryIndex(env, deliveryId);
    await writeAttemptLog(env, orgId, delivery, url, false, 0, "The webhook is disabled or removed.", Number(delivery.attempts) || 0, now);
    return { ...delivery, status: "failed", lastError: "The webhook is disabled or removed.", nextAttemptAt: "", updatedAt: now };
  }

  const timestamp = nowIso();
  const signature = await signWebhookPayload(secret, timestamp, delivery.payload);
  let ok = false;
  let status = 0;
  let error = "";
  const host = (() => {
    try {
      return new URL(url).host;
    } catch {
      return "invalid";
    }
  })();
  const breaker = getCircuitBreaker(`webhook:${host}`, { failureThreshold: 3, recoveryMs: 30_000 });
  if (!breaker.canExecute()) {
    error = "The webhook endpoint is temporarily paused after repeated failures.";
  } else {
    try {
      const res = await fetchWithTimeout(
        url,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "User-Agent": "V-Base-Webhooks/1.0",
            "X-V-Base-Event": delivery.event,
            "X-V-Base-Delivery": delivery.id,
            "X-V-Base-Timestamp": timestamp,
            "X-V-Base-Signature": `sha256=${signature}`,
          },
          body: delivery.payload,
        },
        8000
      );
      status = res.status;
      ok = res.ok;
      if (!ok) {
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

  const attempts = (Number(delivery.attempts) || 0) + 1;
  const now = nowIso();
  const delay = ok ? null : nextRetryDelaySeconds(attempts);
  const finalStatus: WebhookDeliveryDoc["status"] = ok ? "delivered" : delay === null ? "failed" : "retrying";
  const nextAttemptAt = !ok && delay !== null ? new Date(Date.now() + delay * 1000).toISOString() : "";
  const deliveredAt = ok ? now : String(delivery.deliveredAt || "");
  try {
    await commit(env, [
      updateWrite(
        env,
        path,
        {
          status: finalStatus,
          attempts,
          lastStatus: status,
          lastError: error,
          lastAttemptAt: now,
          nextAttemptAt,
          deliveredAt,
          updatedAt: now,
        },
        { updateTime: doc.updateTime }
      ),
    ]);
  } catch (err) {
    // Another worker is already handling this delivery.
    if (isRetryableFsError(err)) return null;
    throw err;
  }

  if (finalStatus === "retrying") {
    await setRetryIndex(env, deliveryId, {
      id: deliveryId,
      orgId,
      event: delivery.event,
      nextAttemptAt,
      attempts,
      updatedAt: now,
    }).catch(() => undefined);
  } else {
    await clearRetryIndex(env, deliveryId);
  }
  await writeAttemptLog(env, orgId, delivery, url, ok, status, error, attempts, now);
  return {
    ...delivery,
    status: finalStatus,
    attempts,
    maxAttempts: Number(delivery.maxAttempts) || MAX_WEBHOOK_ATTEMPTS,
    lastStatus: status,
    lastError: error,
    lastAttemptAt: now,
    nextAttemptAt,
    deliveredAt,
    updatedAt: now,
  };
}

// Creates the delivery record now, then delivers in the background so the user
// request is not blocked by the endpoint's response time.
export async function dispatchWebhookEvent(
  c: AppContext,
  orgId: string,
  event: WebhookEvent,
  data: Record<string, unknown>
): Promise<void> {
  try {
    const created = await enqueueWebhookEvent(c.env, orgId, event, data);
    if (!created) return;
    const task = attemptWebhookDelivery(c.env, created.orgId, created.id).catch((err) => {
      console.error("webhook_delivery_failed", { orgId, event, message: err instanceof Error ? err.message : String(err) });
    });
    try {
      c.executionCtx.waitUntil(task);
    } catch {
      await task;
    }
  } catch (err) {
    console.error("webhook_enqueue_failed", { orgId, event, message: err instanceof Error ? err.message : String(err) });
  }
}

// Runs from the Worker scheduled handler (every 5 minutes) and retries due
// deliveries up to their backoff schedule.
export async function processDueWebhookDeliveries(env: Env): Promise<{ attempted: number }> {
  const list = await listCollection(env, "webhook_retries", 100);
  const now = Date.now();
  const due = list.docs
    .filter((d) => {
      const at = Date.parse(String(d.data.nextAttemptAt || ""));
      return Number.isFinite(at) && at <= now;
    })
    .slice(0, 25);
  let attempted = 0;
  for (const d of due) {
    const id = String(d.data.id || idOf(d));
    const orgId = String(d.data.orgId || "");
    if (!id || !orgId) {
      await commit(env, [{ delete: docName(env, `webhook_retries/${idOf(d)}`) }]).catch(() => undefined);
      continue;
    }
    try {
      await attemptWebhookDelivery(env, orgId, id);
      attempted += 1;
    } catch (err) {
      console.error("webhook_retry_failed", { orgId, deliveryId: id, message: err instanceof Error ? err.message : String(err) });
    }
  }
  return { attempted };
}
