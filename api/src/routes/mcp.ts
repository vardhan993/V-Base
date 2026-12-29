// MCP-compatible JSON-RPC endpoint. Uses the same authentication, scopes,
// masking, credit rules and audit logging as the main API. Tools never spend
// credits and never expose masked contact fields.

import { Hono } from "hono";
import type { AppEnv, Caller } from "../lib/types";
import { ApiError, nowIso, randomId } from "../lib/http";
import { commit, createWrite, listCollection, runCount, runQuery } from "../lib/firebase";
import { requireOrg } from "../lib/auth";
import { rateLimit, requirePermission, writeAudit } from "../lib/access";
import { ENRICH_FIELDS, enrichPriceFor, getConfig, type EnrichField } from "../lib/config";
import { projectPublicProspect } from "../lib/prospects";
import { tokenize } from "../lib/mask";
import { collectCollection } from "../lib/referral";
import { verifyEmailAddress, validatePhoneFormat } from "../lib/verify";
import { ENRICH_FIELD_LABELS, guessMapping, normalizeRows, recordDuplicateKeys, targetPresent, validateInput } from "../lib/enrich";

const app = new Hono<AppEnv>();

const eq = (fieldPath: string, value: unknown) => ({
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

const arrayContains = (field: string, value: string) => ({
  fieldFilter: { field: { fieldPath: field }, op: "ARRAY_CONTAINS", value: { stringValue: value } },
});

const TOOLS = [
  {
    name: "search_prospects",
    description: "Search masked V-Base prospects. Returns masked previews only; no credits are spent and contact details stay hidden.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        industry: { type: "string" },
        country: { type: "string" },
        city: { type: "string" },
        seniority: { type: "string" },
        limit: { type: "number", maximum: 20 },
      },
    },
  },
  {
    name: "find_companies",
    description: "Find companies from public prospect company fields.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        industry: { type: "string" },
        country: { type: "string" },
        limit: { type: "number", maximum: 50 },
      },
    },
  },
  {
    name: "search_crm",
    description: "Search workspace CRM records (contacts, companies, leads, opportunities, tasks). Contact PII needs the crm.pii scope.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        entity: { type: "string", enum: ["contacts", "companies", "leads", "opportunities", "tasks"] },
        limit: { type: "number", maximum: 20 },
      },
    },
  },
  {
    name: "create_crm_task",
    description: "Create a CRM task in the caller's workspace. Requires the crm.write API key scope.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string" },
        dueDate: { type: "string" },
        priority: { type: "string", enum: ["low", "normal", "high", "urgent"] },
        relatedName: { type: "string" },
        notes: { type: "string" },
      },
      required: ["title"],
    },
  },
  {
    name: "summarize_sales_activity",
    description: "Summarise workspace leads, pipeline, tasks and activities from real CRM data.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "verify_email",
    description: "Check email syntax and domain MX records. Does not verify that a mailbox exists.",
    inputSchema: { type: "object", properties: { email: { type: "string" } }, required: ["email"] },
  },
  {
    name: "verify_phone",
    description: "Check phone number format and country code. Does not verify phone activity.",
    inputSchema: { type: "object", properties: { phone: { type: "string" } }, required: ["phone"] },
  },
  {
    name: "enrich_preview",
    description: "Estimate missing fields and credit cost for a set of CSV rows. Never spends credits.",
    inputSchema: {
      type: "object",
      properties: {
        rows: { type: "array", items: { type: "object" } },
        selectedFields: { type: "array", items: { type: "string" } },
      },
      required: ["rows"],
    },
  },
];

function sanitizeCrm(caller: Caller, entity: string, row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...row };
  for (const key of ["tokens", "emailLower", "phoneKey", "domainLower", "nameLower"]) delete out[key];
  const canSeePii = Boolean(caller.apiKeyScopes?.includes("crm.pii")) || (caller.role !== "viewer" && !caller.apiKeyScopes);
  if (entity === "contacts" && !canSeePii) {
    for (const f of ["email", "phone", "linkedinUrl"]) if (out[f]) out[f] = "••••• (restricted)";
  }
  return out;
}

function argsOf(params: unknown): Record<string, unknown> {
  if (!params || typeof params !== "object") return {};
  const p = params as Record<string, unknown>;
  return p.arguments && typeof p.arguments === "object" ? (p.arguments as Record<string, unknown>) : p;
}

