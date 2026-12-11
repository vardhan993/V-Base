import { useRef, useState } from "react";
import { Link } from "react-router-dom";
import { IconArrowLeft, IconDownload, IconLoader2, IconUpload } from "@/lib/icons";
import { api, downloadFile, normalizeError } from "@/lib/api";
import { toast } from "@/lib/store";
import { usePipelines } from "@/lib/use-pipelines";
import { toInt } from "@/lib/utils";

const ACCEPTED_EXTENSIONS = [".csv", ".xlsx", ".xls"];

interface ImportItem {
  row: number;
  status: "valid" | "created" | "invalid";
  reason?: string | null;
  opportunity_id?: number | null;
}

interface ImportResult {
  dry_run: boolean;
  filename?: string | null;
  pipeline: { id: number; name: string };
  rows_total: number;
  created: number;
  valid: number;
  invalid: number;
  items: ImportItem[];
  truncated: boolean;
  recognised_columns: string[];
  ignored_columns: string[];
  note: string;
}

export function OpportunityImportPage() {
  const fileRef = useRef<HTMLInputElement>(null);
  const { pipelines, pipelineId, setPipelineId } = usePipelines();
  const [file, setFile] = useState<File | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [busy, setBusy] = useState<"preview" | "commit" | null>(null);

  const upload = async (dryRun: boolean) => {
    if (!file) {
      toast("Choose a CSV or Excel file first", "error");
      return;
    }
    setBusy(dryRun ? "preview" : "commit");
    try {
      const form = new FormData();
      form.append("file", file);
      form.append("dry_run", dryRun ? "true" : "false");
      if (pipelineId !== null) form.append("pipeline_id", String(pipelineId));
      const response = await api.post<ImportResult>("/import/opportunities", form);
      setResult(response);
      toast(
        dryRun
          ? `Preview: ${response.valid} valid, ${response.invalid} invalid`
          : `Imported ${response.created} deal(s)`,
        "success",
      );
    } catch (err) {
      toast(normalizeError(err), "error");
    } finally {
      setBusy(null);
    }
  };

  const choose = (next: File | null) => {
    // The server rejects other types too; catch it here so a drag-and-drop
    // mistake is a toast instead of a failed upload round trip.
    if (next && !ACCEPTED_EXTENSIONS.some((ext) => next.name.toLowerCase().endsWith(ext))) {
      toast("Choose a .csv, .xlsx or .xls file", "error");
      return;
    }
    setFile(next);
    setResult(null);
  };

  return (
    <div className="flex flex-col gap-4">
      <div>
        <Link to="/crm/opportunities" className="mb-1 inline-flex items-center gap-1 text-xs text-[var(--vbase-slate500)] hover:text-[var(--vbase-indigo)]">
          <IconArrowLeft className="h-3.5 w-3.5" /> Back to deals
        </Link>
        <h1 className="text-xl font-semibold text-[var(--vbase-slate900)]">Import deals</h1>
        <p className="mt-0.5 text-sm text-[var(--vbase-slate500)]">
          Upload a CSV or Excel file. A preview validates every row without writing; only the commit step creates deals.
        </p>
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <section className="vbase-card p-4 lg:col-span-2">
          <div
            onDragOver={(event) => event.preventDefault()}
            onDrop={(event) => {
              event.preventDefault();
              const dropped = event.dataTransfer.files?.[0];
              if (dropped) choose(dropped);
            }}
            className="flex flex-col items-center justify-center rounded-lg border border-dashed border-[var(--vbase-border)] px-4 py-8 text-center"
          >
            <IconUpload className="h-7 w-7 text-[var(--vbase-slate400)]" />
            <p className="mt-2 text-sm text-[var(--vbase-slate600)]">
              {file ? file.name : "Drop a .csv or .xlsx file here"}
            </p>
            <input
              ref={fileRef}
              type="file"
              accept={ACCEPTED_EXTENSIONS.join(",")}
              className="sr-only"
              onChange={(event) => {
                choose(event.target.files?.[0] ?? null);
                // Clearing the value lets the same file be picked again after it is corrected on disk.
                event.target.value = "";
              }}
            />
            <button onClick={() => fileRef.current?.click()} className="vbase-btn-secondary mt-3 text-xs">
              Choose file
            </button>
          </div>

          <div className="mt-4 flex flex-wrap items-end gap-3">
            <label className="flex flex-col gap-1 text-xs text-[var(--vbase-slate500)]">
              Pipeline
              <select
                value={pipelineId ?? ""}
                onChange={(event) => {
                  const next = toInt(event.target.value);
                  if (next !== null) setPipelineId(next);
                }}
                disabled={pipelines.length === 0}
                className="vbase-select"
              >
                {pipelines.map((pipeline) => <option key={pipeline.id} value={pipeline.id}>{pipeline.name}</option>)}
              </select>
            </label>
            <button onClick={() => upload(true)} disabled={!file || busy !== null} className="vbase-btn-secondary">
              {busy === "preview" ? "Checking…" : "Preview"}
            </button>
            <button onClick={() => upload(false)} disabled={!file || busy !== null || !result?.dry_run || result.invalid === result.rows_total} className="vbase-btn-primary">
              {busy === "commit" ? "Importing…" : "Import valid rows"}
            </button>
          </div>
          <p className="mt-2 text-[11px] text-[var(--vbase-slate400)]">
            Rows are rejected — not silently skipped — when an account, stage or owner email is unknown, an amount is
            negative, or a date cannot be parsed. The commit re-validates against the same rules before writing.
          </p>
        </section>

        <section className="vbase-card h-fit p-4">
          <h2 className="text-sm font-semibold">Column reference</h2>
          <p className="mt-1 text-xs text-[var(--vbase-slate500)]">Header names are matched case-insensitively; common aliases are accepted.</p>
          <dl className="mt-2 space-y-1 text-xs">
            {[
              ["name", "required · deal name"],
              ["account", "must match an existing account"],
              ["stage", "stage in the chosen pipeline (default: first)"],
              ["amount", "number, ≥ 0"],
              ["currency", "3-letter code, defaults to INR"],
              ["probability", "0–100, defaults to the stage's"],
              ["expected_close_date", "any parseable date"],
              ["owner_email", "must belong to a workspace user"],
              ["lead_source / next_action / notes", "free text"],
            ].map(([field, note]) => (
              <div key={field}>
                <dt className="font-mono text-[11px] text-[var(--vbase-slate700)]">{field}</dt>
                <dd className="text-[var(--vbase-slate500)]">{note}</dd>
              </div>
            ))}
          </dl>
          <button
            onClick={() => downloadFile("/import/opportunities/template", "vbase-opportunities-template.csv").catch((err) => toast(normalizeError(err), "error"))}
            className="vbase-btn-ghost mt-3 flex items-center gap-1.5 text-xs"
          >
            <IconDownload className="h-3.5 w-3.5" /> Download template
          </button>
        </section>
      </div>

      {busy && (
        <div className="flex items-center gap-2 text-sm text-[var(--vbase-slate500)]">
          <IconLoader2 className="h-4 w-4 animate-spin" /> {busy === "preview" ? "Validating rows…" : "Writing deals…"}
        </div>
      )}

      {result && (
        <section className="vbase-card p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold">{result.dry_run ? "Preview" : "Import result"}</h2>
            <p className="text-xs text-[var(--vbase-slate500)]">{result.note}</p>
          </div>
          <div className="mt-2 flex flex-wrap gap-3 text-sm">
            <span><strong>{result.rows_total}</strong> rows</span>
            <span className="text-[var(--vbase-green)]"><strong>{result.dry_run ? result.valid : result.created}</strong> {result.dry_run ? "valid" : "created"}</span>
            <span className={result.invalid ? "text-[var(--vbase-red)]" : ""}><strong>{result.invalid}</strong> invalid</span>
            <span className="text-[var(--vbase-slate500)]">pipeline: {result.pipeline.name}</span>
          </div>
          {result.ignored_columns.length > 0 && (
            <p className="mt-1 text-[11px] text-[var(--vbase-slate500)]">
              Ignored columns: {result.ignored_columns.join(", ")}
            </p>
          )}
          <div className="mt-3 max-h-[50vh] overflow-auto rounded-md border border-[var(--vbase-border)]">
            <table className="w-full border-collapse text-xs vbase-table-fluid">
              <thead className="sticky top-0 bg-[var(--vbase-bg-alt)] text-left uppercase tracking-wide text-[var(--vbase-slate500)]">
                <tr><th className="px-2 py-1.5">Row</th><th className="px-2 py-1.5">Status</th><th className="px-2 py-1.5">Detail</th></tr>
              </thead>
              <tbody className="divide-y divide-[var(--vbase-border)]">
                {result.items.map((item) => (
                  <tr key={item.row}>
                    <td className="px-2 py-1 tabular-nums">{item.row}</td>
                    <td className={`px-2 py-1 ${item.status === "invalid" ? "text-[var(--vbase-red)]" : "text-[var(--vbase-green)]"}`}>{item.status}</td>
                    <td className="px-2 py-1 text-[var(--vbase-slate600)]">
                      {item.reason || (item.opportunity_id ? `Deal #${item.opportunity_id}` : "Ready to import")}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {result.truncated && <p className="mt-1 text-[11px] text-[var(--vbase-slate400)]">Showing the first 500 rows.</p>}
        </section>
      )}
    </div>
  );
}
