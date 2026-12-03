import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import {
  IconActivity,
  IconBuilding2,
  IconCalendarDays,
  IconCheckCircle2,
  IconLoader2,
  IconMail,
  IconPhone,
  IconRefreshCcw,
  IconSparkles,
  IconTarget,
  IconTrendingUp,
  IconUsers,
} from "@/lib/icons";
import { api, normalizeError } from "@/lib/api";
import { toast } from "@/lib/store";
import { DashboardData, formatMoney } from "@/lib/crm-api";

function Kpi({
  label,
  value,
  detail,
  to,
}: {
  label: string;
  value: string | number;
  detail?: string;
  to?: string;
}) {
  const body = (
    <>
      <p className="text-[11px] font-medium uppercase tracking-wider text-[var(--vbase-slate500)]">{label}</p>
      <p className="mt-1.5 text-2xl font-semibold tabular-nums text-[var(--vbase-slate900)]">{value}</p>
      {detail && <p className="mt-0.5 text-xs text-[var(--vbase-slate500)]">{detail}</p>}
    </>
  );
  return to ? (
    <Link to={to} className="vbase-card block p-4 transition-shadow hover:shadow-md">
      {body}
    </Link>
  ) : (
    <div className="vbase-card p-4">{body}</div>
  );
}

function Bars({ data, max }: { data: { label: string; value: number }[]; max?: number }) {
  if (!data.length) return <p className="py-6 text-center text-xs text-[var(--vbase-slate400)]">No data yet</p>;
  const peak = max ?? Math.max(1, ...data.map((d) => d.value));
  return (
    <div className="space-y-2">
      {data.map((row) => (
        <div key={row.label} className="flex items-center gap-2 text-xs">
          <span className="w-28 flex-shrink-0 truncate text-[var(--vbase-slate600)]" title={row.label}>
            {row.label}
          </span>
          <div className="h-2 flex-1 overflow-hidden rounded-full bg-[var(--vbase-bg-alt)]">
            <div
              className="h-full rounded-full bg-[var(--vbase-indigo)]"
              style={{ width: `${Math.min(100, (row.value / peak) * 100)}%` }}
            />
          </div>
          <span className="w-8 flex-shrink-0 text-right tabular-nums text-[var(--vbase-slate700)]">{row.value}</span>
        </div>
      ))}
    </div>
  );
}

