import { query, mutation } from "./_generated/server";
import { v } from "convex/values";
import { Doc } from "./_generated/dataModel";
import { scoreLead, ScoreRule, ActivityStats } from "./scoring";
import { token, requireUser } from "./auth";

/**
 * Leads: the prospect pipeline, with explainable scoring.
 *
 * A lead's score is stored (like the REST API does) so list and trend queries
 * stay cheap; `rescore` recomputes it from the rules in `scoring.ts`.
 */

const leadFields = {
  legacyId: v.optional(v.number()),
  companyId: v.optional(v.id("companies")),
  firstName: v.optional(v.string()),
  lastName: v.optional(v.string()),
  fullName: v.optional(v.string()),
  jobTitle: v.optional(v.string()),
  department: v.optional(v.string()),
  seniority: v.optional(v.string()),
  email: v.optional(v.string()),
  emailStatus: v.optional(v.string()),
  phone: v.optional(v.string()),
  phoneStatus: v.optional(v.string()),
  linkedinUrl: v.optional(v.string()),
  website: v.optional(v.string()),
  companyName: v.optional(v.string()),
  companyDomain: v.optional(v.string()),
  industry: v.optional(v.string()),
  employeeCount: v.optional(v.number()),
  companySize: v.optional(v.string()),
  city: v.optional(v.string()),
  state: v.optional(v.string()),
  country: v.optional(v.string()),
  leadSource: v.optional(v.string()),
  campaign: v.optional(v.string()),
  lifecycleStage: v.string(),
  leadStatus: v.string(),
  priority: v.string(),
  ownerId: v.optional(v.number()),
  nextFollowUpAt: v.optional(v.number()),
  consentStatus: v.optional(v.string()),
  doNotContact: v.boolean(),
  notes: v.optional(v.string()),
  createdAt: v.optional(v.number()),
};

/** Completeness score, 0-100. Same weighting as the REST lead quality score. */
export function leadQuality(input: {
  email?: string;
  phone?: string;
  linkedinUrl?: string;
  jobTitle?: string;
  companyName?: string;
  country?: string;
  industry?: string;
}): number {
  let score = 0;
  if (input.email) score += 25;
  if (input.phone) score += 20;
  if (input.linkedinUrl) score += 15;
  if (input.jobTitle) score += 15;
  if (input.companyName) score += 10;
  if (input.country) score += 10;
  if (input.industry) score += 5;
  return Math.min(100, score);
}

function displayName(doc: Doc<"leads">): string {
  return (
    doc.fullName ||
    [doc.firstName, doc.lastName].filter(Boolean).join(" ") ||
    doc.email ||
    doc.companyName ||
    "Unnamed lead"
  );
}

/** The shape the SPA expects from `GET /leads`. */
export function toApiLead(doc: Doc<"leads">) {
  return {
    id: doc.legacyId ?? doc._id,
    convex_id: doc._id,
    first_name: doc.firstName ?? null,
    last_name: doc.lastName ?? null,
    full_name: doc.fullName ?? null,
    name: displayName(doc),
    job_title: doc.jobTitle ?? null,
    department: doc.department ?? null,
    seniority: doc.seniority ?? null,
    email: doc.email ?? null,
    email_status: doc.emailStatus ?? null,
    phone: doc.phone ?? null,
    phone_status: doc.phoneStatus ?? null,
    linkedin_url: doc.linkedinUrl ?? null,
    website: doc.website ?? null,
    company_name: doc.companyName ?? null,
    company_domain: doc.companyDomain ?? null,
    industry: doc.industry ?? null,
    employee_count: doc.employeeCount ?? null,
    company_size: doc.companySize ?? null,
    city: doc.city ?? null,
    state: doc.state ?? null,
    country: doc.country ?? null,
    lead_source: doc.leadSource ?? null,
    campaign: doc.campaign ?? null,
    lifecycle_stage: doc.lifecycleStage,
    lead_status: doc.leadStatus,
    priority: doc.priority,
    lead_score: doc.leadScore,
    score_breakdown: doc.scoreBreakdown,
    score_updated_at: doc.scoreUpdatedAt ? new Date(doc.scoreUpdatedAt).toISOString() : null,
    fit_score: doc.fitScore,
    engagement_score: doc.engagementScore,
    score_summary: doc.scoreSummary,
    owner_id: doc.ownerId ?? null,
    company_id: doc.companyId ?? null,
    next_follow_up_at: doc.nextFollowUpAt ? new Date(doc.nextFollowUpAt).toISOString() : null,
    consent_status: doc.consentStatus ?? null,
    do_not_contact: doc.doNotContact,
    outcome: doc.outcome ?? null,
    notes: doc.notes ?? null,
    data_quality_score: doc.dataQualityScore,
    is_archived: doc.isArchived,
    created_at: new Date(doc.createdAt).toISOString(),
    updated_at: new Date(doc.updatedAt).toISOString(),
  };
}

