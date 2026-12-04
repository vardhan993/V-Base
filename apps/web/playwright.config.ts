import { defineConfig, devices } from "@playwright/test";

/**
 * End-to-end smoke test.
 *
 * Runs against the real dev stack: Vite on 127.0.0.1:5173, which proxies /api to
 * the API on 127.0.0.1:8000. Both must be running (or let webServer start Vite);
 * the API needs a seeded database with the demo account.
 */
export default defineConfig({
  testDir: "./e2e",
  timeout: 60_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  retries: 0,
  reporter: [["list"]],
  use: {
    baseURL: process.env.VBASE_E2E_BASE_URL ?? "http://127.0.0.1:5173",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  // Uses the Chrome/Edge already installed on the machine by default: the
  // bundled Chromium download is blocked on some networks.
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"], channel: process.env.VBASE_E2E_CHANNEL ?? "chrome" },
    },
  ],
  webServer: process.env.VBASE_E2E_NO_SERVER
    ? undefined
    : {
        command: "npm run dev -- --host 127.0.0.1 --port 5173",
        url: "http://127.0.0.1:5173",
        reuseExistingServer: true,
        timeout: 120_000,
      },
});
