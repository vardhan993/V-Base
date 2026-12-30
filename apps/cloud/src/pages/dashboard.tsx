import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import {
  ArrowRight,
  Building2,
  CheckCircle2,
  Circle,
  Clock,
  Kanban,
  ListChecks,
  Search,
  Sparkles,
  Target,
  Unlock,
  Users,
  Wallet,
  X,
} from "lucide-react";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { Alert, Badge, Card, PageLoader, Skeleton, StatCard, buttonClasses, statusTone } from "@/components/ui";
import { formatDate } from "@/lib/utils";

interface Overview {
  counts: { contacts: number; companies: number; leads: number; deals: number; tasksOpen: number; tasksOverdue: number; unlocks: number };
  leadsByStatus: Record<string, number>;
  pipelineByStage: Record<string, { count: number; value: number }>;
  openPipelineValue: number;
  recentActivities: Array<Record<string, unknown>>;
  upcomingTasks: Array<Record<string, unknown>>;
}

const CHECKLIST = [
  { key: "search", title: "Run your first prospect search", body: "Use Discover to search by role, company, industry or location. Only masked data is shown until you unlock.", to: "/app/prospects" },
  { key: "mask", title: "Understand masked previews", body: "Names, emails, phones and LinkedIn links are masked before they reach your browser.", to: "/app/prospects" },
  { key: "credits", title: "Learn how credits work", body: "An unlock costs the credits shown on the card. Already unlocked prospects are never charged twice.", to: "/app/credits" },
  { key: "crm", title: "Manage unlocked prospects in CRM", body: "Add unlocked contacts to your CRM, track leads and move deals on the pipeline board.", to: "/app/contacts" },
  { key: "team", title: "Invite your team (optional)", body: "Invite colleagues and assign roles: admin, manager, sales or read-only.", to: "/app/team" },
];

