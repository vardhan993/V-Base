import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  IconUpload,
  IconFileSpreadsheet,
  IconCheck,
  IconLoader2,
  IconChevronRight,
  IconDownload,
  IconHistory,
  IconPlus,
  IconAlertCircle,
  IconAlertTriangle,
  IconInfo,
  IconTable2Icon,
  IconSlidersHorizontalIcon,
  IconWandSparkles,
  IconArrowRight,
  IconArrowLeftRight,
  IconX,
  IconRefreshCcw,
  IconShieldCheck,
  IconLayers,
} from "@/lib/icons";
import { api, apiBase, downloadFile, ApiError } from "@/lib/api";
import { toast } from "@/lib/store";
import { downloadCsv } from "@/lib/download";

// ---------------------------------------------------------------------------
// Contract mirrored from backend/src/nexus/api/v1/import_.py
// ---------------------------------------------------------------------------

interface Option { value: string; description: string }
interface ImportOptions {
  strategies: Option[];
  update_modes: Option[];
  target_fields: { company: string[]; contact: string[] };
  max_upload_bytes: number;
  allowed_extensions: string[];
  /** At or above this row count the run is queued for the background worker. */
  queue_threshold_rows: number;
}

interface UploadResult {
  job_id: number;
  filename: string;
  file_size_bytes: number;
  status: string;
  sheet_names: string[];
  default_sheet: string | null;
  is_spreadsheet: boolean;
}

interface PreviewResult {
  job_id: number;
  filename: string;
  sheet_name: string | null;
  sheet_names: string[];
  columns: string[];
  rows: Record<string, unknown>[];
  row_count: number;
  col_count: number;
  total_rows_estimate: number;
  suggested_mapping: Record<string, string>;
}

interface FieldChange { field: string; from: unknown; to: unknown; action: "fill" | "overwrite" }
interface PlanItem {
  row_index: number;
  action: PlanAction;
  entity?: string | null;
  reason?: string | null;
  changes?: Record<string, FieldChange>;
  duplicate_of?: number | null;
}
type PlanAction = "added" | "updated" | "unchanged" | "skipped" | "invalid" | "duplicate";

interface PlanResult {
  job_id: number;
  strategy: string;
  update_mode: string;
  rows_total: number;
  previewed: number;
  counts: Record<PlanAction, number>;
  items: PlanItem[];
  truncated: boolean;
}

interface JobSummary {
  id: number;
  filename: string;
  file_size_bytes: number | null;
  status: string;
  strategy: string | null;
  update_mode: string | null;
  sheet_name: string | null;
  rows_total: number | null;
  rows_processed: number | null;
  rows_added: number | null;
  rows_updated: number | null;
  rows_unchanged: number | null;
  rows_duplicate: number | null;
  rows_invalid: number | null;
  rows_skipped: number | null;
  error_summary: string | null;
  started_at: string | null;
  finished_at: string | null;
  undone_at: string | null;
  created_at: string | null;
  by_status?: Record<string, number>;
  sheet_names?: string[];
}

interface ProgressResult {
  job_id: number;
  status: string;
  rows_total: number;
  rows_processed: number;
  percent: number;
  by_status: Record<string, number>;
  error_summary: string | null;
  elapsed_seconds?: number;
  eta_seconds?: number | null;
  last_heartbeat?: string | null;
}

interface CustomFieldDef {
  id: number;
  entity_type: string;
  name: string;
  key: string;
  field_type: string;
}

type Step = "upload" | "preview" | "mapping" | "review" | "running" | "done" | "history";

const STEPS: { id: Step; label: string }[] = [
  { id: "upload", label: "Upload" },
  { id: "preview", label: "Preview" },
  { id: "mapping", label: "Mapping" },
  { id: "review", label: "Review" },
  { id: "running", label: "Import" },
  { id: "done", label: "Results" },
];

const ACTION_STYLE: Record<string, { label: string; className: string }> = {
  added: { label: "Add", className: "bg-[var(--vbase-green)]/10 text-[var(--vbase-green)]" },
  updated: { label: "Update", className: "bg-[var(--vbase-indigo)]/10 text-[var(--vbase-indigo)]" },
  unchanged: { label: "No change", className: "bg-[var(--vbase-bg-alt)] text-[var(--vbase-slate500)]" },
  skipped: { label: "Skip", className: "bg-[var(--vbase-amber)]/10 text-[var(--vbase-amber)]" },
  duplicate: { label: "Duplicate", className: "bg-[var(--vbase-amber)]/10 text-[var(--vbase-amber)]" },
  invalid: { label: "Invalid", className: "bg-[var(--vbase-red)]/10 text-[var(--vbase-red)]" },
};

function fmtBytes(n: number | null | undefined) {
  if (!n) return "—";
  if (n > 1024 * 1024) return (n / (1024 * 1024)).toFixed(1) + " MB";
  if (n > 1024) return Math.round(n / 1024) + " KB";
  return n + " B";
}

function fmtValue(value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  if (Array.isArray(value)) return value.join(", ");
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

function humanize(field: string) {
  return field.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

function fmtDuration(seconds: number) {
  const s = Math.max(Math.round(seconds), 0);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rest = s % 60;
  if (m < 60) return rest ? `${m}m ${rest}s` : `${m}m`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
}

// ---------------------------------------------------------------------------

/**
 * Upload a file via XMLHttpRequest. Used as a fallback when fetch() fails
 * with "Failed to fetch" on mobile Chrome.
 */
function xhrUpload(form: FormData): Promise<UploadResult> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const url = (typeof apiBase !== "undefined" ? apiBase : "/api/v1") + "/import/upload";
    xhr.open("POST", url, true);
    xhr.withCredentials = true;
    // CSRF double-submit token
    const csrfMatch = document.cookie.match(/(?:^|;\s*)vbase_csrf=([^;]*)/);
    if (csrfMatch) {
      xhr.setRequestHeader("X-CSRF-Token", decodeURIComponent(csrfMatch[1]));
    }
    xhr.setRequestHeader("Accept", "application/json");
    xhr.onload = () => {
      console.log("XHR upload response", { status: xhr.status, readyState: xhr.readyState, responseText: xhr.responseText?.slice(0, 300) });
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          resolve(JSON.parse(xhr.responseText) as UploadResult);
        } catch (e) {
          console.error("XHR upload JSON parse failed", { error: e, responseText: xhr.responseText?.slice(0, 500) });
          reject(new Error("Invalid JSON response"));
        }
      } else {
        let detail = "Upload failed";
        try {
          const body = JSON.parse(xhr.responseText);
          detail = body?.detail || body?.message || detail;
        } catch {
          console.warn("XHR upload non-JSON error response", { status: xhr.status, responseText: xhr.responseText?.slice(0, 500) });
        }
        reject(new Error(detail + ` [status=${xhr.status}]`));
      }
    };
    xhr.onerror = () => {
      console.error("XHR upload network error", { status: xhr.status, readyState: xhr.readyState, responseURL: xhr.responseURL });
      reject(new Error(`XHR network error [status=${xhr.status}, readyState=${xhr.readyState}]`));
    };
    xhr.ontimeout = () => {
      console.error("XHR upload timeout", { timeout: xhr.timeout, readyState: xhr.readyState });
      reject(new Error("XHR timeout"));
    };
    xhr.timeout = 60000;
    xhr.send(form);
  });
}

