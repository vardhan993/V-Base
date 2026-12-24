import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import {
  Briefcase,
  Building2,
  Check,
  ChevronLeft,
  ChevronRight,
  Filter,
  Globe,
  Link2,
  Lock,
  Mail,
  MapPin,
  Phone,
  Save,
  Search,
  SlidersHorizontal,
  Trash2,
  Unlock,
  UserCheck,
  X,
} from "lucide-react";
import { api, ApiError, makeIdempotencyKey } from "@/lib/api";
import { buildUnlockRequest } from "@/lib/unlock-request";
import { useAuth } from "@/lib/auth";
import { toast } from "@/lib/toast";
import { Alert, Badge, Button, Card, EmptyState, Field, Input, Modal, Select, Skeleton, buttonClasses, statusTone } from "@/components/ui";
import type { ContactDetails, Prospect } from "@/lib/types";
import { cn } from "@/lib/utils";
import { Link } from "react-router-dom";

interface SearchResponse {
  prospects: Prospect[];
  page: number;
  pageSize: number;
  total: number;
  hasMore: boolean;
  unlockCost: number;
}

interface UnlockResponse {
  ok: boolean;
  alreadyUnlocked: boolean;
  charged: number;
  balance: number;
  prospect: Prospect;
  contact: ContactDetails | null;
}

const QUICK_FILTERS = [
  { key: "hasEmail", label: "Has email" },
  { key: "hasPhone", label: "Has phone" },
  { key: "hasLinkedIn", label: "Has LinkedIn" },
];

function CompletenessBar({ value }: { value: number }) {
  return (
    <div className="flex items-center gap-2">
      <div className="h-1.5 flex-1 rounded-full bg-slate-100">
        <div className={cn("h-1.5 rounded-full", value >= 75 ? "bg-emerald-500" : value >= 45 ? "bg-amber-500" : "bg-slate-400")} style={{ width: `${Math.max(4, value)}%` }} />
      </div>
      <span className="text-[10px] font-semibold text-slate-500">{value}%</span>
    </div>
  );
}

