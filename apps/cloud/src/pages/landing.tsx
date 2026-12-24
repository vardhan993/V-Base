import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import {
  ArrowRight,
  Check,
  CheckCircle2,
  Clock,
  CreditCard,
  Database,
  FileSpreadsheet,
  Filter,
  Kanban,
  Layers,
  Lock,
  Mail,
  Search,
  ShieldCheck,
  Sparkles,
  Target,
  Unlock,
  Users,
  X,
  Zap,
} from "lucide-react";
import { api } from "@/lib/api";
import type { PublicConfig } from "@/lib/types";
import { formatMoney, cn } from "@/lib/utils";
import { useAuth } from "@/lib/auth";
import { BitsLogo } from "@/components/layout";

const MANUAL = [
  "Search across multiple websites.",
  "Open countless browser tabs.",
  "Copy and paste contact details.",
  "Maintain separate spreadsheets.",
  "Manually check duplicate contacts.",
  "Search for missing phone numbers.",
  "Track leads through separate files.",
  "Forget follow-ups.",
  "Spend hours preparing reports.",
  "Struggle with outdated information.",
];

const VBASE = [
  "Search prospects from one workspace.",
  "Preview relevant business profiles.",
  "Unlock contact information using credits.",
  "Organize contacts in a central CRM.",
  "Detect duplicate records.",
  "Track contact information status.",
  "Manage leads and companies.",
  "Schedule follow-ups and tasks.",
  "View real-time CRM analytics.",
  "Export authorized business data.",
];

function Nav({ signedIn, companyName }: { signedIn: boolean; companyName: string }) {
  const scroll = (id: string) => document.getElementById(id)?.scrollIntoView({ behavior: "smooth" });
  return (
    <header className="sticky top-0 z-40 border-b border-slate-200/70 bg-white/85 backdrop-blur">
      <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-4 px-4 sm:px-6">
        <Link to="/" className="flex items-center gap-2.5" aria-label={`${companyName} home`}>
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-gradient-to-br from-indigo-500 to-violet-600 text-sm font-black text-white">V</span>
          <span className="text-lg font-black tracking-tight text-slate-900">
            V-Base<span className="text-indigo-600">.</span>
          </span>
        </Link>
        <nav className="hidden items-center gap-6 text-sm font-medium text-slate-600 md:flex">
          <button onClick={() => scroll("why")} className="hover:text-indigo-700">Why V-Base</button>
          <button onClick={() => scroll("how")} className="hover:text-indigo-700">How it works</button>
          <button onClick={() => scroll("features")} className="hover:text-indigo-700">Features</button>
          <Link to="/pricing" className="hover:text-indigo-700">Pricing</Link>
          <Link to="/help" className="hover:text-indigo-700">Help Center</Link>
          <button onClick={() => scroll("faq")} className="hover:text-indigo-700">FAQ</button>
        </nav>
        <div className="flex items-center gap-2">
          {signedIn ? (
            <Link to="/app" className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700">
              Open workspace
            </Link>
          ) : (
            <>
              <Link to="/login" className="rounded-lg px-3 py-2 text-sm font-medium text-slate-600 hover:text-slate-900">
                Log in
              </Link>
              <Link to="/signup" className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700">
                Start Free
              </Link>
            </>
          )}
        </div>
      </div>
    </header>
  );
}

