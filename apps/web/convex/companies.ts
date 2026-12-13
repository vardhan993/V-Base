import { query, mutation } from "./_generated/server";
import { v } from "convex/values";
import { Doc } from "./_generated/dataModel";
import { accessKey, requireAccessKey } from "./auth";

/** Companies: the accounts contacts and leads belong to. */

const companyFields = {
  legacyId: v.optional(v.number()),
  name: v.string(),
  website: v.optional(v.string()),
  domain: v.optional(v.string()),
  linkedinUrl: v.optional(v.string()),
  industry: v.optional(v.string()),
  subIndustry: v.optional(v.string()),
  employeeCount: v.optional(v.number()),
  companySize: v.optional(v.string()),
  country: v.optional(v.string()),
  state: v.optional(v.string()),
  city: v.optional(v.string()),
  technologies: v.optional(v.array(v.string())),
  notes: v.optional(v.string()),
  createdAt: v.optional(v.number()),
};

/** Completeness score, 0-100. Mirrors the REST company quality score. */
export function companyQuality(input: {
  domain?: string;
  website?: string;
  industry?: string;
  country?: string;
  employeeCount?: number;
  linkedinUrl?: string;
}): number {
  let score = 0;
  if (input.domain || input.website) score += 30;
  if (input.industry) score += 20;
  if (input.country) score += 15;
  if (input.employeeCount) score += 15;
  if (input.linkedinUrl) score += 10;
  score += 10; // a company always has a name
  return Math.min(100, score);
}

function normaliseDomain(value?: string): string | undefined {
  if (!value) return undefined;
  return value.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "");
}

export function toApiCompany(doc: Doc<"companies">) {
  return {
    ...doc,
    id: doc.legacyId ?? doc._id,
    convexId: doc._id,
    linkedin_url: doc.linkedinUrl ?? null,
    employee_count: doc.employeeCount ?? null,
    company_size: doc.companySize ?? null,
    data_quality_score: doc.dataQualityScore,
    is_archived: doc.isArchived,
    created_at: new Date(doc.createdAt).toISOString(),
    updated_at: new Date(doc.updatedAt).toISOString(),
  };
}

export const list = query({
  args: {
    accessKey,
    search: v.optional(v.string()),
    limit: v.optional(v.number()),
    includeArchived: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    requireAccessKey(args.accessKey);
    const limit = Math.min(args.limit ?? 50, 200);
    const needle = (args.search ?? "").trim().toLowerCase();
    const rows = await ctx.db.query("companies").collect();
    const filtered = rows
      .filter((row) => args.includeArchived || !row.isArchived)
      .filter((row) => {
        if (!needle) return true;
        return [row.name, row.domain, row.website, row.industry]
          .filter(Boolean)
          .some((value) => String(value).toLowerCase().includes(needle));
      })
      .sort((a, b) => a.name.localeCompare(b.name));
    return { items: filtered.slice(0, limit).map(toApiCompany), total: filtered.length };
  },
});

export const get = query({
  args: { id: v.id("companies"), accessKey },
  handler: async (ctx, args) => {
    requireAccessKey(args.accessKey);
    const doc = await ctx.db.get(args.id);
    return doc ? toApiCompany(doc) : null;
  },
});

export const create = mutation({
  args: { ...companyFields, accessKey },
  handler: async (ctx, args) => {
    requireAccessKey(args.accessKey);
    const now = Date.now();
    return await ctx.db.insert("companies", {
      ...args,
      domain: normaliseDomain(args.domain ?? args.website),
      dataQualityScore: companyQuality(args),
      isArchived: false,
      createdAt: now,
      updatedAt: now,
    });
  },
});

export const update = mutation({
  args: { id: v.id("companies"), patch: v.object(companyFields), accessKey },
  handler: async (ctx, args) => {
    requireAccessKey(args.accessKey);
    const existing = await ctx.db.get(args.id);
    if (!existing) throw new Error("Company not found");
    const merged = { ...existing, ...args.patch };
    await ctx.db.patch(args.id, {
      ...args.patch,
      domain: normaliseDomain(merged.domain ?? merged.website),
      dataQualityScore: companyQuality(merged),
      updatedAt: Date.now(),
    });
    return args.id;
  },
});

/** Bulk load from the REST export. Matches on `legacyId`, then domain, then name. */
export const upsertMany = mutation({
  args: { accessKey, rows: v.array(v.object(companyFields)) },
  handler: async (ctx, args) => {
    requireAccessKey(args.accessKey);
    let created = 0;
    let updated = 0;
    const ids: Array<{ legacyId?: number; id: string }> = [];
    for (const row of args.rows) {
      const domain = normaliseDomain(row.domain ?? row.website);
      let existing: Doc<"companies"> | null = null;
      if (row.legacyId !== undefined) {
        existing = await ctx.db
          .query("companies")
          .withIndex("by_legacy_id", (q) => q.eq("legacyId", row.legacyId))
          .first();
      }
      if (!existing && domain) {
        existing = await ctx.db
          .query("companies")
          .withIndex("by_domain", (q) => q.eq("domain", domain))
          .first();
      }
      if (!existing) {
        existing = await ctx.db
          .query("companies")
          .withIndex("by_name", (q) => q.eq("name", row.name))
          .first();
      }
      if (existing) {
        await ctx.db.patch(existing._id, {
          ...row,
          domain,
          dataQualityScore: companyQuality(row),
          updatedAt: Date.now(),
        });
        ids.push({ legacyId: row.legacyId, id: existing._id as unknown as string });
        updated += 1;
      } else {
        const id = await ctx.db.insert("companies", {
          ...row,
          domain,
          dataQualityScore: companyQuality(row),
          isArchived: false,
          createdAt: row.createdAt ?? Date.now(),
          updatedAt: Date.now(),
        });
        ids.push({ legacyId: row.legacyId, id: id as unknown as string });
        created += 1;
      }
    }
    return { created, updated, ids };
  },
});
