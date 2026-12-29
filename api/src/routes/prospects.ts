import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv, Caller } from "../lib/types";
import { ApiError, nowIso, randomId } from "../lib/http";
import {
  commit,
  createWrite,
  docName,
  FsError,
  getDoc,
  listCollection,
  runCount,
  runQuery,
  type StructuredQuery,
} from "../lib/firebase";
import { withId, idOf } from "../lib/firebase";
import { requireOrg } from "../lib/auth";
import { checkAndCountUsage, rateLimit, requireModule, requirePermission, writeAudit } from "../lib/access";
import { CONTACT_FIELDS, getConfig } from "../lib/config";
import { tokenize } from "../lib/mask";
import { availableFieldsOf, contactFromPrivate, projectPublicProspect, unlockedFieldsOf, type ContactField } from "../lib/prospects";
import { assertIdempotencyKey, unlockProspect, unlockProspectFields } from "../lib/credits";
import { dispatchWebhookEvent } from "../lib/webhooks";

const app = new Hono<AppEnv>();

const eq = (fieldPath: string, value: unknown) => ({
  fieldFilter: { field: { fieldPath }, op: "EQUAL", value: toValue(value) },
});

const arrayContains = (fieldPath: string, value: unknown) => ({
  fieldFilter: { field: { fieldPath }, op: "ARRAY_CONTAINS", value: toValue(value) },
});

function toValue(value: unknown) {
  if (typeof value === "boolean") return { booleanValue: value };
  if (typeof value === "number") return Number.isInteger(value) ? { integerValue: String(value) } : { doubleValue: value };
  return { stringValue: String(value) };
}

function parseBool(v: string | undefined): boolean | undefined {
  if (v === undefined || v === "") return undefined;
  if (v === "true" || v === "1") return true;
  if (v === "false" || v === "0") return false;
  return undefined;
}

const SORTS: Record<string, { field: string; dir: "ASCENDING" | "DESCENDING" }> = {
  completeness: { field: "completeness", dir: "DESCENDING" },
  company: { field: "company", dir: "ASCENDING" },
  title: { field: "title", dir: "ASCENDING" },
  country: { field: "country", dir: "ASCENDING" },
  updated: { field: "updatedAt", dir: "DESCENDING" },
};

function arrayContainsAny(fieldPath: string, values: string[]) {
  return {
    fieldFilter: {
      field: { fieldPath },
      op: "ARRAY_CONTAINS_ANY",
      value: { arrayValue: { values: values.map((v) => ({ stringValue: v })) } },
    },
  };
}

function searchQuery(params: URLSearchParams, maxPageSize: number) {
  const where: unknown[] = [eq("active", true)];
  const q = (params.get("q") || "").trim().toLowerCase().slice(0, 100);
  const tokensAny = (params.get("tokensAny") || "")
    .split(",")
    .map((t) => t.trim().toLowerCase())
    .filter((t) => t.length >= 2)
    .slice(0, 10);
  if (tokensAny.length > 0) {
    where.push(arrayContainsAny("tokens", tokensAny));
  } else if (q) {
    const tokens = tokenize(q).sort((a, b) => b.length - a.length);
    if (tokens.length > 0) where.push(arrayContains("tokens", tokens[0]));
  }
  const fields: Array<[string, string | null]> = [
    ["industry", params.get("industry")],
    ["country", params.get("country")],
    ["state", params.get("state")],
    ["city", params.get("city")],
    ["company", params.get("company")],
    ["domain", params.get("domain")],
    ["seniority", params.get("seniority")],
    ["department", params.get("department")],
    ["source", params.get("source")],
    ["verificationStatus", params.get("verification")],
    ["category", params.get("category")],
  ];
  for (const [field, value] of fields) {
    if (value && value.trim()) where.push(eq(field, value.trim()));
  }
  const tag = params.get("tag");
  if (tag && tag.trim()) where.push(eq("tags", tag.trim()));
  for (const flag of ["hasEmail", "hasPhone", "hasLinkedIn"]) {
    const b = parseBool(params.get(flag) || undefined);
    if (b !== undefined) where.push(eq(flag, b));
  }
  const minCompleteness = Number(params.get("minCompleteness") || 0);
  if (Number.isFinite(minCompleteness) && minCompleteness > 0) {
    where.push({
      fieldFilter: { field: { fieldPath: "completeness" }, op: "GREATER_THAN_OR_EQUAL", value: { integerValue: String(Math.min(100, Math.round(minCompleteness))) } },
    });
  }
  const sortKey = params.get("sort") || "completeness";
  const sort = SORTS[sortKey] || SORTS.completeness;
  const pageSize = Math.min(maxPageSize, Math.max(1, Number(params.get("pageSize") || 12)));
  const page = Math.max(1, Math.min(200, Number(params.get("page") || 1)));
  const compositeWhere = where.length === 1 ? where[0] : { compositeFilter: { op: "AND", filters: where } };
  return { where: compositeWhere, sort, page, pageSize, q };
}

