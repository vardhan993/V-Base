import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import {
  ArrowRight,
  BarChart3,
  Check,
  CheckCircle2,
  CreditCard,
  Database,
  Kanban,
  Layers,
  Lock,
  Mail,
  Phone,
  Search,
  ShieldCheck,
  Sparkles,
  Target,
  Unlock,
  UserCheck,
  Users,
  X,
} from "lucide-react";
import { api } from "@/lib/api";
import type { PublicConfig } from "@/lib/types";
import { formatMoney, cn } from "@/lib/utils";
import { useAuth } from "@/lib/auth";
import { useI18n } from "@/lib/i18n";
import { BitsLogo } from "@/components/layout";
import { LanguageSwitcher, ThemeToggle } from "@/components/ui";

const MANUAL = [
  "Scattered spreadsheets and browser tabs.",
  "Manual research on many websites.",
  "Time-consuming lead collection.",
  "Difficult tracking and duplicate checks.",
  "Disconnected sales activities and follow-ups.",
];

const VBASE = [
  "Centralised prospect database.",
  "Structured lead intelligence and previews.",
  "Controlled contact unlocking, field by field.",
  "Integrated CRM with pipeline and tasks.",
  "Team collaboration with roles and audit logs.",
  "Credit tracking and transparent wallet ledger.",
  "Contributor earnings from verified leads.",
];

const FEATURES = [
  {
    icon: <Search className="h-5 w-5" />,
    title: "AI-assisted prospect discovery",
    body: "Search by role, company, domain, industry, location, seniority and more. Rule-based relevance sorts the best matches first.",
  },
  {
    icon: <Unlock className="h-5 w-5" />,
    title: "Field-by-field contact unlock",
    body: "Preview masked profiles first. Unlock only the email, phone, LinkedIn or contact name you need. Prices are set by the platform.",
  },
  {
    icon: <Mail className="h-5 w-5" />,
    title: "Protected contact previews",
    body: "Contact details stay masked on the server. Details are released only after a successful, server-authorized unlock.",
  },
  {
    icon: <Kanban className="h-5 w-5" />,
    title: "Complete CRM & pipeline",
    body: "Manage contacts, companies, leads, opportunities, tasks and activities. Drag deals through stages and never miss a follow-up.",
  },
  {
    icon: <Users className="h-5 w-5" />,
    title: "Team workspace",
    body: "Invite team members with role-based permissions. Share one credit wallet with per-member usage tracking and audit logs.",
  },
  {
    icon: <Sparkles className="h-5 w-5" />,
    title: "Practical AI assistance",
    body: "Rule-based lead scoring, duplicate detection, data-quality checks, follow-up suggestions and CRM activity summaries. No fake AI outputs.",
  },
  {
    icon: <Layers className="h-5 w-5" />,
    title: "Contributor programme",
    body: "Verified partners submit business leads and earn commission only when a contributed field is unlocked. Transparent tracking.",
  },
  {
    icon: <Database className="h-5 w-5" />,
    title: "Import, export & archive",
    body: "Import CSV and Excel data, detect duplicates, export authorized records, and archive or restore CRM records safely.",
  },
  {
    icon: <BarChart3 className="h-5 w-5" />,
    title: "Real dashboards",
    body: "Every dashboard shows real database data: wallet usage, unlock history, pipeline value, team activity and platform insights.",
  },
];

