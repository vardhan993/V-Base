import { chromium } from "playwright";
import * as fs from "fs";

const BASE_URL = "https://vbasecrm.freebuff.page";
const EMAIL = "operator@vbase.dev";
const PASSWORD = "ue6pSSSYLl5k62z5OmbGUyqN";

async function main() {
  const browser = await chromium.launch({
    headless: true,
    executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe",
    args: ["--emulate-mobile", "--user-agent=Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Mobile Safari/537.36"],
  });
  const context = await browser.newContext({
    viewport: { width: 393, height: 851 },
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 2.75,
    userAgent: "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Mobile Safari/537.36",
  });
  const page = await context.newPage();

  page.on("console", (msg) => {
    console.log("[console:" + msg.type() + "] " + msg.text());
  });
  page.on("pageerror", (err) => {
    console.log("[pageerror] " + err.message);
  });
  page.on("requestfailed", (req) => {
    console.log("[requestfailed] " + req.method() + " " + req.url() + " - " + (req.failure() ? req.failure().errorText : "unknown"));
  });

  // Login first
  await page.goto(BASE_URL + "/#/login");
  await page.getByLabel("Email address").fill(EMAIL);
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL(/dashboard/, { timeout: 20000 });
  console.log("Logged in OK");

  // Now test a raw POST with FormData via page.evaluate
  const result = await page.evaluate(async () => {
    try {
      // First get CSRF token from cookie
      const csrfMatch = document.cookie.match(/vbase_csrf=([^;]+)/);
      const csrf = csrfMatch ? decodeURIComponent(csrfMatch[1]) : null;
      
      const form = new FormData();
      const blob = new Blob(["name,email\nTest,test@test.com\n"], { type: "text/csv" });
      form.append("file", blob, "test.csv");

      const res = await fetch("/api/v1/import/upload", {
        method: "POST",
        body: form,
        credentials: "include",
        headers: csrf ? { "X-CSRF-Token": csrf } : {},
      });
      const text = await res.text();
      return { ok: res.ok, status: res.status, body: text.substring(0, 200) };
    } catch (e) {
      return { error: e.message, name: e.name, stack: e.stack?.substring(0, 300) };
    }
  });
  console.log("POST result:", JSON.stringify(result));

  await browser.close();
}

main().catch((e) => {
  console.error("ERROR:", e);
  process.exit(1);
});