// ---------------------------------------------------------------------------
// Search (masked results only)
// ---------------------------------------------------------------------------

app.get("/prospects", async (c) => {
  const caller = await requireOrg(c);
  requirePermission(caller, "prospect.search");
  await requireModule(c.env, "prospects");
  rateLimit(`search:${caller.uid}`, 60, 60_000);
  const config = await getConfig(c.env);
  const { where, sort, page, pageSize } = searchQuery(new URL(c.req.url).searchParams, config.maxPageSize || 50);
  await checkAndCountUsage(c.env, caller.org, "searches", config.searchLimitPerDay, caller.unlimitedCredits);

  const baseQuery: StructuredQuery = {
    from: [{ collectionId: "prospects" }],
    where,
    limit: pageSize,
    offset: (page - 1) * pageSize,
  };
  const ordered: StructuredQuery = {
    ...baseQuery,
    orderBy: [{ field: { fieldPath: sort.field }, direction: sort.dir }],
  };
  let rows;
  try {
    rows = await runQuery(c.env, ordered);
  } catch (err) {
    if (err instanceof FsError && (err.code === "FAILED_PRECONDITION" || err.status === 400)) {
      // Missing composite index: fall back to name-ordered page rather than failing.
      rows = await runQuery(c.env, baseQuery);
    } else {
      throw err;
    }
  }
  let total = 0;
  try {
    total = await runCount(c.env, { from: [{ collectionId: "prospects" }], where });
  } catch {
    total = rows.length;
  }
  const prospects = rows.map((r) => projectPublicProspect(r.id, r.data as Record<string, unknown>, config));
  return c.json({
    prospects,
    page,
    pageSize,
    total,
    hasMore: (page - 1) * pageSize + prospects.length < total,
    unlockCost: config.unlockCost,
    fieldPrices: config.fieldPrices,
  });
});

app.get("/prospects/suggest", async (c) => {
  const caller = await requireOrg(c);
  requirePermission(caller, "prospect.search");
  const q = (c.req.query("q") || "").trim().toLowerCase();
  if (q.length < 2) return c.json({ suggestions: [] });
  const config = await getConfig(c.env);
  const tokens = tokenize(q).sort((a, b) => b.length - a.length);
  if (tokens.length === 0) return c.json({ suggestions: [] });
  let rows;
  try {
    rows = await runQuery(c.env, {
      from: [{ collectionId: "prospects" }],
      where: {
        compositeFilter: {
          op: "AND",
          filters: [
            eq("active", true),
            arrayContains("tokens", tokens[0]),
            {
              compositeFilter: {
                op: "OR",
                filters: [
                  { fieldFilter: { field: { fieldPath: "maskedName" }, op: "GREATER_THAN_OR_EQUAL", value: { stringValue: q } } },
                  { fieldFilter: { field: { fieldPath: "company" }, op: "GREATER_THAN_OR_EQUAL", value: { stringValue: q } } },
                ],
              },
            },
          ],
        },
      },
      limit: 6,
    });
  } catch {
    rows = await runQuery(c.env, {
      from: [{ collectionId: "prospects" }],
      where: { compositeFilter: { op: "AND", filters: [eq("active", true), arrayContains("tokens", tokens[0])] } },
      limit: 6,
    });
  }
  return c.json({
    suggestions: rows.map((r) => {
      const p = projectPublicProspect(r.id, r.data as Record<string, unknown>, config);
      return { id: p.id, label: `${p.maskedName} — ${p.title}${p.company ? ` at ${p.company}` : ""}`, company: p.company };
    }),
  });
});