const FAQS = [
  ["How do credits work?", "Each workspace has a credit wallet. Every contact field has its own credit price set by the platform administrator. You select the fields you need, see the total before confirming, and only those fields are charged."],
  ["Why do I see masked information first?", "Protected contact details are masked on the server before they reach your browser. This lets you evaluate fit from role, company, industry and location before paying to reveal details you do not need."],
  ["Is there a Free plan?", "Yes. New workspaces start on the Free plan with a monthly credit allowance, limited previews, basic CRM and limited team seats. Paid plans add more credits, seats, exports, bulk unlock and support."],
  ["How do contributors earn?", "When a customer unlocks a contributed contact field, the configured partner commission is calculated on that field transaction only. Submitting, approving, listing or searching a lead never generates earnings."],
  ["Is my data isolated from other customers?", "Yes. Every record belongs to one workspace. The API checks your identity, membership and role for every read, write, export and search, and direct browser access to the database is denied."],
  ["How do I buy a paid plan?", "Choose a plan on the pricing page and submit a credit request from your workspace. V-Base currently allocates credits manually after an administrator verifies your payment. No online payment is taken automatically."],
  ["Does V-Base use paid AI services?", "No. AI-style features currently use transparent rule-based logic on your own workspace data. Expensive external AI services stay disabled until credentials and cost approval are provided."],
];

function Nav({ signedIn, companyName }: { signedIn: boolean; companyName: string }) {
  const { t } = useI18n();
  const scroll = (id: string) => document.getElementById(id)?.scrollIntoView({ behavior: "smooth" });
  return (
    <header className="sticky top-0 z-40 border-b border-slate-200/70 bg-white/75 backdrop-blur-xl">
      <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-4 px-4 sm:px-6">
        <Link to="/" className="flex items-center gap-2.5" aria-label={`${companyName} home`}>
          <BitsLogo />
        </Link>
        <nav className="hidden items-center gap-6 text-sm font-medium text-slate-500 lg:flex">
          <button onClick={() => scroll("why")} className="hover:text-indigo-700">{t("landing.why")}</button>
          <button onClick={() => scroll("how")} className="hover:text-indigo-700">{t("landing.how")}</button>
          <button onClick={() => scroll("features")} className="hover:text-indigo-700">{t("landing.features")}</button>
          <Link to="/pricing" className="hover:text-indigo-700">{t("landing.pricing")}</Link>
          <Link to="/help" className="hover:text-indigo-700">{t("landing.help")}</Link>
          <button onClick={() => scroll("faq")} className="hover:text-indigo-700">{t("landing.faq")}</button>
        </nav>
        <div className="flex items-center gap-2">
          <LanguageSwitcher />
          <ThemeToggle />
          {signedIn ? (
            <Link to="/app" className="rounded-xl bg-gradient-to-r from-blue-600 to-cyan-500 px-4 py-2 text-sm font-semibold text-white shadow-lg shadow-cyan-500/20 hover:brightness-110">
              {t("landing.openWorkspace")}
            </Link>
          ) : (
            <>
              <Link to="/login" className="hidden rounded-xl px-3 py-2 text-sm font-medium text-slate-500 hover:text-slate-900 sm:block">
                {t("landing.login")}
              </Link>
              <Link to="/signup" className="rounded-xl bg-gradient-to-r from-blue-600 to-cyan-500 px-4 py-2 text-sm font-semibold text-white shadow-lg shadow-cyan-500/20 hover:brightness-110">
                {t("landing.startFree")}
              </Link>
            </>
          )}
        </div>
      </div>
    </header>
  );
}

