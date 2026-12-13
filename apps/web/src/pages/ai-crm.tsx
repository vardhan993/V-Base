import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "@/lib/api";
import {
  convexEnabled,
  fetchAiCrmDashboard,
  fetchQualitySummary,
  markConvexOutcome,
} from "@/lib/convex";
import { useAuthStore, toast } from "@/lib/store";
import { Lead, QualitySummary } from "@/lib/types";

interface TrendRow {
  period: string | null;
  count: number;
  avg_score: number;
  avg_quality: number;
}

interface ReviewContact {
  id: number | string;
  name?: string | null;
  email?: string | null;
  phone?: string | null;
  data_quality_score?: number;
}

interface DupCandidate {
  id: number;
  entity_type: string;
  match_type: string;
  match_score: number;
  status: string;
  record?: { id: number; name?: string; company_name?: string; email?: string; domain?: string } | null;
  match?: { id: number; name?: string; company_name?: string; email?: string; domain?: string } | null;
}

function nextAction(lead: Lead): string {
  if (lead.do_not_contact) return "Do not contact";
  if (!lead.email) return "Find an email address";
  if (!lead.phone) return "Find a phone number";
  if (lead.next_follow_up_at) return "Complete the scheduled follow-up";
  if (lead.lead_score >= 80) return "Call now";
  if (lead.engagement_score === 0) return "Log the first interaction";
  return "Send outreach";
}

function outreachDraft(lead: Lead): string {
  const name = lead.first_name || lead.full_name || "there";
  const company = lead.company_name ? ` at ${lead.company_name}` : "";
  return `Hi ${name},\n\nI am reaching out because ${lead.company_name || "your team"} looks like a strong fit for what we do${company ? "" : ""}. Would you be open to a short call this week?\n\nBest regards`;
}

