import { useEffect, useState, type FormEvent } from "react";
import { Navigate, useNavigate, useSearchParams } from "react-router-dom";
import { CheckCircle2, Sparkles } from "lucide-react";
import { Alert, Button, Field, Input, Select, Textarea, PageLoader } from "@/components/ui";
import { BitsLogo } from "@/components/layout";
import { useAuth } from "@/lib/auth";
import { api } from "@/lib/api";
import { toast } from "@/lib/toast";
import type { PendingOnboarding } from "./auth";

const STEPS = [
  "Verify your email address.",
  "Create your organization workspace.",
  "Set yourself as the organization owner.",
  "Apply the starter entitlement, when configured.",
  "Open the guided checklist for prospect search, masked previews, credits and CRM.",
  "Run your first prospect search.",
];

export function OnboardingPage() {
  const { me, loading, refreshMe, firebaseUser } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const [form, setForm] = useState({
    name: "",
    companyName: "",
    industry: "",
    businessType: "",
    intendedUsage: "",
    teamSize: "",
    referralCode: searchParams.get("ref") || "",
  });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!me) return;
    let pending: Partial<PendingOnboarding> = {};
    try {
      pending = JSON.parse(localStorage.getItem("vbase:onboarding") || "{}") as Partial<PendingOnboarding>;
    } catch {
      pending = {};
    }
    setForm({
      name: pending.name || me.user.name || "",
      companyName: pending.companyName || me.user.onboarding?.companyName || "",
      industry: pending.industry || me.user.onboarding?.industry || "",
      businessType: pending.businessType || me.user.onboarding?.businessType || "",
      intendedUsage: pending.intendedUsage || me.user.onboarding?.intendedUsage || "",
      teamSize: pending.teamSize || me.user.onboarding?.teamSize || "",
      referralCode: (pending as { referralCode?: string }).referralCode || searchParams.get("ref") || "",
    });
  }, [me]);

  if (loading || !me) return <PageLoader label="Loading onboarding…" />;
  if (me.org) return <Navigate to="/app" replace />;
  if (me.user.emailVerified === false && !firebaseUser?.emailVerified) return <Navigate to="/verify-email?next=%2Fonboarding" replace />;

  const set = (key: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) =>
    setForm((f) => ({ ...f, [key]: e.target.value }));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    setBusy(true);
    try {
      const res = await api.post<{ ok: boolean; starterCredits: number }>("/onboarding", {
        name: form.name.trim(),
        companyName: form.companyName.trim(),
        industry: form.industry,
        businessType: form.businessType,
        intendedUsage: form.intendedUsage,
        teamSize: form.teamSize,
        referralCode: form.referralCode.trim(),
      });
      localStorage.removeItem("vbase:onboarding");
      localStorage.removeItem("vbase:onboarding-done");
      await refreshMe();
      toast(res.starterCredits > 0 ? `Workspace created with ${res.starterCredits} starter credits.` : "Workspace created.", "success");
      navigate("/app?welcome=1", { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create the workspace.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="vbase-hero-glow min-h-screen bg-slate-50 px-4 py-10">
      <div className="mx-auto max-w-4xl">
        <div className="mb-6 flex items-center justify-between">
          <BitsLogo />
          <span className="text-xs font-semibold text-slate-400">Signed in as {me.user.email}</span>
        </div>
        <div className="grid gap-6 lg:grid-cols-5">
          <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm lg:col-span-3">
            <h1 className="text-2xl font-black text-slate-900">Create your workspace</h1>
            <p className="mt-1 text-sm text-slate-500">This becomes your private, isolated V-Base workspace. You will be the owner.</p>
            <form onSubmit={submit} className="mt-6 space-y-4">
              {error && <Alert tone="error">{error}</Alert>}
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Your name" required>
                  <Input required value={form.name} onChange={set("name")} />
                </Field>
                <Field label="Company name" required>
                  <Input required minLength={2} value={form.companyName} onChange={set("companyName")} placeholder="Acme Recruiting" />
                </Field>
                <Field label="Industry">
                  <Input value={form.industry} onChange={set("industry")} placeholder="Recruitment, SaaS, Consulting…" />
                </Field>
                <Field label="Business type">
                  <Select value={form.businessType} onChange={set("businessType")}>
                    <option value="">Select…</option>
                    <option>Recruitment agency</option>
                    <option>Lead-generation agency</option>
                    <option>Sales team</option>
                    <option>Consultancy</option>
                    <option>Technology company</option>
                    <option>Founder / solo business</option>
                    <option>Other</option>
                  </Select>
                </Field>
                <Field label="Team size">
                  <Select value={form.teamSize} onChange={set("teamSize")}>
                    <option value="">Select…</option>
                    <option>1</option>
                    <option>2–5</option>
                    <option>6–20</option>
                    <option>21–50</option>
                    <option>51–200</option>
                    <option>200+</option>
                  </Select>
                </Field>
                <Field label="Intended usage">
                  <Textarea rows={1} value={form.intendedUsage} onChange={set("intendedUsage")} placeholder="Prospecting, recruiting…" />
                </Field>
                <Field label="Referral code (optional)">
                  <Input value={form.referralCode} onChange={set("referralCode")} placeholder="VP-XXXXXX" />
                </Field>
              </div>
              <Button type="submit" size="lg" loading={busy} className="w-full">
                <Sparkles className="h-4 w-4" /> Create workspace
              </Button>
            </form>
          </div>
          <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm lg:col-span-2">
            <h2 className="text-sm font-bold uppercase tracking-wide text-slate-400">What happens next</h2>
            <ul className="mt-4 space-y-3">
              {STEPS.map((s, i) => (
                <li key={s} className="flex items-start gap-2.5 text-sm text-slate-600">
                  <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-indigo-50 text-[10px] font-bold text-indigo-700">{i + 1}</span>
                  {s}
                </li>
              ))}
            </ul>
            <div className="mt-6 rounded-xl bg-indigo-50 p-3 text-xs text-indigo-900">
              <p className="flex items-center gap-1.5 font-semibold"><CheckCircle2 className="h-4 w-4" /> Your data is private</p>
              <p className="mt-1">Each workspace has its own users, credit wallet, unlock history, CRM records and audit log.</p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
