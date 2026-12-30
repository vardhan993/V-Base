import { useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { ArrowRight, CheckCircle2, Mail, ShieldCheck } from "lucide-react";
import { Alert, Button, Field, Input, Select, Textarea } from "@/components/ui";
import { BitsLogo } from "@/components/layout";
import { useAuth } from "@/lib/auth";
import { loginWithEmail, loginWithGoogle, registerWithEmail, reloadUser, resendVerification, sendReset } from "@/lib/firebase";
import { toast } from "@/lib/toast";

function firebaseMessage(err: unknown): string {
  const code = (err as { code?: string })?.code || "";
  const map: Record<string, string> = {
    "auth/email-already-in-use": "An account with this email already exists. Try logging in.",
    "auth/invalid-email": "Enter a valid email address.",
    "auth/weak-password": "Use a password with at least 8 characters.",
    "auth/invalid-credential": "Email or password is incorrect.",
    "auth/wrong-password": "Email or password is incorrect.",
    "auth/user-not-found": "Email or password is incorrect.",
    "auth/too-many-requests": "Too many attempts. Wait a few minutes and try again.",
    "auth/popup-closed-by-user": "Google sign-in was closed before it finished.",
    "auth/operation-not-allowed": "This sign-in method is not enabled in the Firebase console yet.",
  };
  return map[code] || (err instanceof Error ? err.message : "Something went wrong.");
}

function AuthShell({ children, title, subtitle }: { children: React.ReactNode; title: string; subtitle?: string }) {
  return (
    <div className="vbase-hero-glow flex min-h-screen flex-col items-center justify-center bg-slate-50 px-4 py-10">
      <Link to="/" className="mb-6"><BitsLogo /></Link>
      <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-7 shadow-xl shadow-indigo-900/5">
        <h1 className="text-2xl font-black text-slate-900">{title}</h1>
        {subtitle && <p className="mt-1 text-sm text-slate-500">{subtitle}</p>}
        <div className="mt-6">{children}</div>
      </div>
      <p className="mt-6 text-xs text-slate-400">V-Base — Discover. Unlock. Connect. Convert.</p>
    </div>
  );
}

export function LoginPage() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const { firebaseUser, me, meError, logout } = useAuth();
  const nextParam = params.get("next") || "";
  const target = nextParam || (me?.partner ? "/partner" : me?.org ? "/app" : "/onboarding");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (firebaseUser && me) navigate(target, { replace: true });
  }, [firebaseUser, me, target, navigate]);

  const handleSignOut = async () => {
    await logout();
    navigate("/login", { replace: true });
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    setBusy(true);
    try {
      await loginWithEmail(email.trim(), password);
    } catch (err) {
      setError(firebaseMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthShell title="Welcome back" subtitle="Sign in to your V-Base workspace.">
      <form onSubmit={submit} className="space-y-4">
        {error && <Alert tone="error">{error}</Alert>}
        {firebaseUser && meError && (
          <Alert tone="error" title="Could not open your workspace">
            {meError}
            <div className="mt-2">
              <button type="button" onClick={() => void handleSignOut()} className="text-sm font-semibold underline">Sign out and try again</button>
            </div>
          </Alert>
        )}
        <Field label="Work email" required>
          <Input type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@company.com" />
        </Field>
        <Field label="Password" required>
          <Input type="password" required autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="••••••••" />
        </Field>
        <div className="flex justify-end">
          <Link to="/forgot-password" className="text-xs font-semibold text-indigo-600 hover:text-indigo-800">Forgot password?</Link>
        </div>
        <Button type="submit" loading={busy} className="w-full">Log in</Button>
        <Button
          type="button"
          variant="outline"
          className="w-full"
          onClick={async () => {
            setError("");
            try {
              await loginWithGoogle();
            } catch (err) {
              setError(firebaseMessage(err));
            }
          }}
        >
          Continue with Google
        </Button>
        <p className="text-center text-sm text-slate-500">
          New to V-Base? <Link to={`/signup${nextParam ? `?next=${encodeURIComponent(nextParam)}` : ""}`} className="font-semibold text-indigo-600">Create an account</Link>
        </p>
        <p className="text-center text-xs text-slate-400">
          Referral partner? <Link to="/partner" className="font-semibold text-indigo-600">Open the partner dashboard</Link>
        </p>
      </form>
    </AuthShell>
  );
}

export interface PendingOnboarding {
  name: string;
  companyName: string;
  industry: string;
  businessType: string;
  intendedUsage: string;
  teamSize: string;
  referralCode?: string;
}

export function SignupPage() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const next = params.get("next") || "";
  const refCode = params.get("ref") || "";
  const isPartnerSignup = next.startsWith("/partner");
  const [form, setForm] = useState({
    name: "",
    email: "",
    password: "",
    companyName: "",
    industry: "",
    businessType: "",
    intendedUsage: "",
    teamSize: "",
  });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const set = (key: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) =>
    setForm((f) => ({ ...f, [key]: e.target.value }));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    setBusy(true);
    try {
      await registerWithEmail(form.email.trim(), form.password, form.name.trim());
      const pending: PendingOnboarding = {
        name: form.name.trim(),
        companyName: form.companyName.trim(),
        industry: form.industry,
        businessType: form.businessType,
        intendedUsage: form.intendedUsage.trim(),
        teamSize: form.teamSize,
        referralCode: refCode,
      } as PendingOnboarding & { referralCode?: string };
      localStorage.setItem("vbase:onboarding", JSON.stringify(pending));
      toast("Account created. Check your email to verify your address.", "success");
      navigate(`/verify-email${next ? `?next=${encodeURIComponent(next)}` : ""}`, { replace: true });
    } catch (err) {
      setError(firebaseMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthShell title="Start Free" subtitle="Create your account and workspace. Free plan credits renew every month.">
      <form onSubmit={submit} className="space-y-4">
        {error && <Alert tone="error">{error}</Alert>}
        <Field label="Full name" required>
          <Input required value={form.name} onChange={set("name")} placeholder="Jane Cooper" autoComplete="name" />
        </Field>
        <Field label="Work email" required>
          <Input type="email" required value={form.email} onChange={set("email")} placeholder="jane@company.com" autoComplete="email" />
        </Field>
        <Field label="Password" required hint="At least 8 characters.">
          <Input type="password" required minLength={8} value={form.password} onChange={set("password")} placeholder="••••••••" autoComplete="new-password" />
        </Field>
        <Field label={isPartnerSignup ? "Company / own name" : "Company name"} required={!isPartnerSignup}>
          <Input required={!isPartnerSignup} minLength={isPartnerSignup ? 0 : 2} value={form.companyName} onChange={set("companyName")} placeholder={isPartnerSignup ? "Optional for referral partners" : "Acme Recruiting"} />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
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
        </div>
        <Button type="submit" loading={busy} className="w-full">Create account</Button>
        <Button
          type="button"
          variant="outline"
          className="w-full"
          onClick={async () => {
            setError("");
            try {
              await loginWithGoogle();
              navigate(next || "/app", { replace: true });
            } catch (err) {
              setError(firebaseMessage(err));
            }
          }}
        >
          Continue with Google
        </Button>
        <p className="text-center text-sm text-slate-500">
          Already have an account? <Link to="/login" className="font-semibold text-indigo-600">Log in</Link>
        </p>
        <p className="text-center text-[11px] leading-relaxed text-slate-400">
          By creating an account you agree to the{" "}
          <Link to="/legal/terms" className="underline">Terms of Service</Link> and{" "}
          <Link to="/legal/privacy" className="underline">Privacy Policy</Link>.
        </p>
      </form>
    </AuthShell>
  );
}

export function ForgotPasswordPage() {
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <AuthShell title="Reset your password" subtitle="We will email you a secure reset link.">
      {sent ? (
        <div className="space-y-4 text-center">
          <CheckCircle2 className="mx-auto h-10 w-10 text-emerald-500" />
          <p className="text-sm text-slate-600">If an account exists for {email}, a reset link is on its way.</p>
          <Link to="/login" className="inline-block text-sm font-semibold text-indigo-600">Back to login</Link>
        </div>
      ) : (
        <form
          className="space-y-4"
          onSubmit={async (e) => {
            e.preventDefault();
            setError("");
            setBusy(true);
            try {
              await sendReset(email.trim());
              setSent(true);
            } catch (err) {
              setError(firebaseMessage(err));
            } finally {
              setBusy(false);
            }
          }}
        >
          {error && <Alert tone="error">{error}</Alert>}
          <Field label="Work email" required>
            <Input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@company.com" />
          </Field>
          <Button type="submit" loading={busy} className="w-full">Send reset link</Button>
          <p className="text-center text-sm text-slate-500"><Link to="/login" className="font-semibold text-indigo-600">Back to login</Link></p>
        </form>
      )}
    </AuthShell>
  );
}

