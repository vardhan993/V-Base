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
// get a pipeline
const pipes = await page.request.get(`${SITE}/api/v1/pipelines`, { headers: { "X-CSRF-Token": token, Origin: SITE } });
const pdata = await pipes.json();
const pipelineId = (pdata.items || pdata || [])[0]?.id;
console.log("pipelineId:", pipelineId);
const created = await page.request.post(`${SITE}/api/v1/opportunities`, {
  data: { name: "Enterprise rollout for Northwind Recruiting and Executive Search Partners", amount: 12000, currency: "INR", pipeline_id: pipelineId, account_id: null },
  headers: { "X-CSRF-Token": token, Origin: SITE },
});
console.log("create status:", created.status());
const deal = await created.json().catch(()=>({}));
console.log("deal:", JSON.stringify(deal).slice(0,200));
await page.goto(`${SITE}/#/crm/opportunities`, { waitUntil: "networkidle" });
await page.waitForTimeout(4000);
// switch to table view
const toggle = page.locator("button").filter({ hasText: /table/i });
console.log("table toggles:", await toggle.count());
if (await toggle.count()) await toggle.first().click();
await page.waitForTimeout(2500);
const facts = await page.evaluate(() => {
  const table = document.querySelector("table");
  if (!table) return { noTable: true };
  return {
    page: { w: innerWidth, scrollW: document.documentElement.scrollWidth },
    tableWidth: Math.round(table.getBoundingClientRect().width),
    hasFluid: table.classList.contains("vbase-table-fluid"),
    headers: [...table.querySelectorAll("thead th")].filter(h=>getComputedStyle(h).display!=="none").map(h=>h.innerText.trim()).filter(Boolean),
  };
});
console.log("facts:", JSON.stringify(facts));
await page.screenshot({ path: `${root}/tmp/live-mobile-deals.png` });
if (deal.id) {
  const removed = await page.request.delete(`${SITE}/api/v1/opportunities/${deal.id}`, { headers: { "X-CSRF-Token": token, Origin: SITE } });
  console.log("delete status:", removed.status());
}
await browser.close();
process.exit(facts.noTable || facts.page.scrollW !== facts.page.w || facts.tableWidth > facts.page.w ? 1 : 0);
