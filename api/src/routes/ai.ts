// AI Prospecting + V-Base AI Agent endpoints.
// These endpoints use deterministic rule-based parsing and read-only workspace
// queries. They never spend credits, never send messages, never expose masked
// contact fields and never call an external AI provider.

import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../lib/types";
import { nowIso, todayKey } from "../lib/http";
import { runCount, runQuery } from "../lib/firebase";
import { requireOrg } from "../lib/auth";
import { rateLimit, requirePermission } from "../lib/access";
import { getConfig, type PlatformConfig } from "../lib/config";
import { projectPublicProspect } from "../lib/prospects";
import { parseBuyerQuery, parsedBuyerToQuery, type ParsedBuyerQuery } from "../lib/nlp";
import { collectCollection } from "../lib/referral";

const app = new Hono<AppEnv>();

const eqFilter = (fieldPath: string, value: unknown) => ({
  fieldFilter: {
    field: { fieldPath },
    op: "EQUAL",
    value:
      typeof value === "boolean"
        ? { booleanValue: value }
        : typeof value === "number"
          ? { integerValue: String(value) }
          : { stringValue: String(value) },
  },
});

function buildProspectWhere(parsed: ParsedBuyerQuery): unknown {
  const where: unknown[] = [eqFilter("active", true)];
  const f = parsed.filters;
  for (const key of ["industry", "country", "state", "city", "company", "domain", "seniority", "department"] as const) {
    const v = f[key];
    if (v && String(v).trim()) where.push(eqFilter(key, String(v).trim()));
  }
  if (f.hasEmail) where.push(eqFilter("hasEmail", true));
  if (f.hasPhone) where.push(eqFilter("hasPhone", true));
  if (f.hasLinkedIn) where.push(eqFilter("hasLinkedIn", true));
  if (parsed.tokensAny.length > 0) {
    where.push({
      fieldFilter: {
        field: { fieldPath: "tokens" },
        op: "ARRAY_CONTAINS_ANY",
        value: { arrayValue: { values: parsed.tokensAny.map((t) => ({ stringValue: t })) } },
      },
    });
  }
  return where.length === 1 ? where[0] : { compositeFilter: { op: "AND", filters: where } };
}

async function searchForParsed(env: AppEnv["Bindings"], parsed: ParsedBuyerQuery, config: PlatformConfig) {
  const where = buildProspectWhere(parsed);
  let rows: Array<{ id: string; data: Record<string, unknown> }> = [];
  let fallback = false;
  try {
    const res = await runQuery<Record<string, unknown>>(env, { from: [{ collectionId: "prospects" }], where, limit: 5 });
    rows = res.map((r) => ({ id: r.id, data: r.data }));
  } catch {
    fallback = true;
    try {
      const res = await runQuery<Record<string, unknown>>(env, {
        from: [{ collectionId: "prospects" }],
        where: eqFilter("active", true),
        limit: 5,
      });
      rows = res.map((r) => ({ id: r.id, data: r.data }));
    } catch {
      rows = [];
    }
  }
  let total = rows.length;
  try {
    total = await runCount(env, { from: [{ collectionId: "prospects" }], where });
  } catch {
    // keep sample count when aggregation is unavailable
  }
  const prospects = rows.map((r) => projectPublicProspect(r.id, r.data, config));
  return { total, sample: prospects, fallback, query: parsedBuyerToQuery(parsed) };
}