// Saved searches
app.get("/prospects/saved-searches", async (c) => {
  const caller = await requireOrg(c);
  requirePermission(caller, "prospect.search");
  const list = await listCollection(c.env, `orgs/${caller.orgId}/saved_searches`, 50);
  return c.json({ savedSearches: list.docs.map((d) => (withId(d))) });
});

app.post("/prospects/saved-searches", async (c) => {
  const caller = await requireOrg(c);
  requirePermission(caller, "prospect.search");
  const body = z
    .object({ name: z.string().trim().min(1).max(80), params: z.string().max(1000) })
    .parse(await c.req.json().catch(() => ({})));
  const id = randomId("ss");
  await commit(c.env, [
    createWrite(c.env, `orgs/${caller.orgId}/saved_searches/${id}`, {
      name: body.name,
      params: body.params,
      createdBy: caller.uid,
      createdAt: nowIso(),
    }),
  ]);
  return c.json({ ok: true, id }, 201);
});

app.delete("/prospects/saved-searches/:id", async (c) => {
  const caller = await requireOrg(c);
  requirePermission(caller, "prospect.search");
  await commit(c.env, [{ delete: docName(c.env, `orgs/${caller.orgId}/saved_searches/${c.req.param("id")}`) }]);
  return c.json({ ok: true });
});

// ---------------------------------------------------------------------------
// Masked detail
// ---------------------------------------------------------------------------

app.get("/prospects/:id", async (c) => {
  const caller = await requireOrg(c);
  requirePermission(caller, "prospect.search");
  const id = c.req.param("id");
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) throw new ApiError(400, "INVALID_ID", "Invalid prospect ID.");
  const config = await getConfig(c.env);
  const pubDoc = await getDoc(c.env, `prospects/${id}`);
  if (!pubDoc || pubDoc.data.active === false) throw new ApiError(404, "NOT_FOUND", "Prospect not found.");
  const prospect = projectPublicProspect(id, pubDoc.data, config);
  const unlockDoc = await getDoc(c.env, `orgs/${caller.orgId}/unlocks/${id}`);
  const unlockedFields = unlockedFieldsOf(unlockDoc?.data);
  let contact = null;
  if (unlockDoc && (caller.role === "owner" || caller.role === "admin" || caller.role === "manager" || caller.role === "sales")) {
    const priv = await getDoc(c.env, `prospect_private/${id}`);
    if (priv) contact = contactFromPrivate(priv.data, unlockedFields);
  }
  return c.json({
    prospect,
    unlocked: Boolean(unlockDoc),
    unlockedFields,
    availableFields: availableFieldsOf(pubDoc.data),
    fieldPrices: config.fieldPrices,
    contact,
  });
});

// ---------------------------------------------------------------------------
// Unlock
// ---------------------------------------------------------------------------

app.post("/prospects/:id/unlock", async (c) => {
  const caller = await requireOrg(c);
  requirePermission(caller, "prospect.unlock");
  await requireModule(c.env, "prospects");
  const config = await getConfig(c.env);
  rateLimit(`unlock:${caller.uid}`, 30, 60_000);
  const id = c.req.param("id");
  const body = await c.req.json().catch(() => ({}));
  const key = assertIdempotencyKey(c.req.header("Idempotency-Key") || (body as Record<string, string>)?.idempotencyKey);
  await checkAndCountUsage(c.env, caller.org, "unlocks", config.unlockLimitPerDay, caller.unlimitedCredits);
  const outcome = await unlockProspect(c.env, caller, id, key);
  if (!outcome.alreadyUnlocked) {
    const prospect = outcome.prospect;
    await dispatchWebhookEvent(c, caller.orgId, "prospect.unlocked", {
      prospectId: id,
      maskedName: prospect.maskedName,
      company: prospect.company,
      title: prospect.title,
      industry: prospect.industry,
      city: prospect.city,
      country: prospect.country,
      creditsCharged: outcome.charged,
      unlockedFields: ["fullName", "email", "phone", "linkedin"],
      unlockedBy: { id: caller.uid, email: caller.email },
    });
    if (outcome.contact?.email) {
      await dispatchWebhookEvent(c, caller.orgId, "email.unlocked", {
        prospectId: id,
        maskedName: prospect.maskedName,
        company: prospect.company,
        email: outcome.contact.email,
        creditsCharged: outcome.charged,
        unlockedBy: { id: caller.uid, email: caller.email },
      });
    }
  }
  return c.json({
    ok: true,
    alreadyUnlocked: outcome.alreadyUnlocked,
    charged: outcome.charged,
    balance: outcome.balance,
    ledgerId: outcome.ledgerId,
    unlockCost: outcome.prospect.unlockCost,
    prospect: outcome.prospect,
    contact: outcome.contact,
  });
});

