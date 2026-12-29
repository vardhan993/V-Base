import React, { useEffect, useState } from "react";
import { useI18n } from "../shared/i18n";
import { isAuthenticated, signOut } from "../shared/auth";
import { api } from "../shared/api";
import { getStorage, setStorage, STORAGE_KEYS } from "../shared/storage";
import type { MeResponse, Prospect, ContactDetails, CapturedProspect } from "../shared/types";
import { getOfflineQueue, removeQueueItem, updateQueueItem, syncQueue, enqueueCapture, type QueueItem, type QueueStatus } from "../shared/offlineQueue";

const TABS = ["capture", "enrich", "crm", "wallet", "settings", "analytics", "queue"] as const;
type Tab = typeof TABS[number];

export default function App() {
  const { t, lang, setLang } = useI18n();
  const [authed, setAuthed] = useState<boolean | null>(null);
  const [me, setMe] = useState<MeResponse | null>(null);
  const [tab, setTab] = useState<Tab>("capture");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    isAuthenticated().then(async (a) => {
      setAuthed(a);
      if (a) {
        try { setMe(await api.get<MeResponse>("/me")); } catch (e: any) { setError(e?.message); }
      }
    });
  }, []);

  async function signIn(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true); setError("");
    try {
      const { signInWithEmail } = await import("../shared/auth");
      await signInWithEmail(email, password);
      setAuthed(true);
      setMe(await api.get<MeResponse>("/me"));
    } catch (err: any) { setError(err?.message || "Sign in failed"); }
    finally { setLoading(false); }
  }

  if (authed === null) return <div className="p-4">{t("common.loading")}</div>;
  if (!authed) {
    return (
      <div className="p-6 max-w-md mx-auto">
        <h1 className="text-xl font-bold mb-4 bg-gradient-to-r from-cyan-400 to-indigo-400 bg-clip-text text-transparent">{t("app.name")}</h1>
        <form onSubmit={signIn} className="space-y-3">
          <input className="input" type="email" placeholder={t("auth.email")} value={email} onChange={(e) => setEmail(e.target.value)} />
          <input className="input" type="password" placeholder={t("auth.password")} value={password} onChange={(e) => setPassword(e.target.value)} />
          {error && <div className="text-red-400 text-xs">{error}</div>}
          <button className="btn-primary w-full" disabled={loading}>{loading ? t("common.loading") : t("auth.signin")}</button>
        </form>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-screen">
      <header className="px-4 py-3 border-b border-slate-800 flex items-center justify-between">
        <div>
          <div className="text-sm font-bold bg-gradient-to-r from-cyan-400 to-indigo-400 bg-clip-text text-transparent">{t("app.name")}</div>
          <div className="text-xs text-slate-400">{me?.org?.name} · {me?.role}</div>
        </div>
        <button className="text-xs text-slate-400 hover:text-white" onClick={async () => { await signOut(); setAuthed(false); setMe(null); }}>{t("auth.signout")}</button>
      </header>
      <nav className="flex gap-1 px-2 py-2 border-b border-slate-800 overflow-x-auto">
        {TABS.map((tb) => (
          <button key={tb} onClick={() => setTab(tb)} className={`px-3 py-1 rounded-md text-xs whitespace-nowrap ${tab === tb ? "bg-indigo-600 text-white" : "text-slate-300 hover:bg-slate-800"}`}>
            {t(`nav.${tb === "capture" ? "capture" : tb === "enrich" ? "enrich" : tb === "crm" ? "crm" : tb === "wallet" ? "wallet" : tb === "settings" ? "settings" : tb === "analytics" ? "analytics" : "queue"}`)}
          </button>
        ))}
      </nav>
      <main className="flex-1 overflow-y-auto p-4">
        {tab === "capture" && <CaptureTab me={me} />}
        {tab === "enrich" && <EnrichTab me={me} />}
        {tab === "crm" && <CrmTab me={me} />}
        {tab === "wallet" && <WalletTab me={me} />}
        {tab === "settings" && <SettingsTab me={me} lang={lang} setLang={setLang} />}
        {tab === "analytics" && <AnalyticsTab me={me} />}
        {tab === "queue" && <QueueTab me={me} />}
      </main>
    </div>
  );
}

