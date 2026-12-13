import { useEffect, useMemo, useState } from "react";
import { AreaChart, Area, BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from "recharts";
import { useAuthStore } from "@/lib/store";
import { api } from "@/lib/api";
import {
  IconBuilding2,
  IconUsers,
  IconMail,
  IconPhone,
  IconLink,
  IconCheckCircle2,
  IconAlertTriangle,
  IconActivity,
  IconSparkles,
  IconClock,
  IconArrowUpRight,
  IconUpload,
  IconPlus,
} from "@/lib/icons";

type Range = 30 | 90 | 365;

const STAGE_COLORS: Record<string, string> = {
  new: "var(--vbase-indigo)",
  contacted: "var(--vbase-cyan)",
  qualified: "var(--vbase-green)",
  proposal: "var(--vbase-amber)",
  customer: "var(--vbase-purple)",
  lost: "var(--vbase-slate400)",
};

export function DashboardPage() {
  const { user } = useAuthStore();
  const [days, setDays] = useState<Range>(90);
  const [metrics, setMetrics] = useState<any>(null);
  const [pipeline, setPipeline] = useState<any>(null);
  const [growth, setGrowth] = useState<any>(null);
  const [byIndustry, setByIndustry] = useState<any>(null);
  const [byDepartment, setByDepartment] = useState<any>(null);
  const [byLocation, setByLocation] = useState<any>(null);
  const [emailCoverage, setEmailCoverage] = useState<any>(null);
  const [phoneCoverage, setPhoneCoverage] = useState<any>(null);
  const [linkedinCoverage, setLinkedinCoverage] = useState<any>(null);
  const [activity, setActivity] = useState<any>(null);
  const [crm, setCrm] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [m, p, ind, dep, loc, em, ph, li, act] = await Promise.all([
          api.get<any>("/analytics/overview"),
          api.get<any>("/analytics/pipeline"),
          api.get<any>("/analytics/companies-by-industry"),
          api.get<any>("/analytics/contacts-by-department"),
          api.get<any>("/analytics/contacts-by-city"),
          api.get<any>("/analytics/email-coverage"),
          api.get<any>("/analytics/phone-coverage"),
          api.get<any>("/analytics/linkedin-coverage"),
          api.get<any>("/analytics/activity-narrative"),
        ]);
        if (cancelled) return;
        setMetrics(m);
        setPipeline(p);
        setByIndustry(ind);
        setByDepartment(dep);
        setByLocation(loc);
        setEmailCoverage(em);
        setPhoneCoverage(ph);
        setLinkedinCoverage(li);
        setActivity(act);
      } catch (e: any) {
        if (!cancelled) setError(e?.data?.detail || "Could not load the dashboard.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const g = await api.get<any>(`/analytics/growth?days=${days}`);
        if (!cancelled) setGrowth(g);
      } catch (e) {
        console.error(e);
      }
    })();
    return () => { cancelled = true; };
  }, [days]);

  // The deal forecast is fetched on its own so a failure there degrades to the
  // empty state of one card instead of blanking the whole dashboard.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const c = await api.get<any>("/crm/dashboard");
        if (!cancelled) setCrm(c);
      } catch (e) {
        if (!cancelled) setCrm(null);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  const empty = !loading && (!metrics || (!metrics.companies && !metrics.contacts));

  return (
    <div className="animation-fade-in">
      <header className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="vbase-page-title text-2xl font-semibold text-[var(--vbase-slate900)]">Overview</h1>
          <p className="mt-1 text-sm text-[var(--vbase-slate500)]">
            {new Date().toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" })} ·{" "}
            {user?.email}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <a href="#/import" className="vbase-btn vbase-btn-secondary vbase-btn-sm">
            <IconUpload className="h-4 w-4" />
            Import data
          </a>
          <a href="#/contacts/new" className="vbase-btn vbase-btn-secondary vbase-btn-sm">
            <IconPlus className="h-4 w-4" />
            New contact
          </a>
          <a href="#/companies/new" className="vbase-btn vbase-btn-primary vbase-btn-sm">
            <IconPlus className="h-4 w-4" />
            New company
          </a>
        </div>
      </header>

      {error && !loading && (
        <div className="mb-6 rounded-lg border border-[var(--vbase-red)]/30 bg-[var(--vbase-red)]/10 px-4 py-3 text-sm text-[var(--vbase-red)]">
          {error}
        </div>
      )}

      {loading ? (
        <DashboardSkeleton />
      ) : empty ? (
        <OnboardingCard />
      ) : (
        <div className="flex flex-col gap-6">
          <KpiRow metrics={metrics} pipeline={pipeline} emailCoverage={emailCoverage} industryCount={byIndustry?.industry_count ?? 0} />

          <ForecastCard crm={crm} />

          <div className="grid gap-6 lg:grid-cols-3">
            <PipelineCard pipeline={pipeline} className="lg:col-span-2" />
            <CoverageCard email={emailCoverage} phone={phoneCoverage} linkedin={linkedinCoverage} />
          </div>

          <div className="grid gap-6 lg:grid-cols-3">
            <GrowthCard growth={growth} days={days} onDays={setDays} className="lg:col-span-2" />
            <RecentActivityCard data={activity} />
          </div>

          <div className="grid gap-6 md:grid-cols-3">
            <IndustryCard data={byIndustry} />
            <DepartmentCard data={byDepartment} />
            <LocationCard data={byLocation} />
          </div>
        </div>
      )}
    </div>
  );
}

function DashboardSkeleton() {
  return (
    <div className="flex flex-col gap-6">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="vbase-card h-[104px] p-5">
            <div className="vbase-skeleton h-3 w-24 rounded" />
            <div className="vbase-skeleton mt-3 h-7 w-16 rounded" />
          </div>
        ))}
      </div>
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="vbase-card h-72 p-5 lg:col-span-2"><div className="vbase-skeleton h-full w-full rounded" /></div>
        <div className="vbase-card h-72 p-5"><div className="vbase-skeleton h-full w-full rounded" /></div>
      </div>
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="vbase-card h-64 p-5 lg:col-span-2"><div className="vbase-skeleton h-full w-full rounded" /></div>
        <div className="vbase-card h-64 p-5"><div className="vbase-skeleton h-full w-full rounded" /></div>
      </div>
    </div>
  );
}