function ProspectCard({
  prospect,
  selected,
  onSelect,
  unlockedContact,
  unlocking,
  onUnlock,
  onAddToCrm,
  addedToCrm,
  onOpen,
}: {
  prospect: Prospect;
  selected: boolean;
  onSelect: (checked: boolean) => void;
  unlockedContact?: ContactDetails | null;
  unlocking: boolean;
  onUnlock: () => void;
  onAddToCrm?: () => void;
  addedToCrm?: boolean;
  onOpen: () => void;
}) {
  const unlocked = Boolean(unlockedContact);
  return (
    <Card className={cn("flex flex-col p-4 transition-shadow hover:shadow-md", selected && "ring-2 ring-indigo-500/40")}>
      <div className="flex items-start gap-3">
        <input type="checkbox" checked={selected} onChange={(e) => onSelect(e.target.checked)} className="mt-1 h-4 w-4 rounded border-slate-300 text-indigo-600" aria-label={`Select ${prospect.maskedName}`} />
        <button onClick={onOpen} className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-indigo-100 text-sm font-bold text-indigo-700" aria-label="Open prospect preview">
          {prospect.maskedName.slice(0, 1) || "?"}
        </button>
        <div className="min-w-0 flex-1">
          <button onClick={onOpen} className="block w-full text-left">
            <p className="truncate text-sm font-bold text-slate-900">
              {unlocked ? unlockedContact?.fullName : prospect.maskedName || "Masked prospect"}
            </p>
            <p className="truncate text-xs text-slate-500">
              {[unlocked ? unlockedContact?.title : prospect.title, unlocked ? unlockedContact?.company : prospect.company].filter(Boolean).join(" · ") || "Role not provided"}
            </p>
          </button>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-500">
            {prospect.industry && <span className="inline-flex items-center gap-1"><Briefcase className="h-3 w-3" /> {prospect.industry}</span>}
            {(prospect.city || prospect.country) && <span className="inline-flex items-center gap-1"><MapPin className="h-3 w-3" /> {[prospect.city, prospect.country].filter(Boolean).join(", ")}</span>}
            {prospect.companySize && <span className="inline-flex items-center gap-1"><Building2 className="h-3 w-3" /> {prospect.companySize}</span>}
            {prospect.domain && <span className="inline-flex items-center gap-1"><Globe className="h-3 w-3" /> {prospect.domain}</span>}
          </div>
        </div>
        {unlocked ? (
          <Badge tone="green"><Check className="h-3 w-3" /> Unlocked</Badge>
        ) : (
          <Badge tone="indigo">{prospect.unlockCost} credits</Badge>
        )}
      </div>

      <div className="mt-3 grid gap-1.5 rounded-xl bg-slate-50 p-3 text-xs">
        {unlocked && unlockedContact ? (
          <>
            {unlockedContact.email && (
              <a href={`mailto:${unlockedContact.email}`} className="flex items-center gap-2 text-slate-700 hover:text-indigo-700"><Mail className="h-3.5 w-3.5 text-slate-400" /> {unlockedContact.email}</a>
            )}
            {unlockedContact.phone && (
              <a href={`tel:${unlockedContact.phone}`} className="flex items-center gap-2 text-slate-700 hover:text-indigo-700"><Phone className="h-3.5 w-3.5 text-slate-400" /> {unlockedContact.phone}</a>
            )}
            {unlockedContact.linkedinUrl && (
              <a href={unlockedContact.linkedinUrl} target="_blank" rel="noreferrer" className="flex items-center gap-2 truncate text-slate-700 hover:text-indigo-700"><Link2 className="h-3.5 w-3.5 text-slate-400" /> {unlockedContact.linkedinUrl}</a>
            )}
          </>
        ) : (
          <>
            <p className="flex items-center gap-2 text-slate-600">
              <Mail className="h-3.5 w-3.5 text-slate-400" />
              {prospect.hasEmail ? <span className="font-mono">{prospect.emailMasked}</span> : <span className="text-slate-400">Email not available</span>}
              {prospect.hasEmail && <Badge tone="green" className="ml-auto">Available</Badge>}
            </p>
            <p className="flex items-center gap-2 text-slate-600">
              <Phone className="h-3.5 w-3.5 text-slate-400" />
              {prospect.hasPhone ? <span className="font-mono">{prospect.phoneMasked}</span> : <span className="text-slate-400">Phone not available</span>}
              {prospect.hasPhone && <Badge tone="green" className="ml-auto">Available</Badge>}
            </p>
            <p className="flex items-center gap-2 text-slate-600">
              <Link2 className="h-3.5 w-3.5 text-slate-400" />
              {prospect.hasLinkedIn ? <span className="truncate font-mono">{prospect.linkedinMasked}</span> : <span className="text-slate-400">LinkedIn not available</span>}
            </p>
          </>
        )}
      </div>

      <div className="mt-3 space-y-2">
        <div>
          <div className="flex items-center justify-between text-[10px] font-semibold uppercase tracking-wide text-slate-400">
            <span>Data completeness</span>
            <span>{prospect.source || "unknown source"}</span>
          </div>
          <CompletenessBar value={prospect.completeness} />
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge tone={statusTone(prospect.verificationStatus)}>{prospect.verificationStatus}</Badge>
          {prospect.seniority && <Badge>{prospect.seniority}</Badge>}
          {prospect.department && <Badge>{prospect.department}</Badge>}
          {prospect.tags.slice(0, 3).map((t) => <Badge key={t}>#{t}</Badge>)}
        </div>
      </div>

      <div className="mt-4 flex flex-wrap gap-2">
        {unlocked ? (
          <>
            {onAddToCrm && (
              <Button size="sm" variant={addedToCrm ? "outline" : "primary"} onClick={onAddToCrm} disabled={addedToCrm}>
                {addedToCrm ? <><Check className="h-3.5 w-3.5" /> In CRM</> : <><UserCheck className="h-3.5 w-3.5" /> Add to CRM</>}
              </Button>
            )}
            <Link to="/app/unlocked" className={buttonClasses("outline", "sm")}>Open unlocked list</Link>
          </>
        ) : (
          <Button size="sm" className="flex-1" loading={unlocking} onClick={onUnlock}>
            <Unlock className="h-3.5 w-3.5" /> Unlock Contact — {prospect.unlockCost} Credits
          </Button>
        )}
      </div>
    </Card>
  );
}

export function ProspectsPage() {
  const { me, refreshMe } = useAuth();
  const [params, setParams] = useSearchParams();
  const [data, setData] = useState<SearchResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [showFilters, setShowFilters] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [unlockedMap, setUnlockedMap] = useState<Record<string, ContactDetails>>({});
  const [addedMap, setAddedMap] = useState<Record<string, boolean>>({});
  const [unlockingId, setUnlockingId] = useState<string | null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [creditModal, setCreditModal] = useState<{ required: number; balance: number } | null>(null);
  const [detail, setDetail] = useState<Prospect | null>(null);
  const [saved, setSaved] = useState<Array<{ id: string; name: string; params: string }>>([]);
  const [saveName, setSaveName] = useState("");
  const [saveOpen, setSaveOpen] = useState(false);
  const searchInput = useRef<HTMLInputElement>(null);

  const query = params.get("q") || "";
  const page = Math.max(1, Number(params.get("page") || 1));

  const updateParams = useCallback(
    (changes: Record<string, string | null>) => {
      const next = new URLSearchParams(params);
      for (const [k, v] of Object.entries(changes)) {
        if (v === null || v === "") next.delete(k);
        else next.set(k, v);
      }
      if (!("page" in changes)) next.delete("page");
      setParams(next, { replace: true });
    },
    [params, setParams]
  );

  const apiQuery = useMemo(() => {
    const qs = new URLSearchParams();
    for (const key of ["q", "industry", "country", "city", "state", "company", "domain", "seniority", "department", "hasEmail", "hasPhone", "hasLinkedIn", "source", "verification", "tag", "category", "minCompleteness", "sort", "page", "pageSize"]) {
      const v = params.get(key);
      if (v) qs.set(key, v);
    }
    if (!qs.get("pageSize")) qs.set("pageSize", "12");
    return qs.toString();
  }, [params]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError("");
    const timer = window.setTimeout(() => {
      api
        .get<SearchResponse>(`/prospects?${apiQuery}`)
        .then((res) => {
          if (!cancelled) setData(res);
        })
        .catch((e) => {
          if (!cancelled) setError(e instanceof Error ? e.message : "Search failed.");
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [apiQuery]);

  useEffect(() => {
    api.get<{ savedSearches: Array<{ id: string; name: string; params: string }> }>("/prospects/saved-searches").then((r) => setSaved(r.savedSearches || [])).catch(() => undefined);
  }, []);

  useEffect(() => {
    const openId = params.get("open");
    if (!openId) return;
    api
      .get<{ prospect: Prospect; unlocked: boolean; contact: ContactDetails | null }>(`/prospects/${openId}`)
      .then((r) => {
        setDetail(r.prospect);
        if (r.unlocked && r.contact) setUnlockedMap((m) => ({ ...m, [openId]: r.contact as ContactDetails }));
      })
      .catch(() => undefined);
  }, [params]);

  // Mark prospects already unlocked by this workspace.
  useEffect(() => {
    if (data?.prospects?.length) {
      const toCheck = data.prospects.filter((p) => !unlockedMap[p.id]).slice(0, 12);
      void Promise.all(
        toCheck.map((p) =>
          api
            .get<{ prospect: Prospect; unlocked: boolean; contact: ContactDetails | null }>(`/prospects/${p.id}`)
            .then((r) => (r.unlocked && r.contact ? { id: p.id, contact: r.contact } : null))
            .catch(() => null)
        )
      ).then((results) => {
        const found = results.filter(Boolean) as Array<{ id: string; contact: ContactDetails }>;
        if (found.length) setUnlockedMap((m) => ({ ...m, ...Object.fromEntries(found.map((f) => [f.id, f.contact])) }));
      });
    }
  }, [data]);

  const canUnlock = me?.role !== "viewer" && me?.role !== null;
  const canBulk = canUnlock && Boolean(me?.org?.bulkUnlockAllowed) && me?.platform.modules.bulkUnlock !== false;
  const balance = me?.wallet?.balance ?? me?.org?.creditBalance ?? 0;

  const unlock = async (p: Prospect) => {
    const key = makeIdempotencyKey("unlock");
    setUnlockingId(p.id);
    try {
      const req = buildUnlockRequest(p.id, key);
      const res = await api.post<UnlockResponse>(req.path, req.body, req.headers);
      if (res.contact) setUnlockedMap((m) => ({ ...m, [p.id]: res.contact as ContactDetails }));
      toast(res.alreadyUnlocked ? "Already unlocked for your workspace. No credits charged." : `Contact unlocked for ${res.charged} credits.`, "success");
      await refreshMe();
    } catch (err) {
      if (err instanceof ApiError && err.code === "INSUFFICIENT_CREDITS") {
        const details = (err.details || {}) as { required?: number; balance?: number };
        setCreditModal({ required: details.required ?? p.unlockCost, balance: details.balance ?? balance });
      } else {
        toast(err instanceof Error ? err.message : "Unlock failed.", "error");
      }
    } finally {
      setUnlockingId(null);
    }
  };
  const bulkUnlock = async () => {
    if (selected.length === 0) return;
    setBulkBusy(true);
    const key = makeIdempotencyKey("bulk");
    try {
      const res = await api.post<{ results: Array<{ id: string; ok: boolean; alreadyUnlocked?: boolean; charged?: number; contact?: ContactDetails; code?: string; message?: string }>; balance: number }>(
        "/prospects/bulk-unlock",
        { ids: selected, idempotencyKey: key }
      );
      let ok = 0;
      let failed = 0;
      const map: Record<string, ContactDetails> = {};
      for (const r of res.results) {
        if (r.ok && r.contact) {
          ok += 1;
          map[r.id] = r.contact;
        } else failed += 1;
      }
      setUnlockedMap((m) => ({ ...m, ...map }));
      setSelected([]);
      toast(`Bulk unlock finished: ${ok} unlocked${failed ? `, ${failed} failed` : ""}.`, failed ? "info" : "success");
      await refreshMe();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Bulk unlock failed.", "error");
    } finally {
      setBulkBusy(false);
    }
  };

  const addToCrm = async (prospectId: string) => {
    try {
      await api.post(`/unlocked/${prospectId}/add-to-crm`);
      setAddedMap((m) => ({ ...m, [prospectId]: true }));
      toast("Added to CRM contacts.", "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not add to CRM.", "error");
    }
  };

  const saveSearch = async () => {
    if (!saveName.trim()) return;
    const qs = apiQuery.replace(/(^|&)page=\d+/, "");
    try {
      const res = await api.post<{ id: string }>("/prospects/saved-searches", { name: saveName.trim(), params: qs });
      setSaved((s) => [...s, { id: res.id, name: saveName.trim(), params: qs }]);
      setSaveName("");
      setSaveOpen(false);
      toast("Search saved.", "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not save search.", "error");
    }
  };

  const applySaved = (s: { params: string }) => {
    setParams(new URLSearchParams(s.params), { replace: true });
  };

  const activeFilterCount = ["industry", "country", "city", "state", "company", "domain", "seniority", "department", "source", "verification", "tag", "category", "minCompleteness"].filter((k) => params.get(k)).length;

  return (
    <div>
      <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">Discover prospects</h1>
          <p className="mt-1 text-sm text-slate-500">
            Preview masked profiles for free. Unlocking reveals contact details for your whole workspace and costs {me?.platform.unlockCost ?? 5} credits per prospect.
          </p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" onClick={() => setSaveOpen(true)}><Save className="h-4 w-4" /> Save search</Button>
          <Button variant="outline" onClick={() => setShowFilters((s) => !s)}><SlidersHorizontal className="h-4 w-4" /> Filters {activeFilterCount > 0 && <Badge tone="indigo">{activeFilterCount}</Badge>}</Button>
        </div>
      </div>

      <Card className="mb-4 p-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-[220px] flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <Input
              ref={searchInput}
              value={query}
              onChange={(e) => updateParams({ q: e.target.value })}
              placeholder="Search by name, job title, company, city, industry…"
              className="pl-9"
            />
          </div>
          <Select value={params.get("sort") || "completeness"} onChange={(e) => updateParams({ sort: e.target.value })} className="w-auto">
            <option value="completeness">Sort: Completeness</option>
            <option value="company">Sort: Company A–Z</option>
            <option value="title">Sort: Job title A–Z</option>
            <option value="country">Sort: Country A–Z</option>
            <option value="updated">Sort: Recently updated</option>
          </Select>
          {QUICK_FILTERS.map((f) => {
            const on = params.get(f.key) === "true";
            return (
              <button
                key={f.key}
                onClick={() => updateParams({ [f.key]: on ? null : "true" })}
                className={cn("rounded-full border px-3 py-1.5 text-xs font-semibold transition-colors", on ? "border-indigo-600 bg-indigo-600 text-white" : "border-slate-200 text-slate-600 hover:border-indigo-300")}
              >
                {f.label}
              </button>
            );
          })}
        </div>
        {saved.length > 0 && (
          <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3 text-xs">
            <span className="flex items-center gap-1.5 text-slate-400"><Save className="h-3.5 w-3.5" /> Saved:</span>
            {saved.map((s) => (
              <span key={s.id} className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-white pr-1 text-slate-600">
                <button onClick={() => applySaved(s)} className="px-2.5 py-1 hover:text-indigo-700">{s.name}</button>
                <button
                  onClick={async () => {
                    await api.del(`/prospects/saved-searches/${s.id}`).catch(() => undefined);
                    setSaved((prev) => prev.filter((x) => x.id !== s.id));
                  }}
                  className="rounded-full p-1 text-slate-400 hover:bg-red-50 hover:text-red-600"
                  aria-label={`Delete saved search ${s.name}`}
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              </span>
            ))}
          </div>
        )}
      </Card>

      {showFilters && (
        <Card className="mb-4 p-4">
          <div className="mb-3 flex items-center justify-between">
            <p className="flex items-center gap-2 text-sm font-bold text-slate-800"><Filter className="h-4 w-4" /> Advanced filters (combined with AND)</p>
            <button
              className="text-xs font-semibold text-indigo-600"
              onClick={() => {
                const keep = new URLSearchParams();
                const q = params.get("q");
                if (q) keep.set("q", q);
                setParams(keep, { replace: true });
              }}
            >
              Clear filters
            </button>
          </div>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {[
              ["industry", "Industry"],
              ["country", "Country"],
              ["state", "State"],
              ["city", "City"],
              ["company", "Company name"],
              ["domain", "Company domain"],
              ["seniority", "Seniority"],
              ["department", "Department"],
              ["source", "Source"],
              ["verification", "Verification status"],
              ["tag", "Tag"],
              ["category", "Category"],
            ].map(([key, label]) => (
              <Field key={key} label={label}>
                <Input value={params.get(key) || ""} onChange={(e) => updateParams({ [key]: e.target.value })} placeholder={`Filter by ${label.toLowerCase()}`} />
              </Field>
            ))}
          </div>
        </Card>
      )}

      {selected.length > 0 && (
        <div className="mb-4 flex flex-wrap items-center gap-3 rounded-xl border border-indigo-200 bg-indigo-50 px-4 py-3 text-sm">
          <span className="font-semibold text-indigo-900">{selected.length} selected</span>
          {canBulk ? (
            <Button size="sm" loading={bulkBusy} onClick={bulkUnlock}>
              <Unlock className="h-3.5 w-3.5" /> Unlock selected ({selected.reduce((sum, id) => sum + (data?.prospects.find((p) => p.id === id)?.unlockCost || 0), 0)} credits)
            </Button>
          ) : (
            <span className="text-xs text-indigo-700">Bulk unlock is not included in your current plan.</span>
          )}
          <button onClick={() => setSelected([])} className="ml-auto inline-flex items-center gap-1 text-xs font-semibold text-indigo-700"><X className="h-3.5 w-3.5" /> Clear</button>
        </div>
      )}

      {error && <Alert tone="error" className="mb-4">{error}</Alert>}

      <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-sm text-slate-500">
        <span>
          {loading ? "Searching…" : `${data?.total ?? 0} masked prospects found`}
          {data && data.total > 0 && !loading && ` · page ${data.page}`}
        </span>
        {data && !loading && data.prospects.length > 0 && (
          <label className="flex items-center gap-2 text-xs">
            <input
              type="checkbox"
              className="h-4 w-4 rounded border-slate-300 text-indigo-600"
              checked={selected.length === data.prospects.length && data.prospects.length > 0}
              onChange={(e) => setSelected(e.target.checked ? data.prospects.map((p) => p.id) : [])}
            />
            Select page
          </label>
        )}
      </div>

      {loading && !data ? (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-72" />)}
        </div>
      ) : data && data.prospects.length === 0 ? (
        <EmptyState
          icon={<Search className="h-5 w-5" />}
          title="No prospects match your search"
          body="Try a different word, remove a filter or clear the quick filters. The prospect database is filled by the platform administrator from imported business data."
        />
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {data?.prospects.map((p) => (
            <ProspectCard
              key={p.id}
              prospect={p}
              selected={selected.includes(p.id)}
              onSelect={(checked) => setSelected((prev) => (checked ? [...prev, p.id] : prev.filter((x) => x !== p.id)))}
              unlockedContact={unlockedMap[p.id]}
              unlocking={unlockingId === p.id}
              onUnlock={() => void unlock(p)}
              onAddToCrm={() => void addToCrm(p.id)}
              addedToCrm={Boolean(addedMap[p.id])}
              onOpen={() => setDetail(p)}
            />
          ))}
        </div>
      )}

      {data && (data.page > 1 || data.hasMore) && (
        <div className="mt-6 flex items-center justify-center gap-3">
          <Button variant="outline" size="sm" disabled={page <= 1 || loading} onClick={() => updateParams({ page: String(page - 1) })}>
            <ChevronLeft className="h-4 w-4" /> Previous
          </Button>
          <span className="text-sm text-slate-500">Page {data.page}</span>
          <Button variant="outline" size="sm" disabled={!data.hasMore || loading} onClick={() => updateParams({ page: String(page + 1) })}>
            Next <ChevronRight className="h-4 w-4" />
          </Button>
        </div>
      )}

      {/* Detail modal */}
      <Modal open={Boolean(detail)} onOpenChange={(o) => !o && setDetail(null)} title={detail ? (unlockedMap[detail.id]?.fullName || detail.maskedName) : "Prospect"} description="Masked preview. Protected details are released only after a server-authorized unlock." wide>
        {detail && (
          <div className="space-y-4">
            <div className="grid gap-3 rounded-xl bg-slate-50 p-4 text-sm sm:grid-cols-2">
              <div><p className="text-[11px] font-semibold uppercase text-slate-400">Title</p><p className="font-medium text-slate-800">{detail.title || "—"}</p></div>
              <div><p className="text-[11px] font-semibold uppercase text-slate-400">Company</p><p className="font-medium text-slate-800">{detail.company || "—"}{detail.domain ? ` · ${detail.domain}` : ""}</p></div>
              <div><p className="text-[11px] font-semibold uppercase text-slate-400">Industry</p><p className="font-medium text-slate-800">{detail.industry || "—"}</p></div>
              <div><p className="text-[11px] font-semibold uppercase text-slate-400">Location</p><p className="font-medium text-slate-800">{[detail.city, detail.state, detail.country].filter(Boolean).join(", ") || "—"}</p></div>
              <div><p className="text-[11px] font-semibold uppercase text-slate-400">Company size</p><p className="font-medium text-slate-800">{detail.companySize || "—"}</p></div>
              <div><p className="text-[11px] font-semibold uppercase text-slate-400">Source</p><p className="font-medium text-slate-800">{detail.source || "—"}</p></div>
              <div><p className="text-[11px] font-semibold uppercase text-slate-400">Verification</p><Badge tone={statusTone(detail.verificationStatus)}>{detail.verificationStatus}</Badge></div>
              <div><p className="text-[11px] font-semibold uppercase text-slate-400">Completeness</p><CompletenessBar value={detail.completeness} /></div>
            </div>
            {unlockedMap[detail.id] ? (
              <div className="space-y-1.5 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm">
                <p className="font-semibold text-emerald-900">Unlocked contact details</p>
                <p>{unlockedMap[detail.id].email || "No email"}</p>
                <p>{unlockedMap[detail.id].phone || "No phone"}</p>
                <p className="break-all">{unlockedMap[detail.id].linkedinUrl || "No LinkedIn"}</p>
              </div>
            ) : (
              <>
                <div className="grid gap-2 text-sm">
                  <p><Lock className="mr-1.5 inline h-3.5 w-3.5 text-slate-400" /> Email: <span className="font-mono">{detail.hasEmail ? detail.emailMasked : "Not available"}</span></p>
                  <p><Lock className="mr-1.5 inline h-3.5 w-3.5 text-slate-400" /> Phone: <span className="font-mono">{detail.hasPhone ? detail.phoneMasked : "Not available"}</span></p>
                  <p><Lock className="mr-1.5 inline h-3.5 w-3.5 text-slate-400" /> LinkedIn: <span className="font-mono">{detail.hasLinkedIn ? detail.linkedinMasked : "Not available"}</span></p>
                </div>
                {canUnlock ? (
                  <Button className="w-full" loading={unlockingId === detail.id} onClick={() => void unlock(detail)}>
                    <Unlock className="h-4 w-4" /> Unlock Contact — {detail.unlockCost} Credits
                  </Button>
                ) : (
                  <Alert tone="warning">Your role is read-only. Ask a workspace manager to unlock this prospect.</Alert>
                )}
              </>
            )}
          </div>
        )}
      </Modal>

      {/* Save search modal */}
      <Modal
        open={saveOpen}
        onOpenChange={setSaveOpen}
        title="Save this search"
        description="Saved searches are shared with your workspace."
        footer={
          <>
            <Button variant="outline" onClick={() => setSaveOpen(false)}>Cancel</Button>
            <Button onClick={() => void saveSearch()} disabled={!saveName.trim()}>Save search</Button>
          </>
        }
      >
        <Field label="Search name" required>
          <Input value={saveName} onChange={(e) => setSaveName(e.target.value)} placeholder="e.g. Fintech founders in India" />
        </Field>
      </Modal>

      {/* Insufficient credits */}
      <Modal
        open={Boolean(creditModal)}
        onOpenChange={(o) => !o && setCreditModal(null)}
        title="Not enough credits"
        description="Add credits to unlock this prospect."
        footer={
          <>
            <Button variant="outline" onClick={() => setCreditModal(null)}>Close</Button>
            <Link to="/app/credits" className={buttonClasses("primary")}>Add Credits</Link>
          </>
        }
      >
        <Alert tone="warning">
          This unlock needs {creditModal?.required} credits. Your workspace has {creditModal?.balance} credits. Choose a plan or request credits from the
          Credits page. Credits are allocated manually after payment is verified.
        </Alert>
      </Modal>
    </div>
  );
}
