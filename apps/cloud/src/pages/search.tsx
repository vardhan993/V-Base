import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Search } from "lucide-react";
import { api, ApiError } from "@/lib/api";
import { Alert, Badge, Button, Card, EmptyState, Input, PageHeader, Skeleton } from "@/components/ui";
import { createRequestGate, useDebouncedValue } from "@/lib/useDebouncedValue";

interface SearchResponse {
  query: string;
  total: number;
  results: Record<string, Array<Record<string, unknown>>>;
}

const GROUPS: Array<{ entity: string; label: string }> = [
  { entity: "contacts", label: "Contacts" },
  { entity: "companies", label: "Companies" },
  { entity: "leads", label: "Leads" },
  { entity: "opportunities", label: "Opportunities" },
  { entity: "tasks", label: "Tasks" },
  { entity: "activities", label: "Activities" },
];

export function GlobalSearchPage() {
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState(params.get("q") || "");
  const [data, setData] = useState<SearchResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const debouncedQ = useDebouncedValue(q, 300);
  const gate = useRef(createRequestGate()).current;

  const runSearch = useCallback(async (term: string) => {
    const trimmed = term.trim();
    if (!trimmed) {
      gate.next();
      setData(null);
      setLoading(false);
      return;
    }
    const requestId = gate.next();
    setLoading(true);
    setError("");
    try {
      const res = await api.get<SearchResponse>(`/crm/search?q=${encodeURIComponent(trimmed)}&limit=15`);
      if (!gate.isCurrent(requestId)) return;
      setData(res);
    } catch (e) {
      if (!gate.isCurrent(requestId)) return;
      setError(e instanceof ApiError ? e.message : "Search failed.");
    } finally {
      if (gate.isCurrent(requestId)) setLoading(false);
    }
  }, [gate]);

  useEffect(() => {
    const term = debouncedQ.trim();
    if (!term) {
      gate.next();
      setData(null);
      setLoading(false);
      return;
    }
    const next = new URLSearchParams(params);
    next.set("q", term);
    setParams(next, { replace: true });
    void runSearch(term);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debouncedQ, runSearch]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    void runSearch(q);
  };

  return (
    <div className="p-6 lg:p-8">
      <PageHeader
        title="Advanced search"
        subtitle="Search across contacts, companies, leads, opportunities, tasks and activities in one place."
      />
      <Card className="mb-5 p-4">
        <form onSubmit={submit} className="flex flex-wrap gap-2">
          <div className="relative min-w-[240px] flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <Input className="pl-9" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by name, company, email, phone, title, notes…" />
          </div>
          <Button type="submit" disabled={loading}>{loading ? "Searching…" : "Search"}</Button>
        </form>
      </Card>

      {error && <Alert tone="error" className="mb-4">{error}</Alert>}

      {loading && !data && <Skeleton className="h-48" />}

      {data && (
        <div className="space-y-4">
          <p className="text-sm text-slate-600">
            <span className="font-semibold text-slate-900">{data.total}</span> result(s) for “{data.query}”.
          </p>
          {data.total === 0 ? (
            <EmptyState icon={<Search className="h-6 w-6" />} title="No matches" body="Try a shorter term or search by company or email." />
          ) : (
            GROUPS.map((group) => {
              const rows = data.results[group.entity] || [];
              if (rows.length === 0) return null;
              return (
                <Card key={group.entity} className="overflow-hidden">
                  <div className="flex items-center justify-between border-b border-slate-100 bg-slate-50 px-4 py-2.5">
                    <h3 className="text-sm font-bold text-slate-900">{group.label}</h3>
                    <Badge tone="slate">{rows.length}</Badge>
                  </div>
                  <div className="divide-y divide-slate-100">
                    {rows.map((row) => (
                      <div key={String(row.id)} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm">
                        <div className="min-w-0">
                          <p className="truncate font-semibold text-slate-900">
                            {String(row.fullName || row.name || row.title || row.subject || "Unnamed")}
                          </p>
                          <p className="truncate text-xs text-slate-500">
                            {[row.company, row.email || row.domain, row.phone, row.status || row.stage || row.type].filter(Boolean).map(String).join(" · ")}
                          </p>
                        </div>
                        <Link className="text-xs font-semibold text-indigo-600 hover:underline" to={`/app/${group.entity}?q=${encodeURIComponent(data.query)}`}>
                          Open in {group.label}
                        </Link>
                      </div>
                    ))}
                  </div>
                </Card>
              );
            })
          )}
        </div>
      )}
    </div>
  );
}