export function AiCrmPage() {
  const isAdmin = Boolean(useAuthStore((s) => s.user?.is_superuser));
  const [topLeads, setTopLeads] = useState<Lead[]>([]);
  const [quality, setQuality] = useState<QualitySummary | null>(null);
  const [dupCount, setDupCount] = useState<number>(0);
  const [dups, setDups] = useState<DupCandidate[]>([]);
  const [reviewContacts, setReviewContacts] = useState<ReviewContact[]>([]);
  const [trends, setTrends] = useState<TrendRow[]>([]);
  // Duplicates are not in the Convex schema yet, so that card says where they live.
  const [duplicatesAvailable, setDuplicatesAvailable] = useState(!convexEnabled);
  const [owners, setOwners] = useState<{ id: number; full_name?: string | null; email: string }[]>([]);
  const [loading, setLoading] = useState(true);
  const [expanded, setExpanded] = useState<number | null>(null);
  const [draftFor, setDraftFor] = useState<number | null>(null);
  const [filters, setFilters] = useState({
    lifecycle_stage: "",
    lead_status: "",
    min_score: "",
    owner_id: "",
  });

  const load = async () => {
    setLoading(true);
    try {
      // Convex deployment configured: one query returns the whole page.
      if (convexEnabled) {
        // The quality totals need every row, so they come from paged queries.
        const [dashboard, qualitySummary] = await Promise.all([
          fetchAiCrmDashboard({
            lifecycleStage: filters.lifecycle_stage || undefined,
            leadStatus: filters.lead_status || undefined,
            minScore: filters.min_score ? Number(filters.min_score) : undefined,
            ownerId: filters.owner_id ? Number(filters.owner_id) : undefined,
          }),
          fetchQualitySummary(),
        ]);
        setTopLeads(dashboard.leads || []);
        setQuality(qualitySummary);
        setTrends(dashboard.trends || []);
        setReviewContacts(dashboard.reviewContacts || []);
        setDups([]);
        setDupCount(0);
        setDuplicatesAvailable(dashboard.duplicatesAvailable);
        setOwners([]);
        return;
      }

      const params: Record<string, any> = {
        sort: "lead_score",
        order: "desc",
        page_size: 25,
      };
      if (filters.lifecycle_stage) params.lifecycle_stage = filters.lifecycle_stage;
      if (filters.lead_status) params.lead_status = filters.lead_status;
      if (filters.min_score) params.min_score = Number(filters.min_score);
      if (filters.owner_id) params.owner_id = Number(filters.owner_id);

      const [leadsRes, qRes, dupsRes, reviewRes, trendsRes] = await Promise.all([
        api.get<{ items: Lead[]; total: number }>("/leads", { params }),
        api.get<QualitySummary>("/quality/summary"),
        api.get<any>("/duplicates", { params: { status: "open" } }),
        api.get<any>("/quality/contacts/needs-review", { params: { low_score: 60 } }),
        api.get<TrendRow[]>("/leads/trends"),
      ]);
      setTopLeads(leadsRes.items || []);
      setQuality(qRes);
      setDupCount(dupsRes?.total ?? dupsRes?.items?.length ?? 0);
      setDups((dupsRes?.items || []).slice(0, 5));
      setReviewContacts((reviewRes || []).slice(0, 8));
      setTrends(trendsRes || []);

      if (isAdmin) {
        try {
          const usersRes = await api.get<any>("/users", { params: { page_size: 100 } });
          setOwners(usersRes?.items || []);
        } catch {
          setOwners([]);
        }
      }
    } catch (e) {
      console.error(e);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filters.lifecycle_stage, filters.lead_status, filters.min_score, filters.owner_id]);

  const overallQuality = quality
    ? Math.round(
        (quality.contacts.with_email / Math.max(1, quality.contacts.total)) * 50 +
          (quality.contacts.with_phone / Math.max(1, quality.contacts.total)) * 20 +
          (quality.contacts.with_linkedin / Math.max(1, quality.contacts.total)) * 20 +
          (quality.contacts.with_company / Math.max(1, quality.contacts.total)) * 10
      )
    : 0;

  const hotLeads = topLeads.filter((l) => l.lead_score >= 80);
  const staleLeads = topLeads.filter((l) => l.lead_score >= 50 && l.engagement_score === 0);
  const weekAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
  const recentlyRescored = topLeads.filter(
    (l) => l.score_updated_at && new Date(l.score_updated_at).getTime() >= weekAgo
  );

  const markOutcome = async (lead: Lead, outcome: "won" | "lost") => {
    try {
      if (convexEnabled && lead.convex_id) {
        await markConvexOutcome(lead.convex_id, outcome);
      } else {
        await api.post(`/leads/${lead.id}/outcome`, { outcome });
      }
      toast(`Lead marked ${outcome}`, "success");
      load();
    } catch (e) {
      toast("Could not save outcome", "error");
    }
  };

  const mergeDup = async (id: number, keepId: number) => {
    try {
      await api.post(`/duplicates/${id}/merge`, { keep_record_id: keepId });
      toast("Merged", "success");
      load();
    } catch (e) {
      toast("Merge failed", "error");
    }
  };

  const keepBothDup = async (id: number) => {
    try {
      await api.post(`/duplicates/${id}/keep-both`);
      toast("Kept both", "success");
      load();
    } catch (e) {
      toast("Action failed", "error");
    }
  };

  const ignoreDup = async (id: number) => {
    try {
      await api.post(`/duplicates/${id}/ignore`);
      toast("Ignored", "success");
      load();
    } catch (e) {
      toast("Action failed", "error");
    }
  };

  const reopenDup = async (id: number) => {
    try {
      await api.post(`/duplicates/${id}/reopen`);
      toast("Reopened", "success");
      load();
    } catch (e) {
      toast("Action failed", "error");
    }
  };

  const maxTrend = Math.max(1, ...trends.map((t) => t.avg_score));

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-xl font-semibold text-[var(--vbase-slate900)]">AI CRM</h1>
        <p className="text-sm text-[var(--vbase-slate500)]">
          Lead scoring, data quality, duplicates, trends, and outreach in one place.
        </p>
        {convexEnabled && (
          <p className="mt-2 rounded-xl bg-[var(--vbase-slate100)] px-3 py-2 text-xs text-[var(--vbase-slate600)]">
            This page reads a copy of the database. It is not live: records you add or edit in the app
            appear here only after the next data copy.
          </p>
        )}
      </div>

      <div className="vbase-card rounded-2xl p-3 sm:p-4">
        {/* One control per row on a phone, in a line on a tablet or desktop. */}
        <div className="grid grid-cols-1 gap-2 sm:flex sm:flex-wrap sm:gap-3">
          <select
            className="vbase-input w-full sm:w-auto"
            value={filters.lifecycle_stage}
            onChange={(e) => setFilters((f) => ({ ...f, lifecycle_stage: e.target.value }))}
          >
            <option value="">All lifecycle stages</option>
            {["New", "Working", "Qualified", "Unqualified", "Nurture", "Converted"].map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
          <select
            className="vbase-input w-full sm:w-auto"
            value={filters.lead_status}
            onChange={(e) => setFilters((f) => ({ ...f, lead_status: e.target.value }))}
          >
            <option value="">All lead statuses</option>
            {["New", "Open", "Working", "Contacted", "Nurture", "Disqualified"].map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
          <input
            className="vbase-input w-full sm:w-auto"
            inputMode="numeric"
            placeholder="Minimum score"
            value={filters.min_score}
            onChange={(e) => setFilters((f) => ({ ...f, min_score: e.target.value }))}
          />
          {isAdmin && (
            <select
              className="vbase-input w-full sm:w-auto"
              value={filters.owner_id}
              onChange={(e) => setFilters((f) => ({ ...f, owner_id: e.target.value }))}
            >
              <option value="">All owners</option>
              {owners.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.full_name || o.email}
                </option>
              ))}
            </select>
          )}
        </div>
      </div>

      {loading ? (
        <div className="flex h-48 items-center justify-center text-sm text-[var(--vbase-slate500)]">Loading…</div>
      ) : (
        <>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 sm:gap-4">
            <Link to="/leads" className="vbase-card rounded-2xl p-4 hover:shadow-md sm:p-5">
              <div className="text-xs font-medium uppercase tracking-wide text-[var(--vbase-muted)]">Top lead score</div>
              <div className="mt-2 text-2xl font-bold text-[var(--vbase-slate900)] sm:text-3xl">
                {topLeads[0]?.lead_score ?? 0}
              </div>
              <div className="mt-1 text-sm text-[var(--vbase-slate500)]">
                {topLeads[0]?.full_name || topLeads[0]?.company_name || "No leads yet"}
              </div>
            </Link>
            <Link to="/data-quality" className="vbase-card rounded-2xl p-4 hover:shadow-md sm:p-5">
              <div className="text-xs font-medium uppercase tracking-wide text-[var(--vbase-muted)]">Data quality</div>
              <div className="mt-2 text-2xl font-bold text-[var(--vbase-slate900)] sm:text-3xl">{overallQuality}%</div>
              <div className="mt-1 text-sm text-[var(--vbase-slate500)]">
                {quality?.contacts.total ?? 0} contacts scored
              </div>

            </Link>
            <Link to="/duplicates" className="vbase-card rounded-2xl p-4 hover:shadow-md sm:p-5">
              <div className="text-xs font-medium uppercase tracking-wide text-[var(--vbase-muted)]">Pending duplicates</div>
              <div className="mt-2 text-2xl font-bold text-[var(--vbase-slate900)] sm:text-3xl">{dupCount}</div>
              <div className="mt-1 text-sm text-[var(--vbase-slate500)]">Records to review</div>
            </Link>
          </div>

          {isAdmin && (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 sm:gap-4">
              <Link to="/crm/scoring" className="vbase-card rounded-2xl p-4 hover:shadow-md sm:p-5">
                <div className="text-sm font-semibold text-[var(--vbase-slate900)]">Lead Scoring</div>
                <p className="mt-1 text-xs text-[var(--vbase-slate500)]">Configure and run scoring rules.</p>
              </Link>
              <Link to="/data-quality" className="vbase-card rounded-2xl p-5 hover:shadow-md">
                <div className="text-sm font-semibold text-[var(--vbase-slate900)]">Data Quality</div>
                <p className="mt-1 text-xs text-[var(--vbase-slate500)]">Fix missing and invalid records.</p>
              </Link>
              <Link to="/duplicates" className="vbase-card rounded-2xl p-5 hover:shadow-md">
                <div className="text-sm font-semibold text-[var(--vbase-slate900)]">Duplicates</div>
                <p className="mt-1 text-xs text-[var(--vbase-slate500)]">Review and merge duplicate records.</p>
              </Link>
            </div>
          )}

          <div className="grid gap-4 lg:grid-cols-2">
            <div className="vbase-card rounded-2xl p-5">
              <h2 className="text-base font-semibold text-[var(--vbase-slate900)]">Top scored leads</h2>
              {topLeads.length === 0 ? (
                <p className="mt-3 text-sm text-[var(--vbase-slate500)]">No leads yet.</p>
              ) : (
                <ul className="mt-3 divide-y divide-[var(--vbase-border)]">
                  {topLeads.map((l) => (
                    <li key={l.id} className="py-3">
                      <div className="flex items-center justify-between gap-3">
                        <div className="min-w-0">
                          <div className="text-sm font-medium text-[var(--vbase-slate900)]">
                            {l.full_name || l.company_name || "Unnamed lead"}
                          </div>
                          <div className="text-xs text-[var(--vbase-slate500)]">{l.company_name || l.email || ""}</div>
                          <div className="mt-1 text-xs text-[var(--vbase-indigo)]">Next action: {nextAction(l)}</div>
                        </div>
                        <div className="flex items-center gap-2">
                          <button
                            className="vbase-btn-ghost text-xs"
                            onClick={() => setExpanded(expanded === l.id ? null : l.id)}
                          >
                            {expanded === l.id ? "Hide" : "Why"}
                          </button>
                          <span className="rounded-full bg-[var(--vbase-indigo)]/10 px-2.5 py-1 text-xs font-semibold text-[var(--vbase-indigo)]">
                            {l.lead_score}
                          </span>
                        </div>
                      </div>
                      {expanded === l.id && (
                        <div className="mt-2 rounded-lg border border-[var(--vbase-border)] bg-[var(--vbase-bg-alt)] p-3 text-xs">
                          <div className="mb-2 text-[var(--vbase-slate500)]">
                            Fit {l.fit_score} · Engagement {l.engagement_score} · {l.score_summary}
                          </div>
                          <ul className="space-y-1">
                            {(l.score_breakdown || []).map((r) => (
                              <li key={r.key} className="flex items-center justify-between gap-2">
                                <span className={r.earned ? "text-[var(--vbase-slate700)]" : "text-[var(--vbase-slate400)]"}>
                                  {r.label}
                                </span>
                                <span className={r.earned ? "font-semibold text-[var(--vbase-green)]" : "text-[var(--vbase-slate400)]"}>
                                  {r.points}/{r.weight}
                                </span>
                              </li>
                            ))}
                          </ul>
                          <div className="mt-3 flex flex-wrap gap-2">
                            <button className="vbase-btn-secondary text-xs" onClick={() => setDraftFor(draftFor === l.id ? null : l.id)}>
                              {draftFor === l.id ? "Hide draft" : "Draft outreach"}
                            </button>
                            <button className="vbase-btn-secondary text-xs" onClick={() => markOutcome(l, "won")}>
                              Mark won
                            </button>
                            <button className="vbase-btn-ghost text-xs" onClick={() => markOutcome(l, "lost")}>
                              Mark lost
                            </button>
                            <Link to={`/leads/${l.id}`} className="vbase-btn-ghost text-xs">
                              Open lead
                            </Link>
                          </div>
                          {draftFor === l.id && (
                            <textarea
                              className="vbase-input mt-2 h-32 w-full text-xs"
                              readOnly
                              value={outreachDraft(l)}
                              onFocus={(e) => e.target.select()}
                            />
                          )}
                        </div>
                      )}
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

            <div className="vbase-card rounded-2xl p-5">
              <h2 className="text-base font-semibold text-[var(--vbase-slate900)]">Alerts</h2>
              <div className="mt-3 space-y-3">
                <div>
                  <div className="text-xs font-semibold uppercase tracking-wide text-[var(--vbase-muted)]">Hot leads</div>
                  {hotLeads.length === 0 ? (
                    <p className="mt-1 text-sm text-[var(--vbase-slate500)]">No hot leads right now.</p>
                  ) : (
                    <ul className="mt-1 space-y-1 text-sm">
                      {hotLeads.slice(0, 6).map((l) => (
                        <li key={l.id} className="flex items-center justify-between">
                          <span>{l.full_name || l.company_name || "Unnamed lead"}</span>
                          <span className="font-semibold text-[var(--vbase-indigo)]">{l.lead_score}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
                <div>
                  <div className="text-xs font-semibold uppercase tracking-wide text-[var(--vbase-muted)]">Score changed this week</div>
                  {recentlyRescored.length === 0 ? (
                    <p className="mt-1 text-sm text-[var(--vbase-slate500)]">No score changes this week.</p>
                  ) : (
                    <ul className="mt-1 space-y-1 text-sm">
                      {recentlyRescored.slice(0, 6).map((l) => (
                        <li key={l.id} className="flex items-center justify-between">
                          <span>{l.full_name || l.company_name || "Unnamed lead"}</span>
                          <span className="text-[var(--vbase-slate500)]">
                            {l.lead_score} · {new Date(l.score_updated_at!).toLocaleDateString()}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
                <div>
                  <div className="text-xs font-semibold uppercase tracking-wide text-[var(--vbase-muted)]">Needs activity</div>
                  {staleLeads.length === 0 ? (
                    <p className="mt-1 text-sm text-[var(--vbase-slate500)]">No high-score leads are waiting for activity.</p>
                  ) : (
                    <ul className="mt-1 space-y-1 text-sm">
                      {staleLeads.slice(0, 6).map((l) => (
                        <li key={l.id} className="flex items-center justify-between">
                          <span>{l.full_name || l.company_name || "Unnamed lead"}</span>
                          <span className="text-[var(--vbase-amber)]">No recent interaction</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            </div>
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <div className="vbase-card rounded-2xl p-5">
              <h2 className="text-base font-semibold text-[var(--vbase-slate900)]">Data quality drill-down</h2>
              <div className="mt-3 grid gap-2 text-sm">
                <div className="flex items-center justify-between">
                  <span>Contacts with email</span>
                  <span>{quality?.contacts.with_email ?? 0}/{quality?.contacts.total ?? 0}</span>
                </div>
                <div className="flex items-center justify-between">
                  <span>Contacts with phone</span>
                  <span>{quality?.contacts.with_phone ?? 0}/{quality?.contacts.total ?? 0}</span>
                </div>
                <div className="flex items-center justify-between">
                  <span>Contacts with LinkedIn</span>
                  <span>{quality?.contacts.with_linkedin ?? 0}/{quality?.contacts.total ?? 0}</span>
                </div>
                <div className="flex items-center justify-between">
                  <span>Invalid emails</span>
                  <span>{quality?.contacts.invalid_email ?? 0}</span>
                </div>
                <div className="flex items-center justify-between">
                  <span>Missing phone</span>
                  <span>{quality?.contacts.missing_phone ?? 0}</span>
                </div>
                <div className="flex items-center justify-between">
                  <span>Stale contacts</span>
                  <span>{quality?.contacts.stale ?? 0}</span>
                </div>
              </div>
              <div className="mt-4">
                <div className="text-xs font-semibold uppercase tracking-wide text-[var(--vbase-muted)]">Needs review</div>
                {reviewContacts.length === 0 ? (
                  <p className="mt-1 text-sm text-[var(--vbase-slate500)]">No contacts need review.</p>
                ) : (
                  <ul className="mt-1 space-y-2">
                    {reviewContacts.map((c) => (
                      <li key={c.id} className="flex items-center justify-between gap-2 text-sm">
                        <span className="min-w-0 truncate">{c.name || c.email || `Contact ${c.id}`}</span>
                        <Link to={`/contacts/${c.id}/edit`} className="vbase-btn-ghost text-xs">
                          Fix
                        </Link>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>

            <div className="vbase-card rounded-2xl p-5">
              <h2 className="text-base font-semibold text-[var(--vbase-slate900)]">Duplicate review</h2>
              {!duplicatesAvailable ? (
                <p className="mt-2 text-sm text-[var(--vbase-slate500)]">
                  Duplicate review still runs on the old backend. Open the duplicate center to review
                  and merge there.
                </p>
              ) : (
                <>
              <p className="mt-1 text-sm text-[var(--vbase-slate500)]">{dupCount} open candidates</p>
              {dups.length === 0 ? (
                <p className="mt-3 text-sm text-[var(--vbase-slate500)]">No open duplicates.</p>
              ) : (
                <ul className="mt-3 space-y-3">
                  {dups.map((c) => (
                    <li key={c.id} className="rounded-lg border border-[var(--vbase-border)] p-3 text-sm">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium">{c.match_type} match · {Math.round(c.match_score * 100)}%</span>
                        <span className="text-xs text-[var(--vbase-slate500)]">{c.entity_type}</span>
                      </div>
                      <div className="mt-1 text-xs text-[var(--vbase-slate500)]">
                        {c.record?.name || c.record?.company_name || c.record?.email} vs {c.match?.name || c.match?.company_name || c.match?.email}
                      </div>
                      <div className="mt-2 flex flex-wrap gap-2">
                        {c.record?.id && c.match?.id && (
                          <>
                            <button className="vbase-btn-primary text-xs" onClick={() => mergeDup(c.id, c.record!.id)}>
                              Merge into {c.record.id}
                            </button>
                            <button className="vbase-btn-secondary text-xs" onClick={() => mergeDup(c.id, c.match!.id)}>
                              Merge into {c.match.id}
                            </button>
                          </>
                        )}
                        <button className="vbase-btn-secondary text-xs" onClick={() => keepBothDup(c.id)}>
                          Keep both
                        </button>
                        <button className="vbase-btn-ghost text-xs" onClick={() => ignoreDup(c.id)}>
                          Ignore
                        </button>
                        <button className="vbase-btn-ghost text-xs" onClick={() => reopenDup(c.id)}>
                          Reopen
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
                </>
              )}
              <div className="mt-4">
                <Link to="/duplicates" className="text-sm font-medium text-[var(--vbase-indigo)] hover:underline">
                  Open duplicate center →
                </Link>
              </div>
            </div>
          </div>

          <div className="vbase-card rounded-2xl p-5">
            <h2 className="text-base font-semibold text-[var(--vbase-slate900)]">Score and quality trends</h2>
            {trends.length === 0 ? (
              <p className="mt-3 text-sm text-[var(--vbase-slate500)]">No trend data yet.</p>
            ) : (
              <div className="mt-3 space-y-3">
                {trends.map((t) => (
                  <div key={t.period} className="text-sm">
                    <div className="flex items-center justify-between gap-2 text-xs text-[var(--vbase-slate500)]">
                      <span className="font-medium text-[var(--vbase-slate700)]">
                        {t.period ? new Date(t.period).toLocaleDateString(undefined, { month: "short", year: "2-digit" }) : "—"}
                      </span>
                      <span>
                        {t.avg_score} score · {t.avg_quality}% quality · {t.count} leads
                      </span>
                    </div>
                    <div className="mt-1 h-2 rounded bg-[var(--vbase-indigo)]/20">
                      <div
                        className="h-2 rounded bg-[var(--vbase-indigo)]"
                        style={{ width: `${Math.max(4, (t.avg_score / maxTrend) * 100)}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
