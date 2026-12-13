import { v } from "convex/values";

/**
 * Access check for the public Convex functions.
 *
 * Convex deployments answer anyone who has the deployment URL. Until real
 * per-user login (Convex Auth or a JWT from the REST API) is wired up, every
 * public function requires a shared access key. The key lives in a Convex
 * environment variable and never in the repo.
 *
 * Limits, stated plainly: the web app sends the key from the browser, so the
 * key is in the built bundle. It stops a stranger who only has the URL, and it
 * stops accidents. It is not per-user security. Replace it with Convex Auth
 * before this data is sensitive.
 */

const ACCESS_KEY_ENV = "VBASE_CONVEX_ACCESS_KEY";

/** Add to an args object so the caller can pass the key. */
export const accessKey = v.optional(v.string());

function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

/** Throw unless the caller sent the configured access key. */
export function requireAccessKey(key: string | undefined): void {
  const expected = process.env[ACCESS_KEY_ENV];
  if (!expected) {
    throw new Error(
      `${ACCESS_KEY_ENV} is not set on this Convex deployment, so these functions refuse to run.`
    );
  }
  if (!key || !safeEqual(key, expected)) {
    throw new Error("Not allowed: missing or wrong access key.");
  }
}
