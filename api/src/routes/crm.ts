import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv, Caller } from "../lib/types";
import { ApiError, nowIso, randomId } from "../lib/http";
import {
  commit,
  createWrite,
  deleteDoc,
  FsError,
  getDoc,
  runCount,
  runQuery,
  updateWrite,
  type StructuredQuery,
  type Write,
} from "../lib/firebase";
import { requireOrg } from "../lib/auth";
import { rateLimit, requireModule, requirePermission, writeAudit } from "../lib/access";
import { tokenize, phoneKey } from "../lib/mask";
import { dispatchWebhookEvent, type WebhookEvent } from "../lib/webhooks";

const app = new Hono<AppEnv>();

export const LEAD_STATUSES = [
  "New",
  "Contacted",
  "Interested",
  "Qualified",
  "Meeting Scheduled",
  "Proposal Sent",
  "Converted",
  "Unqualified",
  "Nurture",
] as const;

export const OPPORTUNITY_STAGES = [
  "New Opportunity",
  "Discovery",
  "Qualified",
  "Meeting",
  "Proposal",
  "Negotiation",
  "Won",
  "Lost",
] as const;

export const TASK_TYPES = ["call", "email", "meeting", "follow_up", "note", "reminder"] as const;
export const TASK_STATUSES = ["open", "done"] as const;
export const ACTIVITY_TYPES = ["call", "email", "meeting", "note", "follow_up"] as const;
export const TASK_PRIORITIES = ["low", "normal", "high", "urgent"] as const;

const str = (max = 2000) => z.string().trim().max(max);
const optStr = (max = 2000) => z.string().trim().max(max).optional().default("");
const tags = z.array(z.string().trim().min(1).max(40)).max(30).optional().default([]);
const customFields = z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])).optional().default({});

const ContactSchema = z.object({
  fullName: str(200).min(1),
  email: optStr(200),
  phone: optStr(60),
  linkedinUrl: optStr(300),
  company: optStr(200),
  companyId: optStr(80),
  title: optStr(160),
  industry: optStr(120),
  city: optStr(120),
  country: optStr(120),
  notes: optStr(4000),
  tags,
  ownerId: optStr(80),
  source: optStr(120),
  leadStatus: z.enum(LEAD_STATUSES).optional().default("New"),
  followUpDate: optStr(40),
  customFields,
  prospectId: optStr(80),
});

const CompanySchema = z.object({
  name: str(200).min(1),
  domain: optStr(200),
  website: optStr(300),
  industry: optStr(120),
  size: optStr(60),
  city: optStr(120),
  country: optStr(120),
  ownerId: optStr(80),
  notes: optStr(4000),
  tags,
  customFields,
});

const LeadSchema = z.object({
  name: str(200).min(1),
  email: optStr(200),
  phone: optStr(60),
  company: optStr(200),
  title: optStr(160),
  status: z.enum(LEAD_STATUSES).optional().default("New"),
  source: optStr(120),
  ownerId: optStr(80),
  value: z.number().min(0).max(1e12).optional().default(0),
  currency: optStr(8),
  notes: optStr(4000),
  tags,
  nextFollowUpDate: optStr(40),
  prospectId: optStr(80),
  contactId: optStr(80),
});

const OpportunitySchema = z.object({
  name: str(200).min(1),
  companyId: optStr(80),
  contactId: optStr(80),
  company: optStr(200),
  stage: z.enum(OPPORTUNITY_STAGES).optional().default("New Opportunity"),
  value: z.number().min(0).max(1e12).optional().default(0),
  currency: optStr(8),
  probability: z.number().min(0).max(100).optional().default(0),
  expectedCloseDate: optStr(40),
  ownerId: optStr(80),
  notes: optStr(4000),
});

const TaskSchema = z.object({
  title: str(240).min(1),
  type: z.enum(TASK_TYPES).optional().default("follow_up"),
  dueDate: optStr(40),
  status: z.enum(TASK_STATUSES).optional().default("open"),
  priority: z.enum(TASK_PRIORITIES).optional().default("normal"),
  ownerId: optStr(80),
  relatedType: optStr(40),
  relatedId: optStr(80),
  notes: optStr(2000),
});