export function DashboardPage() {
  const { me } = useAuth();
  const [params] = useSearchParams();
  const [overview, setOverview] = useState<Overview | null>(null);
  const [error, setError] = useState("");
  const [showChecklist, setShowChecklist] = useState(params.get("welcome") === "1");
  const [doneKeys, setDoneKeys] = useState<string[]>(() => {
    try {
      return JSON.parse(localStorage.getItem("vbase:checklist") || "[]") as string[];
    } catch {
      return [];
    }
  });

  useEffect(() => {
    api
      .get<Overview>("/crm/overview")
      .then(setOverview)
      .catch((e) => setError(e.message || "Could not load the dashboard."));
    const dismissed = localStorage.getItem("vbase:onboarding-done") === "1";
    if (!dismissed) setShowChecklist(true);
  }, []);

  const toggle = (key: string) => {
    const next = doneKeys.includes(key) ? doneKeys.filter((k) => k !== key) : [...doneKeys, key];
    setDoneKeys(next);
    localStorage.setItem("vbase:checklist", JSON.stringify(next));
  };

  const dismissChecklist = () => {
    localStorage.setItem("vbase:onboarding-done", "1");
    setShowChecklist(false);
  };

  if (!me?.org) return null;
  const firstName = (me.user.name || me.user.email || "").split(" ")[0] || "there";
  const balance = me.wallet?.balance ?? me.org.creditBalance ?? 0;
  const role = me.role || "viewer";
  const canViewCredits = role === "owner" || role === "admin" || role === "manager";

  return (
    <div>
      <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">Welcome back, {firstName}</h1>
          <p className="mt-1 text-sm text-slate-500">{me.org.name} · {me.org.usage?.searches || 0} searches, {me.org.usage?.unlocks || 0} unlocks today</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link to="/app/prospects" className={buttonClasses("primary")}><Search className="h-4 w-4" /> Discover prospects</Link>
          {canViewCredits && <Link to="/app/credits" className={buttonClasses("outline")}><Wallet className="h-4 w-4" /> {balance.toLocaleString()} credits</Link>}
        </div>
      </div>

      {error && <Alert tone="error" className="mb-4">{error}</Alert>}

      {showChecklist && (
        <Card className="mb-6 overflow-hidden">
          <div className="flex items-start justify-between gap-4 border-b border-slate-100 bg-gradient-to-r from-indigo-50 to-violet-50 p-5">
            <div>
              <p className="flex items-center gap-2 text-sm font-bold text-indigo-900"><Sparkles className="h-4 w-4" /> Guided onboarding checklist</p>
              <p className="mt-1 text-xs text-indigo-700">Complete these steps to get the most from V-Base. Your progress is saved on this device.</p>
            </div>
            <button onClick={dismissChecklist} className="rounded-lg p-1 text-indigo-400 hover:bg-white/70 hover:text-indigo-700" aria-label="Dismiss checklist">
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="divide-y divide-slate-100">
            {(canViewCredits ? CHECKLIST : CHECKLIST.filter((item) => item.key !== "credits")).map((item) => {
              const done = doneKeys.includes(item.key);
              return (
                <div key={item.key} className="flex items-start gap-3 p-4">
                  <button onClick={() => toggle(item.key)} aria-label={done ? "Mark as not done" : "Mark as done"} className={done ? "text-emerald-500" : "text-slate-300 hover:text-indigo-500"}>
                    {done ? <CheckCircle2 className="h-5 w-5" /> : <Circle className="h-5 w-5" />}
                  </button>
                  <div className="min-w-0 flex-1">
                    <p className={`text-sm font-semibold ${done ? "text-slate-400 line-through" : "text-slate-800"}`}>{item.title}</p>
                    <p className="mt-0.5 text-xs text-slate-500">{item.body}</p>
                  </div>
                  <Link to={item.to} className="text-xs font-semibold text-indigo-600 hover:text-indigo-800">Open</Link>
                </div>
              );
            })}
          </div>
          <div className="flex items-center justify-between bg-slate-50 px-4 py-3 text-xs text-slate-500">
            <span>{doneKeys.length} of {CHECKLIST.length} done</span>
            <button onClick={dismissChecklist} className="font-semibold text-indigo-600">Dismiss</button>
          </div>
        </Card>
      )}

      {!overview && !error ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {Array.from({ length: 8 }).map((_, i) => <Skeleton key={i} className="h-24" />)}
        </div>
      ) : overview ? (
        <>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <StatCard label="Credits" value={balance.toLocaleString()} hint={`Unlock cost: ${me.platform.unlockCost} credits`} icon={<Wallet className="h-4 w-4" />} />
            <StatCard label="Unlocked prospects" value={overview.counts.unlocks} hint="Available to your workspace" icon={<Unlock className="h-4 w-4" />} />
            <StatCard label="Contacts" value={overview.counts.contacts} hint={`${overview.counts.companies} companies`} icon={<Users className="h-4 w-4" />} />
            <StatCard label="Open pipeline" value={overview.openPipelineValue.toLocaleString()} hint={`${overview.counts.deals} opportunities`} icon={<Kanban className="h-4 w-4" />} />
            <StatCard label="Leads" value={overview.counts.leads} icon={<Target className="h-4 w-4" />} />
            <StatCard label="Open tasks" value={overview.counts.tasksOpen} hint={`${overview.counts.tasksOverdue} overdue`} icon={<ListChecks className="h-4 w-4" />} />
            <StatCard label="Companies" value={overview.counts.companies} icon={<Building2 className="h-4 w-4" />} />
            <StatCard label="Plan" value={<span className="capitalize">{me.org.planId}</span>} hint={me.org.exportAllowed ? "Exports enabled" : "Exports not included"} icon={<Sparkles className="h-4 w-4" />} />
          </div>

          <div className="mt-6 grid gap-6 lg:grid-cols-3">
            {me.org.planId === "free" && (
              <Card className="p-5">
                <div className="flex items-center justify-between">
                  <h2 className="text-base font-bold text-slate-900">Free plan usage</h2>
                  <Badge tone="green">Free plan</Badge>
                </div>
                <div className="mt-3 grid grid-cols-2 gap-3 text-sm">
                  <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                    <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">Remaining credits</p>
                    <p className="mt-1 text-2xl font-black text-slate-900">{balance}</p>
                    <p className="text-[11px] text-slate-400">of {me.platform.freePlan.monthlyCredits} monthly</p>
                  </div>
                  <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                    <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">Monthly reset</p>
                    <p className="mt-1 text-sm font-bold text-slate-800">
                      {formatDate(new Date(Date.UTC(new Date().getFullYear(), new Date().getMonth() + 1, 1)).toISOString())}
                    </p>
                    <p className="text-[11px] text-slate-400">Free credits reset each month</p>
                  </div>
                </div>
                <ul className="mt-3 space-y-1.5 text-xs text-slate-500">
                  <li>• {me.platform.freePlan.searchLimitPerDay} searches and {me.platform.freePlan.unlockLimitPerDay} unlocks per day</li>
                  <li>• {me.org.seatLimit} team seats · {me.platform.freePlan.savedLeads} saved leads · basic CRM · free credits reset each month</li>
                </ul>
                <Link to="/app/credits?tab=packages" className={buttonClasses("primary", "sm", "mt-4 w-full")}>Upgrade plan</Link>
              </Card>
            )}
            <Card className="p-5">
              <h2 className="flex items-center gap-2 text-base font-bold text-slate-900"><Sparkles className="h-4 w-4 text-indigo-500" /> Suggested next steps</h2>
              <p className="mt-1 text-xs text-slate-400">Rule-based suggestions from your workspace data. No external AI service is called.</p>
              <ul className="mt-3 space-y-2 text-sm text-slate-600">
                {overview.counts.tasksOverdue > 0 && <li>• {overview.counts.tasksOverdue} overdue task(s): follow up today.</li>}
                {(overview.leadsByStatus["New"] || 0) > 0 && <li>• {overview.leadsByStatus["New"]} new lead(s) need first contact.</li>}
                {overview.openPipelineValue > 0 && <li>• Review {overview.counts.deals} open deal(s) and update next steps.</li>}
                {overview.counts.unlocks === 0 && <li>• Unlock only the contact fields you need in Discover.</li>}
                {overview.counts.leads === 0 && <li>• Create your first lead from an unlocked prospect.</li>}
                {balance <= 5 && <li>• Credits are low: compare plans on the Credits page.</li>}
                {overview.counts.tasksOverdue === 0 && (overview.leadsByStatus["New"] || 0) === 0 && overview.openPipelineValue === 0 && overview.counts.unlocks > 0 && balance > 5 && (
                  <li>• Pipeline looks healthy. Add follow-up tasks from the Tasks page.</li>
                )}
              </ul>
              <div className="mt-4 flex flex-wrap gap-2">
                <Link to="/app/tasks" className={buttonClasses("outline", "sm")}>Open tasks</Link>
                <Link to="/app/leads" className={buttonClasses("outline", "sm")}>Open leads</Link>
              </div>
            </Card>
            <Card className="p-5 lg:col-span-2">
              <div className="mb-4 flex items-center justify-between">
                <h2 className="text-base font-bold text-slate-900">Sales pipeline</h2>
                <Link to="/app/pipeline" className="text-xs font-semibold text-indigo-600">Open board <ArrowRight className="inline h-3 w-3" /></Link>
              </div>
              {Object.keys(overview.pipelineByStage).length === 0 ? (
                <p className="rounded-xl border border-dashed border-slate-200 p-6 text-center text-sm text-slate-400">No opportunities yet. Create your first deal in the pipeline.</p>
              ) : (
                <div className="space-y-3">
                  {Object.entries(overview.pipelineByStage).map(([stage, data]) => {
                    const max = Math.max(...Object.values(overview.pipelineByStage).map((s) => s.value), 1);
                    return (
                      <div key={stage}>
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-semibold text-slate-600">{stage}</span>
                          <span className="text-slate-400">{data.count} deals · {data.value.toLocaleString()}</span>
                        </div>
                        <div className="mt-1 h-2 rounded-full bg-slate-100">
                          <div className="h-2 rounded-full bg-gradient-to-r from-indigo-500 to-violet-500" style={{ width: `${Math.max(4, (data.value / max) * 100)}%` }} />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
              <div className="mt-6 border-t border-slate-100 pt-4">
                <h3 className="mb-3 text-sm font-bold text-slate-900">Leads by status</h3>
                {Object.keys(overview.leadsByStatus).length === 0 ? (
                  <p className="text-sm text-slate-400">No leads yet.</p>
                ) : (
                  <div className="flex flex-wrap gap-2">
                    {Object.entries(overview.leadsByStatus).map(([status, count]) => (
                      <Badge key={status} tone={statusTone(status)}>{status}: {count}</Badge>
                    ))}
                  </div>
                )}
              </div>
            </Card>

            <Card className="p-5">
              <div className="mb-4 flex items-center justify-between">
                <h2 className="text-base font-bold text-slate-900">Upcoming tasks</h2>
                <Link to="/app/tasks" className="text-xs font-semibold text-indigo-600">All tasks</Link>
              </div>
              {overview.upcomingTasks.length === 0 ? (
                <p className="text-sm text-slate-400">No open tasks. New leads create follow-up tasks automatically.</p>
              ) : (
                <ul className="space-y-2.5">
                  {overview.upcomingTasks.map((t) => (
                    <li key={String(t.id)} className="rounded-xl border border-slate-100 p-3">
                      <p className="text-sm font-semibold text-slate-800">{String(t.title || "")}</p>
                      <p className="mt-0.5 flex items-center gap-1 text-xs text-slate-500"><Clock className="h-3 w-3" /> Due {formatDate(t.dueDate)} · {String(t.type || "")}</p>
                    </li>
                  ))}
                </ul>
              )}
              <div className="mt-6 border-t border-slate-100 pt-4">
                <h3 className="mb-3 text-sm font-bold text-slate-900">Recent activity</h3>
                {overview.recentActivities.length === 0 ? (
                  <p className="text-sm text-slate-400">No activity logged yet.</p>
                ) : (
                  <ul className="space-y-2">
                    {overview.recentActivities.slice(0, 5).map((a) => (
                      <li key={String(a.id)} className="text-xs text-slate-500">
                        <span className="font-semibold text-slate-700">{String(a.subject || a.type || "Activity")}</span> · {formatDate(a.occurredAt || a.createdAt)}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </Card>
          </div>
        </>
      ) : (
        <PageLoader />
      )}
    </div>
  );
}