export function CrmOverviewPage() {
  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setData(await api.get<DashboardData>("/crm/dashboard"));
    } catch (err) {
      const message = normalizeError(err);
      setError(message);
      toast(message, "error");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  if (loading && !data) {
    return (
      <div className="flex h-64 items-center justify-center text-[var(--vbase-slate500)]">
        <IconLoader2 className="mr-2 h-5 w-5 animate-spin" /> Loading CRM metrics…
      </div>
    );
  }
  if (!data) {
    return (
      <div className="vbase-card p-6">
        <p className="text-sm text-[var(--vbase-red)]">{error || "Could not load the dashboard."}</p>
        <button onClick={load} className="vbase-btn-secondary mt-3">Retry</button>
      </div>
    );
  }

  const { counts, pipeline, activities, coverage, quality } = data;

  return (
    <div className="flex flex-col gap-5">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-[var(--vbase-slate900)]">CRM Overview</h1>
          <p className="mt-0.5 text-sm text-[var(--vbase-slate500)]">
            Live PostgreSQL figures · {data.role === "rep" ? "your records" : "whole workspace"}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Link to="/crm/reports" className="vbase-btn-secondary">Reports</Link>
          <button onClick={load} className="vbase-btn-ghost flex items-center gap-1.5">
            <IconRefreshCcw className="h-4 w-4" /> Refresh
          </button>
        </div>
      </header>

      <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-6">
        <Kpi label="Leads" value={counts.leads} detail={`${data.new.today.leads} today`} to="/leads" />
        <Kpi label="Contacts" value={counts.contacts} detail={`${data.new.week.contacts} this week`} to="/contacts" />
        <Kpi label="Accounts" value={counts.companies} detail="Organisations" to="/crm/accounts" />
        <Kpi label="Open deals" value={pipeline.open_count} detail={formatMoney(pipeline.pipeline_value)} to="/crm/opportunities" />
        <Kpi
          label="Weighted forecast"
          value={formatMoney(pipeline.weighted_forecast)}
          detail="Probability-adjusted"
          to="/crm/reports"
        />
        <Kpi
          label="Won"
          value={formatMoney(pipeline.won_value)}
          detail={`${pipeline.won_count} deals · avg ${formatMoney(pipeline.average_deal_size)}`}
          to="/crm/opportunities?status=won"
        />
      </section>

      {data.role !== "rep" && (
        <section className="grid gap-3 sm:grid-cols-3">
          <Kpi label="Prospects" value={counts.prospects} detail="New / open / working" to="/leads?lead_status=Working" />
          <Kpi label="Customers" value={counts.customers} detail="Account status = customer" to="/crm/accounts" />
          <Kpi
            label="Lead → contact"
            value={data.leads.conversion_rate != null ? `${data.leads.conversion_rate}%` : "—"}
            detail={`${data.leads.converted} converted`}
            to="/leads?converted=true"
          />
        </section>
      )}

      <div className="grid gap-4 xl:grid-cols-3">
        <section className="vbase-card p-4">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-[var(--vbase-slate800)]">
            <IconTrendingUp className="h-4 w-4 text-[var(--vbase-indigo)]" /> Pipeline health
          </h2>
          <dl className="mt-3 space-y-2 text-sm">
            {[
              ["Open pipeline", formatMoney(pipeline.pipeline_value)],
              ["Weighted forecast", formatMoney(pipeline.weighted_forecast)],
              ["Won (realised)", formatMoney(pipeline.won_value)],
              ["Lost", `${pipeline.lost_count} · ${formatMoney(pipeline.lost_value)}`],
              ["Overdue close date", String(data.opportunities.overdue_close)],
              ["Stalled 21+ days", String(data.opportunities.stalled_21d)],
            ].map(([label, value]) => (
              <div key={label} className="flex items-center justify-between gap-3">
                <dt className="text-[var(--vbase-slate500)]">{label}</dt>
                <dd className="tabular-nums font-medium text-[var(--vbase-slate900)]">{value}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-3 text-[11px] text-[var(--vbase-slate400)]">
            Pipeline value is not revenue. Only “Won (realised)” is closed-won value.
          </p>
        </section>

        <section className="vbase-card p-4">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-[var(--vbase-slate800)]">
            <IconCalendarDays className="h-4 w-4 text-[var(--vbase-indigo)]" /> Next 7 days
          </h2>
          <div className="mt-3 grid grid-cols-2 gap-2 text-sm">
            <Link to="/activities?view=upcoming" className="rounded-lg bg-[var(--vbase-bg-alt)] p-3 hover:bg-[var(--vbase-slate200)]/50">
              <p className="text-xs text-[var(--vbase-slate500)]">Upcoming</p>
              <p className="text-lg font-semibold tabular-nums">{activities.upcoming}</p>
            </Link>
            <Link to="/activities?view=today" className="rounded-lg bg-[var(--vbase-bg-alt)] p-3 hover:bg-[var(--vbase-slate200)]/50">
              <p className="text-xs text-[var(--vbase-slate500)]">Today</p>
              <p className="text-lg font-semibold tabular-nums">{activities.due_today}</p>
            </Link>
            <Link to="/activities?view=overdue" className="rounded-lg bg-[var(--vbase-red)]/5 p-3 hover:bg-[var(--vbase-red)]/10">
              <p className="text-xs text-[var(--vbase-red)]">Overdue</p>
              <p className="text-lg font-semibold tabular-nums text-[var(--vbase-red)]">{activities.overdue}</p>
            </Link>
            <div className="rounded-lg bg-[var(--vbase-bg-alt)] p-3">
              <p className="text-xs text-[var(--vbase-slate500)]">Completed 30d</p>
              <p className="text-lg font-semibold tabular-nums">{activities.completed_30d}</p>
            </div>
          </div>
          <div className="mt-3 flex flex-wrap gap-1.5">
            {Object.entries(activities.by_type).map(([type, count]) => (
              <span key={type} className="rounded-full bg-[var(--vbase-indigo)]/10 px-2 py-0.5 text-[11px] text-[var(--vbase-indigo)]">
                {type}: {count}
              </span>
            ))}
          </div>
        </section>

        <section className="vbase-card p-4">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-[var(--vbase-slate800)]">
            <IconSparkles className="h-4 w-4 text-[var(--vbase-indigo)]" /> Data health
          </h2>
          <div className="mt-3 space-y-2 text-sm">
            <div className="flex justify-between"><span className="text-[var(--vbase-slate500)]">Duplicates open</span><Link className="font-medium text-[var(--vbase-indigo)]" to="/duplicates">{quality.duplicates_open}</Link></div>
            <div className="flex justify-between"><span className="text-[var(--vbase-slate500)]">Contacts below 50</span><Link className="font-medium text-[var(--vbase-indigo)]" to="/data-quality">{quality.contacts_below_50}</Link></div>
            <div className="flex justify-between"><span className="text-[var(--vbase-slate500)]">Leads below 50</span><span className="tabular-nums font-medium">{quality.leads_below_50}</span></div>
            <div className="flex justify-between"><span className="text-[var(--vbase-slate500)]">Overdue follow-ups</span><Link className="font-medium text-[var(--vbase-indigo)]" to="/leads?overdue_follow_up=true">{quality.leads_overdue_follow_up}</Link></div>
          </div>
          <div className="mt-4 space-y-1.5 text-xs">
            <p className="flex items-center gap-1.5 text-[var(--vbase-slate600)]"><IconMail className="h-3.5 w-3.5" /> Email coverage {coverage.email_pct}%</p>
            <p className="flex items-center gap-1.5 text-[var(--vbase-slate600)]"><IconPhone className="h-3.5 w-3.5" /> Phone coverage {coverage.phone_pct}%</p>
            <p className="flex items-center gap-1.5 text-[var(--vbase-slate600)]"><IconUsers className="h-3.5 w-3.5" /> LinkedIn coverage {coverage.linkedin_pct}%</p>
          </div>
        </section>
      </div>

      <div className="grid gap-4 xl:grid-cols-3">
        <section className="vbase-card p-4">
          <h2 className="text-sm font-semibold text-[var(--vbase-slate800)]">Leads by source</h2>
          <div className="mt-3"><Bars data={data.leads.by_source} /></div>
        </section>
        <section className="vbase-card p-4">
          <h2 className="text-sm font-semibold text-[var(--vbase-slate800)]">Leads by industry</h2>
          <div className="mt-3"><Bars data={data.leads.by_industry} /></div>
        </section>
        <section className="vbase-card p-4">
          <h2 className="text-sm font-semibold text-[var(--vbase-slate800)]">Leads by geography</h2>
          <div className="mt-3"><Bars data={data.leads.by_country} /></div>
        </section>
      </div>

      <div className="grid gap-4 xl:grid-cols-2">
        <section className="vbase-card p-4">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-[var(--vbase-slate800)]">
            <IconTarget className="h-4 w-4 text-[var(--vbase-indigo)]" /> Lifecycle funnel
          </h2>
          <div className="mt-3 space-y-2">
            {data.leads.by_lifecycle_stage.map((stage) => (
              <Link
                key={stage.label}
                to={`/leads?lifecycle_stage=${encodeURIComponent(stage.label)}`}
                className="flex items-center justify-between rounded-md px-2 py-1.5 text-sm hover:bg-[var(--vbase-bg-alt)]"
              >
                <span className="text-[var(--vbase-slate600)]">{stage.label}</span>
                <span className="font-medium tabular-nums">{stage.value}</span>
              </Link>
            ))}
          </div>
          <div className="mt-3 space-y-1 border-t border-[var(--vbase-border)] pt-3 text-xs text-[var(--vbase-slate500)]">
            {data.leads.funnel.slice(0, 4).map((step) => (
              <p key={step.from}>
                {step.from} → {step.to}: {step.rate == null ? "—" : `${step.rate}%`}
              </p>
            ))}
          </div>
        </section>

        <section className="vbase-card p-4">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-[var(--vbase-slate800)]">
            <IconBuilding2 className="h-4 w-4 text-[var(--vbase-indigo)]" /> Sales performance
          </h2>
          {data.sales_performance.length ? (
            <ul className="mt-3 divide-y divide-[var(--vbase-border)]">
              {data.sales_performance.map((owner) => (
                <li key={owner.user_id} className="flex items-center justify-between gap-3 py-2 text-sm">
                  <span className="truncate text-[var(--vbase-slate700)]">{owner.name}</span>
                  <span className="flex-shrink-0 text-right text-xs text-[var(--vbase-slate500)]">
                    {owner.open_deals} deals · <span className="font-medium text-[var(--vbase-slate800)]">{formatMoney(owner.pipeline_value)}</span>
                    <br />weighted {formatMoney(owner.weighted_forecast)}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-4 text-xs text-[var(--vbase-slate400)]">No owned deals yet.</p>
          )}
        </section>
      </div>

      <div className="grid gap-4 xl:grid-cols-3">
        <section className="vbase-card p-4 xl:col-span-2">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-[var(--vbase-slate800)]">
            <IconActivity className="h-4 w-4 text-[var(--vbase-indigo)]" /> Recent CRM activity
          </h2>
          <ul className="mt-3 divide-y divide-[var(--vbase-border)]">
            {data.recent_activity.map((entry) => (
              <li key={entry.id} className="py-2">
                <p className="text-sm text-[var(--vbase-slate800)]">{entry.description || entry.action}</p>
                <p className="text-[11px] text-[var(--vbase-slate500)]">
                  {entry.actor || "System"} · {entry.created_at ? new Date(entry.created_at).toLocaleString() : ""}
                </p>
              </li>
            ))}
            {!data.recent_activity.length && <li className="py-3 text-xs text-[var(--vbase-slate400)]">No activity yet.</li>}
          </ul>
        </section>

        <section className="vbase-card p-4">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-[var(--vbase-slate800)]">
            <IconCheckCircle2 className="h-4 w-4 text-[var(--vbase-indigo)]" /> Pinned & recent
          </h2>
          {data.pinned.length > 0 && (
            <div className="mt-2">
              <p className="text-[11px] font-medium uppercase tracking-wider text-[var(--vbase-slate400)]">Pinned</p>
              <ul className="mt-1 space-y-1">
                {data.pinned.map((item) => (
                  <li key={`${item.entity_type}-${item.entity_id}`} className="truncate text-sm">
                    <RecordLink entity={item.entity_type} id={item.entity_id} label={item.label} />
                  </li>
                ))}
              </ul>
            </div>
          )}
          <p className="mt-3 text-[11px] font-medium uppercase tracking-wider text-[var(--vbase-slate400)]">Recently viewed</p>
          <ul className="mt-1 space-y-1">
            {data.recent_views.filter((v) => !v.is_pinned).slice(0, 6).map((item) => (
              <li key={`${item.entity_type}-${item.entity_id}`} className="truncate text-sm">
                <RecordLink entity={item.entity_type} id={item.entity_id} label={item.label} />
              </li>
            ))}
            {!data.recent_views.length && <li className="text-xs text-[var(--vbase-slate400)]">Open a record to see it here.</li>}
          </ul>
        </section>
      </div>
    </div>
  );
}

export function RecordLink({ entity, id, label }: { entity: string; id: number; label?: string | null }) {
  const href =
    entity === "lead" ? `/leads/${id}`
      : entity === "contact" ? `/contacts/${id}`
        : entity === "company" ? `/companies/${id}`
          : entity === "opportunity" ? `/crm/opportunities/${id}`
            : entity === "activity" ? `/activities`
              : `/crm/quotes`;
  return (
    <Link to={href} className="text-[var(--vbase-indigo)] hover:underline">
      {label || `${entity} #${id}`}
    </Link>
  );
}