function summarizePipeline(
  leads: Array<Record<string, unknown>>,
  opportunities: Array<Record<string, unknown>>,
  tasks: Array<Record<string, unknown>>,
  activities: Array<Record<string, unknown>>
) {
  const today = todayKey();
  let openPipelineValue = 0;
  let weightedPipelineValue = 0;
  let wonValue = 0;
  let lostValue = 0;
  const openDeals = { count: 0 };
  const byStage: Record<string, { count: number; value: number }> = {};
  for (const deal of opportunities) {
    const stage = String(deal.stage || "New Opportunity");
    const value = Number(deal.value || 0);
    const weighted = Math.round(value * (Number(deal.probability || 0) / 100));
    const entry = byStage[stage] || { count: 0, value: 0 };
    entry.count += 1;
    entry.value += value;
    byStage[stage] = entry;
    if (stage === "Won") wonValue += value;
    else if (stage === "Lost") lostValue += value;
    else {
      openDeals.count += 1;
      openPipelineValue += value;
      weightedPipelineValue += weighted;
    }
  }
  const leadsByStatus: Record<string, number> = {};
  for (const lead of leads) {
    const status = String(lead.status || "New");
    leadsByStatus[status] = (leadsByStatus[status] || 0) + 1;
  }
  const openTasks = tasks.filter((t) => String(t.status || "open") === "open");
  const tasksOverdue = openTasks.filter((t) => t.dueDate && String(t.dueDate) < today);
  const tasksToday = openTasks.filter((t) => t.dueDate && String(t.dueDate) === today);
  const staleLeads = leads.filter((l) => {
    const ts = Date.parse(String(l.updatedAt || l.createdAt || ""));
    return Number.isFinite(ts) && Date.now() - ts > 30 * 86400_000 && !["Converted", "Unqualified"].includes(String(l.status || ""));
  });
  const recent = activities
    .slice()
    .sort((a, b) => String(b.occurredAt || b.createdAt || "").localeCompare(String(a.occurredAt || a.createdAt || "")))
    .slice(0, 5)
    .map((a) => ({
      type: String(a.type || "note"),
      subject: String(a.subject || ""),
      relatedType: String(a.relatedType || ""),
      occurredAt: String(a.occurredAt || a.createdAt || ""),
    }));
  return {
    generatedAt: nowIso(),
    counts: {
      leads: leads.length,
      opportunities: opportunities.length,
      openDeals: openDeals.count,
      tasksOpen: openTasks.length,
      tasksOverdue: tasksOverdue.length,
      tasksDueToday: tasksToday.length,
      activities: activities.length,
    },
    leadsByStatus,
    pipelineByStage: byStage,
    metrics: {
      openPipelineValue,
      weightedPipelineValue,
      wonValue,
      lostValue,
      staleLeads: staleLeads.length,
    },
    recent,
  };
}

async function missingFollowUps(env: AppEnv["Bindings"], orgId: string) {
  const today = todayKey();
  const [tasks, leads] = await Promise.all([
    collectCollection(env, `orgs/${orgId}/tasks`, 500),
    collectCollection(env, `orgs/${orgId}/leads`, 500),
  ]);
  const dueTasks = tasks
    .filter((t) => String(t.status || "open") === "open" && t.dueDate && String(t.dueDate) <= today)
    .map((t) => ({ id: t.id, title: String(t.title || t.subject || "Task"), dueDate: String(t.dueDate), priority: String(t.priority || ""), relatedName: String(t.relatedName || "") }))
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate))
    .slice(0, 20);
  const dueLeads = leads
    .filter((l) => {
      const status = String(l.status || "");
      if (["Converted", "Unqualified"].includes(status)) return false;
      const date = String(l.nextFollowUpDate || l.followUpDate || "");
      return Boolean(date && date <= today);
    })
    .map((l) => ({ id: l.id, name: String(l.fullName || l.name || "Lead"), company: String(l.company || ""), status: String(l.status || "New"), followUpDate: String(l.nextFollowUpDate || l.followUpDate || "") }))
    .slice(0, 20);
  return { date: today, tasks: dueTasks, leads: dueLeads, total: dueTasks.length + dueLeads.length };
}

app.post("/ai/parse-buyer", async (c) => {
  const caller = await requireOrg(c);
  requirePermission(caller, "prospect.search");
  rateLimit(`ai-parse:${caller.uid}`, 30, 60_000);
  const body = z.object({ description: z.string().trim().min(3).max(1200) }).parse(await c.req.json().catch(() => ({})));
  const parsed = parseBuyerQuery(body.description);
  const config = await getConfig(c.env);
  const search = await searchForParsed(c.env, parsed, config);
  return c.json({
    ...parsed,
    query: search.query,
    preview: { total: search.total, sample: search.sample, fallback: search.fallback },
    creditSpend: false,
    note: "Rule-based parsing only. No external AI model is configured.",
  });
});

