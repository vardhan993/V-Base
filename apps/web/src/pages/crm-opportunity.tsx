import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { IconArrowLeft, IconCheck, IconLoader2, IconPlus, IconTarget } from "@/lib/icons";
import { api, normalizeError } from "@/lib/api";
import { toast } from "@/lib/store";
import { formatDate, formatDateTime, formatMoney, Opportunity } from "@/lib/crm-api";
import { usePipelines } from "@/lib/use-pipelines";

interface Detail extends Opportunity {
  contacts: { contact_id: number; role?: string | null; name?: string | null; email?: string | null; job_title?: string | null }[];
  activities: { id: number; type: string; title: string; status: string; due_at?: string | null; outcome?: string | null }[];
  quotes: { id: number; quote_number: string; status: string; total: number; currency: string }[];
  owner_history: { from?: string | null; to?: string | null; by?: string | null; at?: string | null }[];
}

interface TimelineEntry {
  kind: string;
  subtype?: string | null;
  id: number;
  title: string;
  body?: string | null;
  status?: string | null;
  actor?: string | null;
  at?: string | null;
}

export function CrmOpportunityDetailPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const dealId = Number(id);
  const [deal, setDeal] = useState<Detail | null>(null);
  const { pipelines } = usePipelines();
  const [timeline, setTimeline] = useState<TimelineEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [amount, setAmount] = useState("");
  const [probability, setProbability] = useState("");
  const [closeDate, setCloseDate] = useState("");
  const [nextAction, setNextAction] = useState("");
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [detail, time] = await Promise.all([
        api.get<Detail>(`/opportunities/${dealId}`),
        api.get<{ entries: TimelineEntry[] }>(`/crm/timeline/opportunity/${dealId}`).catch(() => ({ entries: [] })),
      ]);
      setDeal(detail);
      setTimeline(time.entries);
      setAmount(String(detail.amount));
      setProbability(String(detail.probability));
      setCloseDate(detail.expected_close_date || "");
      setNextAction(detail.next_action || "");
    } catch (err) {
      toast(normalizeError(err), "error");
    } finally {
      setLoading(false);
    }
  }, [dealId]);

  useEffect(() => {
    // A non-numeric :id (a stale or hand-edited URL) would request /opportunities/NaN.
    if (!Number.isFinite(dealId)) {
      setLoading(false);
      return;
    }
    load();
    api.post("/crm/recent-views", { entity_type: "opportunity", entity_id: dealId, label: `Deal #${dealId}` }).catch(() => undefined);
  }, [load, dealId]);

  const stages = pipelines.find((p) => p.id === deal?.pipeline_id)?.stages || [];

  const moveStage = async (stageId: number) => {
    try {
      await api.post(`/opportunities/${dealId}/stage`, { stage_id: stageId });
      toast("Stage updated", "success");
      load();
    } catch (err) {
      toast(normalizeError(err), "error");
    }
  };

  const saveFields = async () => {
    setSaving(true);
    try {
      await api.patch(`/opportunities/${dealId}`, {
        amount: Number(amount) || 0,
        probability: Number(probability) || 0,
        expected_close_date: closeDate || null,
        next_action: nextAction || null,
      });
      toast("Deal updated", "success");
      load();
    } catch (err) {
      toast(normalizeError(err), "error");
    } finally {
      setSaving(false);
    }
  };

  const closeDeal = async (status: "won" | "lost") => {
    let reason: string | null = null;
    if (status === "lost") {
      reason = window.prompt("Loss reason (required)") || null;
      if (!reason) return;
    }
    try {
      await api.post(`/opportunities/${dealId}/close`, { status, loss_reason: reason });
      toast(status === "won" ? "Deal marked won" : "Deal marked lost", "success");
      load();
    } catch (err) {
      toast(normalizeError(err), "error");
    }
  };

  const reopen = async () => {
    try {
      await api.post(`/opportunities/${dealId}/reopen`);
      toast("Deal reopened", "success");
      load();
    } catch (err) {
      toast(normalizeError(err), "error");
    }
  };

  if (loading && !deal) {
    return <div className="flex h-64 items-center justify-center text-sm text-[var(--vbase-slate500)]"><IconLoader2 className="mr-2 h-5 w-5 animate-spin" /> Loading deal…</div>;
  }
  if (!deal) {
    return (
      <div className="vbase-card p-6">
        <p className="text-sm text-[var(--vbase-slate600)]">This deal was not found or you do not have access to it.</p>
        <button onClick={() => navigate("/crm/opportunities")} className="vbase-btn-secondary mt-3">Back to deals</button>
      </div>
    );
  }

  const statusStyles: Record<string, string> = {
    open: "bg-[var(--vbase-indigo)]/10 text-[var(--vbase-indigo)]",
    won: "bg-[var(--vbase-green)]/10 text-[var(--vbase-green)]",
    lost: "bg-[var(--vbase-red)]/10 text-[var(--vbase-red)]",
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <Link to="/crm/opportunities" className="mb-1 inline-flex items-center gap-1 text-xs text-[var(--vbase-slate500)] hover:text-[var(--vbase-indigo)]">
            <IconArrowLeft className="h-3.5 w-3.5" /> All deals
          </Link>
          <h1 className="truncate text-xl font-semibold text-[var(--vbase-slate900)]">{deal.name}</h1>
          <p className="mt-0.5 flex flex-wrap items-center gap-2 text-sm text-[var(--vbase-slate500)]">
            {deal.account_id ? <Link to={`/companies/${deal.account_id}`} className="text-[var(--vbase-indigo)] hover:underline">{deal.account_name}</Link> : "No account"}
            <span>·</span>
            <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium capitalize ${statusStyles[deal.status]}`}>{deal.status}</span>
            {deal.owner_name && <><span>·</span><span>{deal.owner_name}</span></>}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {deal.status === "open" ? (
            <>
              <button onClick={() => closeDeal("won")} className="vbase-btn-secondary flex items-center gap-1.5"><IconCheck className="h-4 w-4" /> Mark won</button>
              <button onClick={() => closeDeal("lost")} className="vbase-btn-ghost">Mark lost</button>
            </>
          ) : (
            <button onClick={reopen} className="vbase-btn-secondary">Reopen deal</button>
          )}
          <Link to={`/crm/quotes?opportunity_id=${deal.id}`} className="vbase-btn-primary">New quote</Link>
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <section className="vbase-card p-4 lg:col-span-2">
          <h2 className="flex items-center gap-2 text-sm font-semibold"><IconTarget className="h-4 w-4 text-[var(--vbase-indigo)]" /> Deal</h2>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <label className="flex flex-col gap-1 text-xs text-[var(--vbase-slate500)]">
              Amount ({deal.currency})
              <input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" disabled={deal.status !== "open"} className="vbase-input" />
            </label>
            <label className="flex flex-col gap-1 text-xs text-[var(--vbase-slate500)]">
              Probability (%)
              <input value={probability} onChange={(e) => setProbability(e.target.value)} inputMode="numeric" disabled={deal.status !== "open"} className="vbase-input" />
            </label>
            <label className="flex flex-col gap-1 text-xs text-[var(--vbase-slate500)]">
              Expected close
              <input type="date" value={closeDate} onChange={(e) => setCloseDate(e.target.value)} disabled={deal.status !== "open"} className="vbase-input" />
            </label>
            <label className="flex flex-col gap-1 text-xs text-[var(--vbase-slate500)]">
              Stage
              <select value={deal.stage_id} onChange={(e) => moveStage(Number(e.target.value))} disabled={deal.status !== "open"} className="vbase-select">
                {stages.map((stage) => <option key={stage.id} value={stage.id}>{stage.name} · {stage.probability}%</option>)}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-xs text-[var(--vbase-slate500)] sm:col-span-2">
              Next action
              <input value={nextAction} onChange={(e) => setNextAction(e.target.value)} disabled={deal.status !== "open"} className="vbase-input" placeholder="Send revised proposal" />
            </label>
          </div>
          {deal.status === "open" && (
            <div className="mt-3 flex justify-end">
              <button onClick={saveFields} disabled={saving} className="vbase-btn-primary">{saving ? "Saving…" : "Save changes"}</button>
            </div>
          )}
          <dl className="mt-4 grid grid-cols-2 gap-2 border-t border-[var(--vbase-border)] pt-3 text-sm sm:grid-cols-4">
            <div><dt className="text-[11px] uppercase text-[var(--vbase-slate400)]">Weighted</dt><dd className="font-medium tabular-nums">{formatMoney(deal.weighted_value, deal.currency)}</dd></div>
            <div><dt className="text-[11px] uppercase text-[var(--vbase-slate400)]">Stage</dt><dd>{deal.stage_name}</dd></div>
            <div><dt className="text-[11px] uppercase text-[var(--vbase-slate400)]">Close date</dt><dd>{formatDate(deal.expected_close_date)}</dd></div>
            <div><dt className="text-[11px] uppercase text-[var(--vbase-slate400)]">Source</dt><dd>{deal.lead_source || "—"}</dd></div>
          </dl>
          {deal.loss_reason && <p className="mt-3 rounded-md bg-[var(--vbase-red)]/5 p-2 text-xs text-[var(--vbase-red)]">Lost: {deal.loss_reason}</p>}
          {deal.notes && <p className="mt-3 whitespace-pre-line text-sm text-[var(--vbase-slate600)]">{deal.notes}</p>}
        </section>

        <section className="vbase-card p-4">
          <h2 className="text-sm font-semibold">Stakeholders</h2>
          <ul className="mt-2 space-y-2">
            {deal.primary_contact_id && (
              <li className="text-sm">
                <Link to={`/contacts/${deal.primary_contact_id}`} className="font-medium text-[var(--vbase-indigo)] hover:underline">{deal.primary_contact_name}</Link>
                <span className="ml-1 text-[11px] text-[var(--vbase-slate400)]">primary</span>
              </li>
            )}
            {deal.contacts.map((contact) => (
              <li key={contact.contact_id} className="text-sm">
                <Link to={`/contacts/${contact.contact_id}`} className="text-[var(--vbase-indigo)] hover:underline">{contact.name}</Link>
                {contact.job_title && <span className="block text-[11px] text-[var(--vbase-slate500)]">{contact.job_title}</span>}
              </li>
            ))}
            {!deal.primary_contact_id && !deal.contacts.length && <li className="text-xs text-[var(--vbase-slate400)]">No contacts linked.</li>}
          </ul>
          <h3 className="mt-4 text-xs font-semibold uppercase tracking-wide text-[var(--vbase-slate400)]">Owner history</h3>
          <ul className="mt-1 space-y-1 text-[11px] text-[var(--vbase-slate500)]">
            {deal.owner_history.map((entry, index) => (
              <li key={index}>{entry.to || "Unassigned"}{entry.by ? ` · by ${entry.by}` : ""}{entry.at ? ` · ${formatDate(entry.at)}` : ""}</li>
            ))}
            {!deal.owner_history.length && <li>No reassignments.</li>}
          </ul>
          <h3 className="mt-4 text-xs font-semibold uppercase tracking-wide text-[var(--vbase-slate400)]">Quotes</h3>
          <ul className="mt-1 space-y-1 text-sm">
            {deal.quotes.map((quote) => (
              <li key={quote.id} className="flex justify-between gap-2">
                <Link to={`/crm/quotes/${quote.id}`} className="text-[var(--vbase-indigo)] hover:underline">{quote.quote_number}</Link>
                <span className="text-xs text-[var(--vbase-slate500)]">{quote.status} · {formatMoney(quote.total, quote.currency)}</span>
              </li>
            ))}
            {!deal.quotes.length && <li className="text-xs text-[var(--vbase-slate400)]">No quotes yet.</li>}
          </ul>
        </section>
      </div>

      <section className="vbase-card p-4">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold">Activity timeline</h2>
          <QuickActivity opportunityId={deal.id} onCreated={load} />
        </div>
        <ol className="mt-3 space-y-3">
          {timeline.map((entry) => (
            <li key={`${entry.kind}-${entry.id}`} className="flex gap-3 border-l-2 border-[var(--vbase-border)] pl-3">
              <div className="min-w-0">
                <p className="text-sm">
                  <span className="mr-1.5 rounded bg-[var(--vbase-bg-alt)] px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-[var(--vbase-slate500)]">{entry.kind}</span>
                  {entry.title}
                </p>
                {entry.body && <p className="mt-0.5 line-clamp-3 whitespace-pre-line text-xs text-[var(--vbase-slate600)]">{entry.body}</p>}
                <p className="mt-0.5 text-[11px] text-[var(--vbase-slate400)]">{entry.actor ? `${entry.actor} · ` : ""}{formatDateTime(entry.at)}</p>
              </div>
            </li>
          ))}
          {!timeline.length && <li className="text-xs text-[var(--vbase-slate400)]">Nothing recorded yet.</li>}
        </ol>
      </section>
    </div>
  );
}

function QuickActivity({ opportunityId, onCreated }: { opportunityId: number; onCreated: () => void }) {
  const [open, setOpen] = useState(false);
  const [type, setType] = useState("call");
  const [title, setTitle] = useState("");
  const [due, setDue] = useState("");
  const [saving, setSaving] = useState(false);

  const save = async () => {
    if (!title.trim()) {
      toast("Add a title", "error");
      return;
    }
    setSaving(true);
    try {
      await api.post("/activities", {
        type,
        title: title.trim(),
        due_at: due ? new Date(due).toISOString() : undefined,
        opportunity_id: opportunityId,
      });
      toast("Activity logged", "success");
      setOpen(false);
      setTitle("");
      setDue("");
      onCreated();
    } catch (err) {
      toast(normalizeError(err), "error");
    } finally {
      setSaving(false);
    }
  };

  if (!open) {
    return <button onClick={() => setOpen(true)} className="vbase-btn-ghost flex items-center gap-1.5 text-xs"><IconPlus className="h-3.5 w-3.5" /> Log activity</button>;
  }
  return (
    <div className="flex flex-wrap items-end gap-2">
      <select value={type} onChange={(e) => setType(e.target.value)} aria-label="Activity type" className="vbase-select h-8 text-xs">
        {["call", "meeting", "email", "note", "task", "follow_up"].map((value) => <option key={value} value={value}>{value}</option>)}
      </select>
      <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="What happened?" className="vbase-input h-8 w-56 text-xs" />
      <input type="datetime-local" value={due} onChange={(e) => setDue(e.target.value)} aria-label="When" className="vbase-input h-8 text-xs" />
      <button onClick={save} disabled={saving} className="vbase-btn-primary h-8 text-xs">Save</button>
      <button onClick={() => setOpen(false)} className="vbase-btn-ghost h-8 text-xs">Cancel</button>
    </div>
  );
}