export function ImportPage() {
  const [step, setStep] = useState<Step>("upload");
  const [options, setOptions] = useState<ImportOptions | null>(null);
  const [upload, setUpload] = useState<UploadResult | null>(null);
  const [preview, setPreview] = useState<PreviewResult | null>(null);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [strategy, setStrategy] = useState("add_and_update");
  const [updateMode, setUpdateMode] = useState("fill_empty");
  const [allowDuplicateCreates, setAllowDuplicateCreates] = useState(false);
  const [plan, setPlan] = useState<PlanResult | null>(null);
  const [result, setResult] = useState<JobSummary | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [customFields, setCustomFields] = useState<CustomFieldDef[]>([]);
  const [queued, setQueued] = useState(false);

  useEffect(() => {
    api
      .get<ImportOptions>("/import/options")
      .then(setOptions)
      .catch(() => toast("Could not load import options", "error"));
    api
      .get<CustomFieldDef[]>("/custom-fields")
      .then(setCustomFields)
      .catch(() => {});
  }, []);

  const reset = useCallback(() => {
    setUpload(null);
    setPreview(null);
    setMapping({});
    setStrategy("add_and_update");
    setUpdateMode("fill_empty");
    setAllowDuplicateCreates(false);
    setPlan(null);
    setResult(null);
    setBusy(null);
    setQueued(false);
    setStep("upload");
  }, []);

  const loadPreview = useCallback(async (jobId: number, sheet?: string) => {
    const data = await api.get<PreviewResult>(`/import/preview/${jobId}`, {
      params: { sheet: sheet || undefined, limit: 50 },
    });
    setPreview(data);
    setMapping((prev) => (Object.keys(prev).length ? prev : data.suggested_mapping || {}));
    return data;
  }, []);

  const onUploaded = useCallback(
    async (res: UploadResult) => {
      setUpload(res);
      setMapping({});
      if (res.sheet_names.length > 1) {
        // Let the user choose the worksheet before pulling rows.
        setPreview(null);
        setStep("preview");
        return;
      }
      await loadPreview(res.job_id);
      setStep("preview");
    },
    [loadPreview]
  );

  const chooseSheet = async (sheet: string) => {
    if (!upload) return;
    setBusy("sheet");
    try {
      const data = await loadPreview(upload.job_id, sheet);
      setUpload({ ...upload, sheet_names: data.sheet_names, default_sheet: data.sheet_name });
      const suggested = data.suggested_mapping || {};
      setMapping(suggested);
      toast(`Worksheet “${sheet}” loaded`, "success");
    } catch (e: any) {
      toast(e?.data?.detail || e?.message || "Could not read that worksheet", "error");
    } finally {
      setBusy(null);
    }
  };

  const saveMapping = async (nextStep: Step | null) => {
    if (!upload) return false;
    const usable = Object.fromEntries(Object.entries(mapping).filter(([, v]) => v));
    if (!Object.keys(usable).length) {
      toast("Map at least one column before continuing", "error");
      return false;
    }
    const unnamedCustom = Object.entries(usable).filter(
      ([, v]) => v === "custom:contact:" || v === "custom:company:"
    );
    if (unnamedCustom.length) {
      toast("Name every custom field before continuing", "error");
      return false;
    }
    const duplicates = Object.entries(usable)
      .filter(([, v]) => v === "email")
      .length;
    if (duplicates > 1) {
      toast("Only one column can map to Email", "error");
      return false;
    }
    setBusy("mapping");
    try {
      await api.post(`/import/mapping/${upload.job_id}`, {
        mapping: usable,
        strategy,
        update_mode: updateMode,
        sheet_name: preview?.sheet_name ?? undefined,
      });
      setMapping(usable);
      if (nextStep) setStep(nextStep);
      return true;
    } catch (e: any) {
      toast(e?.data?.detail || e?.message || "Could not save the mapping", "error");
      return false;
    } finally {
      setBusy(null);
    }
  };

  const runDryRun = async () => {
    if (!upload) return;
    setBusy("plan");
    try {
      const data = await api.get<PlanResult>(`/import/plan/${upload.job_id}`, { params: { limit: 100 } });
      setPlan(data);
      setStep("review");
    } catch (e: any) {
      toast(e?.data?.detail || e?.message || "Dry run failed", "error");
    } finally {
      setBusy(null);
    }
  };

  // Runs are queued: the request returns at once and the background runner
  // does the work, so a proxy timeout or a restart cannot cut the import in
  // half. The page follows the saved progress until the job finishes.
  const queueThreshold = options?.queue_threshold_rows ?? 1;
  const willQueue = (plan?.rows_total ?? 0) >= queueThreshold;

  const onJobFinished = useCallback((summary: JobSummary) => {
    setQueued(false);
    setResult(summary);
    setStep("done");
    toast(
      `Import finished — ${summary.rows_added ?? 0} added, ${summary.rows_updated ?? 0} updated`,
      "success"
    );
  }, []);

  const runImport = async () => {
    if (!upload) return;
    setStep("running");

    if (willQueue) {
      setQueued(true);
      try {
        await api.post(`/import/queue/${upload.job_id}`);
        toast(
          `${(plan?.rows_total ?? 0).toLocaleString()} rows queued — the import runs in the background`,
          "success"
        );
      } catch (e: any) {
        setQueued(false);
        toast(e?.data?.detail || e?.message || "Could not queue this import", "error");
        setStep("review");
      }
      // Progress is polled while the job is queued and running; the page moves
      // to the results step when the job finishes.
      return;
    }

    // Small files still run inside the request. The page also follows the
    // saved progress, so a dropped request cannot leave it spinning.
    setQueued(false);
    try {
      const summary = await api.post<JobSummary>(`/import/run/${upload.job_id}`, undefined, {
        params: { allow_duplicate_creates: allowDuplicateCreates },
      });
      setResult(summary);
      setStep("done");
      toast(
        `Import finished — ${summary.rows_added ?? 0} added, ${summary.rows_updated ?? 0} updated`,
        "success"
      );
    } catch (e: any) {
      // Keep the page on the progress view: the poller reports the real
      // outcome, and the Resume button re-queues the job if it stopped.
      toast(e?.data?.detail || e?.message || "The import request ended — checking the run", "error");
    }
  };

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-[var(--vbase-slate900)]">Import Center</h1>
          <p className="mt-0.5 text-sm text-[var(--vbase-slate500)]">
            CSV and XLSX imports with mapping, duplicate handling, a dry run and a full audit trail.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => setStep(step === "history" ? "upload" : "history")}
            className="vbase-btn-secondary flex items-center gap-1.5"
          >
            <IconHistory className="h-4 w-4" />
            <span>{step === "history" ? "Back to import" : "History"}</span>
          </button>
          {step !== "upload" && step !== "history" && (
            <button onClick={reset} className="vbase-btn-ghost flex items-center gap-1.5">
              <IconRefreshCcw className="h-4 w-4" />
              <span>Start over</span>
            </button>
          )}
        </div>
      </div>

      {step !== "history" && (
        <ol className="flex flex-wrap items-center gap-1.5">
          {STEPS.map((s, i) => {
            const currentIndex = STEPS.findIndex((x) => x.id === step);
            const state = i < currentIndex ? "done" : i === currentIndex ? "active" : "todo";
            return (
              <li key={s.id} className="flex items-center gap-1.5">
                <span
                  className={`flex items-center gap-2 rounded-md px-3 py-1.5 text-xs font-medium ${
                    state === "active"
                      ? "bg-[var(--vbase-indigo)]/10 text-[var(--vbase-indigo)]"
                      : state === "done"
                      ? "text-[var(--vbase-green)]"
                      : "text-[var(--vbase-slate400)]"
                  }`}
                >
                  {state === "done" ? <IconCheck className="h-3.5 w-3.5" /> : <span>{i + 1}</span>}
                  {s.label}
                </span>
                {i < STEPS.length - 1 && <IconChevronRight className="h-3.5 w-3.5 text-[var(--vbase-slate300)]" />}
              </li>
            );
          })}
        </ol>
      )}

      {step === "upload" && <UploadStep options={options} onUploaded={onUploaded} onHistory={() => setStep("history")} />}

      {step === "preview" && upload && (
        <PreviewStep
          upload={upload}
          preview={preview}
          busy={busy}
          onChooseSheet={chooseSheet}
          onBack={reset}
          onContinue={() => {
            if (!preview) {
              toast("Choose a worksheet first", "error");
              return;
            }
            setStep("mapping");
          }}
        />
      )}

      {step === "mapping" && preview && options && (
        <MappingStep
          preview={preview}
          options={options}
          customFields={customFields}
          mapping={mapping}
          setMapping={setMapping}
          strategy={strategy}
          setStrategy={setStrategy}
          updateMode={updateMode}
          setUpdateMode={setUpdateMode}
          allowDuplicateCreates={allowDuplicateCreates}
          setAllowDuplicateCreates={setAllowDuplicateCreates}
          busy={busy}
          onBack={() => setStep("preview")}
          // Stay on this step, with the button showing progress, until the dry
          // run has a plan. Moving to Review first left the page blank while a
          // big file was being planned.
          onReview={async () => {
            if (await saveMapping(null)) await runDryRun();
          }}
        />
      )}

      {step === "review" && plan && (
        <ReviewStep
          plan={plan}
          strategy={strategy}
          updateMode={updateMode}
          allowDuplicateCreates={allowDuplicateCreates}
          willQueue={willQueue}
          busy={busy}
          onBack={() => setStep("mapping")}
          onRefresh={runDryRun}
          onRun={runImport}
        />
      )}

      {step === "running" && upload && (
        <RunningStep
          jobId={upload.job_id}
          queued={queued}
          onFinished={onJobFinished}
          onBack={() => setStep("review")}
        />
      )}

      {step === "done" && result && <ResultStep job={result} onReset={reset} onHistory={() => setStep("history")} />}

      {step === "history" && <HistoryStep onResume={(job) => { setResult(job); setStep("done"); }} />}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Step 1 — upload
