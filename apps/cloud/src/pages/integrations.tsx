import { useCallback, useEffect, useState, type FormEvent } from "react";
import { CheckCircle2, Copy, KeyRound, Plug, Send, Trash2 } from "lucide-react";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { toast } from "@/lib/toast";
import { Alert, Badge, Button, Card, EmptyState, Field, Input, PageHeader } from "@/components/ui";
import { formatDate } from "@/lib/utils";

interface CatalogItem {
  id: string;
  name: string;
  category: string;
  description: string;
  status: "available" | "configurable" | "requires_credentials";
  requiredConfig: string[];
}
interface WebhookInfo {
  url: string;
  enabled: boolean;
  secretMasked: string;
  hasSecret: boolean;
  updatedAt: string;
  updatedByEmail?: string;
}
interface IntegrationLog {
  id: string;
  integration: string;
  event: string;
  url: string;
  ok: boolean;
  status: number;
  error: string;
  createdAt: string;
}
interface WebhookDelivery {
  id: string;
  event: string;
  status: "pending" | "delivered" | "retrying" | "failed";
  attempts: number;
  maxAttempts: number;
  lastStatus: number;
  lastError: string;
  createdAt: string;
  lastAttemptAt: string;
  nextAttemptAt: string;
  deliveredAt: string;
}
interface WebhookEventInfo {
  id: string;
  label: string;
  description: string;
}
interface ApiKeyRecord {
  id: string;
  name: string;
  prefix: string;
  scopes: string[];
  createdAt: string;
  createdByEmail: string;
  lastUsedAt: string;
  revokedAt: string;
}
interface IntegrationsResponse {
  catalog: CatalogItem[];
  webhook: WebhookInfo | null;
  logs: IntegrationLog[];
  deliveries: WebhookDelivery[];
  events: WebhookEventInfo[];
  note: string;
}

const DELIVERY_TONES: Record<string, "green" | "amber" | "red" | "indigo"> = {
  delivered: "green",
  retrying: "amber",
  failed: "red",
  pending: "indigo",
};

const SCOPES: Array<{ key: string; label: string; hint: string }> = [
  { key: "read", label: "Read", hint: "Search masked prospects and read CRM records" },
  { key: "crm.write", label: "CRM write", hint: "Create and update CRM records and tasks" },
  { key: "unlock", label: "Unlock fields", hint: "Unlock prospect fields and spend credits when confirmed" },
  { key: "exports", label: "Exports", hint: "Export workspace data" },
  { key: "credits", label: "Credits", hint: "View wallet and credit ledger" },
  { key: "crm.pii", label: "CRM contact PII", hint: "See unmasked contact details in CRM responses" },
];

const STATUS_TONES: Record<string, "green" | "indigo" | "amber"> = {
  available: "green",
  configurable: "indigo",
  requires_credentials: "amber",
};
const STATUS_LABELS: Record<string, string> = {
  available: "Available",
  configurable: "Configurable",
  requires_credentials: "Requires credentials",
};

