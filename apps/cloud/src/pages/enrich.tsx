import { useEffect, useMemo, useState } from "react";
import { CheckCircle2, Database, Download, FileSpreadsheet, RefreshCw, Upload, XCircle } from "lucide-react";
import { api, makeIdempotencyKey } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { toast } from "@/lib/toast";
import { Alert, Badge, Button, Card, Field, PageHeader, Select } from "@/components/ui";
import { cn, formatDate } from "@/lib/utils";

interface EnrichFieldDef {
  key: string;
  label: string;
  price: number;
}
interface InputFieldDef {
  key: string;
  label: string;
}
interface PreviewRow {
  index: number;
  input: Record<string, string>;
  valid: boolean;
  errors: string[];
  duplicateInFile: boolean;
  duplicateExisting: boolean;
  duplicateReason: string;
  missingFields: string[];
}
interface PreviewResponse {
  headers: string[];
  mapping: Record<string, string>;
  inputFields: InputFieldDef[];
  fields: EnrichFieldDef[];
  fieldPrices: Record<string, number>;
  rows: PreviewRow[];
  summary: {
    total: number;
    valid: number;
    invalid: number;
    duplicatesInFile: number;
    duplicatesExisting: number;
    missingByField: Record<string, number>;
    costsByField: Record<string, number>;
  };
  verificationPolicy: string;
  providers: { note: string };
}
interface EnrichJob {
  jobId: string;
  status: string;
  summary: {
    totalUploaded: number;
    successfulEnrichments: number;
    failedEnrichments: number;
    duplicatesSkipped: number;
    unverifiedResults: number;
    fieldsEnriched: number;
    fieldsNotFound: number;
    creditsReserved: number;
    creditsCharged: number;
    creditsRefunded: number;
    finalWalletBalance: number;
    savedContacts: number;
    savedCompanies: number;
  };
  results: Array<{
    index: number;
    status: string;
    input: Record<string, string>;
    enriched: Record<string, unknown>;
    fields: Record<string, { label?: string; status?: string; value?: string; source?: string; note?: string }>;
    credits: number;
    errors: string[];
    duplicateReason?: string;
  }>;
}

function parseCsv(text: string): { headers: string[]; rows: Record<string, string>[] } {
  const clean = text.replace(/^\uFEFF/, "");
  const matrix: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (quoted) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else quoted = false;
      } else cell += ch;
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n") {
      row.push(cell);
      cell = "";
      if (row.some((v) => v.trim() !== "")) matrix.push(row);
      row = [];
    } else if (ch !== "\r") {
      cell += ch;
    }
  }
  if (cell !== "" || row.length > 0) {
    row.push(cell);
    if (row.some((v) => v.trim() !== "")) matrix.push(row);
  }
  if (matrix.length === 0) return { headers: [], rows: [] };
  const headers = matrix[0].map((h, i) => h.trim() || `Column ${i + 1}`);
  const rows = matrix.slice(1).map((values) => {
    const obj: Record<string, string> = {};
    headers.forEach((h, i) => {
      obj[h] = (values[i] ?? "").trim();
    });
    return obj;
  });
  return { headers, rows };
}

