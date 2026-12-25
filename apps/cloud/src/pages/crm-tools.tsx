import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  Copy,
  Lightbulb,
  RefreshCw,
  Save,
  ShieldAlert,
  Tags,
  Trash2,
  TrendingUp,
} from "lucide-react";
import { api, ApiError } from "@/lib/api";
import { toast } from "@/lib/toast";
import {
  Alert,
  Badge,
  Button,
  Card,
  EmptyState,
  Field,
  Input,
  PageHeader,
  Select,
  Skeleton,
  StatCard,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  statusTone,
} from "@/components/ui";

const ENTITY_OPTIONS = [
  "contacts",
  "companies",
  "leads",
  "opportunities",
  "tasks",
  "activities",
  "products",
  "quotes",
  "campaigns",
  "sequences",
];

interface ReportsData {
  generatedAt: string;
  counts: Record<string, number>;
  leadsByStatus: Record<string, number>;
  pipelineByStage: Record<string, { count: number; value: number; weightedValue: number }>;
  activityByType: Record<string, number>;
  topCompanies: Array<{ company: string; deals: number; value: number }>;
  metrics: Record<string, number>;
  insights: string[];
}

interface QualityData {
  summary: { total: number; averageScore: number; lowQuality: number; stale: number; missingEmail: number; missingPhone: number };
  items: Array<{ entity: string; id: string; name: string; company: string; score: number; issues: string[]; record: Record<string, unknown> }>;
}

interface DuplicateData {
  groups: Array<{ entity: string; keyField: string; keyValue: string; records: Array<Record<string, unknown>> }>;
  totalGroups: number;
}

interface TagData {
  tags: Array<{ tag: string; count: number; entities: Record<string, number> }>;
}

interface SavedView {
  id: string;
  name: string;
  entity: string;
  query: string;
  filterKey: string;
  filterValue: string;
  createdAt: string;
}

interface ScoringData {
  note: string;
  summary: { total: number; averageScore: number; hot: number };
  items: Array<{ entity: string; id: string; name: string; company: string; email: string; score: number; reasons: string[] }>;
}

interface AutomationData {
  settings: { automationEnabled: boolean; autoFollowUpDays: number };
  rules: Array<{ id: string; name: string; trigger: string; action: string; enabled: boolean }>;
}

function scoreTone(score: number) {
  if (score >= 80) return "green" as const;
  if (score >= 60) return "amber" as const;
  return "red" as const;
}