function DashboardPreview() {
  return (
    <div className="relative mx-auto mt-14 max-w-5xl animate-fade-up">
      <div className="absolute -inset-4 rounded-3xl bg-gradient-to-r from-indigo-500/15 via-violet-500/10 to-sky-400/15 blur-2xl" aria-hidden />
      <div className="relative overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl shadow-indigo-900/10">
        <div className="flex items-center gap-2 border-b border-slate-100 bg-slate-50 px-4 py-3">
          <span className="h-2.5 w-2.5 rounded-full bg-red-400" />
          <span className="h-2.5 w-2.5 rounded-full bg-amber-400" />
          <span className="h-2.5 w-2.5 rounded-full bg-emerald-400" />
          <span className="ml-3 rounded-md bg-white px-2 py-0.5 text-[10px] font-medium text-slate-400">app.vbase — prospect discovery</span>
        </div>
        <div className="grid gap-4 p-4 sm:grid-cols-3 sm:p-6">
          <div className="space-y-3 sm:col-span-2">
            <div className="flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-400">
              <Search className="h-4 w-4" /> fintech founder india
              <span className="ml-auto rounded-md bg-indigo-600 px-2 py-0.5 text-[10px] font-semibold text-white">Search</span>
            </div>
            {[
              { name: "R***** M****", title: "Founder & CEO", company: "PayNova", city: "Bengaluru, India", email: "r*****@paynova.com", cost: 5 },
              { name: "A**** K******", title: "Head of Partnerships", company: "FinLane", city: "Mumbai, India", email: "a*****@finlane.io", cost: 5 },
              { name: "S***** N***", title: "VP Sales", company: "LedgerOne", city: "Pune, India", email: "s*****@ledgerone.com", cost: 5 },
            ].map((p) => (
              <div key={p.company} className="flex flex-wrap items-center gap-3 rounded-xl border border-slate-200 p-3">
                <span className="flex h-10 w-10 items-center justify-center rounded-full bg-indigo-100 text-sm font-bold text-indigo-700">{p.name[0]}</span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold text-slate-900">{p.name} <span className="font-normal text-slate-400">· {p.title}</span></p>
                  <p className="truncate text-xs text-slate-500">{p.company} · {p.city}</p>
                  <div className="mt-1 flex flex-wrap gap-1.5 text-[10px] text-slate-500">
                    <span className="rounded bg-slate-100 px-1.5 py-0.5">{p.email}</span>
                    <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-emerald-700">Email available</span>
                    <span className="rounded bg-amber-50 px-1.5 py-0.5 text-amber-700">Phone available</span>
                  </div>
                </div>
                <button className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white">
                  <Unlock className="h-3.5 w-3.5" /> Unlock — {p.cost} Credits
                </button>
              </div>
            ))}
          </div>
          <div className="space-y-3">
            <div className="rounded-xl border border-slate-200 bg-gradient-to-br from-indigo-600 to-violet-600 p-4 text-white">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-indigo-100">Credit wallet</p>
              <p className="mt-1 text-3xl font-black">350</p>
              <p className="mt-1 text-xs text-indigo-100">1 unlock = 5 credits</p>
            </div>
            <div className="rounded-xl border border-slate-200 p-4">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Pipeline</p>
              {[
                ["Proposal", 68],
                ["Negotiation", 45],
                ["Won", 86],
              ].map(([stage, width]) => (
                <div key={String(stage)} className="mt-2">
                  <div className="flex justify-between text-[11px] text-slate-500"><span>{stage}</span><span>{width}%</span></div>
                  <div className="mt-1 h-1.5 rounded-full bg-slate-100"><div className="h-1.5 rounded-full bg-indigo-500" style={{ width: `${width}%` }} /></div>
                </div>
              ))}
            </div>
            <div className="rounded-xl border border-slate-200 p-4">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Illustrative example</p>
              <p className="mt-1 text-xs text-slate-500">Example data shown for preview. Your workspace shows only real records.</p>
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
      <p className="text-xs font-bold uppercase tracking-[0.2em] text-indigo-600">{eyebrow}</p>
      <h2 className="mt-2 text-3xl font-black tracking-tight text-slate-900 sm:text-4xl">{title}</h2>
      {body && <p className="mt-3 text-base leading-relaxed text-slate-500">{body}</p>}
    </div>
  );
}

const FEATURE_SECTIONS = [
  {
    icon: <Search className="h-5 w-5" />,
    title: "Prospect Discovery",
    body: "Search by name, title, company, domain, industry, location, seniority, tags and data completeness. Filters combine with AND logic and results are paginated on the server.",
  },
  {
    icon: <Unlock className="h-5 w-5" />,
    title: "Credit-Based Unlocking",
    body: "Preview masked profiles first: j*****@company.com, +91 XXXXX 12345, K***** S*****. Spend credits only when you decide to unlock. Already unlocked prospects are never charged twice.",
  },
  {
    icon: <Users className="h-5 w-5" />,
    title: "Complete CRM",
    body: "Unlocked prospects become contacts. Manage companies, leads, notes, tags, follow-ups and communication history in one central workspace.",
  },
  {
    icon: <Kanban className="h-5 w-5" />,
    title: "Sales Pipeline",
    body: "Move opportunities from New Opportunity to Won or Lost on a visual Kanban board. Track deal values, probability, expected close dates and owners.",
  },
  {
    icon: <Zap className="h-5 w-5" />,
    title: "Quick Search",
    body: "Press Ctrl+K to jump anywhere, search prospects instantly, and reuse recent searches. Debounced queries keep everything fast.",
  },
  {
    icon: <Database className="h-5 w-5" />,
    title: "Data Organization",
    body: "Import CSV and Excel exports, map columns, detect duplicates, score completeness, keep source and verification status, and export authorized data anytime.",
  },
  {
    icon: <Layers className="h-5 w-5" />,
    title: "Team Collaboration",
    body: "Invite your team, assign roles from owner to read-only, share one credit wallet, and keep an audit trail of every unlock, export and admin change.",
  },
];