const ActivitySchema = z.object({
  type: z.enum(ACTIVITY_TYPES).optional().default("note"),
  subject: str(240).min(1),
  body: optStr(4000),
  relatedType: optStr(40),
  relatedId: optStr(80),
  contactId: optStr(80),
  companyId: optStr(80),
  occurredAt: optStr(40),
});

const ProductSchema = z.object({
  name: str(200).min(1),
  sku: optStr(80),
  category: optStr(120),
  price: z.number().min(0).max(1e12).optional().default(0),
  currency: optStr(8),
  taxPercent: z.number().min(0).max(100).optional().default(0),
  description: optStr(2000),
  notes: optStr(2000),
});

const QuoteSchema = z.object({
  title: str(200).min(1),
  quoteNumber: optStr(80),
  company: optStr(200),
  opportunityId: optStr(80),
  status: z.enum(["Draft", "Sent", "Accepted", "Rejected", "Expired"]).optional().default("Draft"),
  currency: optStr(8),
  subtotal: z.number().min(0).max(1e12).optional().default(0),
  taxPercent: z.number().min(0).max(100).optional().default(0),
  total: z.number().min(0).max(1e12).optional().default(0),
  validUntil: optStr(40),
  notes: optStr(4000),
});

const CampaignSchema = z.object({
  name: str(200).min(1),
  channel: z.enum(["Email", "LinkedIn", "Phone", "Event"]).optional().default("Email"),
  status: z.enum(["Draft", "Active", "Paused", "Completed"]).optional().default("Draft"),
  audienceTag: optStr(80),
  goal: optStr(300),
  startDate: optStr(40),
  endDate: optStr(40),
  budget: z.number().min(0).max(1e12).optional().default(0),
  notes: optStr(2000),
});

const SequenceSchema = z.object({
  name: str(200).min(1),
  description: optStr(500),
  status: z.enum(["Draft", "Active", "Paused"]).optional().default("Draft"),
  audienceTag: optStr(80),
  stepsCount: z.number().int().min(1).max(50).optional().default(3),
  stepsText: optStr(4000),
  notes: optStr(2000),
});

type CollectionName = "contacts" | "companies" | "leads" | "opportunities" | "tasks" | "activities" | "products" | "quotes" | "campaigns" | "sequences";

interface CollectionDef {
  schema: z.ZodTypeAny;
  protectedFields: string[];
  filters: string[];
  sorts: Record<string, { field: string; dir: "ASCENDING" | "DESCENDING" }>;
  dedupe?: string[];
}

