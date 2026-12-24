/**
 * Shared Google service-account helpers for V-Base launch scripts.
 *
 * Used by bootstrap-super-admin.mjs and deploy-cloud.mjs. Uses only Node
 * built-ins. The service-account JSON never gets printed or written into the
 * repository.
 */

import crypto from "node:crypto";
import fs from "node:fs";

export const SCOPES = {
  firestore: "https://www.googleapis.com/auth/datastore",
  firebaseAuth: "https://www.googleapis.com/auth/identitytoolkit https://www.googleapis.com/auth/firebase",
  firebase: "https://www.googleapis.com/auth/firebase",
  billingReadOnly: "https://www.googleapis.com/auth/cloud-billing.readonly",
};

export class GoogleApiError extends Error {
  constructor(status, message, data) {
    super(message);
    this.name = "GoogleApiError";
    this.status = status;
    this.data = data;
  }
}

/**
 * Load the service account from FIREBASE_SERVICE_ACCOUNT (file path or inline
 * JSON) or GOOGLE_APPLICATION_CREDENTIALS (file path).
 */
export function loadServiceAccount(projectId, env = process.env) {
  const source = env.FIREBASE_SERVICE_ACCOUNT || env.GOOGLE_APPLICATION_CREDENTIALS || "";
  if (!source.trim()) {
    throw new Error("Set FIREBASE_SERVICE_ACCOUNT to the service-account JSON file path (or the JSON itself), or set GOOGLE_APPLICATION_CREDENTIALS.");
  }
  let raw;
  let path = null;
  if (source.trim().startsWith("{")) {
    raw = source;
  } else {
    path = source;
    if (!fs.existsSync(path)) throw new Error(`Service-account file not found: ${path}`);
    raw = fs.readFileSync(path, "utf8");
  }
  let parsed;
  try {
    parsed = JSON.parse(raw.replace(/^\uFEFF/, ""));
  } catch {
    throw new Error("The service-account value is not valid JSON.");
  }
  if (!parsed.client_email || !parsed.private_key) {
    throw new Error("The service-account JSON is missing client_email or private_key.");
  }
  if (projectId && parsed.project_id && parsed.project_id !== projectId) {
    throw new Error(`Service-account project_id (${parsed.project_id}) does not match FIREBASE_PROJECT_ID (${projectId}).`);
  }
  return { serviceAccount: parsed, rawJson: JSON.stringify(parsed), path };
}

export function createGoogleClient(serviceAccount) {
  const tokenCache = new Map();

  async function getAccessToken(scopes) {
    const scope = Array.isArray(scopes) ? scopes.join(" ") : scopes;
    const now = Date.now();
    const cached = tokenCache.get(scope);
    if (cached && now < cached.expiresAt - 60_000) return cached.token;

    const iat = Math.floor(now / 1000);
    const b64 = (value) => Buffer.from(value).toString("base64url");
    const header = b64(JSON.stringify({ alg: "RS256", typ: "JWT" }));
    const claims = b64(
      JSON.stringify({
        iss: serviceAccount.client_email,
        scope,
        aud: serviceAccount.token_uri || "https://oauth2.googleapis.com/token",
        iat,
        exp: iat + 3600,
      })
    );
    let assertion;
    try {
      const signer = crypto.createSign("RSA-SHA256");
      signer.update(`${header}.${claims}`);
      assertion = `${header}.${claims}.${signer.sign(serviceAccount.private_key, "base64url")}`;
    } catch (err) {
      throw new Error(`Could not sign the service-account JWT (check private_key): ${err instanceof Error ? err.message : String(err)}`);
    }
    const tokenUrl = serviceAccount.token_uri || "https://oauth2.googleapis.com/token";
    let res;
    try {
      res = await fetch(tokenUrl, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }),
        signal: AbortSignal.timeout(45000),
      });
    } catch (err) {
      throw new GoogleApiError(0, `Network error while requesting a Google access token: ${err instanceof Error ? err.message : String(err)}`);
    }
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    if (!res.ok || !data?.access_token) {
      const reason = data?.error_description || data?.error || text.slice(0, 200);
      throw new GoogleApiError(res.status, `Google OAuth token request failed (HTTP ${res.status}): ${reason}`);
    }
    tokenCache.set(scope, { token: data.access_token, expiresAt: now + Number(data.expires_in || 3600) * 1000 });
    return data.access_token;
  }

  async function request(method, url, options = {}) {
    const { body, scopes, allowStatuses = [], timeoutMs = 45000 } = options;
    const token = await getAccessToken(scopes || SCOPES.firestore);
    let res;
    try {
      res = await fetch(url, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      throw new GoogleApiError(0, `Network error calling ${new URL(url).host}: ${err instanceof Error ? err.message : String(err)}`);
    }
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    if (!res.ok && !allowStatuses.includes(res.status)) {
      const reason = data?.error?.message || text.slice(0, 300);
      throw new GoogleApiError(res.status, `Google API ${method} ${new URL(url).host}${new URL(url).pathname} failed (HTTP ${res.status}): ${reason}`, data);
    }
    return { status: res.status, data, text };
  }

  return { getAccessToken, request };
}
