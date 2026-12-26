#!/usr/bin/env node
/**
 * Bootstrap (or re-activate) a V-Base Super Admin without opening the Firebase
 * console. Writes the platform_admins/{uid} document with the service account.
 *
 * V-Base never grants Super Admin access by email address or client data. The
 * only source of truth is the server-side document platform_admins/{uid} with
 * active: true. This script is the supported way to create the FIRST Super
 * Admin. Further Super Admins are managed inside Super Admin > Admins & users.
 *
 * Usage:
 *   FIREBASE_PROJECT_ID=your-project-id \
 *   FIREBASE_SERVICE_ACCOUNT=path/to/service-account.json \
 *   node scripts/bootstrap-super-admin.mjs --email founder@example.com --name "Founder"
 *
 *   node scripts/bootstrap-super-admin.mjs --uid <firebase-uid> --name "Founder"
 *   node scripts/bootstrap-super-admin.mjs --email founder@example.com --dry-run
 *   node scripts/bootstrap-super-admin.mjs --help
 *
 * The user must already exist in Firebase Authentication (sign up once in the
 * V-Base app, or create the user in Firebase console > Authentication).
 */

import fs from "node:fs";
import process from "node:process";
import { createGoogleClient, loadServiceAccount, SCOPES } from "./lib/google-project.mjs";

const FLAGS = process.argv.slice(2);

function printHelp() {
  const text = fs.readFileSync(new URL(import.meta.url), "utf8");
  const match = text.match(/\/\*\*([\s\S]*?)\*\//);
  console.log(match ? match[1].replace(/^\s*\* ?/gm, "").trim() : "See scripts/bootstrap-super-admin.mjs");
}

function parseArgs(argv) {
  const out = { email: "", uid: "", name: "Super Admin", dryRun: false, help: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") out.help = true;
    else if (arg === "--dry-run") out.dryRun = true;
    else if (arg === "--email") out.email = String(argv[++i] || "").trim().toLowerCase();
    else if (arg === "--uid") out.uid = String(argv[++i] || "").trim();
    else if (arg === "--name") out.name = String(argv[++i] || "").trim().slice(0, 80) || "Super Admin";
    else if (arg.startsWith("--email=")) out.email = arg.slice(8).trim().toLowerCase();
    else if (arg.startsWith("--uid=")) out.uid = arg.slice(6).trim();
    else if (arg.startsWith("--name=")) out.name = arg.slice(7).trim().slice(0, 80) || "Super Admin";
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return out;
}

function firestoreFields(values) {
  const fields = {};
  for (const [key, value] of Object.entries(values)) {
    if (typeof value === "boolean") fields[key] = { booleanValue: value };
    else fields[key] = { stringValue: String(value ?? "") };
  }
  return { fields };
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
  if (!args.email && !args.uid) {
    console.error("Error: pass --email <address> or --uid <firebase-uid>.");
    console.error("Run with --help for usage.");
    process.exitCode = 2;
    return;
  }
  const projectId = process.env.FIREBASE_PROJECT_ID || "";
  if (!projectId) {
    console.error("Error: set FIREBASE_PROJECT_ID.");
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
  const identityBase = `https://identitytoolkit.googleapis.com/v1/projects/${projectId}`;
  const firestoreBase = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents`;

  let uid = args.uid;
  let email = args.email;
  let emailVerified = null;

  if (!uid) {
    console.log(`Looking up Firebase Auth user for ${email}…`);
    const lookup = await client.request("POST", `${identityBase}/accounts:lookup`, {
      scopes: SCOPES.firebaseAuth,
      body: { email: [email] },
      allowStatuses: [400, 404],
    });
    if (lookup.status === 400 || lookup.status === 404) {
      const reason = lookup.data?.error?.message || "lookup failed";
      console.error(`Error: could not look up ${email} (${reason}).`);
      if (/USER_NOT_FOUND|EMAIL_NOT_FOUND/i.test(reason)) {
        console.error("The user must sign up in the V-Base app first, or be created in Firebase console > Authentication.");
      } else {
        console.error("The service account needs Firebase Authentication admin rights (Admin SDK Administrator / Editor / Owner).");
      }
      process.exitCode = 1;
      return;
    }
    const users = lookup.data?.users || [];
    if (users.length === 0) {
      console.error(`Error: no Firebase Auth user found for ${email}.`);
      console.error("Ask the person to sign up in V-Base once, then run this command again.");
      process.exitCode = 1;
      return;
    }
    uid = String(users[0].localId || "");
    email = String(users[0].email || email);
    emailVerified = users[0].emailVerified === true;
    if (!uid) {
      console.error("Error: Firebase Auth lookup returned no UID.");
      process.exitCode = 1;
      return;
    }
  }

  console.log(`Project: ${projectId}`);
  console.log(`UID:     ${uid}`);
  console.log(`Email:   ${email || "(unknown; pass --email to record it)"}`);
  if (emailVerified === false) {
    console.log("Note: this email is not verified yet. The person must verify it before using workspace features.");
  }

  const existing = await client.request("GET", `${firestoreBase}/platform_admins/${encodeURIComponent(uid)}`, {
    scopes: SCOPES.firestore,
    allowStatuses: [404],
  });
  if (existing.status === 200 && existing.data?.fields?.active?.booleanValue === true && existing.data?.fields?.role?.stringValue === "owner") {
    console.log("\nAlready an active platform owner. No change made.");
    console.log("Sign in to V-Base and refresh access (or reload the page) to see the Super Admin area.");
    return;
  }

  if (args.dryRun) {
    console.log("\nDry run: would set platform_admins/{uid} with active: true and role: owner. No write made.");
    return;
  }

  const now = new Date().toISOString();
  const payload = firestoreFields({
    active: true,
    role: "owner",
    email: email || "",
    note: args.name || "Super Admin",
    createdAt: now,
    seededBy: "scripts/bootstrap-super-admin.mjs",
  });
  const mask = ["active", "role", "email", "note", "createdAt", "seededBy"].map((f) => `updateMask.fieldPaths=${f}`).join("&");
  await client.request("PATCH", `${firestoreBase}/platform_admins/${encodeURIComponent(uid)}?${mask}`, {
    scopes: SCOPES.firestore,
    body: payload,
  });

  console.log("\nSuper Admin access is active.");
  console.log("Next steps:");
  console.log("  1. Sign in to the V-Base frontend with this account.");
  console.log("  2. Reload the page (or press Refresh access in the account menu). The sidebar shows Super Admin.");
  console.log("  3. Manage further admins from Super Admin > Admins & users.");
}

main().catch((err) => {
  console.error(`\nFailed: ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
});
