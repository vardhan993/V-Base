// CRM tools: cross-record search, reports, quality, duplicate merge, tags,
// saved views, rule-based scoring and workspace automation settings.
// All data stays inside the caller's workspace and every route is authorized
// server-side. No external AI or email provider is required or simulated.

import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv, Caller } from "../lib/types";
import { ApiError, nowIso, randomId } from "../lib/http";
import { commit, createWrite, deleteDoc, getDoc, listCollection, runQuery, updateWrite, withId, type Write } from "../lib/firebase";
import { requireOrg } from "../lib/auth";
import { rateLimit, requireModule, requirePermission, writeAudit } from "../lib/access";
import { phoneKey, tokenize } from "../lib/mask";

const app = new Hono<AppEnv>();

const ENTITIES = ["contacts", "companies", "leads", "opportunities", "tasks", "activities"] as const;
type Entity = (typeof ENTITIES)[number];

const VIEW_ENTITIES = [
  ...ENTITIES,
  "products",
  "quotes",
  "campaigns",
  "sequences",
] as const;

const optStr = (max = 2000) => z.string().trim().max(max).optional().default("");

type ToolsCaller = Caller & { orgId: string; org: NonNullable<Caller["org"]> };

function canSeeProtected(caller: Caller): boolean {
  return caller.role === "owner" || caller.role === "admin" || caller.role === "manager" || caller.role === "sales" || Boolean(caller.supportAccess);
}

function canWriteCrm(caller: Caller): boolean {
  return caller.role !== "viewer";
}

function sanitize(caller: Caller, entity: string, id: string, data: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { id, ...data };
  delete out.tokens;
  delete out.emailLower;
  delete out.phoneKey;
  delete out.domainLower;
  delete out.nameLower;
  if (entity === "contacts" && !canSeeProtected(caller)) {
    for (const field of ["email", "phone", "linkedinUrl"]) {
      if (out[field]) out[field] = "••••• (restricted)";
    }
  }
  return out;
}

function internalFields(entity: string, doc: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...doc };
  const base = [
    doc.fullName,
    doc.name,
    doc.title,
    doc.company,
    doc.email,
    doc.notes,
    doc.description,
    doc.subject,
    doc.body,
    doc.stepsText,
    doc.sku,
    doc.quoteNumber,
    doc.audienceTag,
    doc.industry,
    doc.city,
    doc.country,
    doc.phone,
  ];
  if (Array.isArray(doc.tags)) base.push((doc.tags as unknown[]).join(" "));
  out.tokens = tokenize(...base);
  if (entity === "contacts" || entity === "leads") {
    out.emailLower = String(doc.email || "").trim().toLowerCase();
    out.phoneKey = phoneKey(String(doc.phone || ""));
  }
  if (entity === "companies") {
    out.domainLower = String(doc.domain || "").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "");
  }
  return out;
}

async function loadAll(env: AppEnv["Bindings"], orgId: string, entity: string, limit = 500): Promise<Array<Record<string, unknown> & { id: string }>> {
  try {
    const rows = await runQuery<Record<string, unknown>>(env, { from: [{ collectionId: entity }], limit }, `orgs/${orgId}`);
    return rows.map((r) => ({ ...r.data, id: r.id }));
  } catch {
    return [];
  }
}

function hasValue(value: unknown): boolean {
  if (value === undefined || value === null) return false;
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === "string") return value.trim().length > 0;
  return true;
}

function parseDate(value: unknown): number {
  const s = String(value || "");
  if (!s) return 0;
  const t = Date.parse(s);
  return Number.isFinite(t) ? t : 0;
}

async function toolsCaller(c: Parameters<typeof requireOrg>[0], permission: "crm.read" | "crm.write" = "crm.read"): Promise<ToolsCaller> {
  const caller = await requireOrg(c);
  requirePermission(caller, permission);
  await requireModule(c.env, "crm");
  if (!caller.orgId || !caller.org) throw new ApiError(401, "NO_WORKSPACE", "Join or create a workspace first.");
  return caller as ToolsCaller;
}

