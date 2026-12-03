import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { IconLoader2, IconSearch, IconX } from "@/lib/icons";
import { api, normalizeError } from "@/lib/api";
import { toast } from "@/lib/store";
import { useDebounce } from "@/lib/hooks";
import { toInt } from "@/lib/utils";
import { RecordLink } from "@/pages/crm-overview";

type Entity = "lead" | "contact" | "company" | "opportunity" | "activity";

const ENTITIES: { key: Entity; label: string }[] = [
  { key: "lead", label: "Leads" },
  { key: "contact", label: "Contacts" },
  { key: "company", label: "Accounts" },
  { key: "opportunity", label: "Deals" },
  { key: "activity", label: "Activities" },
];

const LIMITS = [5, 10, 25];

interface Hit { id: number; label: string; detail?: string }
interface SearchResponse { query: string; results: Record<string, Hit[]>; total: number }

export function AdvancedSearchPage() {
  const [params, setParams] = useSearchParams();
  const [query, setQuery] = useState(() => params.get("q") ?? "");
  const term = useDebounce(query.trim(), 300);
  const [entities, setEntities] = useState<Entity[]>(ENTITIES.map((entity) => entity.key));
  const [limit, setLimit] = useState(10);
  const [data, setData] = useState<SearchResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Keep the URL in step with the box so /search?q=… links (saved searches) are shareable.
  useEffect(() => {
    const current = params.get("q") ?? "";
    if (current === query) return;
    const next = new URLSearchParams(params);
    if (query) next.set("q", query);
    else next.delete("q");
    setParams(next, { replace: true });
  }, [query, params, setParams]);

  useEffect(() => {
    if (!term || entities.length === 0) {
      setData(null);
      setLoading(false);
      setError(null);
      return;
    }
    // Each keystroke starts a new request; without this guard a slow earlier
    // response can land last and overwrite the results for the current term.
    let cancelled = false;
    setLoading(true);
    setError(null);
    api
      .get<SearchResponse>("/crm/search", {
        params: { q: term, entities: entities.join(","), limit },
      })
      .then((response) => {
        if (!cancelled) setData(response);
      })
      .catch((err) => {
        if (cancelled) return;
        const message = normalizeError(err);
        setError(message);
        toast(message, "error");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [term, entities, limit]);

  const toggle = (entity: Entity) => {
    setEntities((current) =>
      current.includes(entity) ? current.filter((value) => value !== entity) : [...current, entity],
    );
  };

  return (
    <div className="flex flex-col gap-4">
      <header>
        <h1 className="text-xl font-semibold text-[var(--vbase-slate900)]">Advanced Search</h1>
        <p className="mt-0.5 text-sm text-[var(--vbase-slate500)]">
          One query across names, emails, companies and job titles. Results are scoped by your role on the server.
        </p>
      </header>

      <section className="vbase-card p-4">
        <label className="relative block">
          <IconSearch className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--vbase-slate400)]" />
          <input
            autoFocus
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search a person, company, deal or activity…"
            className="vbase-input h-10 pl-9 pr-9"
          />
          {query && (
            <button onClick={() => setQuery("")} aria-label="Clear search" className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-[var(--vbase-slate400)] hover:text-[var(--vbase-slate700)]">
              <IconX className="h-4 w-4" />
            </button>
          )}
        </label>

        <div className="mt-3 flex flex-wrap items-center gap-2">
          <span className="text-[11px] uppercase tracking-wide text-[var(--vbase-slate400)]">Search in</span>
          {ENTITIES.map((entity) => {
            const active = entities.includes(entity.key);
            return (
              <button
                key={entity.key}
                onClick={() => toggle(entity.key)}
                aria-pressed={active}
                className={`rounded-full border px-2.5 py-1 text-xs ${
                  active
                    ? "border-[var(--vbase-indigo)] bg-[var(--vbase-indigo)]/10 text-[var(--vbase-indigo)]"
                    : "border-[var(--vbase-border)] text-[var(--vbase-slate500)]"
                }`}
              >
                {entity.label}
              </button>
            );
          })}
          <label className="ml-auto flex items-center gap-1 text-xs text-[var(--vbase-slate500)]">
            Limit per type
            <select
              value={limit}
              onChange={(event) => {
                const next = toInt(event.target.value) ?? 10;
                setLimit(LIMITS.includes(next) ? next : 10);
              }}
              className="vbase-select h-8"
            >
              {LIMITS.map((value) => <option key={value} value={value}>{value}</option>)}
            </select>
          </label>
        </div>
      </section>

      {error && <div className="vbase-card border-[var(--vbase-red)]/30 p-3 text-sm text-[var(--vbase-red)]">{error}</div>}

      {loading ? (
        <div className="flex h-40 items-center justify-center text-sm text-[var(--vbase-slate500)]">
          <IconLoader2 className="mr-2 h-5 w-5 animate-spin" /> Searching…
        </div>
      ) : entities.length === 0 ? (
        <div className="vbase-card p-8 text-center text-sm text-[var(--vbase-slate400)]">
          Pick at least one record type to search.
        </div>
      ) : !query.trim() ? (
        <div className="vbase-card p-8 text-center text-sm text-[var(--vbase-slate400)]">
          Type at least one character. Matching uses the fields each record type exposes — for example a contact's name,
          email, company or job title, and a deal's name or next action.
        </div>
      ) : data ? (
        <div className="space-y-4">
          <p className="text-xs text-[var(--vbase-slate500)]">
            {data.total} result{data.total === 1 ? "" : "s"} for “{data.query}”
          </p>
          {ENTITIES.filter((entity) => entities.includes(entity.key)).map((entity) => {
            const hits = data.results[entity.key] ?? [];
            if (!hits.length) return null;
            return (
              <section key={entity.key} className="vbase-card overflow-hidden">
                <h2 className="border-b border-[var(--vbase-border)] px-4 py-2 text-xs font-semibold uppercase tracking-wide text-[var(--vbase-slate500)]">
                  {entity.label} · {hits.length}
                </h2>
                <ul className="divide-y divide-[var(--vbase-border)]">
                  {hits.map((hit) => (
                    <li key={hit.id} className="flex items-baseline justify-between gap-3 px-4 py-2">
                      <RecordLink entity={entity.key} id={hit.id} label={hit.label} />
                      <span className="truncate text-xs text-[var(--vbase-slate500)]">{hit.detail || "—"}</span>
                    </li>
                  ))}
                </ul>
              </section>
            );
          })}
          {data.total === 0 && (
            <div className="vbase-card p-8 text-center text-sm text-[var(--vbase-slate400)]">No records match that query.</div>
          )}
        </div>
      ) : null}
    </div>
  );
}
