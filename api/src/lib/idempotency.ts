import type { Env } from "../env";
import { ApiError, nowIso } from "./http";
import { commit, createWrite, FsError, getDoc, updateWrite } from "./firebase";

// Reusable durable idempotency for financial and payout admin operations.
// Records live in Firestore so retries are safe across Worker isolates.

export interface IdempotencyOptions {
  scope: string;
  operation: string;
  key?: string;
  request?: unknown;
  ttlMs?: number;
}

const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const obj = value as Record<string, unknown>;
  return `{${Object.keys(obj)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`)
    .join(",")}}`;
}

async function sha256Hex(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function resolveKey(opts: IdempotencyOptions): Promise<string> {
  const provided = String(opts.key || "").trim();
  if (provided) return provided;
  return sha256Hex(`${opts.scope}|${opts.operation}|${stableStringify(opts.request ?? {})}`);
}

function isConflict(err: unknown): boolean {
  return (
    err instanceof FsError &&
    (err.status === 409 || err.status === 400 || err.status === 412 || err.code === "ABORTED" || err.code === "ALREADY_EXISTS" || err.code === "FAILED_PRECONDITION")
  );
}

export async function withIdempotency<T>(
  env: Env,
  opts: IdempotencyOptions,
  fn: () => Promise<T>
): Promise<T> {
  const rawKey = await resolveKey(opts);
  const docKey = await sha256Hex(`${opts.scope}|${opts.operation}|${rawKey}`);
  const path = `idempotency_keys/idem_${docKey}`;
  const ttlMs = opts.ttlMs ?? DEFAULT_TTL_MS;

  for (let attempt = 0; attempt < 3; attempt++) {
    const now = Date.now();
    const existing = await getDoc(env, path);
    if (existing) {
      const data = existing.data as Record<string, unknown>;
      const expiresAt = Date.parse(String(data.expiresAt || "")) || 0;
      if (String(data.status || "") === "completed" && expiresAt > now) {
        return data.result as T;
      }
      if (String(data.status || "") === "processing" && expiresAt > now) {
        throw new ApiError(409, "IDEMPOTENCY_IN_PROGRESS", "This request is already being processed. Wait and retry.");
      }
      // Expired or failed record: claim it again atomically.
      try {
        await commit(env, [
          updateWrite(
            env,
            path,
            {
              key: rawKey,
              scope: opts.scope,
              operation: opts.operation,
              status: "processing",
              result: null,
              createdAt: nowIso(),
              updatedAt: nowIso(),
              expiresAt: new Date(now + ttlMs).toISOString(),
            },
            { updateTime: existing.updateTime }
          ),
        ]);
      } catch (err) {
        if (isConflict(err)) continue;
        throw err;
      }
    } else {
      try {
        await commit(env, [
          createWrite(env, path, {
            key: rawKey,
            scope: opts.scope,
            operation: opts.operation,
            status: "processing",
            result: null,
            createdAt: nowIso(),
            updatedAt: nowIso(),
            expiresAt: new Date(now + ttlMs).toISOString(),
          }),
        ]);
      } catch (err) {
        if (isConflict(err)) continue;
        throw err;
      }
    }

    try {
      const result = await fn();
      await commit(env, [
        updateWrite(env, path, {
          status: "completed",
          result: result === undefined ? null : (result as unknown),
          updatedAt: nowIso(),
          expiresAt: new Date(Date.now() + ttlMs).toISOString(),
        }),
      ]);
      return result;
    } catch (err) {
      // Allow a safe retry after failure. The original failure is not cached.
      try {
        await commit(env, [
          updateWrite(env, path, {
            status: "failed",
            updatedAt: nowIso(),
            expiresAt: new Date(Date.now() - 1).toISOString(),
          }),
        ]);
      } catch {
        // The original error matters more than cleanup.
      }
      throw err;
    }
  }
  throw new ApiError(409, "IDEMPOTENCY_CONFLICT", "The request conflicted with another request. Try again.");
}
