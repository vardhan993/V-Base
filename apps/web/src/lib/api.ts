// API base: same-origin `/api/v1` by default (local FastAPI via the Vite proxy
// or a same-origin reverse proxy). When the SPA is hosted separately from the
// API - for example a Cloudflare Worker serving `dist/` with the FastAPI
// backend on Render - set VITE_API_BASE to the API origin, e.g.
// https://vbase-api.onrender.com/api/v1
const API_BASE =
  (import.meta.env.VITE_API_BASE as string | undefined)?.replace(/\/$/, "") || "/api/v1";

export type ApiInit = RequestInit & {
  params?: Record<string, string | number | boolean | undefined | null | Array<string | number>>;
  /** Set to false to omit the CSRF header (never needed in practice). */
  csrf?: boolean;
};

const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export class ApiError extends Error {
  status: number;
  data: unknown;
  requestId?: string;

  constructor(message: string, status: number, data: unknown, requestId?: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.data = data;
    this.requestId = requestId;
  }
}

/**
 * Turn a thrown error into a user-visible string safe for JSX rendering.
 *
 * Call sites that already have an `ApiError` still have `err.data` with the
 * raw parsed body if they want to show field-level detail themselves; this
 * helper is for the common case where we just want a single safe error banner.
 *
 * The previous signup/login handlers read `err?.data?.detail` directly and
 * rendered it; when the backend returned a 422 validation array that produced
 * a React crash (objects/arrays are not valid React children). This helper
 * avoids that by only ever returning a string, and by flattening an array
 * detail through `flattenDetail` when the error is an `ApiError` whose message
 * has not already been normalized.
 */
function flattenApiErrorDetail(err: ApiError): string {
  if (typeof err.message === "string" && err.message) return err.message;
  if (err.data && typeof err.data === "object" && "detail" in (err.data as object)) {
    return flattenDetail((err.data as { detail: unknown }).detail);
  }
  return "Request failed";
}

export function normalizeError(err: unknown): string {
  if (err instanceof ApiError) return flattenApiErrorDetail(err);
  if (err && typeof err === "object") {
    const o = err as Record<string, unknown>;
    if (typeof o.message === "string" && o.message) return o.message;
    if (typeof o.detail === "string" && o.detail) return o.detail;
    if (o.data && typeof o.data === "object" && "detail" in (o.data as object)) {
      return flattenDetail((o.data as { detail: unknown }).detail);
    }
  }
  if (typeof err === "string" && err) return err;
  return "Request failed";
}

/**
 * Normalize a server "detail" into a readable string for ApiError.message.
 *
 * FastAPI/HTTPException detail is frequently either a plain string, a list of
 * validation objects ({loc, msg, input, ctx}), or a list of strings. Render all
 * of them as a single string so call sites can safely interpolate them into JSX
 * without hitting "objects are not valid as a React child".
 */
function flattenDetail(detail: unknown): string {
  if (detail === null || detail === undefined) return "Request failed";
  if (typeof detail === "string") return detail;
  if (Array.isArray(detail)) {
    if (detail.length === 0) return "Request failed";
    const parts: string[] = [];
    for (const item of detail) {
      if (item == null) {
        parts.push("Request failed");
        continue;
      }
      if (typeof item === "string") {
        parts.push(item);
        continue;
      }
      if (typeof item === "number" || typeof item === "boolean") {
        parts.push(String(item));
        continue;
      }
      if (typeof item === "object") {
        const o = item as Record<string, unknown>;
        const msg = (o.msg as string | undefined) ?? "Request failed";
        const loc = Array.isArray(o.loc)
          ? o.loc.map((v) => (v != null ? String(v) : "")).filter(Boolean).join(".")
          : "";
        parts.push(loc ? `${loc}: ${msg}` : msg);
        continue;
      }
      parts.push(String(item));
    }
    return parts.join("\n");
  }
  if (typeof detail === "object") {
    try {
      return JSON.stringify(detail);
    } catch {
      return "Request failed";
    }
  }
  return String(detail);
}

