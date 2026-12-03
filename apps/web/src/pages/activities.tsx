import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { IconCalendarDays, IconCheck, IconClock, IconLoader2, IconPlus, IconTrash2, IconX } from "@/lib/icons";
import { api, normalizeError } from "@/lib/api";
import { toast } from "@/lib/store";
import { Activity, formatDateTime } from "@/lib/crm-api";

const VIEWS = ["today", "upcoming", "overdue", "completed", "all"] as const;
const TYPES = ["task", "call", "meeting", "email", "note", "follow_up"] as const;

export function ActivitiesPage() {
  const [params, setParams] = useSearchParams();
  const view = (params.get("view") || "today") as (typeof VIEWS)[number];
  const [items, setItems] = useState<Activity[]>([]);
  const [summary, setSummary] = useState<Record<string, number> | null>(null);
  const [mode, setMode] = useState<"agenda" | "calendar">("agenda");
  const [typeFilter, setTypeFilter] = useState("");
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [month, setMonth] = useState(() => new Date());

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [list, stats] = await Promise.all([
        api.get<{ items: Activity[] }>("/activities", {
          params: { view, page_size: 200, ...(typeFilter ? { type: typeFilter } : {}) },
        }),
        api.get<Record<string, number>>("/activities/summary").catch(() => null),
      ]);
      setItems(list.items);
      setSummary(stats);
    } catch (err) {
      toast(normalizeError(err), "error");
    } finally {
      setLoading(false);
    }
  }, [view, typeFilter]);

  useEffect(() => {
    load();
  }, [load]);

  const toggle = async (activity: Activity) => {
    try {
      if (activity.status === "completed") {
        await api.patch(`/activities/${activity.id}`, { status: "open" });
      } else {
        await api.post(`/activities/${activity.id}/complete`, {});
      }
      load();
    } catch (err) {
      toast(normalizeError(err), "error");
    }
  };

  const remove = async (activity: Activity) => {
    if (!window.confirm(`Delete “${activity.title}”?`)) return;
    try {
      await api.delete(`/activities/${activity.id}`);
      toast("Activity deleted", "success");
      load();
    } catch (err) {
      toast(normalizeError(err), "error");
    }
  };

  const monthDays = useMemo(() => {
    const first = new Date(month.getFullYear(), month.getMonth(), 1);
    const start = new Date(first);
    start.setDate(first.getDate() - first.getDay());
    return Array.from({ length: 42 }, (_, index) => {
      const date = new Date(start);
      date.setDate(start.getDate() + index);
      return date;
    });
  }, [month]);

  const byDay = useMemo(() => {
    const map = new Map<string, Activity[]>();
    for (const activity of items) {
      if (!activity.due_at) continue;
      const key = new Date(activity.due_at).toDateString();
      map.set(key, [...(map.get(key) || []), activity]);
    }
    return map;
  }, [items]);

  return (
    <div className="flex flex-col gap-4">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-[var(--vbase-slate900)]">Activities &amp; Calendar</h1>
          <p className="mt-0.5 text-sm text-[var(--vbase-slate500)]">
            {summary ? `${summary.open} open · ${summary.overdue} overdue · ${summary.today} today` : "Tasks, calls, meetings and follow-ups"}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex rounded-md border border-[var(--vbase-border)] p-0.5">
            <button onClick={() => setMode("agenda")} aria-pressed={mode === "agenda"} className={`rounded px-2 py-1 text-xs ${mode === "agenda" ? "bg-[var(--vbase-indigo)]/10 text-[var(--vbase-indigo)]" : "text-[var(--vbase-slate500)]"}`}>Agenda</button>
            <button onClick={() => setMode("calendar")} aria-pressed={mode === "calendar"} className={`rounded px-2 py-1 text-xs ${mode === "calendar" ? "bg-[var(--vbase-indigo)]/10 text-[var(--vbase-indigo)]" : "text-[var(--vbase-slate500)]"}`}>Calendar</button>
          </div>
          <button onClick={() => setCreating(true)} className="vbase-btn-primary flex items-center gap-1.5"><IconPlus className="h-4 w-4" /> New activity</button>
        </div>
      </header>

      <div className="flex flex-wrap items-center gap-2">
        {VIEWS.map((value) => (
          <button
            key={value}
            onClick={() => setParams((prev) => { const next = new URLSearchParams(prev); next.set("view", value); return next; })}
            className={`rounded-md px-3 py-1.5 text-sm font-medium capitalize ${view === value ? "bg-[var(--vbase-indigo)]/10 text-[var(--vbase-indigo)]" : "text-[var(--vbase-slate500)] hover:bg-[var(--vbase-bg-alt)]"}`}
          >
            {value}
          </button>
        ))}
        <select value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)} aria-label="Filter by type" className="vbase-select ml-auto h-9">
          <option value="">All types</option>
          {TYPES.map((type) => <option key={type} value={type}>{type}</option>)}
        </select>
      </div>

      {creating && <ActivityDialog onClose={() => setCreating(false)} onSaved={() => { setCreating(false); load(); }} />}

      {loading ? (
        <div className="flex h-56 items-center justify-center text-sm text-[var(--vbase-slate500)]"><IconLoader2 className="mr-2 h-5 w-5 animate-spin" /> Loading activities…</div>
      ) : mode === "agenda" ? (
        <div className="vbase-card overflow-hidden">
          {items.length === 0 ? (
            <div className="p-10 text-center">
              <IconCalendarDays className="mx-auto h-8 w-8 text-[var(--vbase-slate300)]" />
              <p className="mt-2 text-sm text-[var(--vbase-slate500)]">Nothing here. Create an activity or pick another view.</p>
            </div>
          ) : (
            <ul className="divide-y divide-[var(--vbase-border)]">
              {items.map((activity) => (
                <li key={activity.id} className="flex items-start gap-3 px-4 py-3">
                  <button
                    onClick={() => toggle(activity)}
                    aria-label={activity.status === "completed" ? `Reopen ${activity.title}` : `Complete ${activity.title}`}
                    className={`mt-0.5 flex h-5 w-5 flex-shrink-0 items-center justify-center rounded-full border ${activity.status === "completed" ? "border-[var(--vbase-green)] bg-[var(--vbase-green)] text-white" : "border-[var(--vbase-border)] text-transparent hover:border-[var(--vbase-green)]"}`}
                  >
                    <IconCheck className="h-3 w-3" />
                  </button>
                  <div className="min-w-0 flex-1">
                    <p className={`text-sm font-medium ${activity.status === "completed" ? "text-[var(--vbase-slate400)] line-through" : "text-[var(--vbase-slate900)]"}`}>{activity.title}</p>
                    <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[var(--vbase-slate500)]">
                      <span className="rounded bg-[var(--vbase-bg-alt)] px-1.5 py-0.5 text-[10px] uppercase tracking-wide">{activity.type}</span>
                      {activity.due_at && (
                        <span className={activity.overdue ? "flex items-center gap-1 font-medium text-[var(--vbase-red)]" : "flex items-center gap-1"}>
                          <IconClock className="h-3 w-3" /> {formatDateTime(activity.due_at)}{activity.overdue ? " · overdue" : ""}
                        </span>
                      )}
                      <span>{activity.priority}</span>
                      {activity.opportunity_name && activity.opportunity_id && <Link className="text-[var(--vbase-indigo)] hover:underline" to={`/crm/opportunities/${activity.opportunity_id}`}>{activity.opportunity_name}</Link>}
                      {activity.contact_name && activity.contact_id && <Link className="text-[var(--vbase-indigo)] hover:underline" to={`/contacts/${activity.contact_id}`}>{activity.contact_name}</Link>}
                      {activity.company_name && activity.company_id && <Link className="text-[var(--vbase-indigo)] hover:underline" to={`/companies/${activity.company_id}`}>{activity.company_name}</Link>}
                      {activity.recurrence !== "none" && <span>repeats {activity.recurrence}</span>}
                    </div>
                    {activity.description && <p className="mt-1 line-clamp-2 text-xs text-[var(--vbase-slate600)]">{activity.description}</p>}
                    {activity.outcome && <p className="mt-1 text-xs text-[var(--vbase-slate600)]">Outcome: {activity.outcome}</p>}
                  </div>
                  <button onClick={() => remove(activity)} aria-label={`Delete ${activity.title}`} className="vbase-btn vbase-btn-icon-sm vbase-btn-danger-soft"><IconTrash2 className="h-4 w-4" /></button>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : (
        <div className="vbase-card p-4">
          <div className="mb-3 flex items-center justify-between">
            <button onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))} className="vbase-btn-ghost">←</button>
            <h2 className="text-sm font-semibold">{month.toLocaleDateString(undefined, { month: "long", year: "numeric" })}</h2>
            <button onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))} className="vbase-btn-ghost">→</button>
          </div>
          <div className="grid grid-cols-7 gap-1 text-center text-[10px] uppercase tracking-wide text-[var(--vbase-slate400)]">
            {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((day) => <div key={day} className="py-1">{day}</div>)}
          </div>
          <div className="grid grid-cols-7 gap-1">
            {monthDays.map((date) => {
              const entries = byDay.get(date.toDateString()) || [];
              const inMonth = date.getMonth() === month.getMonth();
              return (
                <div key={date.toISOString()} className={`min-h-[76px] rounded border border-[var(--vbase-border)] p-1 ${inMonth ? "bg-[var(--vbase-bg)]" : "bg-[var(--vbase-bg-alt)]/60 opacity-60"}`}>
                  <p className="text-[10px] text-[var(--vbase-slate400)]">{date.getDate()}</p>
                  {entries.slice(0, 3).map((entry) => (
                    <p key={entry.id} title={entry.title} className={`mt-0.5 truncate rounded px-1 text-[10px] ${entry.overdue ? "bg-[var(--vbase-red)]/10 text-[var(--vbase-red)]" : "bg-[var(--vbase-indigo)]/10 text-[var(--vbase-indigo)]"}`}>
                      {entry.title}
                    </p>
                  ))}
                  {entries.length > 3 && <p className="text-[10px] text-[var(--vbase-slate400)]">+{entries.length - 3}</p>}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

function ActivityDialog({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const [type, setType] = useState("task");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [due, setDue] = useState("");
  const [reminder, setReminder] = useState("");
  const [priority, setPriority] = useState("Medium");
  const [recurrence, setRecurrence] = useState("none");
  const [opportunityId, setOpportunityId] = useState("");
  const [contactId, setContactId] = useState("");
  const [companyId, setCompanyId] = useState("");
  const [leadId, setLeadId] = useState("");
  const [deals, setDeals] = useState<{ id: number; name: string }[]>([]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    api.get<{ items: { id: number; name: string }[] }>("/opportunities", { params: { page_size: 200, status: "open" } })
      .then((data) => setDeals(data.items.map((deal) => ({ id: deal.id, name: deal.name }))))
      .catch(() => undefined);
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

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
        description: description || undefined,
        due_at: due ? new Date(due).toISOString() : undefined,
        reminder_at: reminder ? new Date(reminder).toISOString() : undefined,
        priority,
        recurrence,
        opportunity_id: opportunityId ? Number(opportunityId) : undefined,
        contact_id: contactId ? Number(contactId) : undefined,
        company_id: companyId ? Number(companyId) : undefined,
        lead_id: leadId ? Number(leadId) : undefined,
      });
      toast("Activity created", "success");
      onSaved();
    } catch (err) {
      toast(normalizeError(err), "error");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/40 p-4 pt-16" role="dialog" aria-modal="true" aria-labelledby="activity-title">
      <div className="w-full max-w-lg rounded-xl border border-[var(--vbase-border)] bg-[var(--vbase-bg)] p-5 shadow-xl">
        <div className="flex items-center justify-between">
          <h2 id="activity-title" className="text-base font-semibold">New activity</h2>
          <button onClick={onClose} aria-label="Close" className="vbase-btn-ghost p-1"><IconX className="h-4 w-4" /></button>
        </div>
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          <label className="flex flex-col gap-1 text-xs text-[var(--vbase-slate500)]">
            Type
            <select value={type} onChange={(e) => setType(e.target.value)} className="vbase-select">
              {TYPES.map((value) => <option key={value} value={value}>{value}</option>)}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs text-[var(--vbase-slate500)]">
            Priority
            <select value={priority} onChange={(e) => setPriority(e.target.value)} className="vbase-select">
              {["Low", "Medium", "High", "Urgent"].map((value) => <option key={value}>{value}</option>)}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs text-[var(--vbase-slate500)] sm:col-span-2">
            Title
            <input autoFocus value={title} onChange={(e) => setTitle(e.target.value)} className="vbase-input" placeholder="Follow up on the proposal" />
          </label>
          <label className="flex flex-col gap-1 text-xs text-[var(--vbase-slate500)]">
            Due
            <input type="datetime-local" value={due} onChange={(e) => setDue(e.target.value)} className="vbase-input" />
          </label>
          <label className="flex flex-col gap-1 text-xs text-[var(--vbase-slate500)]">
            Reminder
            <input type="datetime-local" value={reminder} onChange={(e) => setReminder(e.target.value)} className="vbase-input" />
          </label>
          <label className="flex flex-col gap-1 text-xs text-[var(--vbase-slate500)]">
            Recurrence
            <select value={recurrence} onChange={(e) => setRecurrence(e.target.value)} className="vbase-select">
              {["none", "daily", "weekly", "monthly"].map((value) => <option key={value}>{value}</option>)}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs text-[var(--vbase-slate500)]">
            Opportunity
            <select value={opportunityId} onChange={(e) => setOpportunityId(e.target.value)} className="vbase-select">
              <option value="">None</option>
              {deals.map((deal) => <option key={deal.id} value={deal.id}>{deal.name}</option>)}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs text-[var(--vbase-slate500)]">
            Contact ID
            <input value={contactId} onChange={(e) => setContactId(e.target.value)} inputMode="numeric" className="vbase-input" placeholder="optional" />
          </label>
          <label className="flex flex-col gap-1 text-xs text-[var(--vbase-slate500)]">
            Company ID
            <input value={companyId} onChange={(e) => setCompanyId(e.target.value)} inputMode="numeric" className="vbase-input" placeholder="optional" />
          </label>
          <label className="flex flex-col gap-1 text-xs text-[var(--vbase-slate500)]">
            Lead ID
            <input value={leadId} onChange={(e) => setLeadId(e.target.value)} inputMode="numeric" className="vbase-input" placeholder="optional" />
          </label>
          <label className="flex flex-col gap-1 text-xs text-[var(--vbase-slate500)] sm:col-span-2">
            Notes
            <textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={2} className="vbase-input" />
          </label>
        </div>
        <div className="mt-5 flex justify-end gap-2">
          <button onClick={onClose} className="vbase-btn-ghost">Cancel</button>
          <button onClick={save} disabled={saving} className="vbase-btn-primary">{saving ? "Creating…" : "Create"}</button>
        </div>
      </div>
    </div>
  );
}