/** Real activity counts for a lead, used by the engagement rules. */
async function activityStats(
  ctx: { db: any },
  leadId: Doc<"leads">["_id"]
): Promise<ActivityStats> {
  const rows = await ctx.db
    .query("activities")
    .withIndex("by_lead", (q: any) => q.eq("leadId", leadId))
    .collect();
  const cutOff = Date.now() - 30 * 86_400_000;
  const lastActivityAt = rows.length
    ? rows.reduce((latest: number, row: any) => Math.max(latest, row.at), 0)
    : undefined;
  return {
    activityCount: rows.length,
    recentActivityCount: rows.filter((row: any) => row.at >= cutOff).length,
    lastActivityAt,
  };
}

/** The lead fields the rules read. */
type ScoreFacts = Pick<
  Doc<"leads">,
  | "email"
  | "phone"
  | "linkedinUrl"
  | "jobTitle"
  | "seniority"
  | "companyName"
  | "companyId"
  | "employeeCount"
  | "industry"
  | "country"
  | "nextFollowUpAt"
  | "consentStatus"
>;

/**
 * Score a lead and return the columns that hold the result. A lead that is not
 * stored yet has no id, and so no activities.
 */
async function computeScore(
  ctx: { db: any },
  doc: ScoreFacts,
  leadId: Doc<"leads">["_id"] | null,
) {
  const stats = leadId
    ? await activityStats(ctx, leadId)
    : { activityCount: 0, recentActivityCount: 0, lastActivityAt: undefined };
  const result = scoreLead(
    {
      email: doc.email,
      phone: doc.phone,
      linkedinUrl: doc.linkedinUrl,
      jobTitle: doc.jobTitle,
      seniority: doc.seniority,
      companyName: doc.companyName,
      companyId: doc.companyId,
      employeeCount: doc.employeeCount,
      industry: doc.industry,
      country: doc.country,
      nextFollowUpAt: doc.nextFollowUpAt,
      consentStatus: doc.consentStatus,
    },
    stats
  );
  return {
    leadScore: result.totalScore,
    fitScore: result.fitScore,
    engagementScore: result.engagementScore,
    scoreSummary: result.summary,
    scoreBreakdown: result.rules as ScoreRule[],
    scoreUpdatedAt: Date.now(),
  };
}

export const list = query({
  args: {
    token,
    lifecycleStage: v.optional(v.string()),
    leadStatus: v.optional(v.string()),
    minScore: v.optional(v.number()),
    ownerId: v.optional(v.number()),
    search: v.optional(v.string()),
    limit: v.optional(v.number()),
    includeArchived: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    await requireUser(args.token);
    const limit = Math.min(args.limit ?? 50, 200);
    const needle = (args.search ?? "").trim().toLowerCase();
    const rows = await ctx.db.query("leads").collect();
    const filtered = rows
      .filter((row) => args.includeArchived || !row.isArchived)
      .filter((row) => (args.lifecycleStage ? row.lifecycleStage === args.lifecycleStage : true))
      .filter((row) => (args.leadStatus ? row.leadStatus === args.leadStatus : true))
      .filter((row) => (args.minScore !== undefined ? row.leadScore >= args.minScore : true))
      .filter((row) => (args.ownerId !== undefined ? row.ownerId === args.ownerId : true))
      .filter((row) => {
        if (!needle) return true;
        return [displayName(row), row.email, row.companyName, row.jobTitle]
          .filter(Boolean)
          .some((value) => String(value).toLowerCase().includes(needle));
      })
      .sort((a, b) => b.leadScore - a.leadScore || b.updatedAt - a.updatedAt);
    return { items: filtered.slice(0, limit).map(toApiLead), total: filtered.length };
  },
});

export const get = query({
  args: { id: v.id("leads"), token },
  handler: async (ctx, args) => {
    await requireUser(args.token);
    const doc = await ctx.db.get(args.id);
    return doc ? toApiLead(doc) : null;
  },
});

export const create = mutation({
  args: { ...leadFields, token },
  handler: async (ctx, args) => {
    await requireUser(args.token);
    const { token: _token, ...fields } = args;
    const now = Date.now();
    return await ctx.db.insert("leads", {
      ...fields,
      fullName:
        fields.fullName || [fields.firstName, fields.lastName].filter(Boolean).join(" ") || undefined,
      dataQualityScore: leadQuality(fields),
      isArchived: false,
      createdAt: now,
      updatedAt: now,
      ...(await computeScore(ctx, fields, null)),
    });
  },
});

export const update = mutation({
  args: { id: v.id("leads"), patch: v.object(leadFields), token },
  handler: async (ctx, args) => {
    await requireUser(args.token);
    const existing = await ctx.db.get(args.id);
    if (!existing) throw new Error("Lead not found");
    const merged = { ...existing, ...args.patch };
    await ctx.db.patch(args.id, {
      ...args.patch,
      dataQualityScore: leadQuality(merged),
      updatedAt: Date.now(),
      ...(await computeScore(ctx, merged, args.id)),
    });
    return args.id;
  },
});

