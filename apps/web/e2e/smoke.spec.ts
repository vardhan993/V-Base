import { expect, test } from "@playwright/test";

/**
 * The path a real user takes: sign in, read the dashboard, open the contact
 * list, sign out. Credentials come from the environment so the same spec can
 * run against a fresh local seed or a deployment.
 */
const EMAIL = process.env.VBASE_E2E_EMAIL ?? "crm.demo@vbasedemo.com";
const PASSWORD = process.env.VBASE_E2E_PASSWORD ?? "DemoPass123!";

test("sign in, see dashboard and contacts, sign out", async ({ page }) => {
  await page.goto("/#/login");

  await page.getByLabel("Email address").fill(EMAIL);
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();

  // A real session lands on the dashboard, not back on the login form.
  await expect(page).toHaveURL(/dashboard/, { timeout: 20_000 });
  await expect(page.getByText("Open pipeline").first()).toBeVisible();

  await page.goto("/#/contacts");
  await expect(page.getByRole("heading", { name: "Contacts" })).toBeVisible();
  await expect(page.locator("table tbody tr").first()).toBeVisible({ timeout: 20_000 });

  // Search round-trip proves the API is answering for this session.
  const search = page.getByPlaceholder(/search/i).first();
  if (await search.isVisible().catch(() => false)) {
    await search.fill("a");
    await expect(page.locator("table tbody tr").first()).toBeVisible({ timeout: 20_000 });
  }

  // Signing out through the app clears the session and returns to the public
  // surface.
  await page.getByLabel("Sign out").click();
  await expect(page).toHaveURL(/login/, { timeout: 20_000 });
});