// ---------------------------------------------------------------------------

function UploadStep({
  options,
  onUploaded,
  onHistory,
}: {
  options: ImportOptions | null;
  onUploaded: (res: UploadResult) => void;
  onHistory: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [downloadingTemplate, setDownloadingTemplate] = useState(false);
  const [error, setError] = useState("");

  const maxMb = options ? Math.round(options.max_upload_bytes / (1024 * 1024)) : 50;
  const allowed = options?.allowed_extensions ?? [".csv", ".xlsx", ".xls"];

  const handleFile = async (file: File | undefined) => {
    if (!file) return;
    setError("");
    console.log("Import handleFile", { name: file.name, size: file.size, type: file.type });
    const ext = "." + (file.name.split(".").pop() || "").toLowerCase();
    if (!allowed.includes(ext)) {
      setError(`Unsupported file type ${ext}. Allowed: ${allowed.join(", ")}`);
      return;
    }
    if (file.size > (options?.max_upload_bytes ?? 50 * 1024 * 1024)) {
      setError(`File is larger than ${maxMb}MB`);
      return;
    }
    setUploading(true);
    let usedXhr = false;
    try {
      // Pre-flight: confirm the GET path works on this device/network.
      try {
        const h = await api.get<any>("/health");
        console.log("Import health ok", h);
      } catch (he: any) {
        console.error("Import health failed", { name: he?.name, message: he?.message, status: he?.status });
        setError(`Health check failed: ${he?.message || "?"} [name=${he?.name}, status=${he?.status ?? "?"}]`);
        setUploading(false);
        return;
      }
      const form = new FormData();
      form.append("file", file);
      let res: UploadResult;
      try {
        res = await api.post<UploadResult>("/import/upload", form);
      } catch (fetchErr: any) {
        // Mobile Chrome sometimes fails fetch() with "Failed to fetch"
        // (TypeError, no status) even though the network is up. Fall back
        // to XMLHttpRequest, which uses a different code path in the browser.
        console.warn("Import fetch upload failed, retrying with XHR", {
          name: fetchErr?.name,
          message: fetchErr?.message,
          status: fetchErr?.status,
          online: navigator.onLine,
          visibilityState: document.visibilityState,
          connection: (navigator as any).connection?.effectiveType,
        });
        usedXhr = true;
        res = await xhrUpload(form);
      }
      toast(`${res.filename} uploaded`, "success");
      onUploaded(res);
    } catch (e: any) {
      // Log full details so mobile failures can be diagnosed.
      console.error("Import upload failed", {
        name: e?.name,
        message: e?.message,
        status: e?.status,
        data: e?.data,
        url: (typeof apiBase !== "undefined" ? apiBase : "") + "/import/upload",
        online: navigator.onLine,
        ua: navigator.userAgent,
        visibilityState: document.visibilityState,
        connection: (navigator as any).connection?.effectiveType,
      });
      const detail = e?.data?.detail || e?.message || "Upload failed";
      setError(
        `${detail} [name=${e?.name || "?"}, status=${e?.status ?? "?"}, online=${navigator.onLine}, ua=${navigator.userAgent}, xhr=${usedXhr} ]`
      );
    } finally {
      setUploading(false);
      if (inputRef.current) inputRef.current.value = "";
    }
  };

  const downloadTemplate = async () => {
    if (!options) return;
    setDownloadingTemplate(true);
    try {
      await downloadFile("/import/template", "vbase_import_template.csv");
      toast("Template CSV downloaded", "success");
    } catch (e: any) {
      toast(e?.data?.detail || e?.message || "Could not download the template", "error");
    } finally {
      setDownloadingTemplate(false);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          handleFile(e.dataTransfer.files?.[0]);
        }}
        className={`vbase-card flex flex-col items-center gap-4 p-12 text-center transition-colors ${
          dragging ? "border-[var(--vbase-indigo)] bg-[var(--vbase-indigo)]/5" : ""
        }`}
      >
        <div className="flex h-16 w-16 items-center justify-center rounded-full bg-[var(--vbase-indigo)]/10 text-[var(--vbase-indigo)]">
          {uploading ? <IconLoader2 className="h-8 w-8 animate-spin" /> : <IconUpload className="h-8 w-8" />}
        </div>
        <div>
          <h2 className="text-lg font-semibold text-[var(--vbase-slate800)]">
            {uploading ? "Uploading and validating…" : "Drop a spreadsheet here"}
          </h2>
          <p className="mt-1 text-sm text-[var(--vbase-slate500)]">
            CSV, XLSX and XLS up to {maxMb}MB. The file signature is checked before it is stored.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
        <label
          className={`vbase-btn-primary relative flex items-center gap-2 overflow-hidden ${uploading ? "pointer-events-none opacity-50" : "cursor-pointer"}`}
        >
          <IconFileSpreadsheet className="h-4 w-4" />
          <span>Choose file</span>
          <input
            ref={inputRef}
            type="file"
            className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
            disabled={uploading}
            onClick={() => {
              if (inputRef.current) inputRef.current.value = "";
            }}
            onChange={(e) => handleFile(e.target.files?.[0])}
          />
        </label>
        <button
          disabled={!options || uploading || downloadingTemplate}
          onClick={downloadTemplate}
          className="vbase-btn-secondary flex items-center gap-2"
        >
          <IconDownload className={`h-4 w-4 ${downloadingTemplate ? "animate-spin" : ""}`} />
          <span>{downloadingTemplate ? "Downloading…" : "Download template CSV"}</span>
        </button>
      </div>
      <p className="text-xs uppercase tracking-wider text-[var(--vbase-slate400)]">
        {allowed.join(" · ")}
      </p>
      {error && (
        <p className="flex items-center gap-1.5 text-sm text-[var(--vbase-red)]">
          <IconAlertCircle className="h-4 w-4" />
          {error}
        </p>
      )}
    </div>

      <div className="grid gap-4 md:grid-cols-3">
        <InfoTile
          icon={<IconShieldCheck className="h-4 w-4" />}
          title="Nothing is written yet"
          body="Uploads only store the file. Rows are classified and previewed before any record is created."
        />
        <InfoTile
          icon={<IconWandSparkles className="h-4 w-4" />}
          title="Automatic mapping"
          body="Column headers are matched to V-Base fields automatically — every one stays editable."
        />
        <InfoTile
          icon={<IconLayers className="h-4 w-4" />}
          title="Counted as it goes"
          body="Rows are applied one by one — bad rows are flagged in the error report instead of stopping the run. A live count shows what has been added."
        />
      </div>

      <button onClick={onHistory} className="self-start text-sm font-medium text-[var(--vbase-indigo)] hover:underline">
        View previous imports →
      </button>
    </div>
  );
}