// ---------------------------------------------------------------------------
// Cross-record search
// ---------------------------------------------------------------------------

app.get("/crm/search", async (c) => {
  const caller = await toolsCaller(c);
  const q = (c.req.query("q") || "").trim().toLowerCase().slice(0, 120);
  const limit = Math.min(25, Math.max(1, Number(c.req.query("limit") || 10)));
  if (!q) return c.json({ query: q, tokens: [], results: {}, total: 0 });
  const tokens = tokenize(q).sort((a, b) => b.length - a.length);
  const results: Record<string, Array<Record<string, unknown>>> = {};
  let total = 0;
  for (const entity of VIEW_ENTITIES) {
    let rows: Array<Record<string, unknown> & { id: string }> = [];
    if (tokens.length > 0) {
      try {
        const raw = await runQuery<Record<string, unknown>>(
          c.env,
          {
            from: [{ collectionId: entity }],
            where: { fieldFilter: { field: { fieldPath: "tokens" }, op: "ARRAY_CONTAINS", value: { stringValue: tokens[0] } } },
            limit: limit * 2,
          },
          `orgs/${caller.orgId}`
        );
        rows = raw.map((r) => ({ ...r.data, id: r.id }));
      } catch {
        rows = [];
      }
    }
    const filtered = rows
      .filter((row) => {
        const rowTokens = Array.isArray(row.tokens) ? (row.tokens as unknown[]).map(String) : [];
        if (tokens.length > 1 && tokens.every((t) => rowTokens.includes(t))) return true;
        const hay = [row.fullName, row.name, row.title, row.company, row.email, row.notes, row.subject, row.body, row.description, row.sku, row.quoteNumber]
          .filter(Boolean)
          .join(" ")
          .toLowerCase();
        return hay.includes(q);
      })
      .slice(0, limit)
      .map((row) => sanitize(caller, entity, String(row.id), row));
    results[entity] = filtered;
    total += filtered.length;
  }
  return c.json({ query: q, tokens, results, total });
});

// ---------------------------------------------------------------------------
// CRM reports and rule-based insights
// ---------------------------------------------------------------------------