function str(v: unknown, max = 200): string {
  return String(v ?? "").trim().slice(0, max);
}

async function callTool(c: Parameters<typeof requireOrg>[0], name: string, args: Record<string, unknown>): Promise<unknown> {
  const caller = await requireOrg(c);
  await rateLimit(`mcp:${caller.apiKeyId || caller.uid}`, 60, 60_000);
  const config = await getConfig(c.env);

  if (name === "search_prospects") {
    requirePermission(caller, "prospect.search");
    const where: unknown[] = [eq("active", true)];
    for (const key of ["industry", "country", "city", "seniority"]) {
      const v = str(args[key]);
      if (v) where.push(eq(key, v));
    }
    const q = str(args.query, 100).toLowerCase();
    if (q) {
      const tokens = tokenize(q).sort((a, b) => b.length - a.length);
      if (tokens.length > 0) where.push(arrayContains("tokens", tokens[0]));
    }
    const limit = Math.min(20, Math.max(1, Number(args.limit) || 10));
    const query = { from: [{ collectionId: "prospects" }], where: where.length === 1 ? where[0] : { compositeFilter: { op: "AND", filters: where } }, limit };
    let rows;
    try {
      rows = await runQuery<Record<string, unknown>>(c.env, query);
    } catch {
      rows = await runQuery<Record<string, unknown>>(c.env, { from: [{ collectionId: "prospects" }], where: eq("active", true), limit });
    }
    let total = rows.length;
    try {
      total = await runCount(c.env, { from: [{ collectionId: "prospects" }], where: query.where });
    } catch {
      // ignore
    }
    return {
      total,
      masked: true,
      creditSpend: false,
      prospects: rows.map((r) => projectPublicProspect(r.id, r.data, config)),
    };
  }

  if (name === "find_companies") {
    requirePermission(caller, "prospect.search");
    const where: unknown[] = [eq("active", true)];
    for (const key of ["industry", "country"]) {
      const v = str(args[key]);
      if (v) where.push(eq(key, v));
    }
    const q = str(args.query, 100).toLowerCase();
    if (q) {
      const tokens = tokenize(q).sort((a, b) => b.length - a.length);
      if (tokens.length > 0) where.push(arrayContains("tokens", tokens[0]));
    }
    const limit = Math.min(100, Math.max(1, Number(args.limit) || 25));
    let rows;
    try {
      rows = await runQuery<Record<string, unknown>>(c.env, { from: [{ collectionId: "prospects" }], where: where.length === 1 ? where[0] : { compositeFilter: { op: "AND", filters: where } }, limit });
    } catch {
      rows = await runQuery<Record<string, unknown>>(c.env, { from: [{ collectionId: "prospects" }], where: eq("active", true), limit });
    }
    const map = new Map<string, Record<string, unknown>>();
    for (const r of rows) {
      const d = r.data;
      const key = str(d.domain).toLowerCase() || str(d.company).toLowerCase();
      if (!key) continue;
      const existing = map.get(key);
      if (existing) {
        existing.prospects = Number(existing.prospects || 0) + 1;
      } else {
        map.set(key, {
          company: str(d.company),
          domain: str(d.domain),
          industry: str(d.industry),
          companySize: str(d.companySize),
          city: str(d.city),
          country: str(d.country),
          prospects: 1,
        });
      }
    }
    return { companies: [...map.values()], source: "vbase_public_prospect_fields", creditSpend: false };
  }

  if (name === "search_crm") {
    requirePermission(caller, "crm.read");
    const entity = str(args.entity);
    const entities = entity ? [entity] : ["contacts", "companies", "leads", "opportunities", "tasks"];
    const allowed = ["contacts", "companies", "leads", "opportunities", "tasks"];
    const limit = Math.min(20, Math.max(1, Number(args.limit) || 10));
    const q = str(args.query, 100);
    const tokens = tokenize(q).sort((a, b) => b.length - a.length);
    const results: Record<string, Array<Record<string, unknown>>> = {};
    for (const ent of entities) {
      if (!allowed.includes(ent)) continue;
      let rows: Array<Record<string, unknown> & { id: string }> = [];
      if (tokens.length > 0) {
        try {
          const raw = await runQuery<Record<string, unknown>>(c.env, {
            from: [{ collectionId: ent }],
            where: arrayContains("tokens", tokens[0]),
            limit: limit * 2,
          }, `orgs/${caller.orgId}`);
          rows = raw.map((r) => ({ ...r.data, id: r.id }));
        } catch {
          rows = [];
        }
      } else {
        const list = await listCollection(c.env, `orgs/${caller.orgId}/${ent}`, limit);
        rows = list.docs.map((d) => ({ ...d.data, id: d.name.split("/").pop() || "" }));
      }
      results[ent] = rows.slice(0, limit).map((r) => sanitizeCrm(caller, ent, r));
    }
    return { query: q, results, masked: !caller.apiKeyScopes?.includes("crm.pii") };
  }

  if (name === "create_crm_task") {
    requirePermission(caller, "crm.write");
    const title = str(args.title, 200);
    if (!title) throw new ApiError(400, "TITLE_REQUIRED", "Task title is required.");
    const id = randomId("tsk");
    const now = nowIso();
    const dueDate = str(args.dueDate, 40);
    const requestedPriority = str(args.priority);
    const priority = ["low", "normal", "high", "urgent"].includes(requestedPriority) ? requestedPriority : "normal";
    const relatedName = str(args.relatedName, 160);
    const notes = str(args.notes, 2000);
    const doc = {
      title,
      dueDate,
      priority,
      status: "open",
      relatedType: "lead",
      relatedName,
      notes,
      tags: ["mcp"],
      tokens: tokenize(title, relatedName, notes, priority),
      createdBy: caller.uid,
      createdByName: caller.user.name || caller.email,
      createdAt: now,
      updatedAt: now,
    };
    await commit(c.env, [createWrite(c.env, `orgs/${caller.orgId}/tasks/${id}`, doc)]);
    await writeAudit(c.env, caller.orgId, caller, "mcp.task_created", id, { title });
    return { ok: true, id, task: { ...doc, id } };
  }

  if (name === "summarize_sales_activity") {
    requirePermission(caller, "crm.read");
    const [leads, opportunities, tasks, activities] = await Promise.all([
      collectCollection(c.env, `orgs/${caller.orgId}/leads`, 500),
      collectCollection(c.env, `orgs/${caller.orgId}/opportunities`, 500),
      collectCollection(c.env, `orgs/${caller.orgId}/tasks`, 500),
      collectCollection(c.env, `orgs/${caller.orgId}/activities`, 500),
    ]);
    const today = nowIso().slice(0, 10);
    let openValue = 0;
    let wonValue = 0;
    let openDeals = 0;
    for (const d of opportunities) {
      const stage = String(d.stage || "");
      const value = Number(d.value || 0);
      if (stage === "Won") wonValue += value;
      else if (stage !== "Lost") {
        openDeals += 1;
        openValue += value;
      }
    }
    const openTasks = tasks.filter((t) => String(t.status || "open") === "open");
    return {
      generatedAt: nowIso(),
      leads: leads.length,
      leadsByStatus: leads.reduce<Record<string, number>>((acc, l) => {
        const s = String(l.status || "New");
        acc[s] = (acc[s] || 0) + 1;
        return acc;
      }, {}),
      deals: { open: openDeals, openValue, wonValue, total: opportunities.length },
      tasks: { open: openTasks.length, overdue: openTasks.filter((t) => t.dueDate && String(t.dueDate) < today).length, total: tasks.length },
      activities: activities.length,
      source: "workspace_crm",
    };
  }

  if (name === "verify_email") {
    requirePermission(caller, "prospect.search");
    const email = str(args.email, 254);
    if (!email) throw new ApiError(400, "EMAIL_REQUIRED", "Email is required.");
    const result = await verifyEmailAddress(email);
    return { result, mailboxVerified: false, provider: "format_and_dns_only" };
  }

  if (name === "verify_phone") {
    requirePermission(caller, "prospect.search");
    const phone = str(args.phone, 40);
    if (!phone) throw new ApiError(400, "PHONE_REQUIRED", "Phone is required.");
    return { result: validatePhoneFormat(phone), activityVerified: false, provider: "format_only" };
  }

  if (name === "enrich_preview") {
    requirePermission(caller, "crm.read");
    const rawRows = Array.isArray(args.rows) ? (args.rows as Array<Record<string, unknown>>).slice(0, 50) : [];
    if (rawRows.length === 0) throw new ApiError(400, "ROWS_REQUIRED", "Provide at least one row.");
    const headers: string[] = [];
    for (const row of rawRows) for (const k of Object.keys(row)) if (!headers.includes(k)) headers.push(k);
    const mapping = guessMapping(headers);
    const records = normalizeRows(rawRows, mapping);
    const selected = (Array.isArray(args.selectedFields) ? (args.selectedFields as unknown[]).map(String) : ENRICH_FIELDS).filter((f): f is EnrichField => (ENRICH_FIELDS as string[]).includes(f));
    const seen = new Set<string>();
    let estimate = 0;
    let valid = 0;
    for (const record of records) {
      const keys = recordDuplicateKeys(record);
      const dup = keys.some((k) => seen.has(k));
      keys.forEach((k) => seen.add(k));
      if (!validateInput(record).valid || dup) continue;
      valid += 1;
      for (const f of selected) if (!targetPresent(record, f)) estimate += caller.unlimitedCredits ? 0 : enrichPriceFor(config, f);
    }
    return {
      total: records.length,
      valid,
      mapping,
      fields: selected.map((f) => ({ key: f, label: ENRICH_FIELD_LABELS[f], price: enrichPriceFor(config, f) })),
      estimatedCredits: estimate,
      creditSpend: false,
      requiresConfirmation: true,
      note: "Preview only. No credits were spent. Confirm the job in CRM Enrich to run it.",
      providers: { enrichmentProvider: "internal_only" },
    };
  }

  throw new ApiError(404, "UNKNOWN_TOOL", `Unknown tool: ${name}`);
}