function CaptureTab({ me }: { me: MeResponse | null }) {
  const { t } = useI18n();
  const [capture, setCapture] = useState<CapturedProspect | null>(null);
  const [editing, setEditing] = useState<CapturedProspect | null>(null);
  const [dup, setDup] = useState<any>(null);
  const [crmMatch, setCrmMatch] = useState<any>(null);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState("");
  useEffect(() => {
    (async () => {
      try {
        const last = await getStorage<CapturedProspect>("vbase:lastCapture");
        if (last) {
          setCapture(last);
          setEditing({ ...last });
          // duplicate check
          try {
            if (last.company) {
              const search = await api.get<{ prospects: Prospect[] }>(`/prospects?company=${encodeURIComponent(last.company)}&pageSize=5`);
              const found = search.prospects?.find((p) => p.company?.toLowerCase() === (last.company || "").toLowerCase());
              if (found) setDup(found);
            }
          } catch {}
          try {
            const q = last.fullName || last.email || "";
            if (q) {
              const r = await api.get<{ items: any[] }>(`/crm/contacts?q=${encodeURIComponent(q)}&pageSize=5`);
              const found = (r.items || []).find((c: any) => (last.fullName && String(c.fullName || "").toLowerCase() === String(last.fullName).toLowerCase()) || (last.email && c.email === last.email));
              if (found) setCrmMatch(found);
            }
          } catch {}
          chrome.storage.local.remove("vbase:lastCapture");
        }
      } catch {}
    })();
  }, []);

  async function doCapture() {
    setMsg("");
    const res = await chrome.runtime.sendMessage({ type: "VBASE_CAPTURE_ACTIVE_TAB" });
    if (res?.ok) {
      setCapture(res.data);
      setEditing({ ...res.data });
      // check duplicates in prospects
      try {
        const q = res.data.company || res.data.fullName || "";
        if (q) {
          const search = await api.get<{ prospects: Prospect[] }>(`/prospects?company=${encodeURIComponent(res.data.company || "")}&pageSize=5`);
          const found = search.prospects?.find((p) => p.company?.toLowerCase() === (res.data.company || "").toLowerCase());
          if (found) setDup(found);
        }
      } catch {}
    } else {
      setMsg(res?.error || t("capture.noData"));
    }
  }

  async function saveToCrm() {
    if (!editing) return;
    setSaving(true); setMsg("");
    try {
      const body = {
        fullName: editing.fullName || "Unnamed prospect",
        title: editing.title || "",
        company: editing.company || "",
        email: editing.email || "",
        phone: editing.phone || "",
        linkedinUrl: editing.linkedinUrl || "",
        industry: editing.industry || "",
        city: editing.location || "",
        source: "Chrome extension capture",
        tags: [],
      };
      const r = await api.post<{ id: string; item: any }>("/crm/contacts", body);
      setMsg(`Saved to CRM: ${r.id}`);
    } catch (e: any) {
      if (!navigator.onLine || e?.status === 0) {
        await enqueueCapture(editing as any, me?.user?.uid || "", me?.org?.id || "");
        setMsg("Saved to offline queue. It will sync when online.");
      } else if (e?.code === "DUPLICATE") {
        setCrmMatch(e.details?.duplicate);
        setMsg("Duplicate detected in CRM.");
      } else {
        setMsg(e?.message || "Save failed");
      }
    } finally { setSaving(false); }
  }

  async function previewUnlock(prospectId: string) {
    try {
      const d = await api.get<any>(`/prospects/${prospectId}`);
      alert(`Available fields: ${JSON.stringify(d.availableFields)}\nPrices: ${JSON.stringify(d.fieldPrices)}`);
    } catch (e: any) { alert(e?.message); }
  }

  return (
    <div className="space-y-3">
      <button className="btn-primary w-full" onClick={doCapture}>{t("capture.capturePage")}</button>
      {msg && <div className="text-xs text-cyan-300">{msg}</div>}
      {capture && editing && (
        <div className="card p-3 space-y-2">
          <div className="text-sm font-semibold">{t("capture.title")}</div>
          {dup && (
            <div className="text-xs text-amber-300">Possible duplicate prospect: {dup.maskedName} at {dup.company}</div>
          )}
          {crmMatch && (
            <div className="text-xs text-amber-300">CRM match exists: {crmMatch.fullName} ({crmMatch.id})</div>
          )}
          <label className="text-xs text-slate-400">Full name</label>
          <input className="input" value={editing.fullName || ""} onChange={(e) => setEditing({ ...editing, fullName: e.target.value })} />
          <label className="text-xs text-slate-400">Job title</label>
          <input className="input" value={editing.title || ""} onChange={(e) => setEditing({ ...editing, title: e.target.value })} />
          <label className="text-xs text-slate-400">Company</label>
          <input className="input" value={editing.company || ""} onChange={(e) => setEditing({ ...editing, company: e.target.value })} />
          <label className="text-xs text-slate-400">Email</label>
          <input className="input" value={editing.email || ""} onChange={(e) => setEditing({ ...editing, email: e.target.value })} />
          <label className="text-xs text-slate-400">Phone</label>
          <input className="input" value={editing.phone || ""} onChange={(e) => setEditing({ ...editing, phone: e.target.value })} />
          <label className="text-xs text-slate-400">LinkedIn</label>
          <input className="input" value={editing.linkedinUrl || ""} onChange={(e) => setEditing({ ...editing, linkedinUrl: e.target.value })} />
          <label className="text-xs text-slate-400">Location</label>
          <input className="input" value={editing.location || ""} onChange={(e) => setEditing({ ...editing, location: e.target.value })} />
          <div className="flex gap-2 pt-2">
            <button className="btn-primary flex-1" disabled={saving} onClick={saveToCrm}>{saving ? t("common.loading") : t("capture.saveCrm")}</button>
          </div>
          {dup && (
            <button className="btn-ghost w-full text-xs" onClick={() => previewUnlock(dup.id)}>Preview unlock for duplicate prospect</button>
          )}
        </div>
      )}
    </div>
  );
}

