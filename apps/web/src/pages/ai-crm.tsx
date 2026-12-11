import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "@/lib/api";
import { useAuthStore } from "@/lib/store";
import { Lead, QualitySummary } from "@/lib/types";

export function AiCrmPage() {
  const isAdmin = Boolean(useAuthStore((s) => s.user?.is_superuser));
  const [topLeads, setTopLeads] = useState<Lead[]>([]);
  const [quality, setQuality] = useState<QualitySummary | null>(null);
  const [dupCount, setDupCount] = useState<number>(0);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const [leadsRes, qRes, dupsRes] = await Promise.all([
          api.get<{ items: Lead[]; total: number }>("/leads", {
            params: { sort: "lead_score", order: "desc", page_size: 5 },
          }),
          api.get<QualitySummary>("/quality/summary"),
          api.get<any>("/duplicates", { params: { status: "open" } }),
        ]);
        if (cancelled) return;
        setTopLeads(leadsRes.items || []);
        setQuality(qRes);
        setDupCount(dupsRes?.total ?? dupsRes?.items?.length ?? 0);
      } catch (e) {
        console.error(e);
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    load();
    return () => {
      cancelled = true;
    };
  }, []);

  const overallQuality = quality
    ? Math.round(
        (quality.contacts.with_email / Math.max(1, quality.contacts.total)) * 50 +
          (quality.contacts.with_phone / Math.max(1, quality.contacts.total)) * 20 +
          (quality.contacts.with_linkedin / Math.max(1, quality.contacts.total)) * 20 +
          (quality.contacts.with_company / Math.max(1, quality.contacts.total)) * 10
      )
    : 0;

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-xl font-semibold text-[var(--vbase-slate900)]">AI CRM</h1>
        <p className="text-sm text-[var(--vbase-slate500)]">
          Lead scoring, data quality and duplicate insights in one place.
        </p>
      </div>

      {loading ? (
        <div className="flex h-48 items-center justify-center text-sm text-[var(--vbase-slate500)]">Loading…</div>
      ) : (
        <>
          <div className="grid gap-4 md:grid-cols-3">
            <Link to="/leads" className="vbase-card rounded-2xl p-5 hover:shadow-md">
              <div className="text-xs font-medium uppercase tracking-wide text-[var(--vbase-muted)]">Top lead score</div>
              <div className="mt-2 text-3xl font-bold text-[var(--vbase-slate900)]">
                {topLeads[0]?.lead_score ?? 0}
              </div>
              <div className="mt-1 text-sm text-[var(--vbase-slate500)]">
                {topLeads[0]?.full_name || topLeads[0]?.company_name || "No leads yet"}
              </div>
            </Link>
            <Link to="/data-quality" className="vbase-card rounded-2xl p-5 hover:shadow-md">
              <div className="text-xs font-medium uppercase tracking-wide text-[var(--vbase-muted)]">Data quality</div>
              <div className="mt-2 text-3xl font-bold text-[var(--vbase-slate900)]">{overallQuality}%</div>
              <div className="mt-1 text-sm text-[var(--vbase-slate500)]">
                {quality?.contacts.total ?? 0} contacts scored
              </div>
            </Link>
            <Link to="/duplicates" className="vbase-card rounded-2xl p-5 hover:shadow-md">
              <div className="text-xs font-medium uppercase tracking-wide text-[var(--vbase-muted)]">Pending duplicates</div>
              <div className="mt-2 text-3xl font-bold text-[var(--vbase-slate900)]">{dupCount}</div>
              <div className="mt-1 text-sm text-[var(--vbase-slate500)]">Records to review</div>
            </Link>
          </div>

          <div className="vbase-card rounded-2xl p-5">
            <h2 className="text-base font-semibold text-[var(--vbase-slate900)]">Top scored leads</h2>
            {topLeads.length === 0 ? (
              <p className="mt-3 text-sm text-[var(--vbase-slate500)]">No leads yet.</p>
            ) : (
              <ul className="mt-3 divide-y divide-[var(--vbase-border)]">
                {topLeads.map((l) => (
                  <li key={l.id} className="flex items-center justify-between py-2">
                    <div>
                      <div className="text-sm font-medium text-[var(--vbase-slate900)]">
                        {l.full_name || l.company_name || "Unnamed lead"}
                      </div>
                      <div className="text-xs text-[var(--vbase-slate500)]">{l.company_name || l.email || ""}</div>
                    </div>
                    <span className="rounded-full bg-[var(--vbase-indigo)]/10 px-2.5 py-1 text-xs font-semibold text-[var(--vbase-indigo)]">
                      {l.lead_score}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            <div className="mt-4">
              <Link to="/leads" className="text-sm font-medium text-[var(--vbase-indigo)] hover:underline">
                View all leads →
              </Link>
            </div>
          </div>

          <div className="grid gap-4 md:grid-cols-3">
            {isAdmin && (
            <Link to="/crm/scoring" className="vbase-card rounded-2xl p-5 hover:shadow-md">
              <div className="text-sm font-semibold text-[var(--vbase-slate900)]">Lead Scoring</div>
              <p className="mt-1 text-xs text-[var(--vbase-slate500)]">Configure and run scoring rules.</p>
            </Link>
            )}
            <Link to="/data-quality" className="vbase-card rounded-2xl p-5 hover:shadow-md">
              <div className="text-sm font-semibold text-[var(--vbase-slate900)]">Data Quality</div>
              <p className="mt-1 text-xs text-[var(--vbase-slate500)]">Fix missing and invalid records.</p>
            </Link>
            <Link to="/duplicates" className="vbase-card rounded-2xl p-5 hover:shadow-md">
              <div className="text-sm font-semibold text-[var(--vbase-slate900)]">Duplicates</div>
              <p className="mt-1 text-xs text-[var(--vbase-slate500)]">Review and merge duplicate records.</p>
            </Link>
          </div>
        </>
      )}
    </div>
  );
}
