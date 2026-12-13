import { v } from "convex/values";

/**
 * Per-user auth for the public Convex functions.
 *
 * The SPA asks the REST API for a short-lived token (GET /auth/convex-token).
 * The API signs it with HMAC-SHA256 using a shared secret; this file checks the
 * signature and the expiry before any data is touched. The secret never reaches
 * the browser, so a copy of the app cannot mint tokens.
 *
 * Set the same value in two places:
 *   Convex: npx convex env set VBASE_CONVEX_AUTH_SECRET <value>
 *   API:    CONVEX_AUTH_SECRET=<value>
 */

export const token = v.string();

const SECRET_ENV = "VBASE_CONVEX_AUTH_SECRET";

/**
 * Claims the functions use. The API also signs `org`, `adm` and `iat`; nothing
 * here reads them yet, so they stay out of the type.
 */
export type ConvexUser = {
  /** User id as a string. */
  sub: string;
  /** Expiry, epoch seconds. */
  exp: number;
};

function base64UrlToBytes(value: string): Uint8Array {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/");
  const rest = padded.length % 4;
  return Uint8Array.from(atob(rest === 0 ? padded : padded + "=".repeat(4 - rest)), (char) =>
    char.charCodeAt(0),
  );
}

function deny(message = "Not allowed: sign in again."): never {
  throw new Error(message);
}

/**
 * Verify the token and return its claims. Throws when the token is missing,
 * forged or expired; the caller runs nothing after that.
 */
export async function requireUser(signed: string): Promise<ConvexUser> {
  const secret = process.env[SECRET_ENV];
  if (!secret) {
    throw new Error(`Convex is not configured: set ${SECRET_ENV} on the deployment.`);
  }
  const parts = (signed ?? "").split(".");
  if (parts.length !== 2) deny();
  const [payload, signature] = parts;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"],
  );
  const signatureBytes = base64UrlToBytes(signature) as unknown as BufferSource;
  const valid = await crypto.subtle.verify(
    "HMAC",
    key,
    signatureBytes,
    new TextEncoder().encode(payload) as unknown as BufferSource,
  );
  if (!valid) deny();

  let claims: ConvexUser;
  try {
    claims = JSON.parse(new TextDecoder().decode(base64UrlToBytes(payload))) as ConvexUser;
  } catch {
    deny();
  }
  if (!claims || typeof claims.sub !== "string" || !claims.sub) deny();
  if (typeof claims.exp !== "number" || claims.exp * 1000 <= Date.now()) {
    deny("Not allowed: the sign-in token expired. Reload the page.");
  }
  return claims;
}
