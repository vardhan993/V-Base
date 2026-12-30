import { auth } from "./firebase";

const API_BASE = ((import.meta.env.VITE_API_BASE as string | undefined) || "/api/v1").replace(/\/$/, "");

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: unknown
  ) {
    super(message);
  }
}

export function makeIdempotencyKey(prefix = "req"): string {
  const rand = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return `${prefix}-${rand}`;
}

async function authHeaders(): Promise<Record<string, string>> {
  const user = auth?.currentUser;
  if (!user) return {};
  try {
    const token = await user.getIdToken();
    const supportOrg = sessionStorage.getItem("vbase:support-org");
    return { Authorization: `Bearer ${token}`, ...(supportOrg ? { "X-Support-Org": supportOrg } : {}) };
  } catch {
    return {};
  }
}

interface RequestOptions {
  method?: string;
  body?: unknown;
  headers?: Record<string, string>;
  signal?: AbortSignal;
}

async function request<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = {
    ...(await authHeaders()),
    ...(opts.body !== undefined ? { "Content-Type": "application/json" } : {}),
    ...(opts.headers || {}),
  };
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      method: opts.method || "GET",
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      signal: opts.signal,
      cache: "no-store",
    });
  } catch {
    throw new ApiError(0, "NETWORK", "Cannot reach the V-Base API. Check your connection and try again.");
  }
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  let json: unknown = null;
  if (text) {
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
  }
  if (!res.ok) {
    const err = (json as { error?: { code?: string; message?: string; details?: unknown } } | null)?.error;
    throw new ApiError(res.status, err?.code || "ERROR", err?.message || `Request failed (${res.status}).`, err?.details);
  }
  return json as T;
}

export const api = {
  get: <T>(path: string, signal?: AbortSignal) => request<T>(path, { signal }),
  post: <T>(path: string, body?: unknown, headers?: Record<string, string>) => request<T>(path, { method: "POST", body: body ?? {}, headers }),
  patch: <T>(path: string, body?: unknown) => request<T>(path, { method: "PATCH", body: body ?? {} }),
  put: <T>(path: string, body?: unknown) => request<T>(path, { method: "PUT", body: body ?? {} }),
  del: <T>(path: string, body?: unknown) => request<T>(path, { method: "DELETE", body }),
  upload<T>(path: string, formData: FormData, onProgress?: (percent: number) => void): Promise<T> {
    return authHeaders().then(
      (headers) =>
        new Promise<T>((resolve, reject) => {
          const xhr = new XMLHttpRequest();
          xhr.open("POST", `${API_BASE}${path}`);
          Object.entries(headers).forEach(([k, v]) => xhr.setRequestHeader(k, v));
          xhr.upload.onprogress = (ev) => {
            if (ev.lengthComputable && onProgress) onProgress(Math.round((ev.loaded / ev.total) * 100));
          };
          xhr.onerror = () => reject(new ApiError(0, "NETWORK", "Cannot reach the V-Base API. Check your connection and try again."));
          xhr.onload = () => {
            let json: unknown = null;
            try {
              json = xhr.responseText ? JSON.parse(xhr.responseText) : null;
            } catch {
              json = null;
            }
            if (xhr.status >= 200 && xhr.status < 300) {
              resolve(json as T);
              return;
            }
            const err = (json as { error?: { code?: string; message?: string; details?: unknown } } | null)?.error;
            reject(new ApiError(xhr.status, err?.code || "ERROR", err?.message || `Upload failed (${xhr.status}).`, err?.details));
          };
          xhr.send(formData);
        })
    );
  },
  async download(path: string): Promise<{ blob: Blob; filename: string }> {
    const res = await fetch(`${API_BASE}${path}`, { headers: await authHeaders(), cache: "no-store" });
    if (!res.ok) {
      let message = `Download failed (${res.status}).`;
      let code = "DOWNLOAD_FAILED";
      try {
        const json = (await res.json()) as { error?: { code?: string; message?: string } };
        message = json.error?.message || message;
        code = json.error?.code || code;
      } catch {
        // ignore
      }
      throw new ApiError(res.status, code, message);
    }
    const disposition = res.headers.get("Content-Disposition") || "";
    const match = disposition.match(/filename="?([^";]+)"?/i);
    return { blob: await res.blob(), filename: match?.[1] || "vbase-export" };
  },
};

export function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export async function downloadAndSave(path: string, fallbackName: string): Promise<void> {
  const { blob, filename } = await api.download(path);
  saveBlob(blob, filename || fallbackName);
}