function KpiRow({ metrics, pipeline, emailCoverage, industryCount }: { metrics: any; pipeline: any; emailCoverage: any; industryCount: number }) {
  const overdue = pipeline?.overdue_tasks ?? 0;
  const items = [
    {
      label: "Contacts",
      value: metrics?.contacts ?? 0,
      foot: `${metrics?.emails_available ?? 0} with an email`,
      icon: IconUsers,
      color: "var(--vbase-cyan)",
      href: "#/contacts",
    },
    {
      label: "Companies",
      value: metrics?.companies ?? 0,
      foot: industryCount ? `${industryCount} industries` : "No industries set",
      icon: IconBuilding2,
      color: "var(--vbase-indigo)",
      href: "#/companies",
    },
    {
      label: "Email coverage",
      value: `${emailCoverage?.coverage_pct ?? 0}%`,
      foot: `${metrics?.verified_emails ?? 0} verified`,
      icon: IconCheckCircle2,
      color: "var(--vbase-green)",
      href: "#/data-quality",
    },
    {
      label: "Open follow-ups",
      value: pipeline?.open_tasks ?? 0,
      foot: overdue ? `${overdue} overdue` : "None overdue",
      footTone: overdue ? "danger" : "muted",
      icon: overdue ? IconAlertTriangle : IconClock,
      color: overdue ? "var(--vbase-red)" : "var(--vbase-amber)",
      href: "#/tasks",
    },
  ];

  return (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
      {items.map((item) => (
        <a
          key={item.label}
          href={item.href}
          className="vbase-stat-card vbase-card-hover group block"
          style={{ "--vbase-stat-accent": item.color } as React.CSSProperties}
        >
          <div className="flex items-start justify-between">
            <div className="min-w-0">
              <p className="text-xs font-medium uppercase tracking-wider text-[var(--vbase-slate500)]">{item.label}</p>
              <p className="mt-1 text-2xl font-semibold tnum text-[var(--vbase-slate900)]">{item.value}</p>
              <p
                className={
                  item.footTone === "danger"
                    ? "mt-1 text-xs font-medium text-[var(--vbase-red)]"
                    : "mt-1 text-xs text-[var(--vbase-slate500)]"
                }
              >
                {item.foot}
              </p>
            </div>
            <span className="vbase-stat-icon">
              <item.icon className="h-5 w-5" />
            </span>
          </div>
        </a>
      ))}
    </div>
  );
}