// Field-by-field unlock: charge only selected fields, one atomic transaction.
app.post("/prospects/:id/unlock-fields", async (c) => {
  const caller = await requireOrg(c);
  requirePermission(caller, "prospect.unlock");
  await requireModule(c.env, "prospects");
  const config = await getConfig(c.env);
  rateLimit(`unlock:${caller.uid}`, 30, 60_000);
  const id = c.req.param("id");
  const body = (await c.req.json().catch(() => ({}))) as { fields?: unknown; idempotencyKey?: string };
  const key = assertIdempotencyKey(c.req.header("Idempotency-Key") || body?.idempotencyKey);
  const fields = Array.isArray(body?.fields) ? (body.fields as string[]) : [];
  const freePlanSearch = await checkAndCountUsage(c.env, caller.org, "unlocks", config.unlockLimitPerDay, caller.unlimitedCredits);
  void freePlanSearch;
  const outcome = await unlockProspectFields(c.env, caller, id, fields, key);
  if (!outcome.alreadyUnlocked) {
    const prospect = outcome.prospect;
    await dispatchWebhookEvent(c, caller.orgId, "prospect.unlocked", {
      prospectId: id,
      maskedName: prospect.maskedName,
      company: prospect.company,
      title: prospect.title,
      industry: prospect.industry,
      city: prospect.city,
      country: prospect.country,
      creditsCharged: outcome.charged,
      unlockedFields: outcome.unlockedFields,
      newlyUnlockedFields: outcome.chargedFields,
      unlockedBy: { id: caller.uid, email: caller.email },
    });
    if (outcome.chargedFields.includes("email") && outcome.contact?.email) {
      await dispatchWebhookEvent(c, caller.orgId, "email.unlocked", {
        prospectId: id,
        maskedName: prospect.maskedName,
        company: prospect.company,
        email: outcome.contact.email,
        creditsCharged: outcome.charged,
        unlockedBy: { id: caller.uid, email: caller.email },
      });
    }
  }
  return c.json({
    ok: true,
    alreadyUnlocked: outcome.alreadyUnlocked,
    charged: outcome.charged,
    balance: outcome.balance,
    ledgerId: outcome.ledgerId,
    unlockCost: outcome.prospect.unlockCost,
    unlockedFields: outcome.unlockedFields,
    chargedFields: outcome.chargedFields,
    fieldPrices: outcome.fieldPrices,
    prospect: outcome.prospect,
    contact: outcome.contact,
  });
});