const COLLECTIONS: Record<CollectionName, CollectionDef> = {
  contacts: {
    schema: ContactSchema,
    protectedFields: ["email", "phone", "linkedinUrl"],
    filters: ["leadStatus", "ownerId", "company", "source", "tag"],
    sorts: {
      created: { field: "createdAt", dir: "DESCENDING" },
      updated: { field: "updatedAt", dir: "DESCENDING" },
      name: { field: "fullName", dir: "ASCENDING" },
      followUp: { field: "followUpDate", dir: "ASCENDING" },
    },
    dedupe: ["prospectId", "emailLower", "phoneKey"],
  },
  companies: {
    schema: CompanySchema,
    protectedFields: [],
    filters: ["industry", "ownerId", "country", "tag"],
    sorts: {
      created: { field: "createdAt", dir: "DESCENDING" },
      updated: { field: "updatedAt", dir: "DESCENDING" },
      name: { field: "name", dir: "ASCENDING" },
    },
    dedupe: ["domainLower"],
  },
  leads: {
    schema: LeadSchema,
    protectedFields: [],
    filters: ["status", "ownerId", "source", "tag"],
    sorts: {
      created: { field: "createdAt", dir: "DESCENDING" },
      updated: { field: "updatedAt", dir: "DESCENDING" },
      name: { field: "name", dir: "ASCENDING" },
      value: { field: "value", dir: "DESCENDING" },
    },
    dedupe: ["emailLower", "phoneKey"],
  },
  opportunities: {
    schema: OpportunitySchema,
    protectedFields: [],
    filters: ["stage", "ownerId", "companyId"],
    sorts: {
      created: { field: "createdAt", dir: "DESCENDING" },
      updated: { field: "updatedAt", dir: "DESCENDING" },
      value: { field: "value", dir: "DESCENDING" },
      close: { field: "expectedCloseDate", dir: "ASCENDING" },
      name: { field: "name", dir: "ASCENDING" },
    },
  },
  tasks: {
    schema: TaskSchema,
    protectedFields: [],
    filters: ["status", "type", "ownerId", "priority", "relatedId"],
    sorts: {
      created: { field: "createdAt", dir: "DESCENDING" },
      due: { field: "dueDate", dir: "ASCENDING" },
      updated: { field: "updatedAt", dir: "DESCENDING" },
    },
  },
  activities: {
    schema: ActivitySchema,
    protectedFields: [],
    filters: ["type", "relatedId", "contactId", "companyId", "userId"],
    sorts: {
      created: { field: "createdAt", dir: "DESCENDING" },
      occurred: { field: "occurredAt", dir: "DESCENDING" },
    },
  },
  products: {
    schema: ProductSchema,
    protectedFields: [],
    filters: ["category"],
    sorts: {
      created: { field: "createdAt", dir: "DESCENDING" },
      updated: { field: "updatedAt", dir: "DESCENDING" },
      name: { field: "name", dir: "ASCENDING" },
      price: { field: "price", dir: "DESCENDING" },
    },
  },
  quotes: {
    schema: QuoteSchema,
    protectedFields: [],
    filters: ["status", "company"],
    sorts: {
      created: { field: "createdAt", dir: "DESCENDING" },
      updated: { field: "updatedAt", dir: "DESCENDING" },
      title: { field: "title", dir: "ASCENDING" },
      total: { field: "total", dir: "DESCENDING" },
      validUntil: { field: "validUntil", dir: "ASCENDING" },
    },
  },
  campaigns: {
    schema: CampaignSchema,
    protectedFields: [],
    filters: ["status", "channel"],
    sorts: {
      created: { field: "createdAt", dir: "DESCENDING" },
      updated: { field: "updatedAt", dir: "DESCENDING" },
      name: { field: "name", dir: "ASCENDING" },
      startDate: { field: "startDate", dir: "ASCENDING" },
    },
  },
  sequences: {
    schema: SequenceSchema,
    protectedFields: [],
    filters: ["status"],
    sorts: {
      created: { field: "createdAt", dir: "DESCENDING" },
      updated: { field: "updatedAt", dir: "DESCENDING" },
      name: { field: "name", dir: "ASCENDING" },
    },
  },
};

function getDef(name: string): CollectionDef {
  if (!(name in COLLECTIONS)) throw new ApiError(404, "UNKNOWN_COLLECTION", "Unknown CRM collection.");
  return COLLECTIONS[name as CollectionName];
}

function canSeeProtected(caller: Caller): boolean {
  return caller.role === "owner" || caller.role === "admin" || caller.role === "manager" || caller.role === "sales" || caller.supportAccess;
}

function sanitizeOut(caller: Caller, name: string, id: string, data: Record<string, unknown>): Record<string, unknown> {
  const def = getDef(name);
  const out: Record<string, unknown> = { id, ...data };
  delete out.tokens;
  delete out.emailLower;
  delete out.phoneKey;
  delete out.domainLower;
  delete out.nameLower;
  if (name === "contacts" && !canSeeProtected(caller)) {
    for (const f of def.protectedFields) {
      if (out[f]) out[f] = "••••• (restricted)";
    }
  }
  return out;
}

function buildTokens(name: string, doc: Record<string, unknown>): string[] {
  const base = [doc.fullName, doc.name, doc.title, doc.company, doc.email, doc.notes, doc.description, doc.subject, doc.body, doc.stepsText, doc.sku, doc.quoteNumber, doc.audienceTag, doc.industry, doc.city, doc.country, doc.phone];
  if (Array.isArray(doc.tags)) base.push((doc.tags as unknown[]).join(" "));
  if (name === "activities" && Array.isArray(doc.tokens) === false) base.push(doc.type);
  return tokenize(...base);
}

function internalFields(name: string, doc: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...doc };
  out.tokens = buildTokens(name, doc);
  if (name === "contacts" || name === "leads") {
    out.emailLower = String(doc.email || "").trim().toLowerCase();
    out.phoneKey = phoneKey(String(doc.phone || ""));
  }
  if (name === "companies") out.domainLower = String(doc.domain || "").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "");
  return out;
}

