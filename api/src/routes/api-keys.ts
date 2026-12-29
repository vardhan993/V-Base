import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../lib/types";
import { ApiError, nowIso, randomId } from "../lib/http";
import { commit, createWrite, getDoc, listCollection, updateWrite } from "../lib/firebase";
import { requireOrg } from "../lib/auth";
import { rateLimit, requireWorkspaceAdmin, writeAudit } from "../lib/access";
import { API_KEY_SCOPES, generateApiKey, hashApiKey } from "../lib/apikey";

const app = new Hono<AppEnv>();

function requireKeyManager(caller: Parameters<typeof requireWorkspaceAdmin>[0]): void {
  requireWorkspaceAdmin(caller, "Only workspace owners and administrators can manage API keys.");
}

app.get("/api-keys", async (c) => {
  const caller = await requireOrg(c);
  requireKeyManager(caller);
  const list = await listCollection(c.env, `orgs/${caller.orgId}/api_keys`, 100);
  const keys = list.docs
    .map((d) => {
      const data = d.data as Record<string, unknown>;
      return {
        id: String(data.keyId || d.name.split("/").pop() || ""),
        name: String(data.name || ""),
        prefix: String(data.prefix || ""),
        scopes: Array.isArray(data.scopes) ? data.scopes : [],
        createdAt: data.createdAt || "",
        createdByEmail: data.createdByEmail || "",
        lastUsedAt: data.lastUsedAt || "",
        revokedAt: data.revokedAt || "",
      };
    })
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  return c.json({ keys, availableScopes: API_KEY_SCOPES });
});

const CreateSchema = z.object({
  name: z.string().trim().min(1).max(80),
  scopes: z.array(z.enum(API_KEY_SCOPES)).optional(),
});

app.post("/api-keys", async (c) => {
  const caller = await requireOrg(c);
  requireKeyManager(caller);
  rateLimit(`apikey-create:${caller.orgId}`, 10, 60_000);
  const body = CreateSchema.parse(await c.req.json().catch(() => ({})));
  const scopes = Array.from(new Set(body.scopes && body.scopes.length > 0 ? body.scopes : ["read" as const]));
  const plaintext = generateApiKey();
  const hash = await hashApiKey(plaintext);
  const keyId = randomId("key");
  const now = nowIso();
  const record = {
    keyId,
    name: body.name,
    prefix: `${plaintext.slice(0, 16)}…`,
    hash,
    scopes,
    orgId: caller.orgId,
    createdBy: caller.uid,
    createdByEmail: caller.email,
    createdByName: caller.user.name || caller.email,
    createdAt: now,
    lastUsedAt: "",
    revokedAt: "",
  };
  await commit(c.env, [
    createWrite(c.env, `api_keys/${hash}`, { ...record, id: keyId }),
    createWrite(c.env, `orgs/${caller.orgId}/api_keys/${keyId}`, record),
  ]);
  await writeAudit(c.env, caller.orgId, caller, "api_key.created", keyId, { name: body.name, scopes, prefix: record.prefix });
  const { hash: _hash, ...safeRecord } = record;
  void _hash;
  return c.json({ ok: true, key: plaintext, record: { ...safeRecord, id: keyId } }, 201);
});

app.delete("/api-keys/:id", async (c) => {
  const caller = await requireOrg(c);
  requireKeyManager(caller);
  const id = c.req.param("id");
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) throw new ApiError(400, "INVALID_ID", "Invalid API key ID.");
  const orgKey = await getDoc(c.env, `orgs/${caller.orgId}/api_keys/${id}`);
  if (!orgKey) throw new ApiError(404, "NOT_FOUND", "API key not found.");
  const hash = String(orgKey.data.hash || "");
  const now = nowIso();
  const writes = [updateWrite(c.env, `orgs/${caller.orgId}/api_keys/${id}`, { revokedAt: now, revokedBy: caller.uid })];
  // The global auth lookup is keyed by hash; update it when it still exists.
  if (hash && (await getDoc(c.env, `api_keys/${hash}`))) {
    writes.push(updateWrite(c.env, `api_keys/${hash}`, { revokedAt: now, revokedBy: caller.uid }));
  }
  await commit(c.env, writes);
  await writeAudit(c.env, caller.orgId, caller, "api_key.revoked", id);
  return c.json({ ok: true });
});

export default app;
