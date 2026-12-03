import { useCallback, useEffect, useState } from "react";
import { IconLoader2, IconPlay, IconPlus, IconRefreshCcw, IconTrash2 } from "@/lib/icons";
import { api, normalizeError } from "@/lib/api";
import { toast } from "@/lib/store";
import { AutomationRule, AutomationRun, formatDateTime } from "@/lib/crm-api";

interface Meta {
  triggers: string[];
  actions: { type: string; label: string; params: string[] }[];
  operators: string[];
  note: string;
}

interface DraftAction {
  type: string;
  params: Record<string, string>;
}

export function AutomationPage() {
  const [rules, setRules] = useState<AutomationRule[]>([]);
  const [runs, setRuns] = useState<AutomationRun[]>([]);
  const [meta, setMeta] = useState<Meta | null>(null);
  const [loading, setLoading] = useState(true);
  const [builderOpen, setBuilderOpen] = useState(false);
  const [forbidden, setForbidden] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [ruleList, runList, metaData] = await Promise.all([
        api.get<{ items: AutomationRule[] }>("/automation/rules"),
        api.get<{ items: AutomationRun[] }>("/automation/runs", { params: { limit: 50 } }),
        api.get<Meta>("/automation/meta"),
      ]);
      setRules(ruleList.items);
      setRuns(runList.items);
      setMeta(metaData);
    } catch (err) {
      toast(normalizeError(err), "error");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const toggle = async (rule: AutomationRule) => {
    try {
      await api.patch(`/automation/rules/${rule.id}`, { is_active: !rule.is_active });
      load();
    } catch (err) {
      if ((err as { status?: number })?.status === 403) setForbidden(true);
      toast(normalizeError(err), "error");
    }
  };

  const remove = async (rule: AutomationRule) => {
    if (!window.confirm(`Delete rule “${rule.name}”?`)) return;
    try {
      await api.delete(`/automation/rules/${rule.id}`);
      toast("Rule deleted", "success");
      load();
    } catch (err) {
      toast(normalizeError(err), "error");
    }
  };

  const dispatchNow = async () => {
    try {
      const outcome = await api.post<{ evaluated: number; rule_runs: number; failed: number }>("/automation/dispatch");
      toast(`Evaluated ${outcome.evaluated} records · ${outcome.rule_runs} rule runs`, "success");
      load();
    } catch (err) {
      toast(normalizeError(err), "error");
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-[var(--vbase-slate900)]">Workflow Automation</h1>
          <p className="mt-0.5 text-sm text-[var(--vbase-slate500)]">
            Triggers run server-side with per-record dedupe and a daily cap. Scheduled triggers use the poller or <code className="text-xs">POST /automation/dispatch</code>.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button onClick={dispatchNow} className="vbase-btn-secondary flex items-center gap-1.5"><IconPlay className="h-4 w-4" /> Run scheduler now</button>
          <button onClick={() => setBuilderOpen(true)} className="vbase-btn-primary flex items-center gap-1.5"><IconPlus className="h-4 w-4" /> New rule</button>
        </div>
      </header>

      {forbidden && (
        <div className="vbase-card p-3 text-sm text-[var(--vbase-slate600)]">
          Your role can view automation but not change it. Ask an administrator for the <strong>manage_automation</strong> permission.
        </div>
      )}

      {loading ? (
        <div className="flex h-48 items-center justify-center text-sm text-[var(--vbase-slate500)]"><IconLoader2 className="mr-2 h-5 w-5 animate-spin" /> Loading rules…</div>
      ) : (
        <div className="grid gap-4 xl:grid-cols-3">
          <section className="xl:col-span-2 space-y-2">
            {rules.map((rule) => (
              <article key={rule.id} className="vbase-card p-4">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <h2 className="truncate text-sm font-semibold">{rule.name}</h2>
                    <p className="mt-0.5 text-xs text-[var(--vbase-slate500)]">
                      when <code className="rounded bg-[var(--vbase-bg-alt)] px-1">{rule.trigger}</code>
                      {rule.conditions.length > 0 && ` · ${rule.conditions.length} condition(s)`}
                      {` · ${rule.actions.length} action(s)`}
                      {rule.last_run_at && ` · last run ${formatDateTime(rule.last_run_at)}`}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className={`rounded-full px-2 py-0.5 text-[11px] ${rule.is_active ? "bg-[var(--vbase-green)]/10 text-[var(--vbase-green)]" : "bg-[var(--vbase-slate200)] text-[var(--vbase-slate600)]"}`}>
                      {rule.is_active ? "Active" : "Paused"}
                    </span>
                    <button onClick={() => toggle(rule)} className="vbase-btn-ghost text-xs">{rule.is_active ? "Pause" : "Enable"}</button>
                    <button onClick={() => remove(rule)} aria-label={`Delete ${rule.name}`} className="vbase-btn vbase-btn-icon-sm vbase-btn-danger-soft"><IconTrash2 className="h-3.5 w-3.5" /></button>
                  </div>
                </div>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {rule.actions.map((action, index) => (
                    <span key={index} className="rounded bg-[var(--vbase-indigo)]/10 px-2 py-0.5 text-[11px] text-[var(--vbase-indigo)]">{action.type}</span>
                  ))}
                </div>
                <RuleTester rule={rule} />
              </article>
            ))}
            {!rules.length && <div className="vbase-card p-8 text-center text-sm text-[var(--vbase-slate400)]">No automation rules yet.</div>}
          </section>

          <section className="vbase-card p-4">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold">Execution history</h2>
              <button onClick={load} aria-label="Refresh history" className="vbase-btn-ghost p-1"><IconRefreshCcw className="h-3.5 w-3.5" /></button>
            </div>
            <ul className="mt-2 max-h-[60vh] space-y-2 overflow-y-auto">
              {runs.map((run) => (
                <li key={run.id} className="rounded-md border border-[var(--vbase-border)] p-2 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate font-medium">{run.rule_name || `Rule ${run.rule_id}`}</span>
                    <span className={run.status === "success" ? "text-[var(--vbase-green)]" : run.status === "failed" ? "text-[var(--vbase-red)]" : "text-[var(--vbase-slate500)]"}>{run.status}</span>
                  </div>
                  <p className="mt-0.5 text-[var(--vbase-slate500)]">
                    {run.trigger} · {run.entity_type} #{run.entity_id} · {formatDateTime(run.started_at)}
                  </p>
                  {run.error && <p className="mt-1 text-[var(--vbase-red)]">{run.error}</p>}
                </li>
              ))}
              {!runs.length && <li className="py-4 text-center text-xs text-[var(--vbase-slate400)]">No runs recorded.</li>}
            </ul>
          </section>
        </div>
      )}

      {builderOpen && meta && (
        <RuleBuilder meta={meta} onClose={() => setBuilderOpen(false)} onSaved={() => { setBuilderOpen(false); load(); }} />
      )}
    </div>
  );
}

function RuleTester({ rule }: { rule: AutomationRule }) {
  const [entityType, setEntityType] = useState("lead");
  const [entityId, setEntityId] = useState("");
  const [result, setResult] = useState<string | null>(null);

  const test = async () => {
    if (!entityId.trim()) {
      toast("Enter a record id to test against", "error");
      return;
    }
    try {
      const outcome = await api.post<{ matched: boolean; dry_run: boolean; would_run?: unknown[]; outcomes?: unknown[] }>(
        `/automation/rules/${rule.id}/test`,
        { entity_type: entityType, entity_id: Number(entityId), dry_run: true },
      );
      setResult(outcome.matched ? `Matches. Would run ${outcome.would_run?.length || 0} action(s).` : "Conditions do not match this record.");
    } catch (err) {
      toast(normalizeError(err), "error");
    }
  };

  return (
    <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-[var(--vbase-border)] pt-2">
      <span className="text-[11px] text-[var(--vbase-slate500)]">Dry-run test:</span>
      <select value={entityType} onChange={(e) => setEntityType(e.target.value)} aria-label="Entity type" className="vbase-select h-7 text-xs">
        {["lead", "contact", "company", "opportunity", "activity"].map((value) => <option key={value}>{value}</option>)}
      </select>
      <input value={entityId} onChange={(e) => setEntityId(e.target.value)} inputMode="numeric" placeholder="record id" className="vbase-input h-7 w-24 text-xs" />
      <button onClick={test} className="vbase-btn-secondary h-7 text-xs">Test</button>
      {result && <span className="text-[11px] text-[var(--vbase-slate600)]">{result}</span>}
    </div>
  );
}

function RuleBuilder({ meta, onClose, onSaved }: { meta: Meta; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState("");
  const [trigger, setTrigger] = useState(meta.triggers[0]);
  const [conditions, setConditions] = useState<{ field: string; op: string; value: string }[]>([]);
  const [actions, setActions] = useState<DraftAction[]>([{ type: "create_task", params: { title: "Follow up", due_in_days: "2" } }]);
  const [runOnce, setRunOnce] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const save = async () => {
    if (!name.trim()) {
      toast("Name the rule", "error");
      return;
    }
    setSaving(true);
    try {
      await api.post("/automation/rules", {
        name: name.trim(),
        trigger,
        conditions: conditions.filter((c) => c.field).map((c) => ({ field: c.field, op: c.op, value: c.value })),
        actions: actions.map((action) => ({ type: action.type, params: action.params })),
        run_once_per_record: runOnce,
      });
      toast("Rule created", "success");
      onSaved();
    } catch (err) {
      toast(normalizeError(err), "error");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/40 p-4 pt-10" role="dialog" aria-modal="true" aria-labelledby="rule-title">
      <div className="w-full max-w-2xl rounded-xl border border-[var(--vbase-border)] bg-[var(--vbase-bg)] p-5 shadow-xl">
        <h2 id="rule-title" className="text-base font-semibold">New automation rule</h2>

        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          <label className="flex flex-col gap-1 text-xs text-[var(--vbase-slate500)] sm:col-span-2">
            Rule name
            <input autoFocus value={name} onChange={(e) => setName(e.target.value)} className="vbase-input" placeholder="Create a task when a qualified lead is assigned" />
          </label>
          <label className="flex flex-col gap-1 text-xs text-[var(--vbase-slate500)]">
            Trigger
            <select value={trigger} onChange={(e) => setTrigger(e.target.value)} className="vbase-select">
              {meta.triggers.map((value) => <option key={value}>{value}</option>)}
            </select>
          </label>
          <label className="mt-5 flex items-center gap-2 text-xs text-[var(--vbase-slate500)]">
            <input type="checkbox" checked={runOnce} onChange={(e) => setRunOnce(e.target.checked)} /> Run once per record
          </label>
        </div>

        <section className="mt-4">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-[var(--vbase-slate500)]">Conditions (all must match)</h3>
            <button onClick={() => setConditions((c) => [...c, { field: "lifecycle_stage", op: "eq", value: "Qualified" }])} className="vbase-btn-ghost text-xs">+ Condition</button>
          </div>
          {conditions.map((condition, index) => (
            <div key={index} className="mt-2 grid grid-cols-3 gap-2">
              <input value={condition.field} onChange={(e) => setConditions((c) => c.map((row, i) => (i === index ? { ...row, field: e.target.value } : row)))} placeholder="field" className="vbase-input h-8 text-xs" />
              <select value={condition.op} onChange={(e) => setConditions((c) => c.map((row, i) => (i === index ? { ...row, op: e.target.value } : row)))} className="vbase-select h-8 text-xs">
                {meta.operators.map((op) => <option key={op}>{op}</option>)}
              </select>
              <input value={condition.value} onChange={(e) => setConditions((c) => c.map((row, i) => (i === index ? { ...row, value: e.target.value } : row)))} placeholder="value" className="vbase-input h-8 text-xs" />
            </div>
          ))}
        </section>

        <section className="mt-4">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-[var(--vbase-slate500)]">Actions</h3>
            <button onClick={() => setActions((a) => [...a, { type: "notify", params: { title: "Automation ran" } }])} className="vbase-btn-ghost text-xs">+ Action</button>
          </div>
          {actions.map((action, index) => {
            const definition = meta.actions.find((a) => a.type === action.type);
            return (
              <div key={index} className="mt-2 rounded-md border border-[var(--vbase-border)] p-2">
                <select
                  value={action.type}
                  onChange={(e) => setActions((a) => a.map((row, i) => (i === index ? { type: e.target.value, params: {} } : row)))}
                  className="vbase-select h-8 text-xs"
                >
                  {meta.actions.map((option) => <option key={option.type} value={option.type}>{option.label}</option>)}
                </select>
                <div className="mt-2 grid gap-2 sm:grid-cols-2">
                  {(definition?.params || []).map((param) => (
                    <label key={param} className="flex flex-col gap-0.5 text-[10px] text-[var(--vbase-slate500)]">
                      {param}
                      <input
                        value={action.params[param] || ""}
                        onChange={(e) => setActions((a) => a.map((row, i) => (i === index ? { ...row, params: { ...row.params, [param]: e.target.value } } : row)))}
                        className="vbase-input h-7 text-xs"
                      />
                    </label>
                  ))}
                </div>
              </div>
            );
          })}
        </section>

        <p className="mt-3 text-[11px] text-[var(--vbase-slate400)]">{meta.note} Actions never re-trigger automation, and every run is logged with a dedupe key.</p>

        <div className="mt-4 flex justify-end gap-2">
          <button onClick={onClose} className="vbase-btn-ghost">Cancel</button>
          <button onClick={save} disabled={saving} className="vbase-btn-primary">{saving ? "Saving…" : "Create rule"}</button>
        </div>
      </div>
    </div>
  );
}