/** Mark a lead won or lost. Passing no outcome clears it. */
export const setOutcome = mutation({
  args: {
    token,
    id: v.id("leads"),
    outcome: v.optional(v.union(v.literal("won"), v.literal("lost"))),
  },
  handler: async (ctx, args) => {
    await requireUser(args.token);
    const existing = await ctx.db.get(args.id);
    if (!existing) throw new Error("Lead not found");
    await ctx.db.patch(args.id, {
      outcome: args.outcome,
      lifecycleStage: args.outcome === "won" ? "Qualified" : args.outcome === "lost" ? "Unqualified" : existing.lifecycleStage,
      updatedAt: Date.now(),
    });
    return args.id;
  },
});

/** Log an interaction and rescore the lead, because engagement changed. */
export const logActivity = mutation({
  args: {
    token,
    leadId: v.id("leads"),
    kind: v.string(),
    note: v.optional(v.string()),
    at: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    await requireUser(args.token);
    const lead = await ctx.db.get(args.leadId);
    if (!lead) throw new Error("Lead not found");
    const at = args.at ?? Date.now();
    await ctx.db.insert("activities", {
      leadId: args.leadId,
      companyId: lead.companyId,
      kind: args.kind,
      note: args.note,
      at,
    });
    await ctx.db.patch(args.leadId, await computeScore(ctx, lead, args.leadId));
    return at;
  },
});

/** Recompute the stored score for every lead. Run after rule changes. */
export const rescore = mutation({
  args: { token },
  handler: async (ctx, args) => {
    await requireUser(args.token);
    const rows = await ctx.db.query("leads").collect();
    for (const row of rows) {
      await ctx.db.patch(row._id, await computeScore(ctx, row, row._id));
    }
    return { scored: rows.length };
  },
});

/** Leads created per month, with average score and data quality. */
export async function trendRows(ctx: { db: any }, months = 12) {
  const rows = await ctx.db.query("leads").collect();
  const buckets = new Map<string, { count: number; score: number; quality: number }>();
  for (const row of rows) {
    const date = new Date(row.createdAt);
    const key = `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-01`;
    const bucket = buckets.get(key) ?? { count: 0, score: 0, quality: 0 };
    bucket.count += 1;
    bucket.score += row.leadScore;
    bucket.quality += row.dataQualityScore;
    buckets.set(key, bucket);
  }
  return Array.from(buckets.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .slice(-Math.min(months, 36))
    .map(([period, bucket]) => ({
      period,
      count: bucket.count,
      avg_score: Math.round(bucket.score / bucket.count),
      avg_quality: Math.round(bucket.quality / bucket.count),
    }));
}

export const trends = query({
  args: { token, months: v.optional(v.number()) },
  handler: async (ctx, args) => {
    await requireUser(args.token);
    return await trendRows(ctx, args.months ?? 12);
  },
});

/** Bulk load from the REST export. Matches on `legacyId`, then email. */
export const upsertMany = mutation({
  args: { token, rows: v.array(v.object(leadFields)) },
  handler: async (ctx, args) => {
    await requireUser(args.token);
    let created = 0;
    let updated = 0;
    const ids: Array<{ legacyId?: number; id: Doc<"leads">["_id"] }> = [];
    for (const row of args.rows) {
      let existing: Doc<"leads"> | null = null;
      if (row.legacyId !== undefined) {
        existing = await ctx.db
          .query("leads")
          .withIndex("by_legacy_id", (q) => q.eq("legacyId", row.legacyId))
          .first();
      }
      if (!existing && row.email) {
        existing = await ctx.db
          .query("leads")
          .withIndex("by_email", (q) => q.eq("email", row.email))
          .first();
      }
      const fullName =
        row.fullName || [row.firstName, row.lastName].filter(Boolean).join(" ") || undefined;
      const now = Date.now();
      if (existing) {
        const merged = { ...existing, ...row, fullName: fullName ?? existing.fullName };
        await ctx.db.patch(existing._id, {
          ...row,
          fullName: merged.fullName,
          dataQualityScore: leadQuality(row),
          updatedAt: now,
          ...(await computeScore(ctx, merged, existing._id)),
        });
        ids.push({ legacyId: row.legacyId, id: existing._id });
        updated += 1;
      } else {
        const id = await ctx.db.insert("leads", {
          ...row,
          fullName,
          dataQualityScore: leadQuality(row),
          isArchived: false,
          createdAt: row.createdAt ?? now,
          updatedAt: now,
          ...(await computeScore(ctx, row, null)),
        });
        ids.push({ legacyId: row.legacyId, id });
        created += 1;
      }
    }
    return { created, updated, ids };
  },
});