const eqFilter = (fieldPath: string, value: unknown) => ({
  fieldFilter: {
    field: { fieldPath },
    op: "EQUAL",
    value: typeof value === "boolean" ? { booleanValue: value } : typeof value === "number" ? { integerValue: String(value) } : { stringValue: String(value) },
  },
});

const arrayContainsFilter = (fieldPath: string, value: unknown) => ({
  fieldFilter: {
    field: { fieldPath },
    op: "ARRAY_CONTAINS",
    value: typeof value === "boolean" ? { booleanValue: value } : typeof value === "number" ? { integerValue: String(value) } : { stringValue: String(value) },
  },
});

function pageParams(c: { req: { query: (k: string) => string | undefined } }): { page: number; pageSize: number } {
  const page = Math.max(1, Math.min(200, Number(c.req.query("page") || 1)));
  const pageSize = Math.min(100, Math.max(1, Number(c.req.query("pageSize") || 25)));
  return { page, pageSize };
}

// ---------------------------------------------------------------------------
// Overview / dashboard analytics
// ---------------------------------------------------------------------------

app.get("/crm/overview", async (c) => {
  const caller = await requireOrg(c);
  requirePermission(caller, "crm.read");
  const parent = `orgs/${caller.orgId}`;
  const countOf = async (collectionId: string, field?: string, value?: string) => {
    try {
      return await runCount(
        c.env,
        {
          from: [{ collectionId }],
          ...(field && value !== undefined ? { where: eqFilter(field, value) } : {}),
        },
        parent
      );
    } catch {
      return 0;
    }
  };
  const [contacts, companies, leadsTotal, deals, tasksOpen, unlocks] = await Promise.all([
    countOf("contacts"),
    countOf("companies"),
    countOf("leads"),
    countOf("opportunities"),
    countOf("tasks", "status", "open"),
    countOf("unlocks"),
  ]);
  const now = nowIso();
  let leadsByStatus: Record<string, number> = {};
  let tasksOverdue = 0;
  let pipelineByStage: Record<string, { count: number; value: number }> = {};
  let recentActivities: Array<Record<string, unknown>> = [];
  let upcomingTasks: Array<Record<string, unknown>> = [];
  try {
    const leadRows = await runQuery<Record<string, unknown>>(c.env, { from: [{ collectionId: "leads" }], limit: 500 }, parent);
    for (const r of leadRows) {
      const s = String(r.data.status || "New");
      leadsByStatus[s] = (leadsByStatus[s] || 0) + 1;
    }
    const dealRows = await runQuery<Record<string, unknown>>(c.env, { from: [{ collectionId: "opportunities" }], limit: 500 }, parent);
    for (const r of dealRows) {
      const s = String(r.data.stage || "New Opportunity");
      const v = Number(r.data.value || 0);
      pipelineByStage[s] = { count: (pipelineByStage[s]?.count || 0) + 1, value: (pipelineByStage[s]?.value || 0) + v };
    }
    const taskRows = await runQuery<Record<string, unknown>>(
      c.env,
      { from: [{ collectionId: "tasks" }], where: eqFilter("status", "open"), limit: 500, orderBy: [{ field: { fieldPath: "dueDate" }, direction: "ASCENDING" }] },
      parent
    );
    for (const r of taskRows) {
      const due = String(r.data.dueDate || "");
      if (due && due < now.slice(0, 10)) tasksOverdue += 1;
    }
    upcomingTasks = taskRows.slice(0, 6).map((r) => sanitizeOut(caller, "tasks", r.id, r.data));
    const actRows = await runQuery<Record<string, unknown>>(
      c.env,
      { from: [{ collectionId: "activities" }], limit: 8, orderBy: [{ field: { fieldPath: "occurredAt" }, direction: "DESCENDING" }] },
      parent
    );
    recentActivities = actRows.map((r) => sanitizeOut(caller, "activities", r.id, r.data));
  } catch {
    // Missing index or empty data: return counts only.
  }
  const openDeals = Object.entries(pipelineByStage)
    .filter(([stage]) => stage !== "Won" && stage !== "Lost")
    .reduce((sum, [, v]) => sum + v.value, 0);
  return c.json({
    counts: { contacts, companies, leads: leadsTotal, deals, tasksOpen, tasksOverdue, unlocks },
    leadsByStatus,
    pipelineByStage,
    openPipelineValue: openDeals,
    recentActivities,
    upcomingTasks,
  });
});

