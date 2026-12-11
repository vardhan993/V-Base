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
  const cells = [...table.querySelectorAll("tbody tr:first-child td")].map((td, i) => ({
    i, w: Math.round(td.getBoundingClientRect().width), text: td.innerText.slice(0,40).replace(/\n/g," ")
  }));
  const ths = [...table.querySelectorAll("thead th")].map((th, i) => ({
    i, display: getComputedStyle(th).display, w: Math.round(th.getBoundingClientRect().width), text: th.innerText.trim()
  }));
  return { tableW: Math.round(table.getBoundingClientRect().width), cells, ths, containerW: Math.round(table.parentElement.getBoundingClientRect().width) };
});
console.log(JSON.stringify(data, null, 2));
await browser.close();
