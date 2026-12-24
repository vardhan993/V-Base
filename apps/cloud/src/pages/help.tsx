import { Link } from "react-router-dom";
import { ArrowRight, BookOpen, LifeBuoy, Mail, MessageSquare, Search, Unlock } from "lucide-react";
import { useAuth } from "@/lib/auth";
import { BitsLogo } from "@/components/layout";

const GUIDES = [
  { icon: <Search className="h-5 w-5" />, title: "Getting started", body: "Create your account, verify your email, complete onboarding and run your first prospect search.", to: "/signup" },
  { icon: <Unlock className="h-5 w-5" />, title: "Credits and unlocking", body: "Understand masked previews, unlock costs, idempotent unlocks and what appears in your ledger.", to: "/app/credits" },
  { icon: <BookOpen className="h-5 w-5" />, title: "CRM and pipeline", body: "Add unlocked prospects to contacts, manage leads, move deals on the Kanban board and schedule tasks.", to: "/app/pipeline" },
  { icon: <MessageSquare className="h-5 w-5" />, title: "Imports and exports", body: "CSV and JSON exports, backup manifests and the import preview with duplicate detection.", to: "/app/settings" },
];

const FAQ = [
  ["I did not get a verification email.", "Open the verification screen after sign-up and use Resend email. Check spam too. Google sign-in accounts are verified automatically."],
  ["An unlock failed because of credits.", "Open Credits & plans and choose a package. Submit a request; the administrator allocates credits after verifying payment."],
  ["Why is a phone number shown as +91 XXXXX 12345?", "Protected details are masked before they reach your browser. Unlock the prospect to reveal the full number."],
  ["How do I invite a colleague?", "Open Team, enter their work email and choose a role. They must accept the invitation with that same email address."],
  ["How do I back up my workspace?", "Open Settings → Backup and export. Download both JSON (full backup) and CSV files, and store them securely outside V-Base."],
  ["Does V-Base take online payments?", "No. Payment is verified manually and credits are allocated by the platform administrator with a payment reference."],
];

export function HelpPage() {
  const { me } = useAuth();
  const supportEmail = me?.platform.supportEmail;
  const signedIn = Boolean(me);
  return (
    <div className="min-h-screen bg-slate-50">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-4 sm:px-6">
          <Link to="/"><BitsLogo /></Link>
          <div className="flex items-center gap-3 text-sm font-semibold">
            <Link to="/pricing" className="text-slate-600 hover:text-indigo-700">Pricing</Link>
            <Link to={signedIn ? "/app/support" : "/login"} className="rounded-lg bg-indigo-600 px-4 py-2 text-white hover:bg-indigo-700">{signedIn ? "Open Support" : "Log in"}</Link>
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-5xl px-4 py-14 sm:px-6">
        <div className="mx-auto max-w-2xl text-center">
          <p className="text-xs font-bold uppercase tracking-[0.2em] text-indigo-600">Help Center</p>
          <h1 className="mt-2 text-4xl font-black text-slate-900">How can we help?</h1>
          <p className="mt-3 text-slate-500">Guides, answers and in-app support for your V-Base workspace.</p>
        </div>
        <div className="mt-12 grid gap-5 sm:grid-cols-2">
          {GUIDES.map((g) => (
            <Link key={g.title} to={g.to} className="group rounded-2xl border border-slate-200 bg-white p-6 shadow-sm transition-shadow hover:shadow-md">
              <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600">{g.icon}</span>
              <h2 className="mt-4 flex items-center gap-1.5 text-base font-bold text-slate-900">{g.title} <ArrowRight className="h-4 w-4 text-slate-300 group-hover:text-indigo-600" /></h2>
              <p className="mt-1.5 text-sm text-slate-500">{g.body}</p>
            </Link>
          ))}
        </div>

        <h2 className="mt-16 text-center text-2xl font-black text-slate-900">Frequently Asked Questions</h2>
        <div className="mx-auto mt-6 max-w-3xl space-y-3">
          {FAQ.map(([q, a]) => (
            <details key={q} className="group rounded-xl border border-slate-200 bg-white p-4">
              <summary className="flex cursor-pointer list-none items-center justify-between text-sm font-semibold text-slate-800">{q}<span className="text-slate-400 transition-transform group-open:rotate-45">+</span></summary>
              <p className="mt-2 text-sm leading-relaxed text-slate-500">{a}</p>
            </details>
          ))}
        </div>

        <div className="mt-16 rounded-2xl border border-slate-200 bg-white p-8 text-center">
          <LifeBuoy className="mx-auto h-8 w-8 text-indigo-600" />
          <h2 className="mt-3 text-xl font-bold text-slate-900">Contact Support</h2>
          <p className="mx-auto mt-2 max-w-xl text-sm text-slate-500">
            Signed in? Submit a support ticket from your workspace. You can choose a category and priority, follow the status and read replies in one place.
          </p>
          <div className="mt-5 flex flex-wrap items-center justify-center gap-3">
            <Link to={signedIn ? "/app/support" : "/login"} className="rounded-xl bg-indigo-600 px-5 py-3 text-sm font-semibold text-white hover:bg-indigo-700">
              Open in-app support
            </Link>
            {supportEmail && (
              <a href={`mailto:${supportEmail}`} className="inline-flex items-center gap-2 rounded-xl border border-slate-300 px-5 py-3 text-sm font-semibold text-slate-700 hover:bg-slate-50">
                <Mail className="h-4 w-4" /> {supportEmail}
              </a>
            )}
          </div>
        </div>
      </main>
    </div>
  );
}