export function VerifyEmailPage() {
  const { firebaseUser, me, refreshMe } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const next = params.get("next") || "";
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const check = async () => {
    setError("");
    setBusy(true);
    try {
      await reloadUser();
      const data = await refreshMe();
      const verified = Boolean(data?.user.emailVerified);
      if (verified) {
        if (next) navigate(next, { replace: true });
        else if (data?.partner) navigate("/partner", { replace: true });
        else if (data?.org) navigate("/app", { replace: true });
        else navigate("/onboarding", { replace: true });
      } else {
        setError("Your email is not verified yet. Open the link in your inbox, then try again.");
      }
    } catch (err) {
      setError(firebaseMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthShell title="Verify your email" subtitle="Email verification protects your workspace and unlocks onboarding.">
      <div className="space-y-4">
        {error && <Alert tone="error">{error}</Alert>}
        {message && <Alert tone="success">{message}</Alert>}
        <div className="flex items-start gap-3 rounded-xl bg-indigo-50 p-4 text-sm text-indigo-900">
          <Mail className="mt-0.5 h-5 w-5 shrink-0" />
          <div>
            <p className="font-semibold">We sent a verification link</p>
            <p className="mt-1 text-indigo-800">{firebaseUser?.email || me?.user.email}</p>
            <p className="mt-1 text-xs text-indigo-700">Open the link in that email, then press “I have verified my email”. Check spam if it does not arrive.</p>
          </div>
        </div>
        <Button className="w-full" loading={busy} onClick={check}>I have verified my email</Button>
        <Button
          variant="outline"
          className="w-full"
          onClick={async () => {
            setError("");
            try {
              await resendVerification();
              setMessage("Verification email sent again.");
            } catch (err) {
              setError(firebaseMessage(err));
            }
          }}
        >
          Resend email
        </Button>
        <p className="text-center text-xs text-slate-400">
          Wrong account? <Link to="/login" className="font-semibold text-indigo-600">Sign in again</Link>
        </p>
      </div>
    </AuthShell>
  );
}

export function InvitePage() {
  const { orgId, inviteId } = useParams();
  const [params] = useSearchParams();
  const token = params.get("token") || "";
  const { firebaseUser, me, refreshMe } = useAuth();
  const navigate = useNavigate();
  const [invite, setInvite] = useState<{ orgName: string; role: string; status: string; expiresAt: string; emailMatches: boolean; invitedByName: string } | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!firebaseUser || !orgId || !inviteId) return;
    apiInvite();
    async function apiInvite() {
      try {
        const { api } = await import("@/lib/api");
        const res = await api.get<{ invite: typeof invite }>(`/orgs/invitations/${orgId}/${inviteId}`);
        setInvite(res.invite);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Could not load invitation.");
      }
    }
  }, [firebaseUser, orgId, inviteId]);

  const respond = async (reject: boolean) => {
    setError("");
    setBusy(true);
    try {
      const { api } = await import("@/lib/api");
      await api.post("/orgs/invitations/accept", { orgId, inviteId, token, reject });
      await refreshMe();
      if (reject) navigate("/", { replace: true });
      else navigate("/app", { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not respond to invitation.");
    } finally {
      setBusy(false);
    }
  };

  const returnUrl = `/invite/${orgId}/${inviteId}?token=${encodeURIComponent(token)}`;

  if (!firebaseUser) {
    return (
      <AuthShell title="You are invited" subtitle="Sign in or create an account with the invited email address to accept.">
        <div className="space-y-3">
          <Link to={`/login?next=${encodeURIComponent(returnUrl)}`} className="flex items-center justify-center gap-2 rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">
            Log in to accept <ArrowRight className="h-4 w-4" />
          </Link>
          <Link to={`/signup?next=${encodeURIComponent(returnUrl)}`} className="flex items-center justify-center rounded-lg border border-slate-300 px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50">
            Create a new account
          </Link>
        </div>
      </AuthShell>
    );
  }

  return (
    <AuthShell title="Workspace invitation">
      {error && <Alert tone="error" className="mb-4">{error}</Alert>}
      {!invite && !error && <p className="text-sm text-slate-500">Loading invitation…</p>}
      {invite && (
        <div className="space-y-4">
          <div className="rounded-xl bg-slate-50 p-4 text-sm">
            <p className="font-semibold text-slate-900">{invite.orgName || "A V-Base workspace"}</p>
            <p className="mt-1 text-slate-500">Role: <span className="font-semibold capitalize">{invite.role}</span></p>
            <p className="text-slate-500">Invited by: {invite.invitedByName || "Workspace owner"}</p>
            <p className="text-slate-500">Status: {invite.status}</p>
          </div>
          {me?.org && (
            <Alert tone="warning">You already belong to a workspace. Leave it before accepting another invitation.</Alert>
          )}
          {!invite.emailMatches && <Alert tone="error">You are signed in as {me?.user.email}. This invitation was sent to a different email.</Alert>}
          {invite.status !== "pending" && <Alert tone="warning">This invitation is no longer pending.</Alert>}
          <Button className="w-full" loading={busy} disabled={!invite.emailMatches || invite.status !== "pending" || Boolean(me?.org)} onClick={() => respond(false)}>
            <ShieldCheck className="h-4 w-4" /> Accept invitation
          </Button>
          <Button variant="outline" className="w-full" loading={busy} disabled={invite.status !== "pending"} onClick={() => respond(true)}>
            Decline
          </Button>
        </div>
      )}
    </AuthShell>
  );
}
