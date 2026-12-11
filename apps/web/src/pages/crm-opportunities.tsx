import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import {
  IconColumns3,
  IconLoader2,
  IconPlus,
  IconSearch,
  IconTable2,
  IconX,
} from "@/lib/icons";
import { api, normalizeError } from "@/lib/api";
import { toast } from "@/lib/store";
import { formatDate, formatMoney, Opportunity, Pipeline } from "@/lib/crm-api";
import { usePipelines } from "@/lib/use-pipelines";
import { toInt } from "@/lib/utils";

interface BoardColumn {
  stage_id: number;
  name: string;
  position: number;
  probability: number;
  is_won: boolean;
  is_lost: boolean;
  required_fields: string[];
  items: Opportunity[];
  total_value: number;
  weighted_value: number;
}

interface BoardResponse {
  pipeline: { id: number; name: string };
  columns: BoardColumn[];
}

const STATUSES = ["all", "open", "won", "lost"] as const;

export function CrmOpportunitiesPage() {
  const [params, setParams] = useSearchParams();
  const status = params.get("status") || "all";
  const pipelineParam = params.get("pipeline_id");
  const {
    pipelines,
    pipelineId,
    setPipelineId,
    reload: reloadPipelines,
  } = usePipelines(toInt(pipelineParam));
  const [board, setBoard] = useState<BoardResponse | null>(null);
  const [rows, setRows] = useState<Opportunity[]>([]);
  const [view, setView] = useState<"board" | "table">("board");
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState<number | null>(null);
  const [creating, setCreating] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params: Record<string, string | number> = { page_size: 200 };
      if (status !== "all") params.status = status;
      if (query.trim()) params.q = query.trim();
      if (pipelineId) params.pipeline_id = pipelineId;
      const [list, boardData] = await Promise.all([
        api.get<{ items: Opportunity[] }>("/opportunities", { params }),
        pipelineId
          ? api.get<BoardResponse>("/opportunities/board", { params: { pipeline_id: pipelineId } })
          : Promise.resolve(null),
      ]);
      setRows(list.items);
      setBoard(boardData);
    } catch (err) {
      const message = normalizeError(err);
      setError(message);
      toast(message, "error");
    } finally {
      setLoading(false);
    }
  }, [status, query, pipelineId]);

  useEffect(() => {
    const timer = window.setTimeout(load, query ? 250 : 0);
    return () => window.clearTimeout(timer);
  }, [load, query]);

  const move = async (deal: Opportunity, stageId: number) => {
    if (deal.stage_id === stageId) return;
    const previous = board;
    if (board) {
      setBoard({
        ...board,
        columns: board.columns.map((column) => {
          if (column.stage_id === deal.stage_id) {
            return { ...column, items: column.items.filter((item) => item.id !== deal.id) };
          }
          if (column.stage_id === stageId) {
            return { ...column, items: [{ ...deal, stage_id: stageId }, ...column.items] };
          }
          return column;
        }),
      });
    }
    try {
      await api.post(`/opportunities/${deal.id}/stage`, { stage_id: stageId });
      toast(`${deal.name} moved`, "success");
      load();
    } catch (err) {
      setBoard(previous);
      toast(normalizeError(err), "error");
    }
  };

  const summary = useMemo(() => {
    const open = rows.filter((r) => r.status === "open");
    return {
      count: open.length,
      value: open.reduce((sum, r) => sum + r.amount, 0),
      weighted: open.reduce((sum, r) => sum + r.weighted_value, 0),
    };
  }, [rows]);

  return (
    <div className="flex flex-col gap-4">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-[var(--vbase-slate900)]">Deals &amp; Pipelines</h1>
          <p className="mt-0.5 text-sm text-[var(--vbase-slate500)]">
            {summary.count} open · {formatMoney(summary.value)} pipeline · {formatMoney(summary.weighted)} weighted
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select
            value={pipelineId ?? ""}
            onChange={(e) => {
              const value = toInt(e.target.value);
              if (value === null) return;
              setPipelineId(value);
              setParams((prev) => {
                const next = new URLSearchParams(prev);
                next.set("pipeline_id", String(value));
                return next;
              });
            }}
            aria-label="Pipeline"
            className="vbase-select h-9"
          >
            {pipelines.map((pipeline) => (
              <option key={pipeline.id} value={pipeline.id}>{pipeline.name}</option>
            ))}
          </select>
          <div className="flex rounded-md border border-[var(--vbase-border)] p-0.5">
            <button
              onClick={() => setView("board")}
              aria-pressed={view === "board"}
              className={`flex items-center gap-1 rounded px-2 py-1 text-xs ${view === "board" ? "bg-[var(--vbase-indigo)]/10 text-[var(--vbase-indigo)]" : "text-[var(--vbase-slate500)]"}`}
            >
              <IconColumns3 className="h-3.5 w-3.5" /> Board
            </button>
            <button
              onClick={() => setView("table")}
              aria-pressed={view === "table"}
              className={`flex items-center gap-1 rounded px-2 py-1 text-xs ${view === "table" ? "bg-[var(--vbase-indigo)]/10 text-[var(--vbase-indigo)]" : "text-[var(--vbase-slate500)]"}`}
            >
              <IconTable2 className="h-3.5 w-3.5" /> Table
            </button>
          </div>
          <Link to="/crm/opportunities/import" className="vbase-btn-secondary flex items-center gap-1.5">
            Import deals
          </Link>
          <button onClick={() => setCreating(true)} className="vbase-btn-primary flex items-center gap-1.5">
            <IconPlus className="h-4 w-4" /> New deal
          </button>
        </div>
      </header>

      <div className="flex flex-wrap items-center gap-2">
        {STATUSES.map((value) => (
          <button
            key={value}
            onClick={() =>
              setParams((prev) => {
                const next = new URLSearchParams(prev);
                if (value === "all") next.delete("status");
                else next.set("status", value);
                return next;
              })
            }
            className={`rounded-md px-3 py-1.5 text-sm font-medium ${
              status === value
                ? "bg-[var(--vbase-indigo)]/10 text-[var(--vbase-indigo)]"
                : "text-[var(--vbase-slate500)] hover:bg-[var(--vbase-bg-alt)]"
            }`}
          >
            {value === "all" ? "All" : value[0].toUpperCase() + value.slice(1)}
          </button>
        ))}
        <label className="relative ml-auto w-full max-w-xs">
          <IconSearch className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--vbase-slate400)]" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search deals…"
            className="vbase-input h-9 pl-9"
          />
        </label>
      </div>

      {error && <div className="vbase-card border-[var(--vbase-red)]/30 p-3 text-sm text-[var(--vbase-red)]">{error}</div>}

      {loading && !board && !rows.length ? (
        <div className="flex h-56 items-center justify-center text-sm text-[var(--vbase-slate500)]">
          <IconLoader2 className="mr-2 h-5 w-5 animate-spin" /> Loading pipeline…
        </div>
      ) : view === "board" ? (
        <div className="flex gap-3 overflow-x-auto pb-3">
          {(board?.columns || []).map((column) => (
            <section
              key={column.stage_id}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                const id = Number(e.dataTransfer.getData("text/plain"));
                const deal = rows.find((r) => r.id === id);
                if (deal) move(deal, column.stage_id);
                setDragging(null);
              }}
              className="flex min-w-[240px] flex-1 flex-col rounded-lg border border-[var(--vbase-border)] bg-[var(--vbase-bg-alt)]/60"
            >
              <header className="border-b border-[var(--vbase-border)] px-3 py-2">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="truncate text-xs font-semibold uppercase tracking-wide text-[var(--vbase-slate600)]">
                    {column.name}
                  </h2>
                  <span className="text-[11px] text-[var(--vbase-slate400)]">{column.items.length}</span>
                </div>
                <p className="mt-0.5 text-[11px] text-[var(--vbase-slate500)]">
                  {formatMoney(column.total_value)} · {column.probability}%
                </p>
              </header>
              <div className="flex max-h-[62vh] flex-col gap-2 overflow-y-auto p-2">
                {column.items.map((deal) => (
                  <article
                    key={deal.id}
                    draggable
                    onDragStart={(e) => {
                      e.dataTransfer.setData("text/plain", String(deal.id));
                      setDragging(deal.id);
                    }}
                    onDragEnd={() => setDragging(null)}
                    className={`cursor-grab rounded-md border border-[var(--vbase-border)] bg-[var(--vbase-bg)] p-2.5 shadow-sm ${
                      dragging === deal.id ? "opacity-50" : ""
                    }`}
                  >
                    <Link to={`/crm/opportunities/${deal.id}`} className="block truncate text-sm font-medium text-[var(--vbase-slate900)] hover:text-[var(--vbase-indigo)]">
                      {deal.name}
                    </Link>
                    <p className="mt-0.5 truncate text-[11px] text-[var(--vbase-slate500)]">{deal.account_name || "No account"}</p>
                    <div className="mt-1.5 flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold tabular-nums">{formatMoney(deal.amount, deal.currency)}</span>
                      <span className="text-[11px] text-[var(--vbase-slate500)]">{deal.probability}%</span>
                    </div>
                    <div className="mt-1 flex items-center justify-between gap-2 text-[11px]">
                      <span className={deal.overdue_close ? "font-medium text-[var(--vbase-red)]" : "text-[var(--vbase-slate500)]"}>
                        {deal.expected_close_date ? formatDate(deal.expected_close_date) : "No close date"}
                      </span>
                      {(deal.days_stalled ?? 0) >= 21 && <span className="text-[var(--vbase-amber,#b45309)]">{deal.days_stalled}d idle</span>}
                    </div>
                  </article>
                ))}
                {!column.items.length && (
                  <p className="py-6 text-center text-[11px] text-[var(--vbase-slate400)]">Drop a deal here</p>
                )}
              </div>
            </section>
          ))}
        </div>
      ) : (
        <div className="vbase-card overflow-x-auto">
          <table className="vbase-table-fluid min-w-full text-sm">
            <thead className="bg-[var(--vbase-bg-alt)] text-left text-[11px] uppercase tracking-wide text-[var(--vbase-slate500)]">
              <tr>
                {[
                  { label: "Deal", hidden: false },
                  { label: "Account", hidden: false },
                  { label: "Stage", hidden: false },
                  { label: "Amount", hidden: false },
                  { label: "Prob.", hidden: true },
                  { label: "Weighted", hidden: true },
                  { label: "Close", hidden: true },
                  { label: "Owner", hidden: true },
                  { label: "Status", hidden: true },
                ].map((col) => (
                  <th
                    key={col.label}
                    className={
                      col.hidden
                        ? "hidden whitespace-nowrap px-3 py-2 font-medium md:table-cell"
                        : "whitespace-nowrap px-3 py-2 font-medium"
                    }
                  >
                    {col.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--vbase-border)]">
              {rows.map((deal) => (
                <tr key={deal.id} className="hover:bg-[var(--vbase-bg-alt)]/60">
                  <td className="px-3 py-2">
                    <Link className="block break-all font-medium text-[var(--vbase-indigo)] hover:underline" to={`/crm/opportunities/${deal.id}`}>{deal.name}</Link>
                  </td>
                  <td className="px-3 py-2 break-all text-[var(--vbase-slate600)]">{deal.account_name || "—"}</td>
                  <td className="px-3 py-2">{deal.stage_name}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{formatMoney(deal.amount, deal.currency)}</td>
                  <td className="hidden px-3 py-2 text-right tabular-nums md:table-cell">{deal.probability}%</td>
                  <td className="hidden px-3 py-2 text-right tabular-nums md:table-cell">{formatMoney(deal.weighted_value, deal.currency)}</td>
                  <td className={`hidden px-3 py-2 whitespace-nowrap md:table-cell ${deal.overdue_close ? "text-[var(--vbase-red)]" : ""}`}>{formatDate(deal.expected_close_date)}</td>
                  <td className="hidden px-3 py-2 text-[var(--vbase-slate600)] md:table-cell">{deal.owner_name || "—"}</td>
                  <td className="hidden px-3 py-2 capitalize md:table-cell">{deal.status}</td>
                </tr>
              ))}
              {!rows.length && (
                <tr><td colSpan={9} className="px-3 py-10 text-center text-sm text-[var(--vbase-slate400)]">No deals match these filters.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {creating && (
        <DealDialog
          pipelines={pipelines}
          defaultPipelineId={pipelineId}
          onClose={() => setCreating(false)}
          onSaved={() => {
            setCreating(false);
            load();
            void reloadPipelines();
          }}
        />
      )}
    </div>
  );
}

function DealDialog({
  pipelines,
  defaultPipelineId,
  onClose,
  onSaved,
}: {
  pipelines: Pipeline[];
  defaultPipelineId: number | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState("");
  const [amount, setAmount] = useState("0");
  const [currency, setCurrency] = useState("INR");
  const [closeDate, setCloseDate] = useState("");
  const [pipelineId, setPipelineId] = useState(defaultPipelineId ?? pipelines[0]?.id ?? 0);
  const [accounts, setAccounts] = useState<{ id: number; name: string }[]>([]);
  const [contacts, setContacts] = useState<{ id: number; label: string }[]>([]);
  const [accountId, setAccountId] = useState("");
  const [contactId, setContactId] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    api.get<{ items: { id: number; name: string }[] }>("/companies", { params: { page_size: 200 } })
      .then((data) => setAccounts(data.items.map((c) => ({ id: c.id, name: c.name }))))
      .catch(() => undefined);
    api.get<{ items: { id: number; display_name?: string; full_name?: string; email?: string }[] }>("/contacts", { params: { page_size: 200 } })
      .then((data) => setContacts(data.items.map((c) => ({ id: c.id, label: c.display_name || c.full_name || c.email || `Contact ${c.id}` }))))
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const save = async () => {
    if (!name.trim()) {
      toast("Give the deal a name", "error");
      return;
    }
    setSaving(true);
    try {
      await api.post("/opportunities", {
        name: name.trim(),
        amount: Number(amount) || 0,
        currency,
        expected_close_date: closeDate || undefined,
        pipeline_id: pipelineId || undefined,
        account_id: accountId ? Number(accountId) : undefined,
        primary_contact_id: contactId ? Number(contactId) : undefined,
      });
      toast("Deal created", "success");
      onSaved();
    } catch (err) {
      toast(normalizeError(err), "error");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/40 p-4 pt-16" role="dialog" aria-modal="true" aria-labelledby="deal-dialog-title">
      <div className="w-full max-w-lg rounded-xl border border-[var(--vbase-border)] bg-[var(--vbase-bg)] p-5 shadow-xl">
        <div className="flex items-center justify-between">
          <h2 id="deal-dialog-title" className="text-base font-semibold">New deal</h2>
          <button onClick={onClose} aria-label="Close" className="vbase-btn-ghost p-1"><IconX className="h-4 w-4" /></button>
        </div>
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          <label className="flex flex-col gap-1 text-xs text-[var(--vbase-slate500)] sm:col-span-2">
            Deal name
            <input autoFocus value={name} onChange={(e) => setName(e.target.value)} className="vbase-input" placeholder="Enterprise rollout — Acme" />
          </label>
          <label className="flex flex-col gap-1 text-xs text-[var(--vbase-slate500)]">
            Amount
            <input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" className="vbase-input" />
          </label>
          <label className="flex flex-col gap-1 text-xs text-[var(--vbase-slate500)]">
            Currency
            <select value={currency} onChange={(e) => setCurrency(e.target.value)} className="vbase-select">
              {["INR", "USD", "EUR", "GBP", "AED", "SGD"].map((code) => <option key={code}>{code}</option>)}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs text-[var(--vbase-slate500)]">
            Expected close
            <input type="date" value={closeDate} onChange={(e) => setCloseDate(e.target.value)} className="vbase-input" />
          </label>
          <label className="flex flex-col gap-1 text-xs text-[var(--vbase-slate500)]">
            Pipeline
            <select value={pipelineId} onChange={(e) => setPipelineId(Number(e.target.value))} className="vbase-select">
              {pipelines.map((pipeline) => <option key={pipeline.id} value={pipeline.id}>{pipeline.name}</option>)}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs text-[var(--vbase-slate500)]">
            Account
            <select value={accountId} onChange={(e) => setAccountId(e.target.value)} className="vbase-select">
              <option value="">No account</option>
              {accounts.map((account) => <option key={account.id} value={account.id}>{account.name}</option>)}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs text-[var(--vbase-slate500)]">
            Primary contact
            <select value={contactId} onChange={(e) => setContactId(e.target.value)} className="vbase-select">
              <option value="">No contact</option>
              {contacts.map((contact) => <option key={contact.id} value={contact.id}>{contact.label}</option>)}
            </select>
          </label>
        </div>
        <div className="mt-5 flex justify-end gap-2">
          <button onClick={onClose} className="vbase-btn-ghost">Cancel</button>
          <button onClick={save} disabled={saving} className="vbase-btn-primary">
            {saving ? "Creating…" : "Create deal"}
          </button>
        </div>
      </div>
    </div>
  );
}
