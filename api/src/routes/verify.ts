import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../lib/types";
import { requireOrg } from "../lib/auth";
import { rateLimit, requirePermission } from "../lib/access";
import { verifyEmailAddress, validatePhoneFormat } from "../lib/verify";

const app = new Hono<AppEnv>();

app.post("/verify/email", async (c) => {
  const caller = await requireOrg(c);
  requirePermission(caller, "prospect.search");
  rateLimit(`verify-email:${caller.uid}`, 30, 60_000);
  const body = z.object({ email: z.string().trim().min(3).max(254) }).parse(await c.req.json().catch(() => ({})));
  const result = await verifyEmailAddress(body.email);
  return c.json({ result, provider: "format_and_dns_only", mailboxVerified: false });
});

app.post("/verify/phone", async (c) => {
  const caller = await requireOrg(c);
  requirePermission(caller, "prospect.search");
  rateLimit(`verify-phone:${caller.uid}`, 60, 60_000);
  const body = z.object({ phone: z.string().trim().min(4).max(40) }).parse(await c.req.json().catch(() => ({})));
  const result = validatePhoneFormat(body.phone);
  return c.json({ result, provider: "format_only", activityVerified: false });
});

export default app;
