// Live check: Contacts, Leads and Deals tables wrap at 390px.
import { chromium } from "playwright";
import fs from "node:fs";

const root = new URL("../..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1").replace(/\/$/, "");
const creds = Object.fromEntries(
  fs
    .readFileSync(`${root}/.local-secrets/operator_account.txt`, "utf8")
    .split(/\r?\n/)
    .filter((l) => l.includes("="))
    .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
);
const SITE = "https://site-fafe76a2e2c045879621f2a17e8f3493.freebuff.page";
const results = [];
const check = (label, ok, detail = "") => {
  results.push({ label, ok });
  console.log(`${ok ? "PASS" : "FAIL"} ${label}${detail ? ` [${detail}]` : ""}`);
};

const browser = await chromium.launch({ channel: "chrome" });
const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
const page = await context.newPage();
await page.goto(`${SITE}/#/login`, { waitUntil: "networkidle" });
await page.fill('input[type="email"], input[autocomplete="username"], input[name="email"]', creds.operator_email);
await page.fill('input[type="password"]', creds.operator_password);
await page.click('button[type="submit"], button:has-text("Sign in")');
await page.waitForURL(/#\/dashboard/, { timeout: 60000 });

async function measure(route, nameSelector) {
  await page.goto(`${SITE}/#/${route}`, { waitUntil: "networkidle" });
  await page.waitForTimeout(3500);
  // Switch deals to table view if present.
  const tableBtn = page.locator('button:has-text("Table"), button[aria-label*="table" i], button:has(svg)').filter({ hasText: /table/i });
  if (await tableBtn.count()) await tableBtn.first().click().catch(() => {});
  await page.waitForTimeout(1500);
  const facts = await page.evaluate((sel) => {
    const table = document.querySelector("table");
    if (!table) return { noTable: true };
    const el = document.querySelector(sel);
    const style = el ? getComputedStyle(el) : null;
    const headers = [...table.querySelectorAll("thead th")]
      .filter((h) => getComputedStyle(h).display !== "none")
      .map((h) => h.innerText.trim())
      .filter(Boolean);
    return {
      page: { w: innerWidth, scrollW: document.documentElement.scrollWidth },
      tableWidth: Math.round(table.getBoundingClientRect().width),
      hasFluid: table.classList.contains("vbase-table-fluid"),
      headerCount: headers.length,
      headers,
      firstLineHeight: el ? Math.round(parseFloat(style.lineHeight) || 20) : 0,
      firstHeight: el ? Math.round(el.getBoundingClientRect().height) : 0,
      firstWhiteSpace: style ? style.whiteSpace : "",
      headerBarScroll: (() => {
        const h = document.querySelector("h1")?.parentElement?.parentElement;
        return h ? { w: Math.round(h.getBoundingClientRect().width), scroll: h.scrollWidth } : null;
      })(),
    };
  }, nameSelector);
  return facts;
}

const contactsFacts = await measure("contacts", "table tbody tr:first-child td:nth-child(3) a, table tbody tr:first-child td:nth-child(3) .truncate");
console.log("contacts:", JSON.stringify(contactsFacts));
check("contacts: no sideways scroll", contactsFacts.page.scrollW === contactsFacts.page.w, JSON.stringify(contactsFacts.page));
check("contacts: table fits", contactsFacts.tableWidth <= contactsFacts.page.w, `${contactsFacts.tableWidth}px`);
check("contacts: fluid class present", contactsFacts.hasFluid);
check("contacts: phone column count <= 5", contactsFacts.headerCount <= 5, String(contactsFacts.headerCount));
await page.screenshot({ path: `${root}/tmp/live-mobile-contacts.png` });

const leadsFacts = await measure("leads", "table tbody tr:first-child td:nth-child(2) a");
console.log("leads:", JSON.stringify(leadsFacts));
check("leads: no sideways scroll", leadsFacts.page.scrollW === leadsFacts.page.w, JSON.stringify(leadsFacts.page));
check("leads: table fits", leadsFacts.tableWidth <= leadsFacts.page.w, `${leadsFacts.tableWidth}px`);
check("leads: fluid class present", leadsFacts.hasFluid);
check("leads: phone column count <= 5", leadsFacts.headerCount <= 5, String(leadsFacts.headerCount));
await page.screenshot({ path: `${root}/tmp/live-mobile-leads.png` });

// Deals: switch to table view
await page.goto(`${SITE}/#/crm/opportunities`, { waitUntil: "networkidle" });
await page.waitForTimeout(3000);
const toggle = page.locator("button").filter({ hasText: /table/i });
if (await toggle.count()) await toggle.first().click();
await page.waitForTimeout(2000);
const dealsFacts = await page.evaluate(() => {
  const table = document.querySelector("table");
  if (!table) return { noTable: true };
  const headers = [...table.querySelectorAll("thead th")]
    .filter((h) => getComputedStyle(h).display !== "none")
    .map((h) => h.innerText.trim())
    .filter(Boolean);
  return {
    page: { w: innerWidth, scrollW: document.documentElement.scrollWidth },
    tableWidth: Math.round(table.getBoundingClientRect().width),
    hasFluid: table.classList.contains("vbase-table-fluid"),
    headerCount: headers.length,
    headers,
  };
});
console.log("deals:", JSON.stringify(dealsFacts));
check("deals: no sideways scroll", dealsFacts.page.scrollW === dealsFacts.page.w, JSON.stringify(dealsFacts.page));
check("deals: fluid class present", dealsFacts.hasFluid);
check("deals: phone column count <= 6", dealsFacts.headerCount <= 6, String(dealsFacts.headerCount));
await page.screenshot({ path: `${root}/tmp/live-mobile-deals.png` });

await browser.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
