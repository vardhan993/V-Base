#!/usr/bin/env node
/**
 * V-Base Firebase project setup (Spark plan only, no billing).
 *
 * Uses the Firebase CLI and your logged-in Google account (run "firebase login"
 * first). This script does NOT create or link a billing account and does not
 * enable any paid product. It never deploys Cloud Functions or Cloud Storage.
 *
 * What it does:
 *   1. Checks the Firebase CLI and login.
 *   2. Uses an existing Firebase project, or creates one with --create.
 *   3. Creates a Firebase Web app when the project has none.
 *   4. Creates the Firestore (default) database when it does not exist yet
 *      (requires --firestore-location; standard edition, the Spark-compatible
 *      free database).
 *   5. Writes .firebaserc and apps/cloud/.env.production (public web config).
 *   6. Deploys firestore.rules and firestore.indexes.json.
 *   7. Prints the short list of console-only steps (enable Email/Password
 *      sign-in, optional Google sign-in, authorized domains).
 *
 * Usage:
 *   # Create a new project and database, then configure and deploy rules
 *   node scripts/setup-firebase.mjs --project vbase-prod --create \
 *     --display-name "V-Base" --firestore-location asia-south1
 *
 *   # Configure an existing project that already has a Firestore database
 *   node scripts/setup-firebase.mjs --project vbase-prod
 *
 *   # Skip the rules/index deploy (for example before reviewing them)
 *   node scripts/setup-firebase.mjs --project vbase-prod --skip-rules
 *
 * Options:
 *   --project <id>               Firebase project ID (or FIREBASE_PROJECT_ID).
 *   --create                     Create the project if it does not exist.
 *   --display-name <name>        Display name for a new project (default: V-Base).
 *   --firestore-location <loc>   Region for a new Firestore database, e.g.
 *                                asia-south1, nam5, europe-west3. Required only
 *                                when the project has no database yet.
 *   --skip-rules                 Do not deploy Firestore rules and indexes.
 *   --help                       Show this text.
 *
 * Environment:
 *   FIREBASE_PROJECT_ID, FIREBASE_FIRESTORE_LOCATION, VBASE_API_URL (optional;
 *   written to apps/cloud/.env.production as VITE_API_BASE when set).
 */

import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { commandOutput, findFirebaseCli, parseJsonOutput, runFirebase } from "./lib/cli.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FLAGS = process.argv.slice(2);