const FAQS = [
  ["How do credits work?", "Each workspace has a credit wallet. A prospect unlock costs the number of credits shown on the prospect card. The platform administrator configures the unlock cost. Once your workspace unlocks a prospect, every authorized member can view it without another charge."],
  ["Why do I see masked information first?", "Protected contact details are masked on the server before they reach your browser. This lets you evaluate fit from role, company, industry and location without paying to reveal details you do not need."],
  ["Can I try V-Base before buying credits?", "Yes. New workspaces can receive starter credits configured by the platform administrator, so you can test search and unlocking before requesting a paid plan."],
  ["How do I buy credits?", "Choose a plan on the pricing page and submit a credit request from your workspace. V-Base currently allocates credits manually after an administrator verifies your payment. No online payment is taken automatically."],
  ["Can my team share unlocked prospects?", "Yes. Unlocks belong to the workspace. Members with the right role can view the unlocked contact details and use them in the CRM."],
  ["What happens to my data if I close my workspace?", "Closing a workspace suspends access immediately. Data is kept for 30 days for recovery, then permanently removed by the platform administrator. You can export a full backup before closing."],
  ["Is my data isolated from other customers?", "Yes. Every record belongs to one workspace. The API checks your identity, membership and role for every read, write, export and search, and direct browser access to the database is denied."],
  ["Do you offer customer support?", "Yes. Every workspace has an in-app Help Center and support tickets with status tracking, priority and a conversation history with the support team."],
];

function ConfigPricing({ config, signedIn }: { config: PublicConfig | null; signedIn: boolean }) {
  if (!config) return null;
  const packages = config.packages.slice(0, 4);
  return (
    <section id="pricing" className="bg-slate-50 px-4 py-20 sm:px-6">
      <SectionHeading
        eyebrow="Pricing and Plans"
        title="Credit packages that grow with your pipeline"
        body="Every plan includes prospect discovery, masked previews, the credit wallet and the complete CRM. Plans differ by credits, seats, exports and support."
      />
      <div className="mx-auto mt-12 grid max-w-6xl gap-5 sm:grid-cols-2 lg:grid-cols-4">
        {packages.map((p) => (
          <div key={p.id} className={cn("relative flex flex-col rounded-2xl border bg-white p-6 shadow-sm", p.popular ? "border-2 border-indigo-600 shadow-xl shadow-indigo-600/10" : "border-slate-200")}>
            {p.popular && <span className="absolute -top-3 left-1/2 -translate-x-1/2 rounded-full bg-indigo-600 px-3 py-1 text-[11px] font-semibold text-white">Most popular</span>}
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
            <Link to={signedIn ? "/app/credits" : "/signup"} className={cn("mt-6 rounded-xl px-4 py-2.5 text-center text-sm font-semibold", p.popular ? "bg-indigo-600 text-white hover:bg-indigo-700" : "border border-slate-300 text-slate-700 hover:bg-slate-50")}>
              {signedIn ? "View plans in workspace" : "Start Free"}
            </Link>
          </div>
        ))}
      </div>
      <div className="mx-auto mt-8 flex max-w-3xl flex-wrap items-center justify-center gap-4 text-center text-sm text-slate-500">
        <span>1 unlock = {config.unlockCost} credits (configurable per data category).</span>
        <Link to="/pricing" className="inline-flex items-center gap-1 font-semibold text-indigo-600 hover:text-indigo-800">
          Compare all plans <ArrowRight className="h-4 w-4" />
        </Link>
      </div>
      <p className="mx-auto mt-3 max-w-2xl text-center text-xs text-slate-400">
        Prices are set by the platform administrator and are payable after manual confirmation. Online payment is not enabled yet.
      </p>
    </section>
  );
}

