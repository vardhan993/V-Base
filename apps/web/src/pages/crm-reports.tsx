import { useCallback, useEffect, useState } from "react";
import { IconDownload, IconLoader2 } from "@/lib/icons";
import { api, downloadFile, normalizeError } from "@/lib/api";
import { toast } from "@/lib/store";
import { formatDate, formatMoney, ReportData } from "@/lib/crm-api";
import { useAccess } from "@/lib/use-access";
import { useExport } from "@/lib/use-export";

export function CrmReportsPage() {
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [data, setData] = useState<ReportData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const { can } = useAccess();
  const { exporting, runExport } = useExport();

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params: Record<string, string> = {};
      if (start) params.start = start;
      if (end) params.end = end;
      setData(await api.get<ReportData>("/crm/reports", { params }));
    } catch (err) {
      const message = normalizeError(err);
      setError(message);
      toast(message, "error");
    } finally {
      setLoading(false);
    }
  }, [start, end]);

  useEffect(() => {
    load();
  }, [load]);

  const exportCsv = () => {
    const params = new URLSearchParams();
    if (start) params.set("start", start);
    if (end) params.set("end", end);
    const query = params.toString();
    runExport(async () => {
      // Through downloadFile, not window.open: a 403 or a server error becomes a
      // toast instead of a tab of raw JSON.
      await downloadFile(`/crm/reports/export${query ? `?${query}` : ""}`, "vbase-crm-report.csv");
      return "Report CSV downloaded";
    });
  };

  return (
    <div className="flex flex-col gap-4">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-[var(--vbase-slate900)]">Reports</h1>
          <p className="mt-0.5 text-sm text-[var(--vbase-slate500)]">
            {data ? `Generated ${formatDate(data.generated_at)} from live records.` : "Aggregated from PostgreSQL on every request."}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-1 text-xs text-[var(--vbase-slate500)]">From <input type="date" value={start} onChange={(e) => setStart(e.target.value)} className="vbase-input h-9" /></label>
          <label className="flex items-center gap-1 text-xs text-[var(--vbase-slate500)]">To <input type="date" value={end} onChange={(e) => setEnd(e.target.value)} className="vbase-input h-9" /></label>
          {can("export_records") ? (
            <button onClick={exportCsv} disabled={exporting} className="vbase-btn-secondary flex items-center gap-1.5">{exporting ? <IconLoader2 className="h-4 w-4 animate-spin" /> : <IconDownload className="h-4 w-4" />} {exporting ? "Exporting…" : "Export CSV"}</button>
          ) : (
            <span className="text-[11px] text-[var(--vbase-slate400)]">Export requires the export permission</span>
          )}
        </div>
      </header>

      {error && <div className="vbase-card border-[var(--vbase-red)]/30 p-3 text-sm text-[var(--vbase-red)]">{error}</div>}

      {loading || !data ? (
        <div className="flex h-56 items-center justify-center text-sm text-[var(--vbase-slate500)]"><IconLoader2 className="mr-2 h-5 w-5 animate-spin" /> Building reports…</div>
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <Kpi label="Won value" value={formatMoney(data.won_lost.won.value, data.won_lost.currency)} note={`${data.won_lost.won.count} deals · realised`} />
            <Kpi label="Win rate" value={data.won_lost.win_rate == null ? "—" : `${data.won_lost.win_rate}%`} note="won ÷ (won + lost)" />
            <Kpi label="Open pipeline" value={formatMoney(data.won_lost.open.value, data.won_lost.currency)} note={`${data.won_lost.open.count} deals · not revenue`} />
            <Kpi label="Avg sales cycle" value={data.sales_cycle_days == null ? "—" : `${data.sales_cycle_days} d`} note="deal created → won" />
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <Panel title="Lead sources">
              <table className="w-full border-collapse text-sm vbase-table-fluid">
                <thead className="text-left text-[11px] uppercase tracking-wide text-[var(--vbase-slate500)]">
                  <tr>
                    <th className="py-1 font-medium">Source</th>
                    <th className="py-1 font-medium text-right">Leads</th>
                    <th className="py-1 font-medium text-right">Converted</th>
                    <th className="py-1 font-medium text-right">Rate</th>
                    <th className="hidden py-1 font-medium text-right md:table-cell">Avg score</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--vbase-border)]">
                  {data.lead_sources.map((row) => (
                    <tr key={row.source}>
                      <td className="py-1.5">{row.source}</td>
                      <td className="py-1.5 text-right tabular-nums">{row.leads}</td>
                      <td className="py-1.5 text-right tabular-nums">{row.converted}</td>
                      <td className="py-1.5 text-right tabular-nums">{row.conversion_rate == null ? "—" : `${row.conversion_rate}%`}</td>
                      <td className="hidden py-1.5 text-right tabular-nums md:table-cell">{row.avg_score}</td>
                    </tr>
                  ))}
                  {!data.lead_sources.length && <tr><td colSpan={5} className="py-4 text-center text-xs text-[var(--vbase-slate400)]">No leads in range.</td></tr>}
                </tbody>
              </table>
            </Panel>

            <Panel title="Lead lifecycle">
              <div className="grid grid-cols-2 gap-1.5 text-sm">
                {data.lead_conversion.stages.map((row) => (
                  <div key={row.stage} className="flex justify-between rounded bg-[var(--vbase-bg-alt)] px-2 py-1">
                    <span className="text-[var(--vbase-slate600)]">{row.stage}</span><span className="tabular-nums font-medium">{row.leads}</span>
                  </div>
                ))}
              </div>
              <p className="mt-2 text-xs text-[var(--vbase-slate500)]">
                {data.lead_conversion.lead_to_contact} of {data.lead_conversion.total_leads} leads became contacts · {data.lead_conversion.lead_to_opportunity} created a deal.
              </p>
            </Panel>

            <Panel title="Pipeline by stage">
              {data.pipeline_by_stage.map((row) => (
                <Bar key={`${row.pipeline}-${row.stage}-${row.currency}`} label={`${row.stage} (${row.deals})`} value={row.value} max={Math.max(1, ...data.pipeline_by_stage.map((b) => b.value))} money currency={row.currency} />
              ))}
              {!data.pipeline_by_stage.length && <p className="text-xs text-[var(--vbase-slate400)]">No open deals.</p>}
            </Panel>

            <Panel title="Won / lost">
              <div className="grid grid-cols-3 gap-2 text-center">
                {(["won", "open", "lost"] as const).map((key) => (
                  <div key={key} className="rounded-md bg-[var(--vbase-bg-alt)] p-2">
                    <p className="text-[11px] uppercase tracking-wide text-[var(--vbase-slate500)]">{key}</p>
                    <p className="mt-1 text-sm font-semibold">{formatMoney(data.won_lost[key].value, data.won_lost.currency)}</p>
                    <p className="text-[11px] text-[var(--vbase-slate400)]">{data.won_lost[key].count} deals</p>
                  </div>
                ))}
              </div>
              <p className="mt-2 text-xs text-[var(--vbase-slate500)]">Average won deal: {formatMoney(data.won_lost.average_deal_size, data.won_lost.currency)}</p>
              {data.won_lost.mixed_currencies && (
                <p className="mt-1 text-xs text-[var(--vbase-slate400)]">
                  Deals in other currencies are reported separately; these figures are {data.won_lost.currency} only.
                </p>
              )}
              <h3 className="mt-3 text-[11px] uppercase tracking-wide text-[var(--vbase-slate500)]">Loss reasons</h3>
              {data.loss_reasons.length ? data.loss_reasons.map((row) => (
                <Bar key={row.reason} label={row.reason} value={row.count} max={Math.max(...data.loss_reasons.map((b) => b.count))} />
              )) : <p className="mt-1 text-xs text-[var(--vbase-slate400)]">No losses in range.</p>}
            </Panel>

            <Panel title="Activity by owner">
              <table className="w-full border-collapse text-sm vbase-table-fluid">
                <thead className="text-left text-[11px] uppercase tracking-wide text-[var(--vbase-slate500)]">
                  <tr><th className="py-1">Owner</th><th className="py-1 text-right">Activities</th></tr>
                </thead>
                <tbody className="divide-y divide-[var(--vbase-border)]">
                  {data.activity_by_owner.map((row) => (
                    <tr key={row.user_id}><td className="py-1.5">{row.name}</td><td className="py-1.5 text-right tabular-nums">{row.activities}</td></tr>
                  ))}
                  {!data.activity_by_owner.length && <tr><td colSpan={2} className="py-4 text-center text-xs text-[var(--vbase-slate400)]">No activity in range.</td></tr>}
                </tbody>
              </table>
              <p className="mt-2 text-[11px] text-[var(--vbase-slate500)]">
                Follow-up completion: {data.follow_up.completion_rate == null ? "—" : `${data.follow_up.completion_rate}%`} ({data.follow_up.completed}/{data.follow_up.total}) · {data.follow_up.overdue_now} overdue now
              </p>
            </Panel>

            <Panel title="Account engagement (90 days)">
              <table className="w-full border-collapse text-sm vbase-table-fluid">
                <thead className="text-left text-[11px] uppercase tracking-wide text-[var(--vbase-slate500)]">
                  <tr><th className="py-1">Account</th><th className="py-1 text-right">Activities</th><th className="py-1 text-right">Last</th></tr>
                </thead>
                <tbody className="divide-y divide-[var(--vbase-border)]">
                  {data.account_engagement.map((row) => (
                    <tr key={row.company_id}><td className="py-1.5">{row.name}</td><td className="py-1.5 text-right">{row.activities_90d}</td><td className="py-1.5 text-right text-[11px]">{formatDate(row.last_activity)}</td></tr>
                  ))}
                  {!data.account_engagement.length && <tr><td colSpan={3} className="py-4 text-center text-xs text-[var(--vbase-slate400)]">No client activity recorded.</td></tr>}
                </tbody>
              </table>
            </Panel>

            <Panel title="Imports">
              {data.imports.length ? (
                <table className="w-full border-collapse text-sm vbase-table-fluid">
                  <thead className="text-left text-[11px] uppercase tracking-wide text-[var(--vbase-slate500)]">
                    <tr>
                      <th className="py-1 font-medium">Status</th>
                      <th className="py-1 font-medium text-right">Jobs</th>
                      <th className="py-1 font-medium text-right">Added</th>
                      <th className="hidden py-1 font-medium text-right md:table-cell">Updated</th>
                      <th className="hidden py-1 font-medium text-right md:table-cell">Invalid</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--vbase-border)]">
                    {data.imports.map((row) => (
                      <tr key={row.status}>
                        <td className="py-1.5 capitalize">{row.status}</td>
                        <td className="py-1.5 text-right">{row.jobs}</td>
                        <td className="py-1.5 text-right">{row.rows_added}</td>
                        <td className="hidden py-1.5 text-right md:table-cell">{row.rows_updated}</td>
                        <td className="hidden py-1.5 text-right md:table-cell">{row.rows_invalid}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : <p className="text-xs text-[var(--vbase-slate400)]">No import jobs yet.</p>}
            </Panel>

            <Panel title="Coverage &amp; data quality">
              <ul className="space-y-1 text-sm">
                <li className="flex justify-between"><span>Contacts</span><span>{data.coverage.total_contacts}</span></li>
                <li className="flex justify-between"><span>With email</span><span>{data.coverage.with_email} ({data.coverage.email_pct}%)</span></li>
                <li className="flex justify-between"><span>With phone</span><span>{data.coverage.with_phone}</span></li>
                <li className="flex justify-between"><span>With LinkedIn</span><span>{data.coverage.with_linkedin}</span></li>
                <li className="flex justify-between"><span>Linked to account</span><span>{data.coverage.with_company}</span></li>
                <li className="flex justify-between text-[var(--vbase-red)]"><span>Invalid email</span><span>{data.coverage.invalid_email}</span></li>
                <li className="flex justify-between"><span>Open duplicates</span><span>{data.data_quality.duplicates_open}</span></li>
                <li className="flex justify-between"><span>Stale contacts (180d)</span><span>{data.data_quality.stale_contacts_180d}</span></li>
              </ul>
            </Panel>
          </div>

          <section className="vbase-card p-4">
            <h2 className="text-sm font-semibold">Definitions</h2>
            <dl className="mt-2 grid gap-1 text-xs text-[var(--vbase-slate600)]">
              {Object.entries(data.definitions).map(([key, value]) => (
                <div key={key} className="flex gap-2"><dt className="min-w-[160px] font-medium capitalize">{key.replace(/_/g, " ")}</dt><dd>{value}</dd></div>
              ))}
            </dl>
            <p className="mt-2 text-[11px] text-[var(--vbase-slate400)]">
              Scope: {data.filters.start ? formatDate(data.filters.start) : "all time"} → {data.filters.end ? formatDate(data.filters.end) : "now"}.
              Export reflects the same filters; representatives always see only their own records.
            </p>
          </section>
        </>
      )}
    </div>
  );
}

function Kpi({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <div className="vbase-card p-4">
      <p className="text-[11px] uppercase tracking-wide text-[var(--vbase-slate400)]">{label}</p>
      <p className="mt-1 text-lg font-semibold tabular-nums text-[var(--vbase-slate900)]">{value}</p>
      <p className="text-[11px] text-[var(--vbase-slate500)]">{note}</p>
    </div>
  );
}

function Panel({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="vbase-card p-4">
      <h2 className="mb-2 text-sm font-semibold">{title}</h2>
      {children}
    </section>
  );
}

function Bar({ label, value, max, money, currency }: { label: string; value: number; max: number; money?: boolean; currency?: string }) {
  const pct = max > 0 ? Math.max(2, Math.round((value / max) * 100)) : 0;
  return (
    <div className="mt-1.5">
      <div className="flex items-center justify-between text-xs">
        <span className="truncate text-[var(--vbase-slate600)]">{label}</span>
        <span className="tabular-nums text-[var(--vbase-slate500)]">{money ? formatMoney(value, currency) : value}</span>
      </div>
      <div className="mt-0.5 h-1.5 rounded-full bg-[var(--vbase-bg-alt)]">
        <div className="h-1.5 rounded-full bg-[var(--vbase-indigo)]" style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}
