import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Archive, ArchiveRestore, Building2, Clock, FileText, Kanban, ListChecks, Mail, Megaphone, Package, Pencil, Plus, Search, Target, Trash2, Users } from "lucide-react";
import { api, ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { toast } from "@/lib/toast";
import { createRequestGate, useDebouncedValue } from "@/lib/useDebouncedValue";
import { Alert, Badge, Button, Card, EmptyState, Field, Input, Modal, PageHeader, Select, Skeleton, Textarea, statusTone } from "@/components/ui";
import type { CrmCollection, CrmRecord } from "@/lib/types";
import {
  ACTIVITY_TYPES,
  LEAD_STATUSES,
  OPPORTUNITY_STAGES,
  TASK_PRIORITIES,
  TASK_TYPES,
  cn,
  formatDate,
} from "@/lib/utils";

interface FieldDef {
  key: string;
  label: string;
  type: "text" | "textarea" | "select" | "number" | "date" | "email";
  options?: string[];
  required?: boolean;
  full?: boolean;
}

interface CollectionConfig {
  title: string;
  singular: string;
  icon: React.ReactNode;
  filterKey?: string;
  filterOptions?: string[];
  fields: FieldDef[];
  columns: Array<{ key: string; label: string; render?: (row: CrmRecord) => React.ReactNode }>;
  notice?: string;
}

const CONFIG: Record<CrmCollection, CollectionConfig> = {
  contacts: {
    title: "Contacts",
    singular: "Contact",
    icon: <Users className="h-5 w-5" />,
    filterKey: "leadStatus",
    filterOptions: LEAD_STATUSES,
    fields: [
      { key: "fullName", label: "Full name", type: "text", required: true },
      { key: "title", label: "Job title", type: "text" },
      { key: "company", label: "Company", type: "text" },
      { key: "email", label: "Email", type: "email" },
      { key: "phone", label: "Phone", type: "text" },
      { key: "linkedinUrl", label: "LinkedIn URL", type: "text" },
      { key: "leadStatus", label: "Lead status", type: "select", options: LEAD_STATUSES },
      { key: "source", label: "Source", type: "text" },
      { key: "followUpDate", label: "Follow-up date", type: "date" },
      { key: "tags", label: "Tags (comma separated)", type: "text" },
      { key: "notes", label: "Notes", type: "textarea", full: true },
    ],
    columns: [
      { key: "fullName", label: "Name" },
      { key: "title", label: "Title" },
      { key: "company", label: "Company" },
      { key: "email", label: "Email" },
      { key: "leadStatus", label: "Status", render: (r) => <Badge tone={statusTone(String(r.leadStatus || ""))}>{String(r.leadStatus || "New")}</Badge> },
      { key: "followUpDate", label: "Follow-up", render: (r) => formatDate(r.followUpDate) },
    ],
  },
  companies: {
    title: "Companies",
    singular: "Company",
    icon: <Building2 className="h-5 w-5" />,
    fields: [
      { key: "name", label: "Company name", type: "text", required: true },
      { key: "domain", label: "Domain", type: "text" },
      { key: "website", label: "Website", type: "text" },
      { key: "industry", label: "Industry", type: "text" },
      { key: "size", label: "Company size", type: "text" },
      { key: "city", label: "City", type: "text" },
      { key: "country", label: "Country", type: "text" },
      { key: "tags", label: "Tags (comma separated)", type: "text" },
      { key: "notes", label: "Notes", type: "textarea", full: true },
    ],
    columns: [
      { key: "name", label: "Name" },
      { key: "domain", label: "Domain" },
      { key: "industry", label: "Industry" },
      { key: "size", label: "Size" },
      { key: "city", label: "City" },
      { key: "country", label: "Country" },
    ],
  },
  leads: {
    title: "Leads",
    singular: "Lead",
    icon: <Target className="h-5 w-5" />,
    filterKey: "status",
    filterOptions: LEAD_STATUSES,
    fields: [
      { key: "name", label: "Lead name", type: "text", required: true },
      { key: "title", label: "Job title", type: "text" },
      { key: "company", label: "Company", type: "text" },
      { key: "email", label: "Email", type: "email" },
      { key: "phone", label: "Phone", type: "text" },
      { key: "status", label: "Status", type: "select", options: LEAD_STATUSES },
      { key: "source", label: "Source", type: "text" },
      { key: "value", label: "Estimated value", type: "number" },
      { key: "nextFollowUpDate", label: "Next follow-up", type: "date" },
      { key: "tags", label: "Tags (comma separated)", type: "text" },
      { key: "notes", label: "Notes", type: "textarea", full: true },
    ],
    columns: [
      { key: "name", label: "Name" },
      { key: "company", label: "Company" },
      { key: "email", label: "Email" },
      { key: "status", label: "Status", render: (r) => <Badge tone={statusTone(String(r.status || ""))}>{String(r.status || "New")}</Badge> },
      { key: "value", label: "Value", render: (r) => Number(r.value || 0).toLocaleString() },
      { key: "nextFollowUpDate", label: "Follow-up", render: (r) => formatDate(r.nextFollowUpDate) },
    ],
  },
  opportunities: {
    title: "Pipeline",
    singular: "Opportunity",
    icon: <Kanban className="h-5 w-5" />,
    filterKey: "stage",
    filterOptions: OPPORTUNITY_STAGES,
    fields: [
      { key: "name", label: "Opportunity name", type: "text", required: true },
      { key: "company", label: "Company", type: "text" },
      { key: "stage", label: "Stage", type: "select", options: OPPORTUNITY_STAGES },
      { key: "value", label: "Deal value", type: "number" },
      { key: "currency", label: "Currency", type: "text" },
      { key: "probability", label: "Probability (%)", type: "number" },
      { key: "expectedCloseDate", label: "Expected close date", type: "date" },
      { key: "notes", label: "Notes", type: "textarea", full: true },
    ],
    columns: [
      { key: "name", label: "Opportunity" },
      { key: "company", label: "Company" },
      { key: "stage", label: "Stage", render: (r) => <Badge tone={statusTone(String(r.stage || ""))}>{String(r.stage || "")}</Badge> },
      { key: "value", label: "Value", render: (r) => Number(r.value || 0).toLocaleString() },
      { key: "probability", label: "Probability", render: (r) => `${Number(r.probability || 0)}%` },
      { key: "expectedCloseDate", label: "Close date", render: (r) => formatDate(r.expectedCloseDate) },
    ],
  },
  tasks: {
    title: "Tasks",
    singular: "Task",
    icon: <ListChecks className="h-5 w-5" />,
    filterKey: "status",
    filterOptions: ["open", "done"],
    fields: [
      { key: "title", label: "Task title", type: "text", required: true },
      { key: "type", label: "Type", type: "select", options: TASK_TYPES },
      { key: "dueDate", label: "Due date", type: "date" },
      { key: "status", label: "Status", type: "select", options: ["open", "done"] },
      { key: "priority", label: "Priority", type: "select", options: TASK_PRIORITIES },
      { key: "notes", label: "Notes", type: "textarea", full: true },
    ],
    columns: [
      { key: "title", label: "Task" },
      { key: "type", label: "Type" },
      { key: "dueDate", label: "Due", render: (r) => {
          const overdue = r.status === "open" && r.dueDate && String(r.dueDate) < new Date().toISOString().slice(0, 10);
          return <span className={overdue ? "font-semibold text-red-600" : ""}>{formatDate(r.dueDate)}{overdue ? " · Overdue" : ""}</span>;
        } },
      { key: "priority", label: "Priority", render: (r) => <Badge tone={r.priority === "urgent" || r.priority === "high" ? "red" : "slate"}>{String(r.priority || "normal")}</Badge> },
      { key: "status", label: "Status", render: (r) => <Badge tone={statusTone(String(r.status || ""))}>{String(r.status || "open")}</Badge> },
      { key: "ownerId", label: "Owner", render: (r) => String(r.ownerId || "").slice(0, 8) },
    ],
  },
  activities: {
    title: "Activities",
    singular: "Activity",
    icon: <Clock className="h-5 w-5" />,
    filterKey: "type",
    filterOptions: ACTIVITY_TYPES,
    fields: [
      { key: "subject", label: "Subject", type: "text", required: true },
      { key: "type", label: "Type", type: "select", options: ACTIVITY_TYPES },
      { key: "occurredAt", label: "Date", type: "date" },
      { key: "relatedType", label: "Related record type (optional)", type: "text" },
      { key: "relatedId", label: "Related record ID (optional)", type: "text" },
      { key: "body", label: "Details", type: "textarea", full: true },
    ],
    columns: [
      { key: "subject", label: "Subject" },
      { key: "type", label: "Type" },
      { key: "occurredAt", label: "Date", render: (r) => formatDate(r.occurredAt) },
      { key: "userName", label: "Logged by" },
      { key: "body", label: "Details" },
    ],
  },
  products: {
    title: "Products",
    singular: "Product",
    icon: <Package className="h-5 w-5" />,
    fields: [
      { key: "name", label: "Product or service", type: "text", required: true },
      { key: "sku", label: "SKU", type: "text" },
      { key: "category", label: "Category", type: "text" },
      { key: "price", label: "Unit price", type: "number" },
      { key: "currency", label: "Currency", type: "text" },
      { key: "taxPercent", label: "Tax %", type: "number" },
      { key: "description", label: "Description", type: "textarea", full: true },
      { key: "notes", label: "Notes", type: "textarea", full: true },
    ],
    columns: [
      { key: "name", label: "Product" },
      { key: "sku", label: "SKU" },
      { key: "category", label: "Category" },
      { key: "price", label: "Price", render: (r) => `${Number(r.price || 0).toLocaleString()} ${String(r.currency || "")}` },
      { key: "taxPercent", label: "Tax %", render: (r) => `${Number(r.taxPercent || 0)}%` },
    ],
  },
  quotes: {
    title: "Quotes",
    singular: "Quote",
    icon: <FileText className="h-5 w-5" />,
    filterKey: "status",
    filterOptions: ["Draft", "Sent", "Accepted", "Rejected", "Expired"],
    fields: [
      { key: "title", label: "Quote title", type: "text", required: true },
      { key: "quoteNumber", label: "Quote number", type: "text" },
      { key: "company", label: "Company", type: "text" },
      { key: "opportunityId", label: "Linked opportunity ID", type: "text" },
      { key: "status", label: "Status", type: "select", options: ["Draft", "Sent", "Accepted", "Rejected", "Expired"] },
      { key: "currency", label: "Currency", type: "text" },
      { key: "subtotal", label: "Subtotal", type: "number" },
      { key: "taxPercent", label: "Tax %", type: "number" },
      { key: "total", label: "Total", type: "number" },
      { key: "validUntil", label: "Valid until", type: "date" },
      { key: "notes", label: "Notes", type: "textarea", full: true },
    ],
    columns: [
      { key: "title", label: "Quote" },
      { key: "quoteNumber", label: "Number" },
      { key: "company", label: "Company" },
      { key: "status", label: "Status", render: (r) => <Badge tone={statusTone(String(r.status || ""))}>{String(r.status || "Draft")}</Badge> },
      { key: "total", label: "Total", render: (r) => `${Number(r.total || 0).toLocaleString()} ${String(r.currency || "")}` },
      { key: "validUntil", label: "Valid until", render: (r) => formatDate(r.validUntil) },
    ],
  },
  campaigns: {
    title: "Campaigns",
    singular: "Campaign",
    icon: <Megaphone className="h-5 w-5" />,
    filterKey: "status",
    filterOptions: ["Draft", "Active", "Paused", "Completed"],
    notice: "Campaigns track audience, budget and status in V-Base. Automatic email sending stays off until an email provider is configured; record outreach manually in Activities.",
    fields: [
      { key: "name", label: "Campaign name", type: "text", required: true },
      { key: "channel", label: "Channel", type: "select", options: ["Email", "LinkedIn", "Phone", "Event"] },
      { key: "status", label: "Status", type: "select", options: ["Draft", "Active", "Paused", "Completed"] },
      { key: "audienceTag", label: "Audience tag", type: "text" },
      { key: "goal", label: "Goal", type: "text" },
      { key: "startDate", label: "Start date", type: "date" },
      { key: "endDate", label: "End date", type: "date" },
      { key: "budget", label: "Budget", type: "number" },
      { key: "notes", label: "Notes", type: "textarea", full: true },
    ],
    columns: [
      { key: "name", label: "Campaign" },
      { key: "channel", label: "Channel" },
      { key: "status", label: "Status", render: (r) => <Badge tone={statusTone(String(r.status || ""))}>{String(r.status || "Draft")}</Badge> },
      { key: "audienceTag", label: "Audience" },
      { key: "startDate", label: "Start", render: (r) => formatDate(r.startDate) },
      { key: "endDate", label: "End", render: (r) => formatDate(r.endDate) },
    ],
  },
  sequences: {
    title: "Sequences",
    singular: "Sequence",
    icon: <Mail className="h-5 w-5" />,
    filterKey: "status",
    filterOptions: ["Draft", "Active", "Paused"],
    notice: "Sequences store approved follow-up steps for your team. Automatic scheduled email dispatch is not enabled on the free plan; use the steps with your own email client and log each touch in Activities.",
    fields: [
      { key: "name", label: "Sequence name", type: "text", required: true },
      { key: "description", label: "Purpose", type: "text" },
      { key: "status", label: "Status", type: "select", options: ["Draft", "Active", "Paused"] },
      { key: "audienceTag", label: "Audience tag", type: "text" },
      { key: "stepsCount", label: "Number of steps", type: "number" },
      { key: "stepsText", label: "Steps and message templates", type: "textarea", full: true },
      { key: "notes", label: "Notes", type: "textarea", full: true },
    ],
    columns: [
      { key: "name", label: "Sequence" },
      { key: "status", label: "Status", render: (r) => <Badge tone={statusTone(String(r.status || ""))}>{String(r.status || "Draft")}</Badge> },
      { key: "audienceTag", label: "Audience" },
      { key: "stepsCount", label: "Steps" },
      { key: "description", label: "Purpose" },
    ],
  },
};

function toFormState(fields: FieldDef[], record: CrmRecord | null): Record<string, string> {
  const state: Record<string, string> = {};
  for (const f of fields) {
    const v = record ? record[f.key] : undefined;
    if (Array.isArray(v)) state[f.key] = v.join(", ");
    else if (v === undefined || v === null) state[f.key] = "";
    else state[f.key] = String(v);
  }
  return state;
}

function toPayload(fields: FieldDef[], state: Record<string, string>): Record<string, unknown> {
  const payload: Record<string, unknown> = {};
  for (const f of fields) {
    const raw = state[f.key] ?? "";
    if (f.key === "tags") {
      payload[f.key] = raw.split(",").map((t) => t.trim()).filter(Boolean);
    } else if (f.type === "number") {
      payload[f.key] = raw === "" ? 0 : Number(raw);
    } else {
      payload[f.key] = raw;
    }
  }
  return payload;
}

export function EntityFormModal({
  collection,
  open,
  onOpenChange,
  record,
  onSaved,
}: {
  collection: CrmCollection;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  record: CrmRecord | null;
  onSaved: () => void;
}) {
  const config = CONFIG[collection];
  const { me } = useAuth();
  const customFieldLabels = collection === "contacts" || collection === "companies"
    ? (Array.isArray(me?.org?.settings?.customFields) ? (me.org.settings.customFields as unknown[]).map(String).filter(Boolean) : [])
    : [];
  const [state, setState] = useState<Record<string, string>>(() => toFormState(config.fields, record));
  const [customState, setCustomState] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const [duplicate, setDuplicate] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) {
      setState(toFormState(config.fields, record));
      const existingCustom = (record?.customFields as Record<string, unknown> | undefined) || {};
      setCustomState(Object.fromEntries(customFieldLabels.map((label) => [label, String(existingCustom[label] ?? "")])));
      setError("");
      setDuplicate(null);
    }
  }, [open, record, config.fields, customFieldLabels.join("|")]);

  const submit = async (e: FormEvent, allowDuplicate = false) => {
    e.preventDefault();
    setError("");
    setBusy(true);
    try {
      const customPayload = customFieldLabels.length > 0 ? { customFields: Object.fromEntries(customFieldLabels.map((label) => [label, customState[label] || ""])) } : {};
      const payload = { ...toPayload(config.fields, state), ...customPayload, ...(allowDuplicate ? { allowDuplicate: true } : {}) };
      if (record) await api.patch(`/crm/${collection}/${record.id}`, payload);
      else await api.post(`/crm/${collection}`, payload);
      toast(`${config.singular} ${record ? "updated" : "created"}.`, "success");
      onOpenChange(false);
      onSaved();
    } catch (err) {
      if (err instanceof ApiError && err.code === "DUPLICATE") {
        setDuplicate(err.message);
        setError("");
      } else if (err instanceof ApiError && err.details && typeof err.details === "object") {
        const details = err.details as Record<string, string[]>;
        setError(`${err.message} ${Object.entries(details).map(([k, v]) => `${k}: ${v.join(", ")}`).join("; ")}`);
      } else {
        setError(err instanceof Error ? err.message : "Could not save the record.");
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title={`${record ? "Edit" : "New"} ${config.singular.toLowerCase()}`}
      wide
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          {duplicate && (
            <Button variant="secondary" loading={busy} onClick={(e) => void submit(e as unknown as FormEvent, true)}>Save anyway</Button>
          )}
          <Button loading={busy} onClick={(e) => void submit(e as unknown as FormEvent)}>{record ? "Save changes" : `Create ${config.singular.toLowerCase()}`}</Button>
        </>
      }
    >
      <form onSubmit={(e) => void submit(e)} className="space-y-4">
        {error && <Alert tone="error">{error}</Alert>}
        {duplicate && <Alert tone="warning" title="Possible duplicate found">{duplicate} Use “Save anyway” only if this is a different record.</Alert>}
        <div className="grid gap-4 sm:grid-cols-2">
          {config.fields.map((f) => (
            <div key={f.key} className={f.full ? "sm:col-span-2" : ""}>
              <Field label={f.label} required={f.required}>
                {f.type === "textarea" ? (
                  <Textarea rows={4} value={state[f.key] || ""} onChange={(e) => setState((s) => ({ ...s, [f.key]: e.target.value }))} />
                ) : f.type === "select" ? (
                  <Select value={state[f.key] || ""} onChange={(e) => setState((s) => ({ ...s, [f.key]: e.target.value }))}>
                    {(f.options || []).map((o) => (
                      <option key={o} value={o}>{o}</option>
                    ))}
                  </Select>
                ) : (
                  <Input
                    type={f.type === "number" ? "number" : f.type === "date" ? "date" : f.type === "email" ? "email" : "text"}
                    required={f.required}
                    value={state[f.key] || ""}
                    onChange={(e) => setState((s) => ({ ...s, [f.key]: e.target.value }))}
                  />
                )}
              </Field>
            </div>
          ))}
          {customFieldLabels.map((label) => (
            <div key={`custom-${label}`}>
              <Field label={label}>
                <Input value={customState[label] || ""} onChange={(e) => setCustomState((s) => ({ ...s, [label]: e.target.value }))} />
              </Field>
            </div>
          ))}
        </div>
      </form>
    </Modal>
  );
}