interface RpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: unknown;
}

app.post("/mcp", async (c) => {
  const raw = (await c.req.json().catch(() => null)) as RpcRequest | RpcRequest[] | null;
  if (!raw) return c.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, 400);
  const batch = Array.isArray(raw);
  const requests = batch ? raw : [raw];
  const responses: Array<Record<string, unknown>> = [];
  for (const req of requests) {
    const id = req.id ?? null;
    try {
      if (req.method === "initialize") {
        responses.push({
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion: "2024-11-05",
            capabilities: { tools: {} },
            serverInfo: { name: "v-base", version: "1.0.0" },
          },
        });
      } else if (req.method === "notifications/initialized") {
        responses.push({ jsonrpc: "2.0", id, result: {} });
      } else if (req.method === "tools/list") {
        responses.push({ jsonrpc: "2.0", id, result: { tools: TOOLS } });
      } else if (req.method === "tools/call") {
        const params = (req.params || {}) as { name?: string; arguments?: Record<string, unknown> };
        const name = String(params.name || "");
        const result = await callTool(c, name, argsOf(params));
        responses.push({
          jsonrpc: "2.0",
          id,
          result: { content: [{ type: "text", text: JSON.stringify(result) }], isError: false },
        });
      } else if (req.method === "ping") {
        responses.push({ jsonrpc: "2.0", id, result: {} });
      } else {
        responses.push({ jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${String(req.method || "")}` } });
      }
    } catch (err) {
      const message = err instanceof ApiError ? err.message : err instanceof Error ? err.message : "Tool call failed.";
      const code = err instanceof ApiError ? err.code : "TOOL_ERROR";
      responses.push({
        jsonrpc: "2.0",
        id,
        result: { content: [{ type: "text", text: JSON.stringify({ error: code, message }) }], isError: true },
      });
    }
  }
  return c.json(batch ? responses : responses[0]);
});

app.get("/mcp", (c) => {
  return c.json({
    name: "V-Base MCP Server",
    transport: "HTTP JSON-RPC (POST /api/v1/mcp)",
    auth: "Bearer API key (vb_live_…) or Firebase ID token",
    methods: ["initialize", "tools/list", "tools/call", "ping"],
    tools: TOOLS.map((t) => t.name),
    creditSpend: false,
    note: "Tools use the same workspace isolation, masking and audit logging as the app. Enrichment previews never spend credits.",
  });
});

export default app;