// ---------------------------------------------------------------------------
// Generic collection CRUD
// ---------------------------------------------------------------------------

app.get("/crm/:collection", async (c) => {
  const caller = await requireOrg(c);
  requirePermission(caller, "crm.read");
  await requireModule(c.env, "crm");
  const name = c.req.param("collection");
  const def = getDef(name);
  const url = new URL(c.req.url);
  const { page, pageSize } = pageParams(c);
  const parent = `orgs/${caller.orgId}`;
  const where: unknown[] = [];

  for (const filter of def.filters) {
    const value = url.searchParams.get(filter);
    if (!value) continue;
    if (filter === "tag") where.push(eqFilter("tags", value));
    else where.push(eqFilter(filter, value));
  }
  const q = (url.searchParams.get("q") || "").trim().toLowerCase();
  if (q) {
    const tokens = tokenize(q).sort((a, b) => b.length - a.length);
    if (tokens.length) where.push(arrayContainsFilter("tokens", tokens[0]));
  }
  const archivedView = url.searchParams.get("archived") === "true";
  if (archivedView) where.push(eqFilter("archived", true));
  const overdue = url.searchParams.get("overdue");
  if (overdue === "true" && name === "tasks") {
    where.push(eqFilter("status", "open"));
    where.push({
      fieldFilter: { field: { fieldPath: "dueDate" }, op: "LESS_THAN", value: { stringValue: new Date().toISOString().slice(0, 10) } },
    });
  }
  const compositeWhere = where.length === 0 ? undefined : where.length === 1 ? where[0] : { compositeFilter: { op: "AND", filters: where } };
  const sort = def.sorts[url.searchParams.get("sort") || "created"] || def.sorts.created;
  const base: StructuredQuery = {
    from: [{ collectionId: name }],
    ...(compositeWhere ? { where: compositeWhere } : {}),
    limit: pageSize,
    offset: (page - 1) * pageSize,
  };
  let rows;
  try {
    rows = await runQuery<Record<string, unknown>>(c.env, { ...base, orderBy: [{ field: { fieldPath: sort.field }, direction: sort.dir }] }, parent);
  } catch (err) {
    if (err instanceof FsError && (err.code === "FAILED_PRECONDITION" || err.status === 400)) {
      rows = await runQuery<Record<string, unknown>>(c.env, base, parent);
    } else {
      throw err;
    }
  }
  // Legacy records have no archived field, so active views filter them in memory.
  if (!archivedView) rows = rows.filter((r) => r.data.archived !== true);
  let total = 0;
  try {
    total = await runCount(c.env, { from: [{ collectionId: name }], ...(compositeWhere ? { where: compositeWhere } : {}) }, parent);
  } catch {
    total = rows.length;
  }
  if (!archivedView && total > rows.length && page === 1 && rows.length < pageSize) total = rows.length;
  return c.json({
    items: rows.map((r) => sanitizeOut(caller, name, r.id, r.data)),
    page,
    pageSize,
    total,
    archived: archivedView,
    hasMore: archivedView ? (page - 1) * pageSize + rows.length < total : rows.length === pageSize,
  });
});

