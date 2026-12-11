import { useCallback, useEffect, useState } from "react";
import { IconLoader2, IconPlus, IconTrash2, IconUsers } from "@/lib/icons";
import { api, normalizeError } from "@/lib/api";
import { toast } from "@/lib/store";

interface Rule { field: string; op: string; value: string }
interface Segment {
  id: number;
  name: string;
  description?: string | null;
  entity: string;
  definition: { match?: "all" | "any"; rules?: Rule[] };
  is_shared: boolean;
  count?: number;
}

const ENTITIES = ["lead", "contact", "company", "opportunity"] as const;
const OPERATORS = ["eq", "neq", "contains", "starts_with", "gt", "gte", "lt", "lte", "is_null", "is_not_null", "in"];

export function SegmentsPage() {
  const [segments, setSegments] = useState<Segment[]>([]);
  const [fields, setFields] = useState<Record<string, string[]>>({});
  const [loading, setLoading] = useState(true);
  const [entityFilter, setEntityFilter] = useState("");
  const [builderOpen, setBuilderOpen] = useState(false);
  const [recordsFor, setRecordsFor] = useState<Segment | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await api.get<{ items: Segment[]; fields: Record<string, string[]> }>("/segments", {
        params: entityFilter ? { entity: entityFilter } : {},
      });
      setSegments(data.items);
      setFields(data.fields);
    } catch (err) {
      toast(normalizeError(err), "error");
    } finally {
      setLoading(false);
    }
  }, [entityFilter]);

  useEffect(() => {
    load();
  }, [load]);

  const remove = async (segment: Segment) => {
    if (!window.confirm(`Delete segment “${segment.name}”?`)) return;
    try {
      await api.delete(`/segments/${segment.id}`);
      toast("Segment deleted", "success");
      load();
    } catch (err) {
      toast(normalizeError(err), "error");
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-[var(--vbase-slate900)]">Segments</h1>
          <p className="mt-0.5 text-sm text-[var(--vbase-slate500)]">Saved filters — counts are computed from live rows each time.</p>
        </div>
        <div className="flex items-center gap-2">
          <select value={entityFilter} onChange={(e) => setEntityFilter(e.target.value)} aria-label="Filter segments by entity" className="vbase-select h-9">
            <option value="">All entities</option>
            {ENTITIES.map((entity) => <option key={entity} value={entity}>{entity}</option>)}
          </select>
          <button onClick={() => setBuilderOpen(true)} className="vbase-btn-primary flex items-center gap-1.5"><IconPlus className="h-4 w-4" /> New segment</button>
        </div>
      </header>

      {loading ? (
        <div className="flex h-48 items-center justify-center text-sm text-[var(--vbase-slate500)]"><IconLoader2 className="mr-2 h-5 w-5 animate-spin" /> Loading segments…</div>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {segments.map((segment) => (
            <article key={segment.id} className="vbase-card flex flex-col p-4">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <h2 className="truncate text-sm font-semibold">{segment.name}</h2>
                  <p className="text-[11px] uppercase tracking-wide text-[var(--vbase-slate400)]">{segment.entity} · {segment.is_shared ? "shared" : "private"}</p>
                </div>
                <button onClick={() => remove(segment)} aria-label={`Delete ${segment.name}`} className="vbase-btn vbase-btn-icon-sm vbase-btn-danger-soft"><IconTrash2 className="h-3.5 w-3.5" /></button>
              </div>
              {segment.description && <p className="mt-1 line-clamp-2 text-xs text-[var(--vbase-slate600)]">{segment.description}</p>}
              <p className="mt-2 flex items-center gap-1 text-sm font-semibold tabular-nums">
                <IconUsers className="h-4 w-4 text-[var(--vbase-indigo)]" /> {segment.count ?? 0} records
              </p>
              <p className="mt-1 text-[11px] text-[var(--vbase-slate500)]">
                {(segment.definition.rules || []).length} rule(s), match {segment.definition.match || "all"}
              </p>
              <button onClick={() => setRecordsFor(segment)} className="mt-3 self-start text-xs font-medium text-[var(--vbase-indigo)] hover:underline">View records →</button>
            </article>
          ))}
          {!segments.length && <div className="vbase-card p-8 text-center text-sm text-[var(--vbase-slate400)] sm:col-span-2">No segments yet.</div>}
        </div>
      )}

      {builderOpen && (
        <SegmentBuilder
          fields={fields}
          onClose={() => setBuilderOpen(false)}
          onSaved={() => { setBuilderOpen(false); load(); }}
        />
      )}
      {recordsFor && <SegmentRecords segment={recordsFor} onClose={() => setRecordsFor(null)} />}
    </div>
  );
}

