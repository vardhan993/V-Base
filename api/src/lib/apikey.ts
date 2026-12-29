// API key helpers and scope mapping. Keys are stored as SHA-256 hashes only.
// Plaintext keys are shown once at creation and never stored.

import type { Permission } from "./types";

export const API_KEY_SCOPES = ["read", "crm.write", "unlock", "exports", "credits", "crm.pii"] as const;
export type ApiKeyScope = (typeof API_KEY_SCOPES)[number];

export function generateApiKey(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  const token = btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return `vb_live_${token}`;
}

export async function hashApiKey(key: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

const SCOPE_PERMISSIONS: Partial<Record<Permission, ApiKeyScope[]>> = {
  "prospect.search": ["read"],
  "contact.view": ["read", "crm.pii"],
  "crm.read": ["read"],
  "crm.write": ["crm.write"],
  "prospect.unlock": ["unlock"],
  "prospect.export": ["exports"],
  "credits.view": ["credits"],
};

export function apiKeyAllows(scopes: string[] | undefined, permission: Permission): boolean {
  const allowed = SCOPE_PERMISSIONS[permission];
  if (!allowed) return false;
  return allowed.some((s) => Boolean(scopes && scopes.includes(s)));
}
