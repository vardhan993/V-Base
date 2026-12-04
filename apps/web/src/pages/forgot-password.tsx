import { useState } from "react";
import { Link } from "react-router-dom";
import { api, normalizeError } from "@/lib/api";
import { AuthShell } from "@/components/auth-shell";
import { IconMail } from "@/lib/icons";

/**
 * Request a password reset link.
 *
 * The backend answers the same way whether or not the address exists, so this
 * page never claims "no such account": it says a link is on its way if the email
 * is registered, which is also the only honest thing it can say.
 */
export function ForgotPasswordPage() {
  const [email, setEmail] = useState("");
  const [loading, setLoading] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState("");

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setLoading(true);
    try {
      await api.post("/auth/password-reset/request", { email });
      setSent(true);
    } catch (err: unknown) {
      setError(normalizeError(err));
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthShell title="Reset your password" subtitle="We will email you a link to choose a new one">
      {sent ? (
        <div className="flex flex-col gap-4">
          <div className="rounded-lg border border-[var(--vbase-green)]/25 bg-[var(--vbase-green)]/5 p-3 text-sm text-[var(--vbase-slate700)]">
            If <span className="font-medium">{email}</span> is registered, a reset link is on its way. It expires in 2
            hours.
          </div>
          <Link to="/login" className="vbase-btn-secondary vbase-btn-lg w-full justify-center">
            Back to sign in
          </Link>
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="flex flex-col gap-4">
          {error && (
            <div className="rounded-lg border border-[var(--vbase-red)]/20 bg-[var(--vbase-red)]/5 p-3 text-sm text-[var(--vbase-red)]">
              {error}
            </div>
          )}
          <div className="flex flex-col gap-1.5">
            <label htmlFor="reset-email" className="text-sm font-medium text-[var(--vbase-slate700)]">
              Email address
            </label>
            <input
              id="reset-email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@company.com"
              autoComplete="email"
              className="vbase-input"
              required
            />
          </div>
          <button
            type="submit"
            disabled={loading}
            data-loading={loading}
            className="vbase-btn-primary vbase-btn-lg mt-1 w-full"
          >
            {loading ? (
              <svg className="h-4 w-4 animate-spin" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M21 12a9 9 0 1 1-6.219-8.56" />
              </svg>
            ) : (
              <>
                <IconMail className="h-4 w-4" />
                <span>Send reset link</span>
              </>
            )}
          </button>
        </form>
      )}

      <p className="mt-6 text-center text-sm text-[var(--vbase-slate500)]">
        Remembered it?{" "}
        <Link to="/login" className="font-medium text-[var(--vbase-indigo)] hover:underline">
          Sign in
        </Link>
      </p>
    </AuthShell>
  );
}
