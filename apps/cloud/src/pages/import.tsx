import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, Link } from "react-router-dom";
import * as XLSX from "xlsx";
import { ArrowRight, Ban, CheckCircle2, Download, FileSpreadsheet, History, RefreshCw, RotateCcw, Save, Trash2, Upload, X } from "lucide-react";
import { api, downloadAndSave, saveBlob } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { toast } from "@/lib/toast";
import { Alert, Badge, Button, Card, Field, Input, PageHeader, Select, Skeleton } from "@/components/ui";
import { useDebouncedValue } from "@/lib/useDebouncedValue";
import { formatDate } from "@/lib/utils";

type Destination = "contacts" | "companies" | "accounts" | "leads" | "opportunities";

interface FieldDef {
  key: string;
  label: string;
  required?: boolean;
  mappedTo?: string;
}

interface PreviewRow {
  rowNumber: number;
  raw: Record<string, unknown>;
  cleaned: Record<string, unknown>;
  errors: Array<{ field: string; category: string; message: string; originalValue: string }>;
  duplicate: boolean;
  duplicateInFile?: boolean;
  existingMatch?: boolean;
  status?: string;
}

interface ImportJob {
  id: string;
  orgId: string;
  destination: Destination;
  fileName: string;
  sourceType: string;
  status: string;
  totalRows: number;
  totalChunks: number;
  processedRows: number;
  importedRows: number;
  updatedRows: number;
  duplicateRows: number;
  skippedRows: number;
  invalidRows: number;
  failedRows: number;
  expectedNew: number;
  expectedUpdates: number;
  mapping: Record<string, string>;
  headers: string[];
  fields: FieldDef[];
  options: {
    duplicateAction: string;
    updateMode: string;
    updateFields: string[];
    ownerId?: string;
    source?: string;
    tags?: string[];
    defaultStage?: string;
  };
  createdAt: string;
  startedAt?: string;
  completedAt?: string;
  error?: string;
  retryCount?: number;
}

interface TemplateDef {
  id: string;
  name: string;
  destination: Destination;
  standard?: boolean;
  csv?: string;
  fields?: Array<{ key: string; label: string; required: boolean; type?: string }>;
}

interface MappingTemplate {
  id: string;
  name: string;
  destination: Destination;
  mapping: Record<string, string>;
}

interface Analytics {
  totalImports: number;
  totalRowsProcessed: number;
  newRecords: number;
  updatedRecords: number;
  duplicateRows: number;
  invalidRows: number;
  failedJobs: number;
  successRate: number;
  averageProcessingMs: number;
  byMember: Record<string, number>;
  byModule: Record<string, number>;
}

const DESTINATIONS: Array<{ value: Destination; label: string }> = [
  { value: "contacts", label: "Contacts" },
  { value: "companies", label: "Companies" },
  { value: "accounts", label: "Accounts" },
  { value: "leads", label: "Leads" },
  { value: "opportunities", label: "Opportunities" },
];

const STATUS_TONE: Record<string, "slate" | "blue" | "green" | "amber" | "red"> = {
  uploaded: "slate",
  analysing: "blue",
  awaiting_confirmation: "amber",
  queued: "blue",
  processing: "blue",
  partially_completed: "amber",
  completed: "green",
  failed: "red",
  cancelled: "slate",
};

const ACTIVE_STATUSES = new Set(["queued", "processing", "analysing"]);

