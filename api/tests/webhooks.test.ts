import { describe, expect, it } from "vitest";
import {
  MAX_WEBHOOK_ATTEMPTS,
  RETRY_DELAYS_SECONDS,
  buildWebhookEnvelope,
  nextRetryDelaySeconds,
  signWebhookPayload,
} from "../src/lib/webhooks";

describe("webhook signing", () => {
  it("signs timestamp and raw payload with HMAC-SHA256 hex", async () => {
    const signature = await signWebhookPayload("super-secret", "2026-01-01T00:00:00.000Z", '{"event":"lead.created"}');
    expect(signature).toMatch(/^[0-9a-f]{64}$/);
    const again = await signWebhookPayload("super-secret", "2026-01-01T00:00:00.000Z", '{"event":"lead.created"}');
    expect(again).toBe(signature);
    const otherBody = await signWebhookPayload("super-secret", "2026-01-01T00:00:00.000Z", '{"event":"lead.won"}');
    const otherTime = await signWebhookPayload("super-secret", "2026-01-01T00:00:01.000Z", '{"event":"lead.created"}');
    const otherSecret = await signWebhookPayload("another-secret", "2026-01-01T00:00:00.000Z", '{"event":"lead.created"}');
    expect(otherBody).not.toBe(signature);
    expect(otherTime).not.toBe(signature);
    expect(otherSecret).not.toBe(signature);
  });

  it("builds a JSON envelope with delivery id, event, org and data", () => {
    const raw = buildWebhookEnvelope("whd_1", "lead.created", "org_1", "2026-01-01T00:00:00.000Z", { recordId: "lead_1" });
    expect(JSON.parse(raw)).toEqual({
      id: "whd_1",
      event: "lead.created",
      orgId: "org_1",
      createdAt: "2026-01-01T00:00:00.000Z",
      data: { recordId: "lead_1" },
    });
  });
});

describe("webhook retry schedule", () => {
  it("backs off after each failed attempt and stops after the final attempt", () => {
    expect(nextRetryDelaySeconds(1)).toBe(RETRY_DELAYS_SECONDS[0]);
    expect(nextRetryDelaySeconds(2)).toBe(RETRY_DELAYS_SECONDS[1]);
    expect(nextRetryDelaySeconds(5)).toBe(RETRY_DELAYS_SECONDS[4]);
    expect(nextRetryDelaySeconds(MAX_WEBHOOK_ATTEMPTS)).toBeNull();
    expect(nextRetryDelaySeconds(MAX_WEBHOOK_ATTEMPTS + 1)).toBeNull();
  });
});