app.get("/crm/reports", async (c) => {
  const caller = await toolsCaller(c);
  const entries = await Promise.all(ENTITIES.map(async (entity) => [entity, await loadAll(c.env, caller.orgId, entity)] as const));
  const data = Object.fromEntries(entries) as Record<Entity, Array<Record<string, unknown> & { id: string }>>;

  const leadsByStatus: Record<string, number> = {};
  for (const lead of data.leads) {
    const status = String(lead.status || "New");
    leadsByStatus[status] = (leadsByStatus[status] || 0) + 1;
  }

  const pipelineByStage: Record<string, { count: number; value: number; weightedValue: number }> = {};
  let openPipelineValue = 0;
  let wonValue = 0;
  let lostValue = 0;
  let weightedPipelineValue = 0;
  for (const deal of data.opportunities) {
    const stage = String(deal.stage || "New Opportunity");
    const value = Number(deal.value || 0);
    const weighted = Math.round(value * (Number(deal.probability || 0) / 100));
    const entry = pipelineByStage[stage] || { count: 0, value: 0, weightedValue: 0 };
    entry.count += 1;
    entry.value += value;
    entry.weightedValue += weighted;
    pipelineByStage[stage] = entry;
    if (stage === "Won") wonValue += value;
    else if (stage === "Lost") lostValue += value;
    else {
      openPipelineValue += value;
      weightedPipelineValue += weighted;
    }
  }

  const tasksOpen = data.tasks.filter((t) => String(t.status || "open") === "open").length;
  const tasksDone = data.tasks.filter((t) => String(t.status || "open") === "done").length;
  const today = nowIso().slice(0, 10);
  const tasksOverdue = data.tasks.filter((t) => String(t.status || "open") === "open" && t.dueDate && String(t.dueDate) < today).length;

  const activityByType: Record<string, number> = {};
  for (const activity of data.activities) {
    const type = String(activity.type || "note");
    activityByType[type] = (activityByType[type] || 0) + 1;
  }

  const companyValue = new Map<string, { company: string; deals: number; value: number }>();
  for (const deal of data.opportunities) {
    const company = String(deal.company || "Unassigned");
    const entry = companyValue.get(company) || { company, deals: 0, value: 0 };
    entry.deals += 1;
    entry.value += Number(deal.value || 0);
    companyValue.set(company, entry);
  }
  const topCompanies = [...companyValue.values()].sort((a, b) => b.value - a.value).slice(0, 10);

  const convertedLeads = data.leads.filter((l) => String(l.status || "") === "Converted").length;
  const totalLeads = data.leads.length;
  const closedDeals = data.opportunities.filter((d) => ["Won", "Lost"].includes(String(d.stage || ""))).length;

  const insights: string[] = [];
  if (tasksOverdue > 0) insights.push(`${tasksOverdue} open task${tasksOverdue === 1 ? " is" : "s are"} overdue. Review follow-ups first.`);
  if (openPipelineValue > 0) insights.push(`Open pipeline value is ${openPipelineValue.toLocaleString()}; probability-weighted value is ${weightedPipelineValue.toLocaleString()}.`);
  const staleLeads = data.leads.filter((l) => {
    const last = parseDate(l.updatedAt || l.createdAt);
    return last > 0 && Date.now() - last > 30 * 86400_000 && !["Converted", "Unqualified"].includes(String(l.status || ""));
  }).length;
  if (staleLeads > 0) insights.push(`${staleLeads} lead${staleLeads === 1 ? " has" : "s have"} had no update in 30 days.`);
  const dealsWithoutValue = data.opportunities.filter((d) => !["Won", "Lost"].includes(String(d.stage || "")) && Number(d.value || 0) <= 0).length;
  if (dealsWithoutValue > 0) insights.push(`${dealsWithoutValue} open deal${dealsWithoutValue === 1 ? " has" : "s have"} no value set.`);
  if (topCompanies[0]) insights.push(`Highest-value company in the pipeline: ${topCompanies[0].company} (${topCompanies[0].value.toLocaleString()}).`);
  if (insights.length === 0) insights.push("No urgent issues found. Add leads, deals and tasks to unlock more reports.");

  return c.json({
    generatedAt: nowIso(),
    counts: {
      contacts: data.contacts.length,
      companies: data.companies.length,
      leads: totalLeads,
      opportunities: data.opportunities.length,
      tasksOpen,
      tasksDone,
      tasksOverdue,
      activities: data.activities.length,
    },
    leadsByStatus,
    pipelineByStage,
    activityByType,
    topCompanies,
    metrics: {
      openPipelineValue,
      weightedPipelineValue,
      wonValue,
      lostValue,
      winRatePercent: closedDeals > 0 ? Number(((data.opportunities.filter((d) => String(d.stage || "") === "Won").length / closedDeals) * 100).toFixed(2)) : 0,
      leadConversionPercent: totalLeads > 0 ? Number(((convertedLeads / totalLeads) * 100).toFixed(2)) : 0,
    },
    insights,
  });
});

// ---------------------------------------------------------------------------
// Data quality
// ---------------------------------------------------------------------------

interface QualityRule {
  field: string;
  label: string;
  weight: number;
}

