#!/usr/bin/env node
/**
 * V-Base reproducible deploy (Spark plan only).
 *
 * Deploys the whole V-Base cloud stack in one command:
 *   Firestore rules + indexes -> Worker secret + Worker -> frontend build -> Hosting -> checks.
 *
 * Billing safety: this script NEVER links a billing account, never enables the
 * Blaze plan, and never deploys Cloud Functions or Cloud Storage. Before it
 * touches any cloud resource it asks the Cloud Billing API to read the
 * project's billing state and stops when billing is enabled (`billingEnabled: true`)
 * or cannot be verified. Only free Spark-plan products are deployed:
 * Firestore security rules/indexes, one Cloudflare Worker, and Firebase Hosting.
 *
 * What it does, in order:
 *   1. Checks Node, the Firebase CLI, and the service-account file.
 *   2. Verifies billing is disabled (Spark plan guard).
 *   3. Verifies the Firestore (default) database exists.
 *   4. Reads the Firebase Web app public config (or uses VITE_FIREBASE_* env).
 *   5. Runs `npm install` (api and apps/cloud), then checks Wrangler and Cloudflare login.
 *   6. Runs TypeScript checks for the API and the frontend (skip with --skip-checks).
 *   7. Deploys firestore.rules and firestore.indexes.json.
 *   8. Sets the Worker secret FIREBASE_SERVICE_ACCOUNT and deploys the Worker
 *      with production vars (FIREBASE_PROJECT_ID, ALLOWED_ORIGINS, ENVIRONMENT).
 *   9. Builds the frontend with VITE_API_BASE + Firebase web config, deploys Hosting.
 *  10. Verifies API health, Hosting HTML, and the CORS preflight from the site origin.
 *
 * Usage:
 *   # Preflight only (no changes, no deploy)
 *   FIREBASE_PROJECT_ID=your-project-id \
 *   FIREBASE_SERVICE_ACCOUNT=path/to/service-account.json \
 *   node scripts/deploy-cloud.mjs --check
 *
 *   # Full deploy (run from repository root)
 *   FIREBASE_PROJECT_ID=your-project-id \
 *   FIREBASE_SERVICE_ACCOUNT=path/to/service-account.json \
 *   node scripts/deploy-cloud.mjs
 *
 * Environment:
 *   FIREBASE_PROJECT_ID          Required (or --project <id>).
 *   FIREBASE_SERVICE_ACCOUNT     Required. Path to the service-account JSON, or
 *                               the JSON itself. GOOGLE_APPLICATION_CREDENTIALS
 *                               is also accepted.
 *   VBASE_SITE_URL              Optional. Hosting base URL (default
 *                               https://<project>.web.app). Use a custom domain
 *                               here when you have one.
 *   VBASE_API_URL               Optional. Worker API base when you use a custom
 *                               domain (default: derived from wrangler deploy
 *                               output, plus /api/v1).
 *   ALLOWED_ORIGINS             Optional extra comma-separated browser origins.
 *                               The site origin is added automatically.
 *   VITE_FIREBASE_API_KEY       Optional overrides for the public web config.
 *   VITE_FIREBASE_AUTH_DOMAIN   (Otherwise read from the project's Web app, or
 *   VITE_FIREBASE_APP_ID        apps/cloud/.env.production if present.)
 *   CLOUDFLARE_API_TOKEN        Optional for non-interactive Cloudflare deploys.
 *                               Otherwise run `npx wrangler login` inside api/.
 *
 * Flags:
 *   --project <id>          Firebase project ID (overrides env).
 *   --check                 Run preflight checks only. Change nothing.
 *   --skip-install          Skip dependency install (dependencies must already be installed).
 *   --skip-checks           Skip TypeScript checks.
 *   --skip-billing-check    Continue even if billing status cannot be read.
 *                           ONLY use after confirming in the Firebase console
 *                           that the project is on the Spark plan. The script
 *                           still aborts if billing is confirmed enabled.
 *   --help                  Show this text.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { commandOutput, findFirebaseCli, runCommand, runFirebase } from "./lib/cli.mjs";
import { createGoogleClient, loadServiceAccount, SCOPES } from "./lib/google-project.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const API_DIR = path.join(ROOT, "api");
const CLOUD_DIR = path.join(ROOT, "apps", "cloud");
const RAW_ARGS = process.argv.slice(2);

class UserError extends Error {
  constructor(message) {
    super(message);
    this.name = "UserError";
  }
}

function printHelp() {
  const text = fs.readFileSync(fileURLToPath(import.meta.url), "utf8");
  const match = text.match(/\/\*\*([\s\S]*?)\*\//);
  console.log(match ? match[1].replace(/^\s*\* ?/gm, "").trim() : "See scripts/deploy-cloud.mjs");
}

function parseArgs(argv) {
  const options = {
    project: process.env.FIREBASE_PROJECT_ID || "",
    check: false,
    skipInstall: false,
    skipChecks: false,
    skipBillingCheck: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") options.help = true;
    else if (arg === "--check") options.check = true;
    else if (arg === "--skip-install") options.skipInstall = true;
    else if (arg === "--skip-checks") options.skipChecks = true;
    else if (arg === "--skip-billing-check") options.skipBillingCheck = true;
    else if (arg === "--project") options.project = String(argv[++i] || "").trim();
    else if (arg.startsWith("--project=")) options.project = arg.slice(10).trim();
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return options;
}

function step(n, total, title) {
  console.log(`\n[${n}/${total}] ${title}`);
}

function warn(message) {
  console.log(`  WARN  ${message}`);
}

function tail(text, lines = 16) {
  const parts = String(text || "").trim().split(/\r?\n/);
  return parts.slice(-lines).join("\n");
}

function printFailureResult(result, hint = "") {
  const output = commandOutput(result);
  if (output) console.error(tail(output, 18));
  if (hint) console.error(hint);
}

function normalizeApiBase(value) {
  const base = String(value || "").replace(/\/+$/, "");
  if (!base) return "";
  return base.endsWith("/api/v1") ? base : `${base}/api/v1`;
}

function buildAllowedOrigins(projectId, siteUrl, extra) {
  const origins = new Set();
  const add = (value) => {
    if (!value) return;
    try {
      origins.add(new URL(value).origin);
    } catch {
      // ignore invalid entries, checked below
    }
    return;
  };
  add(siteUrl);
  add(`https://${projectId}.web.app`);
  add(`https://${projectId}.firebaseapp.com`);
  const extras = String(extra || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  for (const value of extras) {
    try {
      origins.add(new URL(value).origin);
    } catch {
      throw new UserError(`ALLOWED_ORIGINS contains an invalid origin: ${value}`);
    }
  }
  return [...origins];
}

function parseEnvFile(filePath) {
  const out = {};
  if (!fs.existsSync(filePath)) return out;
  for (const line of fs.readFileSync(filePath, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, "").trim();
  }
  return out;
}

function materializeCredentials(loaded) {
  if (loaded.path) {
    return { credentialsPath: path.resolve(loaded.path), tempFile: null };
  }
  const tempFile = path.join(os.tmpdir(), `vbase-sa-${crypto.randomUUID()}.json`);
  fs.writeFileSync(tempFile, loaded.rawJson, { encoding: "utf8", mode: 0o600 });
  return { credentialsPath: tempFile, tempFile };
}

function fetchWithTimeout(url, init = {}) {
  return fetch(url, { ...init, signal: AbortSignal.timeout(30000) });
}

async function main() {
  if (RAW_ARGS.includes("--help") || RAW_ARGS.includes("-h")) {
    printHelp();
    return;
  }
  let args;
  try {
    args = parseArgs(RAW_ARGS);
  } catch (err) {
    console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 2;
    return;
  }
  const projectId = args.project;
  if (!projectId) {
    console.error("Error: set FIREBASE_PROJECT_ID or pass --project <firebase-project-id>.");
    process.exitCode = 2;
    return;
  }
  let loaded;
  try {
    loaded = loadServiceAccount(projectId);
  } catch (err) {
    console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 2;
    return;
  }
  const client = createGoogleClient(loaded.serviceAccount);
  const { credentialsPath, tempFile } = materializeCredentials(loaded);
  const firebaseEnv = { ...process.env, GOOGLE_APPLICATION_CREDENTIALS: credentialsPath };
  const total = args.check ? 4 : 10;

  const siteUrl = (process.env.VBASE_SITE_URL || `https://${projectId}.web.app`).replace(/\/+$/, "");
  let siteOrigin;
  try {
    siteOrigin = new URL(siteUrl).origin;
  } catch {
    console.error(`Error: VBASE_SITE_URL is not a valid URL: ${siteUrl}`);
    process.exitCode = 2;
    return;
  }
  const allowedOrigins = buildAllowedOrigins(projectId, siteUrl, process.env.ALLOWED_ORIGINS);

  console.log("V-Base deploy (Spark plan only, no billing)");
  console.log(`  Project:    ${projectId}`);
  console.log(`  Site URL:   ${siteUrl}`);
  console.log(`  Mode:       ${args.check ? "preflight only (--check)" : "full deploy"}`);

  try {
    // -----------------------------------------------------------------------
    step(1, total, "Preflight: Node, Firebase CLI and configuration");
    if (Number(process.versions.node.split(".")[0]) < 20) {
      throw new UserError(`Node.js 20 or newer is required (found ${process.version}).`);
    }
    const firebase = findFirebaseCli();
    if (!firebase) {
      throw new UserError("Firebase CLI not found. Install it with: npm install -g firebase-tools (or set FIREBASE_CLI).");
    }
    console.log(`  Node ${process.version}, Firebase CLI ${firebase.version}`);
    const fbJson = JSON.parse(fs.readFileSync(path.join(ROOT, "firebase.json"), "utf8"));
    if (fbJson.functions || fbJson.storage) {
      throw new UserError(
        "firebase.json contains functions or storage, which are paid/Spark-limited products. Remove them from firebase.json; this script deploys only Firestore rules/indexes and Hosting."
      );
    }
    console.log("  firebase.json: only Hosting + Firestore rules/indexes are configured.");
    console.log("  Service account loaded (secret values are never printed).");
    console.log(`  Allowed browser origins: ${allowedOrigins.join(", ")}`);

    // -----------------------------------------------------------------------
    step(2, total, "Billing guard: confirm the project is on the free Spark plan");
    let billingVerified = false;
    try {
      const res = await client.request("GET", `https://cloudbilling.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/billingInfo`, {
        scopes: SCOPES.billingReadOnly,
        allowStatuses: [403, 404],
      });
      if (res.status === 403 || res.status === 404) {
        throw new Error(`Cloud Billing API returned HTTP ${res.status} (${res.data?.error?.message || "no access or project not found"}).`);
      }
      if (res.data?.billingEnabled === true) {
        throw new UserError(
          "Billing is ENABLED on this project (Blaze or another paid plan). " +
            "This script refuses to deploy to a project with billing enabled, and it never changes billing. " +
            "Use a Spark-plan project, or disable billing in the Google Cloud console, then run again."
        );
      }
      billingVerified = true;
      console.log(`  Spark plan confirmed: billingEnabled=false for ${projectId}.`);
      if (res.data?.billingAccountName) {
        console.log("  Note: a billing account is linked but inactive, so paid services remain off.");
      }
    } catch (err) {
      if (err instanceof UserError) throw err;
      const reason = err instanceof Error ? err.message : String(err);
      if (!args.skipBillingCheck) {
        throw new UserError(
          `Could not read the billing status of ${projectId}: ${reason}\n` +
            "Fix: give the service account permission to view the project (Project Viewer / roles/browser or Editor), " +
            "or check Firebase console > Usage and billing that the project is on Spark (no billing account). " +
            "Then run again. Use --skip-billing-check only after you confirm this yourself."
        );
      }
      warn(`Could not verify billing status (${reason}). Continuing because --skip-billing-check was passed.`);
    }

    // -----------------------------------------------------------------------
    step(3, total, "Check the Firestore (default) database");
    const dbList = await client.request("GET", `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases`, {
      scopes: SCOPES.firestore,
      allowStatuses: [403, 404],
    });
    if (dbList.status === 403 || dbList.status === 404) {
      throw new UserError(
        `Firestore is not reachable for ${projectId} (HTTP ${dbList.status}). ` +
          "Make sure the Firestore database exists and the Firestore API is enabled. " +
          `Run: node scripts/setup-firebase.mjs --project ${projectId} --firestore-location <region>`
      );
    }
    const databases = Array.isArray(dbList.data?.databases) ? dbList.data.databases : [];
    const defaultDb = databases.find((d) => String(d.name || "").endsWith("/databases/(default)"));
    if (!defaultDb) {
      throw new UserError(
        `No Firestore (default) database exists in ${projectId}. ` +
          `Run: node scripts/setup-firebase.mjs --project ${projectId} --firestore-location <region>`
      );
    }
    console.log(`  Firestore (default) database found (${defaultDb.locationId || "location unknown"}).`);

    // -----------------------------------------------------------------------
    step(4, total, "Read the Firebase Web app public configuration");
    const webConfig = {
      apiKey: process.env.VITE_FIREBASE_API_KEY || "",
      authDomain: process.env.VITE_FIREBASE_AUTH_DOMAIN || "",
      projectId: process.env.VITE_FIREBASE_PROJECT_ID || projectId,
      appId: process.env.VITE_FIREBASE_APP_ID || "",
    };
    if (!webConfig.apiKey || !webConfig.authDomain || !webConfig.appId) {
      try {
        const apps = await client.request(
          "GET",
          `https://firebase.googleapis.com/v1beta1/projects/${encodeURIComponent(projectId)}/webApps`,
          { scopes: SCOPES.firebase }
        );
        const list = Array.isArray(apps.data?.apps) ? apps.data.apps : [];
        if (list.length === 0) {
          throw new Error("the project has no Firebase Web app");
        }
        const appId = String(list[0].appId || list[0].name || "").split("/").pop();
        const cfg = await client.request(
          "GET",
          `https://firebase.googleapis.com/v1beta1/projects/${encodeURIComponent(projectId)}/webApps/${encodeURIComponent(appId)}/config`,
          { scopes: SCOPES.firebase }
        );
        const sdk = cfg.data?.sdkConfig || cfg.data || {};
        webConfig.apiKey = webConfig.apiKey || String(sdk.apiKey || "");
        webConfig.authDomain = webConfig.authDomain || String(sdk.authDomain || "");
        webConfig.appId = webConfig.appId || String(sdk.appId || appId);
      } catch (err) {
        warn(`Could not read the Web app config from Firebase Management API: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    if (!webConfig.apiKey || !webConfig.authDomain || !webConfig.appId) {
      const fileConfig = parseEnvFile(path.join(CLOUD_DIR, ".env.production"));
      webConfig.apiKey = webConfig.apiKey || fileConfig.VITE_FIREBASE_API_KEY || "";
      webConfig.authDomain = webConfig.authDomain || fileConfig.VITE_FIREBASE_AUTH_DOMAIN || "";
      webConfig.appId = webConfig.appId || fileConfig.VITE_FIREBASE_APP_ID || "";
    }
    if (!webConfig.apiKey || !webConfig.authDomain || !webConfig.appId) {
      throw new UserError(
        "Firebase Web app config is missing (apiKey/authDomain/appId). " +
          `Run: node scripts/setup-firebase.mjs --project ${projectId}, or set VITE_FIREBASE_API_KEY, VITE_FIREBASE_AUTH_DOMAIN and VITE_FIREBASE_APP_ID.`
      );
    }
    console.log(`  Web config ready for project ${webConfig.projectId} (appId ${webConfig.appId}).`);

    if (args.check) {
      console.log("\nPreflight passed. No rules, secrets, Worker or Hosting changes were made.");
      console.log(billingVerified ? "Billing check: Spark confirmed." : "Billing check: skipped for this run.");
      return;
    }

    // -----------------------------------------------------------------------
    step(5, total, "Install dependencies and verify Cloudflare access");
    if (!args.skipInstall) {
      for (const [label, dir] of [
        ["api", API_DIR],
        ["apps/cloud", CLOUD_DIR],
      ]) {
        console.log(`  npm install (${label})…`);
        const install = runCommand("npm", ["install", "--no-audit", "--no-fund"], { cwd: dir });
        if (install.status !== 0) {
          printFailureResult(install);
          throw new UserError(`npm install failed in ${label}.`);
        }
      }
    } else {
      console.log("  Skipped dependency install (--skip-install).");
    }
    const wrangler = runCommand("npx", ["--no-install", "wrangler", "--version"], { cwd: API_DIR });
    if (wrangler.status !== 0) {
      printFailureResult(wrangler, "Run npm install inside api/ (or remove --skip-install).");
      throw new UserError("Wrangler is not available in api/.");
    }
    console.log(`  Wrangler: ${(wrangler.stdout || "").trim().split(/\r?\n/).pop()}`);
    const whoami = runCommand("npx", ["--no-install", "wrangler", "whoami"], { cwd: API_DIR });
    if (whoami.status !== 0) {
      printFailureResult(whoami, "Run: npx wrangler login (inside api/), or set CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID.");
      throw new UserError("Cloudflare is not authenticated. No cloud resources were changed.");
    }
    const accountLine = (whoami.stdout || "").split(/\r?\n/).map((l) => l.trim()).find((l) => l && !/not authenticated/i.test(l)) || "";
    if (accountLine) console.log(`  Cloudflare: ${accountLine}`);

    // -----------------------------------------------------------------------
    step(6, total, "TypeScript checks");
    if (args.skipChecks) {
      console.log("  Skipped (--skip-checks).");
    } else {
      for (const [label, dir] of [
        ["api", API_DIR],
        ["apps/cloud", CLOUD_DIR],
      ]) {
        console.log(`  type-check (${label})…`);
        const check = runCommand("npm", ["run", "type-check"], { cwd: dir });
        if (check.status !== 0) {
          printFailureResult(check);
          throw new UserError(`Type check failed in ${label}.`);
        }
      }
      console.log("  Type checks passed.");
    }

    // -----------------------------------------------------------------------
    step(7, total, "Deploy Firestore rules and indexes");
    const rulesDeploy = runFirebase(firebase, ["deploy", "--only", "firestore:rules,firestore:indexes", "--project", projectId, "--non-interactive"], {
      cwd: ROOT,
      env: firebaseEnv,
    });
    if (rulesDeploy.status !== 0) {
      printFailureResult(rulesDeploy, "Firestore rules/index deploy failed. Check that the service account can deploy Firebase rules and owns Firestore access.");
      throw new UserError("Firestore rules/index deploy failed.");
    }
    console.log(tail(commandOutput(rulesDeploy), 6));

    // -----------------------------------------------------------------------
    step(8, total, "Set Worker secret and deploy the Cloudflare Worker");
    console.log("  Uploading secret FIREBASE_SERVICE_ACCOUNT (value not displayed)…");
    const secretPut = runCommand("npx", ["--no-install", "wrangler", "secret", "put", "FIREBASE_SERVICE_ACCOUNT"], {
      cwd: API_DIR,
      input: `${loaded.rawJson}\n`,
    });
    if (secretPut.status !== 0) {
      printFailureResult(secretPut, "Secret upload failed. Check Cloudflare login and that the Worker name in api/wrangler.jsonc is available.");
      throw new UserError("Could not set the Worker secret FIREBASE_SERVICE_ACCOUNT.");
    }
    console.log(`  ${(secretPut.stdout || "").trim().split(/\r?\n/).filter(Boolean).pop() || "Secret uploaded."}`);

    console.log("  Deploying Worker v-base (vars: FIREBASE_PROJECT_ID, ALLOWED_ORIGINS, ENVIRONMENT=production)…");
    const workerDeploy = runCommand(
      "npx",
      [
        "--no-install",
        "wrangler",
        "deploy",
        "--var",
        `FIREBASE_PROJECT_ID:${projectId}`,
        "--var",
        `ALLOWED_ORIGINS:${allowedOrigins.join(",")}`,
        "--var",
        "ENVIRONMENT:production",
      ],
      { cwd: API_DIR }
    );
    const workerOutput = commandOutput(workerDeploy);
    if (workerDeploy.status !== 0) {
      printFailureResult(workerDeploy);
      throw new UserError("Worker deploy failed.");
    }
    console.log(tail(workerOutput, 10));
    const urlMatches = [...workerOutput.matchAll(/https:\/\/[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.workers\.dev/g)].map((m) => m[0]);
    const derivedApiBase = urlMatches.length ? normalizeApiBase(urlMatches[urlMatches.length - 1]) : "";
    const apiBase = process.env.VBASE_API_URL ? normalizeApiBase(process.env.VBASE_API_URL) : derivedApiBase;
    if (!apiBase) {
      throw new UserError(
        "Could not read the Worker URL from wrangler deploy output. " +
          "Set VBASE_API_URL (for example https://v-base.<subdomain>.workers.dev/api/v1) and run again."
      );
    }
    console.log(`  API base: ${apiBase}`);

    // -----------------------------------------------------------------------
    step(9, total, "Build the frontend and deploy Firebase Hosting");
    console.log("  npm run build (apps/cloud)…");
    const build = runCommand("npm", ["run", "build"], {
      cwd: CLOUD_DIR,
      env: {
        ...process.env,
        VITE_FIREBASE_API_KEY: webConfig.apiKey,
        VITE_FIREBASE_AUTH_DOMAIN: webConfig.authDomain,
        VITE_FIREBASE_PROJECT_ID: webConfig.projectId,
        VITE_FIREBASE_APP_ID: webConfig.appId,
        VITE_API_BASE: apiBase,
      },
    });
    if (build.status !== 0) {
      printFailureResult(build);
      throw new UserError("Frontend build failed.");
    }
    console.log(tail(commandOutput(build), 4));
    const hostingDeploy = runFirebase(firebase, ["deploy", "--only", "hosting", "--project", projectId, "--non-interactive"], {
      cwd: ROOT,
      env: firebaseEnv,
    });
    if (hostingDeploy.status !== 0) {
      printFailureResult(hostingDeploy, "Hosting deploy failed. Check that the service account can deploy Firebase Hosting.");
      throw new UserError("Hosting deploy failed.");
    }
    console.log(tail(commandOutput(hostingDeploy), 8));

    // -----------------------------------------------------------------------
    step(10, total, "Verify the deployed API, Hosting site and CORS");
    const healthRes = await fetchWithTimeout(`${apiBase}/health`);
    const healthText = await healthRes.text();
    let health = null;
    try {
      health = JSON.parse(healthText);
    } catch {
      health = null;
    }
    if (healthRes.status !== 200 || health?.status !== "ok") {
      throw new UserError(`API health check failed: GET ${apiBase}/health returned HTTP ${healthRes.status} — ${healthText.slice(0, 200)}`);
    }
    console.log(`  API health OK: ${apiBase}/health`);

    const homeRes = await fetchWithTimeout(`${siteUrl}/`);
    const homeHtml = await homeRes.text();
    if (homeRes.status !== 200 || !(homeRes.headers.get("content-type") || "").includes("text/html") || !homeHtml.includes('id="root"')) {
      throw new UserError(`Hosting check failed: GET ${siteUrl}/ returned HTTP ${homeRes.status} and did not look like the V-Base app shell.`);
    }
    if (homeRes.headers.get("x-frame-options") !== "DENY" || homeRes.headers.get("x-content-type-options") !== "nosniff") {
      warn("Hosting response is missing the expected security headers (X-Frame-Options: DENY, X-Content-Type-Options: nosniff).");
    } else {
      console.log(`  Hosting OK: ${siteUrl}/`);
    }

    const preflight = await fetchWithTimeout(`${apiBase}/me`, {
      method: "OPTIONS",
      headers: {
        Origin: siteOrigin,
        "Access-Control-Request-Method": "GET",
        "Access-Control-Request-Headers": "authorization,content-type,idempotency-key",
      },
    });
    const allowOrigin = preflight.headers.get("access-control-allow-origin");
    if (![200, 204].includes(preflight.status) || allowOrigin !== siteOrigin) {
      throw new UserError(
        `CORS preflight failed for ${siteOrigin}: HTTP ${preflight.status}, Access-Control-Allow-Origin=${allowOrigin || "missing"}. ` +
          "Check ALLOWED_ORIGINS on the Worker."
      );
    }
    console.log(`  CORS preflight OK for ${siteOrigin}.`);

    console.log("\nDeploy complete");
    console.log(`  Frontend: ${siteUrl}`);
    console.log(`  API base: ${apiBase}`);
    console.log("  Deployed: Firestore rules/indexes, Worker (v-base), Firebase Hosting.");
    console.log("  Billing: untouched (Spark plan; no billing account was linked).");
    console.log("\nNext steps:");
    console.log("  1. Firebase console > Authentication > Sign-in method: enable Email/Password (and Google if wanted).");
    console.log("     https://console.firebase.google.com/project/" + projectId + "/authentication/providers");
    console.log("  2. Sign up the first user in the deployed frontend.");
    console.log("  3. Bootstrap the first Super Admin:");
    console.log(`     FIREBASE_PROJECT_ID=${projectId} FIREBASE_SERVICE_ACCOUNT=<key.json> node scripts/bootstrap-super-admin.mjs --email <admin-email>`);
    console.log("  4. Run the end-to-end smoke test: node scripts/smoke-e2e.mjs (see docs/LAUNCH_SETUP.md).");
  } finally {
    if (tempFile) {
      try {
        fs.rmSync(tempFile, { force: true });
      } catch {
        // ignore temp cleanup errors
      }
    }
  }
}

main().catch((err) => {
  if (err instanceof UserError) {
    console.error(`\nError: ${err.message}`);
  } else {
    console.error(`\nFailed: ${err instanceof Error ? err.stack || err.message : String(err)}`);
  }
  process.exitCode = 1;
});
