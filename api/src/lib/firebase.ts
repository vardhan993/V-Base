// Firestore REST client using a Firebase service account.
// Cloudflare Workers cannot run the Node Firebase Admin SDK, so this module
// signs a Google OAuth2 JWT with WebCrypto and calls the Firestore REST API
// (plus the App Engine-independent OAuth token endpoint) directly.

import type { Env } from "../env";
import { ApiError } from "./http";

export type FsValue =
  | { stringValue: string }
  | { integerValue: string }
  | { doubleValue: number }
  | { booleanValue: boolean }
  | { nullValue: null }
  | { timestampValue: string }
  | { arrayValue: { values: FsValue[] } }
  | { mapValue: { fields: Record<string, FsValue> } };

export interface FsDoc {
  name: string;
  updateTime: string;
  data: Record<string, unknown>;
}

export class FsError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

interface ServiceAccount {
  project_id: string;
  client_email: string;
  private_key: string;
}

let tokenCache: { key: string; token: string; exp: number } | null = null;

function base64Url(input: string | Uint8Array): string {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : input;
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function decodeBase64(value: string): Uint8Array {
  const bin = atob(value);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function parseServiceAccount(env: Env): ServiceAccount {
  if (!env.FIREBASE_SERVICE_ACCOUNT) {
    throw new ApiError(503, "NOT_CONFIGURED", "Server credentials are not configured.");
  }
  try {
    const sa = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT) as ServiceAccount;
    if (!sa.client_email || !sa.private_key || !sa.project_id) throw new Error("missing fields");
    return sa;
  } catch {
    throw new ApiError(503, "NOT_CONFIGURED", "Server credentials are invalid.");
  }
}

async function getAccessToken(env: Env): Promise<string> {
  const sa = parseServiceAccount(env);
  const cacheKey = `${sa.client_email}:${sa.project_id}`;
  if (tokenCache && tokenCache.key === cacheKey && tokenCache.exp - 60 > Date.now() / 1000) {
    return tokenCache.token;
  }
  const now = Math.floor(Date.now() / 1000);
  const header = base64Url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = base64Url(
    JSON.stringify({
      iss: sa.client_email,
      scope: "https://www.googleapis.com/auth/datastore",
      aud: "https://oauth2.googleapis.com/token",
      iat: now,
      exp: now + 3600,
    })
  );
  const unsigned = `${header}.${claims}`;
  const pem = sa.private_key.replace(/\\n/g, "\n");
  const der = pem.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
  const keyData = decodeBase64(der);
  const key = await crypto.subtle.importKey(
    "pkcs8",
    keyData.buffer as ArrayBuffer,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(unsigned));
  const jwt = `${unsigned}.${base64Url(new Uint8Array(sig))}`;
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer&assertion=${encodeURIComponent(jwt)}`,
  });
  if (!res.ok) {
    throw new ApiError(503, "AUTH_UPSTREAM", "Could not obtain a server token.");
  }
  const json = (await res.json()) as { access_token: string; expires_in: number };
  tokenCache = { key: cacheKey, token: json.access_token, exp: now + (json.expires_in || 3600) };
  return tokenCache.token;
}

function projectId(env: Env, sa?: ServiceAccount): string {
  return env.FIREBASE_PROJECT_ID && env.FIREBASE_PROJECT_ID !== "REPLACE_WITH_FIREBASE_PROJECT_ID"
    ? env.FIREBASE_PROJECT_ID
    : sa?.project_id || env.FIREBASE_PROJECT_ID;
}

export function docPath(path: string): string {
  return path
    .split("/")
    .filter(Boolean)
    .map((s) => encodeURIComponent(s))
    .join("/");
}

export function docName(env: Env, path: string): string {
  return `projects/${projectId(env)}/databases/(default)/documents/${docPath(path)}`;
}

export function toFsValue(value: unknown): FsValue {
  if (value === null || value === undefined) return { nullValue: null };
  if (typeof value === "string") return { stringValue: value };
  if (typeof value === "boolean") return { booleanValue: value };
  if (typeof value === "number") {
    if (Number.isInteger(value)) return { integerValue: String(value) };
    return { doubleValue: value };
  }
  if (value instanceof Date) return { timestampValue: value.toISOString() };
  if (Array.isArray(value)) return { arrayValue: { values: value.map(toFsValue) } };
  if (typeof value === "object") {
    const fields: Record<string, FsValue> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) fields[k] = toFsValue(v);
    }
    return { mapValue: { fields } };
  }
  return { nullValue: null };
}

export function toFsFields(data: Record<string, unknown>): Record<string, FsValue> {
  const fields: Record<string, FsValue> = {};
  for (const [k, v] of Object.entries(data)) {
    if (v !== undefined) fields[k] = toFsValue(v);
  }
  return fields;
}

export function fromFsValue(value: FsValue | undefined): unknown {
  if (!value) return undefined;
  if ("stringValue" in value) return value.stringValue;
  if ("integerValue" in value) return Number(value.integerValue);
  if ("doubleValue" in value) return value.doubleValue;
  if ("booleanValue" in value) return value.booleanValue;
  if ("nullValue" in value) return null;
  if ("timestampValue" in value) return value.timestampValue;
  if ("arrayValue" in value) return (value.arrayValue?.values || []).map((v) => fromFsValue(v));
  if ("mapValue" in value) return fromFsFields(value.mapValue?.fields || {});
  return undefined;
}

export function fromFsFields(fields: Record<string, FsValue> | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!fields) return out;
  for (const [k, v] of Object.entries(fields)) out[k] = fromFsValue(v);
  return out;
}

function docFromJson(json: { name: string; updateTime: string; fields?: Record<string, FsValue> }): FsDoc {
  return { name: json.name, updateTime: json.updateTime, data: fromFsFields(json.fields) };
}

async function fsFetch(env: Env, url: string, init: RequestInit = {}): Promise<Response> {
  const token = await getAccessToken(env);
  return fetch(url, {
    ...init,
    headers: {
      ...(init.headers || {}),
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
  });
}

async function throwFs(res: Response): Promise<never> {
  let code = "UNKNOWN";
  let message = res.statusText;
  try {
    const json = (await res.json()) as { error?: { status?: string; message?: string } };
    code = json.error?.status || code;
    message = json.error?.message || message;
  } catch {
    // ignore
  }
  throw new FsError(res.status, code, message);
}

function baseUrl(env: Env): string {
  return `https://firestore.googleapis.com/v1/projects/${projectId(env)}/databases/(default)/documents`;
}

export async function getDoc(env: Env, path: string): Promise<FsDoc | null> {
  const res = await fsFetch(env, `${baseUrl(env)}/${docPath(path)}`);
  if (res.status === 404) return null;
  if (!res.ok) await throwFs(res);
  return docFromJson((await res.json()) as { name: string; updateTime: string; fields?: Record<string, FsValue> });
}

export interface ListResult {
  docs: FsDoc[];
  nextPageToken?: string;
}

export async function getDocs(env: Env, paths: string[]): Promise<Array<FsDoc | null>> {
  if (paths.length === 0) return [];
  const res = await fsFetch(env, `${baseUrl(env)}:batchGet`, {
    method: "POST",
    body: JSON.stringify({ documents: paths.map((p) => docName(env, p)) }),
  });
  if (!res.ok) await throwFs(res);
  const rows = (await res.json()) as Array<{ found?: { name: string; updateTime: string; fields?: Record<string, FsValue> }; missing?: string }>;
  const byName = new Map<string, { found?: { name: string; updateTime: string; fields?: Record<string, FsValue> }; missing?: string }>();
  for (const r of rows) {
    const name = r.found?.name || r.missing;
    if (name) byName.set(name, r);
  }
  return paths.map((p) => {
    const r = byName.get(docName(env, p));
    return r?.found ? docFromJson(r.found) : null;
  });
}

export async function listCollection(
  env: Env,
  collectionPath: string,
  pageSize = 50,
  pageToken?: string,
  orderBy?: string
): Promise<ListResult> {
  const params = new URLSearchParams({ pageSize: String(pageSize) });
  if (pageToken) params.set("pageToken", pageToken);
  if (orderBy) params.set("orderBy", orderBy);
  const res = await fsFetch(env, `${baseUrl(env)}/${docPath(collectionPath)}?${params.toString()}`);
  if (res.status === 404) return { docs: [] };
  if (!res.ok) await throwFs(res);
  const json = (await res.json()) as {
    documents?: Array<{ name: string; updateTime: string; fields?: Record<string, FsValue> }>;
    nextPageToken?: string;
  };
  return {
    docs: (json.documents || []).map(docFromJson),
    nextPageToken: json.nextPageToken,
  };
}

export interface StructuredQuery {
  from: Array<{ collectionId: string; allDescendants?: boolean }>;
  where?: unknown;
  orderBy?: Array<{ field: { fieldPath: string }; direction?: "ASCENDING" | "DESCENDING" }>;
  offset?: number;
  limit?: number;
}

export async function runQuery<T = Record<string, unknown>>(
  env: Env,
  query: StructuredQuery,
  parentPath?: string
): Promise<Array<{ id: string; doc: FsDoc; data: T }>> {
  const url = parentPath
    ? `${baseUrl(env)}/${docPath(parentPath)}:runQuery`
    : `${baseUrl(env)}:runQuery`;
  const res = await fsFetch(env, url, {
    method: "POST",
    body: JSON.stringify({ structuredQuery: query }),
  });
  if (!res.ok) await throwFs(res);
  const rows = (await res.json()) as Array<{
    document?: { name: string; updateTime: string; fields?: Record<string, FsValue> };
  }>;
  const out: Array<{ id: string; doc: FsDoc; data: T }> = [];
  for (const row of rows) {
    if (!row.document) continue;
    const doc = docFromJson(row.document);
    out.push({ id: doc.name.split("/").pop() || "", doc, data: doc.data as T });
  }
  return out;
}

export async function runCount(env: Env, query: StructuredQuery, parentPath?: string): Promise<number> {
  const url = parentPath
    ? `${baseUrl(env)}/${docPath(parentPath)}:runAggregationQuery`
    : `${baseUrl(env)}:runAggregationQuery`;
  const res = await fsFetch(env, url, {
    method: "POST",
    body: JSON.stringify({
      structuredAggregationQuery: {
        structuredQuery: query,
        aggregations: [{ alias: "total", count: { upTo: "100000" } }],
      },
    }),
  });
  if (!res.ok) await throwFs(res);
  const rows = (await res.json()) as Array<{ result?: { aggregateFields?: Record<string, FsValue> } }>;
  for (const row of rows) {
    const total = row.result?.aggregateFields?.total;
    if (total && "integerValue" in total) return Number(total.integerValue);
  }
  return 0;
}

export type Precondition = { updateTime: string } | { exists: boolean };

export interface Write {
  update?: { name: string; fields: Record<string, FsValue> };
  updateMask?: { fieldPaths: string[] };
  currentDocument?: Precondition;
  delete?: string;
  transform?: { document: string; fieldTransforms: Array<{ fieldPath: string; increment: FsValue }> };
}

export async function commit(env: Env, writes: Write[]): Promise<void> {
  if (writes.length === 0) return;
  const res = await fsFetch(env, `${baseUrl(env)}:commit`, {
    method: "POST",
    body: JSON.stringify({ writes }),
  });
  if (!res.ok) await throwFs(res);
}

export function updateWrite(env: Env, path: string, data: Record<string, unknown>, precondition?: Precondition, clearFields?: string[]): Write {
  const fieldPaths = clearFields ? clearFields : Object.keys(data);
  return {
    update: { name: docName(env, path), fields: toFsFields(data) },
    updateMask: { fieldPaths },
    ...(precondition ? { currentDocument: precondition } : {}),
  };
}

export function createWrite(env: Env, path: string, data: Record<string, unknown>): Write {
  return {
    update: { name: docName(env, path), fields: toFsFields(data) },
    currentDocument: { exists: false },
  };
}

export function incrementTransform(env: Env, path: string, deltas: Record<string, number>): Write {
  return {
    transform: {
      document: docName(env, path),
      fieldTransforms: Object.entries(deltas)
        .filter(([, v]) => Number.isFinite(v) && v !== 0)
        .map(([fieldPath, increment]) => ({ fieldPath, increment: toFsValue(increment) })),
    },
  };
}

export async function deleteDoc(env: Env, path: string): Promise<void> {
  await commit(env, [{ delete: docName(env, path) }]);
}

export function idOf(doc: FsDoc): string {
  return doc.name.split("/").pop() || "";
}

export function withId(doc: FsDoc): Record<string, unknown> & { id: string } {
  return { ...doc.data, id: idOf(doc) };
}