const QUALITY_RULES: Record<string, QualityRule[]> = {
  contacts: [
    { field: "fullName", label: "Full name", weight: 10 },
    { field: "email", label: "Email", weight: 20 },
    { field: "phone", label: "Phone", weight: 15 },
    { field: "company", label: "Company", weight: 15 },
    { field: "title", label: "Job title", weight: 10 },
    { field: "linkedinUrl", label: "LinkedIn URL", weight: 10 },
    { field: "city", label: "City", weight: 5 },
    { field: "country", label: "Country", weight: 5 },
    { field: "leadStatus", label: "Lead status", weight: 5 },
    { field: "source", label: "Source", weight: 5 },
  ],
  companies: [
    { field: "name", label: "Company name", weight: 20 },
    { field: "domain", label: "Domain", weight: 20 },
    { field: "website", label: "Website", weight: 15 },
    { field: "industry", label: "Industry", weight: 15 },
    { field: "size", label: "Company size", weight: 10 },
    { field: "city", label: "City", weight: 10 },
    { field: "country", label: "Country", weight: 10 },
  ],
  leads: [
    { field: "name", label: "Lead name", weight: 15 },
    { field: "email", label: "Email", weight: 20 },
    { field: "phone", label: "Phone", weight: 15 },
    { field: "company", label: "Company", weight: 15 },
    { field: "title", label: "Job title", weight: 10 },
    { field: "source", label: "Source", weight: 10 },
    { field: "status", label: "Status", weight: 5 },
    { field: "nextFollowUpDate", label: "Next follow-up", weight: 10 },
  ],
};

function scoreRecord(entity: string, row: Record<string, unknown>): { score: number; issues: string[]; stale: boolean } {
  const rules = QUALITY_RULES[entity] || [];
  const totalWeight = rules.reduce((s, r) => s + r.weight, 0) || 1;
  let earned = 0;
  const issues: string[] = [];
  for (const rule of rules) {
    if (hasValue(row[rule.field])) earned += rule.weight;
    else issues.push(`Missing ${rule.label.toLowerCase()}`);
  }
  let score = Math.round((earned / totalWeight) * 100);
  const last = parseDate(row.updatedAt || row.createdAt);
  const stale = last > 0 && Date.now() - last > 90 * 86400_000;
  if (stale) {
    score = Math.max(0, score - 10);
    issues.push("Not updated in 90 days");
  }
  return { score, issues, stale };
}

app.get("/crm/quality", async (c) => {
  const caller = await toolsCaller(c);
  const items: Array<Record<string, unknown>> = [];
  let total = 0;
  let scoreSum = 0;
  let stale = 0;
  let missingEmail = 0;
  let missingPhone = 0;
  let lowQuality = 0;
  for (const entity of ["contacts", "companies", "leads"] as const) {
    const rows = await loadAll(c.env, caller.orgId, entity);
    for (const row of rows) {
      const result = scoreRecord(entity, row);
      total += 1;
      scoreSum += result.score;
      if (result.stale) stale += 1;
      if (entity !== "companies" && !hasValue(row.email)) missingEmail += 1;
      if (entity !== "companies" && !hasValue(row.phone)) missingPhone += 1;
      if (result.score < 60) lowQuality += 1;
      items.push({
        entity,
        id: row.id,
        name: String(row.fullName || row.name || row.email || "Unnamed"),
        company: String(row.company || ""),
        score: result.score,
        issues: result.issues,
        stale: result.stale,
        updatedAt: row.updatedAt || row.createdAt || "",
        record: sanitize(caller, entity, row.id, row),
      });
    }
  }
  items.sort((a, b) => Number(a.score) - Number(b.score));
  return c.json({
    summary: {
      total,
      averageScore: total > 0 ? Math.round(scoreSum / total) : 0,
      lowQuality,
      stale,
      missingEmail,
      missingPhone,
    },
    items: items.slice(0, 200),
  });
});

// ---------------------------------------------------------------------------
// Duplicate groups and merge
// ---------------------------------------------------------------------------

function compact(value: unknown): string {
  return String(value || "").trim().toLowerCase();
}

function duplicateKey(entity: string, row: Record<string, unknown>): { field: string; value: string } | null {
  if (entity === "contacts" || entity === "leads") {
    const email = compact(row.emailLower || row.email);
    if (email) return { field: "email", value: email };
    const phone = String(row.phoneKey || phoneKey(String(row.phone || "")));
    if (phone) return { field: "phone", value: phone };
  }
  if (entity === "companies") {
    const domain = compact(row.domainLower || row.domain).replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "");
    if (domain) return { field: "domain", value: domain };
    const name = compact(row.name);
    if (name) return { field: "name", value: name };
  }
  return null;
}

