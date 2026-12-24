/**
 * Build the single-prospect unlock request.
 *
 * The API reads `Idempotency-Key` from the header first, then falls back to the
 * JSON body. Both values MUST come from the same key, or replay protection
 * breaks: a retry can be charged as a new unlock. This helper is the only place
 * that builds the request, so the header and the body can never disagree.
 */
export interface UnlockRequest {
  path: string;
  body: { idempotencyKey: string };
  headers: { "Idempotency-Key": string };
}

export function buildUnlockRequest(prospectId: string, idempotencyKey: string): UnlockRequest {
  if (!idempotencyKey) throw new Error("An idempotency key is required to unlock a prospect.");
  return {
    path: `/prospects/${encodeURIComponent(prospectId)}/unlock`,
    body: { idempotencyKey },
    headers: { "Idempotency-Key": idempotencyKey },
  };
}
