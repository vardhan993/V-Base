import { ApiError } from "./http";

export class TimeoutError extends Error {
  constructor(public label: string) {
    super(`${label} timed out`);
    this.name = "TimeoutError";
  }
}

// Runs a promise with a hard timeout. Uses AbortController only when the
// operation accepts a signal; otherwise rejects with TimeoutError.
export async function withTimeout<T>(promise: Promise<T>, ms: number, label = "request"): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new TimeoutError(label)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function fetchWithTimeout(input: RequestInfo | URL, init: RequestInit = {}, ms = 10_000): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await fetch(input, { ...init, signal: controller.signal });
  } catch (err: any) {
    if (err?.name === "AbortError") throw new ApiError(504, "UPSTREAM_TIMEOUT", "The external service did not respond in time.");
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export async function retryWithBackoff<T>(
  fn: (attempt: number) => Promise<T>,
  opts: { attempts?: number; baseMs?: number; maxMs?: number; shouldRetry?: (err: unknown) => boolean } = {}
): Promise<T> {
  const attempts = opts.attempts ?? 3;
  const baseMs = opts.baseMs ?? 250;
  const maxMs = opts.maxMs ?? 4000;
  let lastError: unknown;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      return await fn(attempt);
    } catch (err) {
      lastError = err;
      if (attempt === attempts - 1) break;
      if (opts.shouldRetry && !opts.shouldRetry(err)) break;
      const jitter = Math.random() * baseMs;
      const delay = Math.min(maxMs, baseMs * 2 ** attempt + jitter);
      await new Promise((r) => setTimeout(r, delay));
    }
  }
  throw lastError;
}