export function CrmListPage({ collection }: { collection: CrmCollection }) {
  const { me } = useAuth();
  const config = CONFIG[collection];
  const [params] = useSearchParams();
  const [items, setItems] = useState<CrmRecord[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [q, setQ] = useState(() => params.get("q") || "");
  const [filter, setFilter] = useState(() => params.get("filter") || "");
  const [loading, setLoading] = useState(true);
  const [showArchived, setShowArchived] = useState(false);

  useEffect(() => {
    setQ(params.get("q") || "");
    setFilter(params.get("filter") || "");
    setPage(1);
  }, [params]);
  const [error, setError] = useState("");
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<CrmRecord | null>(null);
  const canWrite = me?.role !== "viewer" && me?.role !== null;

  const debouncedQ = useDebouncedValue(q, 300);
  const gate = useRef(createRequestGate()).current;

  const load = useCallback(() => {
    setLoading(true);
    const qs = new URLSearchParams({ page: String(page), pageSize: "25" });
    if (debouncedQ.trim()) qs.set("q", debouncedQ.trim());
    if (filter && config.filterKey) qs.set(config.filterKey, filter);
    if (collection === "tasks" && filter === "overdue") {
      qs.delete("status");
      qs.set("overdue", "true");
    }
    if (showArchived) qs.set("archived", "true");
    const requestId = gate.next();
    api
      .get<{ items: CrmRecord[]; total: number }>(`/crm/${collection}?${qs.toString()}`)
      .then((res) => {
        if (!gate.isCurrent(requestId)) return;
        setItems(res.items || []);
        setTotal(res.total || 0);
        setError("");
      })
      .catch((e) => {
        if (!gate.isCurrent(requestId)) return;
        setError(e instanceof Error ? e.message : "Could not load records.");
      })
      .finally(() => {
        if (gate.isCurrent(requestId)) setLoading(false);
      });
  }, [collection, page, debouncedQ, filter, config.filterKey, showArchived, gate]);

  useEffect(() => {
    load();
  }, [load]);

  const remove = async (row: CrmRecord) => {
    const label = String(row.fullName || row.name || row.title || row.subject || "this record");
    if (!window.confirm(`Permanently delete ${label}? This cannot be undone. Only owners and administrators can permanently delete records.`)) return;
    try {
      await api.del(`/crm/${collection}/${row.id}`);
      toast(`${config.singular} deleted.`, "success");
      load();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Delete failed.", "error");
    }
  };

  const archiveRecord = async (row: CrmRecord) => {
    const reason = window.prompt("Reason for archiving (optional):") ?? "";
    try {
      await api.post(`/crm/${collection}/${row.id}/archive`, { reason });
      toast(`${config.singular} archived. You can restore it from the Archived view.`, "success");
      load();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Archive failed.", "error");
    }
  };

  const restoreRecord = async (row: CrmRecord) => {
    try {
      await api.post(`/crm/${collection}/${row.id}/restore`);
      toast(`${config.singular} restored.`, "success");
      load();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Restore failed.", "error");
    }
  };
  const canPermanentDelete = me?.role === "owner" || me?.role === "admin";

  const filterOptions = collection === "tasks" ? ["overdue", ...(config.filterOptions || [])] : config.filterOptions || [];

  return (
    <div>
      <PageHeader
        title={config.title}
        subtitle={`Manage your ${config.title.toLowerCase()} for ${me?.org?.name || "your workspace"}.`}
        actions={
          canWrite ? (
            <Button onClick={() => { setEditing(null); setModalOpen(true); }}>
              <Plus className="h-4 w-4" /> New {config.singular.toLowerCase()}
            </Button>
          ) : null
        }
      />
      {error && <Alert tone="error" className="mb-4">{error}</Alert>}
      {config.notice && <Alert tone="warning" className="mb-4">{config.notice}</Alert>}
      <Card className="mb-4 p-3">
        <div className="flex flex-wrap gap-2">
          <div className="relative min-w-[220px] flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <Input value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} placeholder={`Search ${config.title.toLowerCase()}…`} className="pl-9" />
          </div>
          {filterOptions.length > 0 && (
            <Select value={filter} onChange={(e) => { setFilter(e.target.value); setPage(1); }} className="w-auto">
              <option value="">All</option>
              {filterOptions.map((o) => <option key={o} value={o}>{o === "overdue" ? "Overdue tasks" : o}</option>)}
            </Select>
          )}
          <button
            type="button"
            onClick={() => { setShowArchived((v) => !v); setPage(1); }}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-semibold transition-colors",
              showArchived ? "border-indigo-500 bg-indigo-50 text-indigo-700" : "border-slate-200 text-slate-600 hover:border-indigo-300"
            )}
          >
            {showArchived ? <ArchiveRestore className="h-4 w-4" /> : <Archive className="h-4 w-4" />}
            {showArchived ? "Back to active" : "Archived"}
          </button>
        </div>
      </Card>
      {showArchived && (
        <Alert tone="info" className="mb-4">
          Archived records are hidden from active views. You can restore any record. Financial ledger records are never deleted.
        </Alert>
      )}

      {loading && items.length === 0 ? (
        <div className="space-y-2">{Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-14" />)}</div>
      ) : items.length === 0 ? (
        <EmptyState
          icon={showArchived ? <Archive className="h-5 w-5" /> : config.icon}
          title={showArchived ? `No archived ${config.title.toLowerCase()}` : `No ${config.title.toLowerCase()} yet`}
          body={showArchived ? "Archived records appear here with the archive date, who archived them and the reason." : collection === "contacts" ? "Unlock a prospect in Discover and choose “Add to CRM”, or create a contact manually." : `Create your first ${config.singular.toLowerCase()} to get started.`}
          action={!showArchived && canWrite ? <Button onClick={() => { setEditing(null); setModalOpen(true); }}><Plus className="h-4 w-4" /> New {config.singular.toLowerCase()}</Button> : undefined}
        />
      ) : (
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                <tr>
                  {config.columns.map((c) => <th key={c.key} className="px-4 py-3 font-semibold">{c.label}</th>)}
                  <th className="px-4 py-3 text-right font-semibold">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {items.map((row) => (
                  <tr key={row.id} className="align-top hover:bg-slate-50/60">
                    {config.columns.map((c) => (
                      <td key={c.key} className="max-w-[240px] truncate px-4 py-3 text-slate-700">
                        {c.render ? c.render(row) : String(row[c.key] ?? "—") || "—"}
                      </td>
                    ))}
                    <td className="whitespace-nowrap px-4 py-3 text-right">
                      {showArchived ? (
                        <div className="space-y-1 text-right">
                          <p className="text-[10px] text-slate-400">Archived {formatDate(row.archivedAt)} · {String(row.archivedByName || row.archivedBy || "—").slice(0, 12)}</p>
                          {Boolean(row.archiveReason) && <p className="text-[10px] text-slate-400">Reason: {String(row.archiveReason)}</p>}
                          {canWrite && (
                            <Button size="sm" variant="outline" onClick={() => void restoreRecord(row)}>
                              <ArchiveRestore className="h-3.5 w-3.5" /> Restore
                            </Button>
                          )}
                        </div>
                      ) : (
                        canWrite && (
                          <div className="inline-flex gap-1">
                            <button onClick={() => { setEditing(row); setModalOpen(true); }} className="rounded-lg p-1.5 text-slate-400 hover:bg-indigo-50 hover:text-indigo-700" aria-label="Edit" title="Edit">
                              <Pencil className="h-4 w-4" />
                            </button>
                            <button onClick={() => void archiveRecord(row)} className="rounded-lg p-1.5 text-slate-400 hover:bg-indigo-50 hover:text-indigo-700" aria-label="Archive" title="Archive">
                              <Archive className="h-4 w-4" />
                            </button>
                            {canPermanentDelete && (
                              <button onClick={() => void remove(row)} className="rounded-lg p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600" aria-label="Delete permanently" title="Delete permanently">
                                <Trash2 className="h-4 w-4" />
                              </button>
                            )}
                          </div>
                        )
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="flex items-center justify-between border-t border-slate-100 px-4 py-3 text-xs text-slate-500">
            <span>{total} total</span>
            <div className="flex gap-2">
              <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>Previous</Button>
              <Button variant="outline" size="sm" disabled={page * 25 >= total} onClick={() => setPage((p) => p + 1)}>Next</Button>
            </div>
          </div>
        </Card>
      )}

      <EntityFormModal collection={collection} open={modalOpen} onOpenChange={setModalOpen} record={editing} onSaved={load} />
    </div>
  );
}

export function PipelinePage() {
  const { me } = useAuth();
  const [deals, setDeals] = useState<CrmRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [dragId, setDragId] = useState<string | null>(null);
  const [overStage, setOverStage] = useState<string | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<CrmRecord | null>(null);
  const canWrite = me?.role !== "viewer" && me?.role !== null;

  const load = useCallback(() => {
    setLoading(true);
    api
      .get<{ items: CrmRecord[] }>("/crm/opportunities?pageSize=100&sort=value")
      .then((res) => {
        setDeals(res.items || []);
        setError("");
      })
      .catch((e) => setError(e instanceof Error ? e.message : "Could not load the pipeline."))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const moveDeal = async (id: string, stage: string) => {
    const deal = deals.find((d) => d.id === id);
    if (!deal || deal.stage === stage) return;
    setDeals((prev) => prev.map((d) => (d.id === id ? { ...d, stage } : d)));
    try {
      await api.patch(`/crm/opportunities/${id}`, { stage });
      toast(`Moved to ${stage}.`, "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not move the deal.", "error");
      load();
    }
  };

  return (
    <div>
      <PageHeader
        title="Sales pipeline"
        subtitle="Drag deals between stages. Values update instantly."
        actions={canWrite ? <Button onClick={() => { setEditing(null); setModalOpen(true); }}><Plus className="h-4 w-4" /> New opportunity</Button> : null}
      />
      {error && <Alert tone="error" className="mb-4">{error}</Alert>}
      {loading && deals.length === 0 ? (
        <div className="flex gap-3 overflow-x-auto pb-2">{Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-72 w-64 shrink-0" />)}</div>
      ) : (
        <div className="flex gap-3 overflow-x-auto pb-4">
          {OPPORTUNITY_STAGES.map((stage) => {
            const stageDeals = deals.filter((d) => (d.stage || "New Opportunity") === stage);
            const total = stageDeals.reduce((sum, d) => sum + Number(d.value || 0), 0);
            return (
              <div
                key={stage}
                onDragOver={(e) => {
                  e.preventDefault();
                  setOverStage(stage);
                }}
                onDragLeave={() => setOverStage((s) => (s === stage ? null : s))}
                onDrop={(e) => {
                  e.preventDefault();
                  setOverStage(null);
                  if (dragId) void moveDeal(dragId, stage);
                  setDragId(null);
                }}
                className={cn("flex w-64 shrink-0 flex-col rounded-2xl border bg-slate-100/70 p-2.5", overStage === stage ? "border-indigo-500 bg-indigo-50" : "border-slate-200")}
              >
                <div className="mb-2 flex items-center justify-between px-1">
                  <p className="text-xs font-bold text-slate-700">{stage}</p>
                  <Badge>{stageDeals.length}</Badge>
                </div>
                <p className="mb-2 px-1 text-[10px] font-semibold uppercase tracking-wide text-slate-400">Value {total.toLocaleString()}</p>
                <div className="flex min-h-[120px] flex-1 flex-col gap-2">
                  {stageDeals.map((deal) => (
                    <div
                      key={deal.id}
                      draggable={canWrite}
                      onDragStart={() => setDragId(deal.id)}
                      onDragEnd={() => setDragId(null)}
                      onClick={() => {
                        if (!canWrite) return;
                        setEditing(deal);
                        setModalOpen(true);
                      }}
                      className="cursor-grab rounded-xl border border-slate-200 bg-white p-3 shadow-sm active:cursor-grabbing"
                    >
                      <p className="text-sm font-semibold text-slate-900">{String(deal.name || "Untitled")}</p>
                      {Boolean(deal.company) && <p className="mt-0.5 text-xs text-slate-500">{String(deal.company)}</p>}
                      <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px]">
                        <Badge tone="indigo">{Number(deal.value || 0).toLocaleString()} {String(deal.currency || "")}</Badge>
                        <Badge>{Number(deal.probability || 0)}%</Badge>
                      </div>
                      {Boolean(deal.expectedCloseDate) && <p className="mt-1.5 text-[10px] text-slate-400">Close: {formatDate(deal.expectedCloseDate)}</p>}
                    </div>
                  ))}
                  {stageDeals.length === 0 && <div className="flex flex-1 items-center justify-center rounded-xl border border-dashed border-slate-300 text-[11px] text-slate-400">Drop here</div>}
                </div>
              </div>
            );
          })}
        </div>
      )}
      <p className="mt-2 text-xs text-slate-400">
        Drag a card to change its stage, or click a card to edit value, probability, close date and owner. Deals are stored in your workspace only.
      </p>
      <EntityFormModal collection="opportunities" open={modalOpen} onOpenChange={setModalOpen} record={editing} onSaved={load} />
      {!loading && deals.length === 0 && (
        <div className="mt-4">
          <EmptyState icon={<Kanban className="h-5 w-5" />} title="Your pipeline is empty" body="Create an opportunity to track a deal from discovery to won." />
        </div>
      )}
      <p className="hidden"><Link to="/app/prospects">prospects</Link></p>
    </div>
  );
}