async function findDuplicateGroups(caller: ToolsCaller, c: Parameters<typeof requireOrg>[0]) {
  const groups: Array<Record<string, unknown>> = [];
  for (const entity of ["contacts", "companies", "leads"] as const) {
    const rows = await loadAll(c.env, caller.orgId, entity);
    const buckets = new Map<string, Array<Record<string, unknown> & { id: string }>>();
    for (const row of rows) {
      const key = duplicateKey(entity, row);
      if (!key) continue;
      const bucketKey = `${key.field}:${key.value}`;
      const bucket = buckets.get(bucketKey) || [];
      bucket.push(row);
      buckets.set(bucketKey, bucket);
    }
    for (const [bucketKey, bucketRows] of buckets) {
      if (bucketRows.length < 2) continue;
      const [field, ...rest] = bucketKey.split(":");
      groups.push({
        entity,
        keyField: field,
        keyValue: rest.join(":"),
        records: bucketRows.map((row) => sanitize(caller, entity, row.id, row)),
      });
    }
  }
  return groups;
}

app.get("/crm/duplicates", async (c) => {
  const caller = await toolsCaller(c);
  const groups = await findDuplicateGroups(caller, c);
  return c.json({ groups, totalGroups: groups.length });
});

const MergeSchema = z.object({
  collection: z.enum(["contacts", "companies", "leads"]),
  primaryId: z.string().trim().min(1).max(128),
  duplicateId: z.string().trim().min(1).max(128),
});

app.post("/crm/merge", async (c) => {
  const caller = await toolsCaller(c, "crm.write");
  rateLimit(`crm-merge:${caller.uid}`, 30, 60_000);
  const body = MergeSchema.parse(await c.req.json().catch(() => ({})));
  if (body.primaryId === body.duplicateId) throw new ApiError(400, "INVALID_MERGE", "Choose two different records to merge.");
  const primaryPath = `orgs/${caller.orgId}/${body.collection}/${body.primaryId}`;
  const duplicatePath = `orgs/${caller.orgId}/${body.collection}/${body.duplicateId}`;
  const [primaryDoc, duplicateDoc] = await Promise.all([getDoc(c.env, primaryPath), getDoc(c.env, duplicatePath)]);
  if (!primaryDoc || !duplicateDoc) throw new ApiError(404, "NOT_FOUND", "One of the records could not be found.");

  const merged: Record<string, unknown> = { ...duplicateDoc.data, ...primaryDoc.data };
  for (const [key, value] of Object.entries(primaryDoc.data)) {
    if (!hasValue(value) && hasValue(duplicateDoc.data[key])) merged[key] = duplicateDoc.data[key];
  }
  const primaryTags = Array.isArray(primaryDoc.data.tags) ? (primaryDoc.data.tags as unknown[]).map(String) : [];
  const duplicateTags = Array.isArray(duplicateDoc.data.tags) ? (duplicateDoc.data.tags as unknown[]).map(String) : [];
  merged.tags = [...new Set([...primaryTags, ...duplicateTags])].slice(0, 30);
  const primaryCustom = (primaryDoc.data.customFields as Record<string, unknown> | undefined) || {};
  const duplicateCustom = (duplicateDoc.data.customFields as Record<string, unknown> | undefined) || {};
  merged.customFields = { ...duplicateCustom, ...primaryCustom };
  merged.createdAt = primaryDoc.data.createdAt || duplicateDoc.data.createdAt || nowIso();
  merged.updatedAt = nowIso();
  merged.mergedFrom = [...(Array.isArray(primaryDoc.data.mergedFrom) ? (primaryDoc.data.mergedFrom as unknown[]) : []), body.duplicateId];
  delete merged.id;
  const stored = internalFields(body.collection, merged);
  await commit(c.env, [updateWrite(c.env, primaryPath, stored, { updateTime: primaryDoc.updateTime })]);
  await deleteDoc(c.env, duplicatePath);

  const activityId = randomId("act");
  const now = nowIso();
  await commit(c.env, [
    createWrite(c.env, `orgs/${caller.orgId}/activities/${activityId}`, internalFields("activities", {
      type: "note",
      subject: `Merged duplicate ${body.collection.slice(0, -1)}`,
      body: `Merged ${body.duplicateId} into ${body.primaryId}.`,
      relatedType: body.collection.slice(0, -1),
      relatedId: body.primaryId,
      userId: caller.uid,
      userName: caller.user.name,
      occurredAt: now,
      createdAt: now,
      updatedAt: now,
    })),
  ]);
  await writeAudit(c.env, caller.orgId, caller, `crm.${body.collection}.merged`, body.primaryId, { duplicateId: body.duplicateId });
  return c.json({ ok: true, item: sanitize(caller, body.collection, body.primaryId, stored) });
});