function EnrichTab({ me }: { me: MeResponse | null }) {
  const { t } = useI18n();
  const [prospectId, setProspectId] = useState("");
  const [fields, setFields] = useState<string[]>(["email", "phone"]);
  const [preview, setPreview] = useState<any>(null);
  const [result, setResult] = useState<any>(null);
  const [loading, setLoading] = useState(false);

  async function doPreview() {
    if (!prospectId) return;
    setLoading(true);
    try {
      const d = await api.get<any>(`/prospects/${prospectId}`);
      setPreview(d);
    } catch (e: any) { alert(e?.message); }
    finally { setLoading(false); }
  }

  async function doUnlock() {
    if (!prospectId || fields.length === 0) return;
    setLoading(true);
    try {
      const key = `ext-${crypto.randomUUID()}`;
      const r = await api.post<any>(`/prospects/${prospectId}/unlock-fields`, { fields, idempotencyKey: key }, { "Idempotency-Key": key });
      setResult(r);
    } catch (e: any) { alert(e?.message); }
    finally { setLoading(false); }
  }

  const ALL_FIELDS = ["fullName", "email", "phone", "linkedin"];

  return (
    <div className="space-y-3">
      <div className="text-sm font-semibold">CRM Enrich / Field Unlock</div>
      <input className="input" placeholder="Prospect ID" value={prospectId} onChange={(e) => setProspectId(e.target.value)} />
      <button className="btn-ghost w-full text-xs" onClick={doPreview} disabled={loading}>Preview masked record</button>
      {preview && (
        <div className="card p-3 text-xs space-y-1">
          <div><b>{preview.prospect?.maskedName}</b> — {preview.prospect?.title} at {preview.prospect?.company}</div>
          <div>Available: {(preview.availableFields || []).join(", ")}</div>
          <div>Prices: {JSON.stringify(preview.fieldPrices)}</div>
          <div>Already unlocked: {(preview.unlockedFields || []).join(", ") || "none"}</div>
        </div>
      )}
      <div className="text-xs text-slate-400">Select fields to unlock</div>
      <div className="flex flex-wrap gap-2">
        {ALL_FIELDS.map((f) => (
          <label key={f} className="flex items-center gap-1 text-xs">
            <input type="checkbox" checked={fields.includes(f)} onChange={(e) => {
              setFields(e.target.checked ? [...fields, f] : fields.filter((x) => x !== f));
            }} /> {f}
          </label>
        ))}
      </div>
      <button className="btn-primary w-full" onClick={doUnlock} disabled={loading || fields.length === 0}>
        {loading ? t("common.loading") : `${t("unlock.confirm")} (${fields.length} fields)`}
      </button>
      {result && (
        <div className="card p-3 text-xs space-y-1">
          <div>Charged: {result.charged} credits</div>
          <div>Balance: {result.balance}</div>
          <div>Unlocked fields: {(result.unlockedFields || []).join(", ")}</div>
          {result.contact && (
            <div className="mt-2 space-y-1">
              {Object.entries(result.contact).map(([k, v]) => (
                <div key={k} className="flex justify-between">
                  <span className="text-slate-400">{k}</span>
                  <span className="flex items-center gap-1">
                    <span>{String(v)}</span>
                    <button className="text-cyan-400" onClick={() => navigator.clipboard.writeText(String(v))}>{t("common.copy")}</button>
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function CrmTab({ me }: { me: MeResponse | null }) {
  const { t } = useI18n();
  const [items, setItems] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [collection, setCollection] = useState("contacts");

  async function load() {
    setLoading(true);
    try {
      const r = await api.get<{ items: any[] }>(`/crm/${collection}?pageSize=20`);
      setItems(r.items || []);
    } catch (e: any) { alert(e?.message); }
    finally { setLoading(false); }
  }

  useEffect(() => { load(); }, [collection]);

  return (
    <div className="space-y-3">
      <div className="flex gap-2">
        <select className="input" value={collection} onChange={(e) => setCollection(e.target.value)}>
          {["contacts", "companies", "leads", "opportunities", "tasks"].map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
        <button className="btn-ghost text-xs" onClick={load}>Refresh</button>
      </div>
      {loading && <div className="text-xs">{t("common.loading")}</div>}
      <div className="space-y-2">
        {items.map((it) => (
          <div key={it.id} className="card p-2 text-xs">
            <div className="font-semibold">{it.fullName || it.name || it.title || it.id}</div>
            <div className="text-slate-400">{it.company || it.email || ""}</div>
            <div className="text-slate-500">{it.leadStatus || it.stage || it.status || ""}</div>
          </div>
        ))}
        {items.length === 0 && !loading && <div className="text-xs text-slate-500">No records.</div>}
      </div>
    </div>
  );
}

function WalletTab({ me }: { me: MeResponse | null }) {
  const { t } = useI18n();
  const [ledger, setLedger] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    (async () => {
      setLoading(true);
      try {
        // credits ledger endpoint
        const r = await api.get<{ entries?: any[] }>("/credits/ledger").catch(() => ({ entries: [] }));
        setLedger(r.entries || (Array.isArray(r) ? r : []));
      } catch {}
      finally { setLoading(false); }
    })();
  }, []);

  return (
    <div className="space-y-3">
      <div className="card p-3">
        <div className="text-xs text-slate-400">{t("wallet.balance")}</div>
        <div className="text-2xl font-bold text-cyan-400">{me?.wallet?.balance ?? me?.org?.creditBalance ?? "—"}</div>
        <div className="text-xs text-slate-400 mt-1">Plan: {me?.org?.planId}</div>
      </div>
      <div className="text-sm font-semibold">{t("wallet.recent")}</div>
      {loading && <div className="text-xs">{t("common.loading")}</div>}
      <div className="space-y-1 max-h-64 overflow-y-auto">
        {ledger.slice(0, 20).map((e, i) => (
          <div key={i} className="card p-2 text-xs flex justify-between">
            <span>{e.type || e.reason || "entry"}</span>
            <span className={Number(e.credits) > 0 ? "text-red-400" : "text-green-400"}>{e.credits}</span>
          </div>
        ))}
        {ledger.length === 0 && <div className="text-xs text-slate-500">No transactions.</div>}
      </div>
    </div>
  );
}

function SettingsTab({ me, lang, setLang }: { me: MeResponse | null; lang: string; setLang: (l: string) => void }) {
  const { t } = useI18n();
  const [apiBase, setApiBase] = useState("");
  const [firebaseKey, setFirebaseKey] = useState("");
  const [msg, setMsg] = useState("");

  useEffect(() => {
    (async () => {
      const { getStorage, STORAGE_KEYS } = await import("../shared/storage");
      setApiBase((await getStorage<string>(STORAGE_KEYS.apiBase)) || "");
      setFirebaseKey((await getStorage<string>(STORAGE_KEYS.firebaseApiKey)) || "");
    })();
  }, []);

  async function save() {
    const { setStorage, STORAGE_KEYS } = await import("../shared/storage");
    await setStorage(STORAGE_KEYS.apiBase, apiBase);
    await setStorage(STORAGE_KEYS.firebaseApiKey, firebaseKey);
    setMsg("Saved.");
  }

  return (
    <div className="space-y-3">
      <div>
        <label className="text-xs text-slate-400">{t("settings.apiBase")}</label>
        <input className="input" value={apiBase} onChange={(e) => setApiBase(e.target.value)} placeholder="https://.../api/v1" />
      </div>
      <div>
        <label className="text-xs text-slate-400">{t("settings.firebaseKey")}</label>
        <input className="input" value={firebaseKey} onChange={(e) => setFirebaseKey(e.target.value)} placeholder="AIza..." />
      </div>
      <div>
        <label className="text-xs text-slate-400">{t("settings.language")}</label>
        <select className="input" value={lang} onChange={(e) => setLang(e.target.value)}>
          {["en", "hi", "te", "bn", "mr", "ta"].map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
      </div>
      <button className="btn-primary w-full" onClick={save}>{t("settings.save")}</button>
      {msg && <div className="text-xs text-cyan-300">{msg}</div>}
      <div className="text-xs text-slate-500">Open V-Base dashboard: <a className="text-cyan-400" href="https://v-basedb.web.app" target="_blank">v-basedb.web.app</a></div>
    </div>
  );
}

function AnalyticsTab({ me }: { me: MeResponse | null }) {
  const { t } = useI18n();
  const [overview, setOverview] = useState<any>(null);
  useEffect(() => {
    api.get<any>("/crm/overview").then(setOverview).catch(() => {});
  }, []);
  return (
    <div className="space-y-3">
      <div className="text-sm font-semibold">{t("nav.analytics")}</div>
      {overview ? (
        <div className="grid grid-cols-2 gap-2">
          {Object.entries(overview.counts || {}).map(([k, v]) => (
            <div key={k} className="card p-2 text-xs">
              <div className="text-slate-400">{k}</div>
              <div className="text-lg font-bold">{String(v)}</div>
            </div>
          ))}
        </div>
      ) : <div className="text-xs">{t("common.loading")}</div>}
    </div>
  );
}
function QueueTab({ me }: { me: MeResponse | null }) {
  const { t } = useI18n();
  const [items, setItems] = useState<QueueItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [msg, setMsg] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editData, setEditData] = useState<CapturedProspect | null>(null);

  async function load() {
    setLoading(true);
    try {
      setItems(await getOfflineQueue());
    } catch (e: any) {
      setMsg(e?.message || "Failed to load queue");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
    if (navigator.onLine) {
      void (async () => {
        const r = await syncQueue(me);
        if (r.synced || r.duplicates || r.failed) {
          setMsg(`Synced ${r.synced}, duplicates ${r.duplicates}, failed ${r.failed}.`);
        }
        await load();
      })();
    }
  }, []);

  async function handleSync() {
    setLoading(true);
    setMsg("");
    try {
      const r = await syncQueue(me);
      setMsg(`Synced ${r.synced}, duplicates ${r.duplicates}, failed ${r.failed}.`);
      await load();
    } catch (e: any) {
      setMsg(e?.message || "Sync failed");
    } finally {
      setLoading(false);
    }
  }

  async function handleDelete(localId: string) {
    await removeQueueItem(localId);
    await load();
  }

  function startEdit(item: QueueItem) {
    setEditingId(item.localId);
    setEditData({ ...item.data });
  }

  async function saveEdit() {
    if (!editingId || !editData) return;
    await updateQueueItem(editingId, { data: editData });
    setEditingId(null);
    setEditData(null);
    await load();
  }

  const statusColor = (s: QueueStatus) => {
    if (s === "synced") return "text-green-400";
    if (s === "duplicate") return "text-amber-300";
    if (s === "failed" || s === "needs_review") return "text-red-400";
    if (s === "syncing") return "text-cyan-300";
    return "text-slate-300";
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <div className="text-sm font-semibold">Offline capture queue</div>
        <div className="flex gap-2">
          <button className="btn-ghost text-xs" onClick={load} disabled={loading}>Refresh</button>
          <button className="btn-primary text-xs" onClick={handleSync} disabled={loading || !navigator.onLine}>
            {loading ? t("common.loading") : "Sync now"}
          </button>
        </div>
      </div>
      {!navigator.onLine && <div className="text-xs text-amber-300">You are offline. Items will sync when online.</div>}
      {msg && <div className="text-xs text-cyan-300">{msg}</div>}
      {loading && <div className="text-xs">{t("common.loading")}</div>}
      <div className="space-y-2">
        {items.map((item) => (
          <div key={item.localId} className="card p-3 space-y-2">
            {editingId === item.localId && editData ? (
              <>
                <input className="input" value={editData.fullName || ""} onChange={(e) => setEditData({ ...editData, fullName: e.target.value })} placeholder="Full name" />
                <input className="input" value={editData.company || ""} onChange={(e) => setEditData({ ...editData, company: e.target.value })} placeholder="Company" />
                <input className="input" value={editData.email || ""} onChange={(e) => setEditData({ ...editData, email: e.target.value })} placeholder="Email" />
                <input className="input" value={editData.phone || ""} onChange={(e) => setEditData({ ...editData, phone: e.target.value })} placeholder="Phone" />
                <div className="flex gap-2">
                  <button className="btn-primary flex-1 text-xs" onClick={saveEdit}>Save</button>
                  <button className="btn-ghost flex-1 text-xs" onClick={() => { setEditingId(null); setEditData(null); }}>Cancel</button>
                </div>
              </>
            ) : (
              <>
                <div className="font-semibold text-sm">{item.data.fullName || "Unnamed prospect"}</div>
                <div className="text-xs text-slate-400">{item.data.title || ""} {item.data.company ? `at ${item.data.company}` : ""}</div>
                <div className="text-xs text-slate-500">{item.sourceUrl}</div>
                <div className={`text-xs ${statusColor(item.syncStatus)}`}>Status: {item.syncStatus}{item.serverId ? ` (${item.serverId})` : ""}</div>
                {item.lastError && <div className="text-xs text-red-400">{item.lastError}</div>}
                <div className="flex gap-2 pt-1">
                  <button className="btn-ghost text-xs" onClick={() => startEdit(item)}>Edit</button>
                  <button className="btn-ghost text-xs" onClick={() => handleDelete(item.localId)}>Delete</button>
                </div>
              </>
            )}
          </div>
        ))}
        {items.length === 0 && !loading && <div className="text-xs text-slate-500">No queued captures.</div>}
      </div>
    </div>
  );
}
