import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import * as XLSX from "xlsx";
import { AlertTriangle, CheckCircle2, Database, Download, FileSpreadsheet, RefreshCw, Save, ShieldAlert, Upload, User } from "lucide-react";
import { api, downloadAndSave } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { toast } from "@/lib/toast";
import { Alert, Badge, Button, Card, Field, Input, Modal, PageHeader, Select, Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui";
import { formatDate } from "@/lib/utils";

const EXPORT_TYPES = [
  { type: "all", label: "Full workspace backup (JSON)", format: "json" as const },
  { type: "contacts", label: "Contacts CSV", format: "csv" as const },
  { type: "companies", label: "Companies CSV", format: "csv" as const },
  { type: "leads", label: "Leads CSV", format: "csv" as const },
  { type: "opportunities", label: "Deals CSV", format: "csv" as const },
  { type: "tasks", label: "Tasks CSV", format: "csv" as const },
  { type: "activities", label: "Activities CSV", format: "csv" as const },
  { type: "unlocked", label: "Unlocked contacts CSV", format: "csv" as const },
  { type: "credit_ledger", label: "Credit ledger JSON", format: "json" as const },
];

const IMPORT_FIELDS: Record<string, { required: string[]; optional: string[] }> = {
  contacts: {
    required: ["fullName"],
    optional: ["email", "phone", "linkedinUrl", "company", "title", "industry", "city", "country", "notes", "tags", "source", "leadStatus", "followUpDate"],
  },
  companies: { required: ["name"], optional: ["domain", "website", "industry", "size", "city", "country", "notes", "tags"] },
  leads: { required: ["name"], optional: ["email", "phone", "company", "title", "status", "source", "value", "currency", "notes", "tags", "nextFollowUpDate"] },
};

interface PreviewResult {
  type: string;
  total: number;
  valid: number;
  duplicatesInFile: number;
  existingDuplicates: number;
  invalid: Array<{ row: number; errors: string[] }>;
  fieldsDetected: string[];
  sample: Array<Record<string, unknown>>;
}

interface ExecuteResult {
  total: number;
  created: number;
  skippedDuplicates: number;
  invalid: number;
  failed: number;
}

function normalizeHeader(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, "");
}