export function IntegrationsPage() {
  const { me } = useAuth();
  const [data, setData] = useState<IntegrationsResponse | null>(null);
  const [keys, setKeys] = useState<ApiKeyRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [url, setUrl] = useState("");
  const [secret, setSecret] = useState("");
  const [enabled, setEnabled] = useState(true);
  const [savingWebhook, setSavingWebhook] = useState(false);
  const [testingWebhook, setTestingWebhook] = useState(false);
  const [retryingId, setRetryingId] = useState("");
  const [keyName, setKeyName] = useState("");
  const [keyScopes, setKeyScopes] = useState<string[]>(["read"]);
  const [creatingKey, setCreatingKey] = useState(false);
  const [newKey, setNewKey] = useState("");
  const [keyBusy, setKeyBusy] = useState(false);

  const canManage = me?.role === "owner" || me?.role === "admin";
  const apiBase = ((import.meta.env.VITE_API_BASE as string | undefined) || "/api/v1").replace(/\/$/, "");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await api.get<IntegrationsResponse>("/integrations");
      setData(res);
      if (res.webhook) {
        setUrl(res.webhook.url || "");
        setEnabled(res.webhook.enabled);
      }
      if (canManage) {
        const k = await api.get<{ keys: ApiKeyRecord[] }>("/api-keys").catch(() => ({ keys: [] }));
        setKeys(k.keys || []);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load integrations.");
    } finally {
      setLoading(false);
    }
  }, [canManage]);

  useEffect(() => {
    void load();
  }, [load]);

  const saveWebhook = async (e: FormEvent) => {
    e.preventDefault();
    if (!url.trim()) return;
    setSavingWebhook(true);
    try {
      await api.put("/integrations/webhook", { url: url.trim(), secret: secret.trim() || undefined, enabled });
      setSecret("");
      toast("Webhook saved.", "success");
      await load();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not save the webhook.", "error");
    } finally {
      setSavingWebhook(false);
    }
  };

  const testWebhook = async () => {
    setTestingWebhook(true);
    try {
      const res = await api.post<{ ok: boolean; status: number; error: string }>("/integrations/webhook/test");
      toast(res.ok ? `Test event delivered (HTTP ${res.status}).` : `Test failed: ${res.error || `HTTP ${res.status}`}`, res.ok ? "success" : "error");
      await load();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Webhook test failed.", "error");
    } finally {
      setTestingWebhook(false);
    }
  };

  const retryDelivery = async (id: string) => {
    setRetryingId(id);
    try {
      const res = await api.post<{ ok: boolean; delivery: WebhookDelivery }>(`/integrations/webhook/deliveries/${id}/retry`);
      toast(res.ok ? "Event delivered." : `Retry failed: ${res.delivery.lastError || `HTTP ${res.delivery.lastStatus}`}`, res.ok ? "success" : "error");
      await load();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not retry the delivery.", "error");
    } finally {
      setRetryingId("");
    }
  };

  const disableWebhook = async () => {
    try {
      await api.del("/integrations/webhook");
      toast("Webhook disabled.", "info");
      await load();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not disable the webhook.", "error");
    }
  };

  const createKey = async (e: FormEvent) => {
    e.preventDefault();
    if (!keyName.trim() || keyScopes.length === 0) return;
    setCreatingKey(true);
    try {
      const res = await api.post<{ key: string }>("/api-keys", { name: keyName.trim(), scopes: keyScopes });
      setNewKey(res.key);
      setKeyName("");
      toast("API key created. Copy it now — it is shown only once.", "success");
      await load();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not create the API key.", "error");
    } finally {
      setCreatingKey(false);
    }
  };

  const revokeKey = async (id: string) => {
    setKeyBusy(true);
    try {
      await api.del(`/api-keys/${id}`);
      toast("API key revoked.", "info");
      await load();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not revoke the API key.", "error");
    } finally {
      setKeyBusy(false);
    }
  };

  const copy = async (value: string, label: string) => {
    try {
      await navigator.clipboard.writeText(value);
      toast(`${label} copied.`, "success");
    } catch {
      toast("Copy failed. Select the text manually.", "error");
    }
  };

  const grouped = (data?.catalog || []).reduce<Record<string, CatalogItem[]>>((acc, item) => {
    acc[item.category] = [...(acc[item.category] || []), item];
    return acc;
  }, {});

  return (
    <div>
      <PageHeader
        title="Integrations & API"
        subtitle="Connect V-Base to your stack with scoped API keys, the MCP server and signed webhooks. Third-party connectors are listed with their real credential requirements."
      />

      {error && <Alert tone="error" className="mb-4">{error}</Alert>}
      {loading && !data && <Card className="p-8 text-center text-sm text-slate-500">Loading integrations…</Card>}

      {data && (
        <>
          <Alert tone="info" className="mb-5" title="Honest connector status">{data.note}</Alert>

          <Card className="mb-5 p-5">
            <div className="mb-3 flex items-center gap-2">
              <span className="ai-pill flex h-9 w-9 items-center justify-center rounded-xl text-indigo-500"><Plug className="h-4 w-4" /></span>
              <div>
                <h2 className="text-sm font-bold text-slate-900">Integration Marketplace</h2>
                <p className="text-xs text-slate-500">Architecture-ready categories. Connect the ones you have credentials for.</p>
              </div>
            </div>
            <div className="space-y-4">
              {Object.entries(grouped).map(([category, items]) => (
                <div key={category}>
                  <p className="mb-2 text-[10px] font-bold uppercase tracking-[0.16em] text-slate-400">{category}</p>
                  <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                    {items.map((item) => (
                      <div key={item.id} className="rounded-2xl border border-slate-200 bg-white/60 p-3">
                        <div className="flex items-start justify-between gap-2">
                          <p className="text-sm font-bold text-slate-900">{item.name}</p>
                          <Badge tone={STATUS_TONES[item.status]}>{STATUS_LABELS[item.status]}</Badge>
                        </div>
                        <p className="mt-1 text-xs text-slate-500">{item.description}</p>
                        <p className="mt-2 text-[10px] text-slate-400">Needs: {item.requiredConfig.join(", ")}</p>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </Card>

          <div className="mb-5 grid gap-5 lg:grid-cols-2">
            <Card className="p-5">
              <h2 className="text-sm font-bold text-slate-900">Webhook (signed outbound events)</h2>
              <p className="mt-1 text-xs text-slate-500">Save an HTTPS endpoint to receive real workspace events with retries. Signature: <code className="rounded bg-slate-100 px-1">X-V-Base-Signature: sha256=HMAC_SHA256(secret, timestamp + "." + body)</code>. Send <code className="rounded bg-slate-100 px-1">X-V-Base-Timestamp</code> back with the raw body to verify it.</p>
              {!canManage && <p className="mt-3 text-xs text-amber-600">Only workspace owners and administrators can change the webhook.</p>}
              <form onSubmit={saveWebhook} className="mt-3 space-y-3">
                <Field label="Endpoint URL">
                  <Input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://example.com/vbase-webhook" disabled={!canManage} />
                </Field>
                <Field label="Signing secret" hint={data.webhook?.hasSecret ? `A secret is saved (${data.webhook.secretMasked}). Leave empty to keep it.` : "At least 8 characters."}>
                  <Input value={secret} onChange={(e) => setSecret(e.target.value)} placeholder="Enter signing secret" type="password" autoComplete="new-password" disabled={!canManage} />
                </Field>
                <label className="flex items-center gap-2 text-xs text-slate-600">
                  <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} disabled={!canManage} className="h-4 w-4 rounded border-slate-300 text-indigo-600" />
                  Enabled
                </label>
                <div className="flex flex-wrap gap-2">
                  <Button type="submit" loading={savingWebhook} disabled={!canManage || !url.trim()}>Save webhook</Button>
                  <Button type="button" variant="outline" loading={testingWebhook} disabled={!canManage || !data.webhook?.enabled} onClick={() => void testWebhook()}>
                    <Send className="h-4 w-4" /> Send test event
                  </Button>
                  {data.webhook?.enabled && <Button type="button" variant="outline" onClick={() => void disableWebhook()} disabled={!canManage}>Disable</Button>}
                </div>
              </form>
              {data.events.length > 0 && (
                <div className="mt-4">
                  <p className="mb-1.5 text-[11px] font-bold uppercase tracking-wider text-slate-500">Events sent to this endpoint</p>
                  <div className="flex flex-wrap gap-1.5">
                    {data.events.filter((ev) => ev.id !== "webhook.test").map((ev) => (
                      <span key={ev.id} title={ev.description} className="rounded-full bg-indigo-50 px-2 py-0.5 text-[10px] font-semibold text-indigo-700">{ev.label} <code className="font-normal text-indigo-400">{ev.id}</code></span>
                    ))}
                  </div>
                </div>
              )}
              {data.deliveries.length > 0 && (
                <div className="mt-4">
                  <p className="mb-1.5 text-[11px] font-bold uppercase tracking-wider text-slate-500">Event deliveries and retries</p>
                  <div className="max-h-56 space-y-1.5 overflow-y-auto">
                    {data.deliveries.map((d) => (
                      <div key={d.id} className="rounded-lg bg-slate-50 px-2.5 py-2 text-[11px]">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="flex items-center gap-1.5">
                            <Badge tone={DELIVERY_TONES[d.status] || "indigo"}>{d.status}</Badge>
                            <span className="font-semibold text-slate-700">{d.event}</span>
                            <span className="text-slate-400">attempt {d.attempts}/{d.maxAttempts}{d.lastStatus ? ` · HTTP ${d.lastStatus}` : ""}</span>
                          </span>
                          <span className="flex items-center gap-2">
                            <span className="text-slate-400">{formatDate(d.createdAt, true)}</span>
                            {canManage && d.status !== "delivered" && d.status !== "pending" && (
                              <Button size="sm" variant="outline" loading={retryingId === d.id} onClick={() => void retryDelivery(d.id)}>Retry</Button>
                            )}
                          </span>
                        </div>
                        {d.lastError && <p className="mt-1 text-red-600">{d.lastError}</p>}
                        {d.status === "retrying" && d.nextAttemptAt && <p className="mt-0.5 text-amber-600">Next automatic retry: {formatDate(d.nextAttemptAt, true)}</p>}
                      </div>
                    ))}
                  </div>
                </div>
              )}
              {data.logs.length > 0 && (
                <div className="mt-4">
                  <p className="mb-1.5 text-[11px] font-bold uppercase tracking-wider text-slate-500">Recent attempts (test and events)</p>
                  <div className="max-h-40 space-y-1 overflow-y-auto">
                    {data.logs.map((log) => (
                      <div key={log.id} className="flex items-center justify-between gap-2 rounded-lg bg-slate-50 px-2 py-1.5 text-[11px]">
                        <span className="flex items-center gap-1.5">
                          {log.ok ? <CheckCircle2 className="h-3 w-3 text-emerald-500" /> : <span className="h-2 w-2 rounded-full bg-red-500" />}
                          <span className="font-semibold text-slate-700">{log.event}</span>
                          <span className="text-slate-400">{log.status ? `HTTP ${log.status}` : log.error}</span>
                        </span>
                        <span className="text-slate-400">{formatDate(log.createdAt, true)}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </Card>

            <Card className="p-5">
              <div className="flex items-center gap-2">
                <span className="ai-pill flex h-9 w-9 items-center justify-center rounded-xl text-indigo-500"><KeyRound className="h-4 w-4" /></span>
                <div>
                  <h2 className="text-sm font-bold text-slate-900">API keys</h2>
                  <p className="text-xs text-slate-500">Scoped keys for the REST API and MCP server. Same masking and audit rules apply.</p>
                </div>
              </div>
              {!canManage ? (
                <p className="mt-3 text-xs text-amber-600">Only workspace owners and administrators can manage API keys.</p>
              ) : (
                <>
                  <form onSubmit={createKey} className="mt-3 space-y-3">
                    <Field label="Key name">
                      <Input value={keyName} onChange={(e) => setKeyName(e.target.value)} placeholder="e.g. HubSpot sync" />
                    </Field>
                    <div>
                      <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-500">Scopes</p>
                      <div className="grid gap-1.5 sm:grid-cols-2">
                        {SCOPES.map((s) => {
                          const on = keyScopes.includes(s.key);
                          return (
                            <button
                              key={s.key}
                              type="button"
                              onClick={() => setKeyScopes((prev) => (on ? prev.filter((x) => x !== s.key) : [...prev, s.key]))}
                              className={`rounded-xl border px-2.5 py-1.5 text-left text-xs transition-colors ${on ? "border-indigo-500 bg-indigo-50 text-indigo-900" : "border-slate-200 text-slate-600 hover:border-indigo-300"}`}
                            >
                              <span className="block font-semibold">{s.label}</span>
                              <span className="text-[10px] text-slate-400">{s.hint}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                    <Button type="submit" loading={creatingKey} disabled={!keyName.trim() || keyScopes.length === 0}>Create API key</Button>
                  </form>
                  {newKey && (
                    <div className="mt-3 rounded-xl border border-emerald-200 bg-emerald-50 p-3">
                      <p className="text-xs font-bold text-emerald-800">New API key — copy it now. It will not be shown again.</p>
                      <div className="mt-1.5 flex items-center gap-2">
                        <code className="min-w-0 flex-1 break-all rounded-lg bg-white px-2 py-1 text-[11px] text-slate-800">{newKey}</code>
                        <Button size="sm" variant="outline" onClick={() => void copy(newKey, "API key")}><Copy className="h-3.5 w-3.5" /> Copy</Button>
                      </div>
                    </div>
                  )}
                  <div className="mt-4 space-y-2">
                    {keys.length === 0 && <p className="text-xs text-slate-400">No API keys yet.</p>}
                    {keys.map((k) => (
                      <div key={k.id} className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs ${k.revokedAt ? "border-slate-200 opacity-60" : "border-slate-200 bg-white/70"}`}>
                        <div className="min-w-0">
                          <p className="font-bold text-slate-800">{k.name} {k.revokedAt && <Badge tone="red">revoked</Badge>}</p>
                          <p className="text-slate-500"><code>{k.prefix}</code> · {k.scopes.join(", ")}</p>
                          <p className="text-[10px] text-slate-400">Created {formatDate(k.createdAt, true)}{k.lastUsedAt ? ` · last used ${formatDate(k.lastUsedAt, true)}` : ""}</p>
                        </div>
                        {!k.revokedAt && (
                          <Button size="sm" variant="outline" loading={keyBusy} onClick={() => void revokeKey(k.id)}><Trash2 className="h-3.5 w-3.5" /> Revoke</Button>
                        )}
                      </div>
                    ))}
                  </div>
                </>
              )}
            </Card>
          </div>

          <Card className="p-5">
            <h2 className="text-sm font-bold text-slate-900">API & MCP documentation</h2>
            <p className="mt-1 text-xs text-slate-500">Use a scoped API key as a Bearer token. The API runs at <code className="rounded bg-slate-100 px-1">{apiBase}</code>.</p>
            <div className="mt-3 grid gap-4 lg:grid-cols-2">
              <div>
                <p className="mb-1.5 text-[11px] font-bold uppercase tracking-wider text-slate-500">REST examples</p>
                <pre className="overflow-x-auto rounded-xl bg-slate-950 p-3 text-[11px] leading-relaxed text-slate-100">{`# Search masked prospects
curl -H "Authorization: Bearer vb_live_..." \\
  "${apiBase}/prospects?industry=SaaS&country=India"

# Search CRM records (needs read scope)
curl -H "Authorization: Bearer vb_live_..." \\
  "${apiBase}/crm/search?q=acme"

# Wallet balance (needs credits scope)
curl -H "Authorization: Bearer vb_live_..." \\
  "${apiBase}/credits"

# Create a CRM task (needs crm.write scope)
curl -X POST -H "Authorization: Bearer vb_live_..." \\
  -H "Content-Type: application/json" \\
  -d '{"title":"Follow up with lead"}' \\
  "${apiBase}/crm/tasks"`}</pre>
                <p className="mt-2 text-[10px] text-slate-400">Credits are never spent by an API key unless the key has the unlock scope and the request follows the normal unlock rules.</p>
              </div>
              <div>
                <p className="mb-1.5 text-[11px] font-bold uppercase tracking-wider text-slate-500">MCP server (HTTP JSON-RPC)</p>
                <pre className="overflow-x-auto rounded-xl bg-slate-950 p-3 text-[11px] leading-relaxed text-slate-100">{`POST ${apiBase}/mcp
Authorization: Bearer vb_live_...

{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "tools/call",
  "params": {
    "name": "search_prospects",
    "arguments": { "industry": "SaaS", "country": "India", "limit": 5 }
  }
}`}</pre>
                <p className="mt-2 text-[10px] text-slate-400">Tools: search_prospects, find_companies, search_crm, create_crm_task, summarize_sales_activity, verify_email, verify_phone, enrich_preview. All tools keep contact masking and workspace isolation. enrich_preview never spends credits.</p>
              </div>
            </div>
          </Card>
        </>
      )}
      {!loading && !data && !error && (
        <EmptyState icon={<Plug className="h-5 w-5" />} title="Integrations unavailable" body="Refresh the page to try again." />
      )}
    </div>
  );
}