function printHelp() {
  const text = fs.readFileSync(new URL(import.meta.url), "utf8");
  const match = text.match(/\/\*\*([\s\S]*?)\*\//);
  console.log(match ? match[1].replace(/^\s*\* ?/gm, "").trim() : "See scripts/setup-firebase.mjs");
}

function parseArgs(argv) {
  const out = {
    project: process.env.FIREBASE_PROJECT_ID || "",
    create: false,
    displayName: "V-Base",
    firestoreLocation: process.env.FIREBASE_FIRESTORE_LOCATION || "",
    skipRules: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") out.help = true;
    else if (arg === "--create") out.create = true;
    else if (arg === "--skip-rules") out.skipRules = true;
    else if (arg === "--project") out.project = String(argv[++i] || "").trim();
    else if (arg.startsWith("--project=")) out.project = arg.slice(10).trim();
    else if (arg === "--display-name") out.displayName = String(argv[++i] || "V-Base").trim() || "V-Base";
    else if (arg.startsWith("--display-name=")) out.displayName = arg.slice(15).trim() || "V-Base";
    else if (arg === "--firestore-location") out.firestoreLocation = String(argv[++i] || "").trim();
    else if (arg.startsWith("--firestore-location=")) out.firestoreLocation = arg.slice(21).trim();
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return out;
}

function step(n, total, title) {
  console.log(`\n[${n}/${total}] ${title}`);
}

function fail(message) {
  const err = new Error(message);
  err.userFacing = true;
  throw err;
}

function printCliFailure(result, hint = "") {
  const output = commandOutput(result);
  if (output) console.error(output.split(/\r?\n/).slice(-12).join("\n"));
  if (hint) console.error(hint);
}

async function main() {
  if (FLAGS.includes("--help") || FLAGS.includes("-h")) {
    printHelp();
    return;
  }
  let args;
  try {
    args = parseArgs(FLAGS);
  } catch (err) {
    console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 2;
    return;
  }
  if (!args.project) {
    console.error("Error: pass --project <firebase-project-id> (or set FIREBASE_PROJECT_ID).");
    console.error("Run with --help for usage.");
    process.exitCode = 2;
    return;
  }

  const total = 7;
  step(1, total, "Check Firebase CLI and login");
  const firebase = findFirebaseCli();
  if (!firebase) {
    console.error("Firebase CLI not found. Install it with: npm install -g firebase-tools");
    process.exitCode = 1;
    return;
  }
  console.log(`Firebase CLI ${firebase.version}`);
  if (!process.env.GOOGLE_APPLICATION_CREDENTIALS) {
    const login = runFirebase(firebase, ["login:list"]);
    if (login.status !== 0) {
      printCliFailure(login, "Run: firebase login");
      process.exitCode = 1;
      return;
    }
    const line = (login.stdout || "").split(/\r?\n/).find((l) => l.trim()) || "";
    console.log(line.trim());
  } else {
    console.log("Using service-account credentials from GOOGLE_APPLICATION_CREDENTIALS.");
  }

  step(2, total, `Select Firebase project (${args.project})`);
  const listResult = runFirebase(firebase, ["projects:list", "--json"]);
  if (listResult.status !== 0) {
    printCliFailure(listResult, "Could not list Firebase projects. Check that you are logged in: firebase login");
    process.exitCode = 1;
    return;
  }
  const listJson = parseJsonOutput(listResult.stdout || "");
  const projects = Array.isArray(listJson?.result) ? listJson.result : Array.isArray(listJson) ? listJson : [];
  const exists = projects.some((p) => String(p.projectId || "") === args.project);
  if (!exists) {
    if (!args.create) {
      fail(
        `Project "${args.project}" is not in your Firebase project list. ` +
          `Pass --create to create it, or create it in the Firebase console first.`
      );
    }
    console.log(`Creating Firebase project "${args.project}" (Spark plan, no billing)…`);
    const create = runFirebase(firebase, ["projects:create", args.project, "--display-name", args.displayName]);
    if (create.status !== 0) {
      printCliFailure(create, "Project creation failed. The project ID must be globally unique and you need permission to create projects.");
      process.exitCode = 1;
      return;
    }
    console.log(`Created project ${args.project}.`);
  } else {
    console.log(`Project ${args.project} found.`);
  }

  const rcPath = path.join(ROOT, ".firebaserc");
  fs.writeFileSync(rcPath, `${JSON.stringify({ projects: { default: args.project } }, null, 2)}\n`, "utf8");
  console.log("Wrote .firebaserc (gitignored).");

  step(3, total, "Ensure a Firebase Web app exists");
  let webApp = null;
  for (let attempt = 0; attempt < 2 && !webApp; attempt++) {
    const appsResult = runFirebase(firebase, ["apps:list", "WEB", "--project", args.project, "--json"]);
    const appsJson = parseJsonOutput(appsResult.stdout || "");
    const list = Array.isArray(appsJson?.result) ? appsJson.result : Array.isArray(appsJson) ? appsJson : [];
    if (list.length > 0) {
      webApp = list.find((a) => String(a.platform || "").toUpperCase() === "WEB") || list[0];
      break;
    }
    if (attempt === 0) {
      console.log("No Web app found. Creating \"V-Base Cloud\"…");
      const created = runFirebase(firebase, ["apps:create", "WEB", "V-Base Cloud", "--project", args.project]);
      if (created.status !== 0) {
        printCliFailure(created, "Could not create the Web app. Create it in Firebase console > Project settings > Your apps.");
        process.exitCode = 1;
        return;
      }
    }
  }
  if (!webApp || !webApp.appId) {
    fail("Could not find or create a Firebase Web app for this project.");
  }
  console.log(`Web app: ${webApp.displayName || "V-Base Cloud"} (${webApp.appId})`);

  step(4, total, "Ensure the Firestore database exists");
  let hasDefaultDb = false;
  const dbList = runFirebase(firebase, ["firestore:databases:list", "--project", args.project, "--json"]);
  if (dbList.status === 0) {
    const dbOutput = `${dbList.stdout || ""}`;
    const dbJson = parseJsonOutput(dbOutput);
    const dbs = Array.isArray(dbJson?.result?.databases) ? dbJson.result.databases : Array.isArray(dbJson?.result) ? dbJson.result : Array.isArray(dbJson) ? dbJson : [];
    hasDefaultDb = dbs.some((d) => String(d.name || d.id || "").includes("(default)")) || dbOutput.includes("databases/(default)");
  }
  if (!hasDefaultDb) {
    if (!args.firestoreLocation) {
      printCliFailure(
        dbList,
        "No Firestore (default) database was found.\n" +
          "Either create it in the console (Firestore Database > Create database > Standard edition > choose a location),\n" +
          "or run this script again with --firestore-location <region> (for example asia-south1, nam5, europe-west3)."
      );
      process.exitCode = 1;
      return;
    }
    console.log(`Creating Firestore (default) database in ${args.firestoreLocation} (standard edition)…`);
    const createDb = runFirebase(firebase, [
      "firestore:databases:create",
      "(default)",
      "--location",
      args.firestoreLocation,
      "--project",
      args.project,
    ]);
    if (createDb.status !== 0) {
      printCliFailure(
        createDb,
        "Firestore database creation failed. Create the (default) database in the Firebase console > Firestore Database, then run this script again."
      );
      process.exitCode = 1;
      return;
    }
    console.log("Created Firestore (default) database.");
  } else {
    console.log("Firestore (default) database already exists.");
  }

  step(5, total, "Write the public web configuration");
  const sdkResult = runFirebase(firebase, ["apps:sdkconfig", "WEB", webApp.appId, "--project", args.project]);
  if (sdkResult.status !== 0) {
    printCliFailure(sdkResult, "Could not read the Web app configuration. Check app permissions in Firebase console.");
    process.exitCode = 1;
    return;
  }
  const sdkText = `${sdkResult.stdout || ""}`;
  const webConfig = {};
  for (const m of sdkText.matchAll(/["']?([A-Za-z0-9_]+)["']?\s*:\s*["']([^"']*)["']/g)) webConfig[m[1]] = m[2];
  const required = ["apiKey", "authDomain", "appId"];
  const missing = required.filter((k) => !webConfig[k]);
  if (missing.length) {
    console.error("Could not parse the Web app configuration from Firebase CLI output.");
    console.error(sdkText.slice(0, 600));
    process.exitCode = 1;
    return;
  }
  const envPath = path.join(ROOT, "apps", "cloud", ".env.production");
  let existingApiBase = "";
  if (fs.existsSync(envPath)) {
    const previous = fs.readFileSync(envPath, "utf8");
    const m = previous.match(/^VITE_API_BASE=(.*)$/m);
    if (m) existingApiBase = m[1].trim();
  }
  const apiBase = (process.env.VBASE_API_URL || existingApiBase || "").replace(/\/+$/, "");
  const envContent = [
    "# Generated by scripts/setup-firebase.mjs. Public Firebase web config only.",
    "# Do not put a service-account key or other secret in VITE_ variables. Gitignored.",
    `VITE_FIREBASE_API_KEY=${webConfig.apiKey}`,
    `VITE_FIREBASE_AUTH_DOMAIN=${webConfig.authDomain}`,
    `VITE_FIREBASE_PROJECT_ID=${args.project}`,
    `VITE_FIREBASE_APP_ID=${webConfig.appId}`,
    `VITE_API_BASE=${apiBase}`,
    "",
  ].join("\n");
  fs.mkdirSync(path.dirname(envPath), { recursive: true });
  fs.writeFileSync(envPath, envContent, "utf8");
  console.log("Wrote apps/cloud/.env.production (gitignored).");
  if (!apiBase) console.log("Note: VITE_API_BASE is empty for now; scripts/deploy-cloud.mjs fills it at build time.");

  step(6, total, "Deploy Firestore rules and indexes");
  if (args.skipRules) {
    console.log("Skipped (--skip-rules).");
  } else {
    const deploy = runFirebase(firebase, ["deploy", "--only", "firestore:rules,firestore:indexes", "--project", args.project, "--non-interactive"]);
    const output = commandOutput(deploy);
    if (output) console.log(output.split(/\r?\n/).slice(-14).join("\n"));
    if (deploy.status !== 0) {
      fail("Firestore rules/index deploy failed. Fix the error above and run the command again.");
    }
    console.log("Firestore rules and indexes deployed.");
  }

  step(7, total, "Done — remaining console-only steps");
  console.log("Billing: this script never links a billing account. Keep the project on the Spark plan.");
  console.log("");
  console.log("Do these once in the Firebase console (they cannot be done from this script):");
  console.log(`  1. Enable Email/Password sign-in (and Google if wanted):`);
  console.log(`     https://console.firebase.google.com/project/${args.project}/authentication/providers`);
  console.log("  2. Authentication > Settings > Authorized domains:");
  console.log("     <project>.web.app and <project>.firebaseapp.com are added automatically.");
  console.log("     Add your custom domain here if you use one.");
  console.log("");
  console.log("Next steps:");
  console.log("  1. Download a service-account key: Firebase console > Project settings > Service accounts > Generate new private key.");
  console.log("     Keep it outside git and set FIREBASE_SERVICE_ACCOUNT to its path.");
  console.log("  2. Log in to Cloudflare: npx wrangler login (run inside api/).");
  console.log("  3. Deploy the Worker and Hosting: node scripts/deploy-cloud.mjs --check, then node scripts/deploy-cloud.mjs");
  console.log("  4. Sign up the first user in the deployed app, then bootstrap the first Super Admin:");
  console.log(`     FIREBASE_PROJECT_ID=${args.project} FIREBASE_SERVICE_ACCOUNT=<key.json> node scripts/bootstrap-super-admin.mjs --email <admin-email>`);
  console.log("  5. Verify with: node scripts/smoke-e2e.mjs (see docs/LAUNCH_SETUP.md).");
}

main().catch((err) => {
  if (err && err.userFacing) console.error(`\nError: ${err.message}`);
  else console.error(`\nFailed: ${err instanceof Error ? err.stack || err.message : String(err)}`);
  process.exitCode = 1;
});