export function LandingPage() {
  const { me } = useAuth();
  const [config, setConfig] = useState<PublicConfig | null>(null);
  const signedIn = Boolean(me);
  useEffect(() => {
    api.get<{ config: PublicConfig }>("/public/config").then((r) => setConfig(r.config)).catch(() => undefined);
  }, []);
  const companyName = config?.companyName || "V-Base";

  return (
    <div className="min-h-screen bg-white text-slate-900">
      <Nav signedIn={signedIn} companyName={companyName} />
      {/* Hero */}
      <section className="vbase-hero-glow relative overflow-hidden px-4 pb-20 pt-16 sm:px-6 sm:pt-24">
        <div className="vbase-grid-bg pointer-events-none absolute inset-0 opacity-60" aria-hidden />
        <div className="relative mx-auto max-w-4xl text-center">
          <p className="mx-auto w-fit rounded-full border border-indigo-200 bg-indigo-50 px-3 py-1 text-xs font-semibold text-indigo-700">
            V-Base — Discover. Unlock. Connect. Convert.
          </p>
          <h1 className="mt-6 text-4xl font-black leading-[1.08] tracking-tight text-slate-900 sm:text-6xl">
            Stop Spending Hours Finding Prospects.
            <br />
            <span className="bg-gradient-to-r from-indigo-600 to-violet-600 bg-clip-text text-transparent">Start Building Relationships.</span>
          </h1>
          <p className="mx-auto mt-5 max-w-2xl text-lg leading-relaxed text-slate-600">
            Discover targeted business prospects, unlock verified contact information where available, and manage your entire
            sales pipeline in one intelligent workspace.
          </p>
          <p className="mt-3 text-sm font-semibold text-slate-400">Your Business Data. One Powerful Base.</p>
          <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
            <Link to={signedIn ? "/app" : "/signup"} className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-6 py-3.5 text-base font-semibold text-white shadow-lg shadow-indigo-600/25 hover:bg-indigo-700">
              {signedIn ? "Open workspace" : "Start Free"} <ArrowRight className="h-4 w-4" />
            </Link>
            <button onClick={() => document.getElementById("why")?.scrollIntoView({ behavior: "smooth" })} className="rounded-xl border border-slate-300 px-6 py-3.5 text-base font-semibold text-slate-700 hover:bg-slate-50">
              Explore V-Base
            </button>
            <button onClick={() => document.getElementById("how")?.scrollIntoView({ behavior: "smooth" })} className="inline-flex items-center gap-1.5 px-3 py-3.5 text-base font-semibold text-indigo-700 hover:text-indigo-900">
              See How It Works
            </button>
          </div>
          <p className="mt-4 text-xs text-slate-400">
            New workspaces start with {config?.starterCredits ?? 0} starter credits (set by the administrator). No automatic billing.
          </p>
        </div>
        <DashboardPreview />
      </section>

      {/* Manual vs V-Base */}
      <section id="why" className="px-4 py-20 sm:px-6">
        <SectionHeading
          eyebrow="Manual process vs V-Base"
          title="Why manual prospect research holds your team back"
          body="The old workflow scatters your pipeline across tabs, spreadsheets and memory. V-Base replaces it with one connected digital workflow."
        />
        <div className="mx-auto mt-12 grid max-w-6xl gap-6 lg:grid-cols-2">
          <div className="rounded-2xl border border-red-100 bg-gradient-to-b from-red-50/60 to-white p-6 sm:p-8">
            <div className="flex items-center gap-2">
              <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-red-100 text-red-600"><X className="h-5 w-5" /></span>
              <h3 className="text-lg font-bold text-slate-900">Manual Process</h3>
            </div>
            <ul className="mt-5 space-y-3">
              {MANUAL.map((item) => (
                <li key={item} className="flex items-start gap-2.5 text-sm text-slate-600">
                  <X className="mt-0.5 h-4 w-4 shrink-0 text-red-500" />
                  {item}
                </li>
              ))}
            </ul>
          </div>
          <div className="rounded-2xl border-2 border-indigo-200 bg-gradient-to-b from-indigo-50/70 to-white p-6 shadow-xl shadow-indigo-600/5 sm:p-8">
            <div className="flex items-center gap-2">
              <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-indigo-600 text-white"><Sparkles className="h-5 w-5" /></span>
              <h3 className="text-lg font-bold text-slate-900">V-Base Digital Workflow</h3>
            </div>
            <ul className="mt-5 space-y-3">
              {VBASE.map((item) => (
                <li key={item} className="flex items-start gap-2.5 text-sm font-medium text-slate-700">
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-indigo-600" />
                  {item}
                </li>
              ))}
            </ul>
          </div>
        </div>
        <p className="mx-auto mt-4 max-w-2xl text-center text-xs text-slate-400">
          Workflow comparison only. V-Base does not claim a specific time saving; results depend on your team and data.
        </p>
      </section>

      {/* How it works */}
      <section id="how" className="bg-slate-50 px-4 py-20 sm:px-6">
        <SectionHeading eyebrow="How V-Base Works" title="From search to customer in four steps" />
        <div className="mx-auto mt-12 grid max-w-6xl gap-5 sm:grid-cols-2 lg:grid-cols-4">
          {[
            { icon: <Search className="h-5 w-5" />, step: "01", title: "Discover", body: "Search the prospect base with filters for role, industry, location, company size and more." },
            { icon: <Lock className="h-5 w-5" />, step: "02", title: "Preview masked profiles", body: "See masked names, emails, phones and LinkedIn links before you spend anything." },
            { icon: <CreditCard className="h-5 w-5" />, step: "03", title: "Unlock with credits", body: "Spend credits once per prospect for your whole workspace. Re-opening never charges again." },
            { icon: <Target className="h-5 w-5" />, step: "04", title: "Connect and convert", body: "Add to CRM, manage leads and pipeline stages, schedule follow-ups and close deals." },
          ].map((s) => (
            <div key={s.step} className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
              <div className="flex items-center justify-between">
                <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600">{s.icon}</span>
                <span className="text-xs font-black tracking-widest text-slate-300">{s.step}</span>
              </div>
              <h3 className="mt-4 text-base font-bold text-slate-900">{s.title}</h3>
              <p className="mt-1.5 text-sm leading-relaxed text-slate-500">{s.body}</p>
            </div>
          ))}
        </div>
      </section>

      {/* Features */}
      <section id="features" className="px-4 py-20 sm:px-6">
        <SectionHeading eyebrow="Features" title="Everything you need to discover, unlock and convert" body="A complete B2B prospect intelligence and CRM platform, built for recruiters, lead-generation agencies, sales teams, consultants and founders." />
        <div className="mx-auto mt-12 grid max-w-6xl gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {FEATURE_SECTIONS.map((f) => (
            <div key={f.title} className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm transition-shadow hover:shadow-md">
              <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600">{f.icon}</span>
              <h3 className="mt-4 text-base font-bold text-slate-900">{f.title}</h3>
              <p className="mt-2 text-sm leading-relaxed text-slate-500">{f.body}</p>
            </div>
          ))}
          <div className="rounded-2xl border border-indigo-200 bg-gradient-to-br from-indigo-600 to-violet-600 p-6 text-white">
            <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-white/15"><ShieldCheck className="h-5 w-5" /></span>
            <h3 className="mt-4 text-base font-bold">Security and Privacy</h3>
            <p className="mt-2 text-sm leading-relaxed text-indigo-100">
              Firebase Authentication, verified tokens, server-side authorization, strict workspace isolation and database rules that deny direct browser access.
            </p>
            <Link to={signedIn ? "/app" : "/signup"} className="mt-4 inline-flex items-center gap-1 text-sm font-semibold text-white underline">
              Open your workspace <ArrowRight className="h-4 w-4" />
            </Link>
          </div>
        </div>
      </section>

      <ConfigPricing config={config} signedIn={signedIn} />

      {/* Security + Support */}
      <section className="px-4 py-20 sm:px-6">
        <div className="mx-auto grid max-w-6xl gap-6 lg:grid-cols-3">
          <div className="rounded-2xl border border-slate-200 bg-white p-6">
            <ShieldCheck className="h-6 w-6 text-indigo-600" />
            <h3 className="mt-3 text-base font-bold">Built for customer data</h3>
            <p className="mt-2 text-sm text-slate-500">Masked data leaves the server first; protected contact details are released only after a successful, server-authorized unlock.</p>
          </div>
          <div className="rounded-2xl border border-slate-200 bg-white p-6">
            <Lock className="h-6 w-6 text-indigo-600" />
            <h3 className="mt-3 text-base font-bold">Tenant isolation</h3>
            <p className="mt-2 text-sm text-slate-500">Every query is scoped to your workspace. Changing a URL, an ID or a request body cannot reach another customer's records.</p>
          </div>
          <div className="rounded-2xl border border-slate-200 bg-white p-6">
            <Users className="h-6 w-6 text-indigo-600" />
            <h3 className="mt-3 text-base font-bold">Customer support built in</h3>
            <p className="mt-2 text-sm text-slate-500">Submit tickets from inside the workspace, track status and priority, and read replies from the support team.</p>
            <Link to="/help" className="mt-3 inline-flex items-center gap-1 text-sm font-semibold text-indigo-600">Visit the Help Center <ArrowRight className="h-4 w-4" /></Link>
          </div>
        </div>
      </section>

      {/* FAQ */}
      <section id="faq" className="bg-slate-50 px-4 py-20 sm:px-6">
        <SectionHeading eyebrow="Frequently Asked Questions" title="Answers before you start" />
        <div className="mx-auto mt-10 max-w-3xl space-y-3">
          {FAQS.map(([q, a]) => (
            <details key={q} className="group rounded-xl border border-slate-200 bg-white p-4 open:shadow-sm">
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
        <div className="mx-auto max-w-5xl rounded-3xl bg-gradient-to-r from-indigo-600 to-violet-600 px-6 py-14 text-center sm:px-10">
          <h2 className="text-3xl font-black text-white sm:text-4xl">Your next customer is already in the base.</h2>
          <p className="mx-auto mt-3 max-w-xl text-indigo-100">Create your workspace, preview masked prospects and unlock your first contact in minutes.</p>
          <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
            <Link to={signedIn ? "/app" : "/signup"} className="inline-flex items-center gap-2 rounded-xl bg-white px-6 py-3.5 text-base font-semibold text-indigo-700 hover:bg-indigo-50">
              {signedIn ? "Open workspace" : "Start Free"} <ArrowRight className="h-4 w-4" />
            </Link>
            <Link to="/pricing" className="rounded-xl border border-white/40 px-6 py-3.5 text-base font-semibold text-white hover:bg-white/10">
              View plans
            </Link>
          </div>
        </div>
      </section>

      {/* Footer */}
      <footer className="border-t border-slate-200 bg-white px-4 py-12 sm:px-6">
        <div className="mx-auto grid max-w-6xl gap-8 sm:grid-cols-2 lg:grid-cols-4">
          <div className="space-y-3">
            <BitsLogo />
            <p className="max-w-xs text-sm text-slate-500">V-Base — Discover. Unlock. Connect. Convert. Your Business Data. One Powerful Base.</p>
          </div>
          <div>
            <h4 className="text-sm font-semibold text-slate-900">Product</h4>
            <ul className="mt-3 space-y-2 text-sm text-slate-500">
              <li><Link to="/pricing" className="hover:text-indigo-700">Pricing</Link></li>
              <li><Link to="/help" className="hover:text-indigo-700">Help Center</Link></li>
              <li><Link to="/signup" className="hover:text-indigo-700">Create account</Link></li>
            </ul>
          </div>
          <div>
            <h4 className="text-sm font-semibold text-slate-900">Legal</h4>
            <ul className="mt-3 space-y-2 text-sm text-slate-500">
              <li><Link to="/legal/privacy" className="hover:text-indigo-700">Privacy Policy</Link></li>
              <li><Link to="/legal/terms" className="hover:text-indigo-700">Terms of Service</Link></li>
              <li><Link to="/legal/acceptableUse" className="hover:text-indigo-700">Acceptable Use Policy</Link></li>
              <li><Link to="/legal/refund" className="hover:text-indigo-700">Refund Policy</Link></li>
              <li><Link to="/legal/dataHandling" className="hover:text-indigo-700">Data Handling</Link></li>
            </ul>
          </div>
          <div>
            <h4 className="text-sm font-semibold text-slate-900">Contact</h4>
            <ul className="mt-3 space-y-2 text-sm text-slate-500">
              {config?.supportEmail ? (
                <li><a href={`mailto:${config.supportEmail}`} className="inline-flex items-center gap-1.5 hover:text-indigo-700"><Mail className="h-3.5 w-3.5" /> {config.supportEmail}</a></li>
              ) : (
                <li>Support is available inside the app after sign-in.</li>
              )}
              {config?.supportHours && <li className="inline-flex items-center gap-1.5"><Clock className="h-3.5 w-3.5" /> {config.supportHours}</li>}
              <li><Link to="/help" className="hover:text-indigo-700">Contact Support</Link></li>
              {config?.supportNote && <li>{config.supportNote}</li>}
            </ul>
          </div>
        </div>
        <div className="mx-auto mt-10 flex max-w-6xl flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-6 text-xs text-slate-400">
          <p>© {new Date().getFullYear()} {companyName}. All rights reserved.</p>
          <p className="inline-flex items-center gap-1"><FileSpreadsheet className="h-3.5 w-3.5" /> CSV &amp; JSON exports · <Filter className="h-3.5 w-3.5" /> Advanced search · <Unlock className="h-3.5 w-3.5" /> Credit unlocks</p>
        </div>
      </footer>
    </div>
  );
}