app.post("/prospects/bulk-unlock", async (c) => {
  const caller = await requireOrg(c);
  requirePermission(caller, "prospect.bulk");
  await requireModule(c.env, "prospects");
  const config = await getConfig(c.env);
  if (!caller.unlimitedCredits && (config.modules.bulkUnlock === false || !caller.org.bulkUnlockAllowed)) {
    throw new ApiError(403, "BULK_NOT_ALLOWED", "Bulk unlock is not included in your current plan.");
  }
  const body = z
    .object({
      ids: z.array(z.string().regex(/^[A-Za-z0-9_-]{1,128}$/)).min(1).max(config.bulkUnlockMax || 25),
      idempotencyKey: z.string().min(8).max(100),
    })
    .parse(await c.req.json().catch(() => ({})));
  rateLimit(`unlock:${caller.uid}`, 30, 60_000);
  const results: Array<Record<string, unknown>> = [];
  let balance = caller.org.creditBalance;
  for (const id of body.ids) {
    try {
      if (!caller.unlimitedCredits && caller.org.usage && caller.org.usage.unlocks >= config.unlockLimitPerDay) {
        throw new ApiError(429, "LIMIT_REACHED", "Daily unlock limit reached.");
      }
      const outcome = await unlockProspect(c.env, caller, id, `${body.idempotencyKey}:${id}`.slice(0, 128));
      balance = outcome.balance;
      if (!outcome.alreadyUnlocked) {
        const prospect = outcome.prospect;
        await dispatchWebhookEvent(c, caller.orgId, "prospect.unlocked", {
          prospectId: id,
          maskedName: prospect.maskedName,
          company: prospect.company,
          title: prospect.title,
          industry: prospect.industry,
          city: prospect.city,
          country: prospect.country,
          creditsCharged: outcome.charged,
          unlockedFields: ["fullName", "email", "phone", "linkedin"],
          unlockedBy: { id: caller.uid, email: caller.email },
        });
        if (outcome.contact?.email) {
          await dispatchWebhookEvent(c, caller.orgId, "email.unlocked", {
            prospectId: id,
            maskedName: prospect.maskedName,
            company: prospect.company,
            email: outcome.contact.email,
            creditsCharged: outcome.charged,
            unlockedBy: { id: caller.uid, email: caller.email },
          });
        }
      }
      results.push({
        id,
        ok: true,
        alreadyUnlocked: outcome.alreadyUnlocked,
        charged: outcome.charged,
        contact: outcome.contact,
        prospect: outcome.prospect,
      });
    } catch (err) {
      const e = err instanceof ApiError ? err : new ApiError(500, "ERROR", "Unlock failed.");
      results.push({ id, ok: false, code: e.code, message: e.message });
    }
  }
  await writeAudit(c.env, caller.orgId, caller, "prospect.bulk_unlocked", "", { count: results.length, requested: body.ids.length });
  return c.json({ results, balance });
});

void z;
void CONTACT_FIELDS;
void (null as unknown as ContactField);

// ---------------------------------------------------------------------------
// Unlocked prospects
// ---------------------------------------------------------------------------

function canSeeContact(caller: Caller): boolean {
  return caller.role === "owner" || caller.role === "admin" || caller.role === "manager" || caller.role === "sales";
}

app.get("/unlocked", async (c) => {
  const caller = await requireOrg(c);
  requirePermission(caller, "prospect.search");
  const config = await getConfig(c.env);
  const url = new URL(c.req.url);
  const q = (url.searchParams.get("q") || "").toLowerCase().trim();
  const page = Math.max(1, Number(url.searchParams.get("page") || 1));
  const pageSize = Math.min(50, Math.max(1, Number(url.searchParams.get("pageSize") || 12)));
  const list = await listCollection(c.env, `orgs/${caller.orgId}/unlocks`, 300);
  const unlocks = list.docs
    .map((d) => (Object.assign(withId(d), { prospectId: String(d.data.prospectId || idOf(d)) })))
    .sort((a, b) => String(b.unlockedAt).localeCompare(String(a.unlockedAt)));
  const showContact = canSeeContact(caller);
  const entries = [];
  for (const u of unlocks) {
    const pid = String(u.prospectId);
    const [pubDoc, privDoc] = await Promise.all([getDoc(c.env, `prospects/${pid}`), getDoc(c.env, `prospect_private/${pid}`)]);
    if (!pubDoc) continue;
    const prospect = projectPublicProspect(pid, pubDoc.data, config);
    const fields = unlockedFieldsOf(u);
    const contact = privDoc ? contactFromPrivate(privDoc.data, fields) : null;
    const hay = `${prospect.maskedName} ${prospect.company} ${prospect.title} ${contact?.fullName || ""} ${contact?.email || ""} ${prospect.city} ${prospect.country}`.toLowerCase();
    if (q && !hay.includes(q)) continue;
    entries.push({
      prospectId: pid,
      unlock: { unlockedAt: u.unlockedAt, credits: u.credits, userId: u.userId, userEmail: u.userEmail || "", ledgerId: u.ledgerId || "", fields },
      unlockedFields: fields,
      prospect,
      contact: showContact ? contact : null,
    });
    if (entries.length >= 400) break;
  }
  const start = (page - 1) * pageSize;
  return c.json({
    entries: entries.slice(start, start + pageSize),
    total: entries.length,
    page,
    pageSize,
    contactVisible: showContact,
  });
});

