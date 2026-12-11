import { chromium } from "playwright";
import fs from "node:fs";
const root = new URL("../..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1").replace(/\/$/, "");
const creds = Object.fromEntries(fs.readFileSync(`${root}/.local-secrets/operator_account.txt`, "utf8").split(/\r?\n/).filter(l=>l.includes("=")).map(l=>[l.slice(0,l.indexOf("=")),l.slice(l.indexOf("=")+1)]));
const SITE = "https://site-fafe76a2e2c045879621f2a17e8f3493.freebuff.page";
const browser = await chromium.launch({ channel: "chrome" });
const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
const page = await context.newPage();
await page.goto(`${SITE}/#/login`, { waitUntil: "networkidle" });
await page.fill('input[type="email"], input[autocomplete="username"], input[name="email"]', creds.operator_email);
await page.fill('input[type="password"]', creds.operator_password);
await page.click('button[type="submit"], button:has-text("Sign in")');
await page.waitForURL(/#\/dashboard/, { timeout: 60000 });
const token = (await context.cookies()).find((c) => c.name === "vbase_csrf")?.value ?? "";
const created = await page.request.post(`${SITE}/api/v1/leads`, {
  data: { full_name: "Pandiya Kumar Rajamony", email: "pandiya.rajamony@codincity.com", company_name: "CodinCity Technologies Private Limited", lifecycle_stage: "New", lead_status: "New", priority: "Medium" },
  headers: { "X-CSRF-Token": token, Origin: SITE },
});
console.log("create status:", created.status());
const lead = await created.json();
console.log("lead id:", lead.id);
await page.goto(`${SITE}/#/leads`, { waitUntil: "networkidle" });
await page.waitForTimeout(4000);
const facts = await page.evaluate(() => {
  const table = document.querySelector("table");
  return {
    page: { w: innerWidth, scrollW: document.documentElement.scrollWidth },
    tableWidth: Math.round(table.getBoundingClientRect().width),
    hasFluid: table.classList.contains("vbase-table-fluid"),
    headers: [...table.querySelectorAll("thead th")].filter(h=>getComputedStyle(h).display!=="none").map(h=>h.innerText.trim()).filter(Boolean),
  };
});
console.log("facts:", JSON.stringify(facts));
await page.screenshot({ path: `${root}/tmp/live-mobile-leads.png` });
const removed = await page.request.delete(`${SITE}/api/v1/leads/${lead.id}`, { headers: { "X-CSRF-Token": token, Origin: SITE } });
console.log("delete status:", removed.status());
await browser.close();
process.exit(facts.page.scrollW === facts.page.w && facts.tableWidth <= facts.page.w ? 0 : 1);
