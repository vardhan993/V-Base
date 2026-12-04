import { useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { api, normalizeError } from "@/lib/api";
import { toast } from "@/lib/store";
import { AuthShell } from "@/components/auth-shell";
import { IconLogIn } from "@/lib/icons";

/** Choose a new password from an emailed, single-use token. */
export function ResetPasswordPage() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const token = params.get("token") || "";
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    if (password !== confirm) {
      setError("The two passwords do not match.");
      return;
    }
    if (password.length < 8) {
      setError("Use at least 8 characters.");
      return;
    }
    setLoading(true);
    try {
      await api.post("/auth/password-reset/confirm", {
        token,
        new_password: password,
        confirm_password: confirm,
      });
      toast("Password updated — sign in with the new one.", "success");
      navigate("/login", { replace: true });
    } catch (err: unknown) {
      setError(normalizeError(err));
    } finally {
      setLoading(false);
    }
  };

  if (!token) {
    return (
      <AuthShell title="Reset link incomplete" subtitle="This link is missing its token">
        <p className="text-sm text-[var(--vbase-slate600)]">
          Open the link from your reset email again, or request a new one.
        </p>
        <Link to="/forgot-password" className="vbase-btn-secondary vbase-btn-lg mt-4 w-full justify-center">
          Request a new link
        </Link>
      </AuthShell>
    );
  }

  return (
    <AuthShell title="Choose a new password" subtitle="Your other sessions will be signed out">
      <form onSubmit={handleSubmit} className="flex flex-col gap-4">
        {error && (
          <div className="rounded-lg border border-[var(--vbase-red)]/20 bg-[var(--vbase-red)]/5 p-3 text-sm text-[var(--vbase-red)]">
            {error}
          </div>
        )}
        <div className="flex flex-col gap-1.5">
          <label htmlFor="new-password" className="text-sm font-medium text-[var(--vbase-slate700)]">
            New password
          </label>
          <input
            id="new-password"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="At least 8 characters"
            autoComplete="new-password"
            className="vbase-input"
            required
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="confirm-password" className="text-sm font-medium text-[var(--vbase-slate700)]">
            Confirm new password
          </label>
          <input
            id="confirm-password"
            type="password"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            placeholder="Repeat it"
            autoComplete="new-password"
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
              <IconLogIn className="h-4 w-4" />
              <span>Update password</span>
            </>
          )}
        </button>
      </form>

      <p className="mt-6 text-center text-sm text-[var(--vbase-slate500)]">
        <Link to="/login" className="font-medium text-[var(--vbase-indigo)] hover:underline">
          Back to sign in
        </Link>
      </p>
    </AuthShell>
  );
}