app.get("/unlocked/export", async (c) => {
  const caller = await requireOrg(c);
  requirePermission(caller, "prospect.export");
  const config = await getConfig(c.env);
  if (!caller.unlimitedCredits && (!caller.org.exportAllowed || config.modules.exports === false)) {
    throw new ApiError(403, "EXPORT_NOT_ALLOWED", "Exports are not included in your current plan.");
  }
  const list = await listCollection(c.env, `orgs/${caller.orgId}/unlocks`, 500);
  const rows: Array<Record<string, unknown>> = [];
  for (const d of list.docs) {
    const pid = String(d.data.prospectId || d.name.split("/").pop());
    const priv = await getDoc(c.env, `prospect_private/${pid}`);
    if (!priv) continue;
    const fields = unlockedFieldsOf(d.data);
    const contact = contactFromPrivate(priv.data, fields);
    rows.push({ ...contact, unlockedFields: fields, unlockedAt: d.data.unlockedAt, creditsCharged: d.data.credits, unlockedBy: d.data.userEmail || d.data.userId });
  }
  await writeAudit(c.env, caller.orgId, caller, "unlocked.exported", "", { count: rows.length });
  return c.json({ rows, exportedAt: nowIso() });
});

app.post("/unlocked/:id/add-to-crm", async (c) => {
  const caller = await requireOrg(c);
  requirePermission(caller, "crm.write");
  const pid = c.req.param("id");
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(pid)) throw new ApiError(400, "INVALID_ID", "Invalid prospect ID.");
  const unlockDoc = await getDoc(c.env, `orgs/${caller.orgId}/unlocks/${pid}`);
  if (!unlockDoc) throw new ApiError(403, "NOT_UNLOCKED", "Unlock this prospect before adding it to the CRM.");
  const priv = await getDoc(c.env, `prospect_private/${pid}`);
  if (!priv) throw new ApiError(404, "NOT_FOUND", "Prospect details are not available.");
  const unlockedFields = unlockedFieldsOf(unlockDoc.data);
  const contact = contactFromPrivate(priv.data, unlockedFields);
  const existing = await runQuery(
    c.env,
    {
      from: [{ collectionId: "contacts" }],
      where: { fieldFilter: { field: { fieldPath: "prospectId" }, op: "EQUAL", value: { stringValue: pid } } },
      limit: 1,
    },
    `orgs/${caller.orgId}`
  );
  if (existing.length > 0) {
    const { tokens: _t, ...safe } = existing[0].data as Record<string, unknown>;
    void _t;
    return c.json({ ok: true, contact: { ...safe, id: existing[0].id }, alreadyExists: true });
  }
  const id = randomId("con");
  const now = nowIso();
  const doc: Record<string, unknown> = {
    prospectId: pid,
    fullName: contact.fullName || "Unnamed prospect",
    email: contact.email,
    phone: contact.phone,
    linkedinUrl: contact.linkedinUrl,
    company: contact.company,
    title: contact.title,
    industry: contact.industry,
    city: contact.city,
    country: contact.country,
    notes: "",
    tags: [],
    ownerId: caller.uid,
    source: "V-Base unlock",
    leadStatus: "New",
    followUpDate: "",
    customFields: {},
    tokens: tokenize(contact.fullName, contact.email, contact.company, contact.title, contact.phone),
    createdAt: now,
    updatedAt: now,
  };
  await commit(c.env, [createWrite(c.env, `orgs/${caller.orgId}/contacts/${id}`, doc)]);
  await writeAudit(c.env, caller.orgId, caller, "crm.contact_added_from_unlock", id, { prospectId: pid });
  const { tokens: _t, ...safe } = doc;
  void _t;
  await dispatchWebhookEvent(c, caller.orgId, "contact.created", { recordId: id, collection: "contacts", source: "unlock", prospectId: pid, record: { ...safe, id } });
  return c.json({ ok: true, contact: { ...safe, id }, alreadyExists: false }, 201);
});

export default app;