function toCsv(rows: Array<Record<string, unknown>>): string {
  if (rows.length === 0) return "";
  const cols = Array.from(new Set(rows.flatMap((r) => Object.keys(r))));
  const esc = (v: unknown) => {
    const s = v === null || v === undefined ? "" : typeof v === "object" ? JSON.stringify(v) : String(v);
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [cols.map(esc).join(","), ...rows.map((r) => cols.map((c) => esc(r[c])).join(","))].join("\r\n");
}

function statusTone(status: string): "green" | "amber" | "red" | "slate" | "indigo" {
  if (status === "enriched") return "green";
  if (status === "completed_no_charge") return "indigo";
  if (status === "skipped_duplicate") return "amber";
  if (status === "failed") return "red";
  return "slate";
}

export function EnrichPage() {
  const { me, refreshMe } = useAuth();
  const [config, setConfig] = useState<{ fields: EnrichFieldDef[]; inputFields: InputFieldDef[]; providers: { note: string }; limits: { previewRows: number; processRows: number } } | null>(null);
  const [fileRows, setFileRows] = useState<Record<string, string>[]>([]);
  const [rawHeaders, setRawHeaders] = useState<string[]>([]);
  const [fileName, setFileName] = useState("");
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState<PreviewResponse | null>(null);
  const [selectedFields, setSelectedFields] = useState<string[]>([]);
  const [overwrite, setOverwrite] = useState(false);
  const [saveToCrm, setSaveToCrm] = useState(true);
  const [busy, setBusy] = useState(false);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [job, setJob] = useState<EnrichJob | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    api
      .get<{ fields: EnrichFieldDef[]; inputFields: InputFieldDef[]; providers: { note: string }; limits: { previewRows: number; processRows: number } }>("/enrich/config")
      .then((res) => {
        setConfig(res);
        setSelectedFields(res.fields.map((f) => f.key).filter((k) => ["email", "phone", "linkedin", "company", "jobTitle"].includes(k)));
      })
      .catch((e) => setError(e instanceof Error ? e.message : "Could not load enrichment settings."));
  }, []);

  const runPreview = async (nextMapping?: Record<string, string>) => {
    if (fileRows.length === 0) return;
    setPreviewBusy(true);
    setError("");
    try {
      const res = await api.post<PreviewResponse>("/enrich/preview", {
        rows: fileRows.slice(0, 200),
        headers: rawHeaders,
        mapping: nextMapping ?? mapping,
      });
      setPreview(res);
      setMapping(res.mapping || {});
    } catch (e) {
      setError(e instanceof Error ? e.message : "Preview failed.");
    } finally {
      setPreviewBusy(false);
    }
  };

  const onFile = async (file: File | null) => {
    if (!file) return;
    setError("");
    setJob(null);
    setPreview(null);
    try {
      const text = await file.text();
      const parsed = parseCsv(text);
      if (parsed.rows.length === 0) {
        setError("The CSV file has no data rows.");
        return;
      }
      setFileName(file.name);
      setRawHeaders(parsed.headers);
      setFileRows(parsed.rows);
      setMapping({});
      toast(`${parsed.rows.length} rows loaded from ${file.name}. Building preview…`, "info");
      setPreviewBusy(true);
      try {
        const res = await api.post<PreviewResponse>("/enrich/preview", { rows: parsed.rows.slice(0, 200), headers: parsed.headers, mapping: {} });
        setPreview(res);
        setMapping(res.mapping || {});
      } finally {
        setPreviewBusy(false);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not read the CSV file.");
      setPreviewBusy(false);
    }
  };

  const toggleField = (key: string) => {
    setSelectedFields((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]));
  };

  const estimated = useMemo(() => {
    if (!preview) return 0;
    return selectedFields.reduce((sum, f) => sum + Number(preview.summary.costsByField[f] || 0), 0);
  }, [preview, selectedFields]);

  const runProcess = async () => {
    if (!preview || fileRows.length === 0) return;
    if (selectedFields.length === 0) {
      toast("Select at least one field to enrich.", "error");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const key = makeIdempotencyKey("enrich");
      const res = await api.post<{ job: EnrichJob }>(
        "/enrich/process",
        {
          rows: fileRows.slice(0, 100),
          mapping,
          selectedFields,
          overwrite,
          saveToCrm,
          idempotencyKey: key,
        },
        { "Idempotency-Key": key }
      );
      setJob(res.job);
      toast(`Enrichment finished: ${res.job.summary.creditsCharged} credits charged, ${res.job.summary.creditsRefunded} refunded.`, "success");
      await refreshMe();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Enrichment failed.");
    } finally {
      setBusy(false);
    }
  };

  const downloadResults = () => {
    if (!job) return;
    const rows = job.results.map((r) => ({
      row: r.index + 1,
      status: r.status,
      credits_charged: r.credits,
      full_name: r.enriched.fullName || "",
      company: r.enriched.company || "",
      website: r.enriched.website || "",
      job_title: r.enriched.jobTitle || "",
      linkedin_url: r.enriched.linkedinUrl || "",
      email: r.enriched.email || "",
      phone: r.enriched.phone || "",
      city: r.enriched.city || "",
      country: r.enriched.country || "",
      location: r.enriched.location || "",
      industry: r.enriched.industry || "",
      company_size: r.enriched.companySize || "",
      fields_enriched: Object.values(r.fields || {})
        .filter((f) => f?.status === "enriched")
        .map((f) => f?.label)
        .join("; "),
      notes: r.errors.concat(r.duplicateReason ? [r.duplicateReason] : []).join("; "),
    }));
    const blob = new Blob([`\uFEFF${toCsv(rows)}`], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `vbase-enriched-${job.jobId}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  };

  const reset = () => {
    setJob(null);
    setPreview(null);
    setFileRows([]);
    setRawHeaders([]);
    setFileName("");
    setMapping({});
    setError("");
  };

  const roles = me?.role;
  if (roles === "viewer") {
    return (
      <div>
        <PageHeader title="CRM Enrich" subtitle="Upload a CSV and enrich missing business fields." />
        <Alert tone="warning" title="Read-only role">Your role can view CRM data but cannot run enrichment jobs.</Alert>
      </div>
    );
  }

  return (
    <div>
      <PageHeader
        title="CRM Enrich"
        subtitle="Upload a CSV, map columns, detect duplicates and enrich missing business fields. Credits are reserved first and unused credits are refunded automatically."
        actions={
          job ? (
            <Button variant="outline" onClick={reset}><RefreshCw className="h-4 w-4" /> New job</Button>
          ) : undefined
        }
      />

      {error && <Alert tone="error" className="mb-4">{error}</Alert>}

      {config?.providers.note && (
        <Alert tone="info" className="mb-4" title="Data sources">
          {config.providers.note}
        </Alert>
      )}

      {!job && (
        <>
          <Card className="mb-4 p-5">
            <div className="flex flex-wrap items-center gap-3">
              <div className="ai-pill flex h-11 w-11 items-center justify-center rounded-2xl text-indigo-500">
                <FileSpreadsheet className="h-5 w-5" />
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-bold text-slate-900">1. Upload CSV</p>
                <p className="text-xs text-slate-500">Supported columns: first name, last name, full name, company, website, job title, LinkedIn URL, business email, business phone, country, city, industry. Up to {config?.limits.processRows ?? 100} rows per job.</p>
              </div>
              <label className="inline-flex cursor-pointer items-center gap-2 rounded-xl bg-gradient-to-r from-blue-600 via-blue-500 to-cyan-500 px-3.5 py-2 text-sm font-semibold text-white">
                <Upload className="h-4 w-4" /> Choose CSV
                <input type="file" accept=".csv,text/csv" className="hidden" onChange={(e) => void onFile(e.target.files?.[0] || null)} />
              </label>
            </div>
            {fileName && (
              <p className="mt-3 text-xs text-slate-500">
                {fileName} · {fileRows.length} rows loaded{fileRows.length > (config?.limits.processRows ?? 100) ? ` — only the first ${config?.limits.processRows ?? 100} rows are processed per job` : ""}
              </p>
            )}
          </Card>

          {previewBusy && !preview && (
            <Card className="mb-4 p-8 text-center text-sm text-slate-500">Validating file and building preview…</Card>
          )}

          {preview && (
            <>
              <Card className="mb-4 p-5">
                <p className="mb-3 text-sm font-bold text-slate-900">2. Map CSV columns to V-Base fields</p>
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  {preview.inputFields.map((f) => (
                    <Field key={f.key} label={f.label}>
                      <Select
                        value={mapping[f.key] || ""}
                        onChange={(e) => {
                          const next = { ...mapping };
                          if (e.target.value) next[f.key] = e.target.value;
                          else delete next[f.key];
                          setMapping(next);
                        }}
                      >
                        <option value="">— Not mapped —</option>
                        {preview.headers.map((h) => (
                          <option key={h} value={h}>{h}</option>
                        ))}
                      </Select>
                    </Field>
                  ))}
                </div>
                <div className="mt-3 flex flex-wrap items-center gap-3">
                  <Button variant="outline" loading={previewBusy} onClick={() => void runPreview(mapping)}>
                    <RefreshCw className="h-4 w-4" /> Refresh preview with mapping
                  </Button>
                  <p className="text-xs text-slate-400">Preview validates the first 200 rows. Duplicate rows and existing CRM records are skipped and never charged.</p>
                </div>
              </Card>

              <div className="mb-4 grid gap-4 lg:grid-cols-4">
                <Card className="p-4">
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Uploaded rows</p>
                  <p className="mt-1 text-2xl font-black text-slate-900">{preview.summary.total}</p>
                </Card>
                <Card className="p-4">
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Valid</p>
                  <p className="mt-1 text-2xl font-black text-emerald-600">{preview.summary.valid}</p>
                </Card>
                <Card className="p-4">
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Duplicates</p>
                  <p className="mt-1 text-2xl font-black text-amber-600">{preview.summary.duplicatesInFile + preview.summary.duplicatesExisting}</p>
                  <p className="text-[10px] text-slate-400">{preview.summary.duplicatesInFile} in file · {preview.summary.duplicatesExisting} existing CRM</p>
                </Card>
                <Card className="p-4">
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Invalid rows</p>
                  <p className="mt-1 text-2xl font-black text-red-600">{preview.summary.invalid}</p>
                </Card>
              </div>

              <Card className="mb-4 p-5">
                <p className="mb-1 text-sm font-bold text-slate-900">3. Choose fields to enrich</p>
                <p className="mb-3 text-xs text-slate-500">You pay only for fields that are successfully enriched. Fields that cannot be found are not charged; reserved credits for them are refunded.</p>
                <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                  {preview.fields.map((f) => {
                    const on = selectedFields.includes(f.key);
                    const missing = preview.summary.missingByField[f.key] || 0;
                    const cost = preview.summary.costsByField[f.key] || 0;
                    return (
                      <button
                        type="button"
                        key={f.key}
                        onClick={() => toggleField(f.key)}
                        className={cn(
                          "flex items-center justify-between gap-2 rounded-xl border px-3 py-2.5 text-left text-sm transition-colors",
                          on ? "border-indigo-500 bg-indigo-50 text-indigo-900" : "border-slate-200 hover:border-indigo-300"
                        )}
                      >
                        <span>
                          <span className="block font-semibold">{f.label}</span>
                          <span className="text-[11px] text-slate-500">{missing} missing · cost if enriched: {f.price} credits</span>
                        </span>
                        <span className="flex flex-col items-end">
                          <span className="text-xs font-bold">{cost} cr</span>
                          {on && <CheckCircle2 className="mt-1 h-4 w-4 text-indigo-600" />}
                        </span>
                      </button>
                    );
                  })}
                </div>
                <div className="mt-4 flex flex-wrap items-center gap-5 text-sm">
                  <label className="flex items-center gap-2">
                    <input type="checkbox" checked={overwrite} onChange={(e) => setOverwrite(e.target.checked)} className="h-4 w-4 rounded border-slate-300 text-indigo-600" />
                    Overwrite existing values with enriched values
                  </label>
                  <label className="flex items-center gap-2">
                    <input type="checkbox" checked={saveToCrm} onChange={(e) => setSaveToCrm(e.target.checked)} className="h-4 w-4 rounded border-slate-300 text-indigo-600" />
                    Save new contacts and companies to CRM (duplicates skipped)
                  </label>
                </div>
                <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-indigo-200 bg-indigo-50/70 px-4 py-3">
                  <div>
                    <p className="text-sm font-bold text-indigo-900">Estimated reservation: {estimated} credits</p>
                    <p className="text-xs text-indigo-700">Reserved before processing, then refunded for every field that is not enriched. Final charge is shown in the job summary.</p>
                  </div>
                  <Button loading={busy} disabled={fileRows.length === 0 || selectedFields.length === 0} onClick={() => void runProcess()}>
                    <Database className="h-4 w-4" /> Confirm and enrich {Math.min(fileRows.length, config?.limits.processRows ?? 100)} rows
                  </Button>
                </div>
              </Card>

              <Card className="mb-4 overflow-hidden">
                <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
                  <p className="text-sm font-bold text-slate-900">Preview (first {Math.min(10, preview.rows.length)} rows)</p>
                  <Badge tone="indigo">{preview.verificationPolicy.replace("_", " ")} policy</Badge>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50 text-[10px] uppercase tracking-wider text-slate-500">
                      <tr>
                        <th className="px-3 py-2">#</th>
                        <th className="px-3 py-2">Name / email</th>
                        <th className="px-3 py-2">Company</th>
                        <th className="px-3 py-2">Validation</th>
                        <th className="px-3 py-2">Duplicates</th>
                        <th className="px-3 py-2">Missing fields</th>
                      </tr>
                    </thead>
                    <tbody>
                      {preview.rows.slice(0, 10).map((r) => (
                        <tr key={r.index} className="border-t border-slate-100">
                          <td className="px-3 py-2 text-slate-400">{r.index + 1}</td>
                          <td className="px-3 py-2">
                            <span className="block font-semibold text-slate-800">{r.input.fullName || "—"}</span>
                            <span className="block text-slate-400">{r.input.email || ""}</span>
                          </td>
                          <td className="px-3 py-2">{r.input.company || "—"}</td>
                          <td className="px-3 py-2">
                            {r.valid ? <Badge tone="green">Valid</Badge> : <Badge tone="red">Invalid</Badge>}
                            {r.errors.map((e) => <span key={e} className="block text-[10px] text-red-500">{e}</span>)}
                          </td>
                          <td className="px-3 py-2">
                            {r.duplicateInFile || r.duplicateExisting ? (
                              <span className="text-amber-600">{r.duplicateInFile ? "Duplicate in file" : r.duplicateReason}</span>
                            ) : (
                              <span className="text-slate-400">No</span>
                            )}
                          </td>
                          <td className="px-3 py-2 text-slate-500">{r.missingFields.map((f) => preview.fields.find((x) => x.key === f)?.label || f).join(", ") || "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Card>
            </>
          )}
        </>
      )}

      {job && (
        <>
          <div className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {[
              ["Rows uploaded", job.summary.totalUploaded],
              ["Successful records", job.summary.successfulEnrichments],
              ["Fields enriched", job.summary.fieldsEnriched],
              ["Fields not found", job.summary.fieldsNotFound],
              ["Failed records", job.summary.failedEnrichments],
              ["Duplicates skipped", job.summary.duplicatesSkipped],
              ["Credits reserved", job.summary.creditsReserved],
              ["Credits charged", job.summary.creditsCharged],
              ["Credits refunded", job.summary.creditsRefunded],
              ["Final wallet balance", job.summary.finalWalletBalance],
              ["Contacts saved to CRM", job.summary.savedContacts],
              ["Companies saved to CRM", job.summary.savedCompanies],
            ].map(([label, value]) => (
              <Card key={String(label)} className="p-4">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">{label}</p>
                <p className="mt-1 text-2xl font-black text-slate-900">{String(value)}</p>
              </Card>
            ))}
          </div>

          <Card className="mb-4 p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="text-sm font-bold text-slate-900">Job {job.jobId}</p>
                <p className="text-xs text-slate-500">Status: {job.status} · Unverified results are format-checked only, not mailbox or phone verified.</p>
              </div>
              <div className="flex gap-2">
                <Button variant="outline" onClick={downloadResults}><Download className="h-4 w-4" /> Export enriched CSV</Button>
                <Button variant="outline" onClick={reset}><RefreshCw className="h-4 w-4" /> New job</Button>
              </div>
            </div>
          </Card>

          <Card className="overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-[10px] uppercase tracking-wider text-slate-500">
                  <tr>
                    <th className="px-3 py-2">#</th>
                    <th className="px-3 py-2">Record</th>
                    <th className="px-3 py-2">Status</th>
                    <th className="px-3 py-2">Enriched fields</th>
                    <th className="px-3 py-2">Credits</th>
                    <th className="px-3 py-2">Notes</th>
                  </tr>
                </thead>
                <tbody>
                  {job.results.map((r) => {
                    const enriched = Object.values(r.fields || {}).filter((f) => f?.status === "enriched");
                    return (
                      <tr key={r.index} className="border-t border-slate-100 align-top">
                        <td className="px-3 py-2 text-slate-400">{r.index + 1}</td>
                        <td className="px-3 py-2">
                          <span className="block font-semibold text-slate-800">{String(r.enriched.fullName || r.input.fullName || "—")}</span>
                          <span className="block text-slate-500">{String(r.enriched.email || r.input.email || "")}</span>
                          <span className="block text-slate-400">{String(r.enriched.company || r.input.company || "")}</span>
                        </td>
                        <td className="px-3 py-2">
                          <Badge tone={statusTone(r.status)}>{r.status.replace(/_/g, " ")}</Badge>
                        </td>
                        <td className="px-3 py-2">
                          {enriched.length === 0 ? (
                            <span className="text-slate-400">—</span>
                          ) : (
                            <div className="space-y-0.5">
                              {enriched.map((f) => (
                                <span key={f.label || f.value} className="block">
                                  <span className="font-semibold text-slate-700">{f.label}:</span> {f.value}
                                  <span className="ml-1 text-[10px] text-slate-400">({String(f.source || "").replace(/_/g, " ")})</span>
                                </span>
                              ))}
                            </div>
                          )}
                        </td>
                        <td className="px-3 py-2 font-semibold">{r.credits}</td>
                        <td className="px-3 py-2 text-slate-500">
                          {r.errors?.length ? r.errors.map((e) => <span key={e} className="flex items-center gap-1 text-red-500"><XCircle className="h-3 w-3" /> {e}</span>) : null}
                          {r.duplicateReason ? `Skipped: ${r.duplicateReason}` : null}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </Card>
        </>
      )}
      <p className="mt-6 text-[11px] text-slate-400">Jobs are stored in your workspace. Only the first 100 rows are processed per job. Format checks are not proof that an inbox or phone is active.</p>
      {job && <p className="mt-1 text-[11px] text-slate-400">Completed {formatDate(new Date().toISOString())}</p>}
    </div>
  );
}