export function SettingsPage() {
  const { me, refreshMe } = useAuth();
  const navigate = useNavigate();
  const [tab, setTab] = useState("profile");
  const [name, setName] = useState(me?.user.name || "");
  const [orgForm, setOrgForm] = useState({
    name: me?.org?.name || "",
    defaultCurrency: String(me?.org?.settings?.defaultCurrency || "INR"),
    autoFollowUpDays: Number(me?.org?.settings?.autoFollowUpDays ?? 3),
    automationEnabled: me?.org?.settings?.automationEnabled !== false,
    customFields: Array.isArray(me?.org?.settings?.customFields) ? (me.org.settings.customFields as string[]).join(", ") : "",
  });
  const [busy, setBusy] = useState(false);
  const [leaveOpen, setLeaveOpen] = useState(false);
  const [closeOpen, setCloseOpen] = useState(false);
  const [confirmName, setConfirmName] = useState("");
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [lastBackup, setLastBackup] = useState<string | null>(() => localStorage.getItem("vbase:last-backup"));

  // Import center state
  const [importType, setImportType] = useState<"contacts" | "companies" | "leads">("contacts");
  const [columns, setColumns] = useState<string[]>([]);
  const [rawRows, setRawRows] = useState<Array<Record<string, unknown>>>([]);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState<PreviewResult | null>(null);
  const [importResult, setImportResult] = useState<ExecuteResult | null>(null);
  const [importBusy, setImportBusy] = useState(false);
  const [fileName, setFileName] = useState("");

  const canManage = me?.role === "owner" || me?.role === "admin";
  const isOwner = me?.role === "owner";
  const canWrite = me?.role !== "viewer" && Boolean(me?.role);
  const canExport = canManage || me?.role === "manager";
  const exportAllowed = Boolean(me?.org?.exportAllowed) && me?.platform.modules.exports !== false;

  useEffect(() => {
    setName(me?.user.name || "");
    setOrgForm({
      name: me?.org?.name || "",
      defaultCurrency: String(me?.org?.settings?.defaultCurrency || "INR"),
      autoFollowUpDays: Number(me?.org?.settings?.autoFollowUpDays ?? 3),
      automationEnabled: me?.org?.settings?.automationEnabled !== false,
      customFields: Array.isArray(me?.org?.settings?.customFields) ? (me.org.settings.customFields as string[]).join(", ") : "",
    });
  }, [me]);

  const saveProfile = async () => {
    setBusy(true);
    try {
      await api.patch("/me", { name: name.trim() });
      await refreshMe();
      toast("Profile updated.", "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not update the profile.", "error");
    } finally {
      setBusy(false);
    }
  };

  const saveOrg = async () => {
    setBusy(true);
    try {
      await api.patch("/orgs/settings", {
        name: orgForm.name.trim(),
        defaultCurrency: orgForm.defaultCurrency.trim() || "INR",
        autoFollowUpDays: Number(orgForm.autoFollowUpDays) || 0,
        automationEnabled: orgForm.automationEnabled,
        customFields: orgForm.customFields.split(",").map((s) => s.trim()).filter(Boolean),
      });
      await refreshMe();
      toast("Workspace settings saved.", "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not save settings.", "error");
    } finally {
      setBusy(false);
    }
  };

  const exportData = async (type: string, format: "csv" | "json") => {
    try {
      await downloadAndSave(`/export?type=${type}&format=${format}`, `vbase-${type}.${format}`);
      if (type === "all") {
        const now = new Date().toISOString();
        localStorage.setItem("vbase:last-backup", now);
        setLastBackup(now);
      }
      toast("Export downloaded. Store it securely outside V-Base.", "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Export failed.", "error");
    }
  };

  const onFile = async (file: File) => {
    setPreview(null);
    setImportResult(null);
    setFileName(file.name);
    try {
      const buffer = await file.arrayBuffer();
      const workbook = XLSX.read(new Uint8Array(buffer), { type: "array" });
      const sheetName = workbook.SheetNames[0];
      const sheet = workbook.Sheets[sheetName];
      const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: "" });
      if (rows.length === 0) {
        toast("The file has no data rows.", "error");
        return;
      }
      const cols = Object.keys(rows[0]);
      setColumns(cols);
      setRawRows(rows.slice(0, 2000));
      const fields = [...IMPORT_FIELDS[importType].required, ...IMPORT_FIELDS[importType].optional];
      const auto: Record<string, string> = {};
      for (const col of cols) {
        const norm = normalizeHeader(col);
        const match = fields.find((f) => normalizeHeader(f) === norm);
        auto[col] = match || "";
      }
      setMapping(auto);
      toast(`Loaded ${Math.min(rows.length, 2000)} rows from ${file.name}. Check column mapping, then preview.`, "info");
    } catch {
      toast("Could not read the file. Use a CSV or XLSX file with a header row.", "error");
    }
  };

  const mappedRecords = () =>
    rawRows.map((row) => {
      const out: Record<string, unknown> = {};
      for (const [col, field] of Object.entries(mapping)) {
        if (field) out[field] = row[col];
      }
      return out;
    });

  const runPreview = async () => {
    setImportBusy(true);
    setImportResult(null);
    try {
      const res = await api.post<PreviewResult>("/import/preview", { type: importType, records: mappedRecords() });
      setPreview(res);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Preview failed.", "error");
    } finally {
      setImportBusy(false);
    }
  };

  const runImport = async () => {
    if (!preview) return;
    if (!window.confirm(`Import ${preview.valid} new ${importType}? ${preview.existingDuplicates + preview.duplicatesInFile} duplicates will be skipped and ${preview.invalid.length} invalid rows ignored.`)) return;
    setImportBusy(true);
    try {
      const res = await api.post<ExecuteResult>("/import/execute", { type: importType, records: mappedRecords(), confirm: true });
      setImportResult(res);
      toast(`Import finished: ${res.created} created, ${res.skippedDuplicates} duplicates skipped.`, "success");
      setPreview(null);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Import failed.", "error");
    } finally {
      setImportBusy(false);
    }
  };

  const deleteAccount = async () => {
    setBusy(true);
    try {
      await api.post("/me/delete");
      await refreshMe();
      toast("Account deletion requested. The account is disabled immediately.", "info");
      navigate("/");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not request account deletion.", "error");
    } finally {
      setBusy(false);
    }
  };

  const closeWorkspace = async () => {
    setBusy(true);
    try {
      const res = await api.post<{ scheduledFor: string }>("/orgs/close", { confirmName });
      toast(`Workspace closed. Data is scheduled for deletion on ${formatDate(res.scheduledFor)}.`, "info");
      await refreshMe();
      navigate("/app");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not close the workspace.", "error");
    } finally {
      setBusy(false);
    }
  };

  const backupOld = !lastBackup || Date.now() - Date.parse(lastBackup) > 7 * 86400_000;

  return (
    <div>
      <PageHeader title="Settings" subtitle="Profile, workspace preferences, backup, import and account controls." />
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="profile">Profile</TabsTrigger>
          <TabsTrigger value="workspace">Workspace</TabsTrigger>
          <TabsTrigger value="backup">Backup & export</TabsTrigger>
          <TabsTrigger value="import">Import center</TabsTrigger>
          <TabsTrigger value="danger">Account & data</TabsTrigger>
        </TabsList>

        <TabsContent value="profile">
          <Card className="max-w-xl p-6">
            <h2 className="flex items-center gap-2 text-base font-bold text-slate-900"><User className="h-4 w-4 text-indigo-600" /> Your profile</h2>
            <div className="mt-4 space-y-4">
              <Field label="Full name" required>
                <Input value={name} onChange={(e) => setName(e.target.value)} />
              </Field>
              <Field label="Email">
                <Input value={me?.user.email || ""} disabled />
              </Field>
              <div className="flex items-center gap-2 text-sm">
                {me?.user.emailVerified ? <Badge tone="green"><CheckCircle2 className="h-3 w-3" /> Email verified</Badge> : <Badge tone="amber">Email not verified</Badge>}
                <Badge>{me?.role === "owner" ? "Owner" : me?.role}</Badge>
                {me?.isPlatformOwner ? <Badge tone="indigo">Platform owner</Badge> : me?.isPlatformAdmin && <Badge tone="indigo">Platform administrator</Badge>}
              </div>
              <Button loading={busy} disabled={!name.trim() || !canWrite} onClick={() => void saveProfile()}><Save className="h-4 w-4" /> Save profile</Button>
            </div>
          </Card>
        </TabsContent>

        <TabsContent value="workspace">
          {!canManage ? (
            <Alert tone="warning">Only workspace owners and administrators can change workspace settings.</Alert>
          ) : (
            <Card className="max-w-2xl p-6">
              <h2 className="text-base font-bold text-slate-900">Workspace settings</h2>
              <div className="mt-4 grid gap-4 sm:grid-cols-2">
                <Field label="Workspace name" required>
                  <Input value={orgForm.name} onChange={(e) => setOrgForm((f) => ({ ...f, name: e.target.value }))} />
                </Field>
                <Field label="Default currency" hint="Used for new deals and leads.">
                  <Input value={orgForm.defaultCurrency} onChange={(e) => setOrgForm((f) => ({ ...f, defaultCurrency: e.target.value }))} />
                </Field>
                <Field label="Auto follow-up days" hint="Days until a new lead's follow-up task is due.">
                  <Input type="number" min={0} max={60} value={orgForm.autoFollowUpDays} onChange={(e) => setOrgForm((f) => ({ ...f, autoFollowUpDays: Number(e.target.value) }))} />
                </Field>
                <Field label="Custom fields" hint="Comma-separated labels shown as extra fields on contact forms.">
                  <Input value={orgForm.customFields} onChange={(e) => setOrgForm((f) => ({ ...f, customFields: e.target.value }))} placeholder="Region, Buying stage" />
                </Field>
              </div>
              <label className="mt-4 flex items-center gap-2 text-sm text-slate-700">
                <input type="checkbox" checked={orgForm.automationEnabled} onChange={(e) => setOrgForm((f) => ({ ...f, automationEnabled: e.target.checked }))} className="h-4 w-4 rounded border-slate-300 text-indigo-600" />
                CRM automation: create a follow-up task when a new lead is added
              </label>
              <div className="mt-5 flex flex-wrap items-center gap-3">
                <Button loading={busy} onClick={() => void saveOrg()}><Save className="h-4 w-4" /> Save workspace settings</Button>
                <span className="text-xs text-slate-400">Plan: <span className="capitalize">{me?.org?.planId}</span> · {me?.org?.seatLimit} seats · {me?.org?.exportAllowed ? "exports enabled" : "exports not included"}</span>
              </div>
            </Card>
          )}
        </TabsContent>

        <TabsContent value="backup">
          <div className="grid gap-6 lg:grid-cols-3">
            <Card className="p-5 lg:col-span-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="flex items-center gap-2 text-base font-bold text-slate-900"><Database className="h-4 w-4 text-indigo-600" /> Application-level backup & export</h2>
                {lastBackup ? <Badge tone={backupOld ? "amber" : "green"}>Last full backup: {formatDate(lastBackup)}</Badge> : <Badge tone="amber">No backup downloaded yet</Badge>}
              </div>
              <p className="mt-2 text-sm text-slate-500">
                V-Base runs on the Firebase Spark plan, which does not include managed Firestore backups or point-in-time recovery. Your backup is an
                application-level export that you download. Export files can contain unlocked contact details: store them encrypted and restrict access.
              </p>
              {backupOld && (
                <Alert tone="warning" className="mt-3" title="Backup reminder">
                  Download a full workspace backup and keep it outside V-Base. Repeat this after large imports or at least every month.
                </Alert>
              )}
              {!exportAllowed && <Alert tone="warning" className="mt-3">Exports are not included in your current plan. Ask the platform administrator to upgrade your workspace.</Alert>}
              {!canExport && <Alert tone="warning" className="mt-3">Your role cannot export workspace data. Ask a workspace owner or administrator.</Alert>}
              <div className="mt-4 grid gap-2 sm:grid-cols-2">
                {EXPORT_TYPES.filter((e) => e.type !== "credit_ledger" || canManage).map((e) => (
                  <button
                    key={e.type}
                    disabled={!exportAllowed || !canExport}
                    onClick={() => void exportData(e.type, e.format)}
                    className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-4 py-3 text-left text-sm font-medium text-slate-700 hover:border-indigo-300 hover:bg-indigo-50/40 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <span className="flex items-center gap-2"><FileSpreadsheet className="h-4 w-4 text-slate-400" /> {e.label}</span>
                    <Download className="h-4 w-4 text-slate-400" />
                  </button>
                ))}
              </div>
              <p className="mt-3 text-xs text-slate-400">
                Every JSON export includes a manifest with the workspace, exporter, timestamp, format and record counts. CSV exports include a header row and
                UTF-8 BOM. Ledger exports are limited to owners and administrators.
              </p>
            </Card>
            <Card className="p-5">
              <h2 className="text-base font-bold text-slate-900">Recovery steps</h2>
              <ol className="mt-3 list-decimal space-y-2 pl-4 text-sm text-slate-600">
                <li>Export the full workspace backup (JSON) and keep a copy off-site.</li>
                <li>To restore or move data, open Import Center and select the record type.</li>
                <li>Upload the CSV export, map columns and run the preview.</li>
                <li>Duplicates already in the workspace are detected by email, phone, domain or import ID and skipped.</li>
                <li>Confirm the import only after you check the preview counts and sample rows.</li>
              </ol>
              <p className="mt-3 text-xs text-slate-400">There is no managed Firebase restore on Spark. A deleted workspace is purged by the platform administrator after the 30-day retention window.</p>
            </Card>
          </div>
        </TabsContent>

        <TabsContent value="import">
          <Card className="mb-6 flex flex-wrap items-center justify-between gap-3 border-indigo-200 bg-indigo-50/50 p-4">
            <div>
              <h2 className="text-base font-bold text-slate-900">Advanced Import Center</h2>
              <p className="mt-1 text-sm text-slate-600">Use the new import centre for mapping, duplicate control, background jobs, history, retry and error reports.</p>
            </div>
            <Button onClick={() => navigate("/app/import")}>Open Import Center</Button>
          </Card>
          {!canWrite ? (
            <Alert tone="warning">Read-only users cannot import records.</Alert>
          ) : (
            <div className="grid gap-6 lg:grid-cols-3">
              <Card className="p-5 lg:col-span-2">
                <h2 className="flex items-center gap-2 text-base font-bold text-slate-900"><Upload className="h-4 w-4 text-indigo-600" /> Import Center</h2>
                <p className="mt-1 text-sm text-slate-500">Import CSV or XLSX into contacts, companies or leads. Nothing is written before you preview and confirm.</p>
                <div className="mt-4 grid gap-4 sm:grid-cols-2">
                  <Field label="Record type" required>
                    <Select
                      value={importType}
                      onChange={(e) => {
                        setImportType(e.target.value as typeof importType);
                        setColumns([]);
                        setRawRows([]);
                        setPreview(null);
                        setImportResult(null);
                        setMapping({});
                      }}
                    >
                      <option value="contacts">Contacts</option>
                      <option value="companies">Companies</option>
                      <option value="leads">Leads</option>
                    </Select>
                  </Field>
                  <Field label="File (CSV or XLSX)" required hint="Header row in the first row. Up to 2,000 rows per import.">
                    <Input
                      type="file"
                      accept=".csv,.xlsx,.xls,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) void onFile(f);
                      }}
                    />
                  </Field>
                </div>

                {columns.length > 0 && (
                  <div className="mt-5">
                    <div className="flex items-center justify-between">
                      <p className="text-sm font-bold text-slate-800">Column mapping — {fileName} ({rawRows.length} rows)</p>
                      <Button size="sm" loading={importBusy} onClick={() => void runPreview()}><RefreshCw className="h-3.5 w-3.5" /> Preview import</Button>
                    </div>
                    <div className="mt-3 grid gap-2 sm:grid-cols-2">
                      {columns.map((col) => (
                        <div key={col} className="flex items-center gap-2 rounded-lg border border-slate-200 p-2">
                          <span className="min-w-0 flex-1 truncate text-xs font-semibold text-slate-600" title={col}>{col}</span>
                          <Select
                            value={mapping[col] || ""}
                            onChange={(e) => setMapping((m) => ({ ...m, [col]: e.target.value }))}
                            className="w-44 py-1 text-xs"
                          >
                            <option value="">Do not import</option>
                            {[...IMPORT_FIELDS[importType].required, ...IMPORT_FIELDS[importType].optional].map((f) => (
                              <option key={f} value={f}>{f}{IMPORT_FIELDS[importType].required.includes(f) ? " *" : ""}</option>
                            ))}
                          </Select>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {preview && (
                  <div className="mt-5 rounded-xl border border-indigo-200 bg-indigo-50/60 p-4 text-sm">
                    <p className="font-bold text-indigo-900">Import preview</p>
                    <div className="mt-2 grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
                      <div className="rounded-lg bg-white p-2"><p className="text-slate-400">Rows</p><p className="text-lg font-bold">{preview.total}</p></div>
                      <div className="rounded-lg bg-white p-2"><p className="text-slate-400">Ready to import</p><p className="text-lg font-bold text-emerald-600">{preview.valid}</p></div>
                      <div className="rounded-lg bg-white p-2"><p className="text-slate-400">Duplicates skipped</p><p className="text-lg font-bold text-amber-600">{preview.duplicatesInFile + preview.existingDuplicates}</p></div>
                      <div className="rounded-lg bg-white p-2"><p className="text-slate-400">Invalid rows</p><p className="text-lg font-bold text-red-600">{preview.invalid.length}</p></div>
                    </div>
                    {preview.invalid.length > 0 && (
                      <ul className="mt-2 max-h-28 space-y-1 overflow-y-auto text-xs text-red-700">
                        {preview.invalid.slice(0, 8).map((r) => <li key={r.row}>Row {r.row}: {r.errors.join("; ")}</li>)}
                      </ul>
                    )}
                    {preview.sample.length > 0 && (
                      <pre className="mt-2 max-h-36 overflow-auto rounded-lg bg-white p-2 text-[11px] text-slate-600">{JSON.stringify(preview.sample, null, 2)}</pre>
                    )}
                    <div className="mt-3 flex flex-wrap gap-2">
                      <Button loading={importBusy} disabled={preview.valid === 0} onClick={() => void runImport()}>Confirm import ({preview.valid} records)</Button>
                      <Button variant="outline" onClick={() => setPreview(null)}>Cancel</Button>
                    </div>
                    <p className="mt-2 text-[11px] text-indigo-800">Confirmation is explicit. Confirming creates new records and never overwrites existing ones.</p>
                  </div>
                )}

                {importResult && (
                  <Alert tone="success" className="mt-5" title="Import complete">
                    Created {importResult.created} records. Skipped {importResult.skippedDuplicates} duplicates. Invalid rows {importResult.invalid}. Failed writes {importResult.failed}.
                  </Alert>
                )}
              </Card>
              <Card className="p-5">
                <h2 className="text-base font-bold text-slate-900">Import rules</h2>
                <ul className="mt-3 space-y-2 text-sm text-slate-600">
                  <li>• Accepts CSV and XLSX (first worksheet) with a header row.</li>
                  <li>• Map columns manually or use the automatic match by column name.</li>
                  <li>• Duplicate detection: email, phone, domain or deterministic import ID.</li>
                  <li>• Data is normalized: emails lowercased, tags split, numbers parsed.</li>
                  <li>• Imported records keep source and verification status as provided.</li>
                  <li>• No record is marked “verified” by V-Base unless a verification event recorded it.</li>
                </ul>
              </Card>
            </div>
          )}
        </TabsContent>

        <TabsContent value="danger">
          <div className="grid gap-6 lg:grid-cols-2">
            <Card className="border-red-200 p-6">
              <h2 className="flex items-center gap-2 text-base font-bold text-red-700"><ShieldAlert className="h-4 w-4" /> Account deletion</h2>
              <p className="mt-2 text-sm text-slate-600">
                Deleting your account disables it immediately and requests permanent removal after 30 days. If you are the workspace owner, transfer ownership
                or close the workspace first. Workspace data is kept for 30 days, then purged by the platform administrator.
              </p>
              <Button variant="destructive" className="mt-4" onClick={() => setDeleteOpen(true)}>Request account deletion</Button>
            </Card>
            <Card className="border-red-200 p-6">
              <h2 className="flex items-center gap-2 text-base font-bold text-red-700"><AlertTriangle className="h-4 w-4" /> Leave or close workspace</h2>
              {isOwner ? (
                <>
                  <p className="mt-2 text-sm text-slate-600">
                    Closing the workspace suspends access for every member immediately. Records are retained for 30 days for recovery, then permanently
                    purged. Download a full backup first.
                  </p>
                  <Button variant="destructive" className="mt-4" onClick={() => setCloseOpen(true)}>Close workspace</Button>
                </>
              ) : (
                <>
                  <p className="mt-2 text-sm text-slate-600">Leaving removes your membership immediately. You lose access to workspace data and credits.</p>
                  <Button variant="destructive" className="mt-4" onClick={() => setLeaveOpen(true)}>Leave workspace</Button>
                </>
              )}
            </Card>
          </div>
        </TabsContent>
      </Tabs>

      <Modal
        open={leaveOpen}
        onOpenChange={setLeaveOpen}
        title="Leave workspace?"
        description="You will lose access to all workspace records and unlocked contacts."
        footer={
          <>
            <Button variant="outline" onClick={() => setLeaveOpen(false)}>Cancel</Button>
            <Button
              variant="destructive"
              onClick={async () => {
                try {
                  await api.post("/orgs/leave");
                  await refreshMe();
                  navigate("/");
                } catch (err) {
                  toast(err instanceof Error ? err.message : "Could not leave.", "error");
                }
              }}
            >
              Leave workspace
            </Button>
          </>
        }
      />

      <Modal
        open={closeOpen}
        onOpenChange={setCloseOpen}
        title="Close workspace permanently"
        description="This suspends every member immediately and schedules deletion in 30 days."
        footer={
          <>
            <Button variant="outline" onClick={() => setCloseOpen(false)}>Cancel</Button>
            <Button variant="destructive" loading={busy} disabled={confirmName.trim() !== me?.org?.name} onClick={() => void closeWorkspace()}>Close workspace</Button>
          </>
        }
      >
        <Field label={`Type “${me?.org?.name}” to confirm`} required>
          <Input value={confirmName} onChange={(e) => setConfirmName(e.target.value)} placeholder={me?.org?.name} />
        </Field>
      </Modal>

      <Modal
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title="Request account deletion?"
        description="Your account is disabled now. Data is purged after 30 days."
        footer={
          <>
            <Button variant="outline" onClick={() => setDeleteOpen(false)}>Cancel</Button>
            <Button variant="destructive" loading={busy} onClick={() => void deleteAccount()}>Delete my account</Button>
          </>
        }
      >
        <Alert tone="warning">This action signs you out immediately. Export any data you need before you continue.</Alert>
      </Modal>
    </div>
  );
}