function InfoTile({ icon, title, body }: { icon: React.ReactNode; title: string; body: string }) {
  return (
    <div className="vbase-card p-4">
      <p className="flex items-center gap-2 text-sm font-semibold text-[var(--vbase-slate800)]">
        <span className="text-[var(--vbase-indigo)]">{icon}</span>
        {title}
      </p>
      <p className="mt-1.5 text-xs leading-relaxed text-[var(--vbase-slate500)]">{body}</p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Step 2 — preview & worksheet selection
// ---------------------------------------------------------------------------

function PreviewStep({
  upload,
  preview,
  busy,
  onChooseSheet,
  onBack,
  onContinue,
}: {
  upload: UploadResult;
  preview: PreviewResult | null;
  busy: string | null;
  onChooseSheet: (sheet: string) => void;
  onBack: () => void;
  onContinue: () => void;
}) {
  return (
    <div className="flex flex-col gap-4">
      <div className="vbase-card overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--vbase-border)] px-4 py-3">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-md bg-[var(--vbase-bg-alt)]">
              <IconFileSpreadsheet className="h-4 w-4 text-[var(--vbase-slate500)]" />
            </div>
            <div>
              <p className="font-medium text-[var(--vbase-slate800)]">{upload.filename}</p>
              <p className="text-xs text-[var(--vbase-slate500)]">
                {fmtBytes(upload.file_size_bytes)}
                {preview ? ` · ${preview.total_rows_estimate || preview.row_count} rows · ${preview.columns.length} columns` : ""}
              </p>
            </div>
          </div>

          {upload.sheet_names.length > 1 && (
            <label className="flex items-center gap-2 text-sm">
              <span className="text-[var(--vbase-slate500)]">Worksheet</span>
              <select
                value={preview?.sheet_name ?? upload.default_sheet ?? ""}
                onChange={(e) => onChooseSheet(e.target.value)}
                disabled={busy === "sheet"}
                className="vbase-select w-48"
              >
                {upload.sheet_names.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
              {busy === "sheet" && <IconLoader2 className="h-4 w-4 animate-spin text-[var(--vbase-slate400)]" />}
            </label>
          )}
        </div>

        {!preview ? (
          <div className="flex flex-col items-center gap-2 py-16 text-sm text-[var(--vbase-slate500)]">
            <IconLayers className="h-8 w-8 text-[var(--vbase-slate300)]" />
            Choose a worksheet to preview its rows.
          </div>
        ) : (
          <>
            <div className="max-h-[380px] overflow-auto">
              <table className="vbase-table vbase-table-fluid">
                <thead>
                  <tr>
                    <th className="w-12 text-left">#</th>
                    {preview.columns.map((col) => (
                      <th key={col} className="whitespace-nowrap text-left">
                        {col}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {preview.rows.slice(0, 25).map((row, i) => (
                    <tr key={i}>
                      <td className="text-xs text-[var(--vbase-slate400)]">{i + 1}</td>
                      {preview.columns.map((col) => {
                        const raw = row[col];
                        return (
                          <td key={col} className="max-w-[260px] truncate text-sm text-[var(--vbase-slate700)]">
                            {raw === null || raw === undefined || raw === "" ? (
                              <span className="text-[var(--vbase-slate400)]">—</span>
                            ) : (
                              String(raw)
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="border-t border-[var(--vbase-border)] bg-[var(--vbase-bg-alt)] px-4 py-2 text-xs text-[var(--vbase-slate500)]">
              Showing {Math.min(25, preview.row_count)} of {preview.total_rows_estimate || preview.row_count} rows
              {preview.total_rows_estimate > preview.row_count ? " (preview is capped)" : ""}
            </div>
          </>
        )}
      </div>

      <div className="flex items-center justify-between">
        <button onClick={onBack} className="vbase-btn-ghost flex items-center gap-1.5">
          <IconX className="h-4 w-4" />
          <span>Discard file</span>
        </button>
        <button onClick={onContinue} disabled={!preview} className="vbase-btn-primary flex items-center gap-1.5">
          <span>Continue to mapping</span>
          <IconChevronRight className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Step 3 — mapping, strategy, duplicate handling
// ---------------------------------------------------------------------------

function MappingStep({
  preview,
  options,
  customFields,
  mapping,
  setMapping,
  strategy,
  setStrategy,
  updateMode,
  setUpdateMode,
  allowDuplicateCreates,
  setAllowDuplicateCreates,
  busy,
  onBack,
  onReview,
}: {
  preview: PreviewResult;
  options: ImportOptions;
  customFields: CustomFieldDef[];
  mapping: Record<string, string>;
  setMapping: (m: Record<string, string>) => void;
  strategy: string;
  setStrategy: (s: string) => void;
  updateMode: string;
  setUpdateMode: (m: string) => void;
  allowDuplicateCreates: boolean;
  setAllowDuplicateCreates: (v: boolean) => void;
  busy: string | null;
  onBack: () => void;
  onReview: () => void;
}) {
  const companyFields = options.target_fields.company;
  const contactFields = options.target_fields.contact;

  const sample = (col: string) => {
    for (const row of preview.rows) {
      const v = row[col];
      if (v !== null && v !== undefined && v !== "") return String(v);
    }
    return "";
  };

  const duplicates = useMemo(() => {
    const counts: Record<string, number> = {};
    Object.values(mapping).forEach((v) => {
      if (v) counts[v] = (counts[v] || 0) + 1;
    });
    return Object.entries(counts).filter(([, n]) => n > 1).map(([field]) => field);
  }, [mapping]);

  return (
    <div className="flex flex-col gap-4">
      <div className="vbase-card p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="font-semibold text-[var(--vbase-slate800)]">Column mapping</h3>
            <p className="mt-0.5 text-sm text-[var(--vbase-slate500)]">
              Suggested automatically from the headers. Unmapped columns are ignored — or send any number of
              extra columns to custom fields instead.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => setMapping(preview.suggested_mapping || {})}
              className="vbase-btn-secondary flex items-center gap-1.5"
            >
              <IconWandSparkles className="h-4 w-4" />
              <span>Reset to suggestions</span>
            </button>
            <button
              onClick={() => setMapping(Object.fromEntries(Object.keys(mapping).map((k) => [k, ""])))}
              className="vbase-btn-ghost"
            >
              Clear all
            </button>
          </div>
        </div>

        {duplicates.length > 0 && (
          <p className="mt-3 flex items-center gap-2 rounded-md border border-[var(--vbase-red)]/25 bg-[var(--vbase-red)]/5 px-3 py-2 text-sm text-[var(--vbase-red)]">
            <IconAlertTriangle className="h-4 w-4" />
            {duplicates.map(humanize).join(", ")} is mapped from more than one column.
          </p>
        )}

        <div className="mt-4 max-h-[420px] space-y-2 overflow-auto pr-1">
          {preview.columns.map((col) => (
            <MappingRow
              key={col}
              col={col}
              sample={sample(col)}
              target={mapping[col] || ""}
              companyFields={companyFields}
              contactFields={contactFields}
              customFields={customFields}
              onChange={(value) => setMapping({ ...mapping, [col]: value })}
            />
          ))}
        </div>

        <p className="mt-4 border-t border-[var(--vbase-border)] pt-3 text-sm text-[var(--vbase-slate500)]">
          <strong className="font-medium text-[var(--vbase-slate700)]">
            {Object.values(mapping).filter(Boolean).length}
          </strong>{" "}
          of {preview.columns.length} columns mapped.
        </p>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <div className="vbase-card p-5">
          <h3 className="mb-1 flex items-center gap-2 font-semibold text-[var(--vbase-slate800)]">
            <IconSlidersHorizontalIcon className="h-4 w-4" />
            What should happen to matching rows?
          </h3>
          <p className="mb-4 text-sm text-[var(--vbase-slate500)]">
            Records are matched on email, then name and company, for contacts — and on domain, then website, then name
            for companies.
          </p>
          <div className="space-y-2">
            {options.strategies.map((s) => (
              <label
                key={s.value}
                className={`flex cursor-pointer items-start gap-3 rounded-md border p-3 transition-colors ${
                  strategy === s.value
                    ? "border-[var(--vbase-indigo)] bg-[var(--vbase-indigo)]/5"
                    : "border-[var(--vbase-border)] hover:bg-[var(--vbase-bg-alt)]"
                }`}
              >
                <input
                  type="radio"
                  name="strategy"
                  checked={strategy === s.value}
                  onChange={() => setStrategy(s.value)}
                  className="mt-1"
                />
                <span>
                  <span className="block text-sm font-medium text-[var(--vbase-slate800)]">
                    {humanize(s.value)}
                  </span>
                  <span className="block text-xs text-[var(--vbase-slate500)]">{s.description}</span>
                </span>
              </label>
            ))}
          </div>
        </div>

        <div className="vbase-card p-5">
          <h3 className="mb-1 flex items-center gap-2 font-semibold text-[var(--vbase-slate800)]">
            <IconArrowLeftRight className="h-4 w-4" />
            When updating an existing record
          </h3>
          <p className="mb-4 text-sm text-[var(--vbase-slate500)]">
            This is the guarantee that an import never destroys data you already curated.
          </p>
          <div className="space-y-2">
            {options.update_modes.map((m) => (
              <label
                key={m.value}
                className={`flex cursor-pointer items-start gap-3 rounded-md border p-3 transition-colors ${
                  updateMode === m.value
                    ? "border-[var(--vbase-indigo)] bg-[var(--vbase-indigo)]/5"
                    : "border-[var(--vbase-border)] hover:bg-[var(--vbase-bg-alt)]"
                }`}
              >
                <input
                  type="radio"
                  name="update_mode"
                  checked={updateMode === m.value}
                  onChange={() => setUpdateMode(m.value)}
                  className="mt-1"
                />
                <span>
                  <span className="block text-sm font-medium text-[var(--vbase-slate800)]">
                    {m.value === "fill_empty" ? "Fill blanks only (safe)" : "Overwrite existing values"}
                  </span>
                  <span className="block text-xs text-[var(--vbase-slate500)]">{m.description}</span>
                </span>
              </label>
            ))}
          </div>

          {updateMode === "overwrite" && (
            <p className="mt-3 flex items-start gap-2 rounded-md border border-[var(--vbase-amber)]/30 bg-[var(--vbase-amber)]/5 px-3 py-2 text-xs text-[var(--vbase-slate700)]">
              <IconAlertTriangle className="mt-0.5 h-3.5 w-3.5 flex-shrink-0 text-[var(--vbase-amber)]" />
              Every replaced value is shown in the next step and recorded in the import report and activity log.
            </p>
          )}

          <label className="mt-4 flex items-start gap-3 border-t border-[var(--vbase-border)] pt-4">
            <input
              type="checkbox"
              checked={allowDuplicateCreates}
              onChange={(e) => setAllowDuplicateCreates(e.target.checked)}
              className="mt-0.5"
            />
            <span>
              <span className="block text-sm font-medium text-[var(--vbase-slate800)]">
                Import likely duplicates anyway
              </span>
              <span className="block text-xs text-[var(--vbase-slate500)]">
                Off by default. When on, rows that look like a duplicate are still inserted and flagged for the
                Duplicates page instead of being skipped.
              </span>
            </span>
          </label>
        </div>
      </div>

      <div className="flex items-center justify-between">
        <button onClick={onBack} className="vbase-btn-ghost flex items-center gap-1.5">
          <IconX className="h-4 w-4" />
          <span>Back to preview</span>
        </button>
        <button onClick={onReview} disabled={busy === "mapping" || busy === "plan"} className="vbase-btn-primary flex items-center gap-1.5">
          {busy === "mapping" || busy === "plan" ? (
            <IconLoader2 className="h-4 w-4 animate-spin" />
          ) : (
            <IconWandSparkles className="h-4 w-4" />
          )}
          <span>Preview changes (dry run)</span>
        </button>
      </div>
    </div>
  );
}

function MappingRow({
  col,
  sample,
  target,
  companyFields,
  contactFields,
  customFields,
  onChange,
}: {
  col: string;
  sample: string;
  target: string;
  companyFields: string[];
  contactFields: string[];
  customFields: CustomFieldDef[];
  onChange: (value: string) => void;
}) {
  const customMatch = target.startsWith("custom:") ? target.split(":", 3) : null;
  const customEntity = customMatch && customMatch.length === 3 ? customMatch[1] : null;
  const customName = customMatch && customMatch.length === 3 ? customMatch[2] : "";
  // The select shows the "new custom field" placeholder while a name is being
  // typed; the stored mapping always carries the full custom:entity:name form.
  const selectValue =
    customMatch && (customName === "" || !customFields.some((f) => `custom:${f.entity_type}:${f.name}` === target))
      ? `custom:${customEntity}:`
      : target;
  const contactCustom = customFields.filter((f) => f.entity_type === "contact");
  const companyCustom = customFields.filter((f) => f.entity_type === "company");

  return (
    <div
      className={`flex items-center gap-3 rounded-md border px-3 py-2 ${
        target
          ? "border-[var(--vbase-border)] bg-[var(--vbase-bg)]"
          : "border-dashed border-[var(--vbase-border)] bg-[var(--vbase-bg-alt)]"
      }`}
    >
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium text-[var(--vbase-slate800)]" title={col}>{col}</p>
        <p className="truncate text-xs text-[var(--vbase-slate500)]" title={sample}>
          {sample ? `e.g. ${sample}` : "no sample value"}
        </p>
      </div>
      <IconArrowRight className="h-4 w-4 flex-shrink-0 text-[var(--vbase-slate300)]" />
      <div className="flex w-60 flex-shrink-0 flex-col gap-1.5">
        <select
          value={selectValue}
          onChange={(e) => onChange(e.target.value)}
          aria-label={`Map column ${col}`}
          className={`vbase-select w-full ${target ? "" : "text-[var(--vbase-slate400)]"}`}
        >
          <option value="">— ignore this column —</option>
          <optgroup label="Company">
            {companyFields.map((f) => (
              <option key={`company-${f}`} value={f}>
                Company {humanize(f)}
              </option>
            ))}
          </optgroup>
          <optgroup label="Contact / person">
            {contactFields.map((f) => (
              <option key={`contact-${f}`} value={f}>
                Contact {humanize(f)}
              </option>
            ))}
          </optgroup>
          <optgroup label="Custom fields">
            {contactCustom.map((f) => (
              <option key={`contact-${f.id}`} value={`custom:contact:${f.name}`}>
                {f.name} (contact)
              </option>
            ))}
            {companyCustom.map((f) => (
              <option key={`company-${f.id}`} value={`custom:company:${f.name}`}>
                {f.name} (company)
              </option>
            ))}
            <option value="custom:contact:">＋ New contact field…</option>
            <option value="custom:company:">＋ New company field…</option>
          </optgroup>
        </select>
        {customEntity && selectValue === `custom:${customEntity}:` && (
          <input
            value={customName}
            onChange={(e) => onChange(`custom:${customEntity}:${e.target.value}`)}
            placeholder={`New ${customEntity} field name…`}
            aria-label={`New ${customEntity} field name for column ${col}`}
            className="vbase-input h-8 text-sm"
          />
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Step 4 — dry run review
// ---------------------------------------------------------------------------

function ReviewStep({
  plan,
  strategy,
  updateMode,
  allowDuplicateCreates,
  willQueue,
  busy,
  onBack,
  onRefresh,
  onRun,
}: {
  plan: PlanResult;
  strategy: string;
  updateMode: string;
  allowDuplicateCreates: boolean;
  willQueue: boolean;
  busy: string | null;
  onBack: () => void;
  onRefresh: () => void;
  onRun: () => void;
}) {
  const [filter, setFilter] = useState<PlanAction | "all">("all");

  const items = plan.items.filter((i) => filter === "all" || i.action === filter);
  const willWrite = (plan.counts.added || 0) + (plan.counts.updated || 0);
  const overwrites = plan.items.reduce(
    (sum, item) =>
      sum + Object.values(item.changes || {}).filter((c) => c.action === "overwrite").length,
    0
  );

  return (
    <div className="flex flex-col gap-4">
      <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <PlanStat label="Rows" value={plan.rows_total} />
        <PlanStat label="Add" value={plan.counts.added || 0} tone="green" />
        <PlanStat label="Update" value={plan.counts.updated || 0} tone="indigo" />
        <PlanStat label="No change" value={plan.counts.unchanged || 0} />
        <PlanStat label="Skip" value={plan.counts.skipped || 0} tone="amber" />
        <PlanStat label="Invalid" value={plan.counts.invalid || 0} tone="red" />
      </div>

      <div className="vbase-card p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="flex items-start gap-2 text-sm text-[var(--vbase-slate600)]">
            <IconInfo className="mt-0.5 h-4 w-4 flex-shrink-0 text-[var(--vbase-slate400)]" />
            <span>
              Dry run against the live database — <strong>nothing has been written</strong>. Strategy{" "}
              <code className="rounded bg-[var(--vbase-bg-alt)] px-1 font-mono text-xs">{strategy}</code>, update mode{" "}
              <code className="rounded bg-[var(--vbase-bg-alt)] px-1 font-mono text-xs">{updateMode}</code>
              {overwrites > 0 && (
                <>
                  . <strong className="text-[var(--vbase-amber)]">{overwrites}</strong> existing value
                  {overwrites === 1 ? "" : "s"} would be overwritten.
                </>
              )}
              {allowDuplicateCreates && " Duplicate insertion is enabled for this run."}
            </span>
          </p>
          <div className="flex items-center gap-2">
            <select
              value={filter}
              onChange={(e) => setFilter(e.target.value as PlanAction | "all")}
              className="vbase-select w-40"
            >
              <option value="all">All actions</option>
              <option value="added">Add</option>
              <option value="updated">Update</option>
              <option value="unchanged">No change</option>
              <option value="skipped">Skip</option>
              <option value="invalid">Invalid</option>
            </select>
            <button onClick={onRefresh} className="vbase-btn-secondary flex items-center gap-1.5">
              <IconRefreshCcw className="h-4 w-4" />
              <span>Re-run</span>
            </button>
          </div>
        </div>
      </div>

      <div className="vbase-card overflow-hidden">
        <div className="border-b border-[var(--vbase-border)] px-4 py-3">
          <h3 className="font-semibold text-[var(--vbase-slate800)]">
            Row-by-row plan ({items.length}
            {plan.truncated ? ` of first ${plan.previewed}` : ""})
          </h3>
        </div>
        <div className="divide-y divide-[var(--vbase-border)]">
          {items.map((item) => {
            const changes = Object.values(item.changes || {});
            const style = ACTION_STYLE[item.action] || ACTION_STYLE.unchanged;
            return (
              <div key={item.row_index} className="px-4 py-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-xs text-[var(--vbase-slate400)]">row {item.row_index + 1}</span>
                  <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${style.className}`}>
                    {style.label}
                  </span>
                  {item.entity && (
                    <span className="rounded-full bg-[var(--vbase-bg-alt)] px-2 py-0.5 text-xs text-[var(--vbase-slate600)]">
                      {item.entity}
                    </span>
                  )}
                  {item.duplicate_of && (
                    <span className="text-xs text-[var(--vbase-slate500)]">
                      matches existing #{item.duplicate_of}
                    </span>
                  )}
                  {item.reason && <span className="text-xs text-[var(--vbase-slate500)]">{item.reason}</span>}
                </div>

                {changes.length > 0 && (
                  <div className="mt-2 space-y-1">
                    {changes.map((c) => (
                      <div
                        key={c.field}
                        className="flex flex-wrap items-center gap-2 rounded-md bg-[var(--vbase-bg-alt)] px-2.5 py-1.5 text-xs"
                      >
                        <span className="font-medium text-[var(--vbase-slate700)]">{humanize(c.field)}</span>
                        <span className="text-[var(--vbase-slate400)] line-through">{fmtValue(c.from)}</span>
                        <IconChevronRight className="h-3 w-3 text-[var(--vbase-slate400)]" />
                        <span className="font-medium text-[var(--vbase-slate900)]">{fmtValue(c.to)}</span>
                        <span
                          className={`ml-auto rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${
                            c.action === "overwrite"
                              ? "bg-[var(--vbase-amber)]/15 text-[var(--vbase-amber)]"
                              : "bg-[var(--vbase-green)]/10 text-[var(--vbase-green)]"
                          }`}
                        >
                          {c.action === "overwrite" ? "overwrite" : "fill blank"}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
          {!items.length && (
            <p className="px-4 py-10 text-center text-sm text-[var(--vbase-slate500)]">
              No rows match this filter.
            </p>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <button onClick={onBack} className="vbase-btn-ghost flex items-center gap-1.5">
          <IconX className="h-4 w-4" />
          <span>Adjust mapping</span>
        </button>
        <div className="flex items-center gap-3">
          <span className="text-sm text-[var(--vbase-slate500)]">
            {willWrite} record{willWrite === 1 ? "" : "s"} will be written
            {willQueue && (
              <>
                {" "}
                <span className="text-[var(--vbase-slate400)]">
                  · {plan.rows_total.toLocaleString()} rows run in the background
                </span>
              </>
            )}
          </span>
          <button
            onClick={onRun}
            disabled={busy === "run" || willWrite === 0}
            className="vbase-btn-primary flex items-center gap-1.5"
            title={
              willQueue
                ? "Hand this file to the background worker and keep the page open for progress"
                : undefined
            }
          >
            {busy === "run" ? <IconLoader2 className="h-4 w-4 animate-spin" /> : <IconCheck className="h-4 w-4" />}
            <span>{willQueue ? "Queue import" : "Run import"}</span>
          </button>
        </div>
      </div>
    </div>
  );
}

function PlanStat({ label, value, tone }: { label: string; value: number; tone?: "green" | "indigo" | "amber" | "red" }) {
  const color =
    tone === "green"
      ? "text-[var(--vbase-green)]"
      : tone === "indigo"
      ? "text-[var(--vbase-indigo)]"
      : tone === "amber"
      ? "text-[var(--vbase-amber)]"
      : tone === "red"
      ? "text-[var(--vbase-red)]"
      : "text-[var(--vbase-slate900)]";
  return (
    <div className="vbase-card px-4 py-3">
      <p className="text-xs uppercase tracking-wider text-[var(--vbase-slate500)]">{label}</p>
      <p className={`mt-1 text-xl font-semibold ${color}`}>{value}</p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Step 5 — running with live progress
// ---------------------------------------------------------------------------

// A job is finished only at these end statuses. Every other status — including
// the pre-run ones such as "mapped" that the page can read in the moment
// between opening the step and the queue starting the run — keeps polling.
const FINISHED_IMPORT_STATUSES = ["completed", "failed", "undone"];

function RunningStep({
  jobId,
  queued,
  onFinished,
  onBack,
}: {
  jobId: number;
  queued: boolean;
  onFinished?: (job: JobSummary) => void;
  onBack?: () => void;
}) {
  const [progress, setProgress] = useState<ProgressResult | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [rate, setRate] = useState(0);
  const [stalled, setStalled] = useState(false);
  const [resuming, setResuming] = useState(false);
  // Timestamps of recent row counts, so the time left comes from how fast this
  // run is really going instead of a fixed guess.
  const samples = useRef<{ t: number; rows: number }[]>([]);
  const lastRows = useRef(0);
  const lastChange = useRef(Date.now());

  useEffect(() => {
    const startedAt = Date.now();
    lastChange.current = startedAt;
    const timer = window.setInterval(() => setElapsed(Math.round((Date.now() - startedAt) / 1000)), 1000);
    let cancelled = false;

    const poll = async () => {
      while (!cancelled) {
        try {
          const data = await api.get<ProgressResult>(`/import/progress/${jobId}`);
          if (cancelled) return;
          setProgress(data);
          const now = Date.now();
          const rows = data.rows_processed ?? 0;
          if (rows !== lastRows.current) {
            lastRows.current = rows;
            lastChange.current = now;
            setStalled(false);
          }
          if (rows > 0) {
            samples.current = [...samples.current, { t: now, rows }].slice(-20);
            const first = samples.current[0];
            const seconds = (now - first.t) / 1000;
            if (seconds >= 3) setRate(Math.max((rows - first.rows) / seconds, 0));
          }
          if (data.status && FINISHED_IMPORT_STATUSES.includes(data.status)) {
            // The job finishes in the background, not in the request that
            // started it, so the page loads the final counters itself.
            if (onFinished) {
              const summary = await api.get<JobSummary>(`/import/${jobId}`).catch(() => null);
              if (summary && !cancelled) onFinished(summary);
            }
            return;
          }
        } catch {
          /* transient — keep polling while a batch commits */
        }
        await new Promise((r) => window.setTimeout(r, 700));
      }
    };
    poll();

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [jobId, onFinished]);

  // A run that saved nothing for 90 seconds is reported, so the page never
  // waits forever without saying so.
  useEffect(() => {
    const check = window.setInterval(() => {
      setStalled((Date.now() - lastChange.current) / 1000 > 90);
    }, 5000);
    return () => window.clearInterval(check);
  }, []);

  const resume = async () => {
    setResuming(true);
    try {
      const res = await api.post<{ queued: boolean; message: string }>(`/import/queue/${jobId}`);
      toast(res?.message || "Import queued again", "success");
      lastChange.current = Date.now();
      setStalled(false);
    } catch (e: any) {
      toast(e?.data?.detail || e?.message || "Could not restart this import", "error");
    } finally {
      setResuming(false);
    }
  };

  const percent = progress?.percent ?? 0;
  const total = progress?.rows_total ?? 0;
  const done = progress?.rows_processed ?? 0;
  const stillWaiting = !progress || progress.status === "queued" || (done === 0 && !!progress);
  const measuredLeft = rate > 0 && total > done ? Math.round((total - done) / rate) : null;
  const left = measuredLeft ?? (typeof progress?.eta_seconds === "number" ? Math.round(progress.eta_seconds) : null);

  return (
    <div className="vbase-card flex flex-col items-center gap-4 p-12 text-center">
      <div className="flex h-14 w-14 items-center justify-center rounded-full bg-[var(--vbase-indigo)]/10 text-[var(--vbase-indigo)]">
        <IconLoader2 className="h-7 w-7 animate-spin" />
      </div>
      <div>
        <h2 className="text-lg font-semibold text-[var(--vbase-slate800)]">
          {stillWaiting ? "Reading the file and preparing rows" : "Importing rows"}
        </h2>
        <p className="mt-1 text-sm text-[var(--vbase-slate500)]">
          {queued
            ? "The import runs in the background and saves each batch, so leaving this page does not stop it. Progress is saved — open History to come back to it."
            : "Rows are applied in batches. Bad rows are flagged in the error report instead of stopping the run."}
        </p>
      </div>

      <p className="text-3xl font-semibold text-[var(--vbase-indigo)] tabular-nums">
        {(progress?.by_status?.added ?? 0).toLocaleString()}
        <span className="ml-2 text-sm font-normal text-[var(--vbase-slate500)]">added so far</span>
      </p>

      <div className="w-full max-w-lg">
        <div className="h-2 w-full overflow-hidden rounded-full bg-[var(--vbase-bg-alt)]">
          <div
            className="h-full rounded-full bg-[var(--vbase-indigo)] transition-all duration-300"
            style={{ width: `${Math.max(percent, 4)}%` }}
          />
        </div>
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--vbase-slate500)]">
          <span>
            {progress && !stillWaiting
              ? `${done.toLocaleString()} of ${total.toLocaleString()} rows (${percent}%)`
              : progress
              ? "no row saved yet"
              : "waiting for the first progress report…"}
          </span>
          <span>{fmtDuration(elapsed)} elapsed</span>
        </div>
        <p className="mt-1 text-sm font-medium text-[var(--vbase-slate700)]">
          {left !== null
            ? left <= 2
              ? "Almost done…"
              : `About ${fmtDuration(left)} remaining`
            : stillWaiting
            ? "Time remaining is shown once the first batch is saved."
            : "Estimating time remaining…"}
        </p>
      </div>

      {progress && Object.keys(progress.by_status || {}).length > 0 && (
        <div className="flex flex-wrap justify-center gap-2">
          {Object.entries(progress.by_status).map(([status, count]) => (
            <span key={status} className="rounded-full bg-[var(--vbase-bg-alt)] px-2.5 py-1 text-xs text-[var(--vbase-slate600)]">
              {status}: {count}
            </span>
          ))}
        </div>
      )}

      {stalled && (
        <div className="flex w-full max-w-lg flex-col items-center gap-2 rounded-md border border-[var(--vbase-amber)]/30 bg-[var(--vbase-amber)]/5 px-3 py-2 text-xs text-[var(--vbase-slate700)]">
          <p className="flex items-start gap-2 text-left">
            <IconAlertTriangle className="mt-0.5 h-3.5 w-3.5 flex-shrink-0 text-[var(--vbase-amber)]" />
            No row has been saved for a while. Rows already saved are kept. Start the rest again — records
            already imported are matched, so nothing is added twice.
          </p>
          <div className="flex items-center gap-2">
            <button onClick={resume} disabled={resuming} className="vbase-btn-secondary flex items-center gap-1.5">
              {resuming ? <IconLoader2 className="h-4 w-4 animate-spin" /> : <IconRefreshCcw className="h-4 w-4" />}
              <span>Resume import</span>
            </button>
            {onBack && (
              <button onClick={onBack} className="vbase-btn-ghost">
                Back to review
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Step 6 — results
// ---------------------------------------------------------------------------

function ResultStep({
  job,
  onReset,
  onHistory,
}: {
  job: JobSummary;
  onReset: () => void;
  onHistory: () => void;
}) {
  const [detail, setDetail] = useState<JobSummary | null>(job);
  const [errors, setErrors] = useState<{ count: number; data: any[] } | null>(null);
  const [loadingErrors, setLoadingErrors] = useState(false);
  const [showErrors, setShowErrors] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [undoing, setUndoing] = useState(false);

  useEffect(() => {
    api
      .get<JobSummary>(`/import/${job.id}`)
      .then((d) => setDetail({ ...job, ...d }))
      .catch(() => {});
  }, [job]);

  const loadErrors = async () => {
    setLoadingErrors(true);
    try {
      const data = await api.get<{ count: number; data: any[] }>(`/import/errors/${job.id}`);
      setErrors(data);
      setShowErrors(true);
    } catch (e: any) {
      toast(e?.data?.detail || e?.message || "Could not load the error report", "error");
    } finally {
      setLoadingErrors(false);
    }
  };

  const downloadReport = async (extension: "csv" | "xlsx") => {
    setDownloading(true);
    try {
      await downloadFile(`/import/download/${job.id}?extension=${extension}`, `vbase-import-${job.id}.${extension}`);
      toast(`Report downloaded as .${extension}`, "success");
    } catch (e: any) {
      const message = e instanceof ApiError ? e.message : e?.message || "Download failed";
      toast(message, "error");
    } finally {
      setDownloading(false);
    }
  };

  const undoImport = async () => {
    if (!window.confirm("Undo this import? Created records will be deleted and updated fields reverted.")) return;
    setUndoing(true);
    try {
      const summary = await api.post<JobSummary>(`/import/${job.id}/undo`);
      setDetail({ ...detail, ...summary });
      toast("Import undone", "success");
    } catch (e: any) {
      toast(e?.data?.detail || e?.message || "Could not undo this import", "error");
    } finally {
      setUndoing(false);
    }
  };

  const failed = job.status !== "completed";
  const counters = [
    { label: "Rows processed", value: detail?.rows_processed ?? job.rows_processed ?? 0 },
    { label: "Added", value: detail?.rows_added ?? 0, tone: "green" as const },
    { label: "Updated", value: detail?.rows_updated ?? 0, tone: "indigo" as const },
    { label: "Unchanged", value: detail?.rows_unchanged ?? 0 },
    { label: "Duplicates", value: detail?.rows_duplicate ?? 0, tone: "amber" as const },
    { label: "Skipped", value: detail?.rows_skipped ?? 0, tone: "amber" as const },
    { label: "Invalid", value: detail?.rows_invalid ?? 0, tone: "red" as const },
  ];

  return (
    <div className="flex flex-col gap-4">
      <div className="vbase-card p-6">
        <div className="flex items-start gap-3">
          <div
            className={`flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-full ${
              failed ? "bg-[var(--vbase-red)]/10 text-[var(--vbase-red)]" : "bg-[var(--vbase-green)]/10 text-[var(--vbase-green)]"
            }`}
          >
            {failed ? <IconAlertCircle className="h-5 w-5" /> : <IconCheck className="h-5 w-5" />}
          </div>
          <div className="min-w-0 flex-1">
            <h2 className="font-semibold text-[var(--vbase-slate800)]">
              {failed ? "Import did not complete" : "Import complete"}
            </h2>
            <p className="mt-0.5 text-sm text-[var(--vbase-slate500)]">
              {job.filename} · status <code className="font-mono text-xs">{job.status}</code>
              {job.strategy ? (
                <>
                  {" "}
                  · strategy <code className="font-mono text-xs">{job.strategy}</code>
                </>
              ) : null}
              {job.update_mode ? (
                <>
                  {" "}
                  · updates <code className="font-mono text-xs">{job.update_mode}</code>
                </>
              ) : null}
            </p>
            {job.error_summary && (
              <p className="mt-2 rounded-md border border-[var(--vbase-amber)]/30 bg-[var(--vbase-amber)]/5 px-3 py-2 text-xs text-[var(--vbase-slate700)]">
                {job.error_summary}
              </p>
            )}
          </div>
        </div>

        <div className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {counters.map((c) => (
            <PlanStat key={c.label} label={c.label} value={c.value} tone={c.tone} />
          ))}
        </div>

        <div className="mt-5 flex flex-wrap items-center gap-2 border-t border-[var(--vbase-border)] pt-4">
          <button onClick={() => downloadReport("csv")} disabled={downloading} className="vbase-btn-secondary flex items-center gap-1.5">
            {downloading ? <IconLoader2 className="h-4 w-4 animate-spin" /> : <IconDownload className="h-4 w-4" />}
            <span>Row report (CSV)</span>
          </button>
          <button onClick={() => downloadReport("xlsx")} disabled={downloading} className="vbase-btn-secondary flex items-center gap-1.5">
            <IconTable2Icon className="h-4 w-4" />
            <span>Row report (XLSX)</span>
          </button>
          {(detail?.rows_invalid || detail?.rows_skipped || detail?.rows_duplicate) ? (
            <button onClick={loadErrors} disabled={loadingErrors} className="vbase-btn-secondary flex items-center gap-1.5">
              {loadingErrors ? <IconLoader2 className="h-4 w-4 animate-spin" /> : <IconAlertTriangle className="h-4 w-4" />}
              <span>Error report</span>
            </button>
          ) : null}
          {/* On a phone the three buttons do not fit side by side, so they take
              their own line and wrap instead of running off the right edge. */}
          <div className="flex w-full flex-wrap items-center gap-2 sm:ml-auto sm:w-auto">
            {job.status !== "undone" && (detail?.undone_at ?? null) === null && (
              <button onClick={undoImport} disabled={undoing} className="vbase-btn-secondary flex items-center gap-1.5">
                {undoing ? <IconLoader2 className="h-4 w-4 animate-spin" /> : <IconRefreshCcw className="h-4 w-4" />}
                <span>Undo import</span>
              </button>
            )}
            <button onClick={onHistory} className="vbase-btn-ghost flex items-center gap-1.5">
              <IconHistory className="h-4 w-4" />
              <span>History</span>
            </button>
            <button onClick={onReset} className="vbase-btn-primary flex items-center gap-1.5">
              <IconPlus className="h-4 w-4" />
              <span>Import another file</span>
            </button>
          </div>
        </div>
      </div>

      {showErrors && errors && (
        <div className="vbase-card overflow-hidden">
          <div className="flex items-center justify-between border-b border-[var(--vbase-border)] px-4 py-3">
            <h3 className="font-semibold text-[var(--vbase-slate800)]">Skipped and invalid rows ({errors.count})</h3>
            <div className="flex items-center gap-2">
              <button
                onClick={() => downloadCsv(errors.data, `vbase-import-${job.id}-errors.csv`)}
                className="vbase-btn-secondary flex items-center gap-1.5"
              >
                <IconDownload className="h-4 w-4" />
                <span>Download CSV</span>
              </button>
              <button onClick={() => setShowErrors(false)} className="vbase-btn-ghost">
                Hide
              </button>
            </div>
          </div>
          <div className="max-h-[360px] overflow-auto">
            <table className="vbase-table vbase-table-fluid">
              <thead>
                <tr>
                  <th>Row</th>
                  <th>Severity</th>
                  <th>Field</th>
                  <th className="hidden md:table-cell">Raw value</th>
                  <th>Message</th>
                </tr>
              </thead>
              <tbody>
                {errors.data.slice(0, 200).map((e, i) => (
                  <tr key={i}>
                    <td className="font-mono text-xs text-[var(--vbase-slate500)]">{(e.row_index ?? 0) + 1}</td>
                    <td>
                      <span
                        className={`rounded-full px-2 py-0.5 text-xs font-medium ${
                          e.severity === "error"
                            ? "bg-[var(--vbase-red)]/10 text-[var(--vbase-red)]"
                            : "bg-[var(--vbase-amber)]/10 text-[var(--vbase-amber)]"
                        }`}
                      >
                        {e.severity}
                      </span>
                    </td>
                    <td className="text-[var(--vbase-slate600)]">{e.field || "—"}</td>
                    <td className="hidden max-w-[220px] truncate text-[var(--vbase-slate500)] md:table-cell">{e.raw_value || "—"}</td>
                    <td className="text-[var(--vbase-slate700)]">{e.message}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// History
// ---------------------------------------------------------------------------

function HistoryStep({ onResume }: { onResume: (job: JobSummary) => void }) {
  const [jobs, setJobs] = useState<JobSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const data = await api.get<{ jobs: JobSummary[]; total: number }>("/import/history", {
        params: { page, page_size: 20 },
      });
      setJobs(data.jobs || []);
      setTotal(data.total || 0);
    } catch (e: any) {
      setError(e?.data?.detail || e?.message || "Could not load import history");
    } finally {
      setLoading(false);
    }
  }, [page]);

  useEffect(() => {
    load();
  }, [load]);   const pages = Math.max(1, Math.ceil(total / 20));

   const deleteJob = async (job: JobSummary) => {
     setJobs((prev) => prev.filter((j) => j.id !== job.id));
     setTotal((prev) => Math.max(0, prev - 1));
     try {
       await api.delete(`/import/${job.id}`);
       toast(`"${job.filename}" deleted`, "success");
     } catch (e: any) {
       setJobs((prev) => prev.concat(job));
       setTotal((prev) => prev + 1);
       const msg =
         e?.response?.status === 409
           ? e?.data?.detail || e?.message || "That import is still running"
           : e?.data?.detail || e?.message || "Could not delete that import";
       toast(msg, "error");
     }
   };

  return (
    <div className="vbase-card overflow-hidden">
      <div className="flex items-center justify-between border-b border-[var(--vbase-border)] px-4 py-3">
        <h3 className="font-semibold text-[var(--vbase-slate800)]">Import history ({total})</h3>
        <button onClick={load} className="vbase-btn-ghost flex items-center gap-1.5">
          <IconRefreshCcw className="h-4 w-4" />
          <span>Refresh</span>
        </button>
      </div>

      {loading ? (
        <div className="flex flex-col items-center gap-2 py-16 text-sm text-[var(--vbase-slate500)]">
          <IconLoader2 className="h-6 w-6 animate-spin text-[var(--vbase-indigo)]" />
          Loading imports…
        </div>
      ) : error ? (
        <div className="flex flex-col items-center gap-2 py-16 text-sm text-[var(--vbase-red)]">
          <IconAlertCircle className="h-6 w-6" />
          {error}
        </div>
      ) : jobs.length ? (
        <div className="overflow-x-auto">
          <table className="vbase-table vbase-table-fluid">
            <thead>
              <tr>
                <th>File</th>
                <th>Started</th>
                <th className="hidden md:table-cell">Status</th>
                <th className="hidden md:table-cell">Strategy</th>
                <th className="text-right">Rows</th>
                <th className="hidden text-right md:table-cell">Added</th>
                <th className="hidden text-right md:table-cell">Updated</th>
                <th className="hidden text-right md:table-cell">Skipped</th>
                <th className="hidden text-right md:table-cell">Invalid</th>
                <th className="text-right">Action</th>
              </tr>
            </thead>
            <tbody>
              {jobs.map((j) => (
                <tr key={j.id}>
                  <td>
                    <div className="flex items-center gap-2">
                      <IconFileSpreadsheet className="h-4 w-4 flex-shrink-0 text-[var(--vbase-slate500)]" />
                      <span className="break-all font-medium text-[var(--vbase-slate800)]">{j.filename}</span>
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-medium md:hidden ${
                          j.status === "completed"
                            ? "bg-[var(--vbase-green)]/10 text-[var(--vbase-green)]"
                            : j.status === "running"
                            ? "bg-[var(--vbase-indigo)]/10 text-[var(--vbase-indigo)]"
                            : "bg-[var(--vbase-bg-alt)] text-[var(--vbase-slate500)]"
                        }`}
                      >
                        {j.status}
                      </span>
                    </div>
                  </td>
                  <td className="text-[var(--vbase-slate500)]">
                    {j.created_at ? new Date(j.created_at).toLocaleString() : "—"}
                  </td>
                  <td className="hidden md:table-cell">
                    <span
                      className={`rounded-full px-2 py-0.5 text-xs font-medium ${
                        j.status === "completed"
                          ? "bg-[var(--vbase-green)]/10 text-[var(--vbase-green)]"
                          : j.status === "running"
                          ? "bg-[var(--vbase-indigo)]/10 text-[var(--vbase-indigo)]"
                          : "bg-[var(--vbase-bg-alt)] text-[var(--vbase-slate500)]"
                      }`}
                    >
                      {j.status}
                    </span>
                  </td>
                  <td className="hidden text-xs text-[var(--vbase-slate500)] md:table-cell">{j.strategy || "—"}</td>
                  <td className="text-right">{j.rows_total ?? 0}</td>
                  <td className="hidden text-right text-[var(--vbase-green)] md:table-cell">{j.rows_added ?? 0}</td>
                  <td className="hidden text-right text-[var(--vbase-indigo)] md:table-cell">{j.rows_updated ?? 0}</td>
                  <td className="hidden text-right md:table-cell">{j.rows_skipped ?? 0}</td>
                  <td className="hidden text-right md:table-cell">{j.rows_invalid ?? 0}</td>                   <td>
                     <div className="flex flex-col items-end gap-1.5 sm:flex-row sm:flex-wrap sm:items-center">
                       <button onClick={() => onResume(j)} className="vbase-btn-ghost whitespace-normal text-xs">
                         Details
                       </button>
                       {j.status !== "running" && j.status !== "pending" && (
                         <button
                           onClick={() => deleteJob(j)}
                           className="vbase-btn-ghost whitespace-normal text-xs text-[var(--vbase-red)] hover:bg-[var(--vbase-red)]/5"
                         >
                           Delete
                         </button>
                       )}
                     </div>
                    </td>
                  </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="flex flex-col items-center gap-2 py-16 text-center text-sm text-[var(--vbase-slate500)]">
          <IconHistory className="h-8 w-8 text-[var(--vbase-slate300)]" />
          No imports yet.
        </div>
      )}

      {pages > 1 && (
        <div className="flex items-center justify-between border-t border-[var(--vbase-border)] px-4 py-3 text-sm">
          <span className="text-[var(--vbase-slate500)]">
            Page {page} of {pages}
          </span>
          <div className="flex items-center gap-2">
            <button onClick={() => setPage((p) => Math.max(1, p - 1))} disabled={page === 1} className="vbase-btn-secondary">
              Previous
            </button>
            <button onClick={() => setPage((p) => Math.min(pages, p + 1))} disabled={page === pages} className="vbase-btn-secondary">
              Next
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