// ---------------------------------------------------------------------------
// Tags
// ---------------------------------------------------------------------------

app.get("/crm/tags", async (c) => {
  const caller = await toolsCaller(c);
  const tagMap = new Map<string, { tag: string; count: number; entities: Record<string, number> }>();
  for (const entity of VIEW_ENTITIES) {
    const rows = await loadAll(c.env, caller.orgId, entity);
    for (const row of rows) {
      const rowTags = Array.isArray(row.tags) ? [...new Set((row.tags as unknown[]).map((t) => String(t).trim()).filter(Boolean))] : [];
      for (const tag of rowTags) {
        const entry = tagMap.get(tag.toLowerCase()) || { tag, count: 0, entities: {} };
        entry.count += 1;
        entry.entities[entity] = (entry.entities[entity] || 0) + 1;
        tagMap.set(tag.toLowerCase(), entry);
      }
    }
  }
  return c.json({ tags: [...tagMap.values()].sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag)) });
});

async function applyTagChange(caller: ToolsCaller, c: Parameters<typeof requireOrg>[0], fromTag: string, toTag: string | null): Promise<number> {
  const fromLower = fromTag.trim().toLowerCase();
  const toClean = toTag === null ? "" : toTag.trim();
  let updated = 0;
  for (const entity of VIEW_ENTITIES) {
    const rows = await loadAll(c.env, caller.orgId, entity);
    const writes: Write[] = [];
    for (const row of rows) {
      if (!Array.isArray(row.tags)) continue;
      const original = (row.tags as unknown[]).map(String);
      if (!original.some((t) => t.trim().toLowerCase() === fromLower)) continue;
      const nextRaw = original
        .map((t) => (t.trim().toLowerCase() === fromLower ? toClean : t.trim()))
        .filter(Boolean);
      const next = [...new Set(nextRaw)].slice(0, 30);
      const stored = internalFields(entity, { ...row, tags: next });
      delete stored.id;
      writes.push(updateWrite(c.env, `orgs/${caller.orgId}/${entity}/${row.id}`, stored));
      updated += 1;
      if (writes.length >= 400) {
        await commit(c.env, writes.splice(0, writes.length));
      }
    }
    if (writes.length > 0) await commit(c.env, writes);
  }
  return updated;
}

app.post("/crm/tags/rename", async (c) => {
  const caller = await toolsCaller(c, "crm.write");
  const body = z.object({ from: z.string().trim().min(1).max(40), to: z.string().trim().min(1).max(40) }).parse(await c.req.json().catch(() => ({})));
  if (body.from.toLowerCase() === body.to.toLowerCase()) return c.json({ ok: true, updated: 0 });
  const updated = await applyTagChange(caller, c, body.from, body.to);
  await writeAudit(c.env, caller.orgId, caller, "crm.tags.renamed", body.from, { to: body.to, updated });
  return c.json({ ok: true, updated });
});

