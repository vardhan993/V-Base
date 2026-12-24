import { describe, expect, it } from "vitest";
import { buildUnlockRequest } from "./unlock-request";

describe("buildUnlockRequest", () => {
  it("sends the same idempotency key in the header and the body", () => {
    const key = "unlock-11111111-2222-3333-4444-555555555555";
    const req = buildUnlockRequest("prospect_abc-123", key);
    expect(req.headers["Idempotency-Key"]).toBe(key);
    expect(req.body.idempotencyKey).toBe(key);
    expect(req.headers["Idempotency-Key"]).toBe(req.body.idempotencyKey);
  });

  it("targets the unlock endpoint for the encoded prospect ID", () => {
    const req = buildUnlockRequest("prospect_abc-123", "unlock-key-0001");
    expect(req.path).toBe("/prospects/prospect_abc-123/unlock");
  });

  it("keeps each request's key pair together for different keys", () => {
    const a = buildUnlockRequest("p1", "unlock-aaaaaaaa");
    const b = buildUnlockRequest("p1", "unlock-bbbbbbbb");
    expect(a.headers["Idempotency-Key"]).toBe("unlock-aaaaaaaa");
    expect(a.body.idempotencyKey).toBe("unlock-aaaaaaaa");
    expect(b.headers["Idempotency-Key"]).toBe("unlock-bbbbbbbb");
    expect(b.body.idempotencyKey).toBe("unlock-bbbbbbbb");
  });

  it("refuses a missing key instead of sending an empty header", () => {
    expect(() => buildUnlockRequest("p1", "")).toThrow();
  });
});