app.post("/crm/:collection", async (c) => {
  const caller = await requireOrg(c);
  requirePermission(caller, "crm.write");
  await requireModule(c.env, "crm");
  rateLimit(`crm-write:${caller.uid}`, 120, 60_000);
  const name = c.req.param("collection");
  const def = getDef(name);
  const raw = await c.req.json().catch(() => ({}));
  const parsed = def.schema.safeParse(raw);
  if (!parsed.success) {
    throw new ApiError(400, "VALIDATION_ERROR", "Some fields are invalid.", parsed.error.flatten().fieldErrors);
  }
  const input = parsed.data as Record<string, unknown>;
  const allowDuplicate = (raw as Record<string, unknown>)?.allowDuplicate === true;

  // Duplicate detection.
  if (def.dedupe && !allowDuplicate) {
    const checks: string[] = [];
    for (const field of def.dedupe) {
      const value = field === "prospectId" ? input.prospectId : field === "emailLower" ? String(input.email || "").toLowerCase() : field === "phoneKey" ? phoneKey(String(input.phone || "")) : field === "domainLower" ? String(input.domain || "").toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "") : "";
      if (value) checks.push(value as string);
    }
    if (checks.length > 0) {
      const dup = await runQuery<Record<string, unknown>>(
        c.env,
        {
          from: [{ collectionId: name }],
          where: {
            compositeFilter: {
              op: "OR",
              filters: def.dedupe.map((field) => {
                const value = field === "prospectId" ? input.prospectId : field === "emailLower" ? String(input.email || "").toLowerCase() : field === "phoneKey" ? phoneKey(String(input.phone || "")) : String(input.domain || "").toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "");
                return eqFilter(field, value);
              }),
            },
          },
          limit: 1,
        },
        `orgs/${caller.orgId}`
      );
      if (dup.length > 0) {
        const duplicate = sanitizeOut(caller, name, dup[0].id, dup[0].data);
        throw new ApiError(409, "DUPLICATE", "A matching record already exists.", { duplicate });
      }
    }
  }

  const idPrefix: Record<CollectionName, string> = {
    contacts: "con",
    companies: "cmp",
    leads: "lead",
    opportunities: "opp",
    tasks: "tsk",
    activities: "act",
    products: "prd",
    quotes: "qte",
    campaigns: "cmpgn",
    sequences: "seq",
  };
  const id = randomId(idPrefix[name as CollectionName] || "rec");
  const now = nowIso();
  const doc: Record<string, unknown> = {
    ...input,
    ownerId: input.ownerId || caller.uid,
    currency: input.currency || String(caller.org.settings?.defaultCurrency || "INR"),
    createdAt: now,
    updatedAt: now,
  };
  if (name === "activities") {
    doc.userId = caller.uid;
    doc.userName = caller.user.name;
    doc.occurredAt = input.occurredAt || now;
  }
  if (name === "tasks") doc.createdBy = caller.uid;
  const stored = internalFields(name, doc);
  const writes = [createWrite(c.env, `orgs/${caller.orgId}/${name}/${id}`, stored)];

  // Automation: new lead gets a follow-up task and an activity entry.
  let followUpTaskId = "";
  if (name === "leads" && caller.org.settings?.automationEnabled !== false) {
    const days = Math.max(0, Math.min(60, Number(caller.org.settings?.autoFollowUpDays ?? 3)));
    followUpTaskId = randomId("tsk");
    const due = new Date(Date.now() + days * 86400_000).toISOString().slice(0, 10);
    const taskDoc = internalFields("tasks", {
      title: `Follow up with ${String(input.name)}`,
      type: "follow_up",
      dueDate: due,
      status: "open",
      priority: "normal",
      ownerId: String(doc.ownerId),
      relatedType: "lead",
      relatedId: id,
      notes: "Created automatically from a new lead.",
      createdAt: now,
      updatedAt: now,
      createdBy: caller.uid,
      automated: true,
    });
    writes.push(createWrite(c.env, `orgs/${caller.orgId}/tasks/${followUpTaskId}`, taskDoc));
  }
  if (name === "leads") {
    const createdActivityId = randomId("act");
    writes.push(createWrite(c.env, `orgs/${caller.orgId}/activities/${createdActivityId}`, internalFields("activities", {
      type: "note",
      subject: `Lead created: ${String(input.name)}`,
      body: "",
      relatedType: "lead",
      relatedId: id,
      userId: caller.uid,
      userName: caller.user.name,
      occurredAt: now,
      createdAt: now,
      updatedAt: now,
    })));
  }

  await commit(c.env, writes);
  await writeAudit(c.env, caller.orgId, caller, `crm.${name}.created`, id);
  const createdEventByCollection: Partial<Record<CollectionName, WebhookEvent>> = {
    contacts: "contact.created",
    companies: "company.created",
    leads: "lead.created",
    opportunities: "opportunity.created",
  };
  const createdEvent = createdEventByCollection[name as CollectionName];
  if (createdEvent) {
    const safe = sanitizeOut(caller, name, id, stored);
    await dispatchWebhookEvent(c, caller.orgId, createdEvent, { recordId: id, collection: name, record: safe });
    if (name === "opportunities" && String(input.stage || "") === "Won") {
      await dispatchWebhookEvent(c, caller.orgId, "opportunity.won", {
        opportunityId: id,
        name: safe.name,
        company: safe.company,
        value: safe.value,
        currency: safe.currency,
        stage: safe.stage,
        ownerId: safe.ownerId,
      });
    }
  }
  return c.json({ ok: true, id, item: sanitizeOut(caller, name, id, stored), ...(followUpTaskId ? { followUpTaskId } : {}) }, 201);
});