function SegmentBuilder({ fields, onClose, onSaved }: { fields: Record<string, string[]>; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [entity, setEntity] = useState("lead");
  const [match, setMatch] = useState<"all" | "any">("all");
  const [rules, setRules] = useState<Rule[]>([]);
  const [shared, setShared] = useState(false);
  const [preview, setPreview] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const fieldList = fields[entity] || [];

  const addRule = () => setRules((current) => [...current, { field: fieldList[0] || "", op: "eq", value: "" }]);

  const definition = { match, rules: rules.filter((rule) => rule.field) };

  const runPreview = async () => {
    if (!definition.rules.length) {
      toast("Add at least one rule", "error");
      return;
    }
    setBusy(true);
    try {
      const result = await api.post<{ total: number }>("/segments/preview", { entity, definition });
      setPreview(result.total);
    } catch (err) {
      toast(normalizeError(err), "error");
    } finally {
      setBusy(false);
    }
  };

  const save = async () => {
    if (!name.trim()) {
      toast("Name the segment", "error");
      return;
    }
    setBusy(true);
    try {
      await api.post("/segments", { name: name.trim(), description: description || undefined, entity, definition, is_shared: shared });
      toast("Segment saved", "success");
      onSaved();
    } catch (err) {
      toast(normalizeError(err), "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/40 p-4 pt-12" role="dialog" aria-modal="true" aria-labelledby="segment-title">
      <div className="w-full max-w-2xl rounded-xl border border-[var(--vbase-border)] bg-[var(--vbase-bg)] p-5 shadow-xl">
        <h2 id="segment-title" className="text-base font-semibold">New segment</h2>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <label className="flex flex-col gap-1 text-xs text-[var(--vbase-slate500)]">
            Name
            <input autoFocus value={name} onChange={(e) => setName(e.target.value)} className="vbase-input" />
          </label>
          <label className="flex flex-col gap-1 text-xs text-[var(--vbase-slate500)]">
            Entity
            <select value={entity} onChange={(e) => { setEntity(e.target.value); setRules([]); setPreview(null); }} className="vbase-select">
              {ENTITIES.map((value) => <option key={value} value={value}>{value}</option>)}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs text-[var(--vbase-slate500)] sm:col-span-2">
            Description
            <input value={description} onChange={(e) => setDescription(e.target.value)} className="vbase-input" placeholder="Optional" />
          </label>
        </div>

        <div className="mt-4 flex items-center justify-between">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-[var(--vbase-slate500)]">Rules</h3>
          <div className="flex items-center gap-2 text-xs">
            <label className="flex items-center gap-1">Match
              <select value={match} onChange={(e) => setMatch(e.target.value as "all" | "any")} className="vbase-select h-7 text-xs">
                <option value="all">all</option>
                <option value="any">any</option>
              </select>
            </label>
            <button onClick={addRule} className="vbase-btn-ghost text-xs">+ Rule</button>
          </div>
        </div>

        {rules.map((rule, index) => (
          <div key={index} className="mt-2 grid grid-cols-3 gap-2">
            <select
              value={rule.field}
              onChange={(e) => setRules((current) => current.map((row, i) => (i === index ? { ...row, field: e.target.value } : row)))}
              aria-label="Field"
              className="vbase-select h-8 text-xs"
            >
              {fieldList.map((field) => <option key={field}>{field}</option>)}
            </select>
            <select
              value={rule.op}
              onChange={(e) => setRules((current) => current.map((row, i) => (i === index ? { ...row, op: e.target.value } : row)))}
              aria-label="Operator"
              className="vbase-select h-8 text-xs"
            >
              {OPERATORS.map((op) => <option key={op}>{op}</option>)}
            </select>
            <div className="flex gap-1">
              <input
                value={rule.value}
                onChange={(e) => setRules((current) => current.map((row, i) => (i === index ? { ...row, value: e.target.value } : row)))}
                placeholder="value"
                className="vbase-input h-8 text-xs"
              />
              <button onClick={() => setRules((current) => current.filter((_, i) => i !== index))} aria-label="Remove rule" className="vbase-btn-ghost p-1"><IconTrash2 className="h-3.5 w-3.5" /></button>
            </div>
          </div>
        ))}
        {!rules.length && <p className="mt-2 text-xs text-[var(--vbase-slate400)]">Add a rule, e.g. <code>lifecycle_stage eq Qualified</code>.</p>}

        <div className="mt-4 flex flex-wrap items-center gap-3">
          <button onClick={runPreview} disabled={busy} className="vbase-btn-secondary text-xs">Preview count</button>
          {preview !== null && <span className="text-sm font-medium">{preview} matching records right now</span>}
          <label className="ml-auto flex items-center gap-1 text-xs text-[var(--vbase-slate500)]">
            <input type="checkbox" checked={shared} onChange={(e) => setShared(e.target.checked)} /> Visible to the team
          </label>
        </div>

        <div className="mt-4 flex justify-end gap-2">
          <button onClick={onClose} className="vbase-btn-ghost">Cancel</button>
          <button onClick={save} disabled={busy} className="vbase-btn-primary">{busy ? "Working…" : "Save segment"}</button>
        </div>
      </div>
    </div>
  );
}

function SegmentRecords({ segment, onClose }: { segment: Segment; onClose: () => void }) {
  const [items, setItems] = useState<Record<string, unknown>[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    api.get<{ items: Record<string, unknown>[]; total?: number }>(`/segments/${segment.id}/records`, { params: { limit: 50 } })
      .then((data) => setItems(data.items))
      .catch((err) => toast(normalizeError(err), "error"))
      .finally(() => setLoading(false));
  }, [segment.id]);

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/40 p-4 pt-12" role="dialog" aria-modal="true" aria-labelledby="segment-records">
      <div className="w-full max-w-4xl rounded-xl border border-[var(--vbase-border)] bg-[var(--vbase-bg)] p-5 shadow-xl">
        <div className="flex items-center justify-between">
          <h2 id="segment-records" className="text-base font-semibold">{segment.name} · {segment.count ?? items.length} records</h2>
          <button onClick={onClose} className="vbase-btn-ghost">Close</button>
        </div>
        {loading ? (
          <p className="py-8 text-center text-sm text-[var(--vbase-slate500)]">Loading…</p>
        ) : (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full border-collapse text-xs vbase-table-fluid">
              <thead className="text-left uppercase tracking-wide text-[var(--vbase-slate400)]">
                <tr>{Object.keys(items[0] || { id: 1 }).slice(0, 8).map((key) => <th key={key} className="px-2 py-1 font-medium">{key}</th>)}</tr>
              </thead>
              <tbody className="divide-y divide-[var(--vbase-border)]">
                {items.map((row, index) => (
                  <tr key={index}>
                    {Object.keys(items[0] || { id: 1 }).slice(0, 8).map((key) => (
                      <td key={key} className="px-2 py-1">{String(row[key] ?? "—").slice(0, 80)}</td>
                    ))}
                  </tr>
                ))}
                {!items.length && <tr><td className="py-6 text-center text-[var(--vbase-slate400)]">No records match.</td></tr>}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
