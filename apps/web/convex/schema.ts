import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

/**
 * V-Base Convex schema.
 *
 * The REST API keeps numeric ids; Convex rows get their own `_id`. Every table
 * also stores `legacyId` so a record copied from PostgreSQL can still be
 * matched, and links made in the old app keep pointing at the right row.
 *
 * Dates are epoch milliseconds (numbers), which sort and compare cheaply.
 */

/** One rule that fired while scoring a lead. Mirrors `RuleOutcome` in Python. */
export const scoreRule = v.object({
  key: v.string(),
  label: v.string(),
  kind: v.union(v.literal("fit"), v.literal("engagement")),
  weight: v.number(),
  points: v.number(),
  earned: v.boolean(),
  detail: v.string(),
});

export default defineSchema({
  companies: defineTable({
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
    dataQualityScore: v.number(),
    isArchived: v.boolean(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_domain", ["domain"])
    .index("by_name", ["name"])
    .index("by_legacy_id", ["legacyId"]),

  contacts: defineTable({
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
    dataQualityScore: v.number(),
    isArchived: v.boolean(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_email", ["email"])
    .index("by_company", ["companyId"])
    .index("by_legacy_id", ["legacyId"]),

  leads: defineTable({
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
    leadScore: v.number(),
    scoreBreakdown: v.array(scoreRule),
    scoreUpdatedAt: v.optional(v.number()),
    fitScore: v.number(),
    engagementScore: v.number(),
    scoreSummary: v.string(),
    ownerId: v.optional(v.number()),
    nextFollowUpAt: v.optional(v.number()),
    consentStatus: v.optional(v.string()),
    doNotContact: v.boolean(),
    outcome: v.optional(v.union(v.literal("won"), v.literal("lost"))),
    notes: v.optional(v.string()),
    dataQualityScore: v.number(),
    isArchived: v.boolean(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_score", ["leadScore"])
    .index("by_status", ["lifecycleStage", "leadStatus"])
    .index("by_email", ["email"])
    .index("by_legacy_id", ["legacyId"]),

  activities: defineTable({
    leadId: v.optional(v.id("leads")),
    contactId: v.optional(v.id("contacts")),
    companyId: v.optional(v.id("companies")),
    kind: v.string(),
    note: v.optional(v.string()),
    at: v.number(),
  })
    .index("by_lead", ["leadId"])
    .index("by_contact", ["contactId"])
    .index("by_company", ["companyId"]),
});
