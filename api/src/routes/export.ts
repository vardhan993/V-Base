import { Hono } from "hono";
import type { AppEnv } from "../lib/types";
import { ApiError, nowIso } from "../lib/http";
import { getDoc, listCollection, type ListResult } from "../lib/firebase";
import { requireOrg } from "../lib/auth";
import { checkAndCountUsage, requireModule, requirePermission, writeAudit } from "../lib/access";
import { getConfig } from "../lib/config";
import { contactFromPrivate } from "../lib/prospects";

const app = new Hono<AppEnv>();

const CRM_TYPES = ["contacts", "companies", "leads", "opportunities", "tasks", "activities", "products", "quotes", "campaigns", "sequences"] as const;
type CrmType = (typeof CRM_TYPES)[number];
type ExportType = CrmType | "unlocked" | "credit_ledger" | "all";

const MAX_ROWS = 5000;
const INTERNAL_FIELDS = new Set(["tokens", "emailLower", "phoneKey", "domainLower", "nameLower"]);

async function collectAll(env: AppEnv["Bindings"], path: string, max = MAX_ROWS, orderBy?: string): Promise<Array<Record<string, unknown>>> {
  const out: Array<Record<string, unknown>> = [];
  let token: string | undefined;
  for (let i = 0; i < 60 && out.length < max; i++) {
    const res: ListResult = await listCollection(env, path, 100, token, orderBy);
    for (const doc of res.docs) {
      const row: Record<string, unknown> = { id: doc.name.split("/").pop() };
      for (const [k, v] of Object.entries(doc.data)) {
        if (!INTERNAL_FIELDS.has(k)) row[k] = v;
      }
      out.push(row);
      if (out.length >= max) break;
    }
    if (!res.nextPageToken || res.docs.length < 100) break;
    token = res.nextPageToken;
  }
  return out;
}

function csvEscape(value: unknown): string {
  if (value === null || value === undefined) return "";
  const s = typeof value === "object" ? JSON.stringify(value) : String(value);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(rows: Array<Record<string, unknown>>): string {
  const headers = new Set<string>();
  for (const row of rows) for (const k of Object.keys(row)) headers.add(k);
  const cols = [...headers];
  const lines = [cols.map(csvEscape).join(",")];
  for (const row of rows) lines.push(cols.map((c) => csvEscape(row[c])).join(","));
  return `\uFEFF${lines.join("\r\n")}\r\n`;
}

function safeName(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "workspace";
}

app.get("/export", async (c) => {
  const caller = await requireOrg(c);
  requirePermission(caller, "prospect.export");
  const config = await getConfig(c.env);
  if (!caller.unlimitedCredits && (!caller.org.exportAllowed || config.modules.exports === false)) {
    throw new ApiError(403, "EXPORT_NOT_ALLOWED", "Exports are not included in your current plan. Upgrade to enable exports.");
  }
  const url = new URL(c.req.url);
  const type = (url.searchParams.get("type") || "all") as ExportType;
  const format = (url.searchParams.get("format") || (type === "all" ? "json" : "csv")).toLowerCase();

  const validTypes: ExportType[] = [...CRM_TYPES, "unlocked", "credit_ledger", "all"];
  if (!validTypes.includes(type)) throw new ApiError(400, "INVALID_TYPE", "Unknown export type.");
  if (format !== "csv" && format !== "json") throw new ApiError(400, "INVALID_FORMAT", "Format must be csv or json.");
  if (type === "all" && format === "csv") throw new ApiError(400, "FORMAT_NOT_SUPPORTED", "Full-workspace backup must be JSON. Export one record type for CSV.");
  if (type === "credit_ledger") {
    if (caller.role !== "owner" && caller.role !== "admin" && !caller.supportAccess) {
      throw new ApiError(403, "FORBIDDEN", "Only workspace owners and administrators can export the credit ledger.");
    }
    requirePermission(caller, "credits.view");
  }
  await checkAndCountUsage(c.env, caller.org, "exports", config.exportLimitPerDay, caller.unlimitedCredits);

  const manifest = {
    app: "V-Base",
    kind: "workspace-backup",
    organization: { id: caller.orgId, name: caller.org.name },
    exportedBy: { uid: caller.uid, email: caller.email },
    exportedAt: nowIso(),
    type,
    format,
    recordCounts: {} as Record<string, number>,
    note: "Store this file securely. It can contain unlocked contact details. Restore with the Import Center preview first.",
  };

  let records: Record<string, Array<Record<string, unknown>>> = {};
  const parent = `orgs/${caller.orgId}`;

  const loadUnlocked = async () => {
    const unlocks = await collectAll(c.env, `${parent}/unlocks`, MAX_ROWS);
    const rows: Array<Record<string, unknown>> = [];
    for (const u of unlocks) {
      const pid = String(u.prospectId || u.id || "");
      if (!pid) continue;
      const priv = await getDoc(c.env, `prospect_private/${pid}`);
      if (!priv) continue;
      const contact = contactFromPrivate(priv.data);
      rows.push({
        ...contact,
        unlockedAt: u.unlockedAt,
        creditsCharged: u.credits,
        unlockedByEmail: u.userEmail || "",
        ledgerId: u.ledgerId || "",
      });
    }
    return rows;
  };

  if (type === "all") {
    for (const t of CRM_TYPES) records[t] = await collectAll(c.env, `${parent}/${t}`, MAX_ROWS);
    records.unlocked = await loadUnlocked();
    if (caller.role === "owner" || caller.role === "admin") records.credit_ledger = await collectAll(c.env, `${parent}/credit_ledger`, MAX_ROWS);
    for (const [k, v] of Object.entries(records)) manifest.recordCounts[k] = v.length;
    await writeAudit(c.env, caller.orgId, caller, "workspace.exported", "", manifest.recordCounts);
    return c.json({ manifest, records });
  }

  let rows: Array<Record<string, unknown>>;
  if (type === "unlocked") rows = await loadUnlocked();
  else if (type === "credit_ledger") rows = await collectAll(c.env, `${parent}/credit_ledger`, MAX_ROWS, "createdAt asc");
  else rows = await collectAll(c.env, `${parent}/${type}`, MAX_ROWS);
  manifest.recordCounts[type] = rows.length;
  await writeAudit(c.env, caller.orgId, caller, "workspace.exported", type, { count: rows.length, format });

  const filename = `vbase-${safeName(caller.org.name)}-${type}-${new Date().toISOString().slice(0, 10)}.${format}`;
  if (format === "csv") {
    return new Response(toCsv(rows), {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Cache-Control": "no-store",
      },
    });
  }
  return new Response(JSON.stringify({ manifest, records: { [type]: rows } }, null, 2), {
    status: 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "no-store",
    },
  });
});

void requireModule;

export default app;