export function CrmToolsPage() {
  const navigate = useNavigate();
  const [tab, setTab] = useState("reports");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [reports, setReports] = useState<ReportsData | null>(null);
  const [quality, setQuality] = useState<QualityData | null>(null);
  const [duplicates, setDuplicates] = useState<DuplicateData | null>(null);
  const [tags, setTags] = useState<TagData | null>(null);
  const [views, setViews] = useState<SavedView[]>([]);
  const [scoring, setScoring] = useState<ScoringData | null>(null);
  const [automation, setAutomation] = useState<AutomationData | null>(null);
  const [autoEnabled, setAutoEnabled] = useState(true);
  const [autoDays, setAutoDays] = useState("3");
  const [savingAuto, setSavingAuto] = useState(false);
  const [busyId, setBusyId] = useState("");
  const [viewForm, setViewForm] = useState({ name: "", entity: "contacts", query: "", filterKey: "", filterValue: "" });
  const [savingView, setSavingView] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [r, q, d, t, v, s, a] = await Promise.all([
        api.get<ReportsData>("/crm/reports"),
        api.get<QualityData>("/crm/quality"),
        api.get<DuplicateData>("/crm/duplicates"),
        api.get<TagData>("/crm/tags"),
        api.get<{ views: SavedView[] }>("/crm/saved-views"),
        api.get<ScoringData>("/crm/scoring"),
        api.get<AutomationData>("/crm/automation"),
      ]);
      setReports(r);
      setQuality(q);
      setDuplicates(d);
      setTags(t);
      setViews(v.views || []);
      setScoring(s);
      setAutomation(a);
      setAutoEnabled(a.settings.automationEnabled);
      setAutoDays(String(a.settings.autoFollowUpDays));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not load CRM tools.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const mergeGroup = async (group: DuplicateData["groups"][number]) => {
    if (group.records.length < 2) return;
    const primary = String(group.records[0].id);
    setBusyId(`${group.entity}:${group.keyValue}`);
    try {
      for (const dup of group.records.slice(1)) {
        await api.post("/crm/merge", { collection: group.entity, primaryId: primary, duplicateId: String(dup.id) });
      }
      toast(`Merged ${group.records.length - 1} duplicate record(s).`, "success");
      await loadAll();
    } catch (e) {
      toast(e instanceof ApiError ? e.message : "Merge failed.", "error");
    } finally {
      setBusyId("");
    }
  };

  const renameTag = async (tag: string) => {
    const next = window.prompt(`Rename tag "${tag}" to:`, tag);
    if (!next || next.trim() === tag) return;
    setBusyId(`tag:${tag}`);
    try {
      const res = await api.post<{ updated: number }>("/crm/tags/rename", { from: tag, to: next.trim() });
      toast(`Renamed on ${res.updated} record(s).`, "success");
      await loadAll();
    } catch (e) {
      toast(e instanceof ApiError ? e.message : "Rename failed.", "error");
    } finally {
      setBusyId("");
    }
  };

  const deleteTag = async (tag: string) => {
    if (!window.confirm(`Remove tag "${tag}" from all records?`)) return;
    setBusyId(`tag:${tag}`);
    try {
      const res = await api.post<{ updated: number }>("/crm/tags/delete", { tag });
      toast(`Removed from ${res.updated} record(s).`, "success");
      await loadAll();
    } catch (e) {
      toast(e instanceof ApiError ? e.message : "Delete failed.", "error");
    } finally {
      setBusyId("");
    }
  };

  const saveView = async () => {
    if (!viewForm.name.trim()) {
      toast("Enter a name for the saved view.", "error");
      return;
    }
    setSavingView(true);
    try {
      await api.post("/crm/saved-views", viewForm);
      toast("Saved view created.", "success");
      setViewForm({ name: "", entity: "contacts", query: "", filterKey: "", filterValue: "" });
      const v = await api.get<{ views: SavedView[] }>("/crm/saved-views");
      setViews(v.views || []);
    } catch (e) {
      toast(e instanceof ApiError ? e.message : "Could not save view.", "error");
    } finally {
      setSavingView(false);
    }
  };

  const deleteView = async (id: string) => {
    setBusyId(`view:${id}`);
    try {
      await api.del(`/crm/saved-views/${id}`);
      setViews((prev) => prev.filter((v) => v.id !== id));
    } catch (e) {
      toast(e instanceof ApiError ? e.message : "Could not delete view.", "error");
    } finally {
      setBusyId("");
    }
  };

  const openView = (view: SavedView) => {
    const params = new URLSearchParams();
    if (view.query) params.set("q", view.query);
    if (view.filterValue) params.set("filter", view.filterValue);
    navigate(`/app/${view.entity}${params.toString() ? `?${params.toString()}` : ""}`);
  };

  const saveAutomation = async () => {
    setSavingAuto(true);
    try {
      const res = await api.put<{ settings: AutomationData["settings"] }>("/crm/automation", {
        automationEnabled: autoEnabled,
        autoFollowUpDays: Number(autoDays || 3),
      });
      setAutomation((prev) => (prev ? { ...prev, settings: res.settings, rules: prev.rules.map((r) => (r.id === "lead_follow_up_task" || r.id === "opportunity_won_task" ? { ...r, enabled: res.settings.automationEnabled } : r)) } : prev));
      toast("Automation settings saved.", "success");
    } catch (e) {
      toast(e instanceof ApiError ? e.message : "Could not save automation settings.", "error");
    } finally {
      setSavingAuto(false);
    }
  };

  return (
    <div className="p-6 lg:p-8">
      <PageHeader
        title="CRM tools"
        subtitle="Reports, data quality, duplicate merge, tags, saved views, rule-based scoring and automation for this workspace."
        actions={
          <Button variant="secondary" onClick={() => void loadAll()} disabled={loading}>
            <RefreshCw className="h-4 w-4" /> Refresh
          </Button>
        }
      />

      {error && <Alert tone="error" className="mb-4">{error}</Alert>}

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className="mb-5 flex-wrap">
          <TabsTrigger value="reports">Reports</TabsTrigger>
          <TabsTrigger value="quality">Data quality</TabsTrigger>
          <TabsTrigger value="duplicates">Duplicates</TabsTrigger>
          <TabsTrigger value="tags">Tags</TabsTrigger>
          <TabsTrigger value="views">Saved views</TabsTrigger>
          <TabsTrigger value="scoring">Lead scoring</TabsTrigger>
          <TabsTrigger value="automation">Automation</TabsTrigger>
        </TabsList>

        <TabsContent value="reports">
          {loading ? (
            <Skeleton className="h-64" />
          ) : reports ? (
            <div className="space-y-5">
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <StatCard label="Contacts" value={reports.counts.contacts || 0} />
                <StatCard label="Companies" value={reports.counts.companies || 0} />
                <StatCard label="Leads" value={reports.counts.leads || 0} />
                <StatCard label="Opportunities" value={reports.counts.opportunities || 0} />
                <StatCard label="Open pipeline value" value={Number(reports.metrics.openPipelineValue || 0).toLocaleString()} />
                <StatCard label="Weighted pipeline" value={Number(reports.metrics.weightedPipelineValue || 0).toLocaleString()} />
                <StatCard label="Won value" value={Number(reports.metrics.wonValue || 0).toLocaleString()} />
                <StatCard label="Win rate" value={`${reports.metrics.winRatePercent || 0}%`} />
              </div>

              <Card className="p-5">
                <h3 className="mb-3 flex items-center gap-2 text-sm font-bold text-slate-900">
                  <Lightbulb className="h-4 w-4 text-amber-500" /> Workspace insights
                </h3>
                <p className="mb-3 text-xs text-slate-500">
                  Generated from your workspace data with deterministic rules. No external AI service is called.
                </p>
                <ul className="space-y-2">
                  {reports.insights.map((tip, i) => (
                    <li key={i} className="rounded-lg bg-amber-50/70 px-3 py-2 text-sm text-amber-900">{tip}</li>
                  ))}
                </ul>
              </Card>

              <div className="grid gap-4 lg:grid-cols-2">
                <Card className="p-5">
                  <h3 className="mb-3 flex items-center gap-2 text-sm font-bold text-slate-900">
                    <BarChart3 className="h-4 w-4" /> Pipeline by stage
                  </h3>
                  {Object.keys(reports.pipelineByStage).length === 0 ? (
                    <p className="text-sm text-slate-500">No opportunities yet.</p>
                  ) : (
                    <div className="space-y-2">
                      {Object.entries(reports.pipelineByStage).map(([stage, data]) => (
                        <div key={stage} className="flex items-center justify-between rounded-lg border border-slate-100 px-3 py-2 text-sm">
                          <Badge tone={statusTone(stage)}>{stage}</Badge>
                          <span className="text-slate-600">{data.count} deal(s)</span>
                          <span className="font-semibold text-slate-900">{data.value.toLocaleString()}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </Card>
                <Card className="p-5">
                  <h3 className="mb-3 flex items-center gap-2 text-sm font-bold text-slate-900">
                    <TrendingUp className="h-4 w-4" /> Leads by status
                  </h3>
                  {Object.keys(reports.leadsByStatus).length === 0 ? (
                    <p className="text-sm text-slate-500">No leads yet.</p>
                  ) : (
                    <div className="space-y-2">
                      {Object.entries(reports.leadsByStatus).map(([status, count]) => (
                        <div key={status} className="flex items-center justify-between rounded-lg border border-slate-100 px-3 py-2 text-sm">
                          <Badge tone={statusTone(status)}>{status}</Badge>
                          <span className="font-semibold text-slate-900">{count}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </Card>
                <Card className="p-5">
                  <h3 className="mb-3 text-sm font-bold text-slate-900">Top companies by pipeline value</h3>
                  {reports.topCompanies.length === 0 ? (
                    <p className="text-sm text-slate-500">Add companies to opportunities to see this report.</p>
                  ) : (
                    <div className="space-y-2">
                      {reports.topCompanies.map((row) => (
                        <div key={row.company} className="flex items-center justify-between gap-3 rounded-lg border border-slate-100 px-3 py-2 text-sm">
                          <span className="truncate font-medium text-slate-800">{row.company}</span>
                          <span className="text-slate-500">{row.deals} deal(s)</span>
                          <span className="font-semibold text-slate-900">{row.value.toLocaleString()}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </Card>
                <Card className="p-5">
                  <h3 className="mb-3 text-sm font-bold text-slate-900">Tasks & activities</h3>
                  <div className="grid grid-cols-2 gap-3 text-sm">
                    <div className="rounded-lg bg-slate-50 p-3"><p className="text-slate-500">Open tasks</p><p className="text-xl font-bold text-slate-900">{reports.counts.tasksOpen}</p></div>
                    <div className="rounded-lg bg-slate-50 p-3"><p className="text-slate-500">Overdue tasks</p><p className="text-xl font-bold text-red-600">{reports.counts.tasksOverdue}</p></div>
                    <div className="rounded-lg bg-slate-50 p-3"><p className="text-slate-500">Done tasks</p><p className="text-xl font-bold text-emerald-700">{reports.counts.tasksDone}</p></div>
                    <div className="rounded-lg bg-slate-50 p-3"><p className="text-slate-500">Activities logged</p><p className="text-xl font-bold text-slate-900">{reports.counts.activities}</p></div>
                  </div>
                </Card>
              </div>
            </div>
          ) : null}
        </TabsContent>

        <TabsContent value="quality">
          {loading ? (
            <Skeleton className="h-64" />
          ) : quality ? (
            <div className="space-y-4">
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
                <StatCard label="Records checked" value={quality.summary.total} />
                <StatCard label="Average score" value={`${quality.summary.averageScore}%`} />
                <StatCard label="Low quality (<60)" value={quality.summary.lowQuality} />
                <StatCard label="Stale (90+ days)" value={quality.summary.stale} />
                <StatCard label="Missing email / phone" value={`${quality.summary.missingEmail} / ${quality.summary.missingPhone}`} />
              </div>
              <Card className="overflow-hidden">
                {quality.items.length === 0 ? (
                  <EmptyState icon={<CheckCircle2 className="h-6 w-6" />} title="No CRM records yet" body="Add contacts, companies or leads to run data quality checks." />
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-sm">
                      <thead className="border-b border-slate-100 bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                        <tr>
                          <th className="px-4 py-3">Record</th>
                          <th className="px-4 py-3">Type</th>
                          <th className="px-4 py-3">Score</th>
                          <th className="px-4 py-3">Issues</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {quality.items.map((item) => (
                          <tr key={`${item.entity}:${item.id}`}>
                            <td className="px-4 py-3">
                              <Link className="font-semibold text-indigo-600 hover:underline" to={`/app/${item.entity}?q=${encodeURIComponent(item.name)}`}>{item.name}</Link>
                              {item.company && <p className="text-xs text-slate-500">{item.company}</p>}
                            </td>
                            <td className="px-4 py-3 capitalize text-slate-600">{item.entity}</td>
                            <td className="px-4 py-3"><Badge tone={scoreTone(item.score)}>{item.score}%</Badge></td>
                            <td className="px-4 py-3 text-xs text-slate-600">{item.issues.join(", ") || "Complete"}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </Card>
            </div>
          ) : null}
        </TabsContent>

        <TabsContent value="duplicates">
          {loading ? (
            <Skeleton className="h-64" />
          ) : duplicates ? (
            <div className="space-y-4">
              <Alert tone="info">
                Duplicate groups are detected by matching email or phone on contacts/leads, and domain or name on companies. Merging keeps the first record and removes the others.
              </Alert>
              {duplicates.groups.length === 0 ? (
                <EmptyState icon={<CheckCircle2 className="h-6 w-6" />} title="No duplicates found" body="No two contacts, leads or companies share the same email, phone, domain or company name." />
              ) : (
                duplicates.groups.map((group) => {
                  const key = `${group.entity}:${group.keyValue}`;
                  return (
                    <Card key={key} className="p-4">
                      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <Copy className="h-4 w-4 text-slate-400" />
                          <span className="font-semibold text-slate-900">{group.keyField}: {group.keyValue}</span>
                          <Badge tone="slate">{group.entity}</Badge>
                          <Badge tone="amber">{group.records.length} records</Badge>
                        </div>
                        <Button size="sm" onClick={() => void mergeGroup(group)} disabled={busyId === key}>
                          {busyId === key ? "Merging…" : `Merge into first record`}
                        </Button>
                      </div>
                      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                        {group.records.map((record, index) => (
                          <div key={String(record.id)} className="rounded-lg border border-slate-100 bg-slate-50/60 p-3 text-sm">
                            <p className="font-semibold text-slate-800">
                              {String(record.fullName || record.name || "Unnamed")}
                              {index === 0 && <span className="ml-2 text-xs font-medium text-emerald-700">keep</span>}
                            </p>
                            <p className="text-xs text-slate-500">{String(record.email || record.domain || record.phone || "")}</p>
                            <p className="text-xs text-slate-400">{String(record.company || record.industry || "")}</p>
                          </div>
                        ))}
                      </div>
                    </Card>
                  );
                })
              )}
            </div>
          ) : null}
        </TabsContent>

        <TabsContent value="tags">
          {loading ? (
            <Skeleton className="h-64" />
          ) : tags ? (
            <Card className="overflow-hidden">
              {tags.tags.length === 0 ? (
                <EmptyState icon={<Tags className="h-6 w-6" />} title="No tags yet" body="Add tags to any CRM record to organize and rename them here." />
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead className="border-b border-slate-100 bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                      <tr>
                        <th className="px-4 py-3">Tag</th>
                        <th className="px-4 py-3">Records</th>
                        <th className="px-4 py-3">Where used</th>
                        <th className="px-4 py-3 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {tags.tags.map((t) => (
                        <tr key={t.tag}>
                          <td className="px-4 py-3 font-semibold text-slate-900">{t.tag}</td>
                          <td className="px-4 py-3">{t.count}</td>
                          <td className="px-4 py-3 text-xs text-slate-600">
                            {Object.entries(t.entities).map(([entity, count]) => `${entity} (${count})`).join(", ")}
                          </td>
                          <td className="px-4 py-3">
                            <div className="flex justify-end gap-2">
                              <Button size="sm" variant="secondary" onClick={() => void renameTag(t.tag)} disabled={busyId === `tag:${t.tag}`}>Rename</Button>
                              <Button size="sm" variant="destructive" onClick={() => void deleteTag(t.tag)} disabled={busyId === `tag:${t.tag}`}><Trash2 className="h-3.5 w-3.5" /></Button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Card>
          ) : null}
        </TabsContent>

        <TabsContent value="views">
          <div className="grid gap-4 lg:grid-cols-[360px_1fr]">
            <Card className="p-5">
              <h3 className="mb-3 flex items-center gap-2 text-sm font-bold text-slate-900"><Save className="h-4 w-4" /> Save a view</h3>
              <div className="space-y-3">
                <Field label="View name" required>
                  <Input value={viewForm.name} onChange={(e) => setViewForm((f) => ({ ...f, name: e.target.value }))} placeholder="Hot leads this month" />
                </Field>
                <Field label="Record type">
                  <Select value={viewForm.entity} onChange={(e) => setViewForm((f) => ({ ...f, entity: e.target.value }))}>
                    {ENTITY_OPTIONS.map((entity) => (
                      <option key={entity} value={entity}>{entity}</option>
                    ))}
                  </Select>
                </Field>
                <Field label="Search text">
                  <Input value={viewForm.query} onChange={(e) => setViewForm((f) => ({ ...f, query: e.target.value }))} placeholder="Optional" />
                </Field>
                <Field label="Filter">
                  <Input value={viewForm.filterKey} onChange={(e) => setViewForm((f) => ({ ...f, filterKey: e.target.value }))} placeholder="Filter key, e.g. leadStatus" />
                </Field>
                <Field label="Filter value">
                  <Input value={viewForm.filterValue} onChange={(e) => setViewForm((f) => ({ ...f, filterValue: e.target.value }))} placeholder="e.g. Qualified" />
                </Field>
                <Button onClick={() => void saveView()} disabled={savingView} className="w-full">
                  {savingView ? "Saving…" : "Save view"}
                </Button>
              </div>
            </Card>
            <Card className="p-5">
              <h3 className="mb-3 text-sm font-bold text-slate-900">Saved views</h3>
              {views.length === 0 ? (
                <EmptyState icon={<Save className="h-6 w-6" />} title="No saved views yet" body="Create a view to open a filtered record list in one click." />
              ) : (
                <div className="space-y-2">
                  {views.map((view) => (
                    <div key={view.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-100 px-3 py-2">
                      <div>
                        <p className="font-semibold text-slate-900">{view.name}</p>
                        <p className="text-xs text-slate-500">
                          {view.entity}
                          {view.query ? ` · search "${view.query}"` : ""}
                          {view.filterValue ? ` · ${view.filterKey || "filter"}=${view.filterValue}` : ""}
                        </p>
                      </div>
                      <div className="flex gap-2">
                        <Button size="sm" onClick={() => openView(view)}>Open</Button>
                        <Button size="sm" variant="secondary" onClick={() => void deleteView(view.id)} disabled={busyId === `view:${view.id}`}><Trash2 className="h-3.5 w-3.5" /></Button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </Card>
          </div>
        </TabsContent>

        <TabsContent value="scoring">
          {loading ? (
            <Skeleton className="h-64" />
          ) : scoring ? (
            <div className="space-y-4">
              <Alert tone="info">{scoring.note}</Alert>
              <div className="grid gap-3 sm:grid-cols-3">
                <StatCard label="Records scored" value={scoring.summary.total} />
                <StatCard label="Average score" value={`${scoring.summary.averageScore}/100`} />
                <StatCard label="Hot leads (70+)" value={scoring.summary.hot} />
              </div>
              <Card className="overflow-hidden">
                {scoring.items.length === 0 ? (
                  <EmptyState icon={<TrendingUp className="h-6 w-6" />} title="No contacts or leads to score" body="Add contacts or leads to see rule-based scores." />
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-sm">
                      <thead className="border-b border-slate-100 bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                        <tr>
                          <th className="px-4 py-3">Record</th>
                          <th className="px-4 py-3">Type</th>
                          <th className="px-4 py-3">Score</th>
                          <th className="px-4 py-3">Why</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {scoring.items.map((item) => (
                          <tr key={`${item.entity}:${item.id}`}>
                            <td className="px-4 py-3">
                              <Link className="font-semibold text-indigo-600 hover:underline" to={`/app/${item.entity}?q=${encodeURIComponent(item.name)}`}>{item.name}</Link>
                              <p className="text-xs text-slate-500">{item.company || item.email}</p>
                            </td>
                            <td className="px-4 py-3 capitalize text-slate-600">{item.entity}</td>
                            <td className="px-4 py-3"><Badge tone={scoreTone(item.score)}>{item.score}/100</Badge></td>
                            <td className="px-4 py-3 text-xs text-slate-600">{item.reasons.join(", ") || "No positive signals yet"}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </Card>
            </div>
          ) : null}
        </TabsContent>

        <TabsContent value="automation">
          {loading ? (
            <Skeleton className="h-64" />
          ) : automation ? (
            <div className="grid gap-4 lg:grid-cols-2">
              <Card className="p-5">
                <h3 className="mb-3 flex items-center gap-2 text-sm font-bold text-slate-900"><AlertTriangle className="h-4 w-4 text-amber-500" /> Automation settings</h3>
                <div className="space-y-4">
                  <label className="flex items-start gap-3 rounded-lg border border-slate-100 p-3 text-sm">
                    <input type="checkbox" checked={autoEnabled} onChange={(e) => setAutoEnabled(e.target.checked)} className="mt-0.5 h-4 w-4" />
                    <span>
                      <span className="block font-semibold text-slate-900">Enable CRM task automation</span>
                      <span className="text-xs text-slate-500">Creates follow-up tasks for new leads and kickoff tasks for won deals.</span>
                    </span>
                  </label>
                  <Field label="Default lead follow-up (days)">
                    <Input type="number" min={0} max={60} value={autoDays} onChange={(e) => setAutoDays(e.target.value)} />
                  </Field>
                  <Button onClick={() => void saveAutomation()} disabled={savingAuto}>{savingAuto ? "Saving…" : "Save settings"}</Button>
                </div>
              </Card>
              <Card className="p-5">
                <h3 className="mb-3 flex items-center gap-2 text-sm font-bold text-slate-900"><ShieldAlert className="h-4 w-4" /> Active rules</h3>
                <div className="space-y-2">
                  {automation.rules.map((rule) => (
                    <div key={rule.id} className="rounded-lg border border-slate-100 px-3 py-2 text-sm">
                      <div className="flex items-center justify-between gap-2">
                        <p className="font-semibold text-slate-900">{rule.name}</p>
                        <Badge tone={rule.enabled ? "green" : "slate"}>{rule.enabled ? "Enabled" : "Off"}</Badge>
                      </div>
                      <p className="mt-1 text-xs text-slate-500">When: {rule.trigger}</p>
                      <p className="text-xs text-slate-500">Then: {rule.action}</p>
                    </div>
                  ))}
                </div>
              </Card>
            </div>
          ) : null}
        </TabsContent>
      </Tabs>
    </div>
  );
}
