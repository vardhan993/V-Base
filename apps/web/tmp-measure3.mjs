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
await page.goto(`${SITE}/#/contacts`, { waitUntil: "networkidle" });
await page.waitForTimeout(4000);
const data = await page.evaluate(() => {
  const table = document.querySelector("table");
  const rows = [...table.querySelectorAll("tbody tr")];
  const widths = rows.map((r, i) => {
    const td = r.querySelectorAll("td")[2];
    return { i, scrollW: td ? td.scrollWidth : 0, text: (td?.innerText || "").slice(0,60).replace(/\n/g," | ") };
  });
  widths.sort((a,b)=>b.scrollW-a.scrollW);
  return widths.slice(0,5);
});
console.log(JSON.stringify(data, null, 2));
await browser.close();
