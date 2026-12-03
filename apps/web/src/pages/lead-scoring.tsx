import { useEffect, useState } from "react";
import { IconLoader2, IconSparkles } from "@/lib/icons";
import { api, normalizeError } from "@/lib/api";
import { useAuthStore, toast } from "@/lib/store";
import { formatDateTime } from "@/lib/crm-api";

interface ScoringConfig {
  weights: Record<string, number>;
  target_industries: string[];
  target_countries: string[];
  size_band: string;
  updated_at?: string | null;
}

export function LeadScoringPage() {
  const { user } = useAuthStore();
  const [config, setConfig] = useState<ScoringConfig | null>(null);
  const [weights, setWeights] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const data = await api.get<ScoringConfig>("/leads/scoring-rules");
      setConfig(data);
      setWeights(Object.fromEntries(Object.entries(data.weights).map(([key, value]) => [key, String(value)])));
    } catch (err) {
      toast(normalizeError(err), "error");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const save = async () => {
    if (!config) return;
    setSaving(true);
    try {
      const payload = Object.fromEntries(Object.entries(weights).map(([key, value]) => [key, Number(value) || 0]));
      await api.put("/leads/scoring-rules", { weights: payload });
      toast("Scoring weights saved", "success");
      load();
    } catch (err) {
      toast(normalizeError(err), "error");
    } finally {
      setSaving(false);
    }
  };

  const canEdit = Boolean(user?.is_superuser);

  return (
    <div className="flex flex-col gap-4">
      <header>
        <h1 className="text-xl font-semibold text-[var(--vbase-slate900)]">Lead Scoring</h1>
        <p className="mt-0.5 text-sm text-[var(--vbase-slate500)]">
          Scores are recalculated from these weights and stored on each lead. Higher weights mean a signal contributes more.
        </p>
      </header>

      {loading || !config ? (
        <div className="flex h-48 items-center justify-center text-sm text-[var(--vbase-slate500)]"><IconLoader2 className="mr-2 h-5 w-5 animate-spin" /> Loading rules…</div>
      ) : (
        <div className="grid gap-4 lg:grid-cols-3">
          <section className="vbase-card p-4 lg:col-span-2">
            <h2 className="flex items-center gap-2 text-sm font-semibold"><IconSparkles className="h-4 w-4 text-[var(--vbase-indigo)]" /> Weights</h2>
            <div className="mt-3 grid gap-2 sm:grid-cols-2">
              {Object.entries(weights).map(([key, value]) => (
                <label key={key} className="flex flex-col gap-1 text-xs capitalize text-[var(--vbase-slate500)]">
                  {key.replace(/_/g, " ")}
                  <input
                    value={value}
                    disabled={!canEdit}
                    inputMode="numeric"
                    onChange={(e) => setWeights((current) => ({ ...current, [key]: e.target.value }))}
                    className="vbase-input"
                  />
                </label>
              ))}
            </div>
            <div className="mt-4 flex items-center justify-between">
              {!canEdit && <p className="text-[11px] text-[var(--vbase-slate400)]">Only an administrator can change scoring.</p>}
              {canEdit && <span />}
              <button onClick={save} disabled={saving || !canEdit} className="vbase-btn-primary">{saving ? "Saving…" : "Save weights"}</button>
            </div>
          </section>

          <section className="vbase-card p-4">
            <h2 className="text-sm font-semibold">Target profile</h2>
            <dl className="mt-2 space-y-2 text-sm">
              <div>
                <dt className="text-[11px] uppercase tracking-wide text-[var(--vbase-slate400)]">Industries</dt>
                <dd className="text-[var(--vbase-slate600)]">{config.target_industries.join(", ") || "Any"}</dd>
              </div>
              <div>
                <dt className="text-[11px] uppercase tracking-wide text-[var(--vbase-slate400)]">Countries</dt>
                <dd className="text-[var(--vbase-slate600)]">{config.target_countries.join(", ") || "Any"}</dd>
              </div>
              <div>
                <dt className="text-[11px] uppercase tracking-wide text-[var(--vbase-slate400)]">Size band</dt>
                <dd className="text-[var(--vbase-slate600)]">{config.size_band}</dd>
              </div>
              <div>
                <dt className="text-[11px] uppercase tracking-wide text-[var(--vbase-slate400)]">Last updated</dt>
                <dd className="text-[var(--vbase-slate600)]">{config.updated_at ? formatDateTime(config.updated_at) : "Defaults"}</dd>
              </div>
            </dl>
            <p className="mt-3 text-[11px] text-[var(--vbase-slate400)]">
              Target-profile fields are managed through the API (<code>PUT /leads/scoring-rules</code>); this page edits weights only.
            </p>
          </section>
        </div>
      )}
    </div>
  );
}
