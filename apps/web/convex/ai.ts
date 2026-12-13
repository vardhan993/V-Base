import { query } from "./_generated/server";
import { v } from "convex/values";
import { toApiLead, trendRows } from "./leads";
import { contactQuality } from "./contacts";
import { accessKey, requireAccessKey } from "./auth";

/**
 * One query that returns everything the AI CRM page needs, in the shapes the
 * SPA already renders from REST. Keeping it in one round trip matters on a
 * phone: the page fires five REST calls today.
 *
 * Duplicates are not in the Convex schema yet, so `duplicatesAvailable` is
 * false and the page tells the user that review stays on the old backend.
 */
/** How many rows of each table the quality summary scores. */
const SAMPLE_SIZE = 8000;

export const dashboard = query({
  args: {
    accessKey,
    lifecycleStage: v.optional(v.string()),
    leadStatus: v.optional(v.string()),
    minScore: v.optional(v.number()),
    ownerId: v.optional(v.number()),
    limit: v.optional(v.number()),
    lowScore: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    requireAccessKey(args.accessKey);
    const limit = Math.min(args.limit ?? 25, 200);
    const lowScore = args.lowScore ?? 60;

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

    // ---- Contact and company quality ------------------------------------
    // One function may read at most ~32k documents, and this workspace has
    // more contacts than that. Score the newest SAMPLE rows per table instead
    // of failing the whole page; `qualitySampled` tells the client that the
    // totals describe the sample, not the full table.
    const contacts = await ctx.db.query("contacts").take(SAMPLE_SIZE);
    const companies = await ctx.db.query("companies").take(SAMPLE_SIZE);
    const qualitySampled = contacts.length === SAMPLE_SIZE || companies.length === SAMPLE_SIZE;
    const staleCutOff = Date.now() - 180 * 86_400_000;
    const activeContacts = contacts.filter((row) => !row.isArchived);
    const activeCompanies = companies.filter((row) => !row.isArchived);

    const invalidEmail = (email?: string) => Boolean(email) && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(email));
    const missingCountryCode = (phone?: string) => Boolean(phone) && !String(phone).trim().startsWith("+");

    const quality = {
      contacts: {
        total: activeContacts.length,
        with_email: activeContacts.filter((row) => Boolean(row.email)).length,
        with_phone: activeContacts.filter((row) => Boolean(row.phone)).length,
        with_linkedin: activeContacts.filter((row) => Boolean(row.linkedinUrl)).length,
        with_company: activeContacts.filter((row) => Boolean(row.companyId || row.companyName)).length,
        invalid_email: activeContacts.filter((row) => invalidEmail(row.email)).length,
        phone_missing_country_code: activeContacts.filter((row) => missingCountryCode(row.phone)).length,
        missing_job_title: activeContacts.filter((row) => !row.jobTitle).length,
        missing_phone: activeContacts.filter((row) => !row.phone).length,
        missing_linkedin: activeContacts.filter((row) => !row.linkedinUrl).length,
        stale: activeContacts.filter((row) => row.updatedAt < staleCutOff).length,
      },
      companies: {
        total: activeCompanies.length,
        missing_domain: activeCompanies.filter((row) => !row.domain).length,
        missing_website: activeCompanies.filter((row) => !row.website).length,
        missing_linkedin: activeCompanies.filter((row) => !row.linkedinUrl).length,
        stale: activeCompanies.filter((row) => row.updatedAt < staleCutOff).length,
      },
    };

    // ---- Contacts that need a fix ---------------------------------------
    const reviewContacts = activeContacts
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
        data_quality_score: row.dataQualityScore ?? contactQuality(row),
      }))
      .filter((row) => row.data_quality_score < lowScore)
      .sort((a, b) => a.data_quality_score - b.data_quality_score)
      .slice(0, 8);

    // ---- Trends (same logic as `leads.trends`) ---------------------------
    const trends = await trendRows(ctx, 12);

    return {
      leads,
      quality,
      trends,
      reviewContacts,
      duplicatesAvailable: false,
      qualitySampled,
      source: "convex" as const,
    };
  },
});

/** Small helper the page can call to check the deployment answers. */
export const ping = query({
  args: { accessKey },
  handler: async (_ctx, args) => {
    requireAccessKey(args.accessKey);
    return { ok: true, at: Date.now() };
  },
});