const currencyFormats = new Map<string, Intl.NumberFormat>();

/**
 * Format an amount in the currency it was actually booked in.
 *
 * Deals carry their own currency; formatting a dollar deal with a rupee sign
 * (or adding the two together) misstates the pipeline. Unknown codes fall back
 * to a plain prefixed number rather than throwing inside render.
 */
function money(value: number | null | undefined, currency = "INR"): string {
  const code = (currency || "INR").toUpperCase();
  let format = currencyFormats.get(code);
  if (!format) {
    try {
      format = new Intl.NumberFormat(undefined, {
        style: "currency",
        currency: code,
        maximumFractionDigits: 0,
      });
    } catch {
      return `${code} ${Number(value || 0).toLocaleString()}`;
    }
    currencyFormats.set(code, format);
  }
  return format.format(Number(value || 0));
}

/**
 * Revenue view of the CRM.
 *
 * The pipeline snapshot counts *contacts* per stage — useful for data hygiene,
 * useless for a forecast. Deals (opportunities) carry an amount, a stage
 * probability and a close date, so the same dashboard can answer "what is
 * this quarter worth?" without inventing a number: every figure below is
 * aggregated by `/crm/dashboard` from the opportunities table.
 */
function ForecastCard({ crm }: { crm: any }) {
  const p = crm?.pipeline;
  const openCount = p?.open_count ?? 0;
  const wonCount = p?.won_count ?? 0;
  const lostCount = p?.lost_count ?? 0;
  const closed = wonCount + lostCount;
  const winRate = closed ? Math.round((wonCount / closed) * 100) : null;

  if (!p || openCount + wonCount + lostCount === 0) {
    return (
      <section className="vbase-card flex flex-wrap items-center justify-between gap-3 p-5">
        <div>
          <h2 className="text-base font-semibold text-[var(--vbase-slate800)]">Deal forecast</h2>
          <p className="mt-1 text-sm text-[var(--vbase-slate500)]">
            No deals yet — add the first opportunity with a value and close date to see pipeline value and a
            probability-weighted forecast here.
          </p>
        </div>
        <a href="#/crm/opportunities" className="vbase-btn vbase-btn-primary vbase-btn-sm">
          <IconPlus className="h-4 w-4" />
          New deal
        </a>
      </section>
    );
  }

  const headlineCurrency = p.currency || "INR";
  const otherCurrencies: any[] = (p.pipeline_by_currency || []).filter(
    (row: any) => row.currency !== headlineCurrency && (row.open_count > 0 || row.won_count > 0),
  );

  const stats = [
    {
      label: "Open pipeline",
      value: money(p.pipeline_value, headlineCurrency),
      foot: `${openCount} open deal${openCount === 1 ? "" : "s"}`,
    },
    {
      label: "Weighted forecast",
      value: money(p.weighted_forecast, headlineCurrency),
      foot: "Probability-adjusted",
    },
    {
      label: "Won",
      value: money(p.won_value, headlineCurrency),
      foot: `${wonCount} closed-won`,
    },
    {
      label: "Average deal",
      value: money(p.average_deal_size, headlineCurrency),
      foot: winRate === null ? "No closed deals yet" : `${winRate}% win rate`,
    },
  ];

  return (
    <section className="vbase-card p-5">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold text-[var(--vbase-slate800)]">Deal forecast</h2>
          <p className="text-sm text-[var(--vbase-slate500)]">
            Live from {openCount + wonCount + lostCount} deal{openCount + wonCount + lostCount === 1 ? "" : "s"} in the
            pipeline
          </p>
        </div>
        <a href="#/crm/opportunities" className="vbase-btn vbase-btn-ghost vbase-btn-sm">
          Open deals
          <IconArrowUpRight className="h-4 w-4" />
        </a>
      </div>
      <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {stats.map((s) => (
          <div key={s.label} className="rounded-lg border border-[var(--vbase-border)] p-3">
            <dt className="text-xs font-medium uppercase tracking-wider text-[var(--vbase-slate500)]">{s.label}</dt>
            <dd className="mt-1 text-xl font-semibold tnum text-[var(--vbase-slate900)]">{s.value}</dd>
            <dd className="mt-0.5 text-xs text-[var(--vbase-slate500)]">{s.foot}</dd>
          </div>
        ))}
      </dl>
      {otherCurrencies.length > 0 && (
        <div className="mt-4 border-t border-[var(--vbase-border)] pt-3">
          <p className="text-xs text-[var(--vbase-slate500)]">
            Deals in other currencies are reported separately — the figures above are {headlineCurrency} only.
          </p>
          <ul className="mt-2 flex flex-col gap-1.5">
            {otherCurrencies.map((row: any) => (
              <li key={row.currency} className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[var(--vbase-slate600)]">
                <span className="w-10 font-semibold text-[var(--vbase-slate800)]">{row.currency}</span>
                <span className="tnum">{money(row.pipeline_value, row.currency)} open</span>
                <span className="tnum">{money(row.weighted_forecast, row.currency)} weighted</span>
                <span className="tnum">{money(row.won_value, row.currency)} won</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

function PipelineCard({ pipeline, className = "" }: { pipeline: any; className?: string }) {
  const stages = pipeline?.stages || [];
  const total = stages.reduce((sum: number, s: any) => sum + (s.count || 0), 0);
  const max = Math.max(1, ...stages.map((s: any) => s.count || 0));

  return (
    <section className={`vbase-card p-5 ${className}`}>
      <div className="mb-4 flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold text-[var(--vbase-slate800)]">Pipeline snapshot</h2>
          <p className="text-sm text-[var(--vbase-slate500)]">
            {total} contact{total === 1 ? "" : "s"} across {stages.length} stages
          </p>
        </div>
        <a href="#/pipeline" className="vbase-btn vbase-btn-ghost vbase-btn-sm">
          Open pipeline
          <IconArrowUpRight className="h-4 w-4" />
        </a>
      </div>

      {!total ? (
        <p className="py-6 text-sm text-[var(--vbase-slate500)]">No contacts in the pipeline yet.</p>
      ) : (
        <ul className="flex flex-col gap-3">
          {stages.map((s: any) => {
            const pct = Math.round(((s.count || 0) / max) * 100);
            const share = total ? Math.round(((s.count || 0) / total) * 100) : 0;
            return (
              <li key={s.stage} className="flex items-center gap-3">
                <span className="w-24 shrink-0 text-xs font-medium capitalize text-[var(--vbase-slate600)]">{s.stage}</span>
                <div className="h-2.5 min-w-0 flex-1 overflow-hidden rounded-full bg-[var(--vbase-slate200)]">
                  <div
                    className="h-full rounded-full transition-all duration-500"
                    style={{ width: `${pct}%`, background: STAGE_COLORS[s.stage] || "var(--vbase-indigo)" }}
                  />
                </div>
                <span className="w-10 shrink-0 text-right text-sm font-semibold tnum text-[var(--vbase-slate800)]">{s.count ?? 0}</span>
                <span className="w-10 shrink-0 text-right text-xs tnum text-[var(--vbase-slate400)]">{share}%</span>
              </li>
            );
          })}
        </ul>
      )}

      <div className="mt-5 flex flex-wrap gap-2 border-t border-[var(--vbase-border)] pt-4">
        <a href="#/tasks" className="vbase-chip">
          <IconClock className="h-3.5 w-3.5" />
          {pipeline?.open_tasks ?? 0} open
        </a>
        <a
          href="#/tasks"
          className={
            (pipeline?.overdue_tasks ?? 0) > 0
              ? "vbase-chip border-[var(--vbase-red)]/30 text-[var(--vbase-red)]"
              : "vbase-chip"
          }
        >
          <IconAlertTriangle className="h-3.5 w-3.5" />
          {pipeline?.overdue_tasks ?? 0} overdue
        </a>
        <a href="#/data-quality" className="vbase-chip">
          <IconAlertTriangle className="h-3.5 w-3.5" />
          {pipeline ? `${Math.max(0, (pipeline.open_tasks ?? 0) - (pipeline.overdue_tasks ?? 0))} due soon` : "—"}
        </a>
      </div>
    </section>
  );
}

function CoverageCard({ email, phone, linkedin }: { email: any; phone: any; linkedin: any }) {
  const channels = [
    { label: "Email", data: email, icon: IconMail, color: "var(--vbase-indigo)" },
    { label: "Phone", data: phone, icon: IconPhone, color: "var(--vbase-amber)" },
    { label: "LinkedIn", data: linkedin, icon: IconLink, color: "var(--vbase-purple)" },
  ];

  return (
    <section className="vbase-card p-5">
      <h2 className="mb-1 text-base font-semibold text-[var(--vbase-slate800)]">Contact coverage</h2>
      <p className="text-sm text-[var(--vbase-slate500)]">How complete each channel is</p>
      <ul className="mt-5 flex flex-col gap-5">
        {channels.map((c) => {
          const pct = c.data?.coverage_pct ?? 0;
          const withValue = c.data?.with_email ?? c.data?.with_phone ?? c.data?.with_linkedin ?? 0;
          return (
            <li key={c.label}>
              <div className="mb-1.5 flex items-center justify-between text-sm">
                <span className="flex items-center gap-2 font-medium text-[var(--vbase-slate700)]">
                  <c.icon className="h-4 w-4 text-[var(--vbase-slate400)]" />
                  {c.label}
                </span>
                <span className="tnum text-[var(--vbase-slate500)]">
                  <span className="font-semibold text-[var(--vbase-slate800)]">{pct}%</span> · {withValue}
                </span>
              </div>
              <div className="h-2 w-full overflow-hidden rounded-full bg-[var(--vbase-slate200)]">
                <div className="h-full rounded-full transition-all duration-500" style={{ width: `${pct}%`, background: c.color }} />
              </div>
            </li>
          );
        })}
      </ul>
      <a href="#/data-quality" className="mt-5 inline-flex items-center gap-1 text-sm font-medium text-[var(--vbase-indigo)]">
        Fix data quality
        <IconArrowUpRight className="h-3.5 w-3.5" />
      </a>
    </section>
  );
}

function GrowthCard({ growth, days, onDays, className = "" }: { growth: any; days: Range; onDays: (d: Range) => void; className?: string }) {
  const data = useMemo(() => {
    const byDate = new Map<string, any>();
    for (const row of growth?.company_series || []) {
      byDate.set(row.date, { date: row.date, companies: row.companies, contacts: 0 });
    }
    for (const row of growth?.contact_series || []) {
      const existing = byDate.get(row.date) || { date: row.date, companies: 0, contacts: 0 };
      byDate.set(row.date, { ...existing, contacts: row.contacts });
    }
    return [...byDate.values()].sort((a, b) => String(a.date).localeCompare(String(b.date)));
  }, [growth]);

  return (
    <section className={`vbase-card p-5 ${className}`}>
      <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold text-[var(--vbase-slate800)]">Database growth</h2>
          <p className="text-sm text-[var(--vbase-slate500)]">Records added in the selected window</p>
        </div>
        <div className="flex items-center gap-1 rounded-lg bg-[var(--vbase-bg-alt)] p-1">
          {([30, 90, 365] as Range[]).map((d) => (
            <button
              key={d}
              onClick={() => onDays(d)}
              aria-pressed={days === d}
              className={
                days === d
                  ? "rounded-md bg-[var(--vbase-bg)] px-2.5 py-1 text-xs font-semibold text-[var(--vbase-slate900)] shadow-sm"
                  : "rounded-md px-2.5 py-1 text-xs font-medium text-[var(--vbase-slate500)] hover:text-[var(--vbase-slate800)]"
              }
            >
              {d === 365 ? "1y" : `${d}d`}
            </button>
          ))}
        </div>
      </div>

      <div className="mb-2 flex items-center gap-4 text-xs text-[var(--vbase-slate500)]">
        <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-[var(--vbase-indigo)]" />Companies</span>
        <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-[var(--vbase-cyan)]" />Contacts</span>
      </div>

      {!data.length ? (
        <p className="py-10 text-center text-sm text-[var(--vbase-slate500)]">No records added in this window.</p>
      ) : (
        <div className="h-56">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={data}>
              <defs>
                <linearGradient id="dashCompanies" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="var(--vbase-indigo)" stopOpacity={0.25} />
                  <stop offset="95%" stopColor="var(--vbase-indigo)" stopOpacity={0} />
                </linearGradient>
                <linearGradient id="dashContacts" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="var(--vbase-cyan)" stopOpacity={0.25} />
                  <stop offset="95%" stopColor="var(--vbase-cyan)" stopOpacity={0} />
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--vbase-border)" vertical={false} />
              <XAxis dataKey="date" stroke="var(--vbase-slate400)" tick={{ fontSize: 10 }} tickLine={false} axisLine={false} minTickGap={24} />
              <YAxis stroke="var(--vbase-slate400)" tick={{ fontSize: 10 }} tickLine={false} axisLine={false} width={32} allowDecimals={false} />
              <Tooltip contentStyle={{ borderRadius: 8, border: "1px solid var(--vbase-border)", background: "var(--vbase-bg)", fontSize: 12 }} />
              <Area type="monotone" dataKey="companies" name="Companies" stroke="var(--vbase-indigo)" strokeWidth={2} fill="url(#dashCompanies)" />
              <Area type="monotone" dataKey="contacts" name="Contacts" stroke="var(--vbase-cyan)" strokeWidth={2} fill="url(#dashContacts)" />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      )}
    </section>
  );
}

function DistributionCard({ title, subtitle, data, keyName, fallback, color, footnote }: { title: string; subtitle: string; data: any; keyName: string; fallback: string; color: string; footnote?: string }) {
  const chartData = (data || [])
    .slice(0, 6)
    .map((d: any, i: number) => ({ name: d[keyName] || `${fallback} ${i + 1}`, count: d.count }));

  return (
    <section className="vbase-card p-5">
      <h2 className="text-base font-semibold text-[var(--vbase-slate800)]">{title}</h2>
      <p className="text-sm text-[var(--vbase-slate500)]">{subtitle}</p>
      {!chartData.length ? (
        <p className="py-10 text-center text-sm text-[var(--vbase-slate500)]">No data yet.</p>
      ) : (
        <div className="mt-3 h-44">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={chartData} layout="vertical" margin={{ left: 0, right: 8 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--vbase-border)" horizontal={false} />
              <XAxis type="number" stroke="var(--vbase-slate400)" tick={{ fontSize: 10 }} allowDecimals={false} />
              <YAxis dataKey="name" type="category" stroke="var(--vbase-slate400)" tick={{ fontSize: 11 }} width={104} />
              <Tooltip contentStyle={{ borderRadius: 8, border: "1px solid var(--vbase-border)", background: "var(--vbase-bg)", fontSize: 12 }} />
              <Bar dataKey="count" fill={color} radius={[0, 4, 4, 0]} name={keyName} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      )}
      {footnote ? <p className="mt-3 text-xs text-[var(--vbase-slate500)]">{footnote}</p> : null}
    </section>
  );
}

function IndustryCard({ data }: { data: any }) {
  const unset = data?.unset_count ?? 0;
  const total = data?.total_companies ?? 0;
  const percent = total ? Math.round((unset / total) * 100) : 0;
  const footnote = !total
    ? undefined
    : unset
      ? `${unset.toLocaleString()} of ${total.toLocaleString()} companies have no industry (${percent}%).`
      : `All ${total.toLocaleString()} companies have an industry.`;

  return <DistributionCard title="Companies by industry" subtitle="Top industries in your base" data={data?.industries} keyName="industry" fallback="Industry" color="var(--vbase-indigo)" footnote={footnote} />;
}

function DepartmentCard({ data }: { data: any }) {
  return <DistributionCard title="Contacts by department" subtitle="Where your contacts sit" data={data} keyName="department" fallback="Dept" color="var(--vbase-cyan)" />;
}

function LocationCard({ data }: { data: any }) {
  return <DistributionCard title="Contacts by location" subtitle="Top cities across contacts" data={data} keyName="city" fallback="City" color="var(--vbase-amber)" />;
}

function RecentActivityCard({ data }: { data: any }) {
  const items = (data || []).slice(0, 6);
  return (
    <section className="vbase-card flex flex-col p-5">
      <div className="mb-4 flex items-center justify-between">
        <h2 className="text-base font-semibold text-[var(--vbase-slate800)]">Recent activity</h2>
        <span className="text-xs text-[var(--vbase-slate500)]">Last 7 days</span>
      </div>
      {!items.length ? (
        <p className="py-8 text-center text-sm text-[var(--vbase-slate500)]">No recent activity.</p>
      ) : (
        <ul className="flex flex-col gap-1">
          {items.map((item: any) => (
            <li key={item.id} className="flex items-start gap-3 rounded-md px-2 py-2">
              <div className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[var(--vbase-indigo)]/10 text-[var(--vbase-indigo)]">
                <IconActivity className="h-3.5 w-3.5" />
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-sm text-[var(--vbase-slate800)]">{item.description || item.action}</p>
                <p className="text-xs capitalize text-[var(--vbase-slate500)]">
                  {(item.entity_type || "").replace(/_/g, " ")} · {item.entity_id}
                </p>
              </div>
              <span className="shrink-0 text-xs text-[var(--vbase-slate400)]">
                {item.created_at ? new Date(item.created_at).toLocaleDateString() : ""}
              </span>
            </li>
          ))}
        </ul>
      )}
      <a href="#/activity" className="mt-auto inline-flex items-center gap-1 pt-4 text-sm font-medium text-[var(--vbase-indigo)]">
        View all activity
        <IconArrowUpRight className="h-3.5 w-3.5" />
      </a>
    </section>
  );
}

function OnboardingCard() {
  return (
    <div className="vbase-card flex flex-col items-center justify-center gap-5 p-12 text-center">
      <div className="flex h-16 w-16 items-center justify-center rounded-full bg-[var(--vbase-indigo)]/10 text-[var(--vbase-indigo)]">
        <IconSparkles className="h-8 w-8" />
      </div>
      <div>
        <h2 className="text-lg font-semibold text-[var(--vbase-slate800)]">Import your first spreadsheet</h2>
        <p className="mx-auto mt-1 max-w-sm text-sm text-[var(--vbase-slate500)]">
          Add a CSV or Excel file with company or contact data to start building your B2B database.
        </p>
      </div>
      <a href="#/import" className="vbase-btn vbase-btn-primary">
        <IconBuilding2 className="h-4 w-4" />
        Open Import Center
      </a>
    </div>
  );
}
