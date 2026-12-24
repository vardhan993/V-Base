import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../lib/types";
import { ApiError, nowIso, randomId } from "../lib/http";
import { commit, createWrite, getDoc, listCollection, updateWrite } from "../lib/firebase";
import { withId } from "../lib/firebase";
import { requireOrg } from "../lib/auth";
import { bumpStats, createNotification, rateLimit, requireModule, writeAudit } from "../lib/access";
import { getConfig } from "../lib/config";

const app = new Hono<AppEnv>();

export const TICKET_CATEGORIES = [
  "Login and account access",
  "Credits and unlocks",
  "Prospect data",
  "Imports and exports",
  "CRM functionality",
  "Billing and payments",
  "Technical issues",
  "Feature requests",
] as const;
export const TICKET_PRIORITIES = ["low", "normal", "high", "urgent"] as const;
export const TICKET_STATUSES = ["Open", "In Progress", "Waiting for Customer", "Resolved", "Closed"] as const;

const TicketSchema = z.object({
  subject: z.string().trim().min(3).max(160),
  category: z.enum(TICKET_CATEGORIES),
  priority: z.enum(TICKET_PRIORITIES).optional().default("normal"),
  message: z.string().trim().min(10).max(5000),
  relatedModule: z.string().trim().max(40).optional().default(""),
});

app.post("/support/tickets", async (c) => {
  const caller = await requireOrg(c);
  await requireModule(c.env, "support");
  rateLimit(`ticket:${caller.orgId}`, 10, 3600_000);
  const body = TicketSchema.parse(await c.req.json().catch(() => ({})));
  const id = randomId("tkt");
  const mid = randomId("msg");
  const now = nowIso();
  const ticket: Record<string, unknown> = {
    id,
    orgId: caller.orgId,
    orgName: caller.org.name,
    createdBy: caller.uid,
    createdByEmail: caller.email,
    subject: body.subject,
    category: body.category,
    priority: body.priority,
    status: "Open",
    relatedModule: body.relatedModule,
    resolution: "",
    createdAt: now,
    updatedAt: now,
    lastReplyBy: "customer",
    lastReplyAt: now,
  };
  await commit(c.env, [
    createWrite(c.env, `orgs/${caller.orgId}/support_tickets/${id}`, ticket),
    createWrite(c.env, `orgs/${caller.orgId}/support_tickets/${id}/messages/${mid}`, {
      authorType: "customer",
      authorId: caller.uid,
      authorName: caller.user.name,
      authorEmail: caller.email,
      body: body.message,
      createdAt: now,
    }),
    createWrite(c.env, `support_tickets/${id}`, ticket),
  ]);
  await writeAudit(c.env, caller.orgId, caller, "support.ticket_created", id, { category: body.category, priority: body.priority });
  await bumpStats(c.env, { tickets: 1 });
  return c.json({ ok: true, id }, 201);
});

app.get("/support/tickets", async (c) => {
  const caller = await requireOrg(c);
  const list = await listCollection(c.env, `orgs/${caller.orgId}/support_tickets`, 100);
  return c.json({
    tickets: list.docs
      .map((d) => (withId(d)))
      .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt))),
  });
});

app.get("/support/tickets/:id", async (c) => {
  const caller = await requireOrg(c);
  const id = c.req.param("id");
  const ticket = await getDoc(c.env, `orgs/${caller.orgId}/support_tickets/${id}`);
  if (!ticket) throw new ApiError(404, "NOT_FOUND", "Ticket not found.");
  const messages = await listCollection(c.env, `orgs/${caller.orgId}/support_tickets/${id}/messages`, 200);
  const config = await getConfig(c.env);
  return c.json({
    ticket: { ...ticket.data, id },
    messages: messages.docs.map((d) => (withId(d))).sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt))),
    supportEmail: config.supportEmail,
  });
});

app.post("/support/tickets/:id/messages", async (c) => {
  const caller = await requireOrg(c);
  const id = c.req.param("id");
  const ticket = await getDoc(c.env, `orgs/${caller.orgId}/support_tickets/${id}`);
  if (!ticket) throw new ApiError(404, "NOT_FOUND", "Ticket not found.");
  if (ticket.data.status === "Closed") throw new ApiError(409, "TICKET_CLOSED", "This ticket is closed. Open a new ticket for further help.");
  const body = z.object({ body: z.string().trim().min(1).max(5000) }).parse(await c.req.json().catch(() => ({})));
  const now = nowIso();
  const mid = randomId("msg");
  const nextStatus = ticket.data.status === "Waiting for Customer" || ticket.data.status === "Resolved" ? "In Progress" : ticket.data.status;
  const updates = { status: nextStatus, updatedAt: now, lastReplyBy: "customer", lastReplyAt: now };
  await commit(c.env, [
    createWrite(c.env, `orgs/${caller.orgId}/support_tickets/${id}/messages/${mid}`, {
      authorType: "customer",
      authorId: caller.uid,
      authorName: caller.user.name,
      authorEmail: caller.email,
      body: body.body,
      createdAt: now,
    }),
    updateWrite(c.env, `orgs/${caller.orgId}/support_tickets/${id}`, updates),
    updateWrite(c.env, `support_tickets/${id}`, { ...updates, orgId: caller.orgId, orgName: caller.org.name, subject: ticket.data.subject, category: ticket.data.category, priority: ticket.data.priority }),
  ]);
  return c.json({ ok: true });
});

void createNotification;

export default app;
