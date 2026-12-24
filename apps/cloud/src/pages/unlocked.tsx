import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Download, ExternalLink, Link2, Mail, Phone, Search, Unlock, UserCheck } from "lucide-react";
import { api, downloadAndSave } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { toast } from "@/lib/toast";
import { Alert, Badge, Button, Card, EmptyState, Input, PageHeader, Select, Skeleton, statusTone } from "@/components/ui";
import type { UnlockedEntry } from "@/lib/types";
import { formatDate } from "@/lib/utils";

export function UnlockedPage() {
  const { me } = useAuth();
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [data, setData] = useState<{ entries: UnlockedEntry[]; total: number; page: number; pageSize: number; contactVisible: boolean } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [added, setAdded] = useState<Record<string, boolean>>({});
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = (nextPage = page, query = q) => {
    setLoading(true);
    api
      .get<{ entries: UnlockedEntry[]; total: number; page: number; pageSize: number; contactVisible: boolean }>(`/unlocked?page=${nextPage}&pageSize=12&q=${encodeURIComponent(query)}`)
      .then(setData)
      .catch((e) => setError(e.message || "Could not load unlocked prospects."))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    const timer = window.setTimeout(() => load(page, q), 250);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, q]);

  const addToCrm = async (id: string) => {
    setBusyId(id);
    try {
      await api.post(`/unlocked/${id}/add-to-crm`);
      setAdded((m) => ({ ...m, [id]: true }));
      toast("Added to CRM contacts.", "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not add to CRM.", "error");
    } finally {
      setBusyId(null);
    }
  };

  const exportData = async (format: "csv" | "json") => {
    try {
      if (format === "csv") {
        await downloadAndSave("/export?type=unlocked&format=csv", "vbase-unlocked.csv");
      } else {
        await downloadAndSave("/export?type=unlocked&format=json", "vbase-unlocked.json");
      }
      toast("Export downloaded.", "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Export failed.", "error");
    }
  };

  const canExport = Boolean(me?.org?.exportAllowed) && me?.role !== "sales" && me?.role !== "viewer";

  return (
    <div>
      <PageHeader
        title="Unlocked prospects"
        subtitle="Contacts your workspace unlocked with credits. Re-opening them never charges again."
        actions={
          canExport ? (
            <>
              <Button variant="outline" onClick={() => void exportData("csv")}><Download className="h-4 w-4" /> Export CSV</Button>
              <Button variant="outline" onClick={() => void exportData("json")}><Download className="h-4 w-4" /> Export JSON</Button>
            </>
          ) : (
            <Badge tone="amber">Exports not included in your plan</Badge>
          )
        }
      />
      {error && <Alert tone="error" className="mb-4">{error}</Alert>}
      <Card className="mb-4 p-3">
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <Input value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} placeholder="Filter unlocked prospects by name, company, email, city…" className="pl-9" />
        </div>
      </Card>

      {loading && !data ? (
        <div className="space-y-3">{Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-28" />)}</div>
      ) : data && data.entries.length === 0 ? (
        <EmptyState
          icon={<Unlock className="h-5 w-5" />}
          title="No unlocked prospects yet"
          body="Search masked profiles in Discover, then unlock the ones that fit. Unlocked contacts appear here for every authorized member of your workspace."
          action={<Link to="/app/prospects" className="text-sm font-semibold text-indigo-600">Go to Discover</Link>}
        />
      ) : (
        <div className="space-y-3">
          {data?.entries.map((e) => (
            <Card key={e.prospectId} className="p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-sm font-bold text-slate-900">{e.contact?.fullName || e.prospect.maskedName}</h3>
                    <Badge tone="green">Unlocked</Badge>
                    <Badge tone={statusTone(e.prospect.verificationStatus)}>{e.prospect.verificationStatus}</Badge>
                  </div>
                  <p className="mt-0.5 text-xs text-slate-500">
                    {[e.contact?.title || e.prospect.title, e.contact?.company || e.prospect.company, [e.prospect.city, e.prospect.country].filter(Boolean).join(", ")].filter(Boolean).join(" · ")}
                  </p>
                  {e.contact ? (
                    <div className="mt-2 flex flex-wrap gap-2 text-xs">
                      {e.contact.email && <a href={`mailto:${e.contact.email}`} className="inline-flex items-center gap-1.5 rounded-lg bg-slate-100 px-2.5 py-1.5 text-slate-700 hover:bg-indigo-50 hover:text-indigo-700"><Mail className="h-3.5 w-3.5" /> {e.contact.email}</a>}
                      {e.contact.phone && <a href={`tel:${e.contact.phone}`} className="inline-flex items-center gap-1.5 rounded-lg bg-slate-100 px-2.5 py-1.5 text-slate-700 hover:bg-indigo-50 hover:text-indigo-700"><Phone className="h-3.5 w-3.5" /> {e.contact.phone}</a>}
                      {e.contact.linkedinUrl && <a href={e.contact.linkedinUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 rounded-lg bg-slate-100 px-2.5 py-1.5 text-slate-700 hover:bg-indigo-50 hover:text-indigo-700"><Link2 className="h-3.5 w-3.5" /> LinkedIn <ExternalLink className="h-3 w-3" /></a>}
                    </div>
                  ) : (
                    <Alert tone="warning" className="mt-2 text-xs">Full contact details are not visible for your role.</Alert>
                  )}
                </div>
                <div className="flex flex-col items-end gap-2 text-right">
                  <p className="text-xs text-slate-400">
                    Unlocked {formatDate(e.unlock.unlockedAt)} · {e.unlock.credits} credits · by {e.unlock.userEmail || "a team member"}
                  </p>
                  <Button size="sm" variant={added[e.prospectId] ? "outline" : "primary"} loading={busyId === e.prospectId} disabled={added[e.prospectId] || me?.role === "viewer"} onClick={() => void addToCrm(e.prospectId)}>
                    {added[e.prospectId] ? <><UserCheck className="h-3.5 w-3.5" /> In CRM</> : <><UserCheck className="h-3.5 w-3.5" /> Add to CRM</>}
                  </Button>
                </div>
              </div>
            </Card>
          ))}
        </div>
      )}

      {data && data.total > data.pageSize && (
        <div className="mt-5 flex items-center justify-center gap-3">
          <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>Previous</Button>
          <span className="text-sm text-slate-500">Page {page} of {Math.ceil(data.total / data.pageSize)}</span>
          <Button variant="outline" size="sm" disabled={page * data.pageSize >= data.total} onClick={() => setPage((p) => p + 1)}>Next</Button>
        </div>
      )}
      <Select className="hidden" aria-hidden>
        <option>hidden</option>
      </Select>
    </div>
  );
}