function DashboardPreview({ fieldPrices }: { fieldPrices: Record<string, number> }) {
  const rows = [
    { name: "R***** M****", title: "Founder & CEO", company: "PayNova", city: "Bengaluru, India", email: "r*****@paynova.com" },
    { name: "A**** K******", title: "Head of Partnerships", company: "FinLane", city: "Mumbai, India", email: "a*****@finlane.io" },
    { name: "S***** N***", title: "VP Sales", company: "LedgerOne", city: "Pune, India", email: "s*****@ledgerone.com" },
  ];
  const allPrice = (fieldPrices.fullName ?? 1) + (fieldPrices.email ?? 2) + (fieldPrices.phone ?? 3) + (fieldPrices.linkedin ?? 1);
  return (
    <div className="relative mx-auto mt-14 max-w-5xl animate-fade-up">
      <div className="absolute -inset-6 rounded-[2rem] bg-gradient-to-r from-cyan-500/20 via-blue-500/10 to-violet-500/20 blur-3xl" aria-hidden />
      <div className="glass-panel relative overflow-hidden rounded-3xl">
        <div className="flex items-center gap-2 border-b border-slate-200 px-4 py-3">
          <span className="h-2.5 w-2.5 rounded-full bg-red-400" />
          <span className="h-2.5 w-2.5 rounded-full bg-amber-400" />
          <span className="h-2.5 w-2.5 rounded-full bg-emerald-400" />
          <span className="ml-3 rounded-lg border border-slate-200 bg-white/60 px-2 py-0.5 text-[10px] font-medium text-slate-400">app.vbase — prospect discovery</span>
        </div>
        <div className="grid gap-4 p-4 sm:grid-cols-3 sm:p-6">
          <div className="space-y-3 sm:col-span-2">
            <div className="flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2 text-sm text-slate-400">
              <Search className="h-4 w-4" /> fintech founder india
              <span className="ml-auto rounded-lg bg-gradient-to-r from-blue-600 to-cyan-500 px-2 py-0.5 text-[10px] font-semibold text-white">Search</span>
            </div>
            {rows.map((p) => (
              <div key={p.company} className="rounded-2xl border border-slate-200 bg-white/60 p-3">
                <div className="flex flex-wrap items-center gap-3">
                  <span className="flex h-10 w-10 items-center justify-center rounded-full bg-gradient-to-br from-blue-500/30 to-violet-500/30 text-sm font-bold text-indigo-700">{p.name[0]}</span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold text-slate-900">{p.name} <span className="font-normal text-slate-400">· {p.title}</span></p>
                    <p className="truncate text-xs text-slate-500">{p.company} · {p.city}</p>
                    <div className="mt-1.5 flex flex-wrap gap-1.5 text-[10px]">
                      <span className="rounded-md bg-slate-100 px-1.5 py-0.5 font-mono text-slate-500">{p.email}</span>
                    </div>
                  </div>
                </div>
                <div className="mt-2.5 flex flex-wrap gap-1.5 border-t border-slate-200 pt-2.5 text-[10px]">
                  <span className="inline-flex items-center gap-1 rounded-lg bg-indigo-50 px-2 py-1 font-semibold text-indigo-700"><UserCheck className="h-3 w-3" /> Name · {fieldPrices.fullName ?? 1} cr</span>
                  <span className="inline-flex items-center gap-1 rounded-lg bg-indigo-50 px-2 py-1 font-semibold text-indigo-700"><Mail className="h-3 w-3" /> Email · {fieldPrices.email ?? 2} cr</span>
                  <span className="inline-flex items-center gap-1 rounded-lg bg-indigo-50 px-2 py-1 font-semibold text-indigo-700"><Phone className="h-3 w-3" /> Phone · {fieldPrices.phone ?? 3} cr</span>
                  <span className="inline-flex items-center gap-1 rounded-lg bg-indigo-50 px-2 py-1 font-semibold text-indigo-700"><Lock className="h-3 w-3" /> LinkedIn · {fieldPrices.linkedin ?? 1} cr</span>
                </div>
              </div>
            ))}
          </div>
          <div className="space-y-3">
            <div className="rounded-2xl bg-gradient-to-br from-blue-600 via-blue-500 to-violet-600 p-4 text-white shadow-xl shadow-blue-600/20">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-blue-100">Credit wallet</p>
              <p className="mt-1 text-3xl font-black">350</p>
              <p className="mt-1 text-xs text-blue-100">All fields from {allPrice} credits · only the fields you choose</p>
            </div>
            <div className="rounded-2xl border border-slate-200 bg-white/60 p-4">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Pipeline</p>
              {[
                ["Proposal", 68],
                ["Negotiation", 45],
                ["Won", 86],
              ].map(([stage, width]) => (
                <div key={String(stage)} className="mt-2">
                  <div className="flex justify-between text-[11px] text-slate-500"><span>{stage}</span><span>{width}%</span></div>
                  <div className="mt-1 h-1.5 rounded-full bg-slate-100"><div className="h-1.5 rounded-full bg-gradient-to-r from-blue-500 to-cyan-400" style={{ width: `${width}%` }} /></div>
                </div>
              ))}
            </div>
            <div className="rounded-2xl border border-slate-200 bg-white/60 p-4">
              <p className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400"><Sparkles className="h-3.5 w-3.5 text-indigo-500" /> Lead quality score</p>
              <p className="mt-1.5 text-2xl font-black text-slate-900">84<span className="text-sm text-slate-400"> / 100</span></p>
              <p className="mt-1 text-[10px] text-slate-400">Rule-based score from your workspace fields. Example preview only.</p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function SectionHeading({ eyebrow, title, body }: { eyebrow: string; title: string; body?: string }) {
  return (
    <div className="mx-auto max-w-2xl text-center">
      <p className="text-xs font-bold uppercase tracking-[0.22em] text-indigo-600">{eyebrow}</p>
      <h2 className="mt-2 text-3xl font-black tracking-tight text-slate-900 sm:text-4xl">{title}</h2>
      {body && <p className="mt-3 text-base leading-relaxed text-slate-500">{body}</p>}
    </div>
  );
}

function PlanSection({ config, signedIn }: { config: PublicConfig | null; signedIn: boolean }) {
  const { t } = useI18n();
  if (!config) return null;
  const packages = config.packages.slice(0, 4);
  const free = config.freePlan;
  const fp = config.fieldPrices || { fullName: 1, email: 2, phone: 3, linkedin: 1 };
  return (
    <section id="pricing" className="px-4 py-20 sm:px-6">
      <SectionHeading
        eyebrow="Free plan and pricing"
        title="Start free. Upgrade when your business needs grow."
        body="Every plan includes prospect discovery, masked previews, the credit wallet and the core CRM. Paid plans add more credits, seats, exports and support."
      />
      <div className="mx-auto mt-12 grid max-w-6xl gap-5 sm:grid-cols-2 lg:grid-cols-4">
        {free?.enabled !== false && (
          <div className="glass-panel flex flex-col rounded-2xl p-6">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">{t("common.freePlan")}</h3>
              <span className="rounded-full bg-emerald-50 px-2.5 py-1 text-[10px] font-bold text-emerald-700">Free</span>
            </div>
            <p className="mt-2 text-3xl font-black text-slate-900">₹0</p>
            <p className="mt-1 text-xs text-slate-400">No card needed · monthly credit reset</p>
            <ul className="mt-5 flex-1 space-y-2 text-sm text-slate-600">
              <li className="flex gap-2"><Check className="h-4 w-4 shrink-0 text-emerald-500" /> {free?.monthlyCredits ?? config.starterCredits} free credits per month</li>
              <li className="flex gap-2"><Check className="h-4 w-4 shrink-0 text-emerald-500" /> {free?.searchLimitPerDay ?? 100} prospect searches per day</li>
              <li className="flex gap-2"><Check className="h-4 w-4 shrink-0 text-emerald-500" /> {free?.seats ?? 2} team seats</li>
              <li className="flex gap-2"><Check className="h-4 w-4 shrink-0 text-emerald-500" /> Basic CRM and saved leads</li>
              <li className="flex gap-2"><Check className="h-4 w-4 shrink-0 text-emerald-500" /> Upgrade prompts at limits</li>
            </ul>
            <Link to={signedIn ? "/app/credits" : "/signup"} className="mt-6 rounded-xl bg-gradient-to-r from-blue-600 to-cyan-500 px-4 py-2.5 text-center text-sm font-semibold text-white shadow-lg shadow-cyan-500/20">
              {signedIn ? t("landing.openWorkspace") : t("landing.startFree")}
            </Link>
          </div>
        )}
        {packages.map((p) => (
          <div key={p.id} className={cn("glass-panel premium-card relative flex flex-col rounded-2xl p-6", p.popular && "border-2 border-indigo-500 shadow-2xl shadow-cyan-500/10")}>
            {p.popular && <span className="absolute -top-3 left-1/2 -translate-x-1/2 rounded-full bg-gradient-to-r from-blue-600 to-cyan-500 px-3 py-1 text-[11px] font-semibold text-white">Most popular</span>}
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">{p.name}</h3>
            <p className="mt-2 text-3xl font-black text-slate-900">{formatMoney(p.price, p.currency)}</p>
            <p className="mt-1 text-xs text-slate-400">+ applicable taxes · valid {p.validityDays} days</p>
            <ul className="mt-5 flex-1 space-y-2 text-sm text-slate-600">
              <li className="flex gap-2"><Check className="h-4 w-4 shrink-0 text-emerald-500" /> {p.credits.toLocaleString()} unlock credits</li>
              <li className="flex gap-2"><Check className="h-4 w-4 shrink-0 text-emerald-500" /> {p.seats} user seats</li>
              {p.features.slice(0, 4).map((f) => (
                <li key={f} className="flex gap-2"><Check className="h-4 w-4 shrink-0 text-emerald-500" /> {f}</li>
              ))}
            </ul>
            <Link to={signedIn ? "/app/credits" : "/signup"} className={cn("mt-6 rounded-xl px-4 py-2.5 text-center text-sm font-semibold", p.popular ? "bg-gradient-to-r from-blue-600 to-cyan-500 text-white" : "border border-slate-300 text-slate-700 hover:border-indigo-400")}>
              {signedIn ? t("common.viewPlans") : t("landing.startFree")}
            </Link>
          </div>
        ))}
      </div>
      <div className="mx-auto mt-8 flex max-w-3xl flex-wrap items-center justify-center gap-x-5 gap-y-2 text-center text-xs text-slate-500">
        <span className="inline-flex items-center gap-1.5"><UserCheck className="h-3.5 w-3.5 text-indigo-500" /> Contact name: {fp.fullName} credits</span>
        <span className="inline-flex items-center gap-1.5"><Mail className="h-3.5 w-3.5 text-indigo-500" /> Email: {fp.email} credits</span>
        <span className="inline-flex items-center gap-1.5"><Phone className="h-3.5 w-3.5 text-indigo-500" /> Phone: {fp.phone} credits</span>
        <span className="inline-flex items-center gap-1.5"><Lock className="h-3.5 w-3.5 text-indigo-500" /> LinkedIn: {fp.linkedin} credits</span>
      </div>
      <div className="mt-5 text-center">
        <Link to="/pricing" className="inline-flex items-center gap-1 text-sm font-semibold text-indigo-600 hover:text-indigo-700">
          Compare all plans <ArrowRight className="h-4 w-4" />
        </Link>
      </div>
      <p className="mx-auto mt-3 max-w-2xl text-center text-xs text-slate-400">
        Prices are set by the platform administrator. Online payment is not enabled yet; credits are allocated after manual payment verification.
      </p>
    </section>
  );
}

export function LandingPage() {
  const { me } = useAuth();
  const { t } = useI18n();
  const [config, setConfig] = useState<PublicConfig | null>(null);
  const signedIn = Boolean(me);
  useEffect(() => {
    api.get<{ config: PublicConfig }>("/public/config").then((r) => setConfig(r.config)).catch(() => undefined);
  }, []);
  const companyName = config?.companyName || "V-Base";
  const fieldPrices = config?.fieldPrices || { fullName: 1, email: 2, phone: 3, linkedin: 1 };

  return (
    <div className="min-h-screen text-slate-900">
      <Nav signedIn={signedIn} companyName={companyName} />

      {/* Hero */}
      <section className="vbase-hero-glow relative overflow-hidden px-4 pb-20 pt-16 sm:px-6 sm:pt-24">
        <div className="vbase-grid-bg pointer-events-none absolute inset-0 opacity-80" aria-hidden />
        <div className="relative mx-auto max-w-4xl text-center">
          <p className="ai-pill mx-auto flex w-fit items-center gap-2 rounded-full px-3.5 py-1.5 text-xs font-semibold text-indigo-700">
            <Sparkles className="h-3.5 w-3.5" /> {t("landing.headline")}
          </p>
          <h1 className="mt-6 text-4xl font-black leading-[1.08] tracking-tight text-slate-900 sm:text-6xl">
            Your Business Data.
            <br />
            <span className="ai-gradient-text">One Powerful Base.</span>
          </h1>
          <p className="mt-4 text-sm font-bold uppercase tracking-[0.18em] text-indigo-600 sm:text-base">Discover. Unlock. Connect. Convert.</p>
          <p className="mx-auto mt-5 max-w-2xl text-base leading-relaxed text-slate-500 sm:text-lg">{t("landing.subtitle")}</p>
          <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
            <Link to={signedIn ? "/app" : "/signup"} className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-blue-600 via-blue-500 to-cyan-500 px-6 py-3.5 text-base font-semibold text-white shadow-xl shadow-cyan-500/25 transition-transform hover:scale-[1.02]">
              {signedIn ? t("landing.openWorkspace") : t("landing.startFree")} <ArrowRight className="h-4 w-4" />
            </Link>
            <button onClick={() => document.getElementById("why")?.scrollIntoView({ behavior: "smooth" })} className="rounded-xl border border-slate-300 px-6 py-3.5 text-base font-semibold text-slate-700 hover:border-indigo-400 hover:text-indigo-700">
              Explore V-Base
            </button>
          </div>
          <p className="mt-4 text-xs text-slate-400">
            Free plan includes {config?.freePlan?.monthlyCredits ?? config?.starterCredits ?? 20} monthly credits · {config?.freePlan?.seats ?? 2} seats · no payment details required.
          </p>
        </div>
        <DashboardPreview fieldPrices={fieldPrices} />
      </section>

      {/* Comparison */}
      <section id="why" className="px-4 py-20 sm:px-6">
        <SectionHeading
          eyebrow="Manual process vs V-Base"
          title="Replace scattered research with one connected workflow"
          body="See the difference between manual prospecting and a structured, AI-assisted prospect intelligence and CRM platform."
        />
        <div className="mx-auto mt-12 grid max-w-6xl gap-6 lg:grid-cols-2">
          <div className="glass-panel rounded-2xl border-red-200/60 p-6 sm:p-8">
            <div className="flex items-center gap-2">
              <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-red-50 text-red-600"><X className="h-5 w-5" /></span>
              <h3 className="text-lg font-bold text-slate-900">{t("landing.manual")}</h3>
            </div>
            <ul className="mt-5 space-y-3">
              {MANUAL.map((item) => (
                <li key={item} className="flex items-start gap-2.5 text-sm text-slate-500">
                  <X className="mt-0.5 h-4 w-4 shrink-0 text-red-500" /> {item}
                </li>
              ))}
            </ul>
          </div>
          <div className="glass-panel rounded-2xl border-2 border-indigo-500/60 p-6 shadow-2xl shadow-cyan-500/10 sm:p-8">
            <div className="flex items-center gap-2">
              <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-blue-600 to-cyan-500 text-white"><Sparkles className="h-5 w-5" /></span>
              <h3 className="text-lg font-bold text-slate-900">{t("landing.vbase")}</h3>
            </div>
            <ul className="mt-5 space-y-3">
              {VBASE.map((item) => (
                <li key={item} className="flex items-start gap-2.5 text-sm font-medium text-slate-700">
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-indigo-500" /> {item}
                </li>
              ))}
            </ul>
          </div>
        </div>
        <p className="mx-auto mt-4 max-w-2xl text-center text-xs text-slate-400">
          Workflow comparison only. V-Base does not claim specific time savings or guaranteed results.
        </p>
      </section>

      {/* How it works */}
      <section id="how" className="px-4 py-20 sm:px-6">
        <SectionHeading eyebrow="How V-Base works" title="From search to customer in four steps" />
        <div className="mx-auto mt-12 grid max-w-6xl gap-5 sm:grid-cols-2 lg:grid-cols-4">
          {[
            { icon: <Search className="h-5 w-5" />, step: "01", title: "Find prospects", body: "Search the prospect base with smart filters for role, industry, location, company size and more." },
            { icon: <Lock className="h-5 w-5" />, step: "02", title: "Preview protected contacts", body: "See masked names, emails, phones and LinkedIn links before you spend anything." },
            { icon: <CreditCard className="h-5 w-5" />, step: "03", title: "Unlock only what you need", body: "Choose individual fields and see the total first. Locked fields stay masked. No double charging." },
            { icon: <Target className="h-5 w-5" />, step: "04", title: "Manage and convert", body: "Add to CRM, track pipeline stages, schedule follow-ups and collaborate with your team." },
          ].map((s) => (
            <div key={s.step} className="glass-panel premium-card rounded-2xl p-6">
              <div className="flex items-center justify-between">
                <span className="ai-pill flex h-10 w-10 items-center justify-center rounded-xl text-indigo-500">{s.icon}</span>
                <span className="text-xs font-black tracking-widest text-slate-400">{s.step}</span>
              </div>
              <h3 className="mt-4 text-base font-bold text-slate-900">{s.title}</h3>
              <p className="mt-1.5 text-sm leading-relaxed text-slate-500">{s.body}</p>
            </div>
          ))}
        </div>
      </section>

      {/* Features */}
      <section id="features" className="px-4 py-20 sm:px-6">
        <SectionHeading
          eyebrow="Features"
          title="Everything you need to discover, unlock and convert"
          body="Built for recruiters, lead-generation agencies, sales teams, consultants and founders. One platform, clear pricing, real data."
        />
        <div className="mx-auto mt-12 grid max-w-6xl gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {FEATURES.map((f) => (
            <div key={f.title} className="glass-panel premium-card rounded-2xl p-6">
              <span className="ai-pill flex h-10 w-10 items-center justify-center rounded-xl text-indigo-500">{f.icon}</span>
              <h3 className="mt-4 text-base font-bold text-slate-900">{f.title}</h3>
              <p className="mt-2 text-sm leading-relaxed text-slate-500">{f.body}</p>
            </div>
          ))}
          <div className="relative overflow-hidden rounded-2xl bg-gradient-to-br from-blue-600 via-blue-500 to-violet-600 p-6 text-white shadow-2xl shadow-blue-600/25">
            <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-white/15"><ShieldCheck className="h-5 w-5" /></span>
            <h3 className="mt-4 text-base font-bold">Security and privacy</h3>
            <p className="mt-2 text-sm leading-relaxed text-blue-100">
              Firebase Authentication, verified tokens, server-side authorization, strict workspace isolation and database rules that deny direct browser access.
            </p>
            <Link to={signedIn ? "/app" : "/signup"} className="mt-4 inline-flex items-center gap-1 text-sm font-semibold text-white underline">
              Open your workspace <ArrowRight className="h-4 w-4" />
            </Link>
          </div>
        </div>
      </section>

      <PlanSection config={config} signedIn={signedIn} />

      {/* Security + support */}
      <section className="px-4 py-16 sm:px-6">
        <div className="mx-auto grid max-w-6xl gap-6 lg:grid-cols-3">
          <div className="glass-panel rounded-2xl p-6">
            <ShieldCheck className="h-6 w-6 text-indigo-500" />
            <h3 className="mt-3 text-base font-bold">Protected by design</h3>
            <p className="mt-2 text-sm text-slate-500">Masked data leaves the server first. Each field is released only after a successful, server-authorized unlock.</p>
          </div>
          <div className="glass-panel rounded-2xl p-6">
            <Lock className="h-6 w-6 text-indigo-500" />
            <h3 className="mt-3 text-base font-bold">Workspace isolation</h3>
            <p className="mt-2 text-sm text-slate-500">Every query is scoped to your workspace. Changing a URL, an ID or a request body cannot reach another customer's records.</p>
          </div>
          <div className="glass-panel rounded-2xl p-6">
            <Users className="h-6 w-6 text-indigo-500" />
            <h3 className="mt-3 text-base font-bold">Support built in</h3>
            <p className="mt-2 text-sm text-slate-500">Submit tickets from inside the workspace, track status and priority, and read replies from the support team.</p>
            <Link to="/help" className="mt-3 inline-flex items-center gap-1 text-sm font-semibold text-indigo-600">
              Visit the Help Center <ArrowRight className="h-4 w-4" />
            </Link>
          </div>
        </div>
      </section>

      {/* FAQ */}
      <section id="faq" className="px-4 py-20 sm:px-6">
        <SectionHeading eyebrow="Frequently asked questions" title="Answers before you start" />
        <div className="mx-auto mt-10 max-w-3xl space-y-3">
          {FAQS.map(([q, a]) => (
            <details key={q} className="glass-panel group rounded-2xl p-4">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-4 text-sm font-semibold text-slate-800">
                {q}
                <span className="text-slate-400 transition-transform group-open:rotate-45">+</span>
              </summary>
              <p className="mt-3 text-sm leading-relaxed text-slate-500">{a}</p>
            </details>
          ))}
        </div>
      </section>

      {/* Final CTA */}
      <section className="px-4 py-20 sm:px-6">
        <div className="relative mx-auto max-w-5xl overflow-hidden rounded-3xl bg-gradient-to-r from-blue-600 via-blue-500 to-violet-600 px-6 py-14 text-center shadow-2xl shadow-blue-600/25 sm:px-10">
          <div className="vbase-grid-bg pointer-events-none absolute inset-0 opacity-30" aria-hidden />
          <div className="relative">
            <h2 className="text-3xl font-black text-white sm:text-4xl">{t("landing.finalTitle")}</h2>
            <p className="mx-auto mt-3 max-w-xl text-blue-100">{t("landing.finalBody")}</p>
            <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
              <Link to={signedIn ? "/app" : "/signup"} className="inline-flex items-center gap-2 rounded-xl bg-white px-6 py-3.5 text-base font-semibold text-indigo-700 hover:bg-blue-50">
                {signedIn ? t("landing.openWorkspace") : t("landing.startFree")} <ArrowRight className="h-4 w-4" />
              </Link>
              <Link to="/pricing" className="rounded-xl border border-white/40 px-6 py-3.5 text-base font-semibold text-white hover:bg-white/10">
                {t("landing.pricing")}
              </Link>
            </div>
          </div>
        </div>
      </section>

      {/* Footer */}
      <footer className="border-t border-slate-200 px-4 py-10 sm:px-6">
        <div className="mx-auto flex max-w-6xl flex-col items-center justify-between gap-4 text-center text-xs text-slate-400 sm:flex-row sm:text-left">
          <div>
            <p className="font-bold text-slate-700">{companyName}</p>
            <p className="mt-0.5">{t("landing.tagline")}</p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-4">
            <Link to="/pricing" className="hover:text-indigo-600">{t("landing.pricing")}</Link>
            <Link to="/help" className="hover:text-indigo-600">{t("landing.help")}</Link>
            <Link to="/legal/privacy" className="hover:text-indigo-600">Privacy</Link>
            <Link to="/legal/terms" className="hover:text-indigo-600">Terms</Link>
            <Link to="/legal/acceptableUse" className="hover:text-indigo-600">Acceptable use</Link>
            <Link to="/legal/refund" className="hover:text-indigo-600">Refunds</Link>
            <Link to="/legal/dataHandling" className="hover:text-indigo-600">Data handling</Link>
          </div>
        </div>
        <p className="mx-auto mt-6 max-w-4xl text-center text-[11px] text-slate-400">
          V-Base is a B2B prospect intelligence and CRM workspace. Customers must follow applicable outreach, privacy and data-protection laws.
          {config?.supportEmail ? ` Support: ${config.supportEmail}` : ""}
        </p>
      </footer>
    </div>
  );
}