function readCookie(name: string): string | null {
  if (typeof document === "undefined") return null;
  const match = document.cookie.match(new RegExp(`(?:^|;\\s*)${name}=([^;]*)`));
  return match ? decodeURIComponent(match[1]) : null;
}

function buildUrl(endpoint: string, params?: ApiInit["params"]): string {
  const url = `${API_BASE}${endpoint}`;
  if (!params) return url;
  const qs = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === "") continue;
    if (Array.isArray(value)) {
      for (const item of value) qs.append(key, String(item));
    } else {
      qs.append(key, String(value));
    }
  }
  const query = qs.toString();
  return query ? `${url}?${query}` : url;
}

async function request(endpoint: string, options: ApiInit = {}) {
  const { params, csrf = true, ...init } = options;
  const method = (init.method || "GET").toUpperCase();
  const url = buildUrl(endpoint, params);
  const isFormData = typeof FormData !== "undefined" && init.body instanceof FormData;

  const headers: Record<string, string> = {
    Accept: "application/json",
    ...(isFormData ? {} : { "Content-Type": "application/json" }),
    ...((init.headers as Record<string, string>) || {}),
  };

  // CSRF double-submit token: the server issues a readable `vbase_csrf` cookie
  // alongside the HttpOnly session cookie, and every unsafe request must echo
  // it back in this header.
  if (csrf && MUTATING.has(method)) {
    const token = readCookie("vbase_csrf");
    if (token) headers["X-CSRF-Token"] = token;
  }

  const response = await fetch(url, { ...init, headers, credentials: "include" });

  const contentType = response.headers.get("content-type") || "";
  const data = contentType.includes("application/json")
    ? await response.json().catch(() => null)
    : await response.text().catch(() => null);

  if (!response.ok) {
    const detail =
      (data && typeof data === "object" && "detail" in (data as object)
        ? flattenDetail((data as { detail: unknown }).detail)
        : null) ||
      (data && typeof data === "object" && "message" in (data as object)
        ? String((data as { message: unknown }).message)
        : null) ||
      response.statusText ||
      "Request failed";
    throw new ApiError(detail, response.status, data, response.headers.get("x-request-id") || undefined);
  }

  return data;
}

function encodeBody(body?: unknown): BodyInit | undefined {
  if (body === undefined || body === null) return undefined;
  if (typeof FormData !== "undefined" && body instanceof FormData) return body;
  if (typeof body === "string") return body;
  return JSON.stringify(body);
}

export const api = {
  get: <T>(endpoint: string, init?: ApiInit) =>
    request(endpoint, { ...init, method: "GET" }) as Promise<T>,
  post: <T>(endpoint: string, body?: unknown, init?: ApiInit) =>
    request(endpoint, { ...init, method: "POST", body: encodeBody(body) }) as Promise<T>,
  patch: <T>(endpoint: string, body?: unknown, init?: ApiInit) =>
    request(endpoint, { ...init, method: "PATCH", body: encodeBody(body) }) as Promise<T>,
  put: <T>(endpoint: string, body?: unknown, init?: ApiInit) =>
    request(endpoint, { ...init, method: "PUT", body: encodeBody(body) }) as Promise<T>,
  delete: <T>(endpoint: string, init?: ApiInit) =>
    request(endpoint, { ...init, method: "DELETE" }) as Promise<T>,
};

/** Download a URL that requires the session cookie. */
export async function downloadFile(endpoint: string, filename: string): Promise<void> {
  const response = await fetch(`${API_BASE}${endpoint}`, { credentials: "include" });
  if (!response.ok) {
    let detail = response.statusText;
    try {
      const body = await response.json();
      detail = body?.detail || detail;
    } catch {
      /* not JSON */
    }
    throw new ApiError(detail || "Download failed", response.status, null);
  }
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

export const apiBase = API_BASE;