function statusLabel(status: string): string {
  return status.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

export function ImportPage() {
  const { me } = useAuth();
  const navigate = useNavigate();
  const canWrite = me?.role !== "viewer" && Boolean(me?.role);

  const [destination, setDestination] = useState<Destination>("contacts");
  const [file, setFile] = useState<File | null>(null);
  const [xlsxRows, setXlsxRows] = useState<Array<Record<string, unknown>> | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [busy, setBusy] = useState(false);
  const [job, setJob] = useState<ImportJob | null>(null);
  const [preview, setPreview] = useState<PreviewRow[]>([]);
  const [fields, setFields] = useState<FieldDef[]>([]);
  const [headers, setHeaders] = useState<string[]>([]);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [duplicateAction, setDuplicateAction] = useState("skip");
  const [updateMode, setUpdateMode] = useState("all");
  const [selectedUpdateFields, setSelectedUpdateFields] = useState<string[]>([]);
  const [ownerId, setOwnerId] = useState("");
  const [source, setSource] = useState("");
  const [tags, setTags] = useState("");
  const [defaultStage, setDefaultStage] = useState("");
  const [mappingTemplateName, setMappingTemplateName] = useState("");

  const [history, setHistory] = useState<ImportJob[]>([]);
  const [historyTotal, setHistoryTotal] = useState(0);
  const [historyPage, setHistoryPage] = useState(1);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [search, setSearch] = useState("");
  const debouncedSearch = useDebouncedValue(search, 300);

  const [analytics, setAnalytics] = useState<Analytics | null>(null);
  const [templates, setTemplates] = useState<TemplateDef[]>([]);
  const [mappingTemplates, setMappingTemplates] = useState<MappingTemplate[]>([]);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const pageSize = 10;
  const activeJob = job && ACTIVE_STATUSES.has(job.status);

  const loadHistory = useCallback(async () => {
    setHistoryLoading(true);
    try {
      const res = await api.get<{ items: ImportJob[]; total: number }>(`/import/jobs?page=${historyPage}&pageSize=${pageSize}&q=${encodeURIComponent(debouncedSearch)}`);
      setHistory(res.items || []);
      setHistoryTotal(res.total || 0);
    } catch {
      setHistory([]);
    } finally {
      setHistoryLoading(false);
    }
  }, [historyPage, debouncedSearch]);

  const loadAnalytics = useCallback(async () => {
    try {
      const res = await api.get<{ analytics: Analytics }>("/import/analytics");
      setAnalytics(res.analytics);
    } catch {
      // Keep previous analytics on transient errors.
    }
  }, []);

  const loadTemplates = useCallback(async () => {
    try {
      const res = await api.get<{ standard: TemplateDef[]; custom: TemplateDef[] }>("/import/templates");
      setTemplates([...(res.standard || []), ...(res.custom || [])]);
    } catch {
      // ignore
    }
  }, []);

  const loadMappingTemplates = useCallback(async () => {
    try {
      const res = await api.get<{ items: MappingTemplate[] }>("/import/mapping-templates");
      setMappingTemplates(res.items || []);
    } catch {
      setMappingTemplates([]);
    }
  }, []);

  useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  useEffect(() => {
    void loadAnalytics();
    void loadTemplates();
    void loadMappingTemplates();
  }, [loadAnalytics, loadTemplates, loadMappingTemplates]);

  const refreshJob = useCallback(async (id: string) => {
    try {
      const res = await api.get<{ job: ImportJob; preview: PreviewRow[] }>(`/import/jobs/${id}`);
      setJob(res.job);
      if (res.preview?.length) setPreview(res.preview);
      if (!ACTIVE_STATUSES.has(res.job.status)) {
        void loadHistory();
        void loadAnalytics();
      }
      return res.job;
    } catch {
      return null;
    }
  }, [loadHistory, loadAnalytics]);

  useEffect(() => {
    if (!activeJob || !job) return;
    const timer = window.setInterval(() => {
      void refreshJob(job.id);
    }, 1500);
    return () => window.clearInterval(timer);
  }, [activeJob, job, refreshJob]);

  const optionsPayload = () => ({
    duplicateAction,
    updateMode,
    updateFields: selectedUpdateFields,
    ownerId: ownerId.trim() || undefined,
    source: source.trim() || undefined,
    tags: tags.split(",").map((t) => t.trim()).filter(Boolean),
    defaultStage: defaultStage.trim() || undefined,
  });

  const validateFile = (f: File): boolean => {
    const lower = f.name.toLowerCase();
    const allowed = [".csv", ".tsv", ".json", ".xlsx", ".xls"];
    if (!allowed.some((ext) => lower.endsWith(ext))) {
      toast("Unsupported file type. Use CSV, TSV, JSON, XLSX or XLS.", "error");
      return false;
    }
    if (f.size > 5 * 1024 * 1024) {
      toast("File is larger than 5 MB.", "error");
      return false;
    }
    return true;
  };

  const pickFile = (f: File) => {
    if (!validateFile(f)) return;
    setFile(f);
    setXlsxRows(null);
    setJob(null);
    setPreview([]);
    setFields([]);
    setHeaders([]);
    setMapping({});
    setUploadProgress(0);
  };

  const analyze = async (overrideMapping?: Record<string, string>) => {
    if (!file) {
      toast("Choose a file first.", "error");
      return;
    }
    setBusy(true);
    setUploadProgress(0);
    try {
      const map = overrideMapping || mapping;
      let res: { job: ImportJob; preview: PreviewRow[] };
      const lower = file.name.toLowerCase();
      const options = optionsPayload();
      if (lower.endsWith(".xlsx") || lower.endsWith(".xls")) {
        let rows = xlsxRows;
        if (!rows) {
          const buffer = await file.arrayBuffer();
          const workbook = XLSX.read(new Uint8Array(buffer), { type: "array", cellFormula: false, cellHTML: false });
          const sheet = workbook.Sheets[workbook.SheetNames[0]];
          rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: "", raw: false });
          if (rows.length > 5000) {
            toast(`This file has ${rows.length} rows. The current limit is 5,000 rows per import.`, "error");
            return;
          }
          setXlsxRows(rows);
        }
        res = await api.post("/import/jobs", {
          destination,
          fileName: file.name,
          sourceType: lower.endsWith(".xls") ? "xls" : "xlsx",
          records: rows,
          mapping: Object.keys(map).length ? map : undefined,
          options,
        });
      } else {
        const fd = new FormData();
        fd.append("file", file, file.name);
        fd.append("destination", destination);
        fd.append("options", JSON.stringify(options));
        if (Object.keys(map).length) fd.append("mapping", JSON.stringify(map));
        res = await api.upload("/import/upload", fd, setUploadProgress);
      }
      setJob(res.job);
      setPreview(res.preview || []);
      setFields(res.job.fields || []);
      setHeaders(res.job.headers || Object.keys(res.preview?.[0]?.raw || {}));
      setMapping(res.job.mapping || {});
      setUploadProgress(100);
      toast(`Analysed ${res.job.totalRows} rows. Check mapping and preview before confirming.`, "success");
      void loadHistory();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not analyse the file.", "error");
    } finally {
      setBusy(false);
    }
  };

  const applyMapping = async () => {
    if (!job) return;
    await analyze(mapping);
  };

  const confirmImport = async () => {
    if (!job) return;
    setBusy(true);
    try {
      const res = await api.post<{ job: ImportJob }>(`/import/jobs/${job.id}/confirm`);
      setJob(res.job);
      toast("Import queued. Progress updates come from the server.", "success");
      void loadHistory();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not confirm the import.", "error");
    } finally {
      setBusy(false);
    }
  };

  const cancelJob = async (id: string) => {
    if (!window.confirm("Cancel this import? Rows already written stay in the CRM.")) return;
    try {
      await api.post(`/import/jobs/${id}/cancel`);
      toast("Import cancelled.", "info");
      if (job?.id === id) void refreshJob(id);
      void loadHistory();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not cancel the import.", "error");
    }
  };

  const retryJob = async (id: string) => {
    try {
      await api.post(`/import/jobs/${id}/retry`);
      toast("Failed rows queued for retry.", "success");
      if (job?.id === id) void refreshJob(id);
      void loadHistory();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not retry the import.", "error");
    }
  };

  const downloadErrors = async (id: string) => {
    try {
      await downloadAndSave(`/import/jobs/${id}/errors`, `import-${id}-errors.csv`);
      toast("Error report downloaded.", "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not download the error report.", "error");
    }
  };

  const openJob = async (id: string) => {
    const loaded = await refreshJob(id);
    if (loaded) {
      setFields(loaded.fields || []);
      setHeaders(loaded.headers || []);
      setMapping(loaded.mapping || {});
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  };

  const downloadTemplate = (tpl: TemplateDef) => {
    const def = DESTINATIONS.find((d) => d.value === tpl.destination);
    const header = tpl.csv || (tpl.fields || []).map((f) => f.label).join(",");
    const examples: Record<string, string> = {
      fullName: "Asha Rao",
      firstName: "Asha",
      lastName: "Rao",
      name: "Asha Rao",
      email: "asha@example.com",
      phone: "+91 98765 43210",
      linkedinUrl: "https://linkedin.com/in/asha-rao",
      company: "Acme Pvt Ltd",
      website: "https://acme.com",
      domain: "acme.com",
      title: "Sales Manager",
      industry: "Software",
      city: "Hyderabad",
      state: "Telangana",
      country: "India",
      tags: "vip; india",
      source: "Website",
      value: "250000",
      currency: "INR",
    };
    const sample = (tpl.fields || []).map((f) => examples[f.key] || "").join(",");
    const instructions = `# ${def?.label || tpl.destination} import template\n# Required fields: ${(tpl.fields || []).filter((f) => f.required).map((f) => f.label).join(", ") || "None"}\n# One record per row. Keep the header row. Remove these comment lines before import.\n`;
    const csv = `${header}\n${sample}\n`;
    saveBlob(new Blob([instructions, csv], { type: "text/csv;charset=utf-8" }), `vbase-${tpl.destination}-template.csv`);
  };

  const saveMappingTemplate = async () => {
    if (!mappingTemplateName.trim()) {
      toast("Enter a template name.", "error");
      return;
    }
    try {
      await api.post("/import/mapping-templates", { name: mappingTemplateName.trim(), destination, mapping, headers });
      setMappingTemplateName("");
      toast("Mapping template saved.", "success");
      void loadMappingTemplates();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not save the mapping template.", "error");
    }
  };

  const applyMappingTemplate = (tpl: MappingTemplate) => {
    setDestination(tpl.destination);
    setMapping(tpl.mapping);
    toast("Mapping loaded. Analyse or re-apply mapping to check rows.", "info");
  };

  const deleteMappingTemplate = async (id: string) => {
    try {
      await api.del(`/import/mapping-templates/${id}`);
      void loadMappingTemplates();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not delete the template.", "error");
    }
  };

  const percent = useMemo(() => {
    if (!job || !job.totalRows) return 0;
    return Math.min(100, Math.round((Number(job.processedRows || 0) / job.totalRows) * 100));
  }, [job]);

  const totalPages = Math.max(1, Math.ceil(historyTotal / pageSize));

  return (
    <div>
      <PageHeader title="Import center" subtitle="Upload business data in bulk. Analyse, map, validate and confirm before any record is written." />

      <div className="mb-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {analytics ? (
          <>
            <Card className="p-4"><p className="text-xs text-slate-400">Total imports</p><p className="mt-1 text-2xl font-bold text-slate-900">{analytics.totalImports}</p></Card>
            <Card className="p-4"><p className="text-xs text-slate-400">Rows processed</p><p className="mt-1 text-2xl font-bold text-slate-900">{analytics.totalRowsProcessed}</p></Card>
            <Card className="p-4"><p className="text-xs text-slate-400">New / updated</p><p className="mt-1 text-2xl font-bold text-emerald-600">{analytics.newRecords} / {analytics.updatedRecords}</p></Card>
            <Card className="p-4"><p className="text-xs text-slate-400">Success rate</p><p className="mt-1 text-2xl font-bold text-indigo-600">{analytics.successRate}%</p></Card>
          </>
        ) : (
          Array.from({ length: 4 }).map((_, i) => <Card key={i} className="p-4"><Skeleton className="h-12 w-full" /></Card>)
        )}
      </div>

      {!canWrite && <Alert tone="warning" className="mb-6">Read-only users cannot import records. Ask a workspace admin for write access.</Alert>}

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Card className="p-5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="flex items-center gap-2 text-base font-bold text-slate-900"><Upload className="h-4 w-4 text-indigo-600" /> New import</h2>
              {job && <Badge tone={STATUS_TONE[job.status] || "slate"}>{statusLabel(job.status)}</Badge>}
            </div>

            <div className="mt-4 grid gap-4 sm:grid-cols-2">
              <Field label="1. Destination" required hint="Permissions are checked on the server for every destination.">
                <Select
                  value={destination}
                  disabled={Boolean(job) || busy}
                  onChange={(e) => {
                    setDestination(e.target.value as Destination);
                    setJob(null);
                    setPreview([]);
                    setFile(null);
                    setXlsxRows(null);
                    setMapping({});
                  }}
                >
                  {DESTINATIONS.map((d) => <option key={d.value} value={d.value}>{d.label}</option>)}
                </Select>
              </Field>
              <Field label="2. Upload file" required hint="CSV, TSV, JSON, XLSX or XLS. Maximum 5 MB and 5,000 rows.">
                <div
                  onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
                  onDragLeave={() => setDragOver(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setDragOver(false);
                    const f = e.dataTransfer.files?.[0];
                    if (f) pickFile(f);
                  }}
                  onClick={() => fileInputRef.current?.click()}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") fileInputRef.current?.click(); }}
                  className={`flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed p-4 text-center transition ${dragOver ? "border-indigo-400 bg-indigo-50" : "border-slate-200 hover:border-indigo-300 hover:bg-slate-50"}`}
                >
                  <FileSpreadsheet className="h-6 w-6 text-indigo-500" />
                  <p className="mt-2 text-sm font-semibold text-slate-700">{file ? file.name : "Drag and drop a file here"}</p>
                  <p className="mt-1 text-xs text-slate-400">{file ? `${(file.size / 1024).toFixed(1)} KB. Click to replace.` : "or click to browse"}</p>
                  <input
                    ref={fileInputRef}
                    type="file"
                    className="hidden"
                    accept=".csv,.tsv,.json,.xlsx,.xls,text/csv,text/tab-separated-values,application/json,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) pickFile(f);
                      e.target.value = "";
                    }}
                  />
                </div>
              </Field>
            </div>

            {uploadProgress > 0 && uploadProgress < 100 && (
              <div className="mt-3">
                <div className="flex justify-between text-xs text-slate-500"><span>Uploading</span><span>{uploadProgress}%</span></div>
                <div className="mt-1 h-2 overflow-hidden rounded-full bg-slate-100"><div className="h-full bg-indigo-500" style={{ width: `${uploadProgress}%` }} /></div>
              </div>
            )}

            <div className="mt-4 flex flex-wrap gap-2">
              <Button loading={busy} disabled={!file || !canWrite} onClick={() => void analyze()}>
                <RefreshCw className="h-4 w-4" /> 3. Analyse file
              </Button>
              {file && <Button variant="outline" disabled={busy} onClick={() => pickFile(file)}><X className="h-4 w-4" /> Reset</Button>}
            </div>

            {job && (
              <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs text-slate-600">
                <div className="flex flex-wrap gap-x-4 gap-y-1">
                  <span><strong>Import ID:</strong> {job.id}</span>
                  <span><strong>Destination:</strong> {job.destination}</span>
                  <span><strong>Rows:</strong> {job.totalRows}</span>
                  <span><strong>Expected new:</strong> {job.expectedNew}</span>
                  <span><strong>Expected updates:</strong> {job.expectedUpdates}</span>
                  <span><strong>Duplicates:</strong> {job.duplicateRows}</span>
                  <span><strong>Invalid:</strong> {job.invalidRows}</span>
                </div>
                <p className="mt-2 text-emerald-700">Estimated credit usage: 0 credits. Basic import does not use enrichment or contact-unlock credits.</p>
              </div>
            )}
          </Card>

          {job && fields.length > 0 && (
            <Card className="p-5">
              <h2 className="text-base font-bold text-slate-900">4. Column mapping</h2>
              <p className="mt-1 text-xs text-slate-500">Automatic suggestions use column names. Ambiguous columns stay unmapped. Confirm each mapping before import.</p>
              <div className="mt-4 grid gap-2 sm:grid-cols-2">
                {fields.map((f) => (
                  <div key={f.key} className="flex items-center gap-2 rounded-lg border border-slate-200 p-2">
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-xs font-semibold text-slate-700">{f.label}{f.required ? " *" : ""}</p>
                      <p className="truncate text-[10px] text-slate-400">{f.key}</p>
                    </div>
                    <Select
                      value={mapping[f.key] || ""}
                      className="w-40 py-1 text-xs"
                      onChange={(e) => setMapping((m) => ({ ...m, [f.key]: e.target.value }))}
                    >
                      <option value="">Not mapped</option>
                      {headers.map((h) => <option key={h} value={h}>{h}</option>)}
                    </Select>
                    <Badge tone={mapping[f.key] ? "green" : "slate"}>{mapping[f.key] ? "Mapped" : "Skip"}</Badge>
                  </div>
                ))}
              </div>
              <div className="mt-3 flex flex-wrap items-end gap-2">
                <Button size="sm" variant="outline" loading={busy} onClick={() => void applyMapping()}>Apply mapping and re-check</Button>
                <div className="flex items-end gap-2">
                  <Input placeholder="Save mapping as template" value={mappingTemplateName} onChange={(e) => setMappingTemplateName(e.target.value)} className="w-48 py-1 text-xs" />
                  <Button size="sm" variant="outline" onClick={() => void saveMappingTemplate()}><Save className="h-3.5 w-3.5" /> Save</Button>
                </div>
              </div>
            </Card>
          )}

          {job && job.status === "awaiting_confirmation" && (
            <Card className="p-5">
              <h2 className="text-base font-bold text-slate-900">5. Preview and validation</h2>
              <p className="mt-1 text-xs text-slate-500">First {preview.length} rows. Original and cleaned values are shown. Nothing is imported yet.</p>
              <div className="mt-3 overflow-x-auto rounded-lg border border-slate-200">
                <table className="min-w-full text-left text-xs">
                  <thead className="bg-slate-50 text-slate-500">
                    <tr>
                      <th className="px-2 py-2">Row</th>
                      <th className="px-2 py-2">Status</th>
                      {fields.slice(0, 6).map((f) => <th key={f.key} className="px-2 py-2">{f.label}</th>)}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {preview.map((row) => (
                      <tr key={row.rowNumber}>
                        <td className="px-2 py-2 text-slate-400">{row.rowNumber}</td>
                        <td className="px-2 py-2">
                          {row.errors.length > 0 ? <Badge tone="red">Invalid</Badge> : row.duplicate ? <Badge tone="amber">Duplicate</Badge> : <Badge tone="green">Ready</Badge>}
                        </td>
                        {fields.slice(0, 6).map((f) => (
                          <td key={f.key} className="max-w-[140px] truncate px-2 py-2 text-slate-700" title={String(row.cleaned[f.key] ?? "")}>
                            {String(row.cleaned[f.key] ?? "—")}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {preview.some((r) => r.errors.length > 0) && (
                <ul className="mt-2 max-h-28 space-y-1 overflow-y-auto text-xs text-red-700">
                  {preview.filter((r) => r.errors.length > 0).slice(0, 10).map((r) => (
                    <li key={r.rowNumber}>Row {r.rowNumber}: {r.errors.map((e) => `${e.field}: ${e.message}`).join("; ")}</li>
                  ))}
                </ul>
              )}

              <h3 className="mt-5 text-sm font-bold text-slate-800">6. Import behaviour</h3>
              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                <Field label="Duplicate handling">
                  <Select value={duplicateAction} onChange={(e) => setDuplicateAction(e.target.value)}>
                    <option value="skip">Skip duplicates</option>
                    <option value="update">Update existing records</option>
                    <option value="upsert">Create or update</option>
                    <option value="create">Create separate records</option>
                  </Select>
                </Field>
                <Field label="When updating existing records">
                  <Select value={updateMode} onChange={(e) => setUpdateMode(e.target.value)}>
                    <option value="all">Update all mapped fields</option>
                    <option value="empty">Update only empty fields</option>
                    <option value="selected">Update selected fields</option>
                  </Select>
                </Field>
                {updateMode === "selected" && (
                  <div className="sm:col-span-2">
                    <p className="mb-1 text-xs font-semibold text-slate-600">Fields allowed to overwrite</p>
                    <div className="flex flex-wrap gap-2">
                      {fields.filter((f) => !["externalId", "firstName", "lastName"].includes(f.key)).map((f) => (
                        <label key={f.key} className="flex items-center gap-1 rounded-lg border border-slate-200 px-2 py-1 text-xs">
                          <input
                            type="checkbox"
                            checked={selectedUpdateFields.includes(f.key)}
                            onChange={(e) => setSelectedUpdateFields((prev) => e.target.checked ? [...prev, f.key] : prev.filter((k) => k !== f.key))}
                          />
                          {f.label}
                        </label>
                      ))}
                    </div>
                  </div>
                )}
                <Field label="Assign to team member (user ID)">
                  <Input value={ownerId} onChange={(e) => setOwnerId(e.target.value)} placeholder="Optional user ID" />
                </Field>
                <Field label="Lead source / source override">
                  <Input value={source} onChange={(e) => setSource(e.target.value)} placeholder="Optional" />
                </Field>
                <Field label="Add tags">
                  <Input value={tags} onChange={(e) => setTags(e.target.value)} placeholder="vip, india" />
                </Field>
                {destination === "opportunities" && (
                  <Field label="Pipeline stage">
                    <Input value={defaultStage} onChange={(e) => setDefaultStage(e.target.value)} placeholder="Optional" />
                  </Field>
                )}
              </div>

              <div className="mt-4 flex flex-wrap gap-2">
                <Button loading={busy} disabled={!canWrite || job.totalRows === 0} onClick={() => void confirmImport()}>
                  <CheckCircle2 className="h-4 w-4" /> Confirm and import {job.totalRows} rows
                </Button>
                <Button variant="outline" onClick={() => setJob(null)}>Back</Button>
              </div>
              <p className="mt-2 text-[11px] text-slate-500">Existing CRM activity, attribution, financial history, unlock history and audit records are preserved.</p>
            </Card>
          )}

          {job && (ACTIVE_STATUSES.has(job.status) || !["awaiting_confirmation"].includes(job.status)) && (
            <Card className="p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-base font-bold text-slate-900">7. Import progress and result</h2>
                <Badge tone={STATUS_TONE[job.status] || "slate"}>{statusLabel(job.status)}</Badge>
              </div>
              <div className="mt-3">
                <div className="flex justify-between text-xs text-slate-500">
                  <span>Processed {job.processedRows} of {job.totalRows} rows</span>
                  <span>{percent}%</span>
                </div>
                <div className="mt-1 h-2 overflow-hidden rounded-full bg-slate-100">
                  <div className="h-full bg-indigo-500 transition-all" style={{ width: `${percent}%` }} />
                </div>
              </div>
              <div className="mt-4 grid grid-cols-2 gap-2 text-xs sm:grid-cols-4 lg:grid-cols-6">
                <div className="rounded-lg bg-slate-50 p-2"><p className="text-slate-400">Imported</p><p className="text-lg font-bold text-emerald-600">{job.importedRows}</p></div>
                <div className="rounded-lg bg-slate-50 p-2"><p className="text-slate-400">Updated</p><p className="text-lg font-bold text-indigo-600">{job.updatedRows}</p></div>
                <div className="rounded-lg bg-slate-50 p-2"><p className="text-slate-400">Duplicates</p><p className="text-lg font-bold text-amber-600">{job.duplicateRows}</p></div>
                <div className="rounded-lg bg-slate-50 p-2"><p className="text-slate-400">Skipped</p><p className="text-lg font-bold text-slate-600">{job.skippedRows}</p></div>
                <div className="rounded-lg bg-slate-50 p-2"><p className="text-slate-400">Invalid</p><p className="text-lg font-bold text-red-600">{job.invalidRows}</p></div>
                <div className="rounded-lg bg-slate-50 p-2"><p className="text-slate-400">Failed</p><p className="text-lg font-bold text-red-700">{job.failedRows}</p></div>
              </div>
              <p className="mt-2 text-xs text-slate-500">
                Started {job.startedAt ? formatDate(job.startedAt) : "—"} · Completed {job.completedAt ? formatDate(job.completedAt) : "—"} · Remaining {Math.max(0, job.totalRows - Number(job.processedRows || 0))} · Retries {job.retryCount || 0}
              </p>
              {job.error && <Alert tone="warning" className="mt-3">{job.error}</Alert>}
              <div className="mt-3 flex flex-wrap gap-2">
                {ACTIVE_STATUSES.has(job.status) && <Button size="sm" variant="destructive" onClick={() => void cancelJob(job.id)}><Ban className="h-3.5 w-3.5" /> Cancel import</Button>}
                {["failed", "partially_completed", "cancelled"].includes(job.status) && (
                  <Button size="sm" variant="outline" onClick={() => void retryJob(job.id)}><RotateCcw className="h-3.5 w-3.5" /> Retry failed rows</Button>
                )}
                {(job.invalidRows > 0 || job.failedRows > 0) && (
                  <Button size="sm" variant="outline" onClick={() => void downloadErrors(job.id)}><Download className="h-3.5 w-3.5" /> Download error report</Button>
                )}
                <Button size="sm" variant="outline" onClick={() => navigate("/app/enrich")}>Enrich records separately <ArrowRight className="h-3.5 w-3.5" /></Button>
              </div>
            </Card>
          )}

          <Card className="p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="flex items-center gap-2 text-base font-bold text-slate-900"><History className="h-4 w-4 text-indigo-600" /> Import history</h2>
              <Input
                placeholder="Search file name, ID or module"
                value={search}
                onChange={(e) => { setSearch(e.target.value); setHistoryPage(1); }}
                className="w-64 py-1.5 text-xs"
              />
            </div>
            {historyLoading ? (
              <div className="mt-4 space-y-2">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-10 w-full" />)}</div>
            ) : history.length === 0 ? (
              <p className="mt-4 rounded-xl border border-dashed border-slate-200 p-6 text-center text-sm text-slate-400">No imports yet. Upload a file to start.</p>
            ) : (
              <div className="mt-3 overflow-x-auto rounded-lg border border-slate-200">
                <table className="min-w-full text-left text-xs">
                  <thead className="bg-slate-50 text-slate-500">
                    <tr>
                      <th className="px-2 py-2">File / ID</th>
                      <th className="px-2 py-2">Destination</th>
                      <th className="px-2 py-2">Uploaded</th>
                      <th className="px-2 py-2">Rows</th>
                      <th className="px-2 py-2">Result</th>
                      <th className="px-2 py-2">Status</th>
                      <th className="px-2 py-2">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {history.map((j) => (
                      <tr key={j.id}>
                        <td className="max-w-[180px] px-2 py-2">
                          <p className="truncate font-semibold text-slate-700" title={j.fileName}>{j.fileName}</p>
                          <p className="truncate text-[10px] text-slate-400" title={j.id}>{j.id}</p>
                        </td>
                        <td className="px-2 py-2 capitalize text-slate-600">{j.destination}</td>
                        <td className="whitespace-nowrap px-2 py-2 text-slate-500">{formatDate(j.createdAt)}</td>
                        <td className="px-2 py-2 text-slate-600">{j.totalRows}</td>
                        <td className="whitespace-nowrap px-2 py-2 text-slate-600">{j.importedRows} new / {j.updatedRows} upd / {j.failedRows} fail</td>
                        <td className="px-2 py-2"><Badge tone={STATUS_TONE[j.status] || "slate"}>{statusLabel(j.status)}</Badge></td>
                        <td className="whitespace-nowrap px-2 py-2">
                          <div className="flex flex-wrap gap-1">
                            <button className="rounded px-1.5 py-1 text-indigo-600 hover:bg-indigo-50" onClick={() => void openJob(j.id)}>View</button>
                            {(j.invalidRows > 0 || j.failedRows > 0) && <button className="rounded px-1.5 py-1 text-slate-600 hover:bg-slate-100" onClick={() => void downloadErrors(j.id)}>Errors</button>}
                            {["failed", "partially_completed", "cancelled"].includes(j.status) && <button className="rounded px-1.5 py-1 text-amber-700 hover:bg-amber-50" onClick={() => void retryJob(j.id)}>Retry</button>}
                            {ACTIVE_STATUSES.has(j.status) && <button className="rounded px-1.5 py-1 text-red-600 hover:bg-red-50" onClick={() => void cancelJob(j.id)}>Cancel</button>}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <div className="mt-3 flex items-center justify-between text-xs text-slate-500">
              <span>Total {historyTotal} imports</span>
              <div className="flex items-center gap-2">
                <Button size="sm" variant="outline" disabled={historyPage <= 1} onClick={() => setHistoryPage((p) => Math.max(1, p - 1))}>Previous</Button>
                <span>Page {historyPage} of {totalPages}</span>
                <Button size="sm" variant="outline" disabled={historyPage >= totalPages} onClick={() => setHistoryPage((p) => p + 1)}>Next</Button>
              </div>
            </div>
          </Card>
        </div>

        <div className="space-y-6">
          <Card className="p-5">
            <h2 className="text-base font-bold text-slate-900">Download templates</h2>
            <p className="mt-1 text-xs text-slate-500">Each template has column headings and one example row.</p>
            <div className="mt-3 space-y-2">
              {templates.map((tpl) => (
                <div key={tpl.id} className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 p-2">
                  <div className="min-w-0">
                    <p className="truncate text-xs font-semibold text-slate-700">{tpl.name}</p>
                    <p className="text-[10px] capitalize text-slate-400">{tpl.destination}</p>
                  </div>
                  <Button size="sm" variant="outline" onClick={() => downloadTemplate(tpl)}><Download className="h-3.5 w-3.5" /> CSV</Button>
                </div>
              ))}
            </div>
          </Card>

          <Card className="p-5">
            <h2 className="text-base font-bold text-slate-900">Mapping templates</h2>
            <p className="mt-1 text-xs text-slate-500">Reuse column mappings for recurring files.</p>
            {mappingTemplates.length === 0 ? (
              <p className="mt-3 text-xs text-slate-400">No saved mappings yet.</p>
            ) : (
              <div className="mt-3 space-y-2">
                {mappingTemplates.map((tpl) => (
                  <div key={tpl.id} className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 p-2">
                    <button className="min-w-0 text-left" onClick={() => applyMappingTemplate(tpl)}>
                      <p className="truncate text-xs font-semibold text-slate-700">{tpl.name}</p>
                      <p className="text-[10px] capitalize text-slate-400">{tpl.destination}</p>
                    </button>
                    <button className="rounded p-1 text-red-500 hover:bg-red-50" onClick={() => void deleteMappingTemplate(tpl.id)} aria-label="Delete mapping template"><Trash2 className="h-3.5 w-3.5" /></button>
                  </div>
                ))}
              </div>
            )}
          </Card>

          {analytics && (
            <Card className="p-5">
              <h2 className="text-base font-bold text-slate-900">Import analytics</h2>
              <dl className="mt-3 space-y-2 text-xs">
                <div className="flex justify-between"><dt className="text-slate-500">Total rows processed</dt><dd className="font-semibold text-slate-800">{analytics.totalRowsProcessed}</dd></div>
                <div className="flex justify-between"><dt className="text-slate-500">New records</dt><dd className="font-semibold text-slate-800">{analytics.newRecords}</dd></div>
                <div className="flex justify-between"><dt className="text-slate-500">Updated records</dt><dd className="font-semibold text-slate-800">{analytics.updatedRecords}</dd></div>
                <div className="flex justify-between"><dt className="text-slate-500">Duplicate rows</dt><dd className="font-semibold text-slate-800">{analytics.duplicateRows}</dd></div>
                <div className="flex justify-between"><dt className="text-slate-500">Invalid rows</dt><dd className="font-semibold text-slate-800">{analytics.invalidRows}</dd></div>
                <div className="flex justify-between"><dt className="text-slate-500">Failed jobs</dt><dd className="font-semibold text-slate-800">{analytics.failedJobs}</dd></div>
                <div className="flex justify-between"><dt className="text-slate-500">Average processing time</dt><dd className="font-semibold text-slate-800">{analytics.averageProcessingMs} ms</dd></div>
              </dl>
              {Object.keys(analytics.byModule).length > 0 && (
                <div className="mt-3 border-t border-slate-100 pt-2">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">By module</p>
                  {Object.entries(analytics.byModule).map(([k, v]) => <p key={k} className="flex justify-between text-xs text-slate-600"><span className="capitalize">{k}</span><span>{v}</span></p>)}
                </div>
              )}
            </Card>
          )}

          <Card className="p-5">
            <h2 className="text-base font-bold text-slate-900">Import rules</h2>
            <ul className="mt-3 space-y-2 text-xs text-slate-600">
              <li>• Files are treated as untrusted input. Formulas are never executed.</li>
              <li>• Data is written only after you confirm the import.</li>
              <li>• Duplicate checks run against records in your workspace only.</li>
              <li>• Basic import uses 0 credits. Enrichment and unlocks are separate paid actions.</li>
              <li>• Imported records keep source file, row number, job ID, importer and organisation ID.</li>
              <li>• Error reports escape formula characters such as =, +, - and @.</li>
            </ul>
            <Link to="/app/enrich" className="mt-3 inline-flex items-center gap-1 text-xs font-semibold text-indigo-600 hover:underline">
              Open CRM Enrich for paid enrichment <ArrowRight className="h-3 w-3" />
            </Link>
          </Card>
        </div>
      </div>
    </div>
  );
}
