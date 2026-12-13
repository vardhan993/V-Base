import { query } from "./_generated/server";
import { v } from "convex/values";
import { Doc } from "./_generated/dataModel";
import { toApiLead, trendRows } from "./leads";
import { token, requireUser } from "./auth";

/**
 * One query that returns what the AI CRM page needs, in the shapes the SPA
 * already renders from REST. Keeping it in one round trip matters on a phone.
 *
 * Duplicates are not in the Convex schema yet, so `duplicatesAvailable` is
 * false and the page tells the user that review stays on the old backend.
 *
 * The quality totals are NOT here: they need every row, and one function may
 * read only about 32k documents, while this workspace holds more contacts than
 * that. `contactQualityPage` and `companyQualityPage` walk the tables in pages
 * and the client adds the pages up, so the totals stay exact.
 */

/** Rows the "contacts that need a fix" list samples. */
const REVIEW_SAMPLE = 4000;

/** A contact below this completeness score goes on the "needs a fix" list. */
const LOW_SCORE = 60;

/** Rows one quality page reads; well under the 32k documents a call may read. */
const QUALITY_PAGE_SIZE = 8000;

export type ContactCounts = {
  total: number;
  with_email: number;
  with_phone: number;
  with_linkedin: number;
  with_company: number;
  invalid_email: number;
  phone_missing_country_code: number;
  missing_job_title: number;
  missing_phone: number;
  missing_linkedin: number;
  stale: number;
};

export type CompanyCounts = {
  total: number;
  missing_domain: number;
  missing_website: number;
  missing_linkedin: number;
  stale: number;
};

const invalidEmail = (email?: string) =>
  Boolean(email) && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(email));

const missingCountryCode = (phone?: string) =>
  Boolean(phone) && !String(phone).trim().startsWith("+");

/** Counts for one page of contacts. Callers add the pages together. */
function contactCounts(rows: Doc<"contacts">[]): ContactCounts {
  const staleCutOff = Date.now() - 180 * 86_400_000;
  const active = rows.filter((row) => !row.isArchived);
  return {
    total: active.length,
    with_email: active.filter((row) => Boolean(row.email)).length,
    with_phone: active.filter((row) => Boolean(row.phone)).length,
    with_linkedin: active.filter((row) => Boolean(row.linkedinUrl)).length,
    with_company: active.filter((row) => Boolean(row.companyId || row.companyName)).length,
    invalid_email: active.filter((row) => invalidEmail(row.email)).length,
    phone_missing_country_code: active.filter((row) => missingCountryCode(row.phone)).length,
    missing_job_title: active.filter((row) => !row.jobTitle).length,
    missing_phone: active.filter((row) => !row.phone).length,
    missing_linkedin: active.filter((row) => !row.linkedinUrl).length,
    stale: active.filter((row) => row.updatedAt < staleCutOff).length,
  };
}

/** Counts for one page of companies. Callers add the pages together. */
function companyCounts(rows: Doc<"companies">[]): CompanyCounts {
  const staleCutOff = Date.now() - 180 * 86_400_000;
  const active = rows.filter((row) => !row.isArchived);
  return {
    total: active.length,
    missing_domain: active.filter((row) => !row.domain).length,
    missing_website: active.filter((row) => !row.website).length,
    missing_linkedin: active.filter((row) => !row.linkedinUrl).length,
    stale: active.filter((row) => row.updatedAt < staleCutOff).length,
  };
}

export const dashboard = query({
  args: {
    token,
    lifecycleStage: v.optional(v.string()),
    leadStatus: v.optional(v.string()),
    minScore: v.optional(v.number()),
    ownerId: v.optional(v.number()),
    limit: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    await requireUser(args.token);
    const limit = Math.min(args.limit ?? 25, 200);

    // ---- Leads, filtered and sorted by score -----------------------------
    const leadRows = await ctx.db.query("leads").collect();
    const leads = leadRows
      .filter((row) => !row.isArchived)
      .filter((row) => (args.lifecycleStage ? row.lifecycleStage === args.lifecycleStage : true))
      .filter((row) => (args.leadStatus ? row.leadStatus === args.leadStatus : true))
      .filter((row) => (args.minScore !== undefined ? row.leadScore >= args.minScore : true))
      .filter((row) => (args.ownerId !== undefined ? row.ownerId === args.ownerId : true))
      .sort((a, b) => b.leadScore - a.leadScore || b.updatedAt - a.updatedAt)
      .slice(0, limit)
      .map(toApiLead);

    // ---- Contacts that need a fix ---------------------------------------
    // A short sample is enough for a top-8 list and keeps this call small.
    const sample = await ctx.db.query("contacts").take(REVIEW_SAMPLE);
    const reviewContacts = sample
      .filter((row) => !row.isArchived)
      .map((row) => ({
        id: row.legacyId ?? row._id,
        convex_id: row._id,
        name:
          row.fullName ||
          [row.firstName, row.lastName].filter(Boolean).join(" ") ||
          row.email ||
          "Unnamed contact",
        email: row.email ?? null,
        phone: row.phone ?? null,
        data_quality_score: row.dataQualityScore,
      }))
      .filter((row) => row.data_quality_score < LOW_SCORE)
      .sort((a, b) => a.data_quality_score - b.data_quality_score)
      .slice(0, 8);

    // ---- Trends (same logic as `leads.trends`) ---------------------------
    const trends = await trendRows(ctx, 12);

    return {
      leads,
      trends,
      reviewContacts,
      duplicatesAvailable: false,
      source: "convex" as const,
    };
  },
});

const qualityPageArgs = { token, cursor: v.optional(v.string()) };

/** One page of exact contact quality counts; the client adds the pages up. */
export const contactQualityPage = query({
  args: qualityPageArgs,
  handler: async (ctx, args) => {
    await requireUser(args.token);
    const page = await ctx.db
      .query("contacts")
      .paginate({ cursor: args.cursor ?? null, numItems: QUALITY_PAGE_SIZE });
    return { counts: contactCounts(page.page), isDone: page.isDone, nextCursor: page.continueCursor };
  },
});

/** One page of exact company quality counts; the client adds the pages up. */
export const companyQualityPage = query({
  args: qualityPageArgs,
  handler: async (ctx, args) => {
    await requireUser(args.token);
    const page = await ctx.db
      .query("companies")
      .paginate({ cursor: args.cursor ?? null, numItems: QUALITY_PAGE_SIZE });
    return { counts: companyCounts(page.page), isDone: page.isDone, nextCursor: page.continueCursor };
  },
});