app.get("/crm/:collection/:id", async (c) => {
  const caller = await requireOrg(c);
  requirePermission(caller, "crm.read");
  const name = c.req.param("collection");
  getDef(name);
  const doc = await getDoc(c.env, `orgs/${caller.orgId}/${name}/${c.req.param("id")}`);
  if (!doc) throw new ApiError(404, "NOT_FOUND", "Record not found.");
  return c.json({ item: sanitizeOut(caller, name, c.req.param("id"), doc.data) });
});

app.patch("/crm/:collection/:id", async (c) => {
  const caller = await requireOrg(c);
  requirePermission(caller, "crm.write");
  await requireModule(c.env, "crm");
  const name = c.req.param("collection");
  const def = getDef(name);
  const id = c.req.param("id");
  const path = `orgs/${caller.orgId}/${name}/${id}`;
  const existing = await getDoc(c.env, path);
  if (!existing) throw new ApiError(404, "NOT_FOUND", "Record not found.");
  const raw = await c.req.json().catch(() => ({}));
  const partialSchema = (def.schema as z.ZodObject<z.ZodRawShape>).partial();
  const parsed = partialSchema.safeParse(raw);
  if (!parsed.success) {
    throw new ApiError(400, "VALIDATION_ERROR", "Some fields are invalid.", parsed.error.flatten().fieldErrors);
  }
  const patch = parsed.data as Record<string, unknown>;
  const merged: Record<string, unknown> = { ...existing.data, ...patch, updatedAt: nowIso() };
  delete merged.id;
  delete merged.createdAt;
  const stored = internalFields(name, merged);
  await commit(c.env, [updateWrite(c.env, path, stored, { updateTime: existing.updateTime })]);

  // Lead status changes are logged on the activity timeline.
  if (name === "leads" && typeof patch.status === "string" && patch.status !== existing.data.status) {
    const actId = randomId("act");
    const now = nowIso();
    await commit(c.env, [
      createWrite(c.env, `orgs/${caller.orgId}/activities/${actId}`, internalFields("activities", {
        type: "note",
        subject: `Lead status: ${String(existing.data.status || "New")} → ${patch.status}`,
        body: "",
        relatedType: "lead",
        relatedId: id,
        userId: caller.uid,
        userName: caller.user.name,
        occurredAt: now,
        createdAt: now,
        updatedAt: now,
      })),
    ]);
  }
  // Opportunity stage changes are logged; won deals get a kickoff task when automation is on.
  if (name === "opportunities" && typeof patch.stage === "string" && patch.stage !== existing.data.stage) {
    const now = nowIso();
    const actId = randomId("act");
    const autoWrites: Write[] = [
      createWrite(c.env, `orgs/${caller.orgId}/activities/${actId}`, internalFields("activities", {
        type: "note",
        subject: `Opportunity stage: ${String(existing.data.stage || "New")} → ${patch.stage}`,
        body: "",
        relatedType: "opportunity",
        relatedId: id,
        userId: caller.uid,
        userName: caller.user.name,
        occurredAt: now,
        createdAt: now,
        updatedAt: now,
      })),
    ];
    if (patch.stage === "Won" && caller.org.settings?.automationEnabled !== false) {
      const taskId = randomId("tsk");
      const due = new Date(Date.now() + 3 * 86400_000).toISOString().slice(0, 10);
      autoWrites.push(
        createWrite(c.env, `orgs/${caller.orgId}/tasks/${taskId}`, internalFields("tasks", {
          title: `Kickoff for ${String(merged.name || "won deal")}`,
          type: "follow_up",
          dueDate: due,
          status: "open",
          priority: "high",
          ownerId: String(merged.ownerId || caller.uid),
          relatedType: "opportunity",
          relatedId: id,
          notes: "Created automatically when the opportunity was marked Won.",
          createdAt: now,
          updatedAt: now,
          createdBy: caller.uid,
          automated: true,
        }))
      );
    }
    await commit(c.env, autoWrites);
  }
  await writeAudit(c.env, caller.orgId, caller, `crm.${name}.updated`, id, { fields: Object.keys(patch) });
  if (name === "opportunities" && typeof patch.stage === "string" && patch.stage !== existing.data.stage) {
    const previousStage = String(existing.data.stage || "");
    const stagePayload = {
      opportunityId: id,
      name: merged.name,
      company: merged.company,
      value: merged.value,
      currency: merged.currency,
      previousStage,
      stage: patch.stage,
      ownerId: merged.ownerId,
      updatedBy: { id: caller.uid, email: caller.email },
    };
    if (patch.stage === "Won" && previousStage !== "Won") {
      await dispatchWebhookEvent(c, caller.orgId, "opportunity.won", stagePayload);
    } else if (patch.stage === "Lost" && previousStage !== "Lost") {
      await dispatchWebhookEvent(c, caller.orgId, "opportunity.lost", stagePayload);
    }
  }
  return c.json({ ok: true, item: sanitizeOut(caller, name, id, stored) });
});