app.post("/crm/tags/delete", async (c) => {
  const caller = await toolsCaller(c, "crm.write");
  const body = z.object({ tag: z.string().trim().min(1).max(40) }).parse(await c.req.json().catch(() => ({})));
  const updated = await applyTagChange(caller, c, body.tag, null);
  await writeAudit(c.env, caller.orgId, caller, "crm.tags.deleted", body.tag, { updated });
  return c.json({ ok: true, updated });
});

// ---------------------------------------------------------------------------
// Saved views
// ---------------------------------------------------------------------------

const SavedViewSchema = z.object({
  name: z.string().trim().min(1).max(80),
  entity: z.enum(VIEW_ENTITIES),
  query: optStr(200),
  filterKey: optStr(40),
  filterValue: optStr(80),
});

app.get("/crm/saved-views", async (c) => {
  const caller = await toolsCaller(c);
  const list = await listCollection(c.env, `orgs/${caller.orgId}/saved_views`, 100);
  const views = list.docs
    .map((d) => withId(d))
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  return c.json({ views });
});

app.post("/crm/saved-views", async (c) => {
  const caller = await toolsCaller(c, "crm.write");
  const body = SavedViewSchema.parse(await c.req.json().catch(() => ({})));
  const id = randomId("view");
  const now = nowIso();
  await commit(c.env, [
    createWrite(c.env, `orgs/${caller.orgId}/saved_views/${id}`, {
      name: body.name,
      entity: body.entity,
      query: body.query,
      filterKey: body.filterKey,
      filterValue: body.filterValue,
      createdBy: caller.uid,
      createdByName: caller.user.name,
      createdAt: now,
    }),
  ]);
  await writeAudit(c.env, caller.orgId, caller, "crm.saved_view.created", id, { entity: body.entity, name: body.name });
  return c.json({ ok: true, id }, 201);
});

app.delete("/crm/saved-views/:id", async (c) => {
  const caller = await toolsCaller(c, "crm.write");
  const id = c.req.param("id");
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) throw new ApiError(400, "INVALID_ID", "Invalid view ID.");
  await deleteDoc(c.env, `orgs/${caller.orgId}/saved_views/${id}`);
  await writeAudit(c.env, caller.orgId, caller, "crm.saved_view.deleted", id);
  return c.json({ ok: true });
});

// ---------------------------------------------------------------------------
// Rule-based lead scoring
// ---------------------------------------------------------------------------

function leadScore(entity: string, row: Record<string, unknown>): { score: number; reasons: string[] } {
  const reasons: string[] = [];
  let score = 0;
  const add = (amount: number, reason: string, ok: boolean) => {
    if (ok) {
      score += amount;
      reasons.push(reason);
    }
  };
  add(20, "Business email present", hasValue(row.email));
  add(15, "Phone number present", hasValue(row.phone));
  add(15, "Company present", hasValue(row.company));
  add(10, "Job title present", hasValue(row.title));
  add(10, "LinkedIn profile present", hasValue(row.linkedinUrl));
  add(10, "Source recorded", hasValue(row.source));
  add(10, "Tagged for follow-up", Array.isArray(row.tags) && row.tags.length > 0);
  add(5, "Next follow-up scheduled", hasValue(row.nextFollowUpDate) || hasValue(row.followUpDate));
  if (entity === "leads") {
    const status = String(row.status || "New");
    if (["Qualified", "Meeting Scheduled", "Proposal Sent"].includes(status)) {
      score += 15;
      reasons.push(`Status is ${status}`);
    } else if (["Converted"].includes(status)) {
      score += 20;
      reasons.push("Lead converted");
    } else if (["Unqualified"].includes(status)) {
      score -= 20;
      reasons.push("Marked unqualified");
    }
  } else {
    const status = String(row.leadStatus || "New");
    if (["Qualified", "Meeting Scheduled", "Proposal Sent", "Converted"].includes(status)) {
      score += 15;
      reasons.push(`Lead status is ${status}`);
    } else if (status === "Unqualified") {
      score -= 20;
      reasons.push("Marked unqualified");
    }
  }
  return { score: Math.max(0, Math.min(100, score)), reasons };
}

