import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useSearchParams } from "react-router-dom";
import {
  Bot,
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
  Sparkles,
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
import type { ContactDetails, ContactField, FieldPrices, Prospect } from "@/lib/types";
import { cn } from "@/lib/utils";
import { Link } from "react-router-dom";

interface SearchResponse {
  prospects: Prospect[];
  page: number;
  pageSize: number;
  total: number;
  hasMore: boolean;
  unlockCost: number;
  fieldPrices?: FieldPrices;
}

interface UnlockResponse {
  ok: boolean;
  alreadyUnlocked: boolean;
  charged: number;
  balance: number;
  prospect: Prospect;
  contact: ContactDetails | null;
  unlockedFields?: ContactField[];
  chargedFields?: ContactField[];
  fieldPrices?: FieldPrices;
}

const FIELD_ORDER: ContactField[] = ["fullName", "email", "phone", "linkedin"];
const FIELD_LABELS: Record<ContactField, string> = { fullName: "Contact name", email: "Business email", phone: "Phone number", linkedin: "LinkedIn profile" };
const FIELD_ICONS: Record<ContactField, React.ReactNode> = {
  fullName: <UserCheck className="h-3.5 w-3.5" />,
  email: <Mail className="h-3.5 w-3.5" />,
  phone: <Phone className="h-3.5 w-3.5" />,
  linkedin: <Link2 className="h-3.5 w-3.5" />,
};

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
  unlockedFields,
  fieldPrices,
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
  unlockedFields?: ContactField[];
  fieldPrices: FieldPrices;
  unlocking: boolean;
  onUnlock: () => void;
  onAddToCrm?: () => void;
  addedToCrm?: boolean;
  onOpen: () => void;
}) {
  const fields = unlockedFields || [];
  const unlocked = Boolean(unlockedContact) || fields.length > 0;
  const allUnlocked = fields.length >= FIELD_ORDER.length;
  const minPrice = Math.min(...FIELD_ORDER.map((f) => fieldPrices[f] ?? 0));
  return (
    <Card className={cn("flex min-w-0 flex-col overflow-hidden p-4 transition-shadow hover:shadow-md", selected && "ring-2 ring-indigo-500/40")}>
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
        {allUnlocked ? (
          <Badge tone="green"><Check className="h-3 w-3" /> Unlocked</Badge>
        ) : unlocked ? (
          <Badge tone="indigo">{fields.length}/{FIELD_ORDER.length} fields</Badge>
        ) : (
          <Badge tone="indigo">from {minPrice} credits</Badge>
        )}
      </div>

      <div className="mt-3 grid gap-1.5 rounded-xl bg-slate-50 p-3 text-xs">
        <p className="flex items-center gap-2 text-slate-600">
          <UserCheck className="h-3.5 w-3.5 text-slate-400" />
          {fields.includes("fullName") && unlockedContact?.fullName ? (
            <span className="font-semibold">{unlockedContact.fullName}</span>
          ) : (
            <span className="font-mono">{prospect.maskedName || "Not available"}</span>
          )}
          {!fields.includes("fullName") && <Badge tone="indigo" className="ml-auto">{fieldPrices.fullName} cr</Badge>}
        </p>
        <p className="flex items-center gap-2 text-slate-600">
          <Mail className="h-3.5 w-3.5 text-slate-400" />
          {fields.includes("email") && unlockedContact?.email ? (
            <a href={`mailto:${unlockedContact.email}`} className="min-w-0 truncate hover:text-indigo-700">{unlockedContact.email}</a>
          ) : (
            <span className="min-w-0 truncate font-mono">{prospect.hasEmail ? prospect.emailMasked : "Not available"}</span>
          )}
          {prospect.hasEmail && !fields.includes("email") && <Badge tone="indigo" className="ml-auto">{fieldPrices.email} cr</Badge>}
        </p>
        <p className="flex items-center gap-2 text-slate-600">
          <Phone className="h-3.5 w-3.5 text-slate-400" />
          {fields.includes("phone") && unlockedContact?.phone ? (
            <a href={`tel:${unlockedContact.phone}`} className="min-w-0 truncate hover:text-indigo-700">{unlockedContact.phone}</a>
          ) : (
            <span className="min-w-0 truncate font-mono">{prospect.hasPhone ? prospect.phoneMasked : "Not available"}</span>
          )}
          {prospect.hasPhone && !fields.includes("phone") && <Badge tone="indigo" className="ml-auto">{fieldPrices.phone} cr</Badge>}
        </p>
        <p className="flex items-center gap-2 text-slate-600">
          <Link2 className="h-3.5 w-3.5 text-slate-400" />
          {fields.includes("linkedin") && unlockedContact?.linkedinUrl ? (
            <a href={unlockedContact.linkedinUrl} target="_blank" rel="noreferrer" className="min-w-0 truncate hover:text-indigo-700">{unlockedContact.linkedinUrl}</a>
          ) : (
            <span className="min-w-0 truncate font-mono">{prospect.hasLinkedIn ? prospect.linkedinMasked : "Not available"}</span>
          )}
          {prospect.hasLinkedIn && !fields.includes("linkedin") && <Badge tone="indigo" className="ml-auto">{fieldPrices.linkedin} cr</Badge>}
        </p>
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
        {unlocked && onAddToCrm && (
          <Button size="sm" variant={addedToCrm ? "outline" : "primary"} onClick={onAddToCrm} disabled={addedToCrm}>
            {addedToCrm ? <><Check className="h-3.5 w-3.5" /> In CRM</> : <><UserCheck className="h-3.5 w-3.5" /> Add to CRM</>}
          </Button>
        )}
        {unlocked && <Link to="/app/unlocked" className={buttonClasses("outline", "sm")}>Unlocked list</Link>}
        {!allUnlocked && (
          <Button size="sm" variant={unlocked ? "outline" : "primary"} className={unlocked ? "" : "flex-1"} loading={unlocking} onClick={onUnlock}>
            <Unlock className="h-3.5 w-3.5" /> {unlocked ? "Unlock more fields" : `Unlock fields — from ${minPrice} credits`}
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
  const [unlockedFieldsMap, setUnlockedFieldsMap] = useState<Record<string, ContactField[]>>({});
  const [addedMap, setAddedMap] = useState<Record<string, boolean>>({});
  const [unlockingId, setUnlockingId] = useState<string | null>(null);
  const [unlockTarget, setUnlockTarget] = useState<Prospect | null>(null);
  const [selectedFields, setSelectedFields] = useState<ContactField[]>([]);
  const [unlockBusy, setUnlockBusy] = useState(false);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [creditModal, setCreditModal] = useState<{ required: number; balance: number } | null>(null);
  const [detail, setDetail] = useState<Prospect | null>(null);
  const [saved, setSaved] = useState<Array<{ id: string; name: string; params: string }>>([]);
  const [saveName, setSaveName] = useState("");
  const [saveOpen, setSaveOpen] = useState(false);
  const [buyerPrompt, setBuyerPrompt] = useState("");
  const [buyerBusy, setBuyerBusy] = useState(false);
  const [buyerResult, setBuyerResult] = useState<{ summary: string; unsupported: string[]; notes: string[]; total: number; engine: string } | null>(null);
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
    for (const key of ["q", "tokensAny", "industry", "country", "city", "state", "company", "domain", "seniority", "department", "hasEmail", "hasPhone", "hasLinkedIn", "source", "verification", "tag", "category", "minCompleteness", "sort", "page", "pageSize"]) {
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
      .get<{ prospect: Prospect; unlocked: boolean; contact: ContactDetails | null; unlockedFields?: ContactField[] }>(`/prospects/${openId}`)
      .then((r) => {
        setDetail(r.prospect);
        if (r.unlocked && r.contact) {
          setUnlockedMap((m) => ({ ...m, [openId]: r.contact as ContactDetails }));
          setUnlockedFieldsMap((m) => ({ ...m, [openId]: r.unlockedFields || [] }));
        }
      })
      .catch(() => undefined);
  }, [params]);

  // Mark prospects already unlocked by this workspace and remember which fields are open.
  useEffect(() => {
    if (data?.prospects?.length) {
      const toCheck = data.prospects.filter((p) => !unlockedMap[p.id]).slice(0, 12);
      void Promise.all(
        toCheck.map((p) =>
          api
            .get<{ prospect: Prospect; unlocked: boolean; contact: ContactDetails | null; unlockedFields?: ContactField[] }>(`/prospects/${p.id}`)
            .then((r) => (r.unlocked && r.contact ? { id: p.id, contact: r.contact, fields: r.unlockedFields || [] } : null))
            .catch(() => null)
        )
      ).then((results) => {
        const found = results.filter(Boolean) as Array<{ id: string; contact: ContactDetails; fields: ContactField[] }>;
        if (found.length) {
          setUnlockedMap((m) => ({ ...m, ...Object.fromEntries(found.map((f) => [f.id, f.contact])) }));
          setUnlockedFieldsMap((m) => ({ ...m, ...Object.fromEntries(found.map((f) => [f.id, f.fields])) }));
        }
      });
    }
  }, [data]);

  const canUnlock = me?.role !== "viewer" && me?.role !== null;
  const canBulk = canUnlock && Boolean(me?.org?.bulkUnlockAllowed) && me?.platform.modules.bulkUnlock !== false;
  const balance = me?.wallet?.balance ?? me?.org?.creditBalance ?? 0;
  const fieldPrices: FieldPrices = data?.fieldPrices || me?.platform?.fieldPrices || { fullName: 1, email: 2, phone: 3, linkedin: 1 };

  const fieldsFor = (p: Prospect): ContactField[] => {
    const out: ContactField[] = ["fullName"];
    if (p.hasEmail) out.push("email");
    if (p.hasPhone) out.push("phone");
    if (p.hasLinkedIn) out.push("linkedin");
    return out;
  };
  const openUnlock = (p: Prospect) => {
    const already = unlockedFieldsMap[p.id] || [];
    const remaining = fieldsFor(p).filter((f) => !already.includes(f));
    setUnlockTarget(p);
    setSelectedFields(remaining.length ? [remaining[0]] : []);
  };
  const toggleField = (f: ContactField) => {
    setSelectedFields((prev) => (prev.includes(f) ? prev.filter((x) => x !== f) : [...prev, f]));
  };
  const selectedTotal = selectedFields.reduce((sum, f) => sum + (me?.unlimitedCredits ? 0 : (fieldPrices[f] ?? 0)), 0);
  const confirmUnlock = async () => {
    if (!unlockTarget || selectedFields.length === 0) return;
    const p = unlockTarget;
    const key = makeIdempotencyKey("unlock");
    setUnlockBusy(true);
    setUnlockingId(p.id);
    try {
      const res = await api.post<UnlockResponse>(
        `/prospects/${p.id}/unlock-fields`,
        { fields: selectedFields },
        { "Idempotency-Key": key }
      );
      if (res.contact) setUnlockedMap((m) => ({ ...m, [p.id]: res.contact as ContactDetails }));
      if (res.unlockedFields) setUnlockedFieldsMap((m) => ({ ...m, [p.id]: res.unlockedFields as ContactField[] }));
      toast(
        res.alreadyUnlocked
          ? "These fields were already unlocked for your workspace. No credits charged."
          : `Unlocked ${res.chargedFields?.join(", ") || "fields"} for ${res.charged} credits.`,
        "success"
      );
      setUnlockTarget(null);
      setDetail(null);
      await refreshMe();
    } catch (err) {
      if (err instanceof ApiError && err.code === "INSUFFICIENT_CREDITS") {
        const details = (err.details || {}) as { required?: number; balance?: number };
        setUnlockTarget(null);
        setCreditModal({ required: details.required ?? selectedTotal, balance: details.balance ?? balance });
      } else {
        toast(err instanceof Error ? err.message : "Unlock failed.", "error");
      }
    } finally {
      setUnlockBusy(false);
      setUnlockingId(null);
    }
  };
  void buildUnlockRequest;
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
      setUnlockedFieldsMap((m) => ({ ...m, ...Object.fromEntries(Object.keys(map).map((id) => [id, [...FIELD_ORDER]])) }));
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

  const parseBuyer = async (e: FormEvent) => {
    e.preventDefault();
    if (!buyerPrompt.trim()) return;
    setBuyerBusy(true);
    try {
      const res = await api.post<{
        engine: string;
        filters: Record<string, string | boolean | undefined>;
        tokensAny: string[];
        summary: string;
        unsupported: string[];
        notes: string[];
        query: string;
        preview: { total: number; fallback: boolean };
      }>("/ai/parse-buyer", { description: buyerPrompt });
      setBuyerResult({ summary: res.summary, unsupported: res.unsupported || [], notes: res.notes || [], total: res.preview?.total ?? 0, engine: res.engine });
      const next = new URLSearchParams();
      for (const [k, v] of Object.entries(res.filters || {})) {
        if (v !== undefined && v !== "" && v !== false) next.set(k, String(v));
      }
      if (res.tokensAny?.length) next.set("tokensAny", res.tokensAny.join(","));
      setParams(next, { replace: true });
      toast(`${res.preview?.total ?? 0} masked prospects match. Filters applied.`, "info");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not parse the buyer description.", "error");
    } finally {
      setBuyerBusy(false);
    }
  };

  const activeFilterCount = ["industry", "country", "city", "state", "company", "domain", "seniority", "department", "source", "verification", "tag", "category", "minCompleteness"].filter((k) => params.get(k)).length;

  return (
    <div>
      <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">Discover prospects</h1>
          <p className="mt-1 text-sm text-slate-500">
            Preview masked profiles for free. Unlocking reveals contact details for your whole workspace; each field has its own credit price, shown before you confirm.
          </p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" onClick={() => setSaveOpen(true)}><Save className="h-4 w-4" /> Save search</Button>
          <Button variant="outline" onClick={() => setShowFilters((s) => !s)}><SlidersHorizontal className="h-4 w-4" /> Filters {activeFilterCount > 0 && <Badge tone="indigo">{activeFilterCount}</Badge>}</Button>
        </div>
      </div>

      <Card className="mb-4 p-3">
        <form onSubmit={parseBuyer} className="flex flex-wrap items-center gap-2">
          <Bot className="ml-1 h-4 w-4 text-indigo-500" />
          <Input
            value={buyerPrompt}
            onChange={(e) => setBuyerPrompt(e.target.value)}
            placeholder='Describe your ideal buyer, e.g. "SaaS companies in the United States with CEOs and CTOs"'
            className="min-w-[240px] flex-1"
            aria-label="Describe your ideal buyer"
          />
          <Button type="submit" loading={buyerBusy} disabled={!buyerPrompt.trim()}>
            <Sparkles className="h-4 w-4" /> Parse buyer
          </Button>
        </form>
        {buyerResult && (
          <div className="mt-2 space-y-1 border-t border-slate-100 pt-2 text-xs text-slate-500">
            <p className="font-semibold text-slate-700">{buyerResult.summary} · {buyerResult.total} masked matches</p>
            {buyerResult.unsupported.map((u) => <p key={u} className="text-amber-600">{u}</p>)}
            <p className="text-slate-400">Rule-based parsing only. No external AI model is configured. You can edit or clear any filter.</p>
          </div>
        )}
      </Card>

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
        <div className="grid min-w-0 gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-72" />)}
        </div>
      ) : data && data.prospects.length === 0 ? (
        <EmptyState
          icon={<Search className="h-5 w-5" />}
          title="No prospects match your search"
          body="Try a different word, remove a filter or clear the quick filters. The prospect database is filled by the platform administrator from imported business data."
        />
      ) : (
        <div className="grid min-w-0 gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {data?.prospects.map((p) => (
            <ProspectCard
              key={p.id}
              prospect={p}
              selected={selected.includes(p.id)}
              onSelect={(checked) => setSelected((prev) => (checked ? [...prev, p.id] : prev.filter((x) => x !== p.id)))}
              unlockedContact={unlockedMap[p.id]}
              unlockedFields={unlockedFieldsMap[p.id] || []}
              fieldPrices={fieldPrices}
              unlocking={unlockingId === p.id}
              onUnlock={() => openUnlock(p)}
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
            <div className="grid gap-2 text-sm">
              {FIELD_ORDER.filter((f) => fieldsFor(detail).includes(f)).map((f) => {
                const open = (unlockedFieldsMap[detail.id] || []).includes(f);
                const c = unlockedMap[detail.id];
                const value =
                  f === "fullName"
                    ? open && c?.fullName
                      ? c.fullName
                      : detail.maskedName
                    : f === "email"
                      ? open && c?.email
                        ? c.email
                        : detail.emailMasked
                      : f === "phone"
                        ? open && c?.phone
                          ? c.phone
                          : detail.phoneMasked
                        : open && c?.linkedinUrl
                          ? c.linkedinUrl
                          : detail.linkedinMasked;
                return (
                  <p key={f} className="flex items-center gap-2">
                    {open ? <Check className="h-3.5 w-3.5 text-emerald-500" /> : <Lock className="h-3.5 w-3.5 text-slate-400" />}
                    <span className="text-slate-500">{FIELD_LABELS[f]}:</span>
                    <span className={open ? "break-all font-medium text-slate-800" : "font-mono text-slate-600"}>{value || "Not available"}</span>
                    {!open && <Badge tone="indigo" className="ml-auto">{fieldPrices[f]} credits</Badge>}
                  </p>
                );
              })}
            </div>
            {canUnlock && (unlockedFieldsMap[detail.id] || []).length < fieldsFor(detail).length ? (
              <Button className="w-full" loading={unlockingId === detail.id} onClick={() => { openUnlock(detail); }}>
                <Unlock className="h-4 w-4" /> Choose fields to unlock
              </Button>
            ) : canUnlock ? (
              <Alert tone="success">All available contact fields are already unlocked for this prospect.</Alert>
            ) : (
              <Alert tone="warning">Your role is read-only. Ask a workspace manager to unlock this prospect.</Alert>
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

      {/* Field-by-field unlock selector */}
      <Modal
        open={Boolean(unlockTarget)}
        onOpenChange={(o) => !o && setUnlockTarget(null)}
        title={unlockTarget ? `Unlock contact fields — ${unlockTarget.maskedName || "Prospect"}` : "Unlock contact fields"}
        description="Choose only the fields you need. The total is shown before you confirm. Unlocked fields are never charged again for this workspace."
        footer={
          <>
            <Button variant="outline" onClick={() => setUnlockTarget(null)}>Cancel</Button>
            <Button loading={unlockBusy} disabled={selectedFields.length === 0} onClick={() => void confirmUnlock()}>
              <Unlock className="h-4 w-4" /> {me?.unlimitedCredits ? "Unlock selected fields" : `Confirm unlock — ${selectedTotal} credits`}
            </Button>
          </>
        }
      >
        {unlockTarget && (
          <div className="space-y-2">
            {fieldsFor(unlockTarget).map((f) => {
              const already = (unlockedFieldsMap[unlockTarget.id] || []).includes(f);
              const checked = selectedFields.includes(f);
              const price = me?.unlimitedCredits ? 0 : (fieldPrices[f] ?? 0);
              return (
                <label
                  key={f}
                  className={cn(
                    "flex cursor-pointer items-center gap-3 rounded-xl border p-3 text-sm transition-colors",
                    already ? "cursor-default border-emerald-200 bg-emerald-50/60" : checked ? "border-indigo-500 bg-indigo-50" : "border-slate-200 hover:border-indigo-300"
                  )}
                >
                  <input
                    type="checkbox"
                    className="h-4 w-4 rounded border-slate-300 text-indigo-600"
                    checked={already || checked}
                    disabled={already}
                    onChange={() => toggleField(f)}
                  />
                  <span className="text-indigo-500">{FIELD_ICONS[f]}</span>
                  <span className="flex-1">
                    <span className="block font-semibold text-slate-800">{FIELD_LABELS[f]}</span>
                    <span className="block text-xs text-slate-400">
                      {already ? "Already unlocked for your workspace" : f === "fullName" ? "Full contact name (currently masked)" : "Protected field (currently masked)"}
                    </span>
                  </span>
                  <Badge tone={already ? "green" : "indigo"}>{already ? "Unlocked" : `${price} credits`}</Badge>
                </label>
              );
            })}
            <div className="flex items-center justify-between rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm">
              <span className="font-semibold text-slate-600">Total before confirming</span>
              <span className="text-lg font-black text-slate-900">{selectedTotal} credits{me?.unlimitedCredits ? " (owner access)" : ""}</span>
            </div>
            <p className="text-xs text-slate-400">{me?.unlimitedCredits ? "Unlimited credits available." : `Wallet balance: ${balance.toLocaleString()} credits.`} Only the selected fields are revealed and charged.</p>
          </div>
        )}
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