app.delete("/crm/:collection/:id", async (c) => {
  const caller = await requireOrg(c);
  requirePermission(caller, "crm.write");
  const name = c.req.param("collection");
  getDef(name);
  const id = c.req.param("id");
  if (caller.role !== "owner" && caller.role !== "admin") {
    throw new ApiError(403, "FORBIDDEN", "Only workspace owners and administrators can permanently delete records. Archive the record instead.");
  }
  await deleteDoc(c.env, `orgs/${caller.orgId}/${name}/${id}`);
  await writeAudit(c.env, caller.orgId, caller, `crm.${name}.deleted`, id);
  return c.json({ ok: true });
});

app.post("/crm/:collection/:id/archive", async (c) => {
  const caller = await requireOrg(c);
  requirePermission(caller, "crm.write");
  const name = c.req.param("collection");
  getDef(name);
  const id = c.req.param("id");
  const body = z.object({ reason: z.string().trim().max(300).optional().default("") }).parse(await c.req.json().catch(() => ({})));
  const doc = await getDoc(c.env, `orgs/${caller.orgId}/${name}/${id}`);
  if (!doc) throw new ApiError(404, "NOT_FOUND", "Record not found.");
  const now = nowIso();
  await commit(c.env, [
    updateWrite(c.env, `orgs/${caller.orgId}/${name}/${id}`, {
      archived: true,
      archivedAt: now,
      archivedBy: caller.uid,
      archivedByName: caller.user.name,
      archiveReason: body.reason,
      updatedAt: now,
    }),
  ]);
  await writeAudit(c.env, caller.orgId, caller, `crm.${name}.archived`, id, { reason: body.reason });
  return c.json({ ok: true });
});

app.post("/crm/:collection/:id/restore", async (c) => {
  const caller = await requireOrg(c);
  requirePermission(caller, "crm.write");
  const name = c.req.param("collection");
  getDef(name);
  const id = c.req.param("id");
  const doc = await getDoc(c.env, `orgs/${caller.orgId}/${name}/${id}`);
  if (!doc) throw new ApiError(404, "NOT_FOUND", "Record not found.");
  await commit(c.env, [
    updateWrite(c.env, `orgs/${caller.orgId}/${name}/${id}`, {
      archived: false,
      archivedAt: "",
      archivedBy: "",
      archivedByName: "",
      archiveReason: "",
      updatedAt: nowIso(),
    }),
  ]);
  await writeAudit(c.env, caller.orgId, caller, `crm.${name}.restored`, id);
  return c.json({ ok: true });
});

void LEAD_STATUSES;
void OPPORTUNITY_STAGES;
void ProductSchema;
void QuoteSchema;
void CampaignSchema;
void SequenceSchema;

export default app;