app.post("/ai/agent", async (c) => {
  const caller = await requireOrg(c);
  requirePermission(caller, "crm.read");
  rateLimit(`ai-agent:${caller.uid}`, 30, 60_000);
  const body = z.object({ message: z.string().trim().min(2).max(1200) }).parse(await c.req.json().catch(() => ({})));
  const message = body.message;
  const lower = message.toLowerCase();
  const config = await getConfig(c.env);
  const base = {
    engine: "rule_based" as const,
    providerConfigured: false,
    creditSpendAuthorised: false,
    creditSpendNotice: "The assistant never spends credits. Any enrichment or unlock must be confirmed by you in the app.",
    outboundNotice: "The assistant never sends campaigns or messages. No email provider is connected.",
    suggestions: [
      "Find SaaS companies in India with CEOs and CTOs",
      "Summarise my sales pipeline",
      "Show which leads need follow-up today",
      "How do I enrich a CSV?",
    ],
  };

  // Outbound / campaign drafting.
  if (/\b(campaign|outbound|sequence|email blast|send email|launch)\b/.test(lower)) {
    return c.json({
      ...base,
      intent: "campaign_draft",
      requiresApproval: true,
      reply:
        "I can help you prepare an outbound plan, but I cannot send email because no sending provider is connected. Create a campaign or sequence in the CRM for review, approve the content yourself, and connect an authorised email provider before any send.",
      data: { providerConnected: false, draftOnly: true },
      actions: [
        { label: "Open campaigns", href: "/app/campaigns" },
        { label: "Open sequences", href: "/app/sequences" },
      ],
    });
  }

  // CSV enrichment guidance.
  if (/\b(enrich|enrichment|csv|upload|append missing)\b/.test(lower)) {
    return c.json({
      ...base,
      intent: "enrich_guide",
      requiresApproval: true,
      reply:
        "Use CRM Enrich to upload a CSV, map columns, preview duplicates and missing fields, and see the exact credit estimate before you confirm. Credits are reserved first, then unused credits are refunded automatically for fields that could not be enriched. I will not start an enrichment job without your confirmation.",
      data: { providerConfigured: false, link: "/app/enrich" },
      actions: [{ label: "Open CRM Enrich", href: "/app/enrich" }],
    });
  }

  // Follow-ups due today / overdue.
  if (/\b(follow[- ]?up|follow up|today|overdue|due)\b/.test(lower) && /\b(show|which|list|need|what|find|task|lead)\b/.test(lower)) {
    const data = await missingFollowUps(c.env, caller.orgId);
    return c.json({
      ...base,
      intent: "follow_ups",
      requiresApproval: false,
      reply:
        data.total === 0
          ? "No open tasks or leads are due for follow-up today or overdue."
          : `${data.tasks.length} task${data.tasks.length === 1 ? " is" : "s are"} due or overdue and ${data.leads.length} lead${data.leads.length === 1 ? " needs" : "s need"} follow-up.`,
      data,
      actions: [
        { label: "Open tasks", href: "/app/tasks" },
        { label: "Open leads", href: "/app/leads" },
      ],
    });
  }

  // Pipeline / sales summary.
  if (/\b(pipeline|summar|summary|forecast|overview|sales activity|deals?)\b/.test(lower)) {
    const [leads, opportunities, tasks, activities] = await Promise.all([
      collectCollection(c.env, `orgs/${caller.orgId}/leads`, 500),
      collectCollection(c.env, `orgs/${caller.orgId}/opportunities`, 500),
      collectCollection(c.env, `orgs/${caller.orgId}/tasks`, 500),
      collectCollection(c.env, `orgs/${caller.orgId}/activities`, 500),
    ]);
    const data = summarizePipeline(leads, opportunities, tasks, activities);
    return c.json({
      ...base,
      intent: "pipeline_summary",
      requiresApproval: false,
      reply: `Your pipeline has ${data.counts.openDeals} open deal${data.counts.openDeals === 1 ? "" : "s"} worth ${data.metrics.openPipelineValue.toLocaleString()} (weighted ${data.metrics.weightedPipelineValue.toLocaleString()}). Won value: ${data.metrics.wonValue.toLocaleString()}. Open tasks: ${data.counts.tasksOpen}, overdue: ${data.counts.tasksOverdue}. Leads: ${data.counts.leads}.`,
      data,
      actions: [
        { label: "Open pipeline", href: "/app/pipeline" },
        { label: "Open CRM reports", href: "/app/crm-tools" },
      ],
    });
  }

  // Prospecting search.
  if (/\b(find|search|prospect|discover|companies|company|founders?|ceos?|ctos?|leads?|decision makers?|buyers?)\b/.test(lower)) {
    const parsed = parseBuyerQuery(message);
    const search = await searchForParsed(c.env, parsed, config);
    const unsupportedNote = parsed.unsupported.length ? ` Not available in the current data: ${parsed.unsupported.join(" ")}` : "";
    return c.json({
      ...base,
      intent: "find_prospects",
      requiresApproval: false,
      reply: `${parsed.summary} ${search.total} masked prospect${search.total === 1 ? "" : "s"} match in V-Base. Showing up to 5 masked previews. No credits were spent.${unsupportedNote}`,
      data: { parsed, ...search, query: search.query },
      actions: [{ label: search.total > 0 ? "Open masked results" : "Open prospects search", href: `/app/prospects${search.query ? `?${search.query}` : ""}` }],
    });
  }

  return c.json({
    ...base,
    intent: "help",
    requiresApproval: false,
    reply:
      "I can parse buyer descriptions into prospect filters, summarise your CRM pipeline, list follow-ups due today, and guide CSV enrichment. I do not spend credits or send messages without your approval.",
    data: {},
    actions: [
      { label: "Open AI Prospecting", href: "/app/ai-agent" },
      { label: "Open CRM Enrich", href: "/app/enrich" },
    ],
  });
});

export default app;