app.get("/crm/scoring", async (c) => {
  const caller = await toolsCaller(c);
  const items: Array<Record<string, unknown>> = [];
  for (const entity of ["contacts", "leads"] as const) {
    const rows = await loadAll(c.env, caller.orgId, entity);
    for (const row of rows) {
      const result = leadScore(entity, row);
      items.push({
        entity,
        id: row.id,
        name: String(row.fullName || row.name || "Unnamed"),
        company: String(row.company || ""),
        email: String(row.email || ""),
        score: result.score,
        reasons: result.reasons,
      });
    }
  }
  items.sort((a, b) => Number(b.score) - Number(a.score));
  const average = items.length > 0 ? Math.round(items.reduce((s, i) => s + Number(i.score), 0) / items.length) : 0;
  return c.json({
    method: "rule-based",
    note: "Scores use your workspace fields only. No external AI service is called.",
    summary: { total: items.length, averageScore: average, hot: items.filter((i) => Number(i.score) >= 70).length },
    items: items.slice(0, 100),
  });
});

// ---------------------------------------------------------------------------
// Automation settings and rules
// ---------------------------------------------------------------------------

app.get("/crm/automation", async (c) => {
  const caller = await toolsCaller(c);
  const settings = caller.org.settings || {};
  return c.json({
    settings: {
      automationEnabled: settings.automationEnabled !== false,
      autoFollowUpDays: Number(settings.autoFollowUpDays ?? 3),
    },
    rules: [
      {
        id: "lead_follow_up_task",
        name: "Create a follow-up task for every new lead",
        trigger: "Lead created",
        action: "Create an open follow-up task assigned to the record owner",
        enabled: settings.automationEnabled !== false,
      },
      {
        id: "lead_created_activity",
        name: "Log a timeline entry when a lead is created",
        trigger: "Lead created",
        action: "Add an activity entry to the activity timeline",
        enabled: true,
      },
      {
        id: "opportunity_stage_activity",
        name: "Log every opportunity stage change",
        trigger: "Opportunity stage changes",
        action: "Add an activity entry to the timeline",
        enabled: true,
      },
      {
        id: "opportunity_won_task",
        name: "Create a kickoff task when a deal is won",
        trigger: "Opportunity moves to Won",
        action: "Create a kickoff task for the deal owner",
        enabled: settings.automationEnabled !== false,
      },
    ],
  });
});

app.put("/crm/automation", async (c) => {
  const caller = await toolsCaller(c);
  if (!canWriteCrm(caller) || (caller.role !== "owner" && caller.role !== "admin")) {
    throw new ApiError(403, "FORBIDDEN", "Only workspace owners and administrators can change automation settings.");
  }
  const body = z.object({ automationEnabled: z.boolean(), autoFollowUpDays: z.number().int().min(0).max(60) }).parse(await c.req.json().catch(() => ({})));
  const orgDoc = await getDoc(c.env, `orgs/${caller.orgId}`);
  if (!orgDoc) throw new ApiError(404, "NOT_FOUND", "Workspace not found.");
  const current = (orgDoc.data.settings as Record<string, unknown> | undefined) || {};
  const settings = { ...current, automationEnabled: body.automationEnabled, autoFollowUpDays: body.autoFollowUpDays };
  await commit(c.env, [updateWrite(c.env, `orgs/${caller.orgId}`, { settings, updatedAt: nowIso() }, { updateTime: orgDoc.updateTime })]);
  await writeAudit(c.env, caller.orgId, caller, "crm.automation_updated", caller.orgId, body);
  return c.json({ ok: true, settings: { automationEnabled: settings.automationEnabled, autoFollowUpDays: settings.autoFollowUpDays } });
});

export default app;
