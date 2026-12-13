import { query, mutation } from "./_generated/server";
import { v } from "convex/values";
import { Doc } from "./_generated/dataModel";
import { token, requireUser } from "./auth";

/**
 * Contacts: the people records.
 *
 * Reads are simple collects: the workspace is small (thousands, not millions)
 * and this keeps search behaviour identical to the REST API. Move to search
 * indexes when a workspace passes ~10k contacts.
 */

const contactFields = {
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
  companyName: v.optional(v.string()),
  city: v.optional(v.string()),
  country: v.optional(v.string()),
  stage: v.optional(v.string()),
  skills: v.optional(v.array(v.string())),
  source: v.optional(v.string()),
  notes: v.optional(v.string()),
  createdAt: v.optional(v.number()),
};

/** Completeness score, 0-100. Mirrors the REST contact quality score. */
export function contactQuality(input: {
  email?: string;
  phone?: string;
  linkedinUrl?: string;
  jobTitle?: string;
  companyName?: string;
  country?: string;
}): number {
  let score = 0;
  if (input.email) score += 30;
  if (input.phone) score += 20;
  if (input.linkedinUrl) score += 15;
  if (input.jobTitle) score += 15;
  if (input.companyName) score += 10;
  if (input.country) score += 10;
  return Math.min(100, score);
}

function displayName(doc: Doc<"contacts">): string {
  return (
    doc.fullName ||
    [doc.firstName, doc.lastName].filter(Boolean).join(" ") ||
    doc.email ||
    "Unnamed contact"
  );
}

/** The shape the SPA expects from `GET /contacts`. */
export function toApiContact(doc: Doc<"contacts">) {
  return {
    ...doc,
    id: doc.legacyId ?? doc._id,
    convexId: doc._id,
    full_name: doc.fullName ?? null,
    name: displayName(doc),
    display_name: displayName(doc),
    company_name: doc.companyName ?? null,
    job_title: doc.jobTitle ?? null,
    linkedin_url: doc.linkedinUrl ?? null,
    email_status: doc.emailStatus ?? null,
    phone_status: doc.phoneStatus ?? null,
    data_quality_score: doc.dataQualityScore,
    is_archived: doc.isArchived,
    created_at: new Date(doc.createdAt).toISOString(),
    updated_at: new Date(doc.updatedAt).toISOString(),
  };
}

export const list = query({
  args: {
    token,
    search: v.optional(v.string()),
    limit: v.optional(v.number()),
    includeArchived: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    await requireUser(args.token);
    const limit = Math.min(args.limit ?? 50, 200);
    const rows = await ctx.db.query("contacts").collect();
    const needle = (args.search ?? "").trim().toLowerCase();
    const filtered = rows
      .filter((row) => args.includeArchived || !row.isArchived)
      .filter((row) => {
        if (!needle) return true;
        return [displayName(row), row.email, row.companyName, row.jobTitle]
          .filter(Boolean)
          .some((value) => String(value).toLowerCase().includes(needle));
      })
      .sort((a, b) => a.createdAt - b.createdAt);
    return {
      items: filtered.slice(0, limit).map(toApiContact),
      total: filtered.length,
    };
  },
});

export const get = query({
  args: { id: v.id("contacts"), token },
  handler: async (ctx, args) => {
    await requireUser(args.token);
    const doc = await ctx.db.get(args.id);
    return doc ? toApiContact(doc) : null;
  },
});

export const create = mutation({
  args: { ...contactFields, token },
  handler: async (ctx, args) => {
    await requireUser(args.token);
    const { token: _token, ...fields } = args;
    const now = Date.now();
    const name = fields.fullName || [fields.firstName, fields.lastName].filter(Boolean).join(" ");
    return await ctx.db.insert("contacts", {
      ...fields,
      fullName: name || undefined,
      dataQualityScore: contactQuality(fields),
      isArchived: false,
      createdAt: now,
      updatedAt: now,
    });
  },
});

export const update = mutation({
  args: { id: v.id("contacts"), patch: v.object(contactFields), token },
  handler: async (ctx, args) => {
    await requireUser(args.token);
    const existing = await ctx.db.get(args.id);
    if (!existing) throw new Error("Contact not found");
    const merged = { ...existing, ...args.patch };
    await ctx.db.patch(args.id, {
      ...args.patch,
      dataQualityScore: contactQuality(merged),
      updatedAt: Date.now(),
    });
    return args.id;
  },
});

/** Bulk load from the REST export. Matches on `legacyId`, then email. */
export const upsertMany = mutation({
  args: { token, rows: v.array(v.object(contactFields)) },
  handler: async (ctx, args) => {
    await requireUser(args.token);
    let created = 0;
    let updated = 0;
    const ids: Array<{ legacyId?: number; id: Doc<"contacts">["_id"] }> = [];
    for (const row of args.rows) {
      const name =
        row.fullName || [row.firstName, row.lastName].filter(Boolean).join(" ");
      const quality = contactQuality(row);
      let existing: Doc<"contacts"> | null = null;
      if (row.legacyId !== undefined) {
        existing = await ctx.db
          .query("contacts")
          .withIndex("by_legacy_id", (q) => q.eq("legacyId", row.legacyId))
          .first();
      }
      if (!existing && row.email) {
        existing = await ctx.db
          .query("contacts")
          .withIndex("by_email", (q) => q.eq("email", row.email))
          .first();
      }
      if (existing) {
        await ctx.db.patch(existing._id, {
          ...row,
          fullName: name || existing.fullName,
          dataQualityScore: quality,
          updatedAt: Date.now(),
        });
        ids.push({ legacyId: row.legacyId, id: existing._id });
        updated += 1;
      } else {
        const id = await ctx.db.insert("contacts", {
          ...row,
          fullName: name || undefined,
          dataQualityScore: quality,
          isArchived: false,
          createdAt: row.createdAt ?? Date.now(),
          updatedAt: Date.now(),
        });
        ids.push({ legacyId: row.legacyId, id: id });
        created += 1;
      }
    }
    return { created, updated, ids };
  },
});
