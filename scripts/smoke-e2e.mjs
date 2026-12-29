#!/usr/bin/env node
/**
 * V-Base end-to-end smoke test against a REAL Firebase project and a deployed
 * Cloudflare Worker + Firebase Hosting site.
 *
 * What it does (each step uses the real API and Firebase services):
 *   1. Checks the public API endpoints (health, public config).
 *   2. Signs up three real Firebase Auth users (admin, workspace A owner,
 *      workspace B owner), proves unverified accounts are blocked, marks the
 *      emails verified through Firebase Auth admin REST, and refreshes tokens.
 *   3. Creates the first Super Admin by writing platform_admins/{uid} with the
 *      service account (the same thing you do once in the Firebase console).
 *   4. Onboards workspaces A and B; checks starter credits and duplicate
 *      onboarding rejection.
 *   5. Imports two test prospects as Super Admin, then searches them as
 *      workspace A and checks masked-only output.
 *   6. Unlocks, replays the same Idempotency-Key, reuses the key for another
 *      prospect (must conflict), re-unlocks with a new key (must be free), and
 *      races two different keys concurrently (exactly one charge).
 *   7. Adds the unlocked contact to CRM (idempotent), then checks tenant
 *      isolation: workspace B cannot read or change A's contact, sees no
 *      unlock, sees masked-only search, cannot switch workspace with
 *      X-Support-Org, unlocks the same prospect on its own wallet, and a forged
 *      orgId in a CRM create lands in B only.
 *   8. Checks Super Admin protection: normal users get 403 on admin routes;
 *      admin can list orgs, read config, grant and reverse credits, suspend
 *      and reactivate a workspace, and use time-limited support access
 *      (refused before grant and after revoke).
 *   9. Frontend hosting checks (can be skipped with --skip-frontend): landing
 *      page, asset loading, hero copy in the built bundle, API origin present
 *      in the bundle, SPA route fallbacks, security headers, and CORS preflight
 *      for the Hosting origin against the API.
 *
 * Cleanup: by default the script removes what it created (purges both test
 * workspaces through the admin API, deletes the two test prospects, the
 * platform_admins document and the three test users). It also increments
 * global platform stats and leaves platform_audit entries, which cannot be
 * removed by an API call. Use --keep-data to skip cleanup for debugging.
 *
 * Requirements:
 *   - Node.js 20 or newer (uses built-in fetch and WebCrypto-free RSA signing).
 *   - A deployed Worker with FIREBASE_SERVICE_ACCOUNT, FIREBASE_PROJECT_ID and
 *     ALLOWED_ORIGINS set, plus deployed Firestore rules and indexes.
 *   - A service-account key for the same Firebase project. The account needs
 *     Firestore access and Firebase Authentication admin rights (the console
 *     "Generate new private key" service account normally has these).
 *
 * Environment variables:
 *   FIREBASE_PROJECT_ID        Firebase project ID.
 *   FIREBASE_API_KEY           Firebase Web API key (Project settings > Web app).
 *   FIREBASE_SERVICE_ACCOUNT   Path to the service-account JSON file, or the
 *                              JSON itself (newlines may be escaped as \n).
 *                              GOOGLE_APPLICATION_CREDENTIALS is also accepted.
 *   VBASE_API_URL              Worker API base, e.g.
 *                              https://v-base.<subdomain>.workers.dev/api/v1
 *                              (/api/v1 is appended when missing).
 *   VBASE_SITE_URL             Firebase Hosting URL, e.g.
 *                              https://<project>.web.app
 *   SMOKE_EMAIL_DOMAIN         Optional email domain for test users
 *                              (default: example.com).
 *
 * Usage:
 *   node scripts/smoke-e2e.mjs
 *   node scripts/smoke-e2e.mjs --skip-frontend
 *   node scripts/smoke-e2e.mjs --keep-data
 */

import crypto from "node:crypto";
import fs from "node:fs";
import process from "node:process";

const FLAGS = new Set(process.argv.slice(2));
const SKIP_FRONTEND = FLAGS.has("--skip-frontend");
const KEEP_DATA = FLAGS.has("--keep-data") || process.env.SMOKE_KEEP_DATA === "1";

if (FLAGS.has("--help") || FLAGS.has("-h")) {
  const text = fs.readFileSync(new URL(import.meta.url), "utf8");
  const match = text.match(/\/\*\*([\s\S]*?)\*\//);
  console.log(match ? match[1].replace(/^\s*\* ?/gm, "").trim() : "See scripts/smoke-e2e.mjs");
  process.exit(0);
}

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

const missing = [];
const env = (name, fallback = "") => process.env[name] || fallback;
const PROJECT_ID = env("FIREBASE_PROJECT_ID");
const API_KEY = env("FIREBASE_API_KEY");
const RAW_API_URL = env("VBASE_API_URL");
const RAW_SITE_URL = env("VBASE_SITE_URL");
if (!PROJECT_ID) missing.push("FIREBASE_PROJECT_ID");
if (!API_KEY) missing.push("FIREBASE_API_KEY");
if (!env("FIREBASE_SERVICE_ACCOUNT") && !env("GOOGLE_APPLICATION_CREDENTIALS")) missing.push("FIREBASE_SERVICE_ACCOUNT (or GOOGLE_APPLICATION_CREDENTIALS)");
if (!RAW_API_URL) missing.push("VBASE_API_URL");
if (!RAW_SITE_URL && !SKIP_FRONTEND) missing.push("VBASE_SITE_URL (or pass --skip-frontend)");
if (missing.length) {
  console.error("Missing required environment variables:");
  for (const m of missing) console.error(`  - ${m}`);
  console.error("Run with --help for the full list and usage.");
  process.exit(2);
}

const API_BASE = (() => {
  const base = RAW_API_URL.replace(/\/+$/, "");
  return base.endsWith("/api/v1") ? base : `${base}/api/v1`;
})();
const SITE_URL = RAW_SITE_URL.replace(/\/+$/, "");
const EMAIL_DOMAIN = env("SMOKE_EMAIL_DOMAIN", "example.com");
const RUN_TAG = `smk${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`.toLowerCase().replace(/[^a-z0-9]/g, "");
const PASSWORD = `Smoke!${RUN_TAG}Aa1`;

const IDENTITY = "https://identitytoolkit.googleapis.com/v1";
const FIRESTORE = `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/(default)/documents`;

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

const results = [];
const created = {
  users: [],
  orgs: [],
  prospects: [],
  partners: [],
  extraDocs: [],
  adminUid: null,
};

let currentGroup = "";
function group(title) {
  currentGroup = title;
  console.log(`\n${title}`);
}

class SmokeAbort extends Error {}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function pass(name, fn) {
  try {
    const value = await fn();
    console.log(`  PASS  ${name}`);
    results.push({ ok: true, group: currentGroup, name });
    return value;
  } catch (err) {
    console.log(`  FAIL  ${name}`);
    console.log(`        ${err instanceof Error ? err.message : String(err)}`);
    results.push({ ok: false, group: currentGroup, name, error: err instanceof Error ? err.message : String(err) });
    throw err instanceof SmokeAbort ? err : new SmokeAbort("aborted");
  }
}

function warn(message) {
  console.log(`  WARN  ${message}`);
}

async function readJson(res) {
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  return { data, text };
}

async function fetchJson(url, init, label) {
  let res;
  try {
    res = await fetch(url, { ...init, signal: AbortSignal.timeout(45000) });
  } catch (err) {
    throw new Error(`${label}: network error (${err instanceof Error ? err.message : String(err)})`);
  }
  const { data, text } = await readJson(res);
  if (!res.ok) {
    const code = data?.error?.message || data?.error?.status || text.slice(0, 200);
    throw new Error(`${label}: HTTP ${res.status} from ${new URL(url).host} — ${code}`);
  }
  return data;
}

async function api(method, path, opts = {}) {
  const { token, key, headers = {}, body } = opts;
  const h = { ...headers };
  if (token) h.Authorization = `Bearer ${token}`;
  if (key) h["Idempotency-Key"] = key;
  if (body !== undefined) h["Content-Type"] = "application/json";
  let res;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      method,
      headers: h,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(45000),
    });
  } catch (err) {
    throw new Error(`${method} ${path}: network error (${err instanceof Error ? err.message : String(err)})`);
  }
  const { data, text } = await readJson(res);
  return { status: res.status, data, text, headers: res.headers };
}

function expectStatus(res, status, label) {
  if (res.status !== status) {
    const code = res.data?.error?.code || "";
    const message = res.data?.error?.message || res.text.slice(0, 200);
    throw new Error(`${label}: expected HTTP ${status}, got ${res.status}${code ? ` (${code})` : ""} — ${message}`);
  }
  return res.data;
}

function expectError(res, status, code, label) {
  const data = expectStatus(res, status, label);
  const actual = data?.error?.code;
  assert(actual === code, `${label}: expected error code ${code}, got ${actual || "(none)"}`);
  return data;
}

// ---------------------------------------------------------------------------
// Service account access (Firebase Auth admin REST + Firestore REST)
// ---------------------------------------------------------------------------

function loadServiceAccount() {
  const inline = env("FIREBASE_SERVICE_ACCOUNT");
  const pathOrInline = inline || env("GOOGLE_APPLICATION_CREDENTIALS");
  let raw;
  if (pathOrInline.trim().startsWith("{")) {
    raw = pathOrInline;
  } else {
    if (!fs.existsSync(pathOrInline)) throw new Error(`Service-account file not found: ${pathOrInline}`);
    raw = fs.readFileSync(pathOrInline, "utf8");
  }
  const parsed = JSON.parse(raw);
  if (!parsed.client_email || !parsed.private_key) throw new Error("Service-account JSON is missing client_email or private_key.");
  if (parsed.project_id && parsed.project_id !== PROJECT_ID) {
    throw new Error(`Service-account project_id (${parsed.project_id}) does not match FIREBASE_PROJECT_ID (${PROJECT_ID}).`);
  }
  return parsed;
}

const serviceAccount = (() => {
  try {
    return loadServiceAccount();
  } catch (err) {
    console.error(`Cannot load service account: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(2);
  }
})();

let cachedSaToken = null;
let cachedSaExpiry = 0;

async function saAccessToken() {
  if (cachedSaToken && Date.now() < cachedSaExpiry - 60_000) return cachedSaToken;
  const now = Math.floor(Date.now() / 1000);
  const b64 = (value) => Buffer.from(value).toString("base64url");
  const header = b64(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = b64(
    JSON.stringify({
      iss: serviceAccount.client_email,
      scope: [
        "https://www.googleapis.com/auth/datastore",
        "https://www.googleapis.com/auth/identitytoolkit",
        "https://www.googleapis.com/auth/firebase",
        "https://www.googleapis.com/auth/cloud-platform",
      ].join(" "),
      aud: serviceAccount.token_uri || "https://oauth2.googleapis.com/token",
      iat: now,
      exp: now + 3600,
    })
  );
  const signer = crypto.createSign("RSA-SHA256");
  signer.update(`${header}.${claims}`);
  const signature = signer.sign(serviceAccount.private_key, "base64url");
  const tokenUrl = serviceAccount.token_uri || "https://oauth2.googleapis.com/token";
  const data = await fetchJson(
    tokenUrl,
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion: `${header}.${claims}.${signature}`,
      }),
    },
    "Google OAuth token"
  );
  cachedSaToken = data.access_token;
  cachedSaExpiry = Date.now() + Number(data.expires_in || 3600) * 1000;
  return cachedSaToken;
}

async function saRequest(method, url, body, label) {
  const token = await saAccessToken();
  const res = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(45000),
  });
  const { data, text } = await readJson(res);
  if (!res.ok && res.status !== 404) {
    const message = data?.error?.message || text.slice(0, 300);
    throw new Error(
      `${label}: HTTP ${res.status} — ${message}` +
        (res.status === 403 ? " (give the service account Firestore + Firebase Auth admin permissions)" : "")
    );
  }
  return { status: res.status, data };
}

// ---------------------------------------------------------------------------
// Firebase Auth helpers (Identity Toolkit REST)
// ---------------------------------------------------------------------------

async function signUp(email) {
  const data = await fetchJson(
    `${IDENTITY}/accounts:signUp?key=${encodeURIComponent(API_KEY)}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password: PASSWORD, returnSecureToken: true }),
    },
    `Firebase sign-up ${email}`
  );
  const user = {
    email,
    uid: data.localId,
    idToken: data.idToken,
    refreshToken: data.refreshToken,
  };
  assert(user.uid && user.idToken && user.refreshToken, `Firebase sign-up ${email}: missing uid or tokens`);
  created.users.push(user);
  return user;
}

async function verifyEmail(user) {
  await saRequest(
    "POST",
    `${IDENTITY}/projects/${PROJECT_ID}/accounts:update`,
    { localId: user.uid, emailVerified: true },
    `Mark email verified for ${user.email}`
  );
  const tokenData = await fetchJson(
    `https://securetoken.googleapis.com/v1/token?key=${encodeURIComponent(API_KEY)}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: user.refreshToken }),
    },
    `Refresh token for ${user.email}`
  );
  assert(tokenData.id_token, `Refresh token for ${user.email}: no id_token returned`);
  user.idToken = tokenData.id_token;
  user.refreshToken = tokenData.refresh_token || user.refreshToken;
}

async function bootstrapPlatformAdmin(user) {
  const now = new Date().toISOString();
  await saRequest(
    "PATCH",
    `${FIRESTORE}/platform_admins/${user.uid}`,
    {
      fields: {
        active: { booleanValue: true },
        role: { stringValue: "owner" },
        email: { stringValue: user.email },
        note: { stringValue: `Smoke test bootstrap (${RUN_TAG})` },
        createdAt: { stringValue: now },
      },
    },
    "Create platform_admins document"
  );
  created.adminUid = user.uid;
}

// ---------------------------------------------------------------------------
// Test data (deterministic prospect IDs copied from api/src/lib/prospects.ts)
// ---------------------------------------------------------------------------

function hashKey(value) {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < value.length; i++) {
    const c = value.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 + c, 0x85ebca6b) >>> 0;
  }
  return (h1.toString(16).padStart(8, "0") + h2.toString(16).padStart(8, "0")).slice(0, 24);
}

function phoneKey(phone) {
  const d = String(phone || "").replace(/\D/g, "");
  return d.length >= 7 ? d.slice(-10) : "";
}

function prospectIdForEmail(email) {
  const value = String(email || "").trim().toLowerCase();
  return `p_${phoneKey(value).slice(0, 6)}${hashKey(value).slice(0, 16)}`;
}

const ALPHA = {
  fullName: `Smoke ${RUN_TAG} Alpha`,
  email: `smoke.${RUN_TAG}.alpha@${EMAIL_DOMAIN}`,
  phone: "+91 98765 43210",
  linkedinUrl: `https://www.linkedin.com/in/smoke-${RUN_TAG}-alpha`,
  title: "Head of Sales",
  company: `SmokeBase ${RUN_TAG}`,
  domain: `smoke-${RUN_TAG}.example.com`,
  industry: "Software",
  city: "Pune",
  country: "India",
  source: "smoke-test",
  verificationStatus: "unverified",
};
const BETA = {
  fullName: `Smoke ${RUN_TAG} Beta`,
  email: `smoke.${RUN_TAG}.beta@${EMAIL_DOMAIN}`,
  phone: "+91 91234 56789",
  linkedinUrl: `https://www.linkedin.com/in/smoke-${RUN_TAG}-beta`,
  title: "VP Marketing",
  company: `SmokeBase ${RUN_TAG}`,
  domain: `smoke-${RUN_TAG}.example.com`,
  industry: "Software",
  city: "Mumbai",
  country: "India",
  source: "smoke-test",
  verificationStatus: "unverified",
};

function onboardingPayload(label) {
  return {
    name: `Smoke Owner ${label}`,
    companyName: `Smoke Org ${label} ${RUN_TAG}`,
    industry: "Software",
    businessType: "B2B SaaS",
    intendedUsage: "Automated smoke test",
    teamSize: "2-10",
  };
}

// ---------------------------------------------------------------------------
// API flow
// ---------------------------------------------------------------------------

async function runApiFlow() {
  group("Public API");
  await pass("GET /health returns status ok", async () => {
    const res = await api("GET", "/health");
    const data = expectStatus(res, 200, "GET /health");
    assert(data.status === "ok", `health status is ${data.status}`);
  });
  await pass("GET /public/config returns manual payment mode and packages", async () => {
    const data = expectStatus(await api("GET", "/public/config"), 200, "GET /public/config");
    assert(data.config && data.config.paymentMode === "manual", `paymentMode is ${data.config?.paymentMode}`);
    assert(Array.isArray(data.config.packages) && data.config.packages.length > 0, "no packages in public config");
  });

  group("Signup and email verification");
  let adminUser;
  let ownerA;
  let ownerB;
  await pass("Reject an invalid ID token with 401 UNAUTHENTICATED", async () => {
    expectError(await api("GET", "/me", { token: "invalid-smoke-token" }), 401, "UNAUTHENTICATED", "GET /me with bad token");
  });
  await pass("Create admin, workspace A and workspace B users through Firebase Auth", async () => {
    adminUser = await signUp(`smoke.${RUN_TAG}.admin@${EMAIL_DOMAIN}`);
    ownerA = await signUp(`smoke.${RUN_TAG}.owner-a@${EMAIL_DOMAIN}`);
    ownerB = await signUp(`smoke.${RUN_TAG}.owner-b@${EMAIL_DOMAIN}`);
    assert(new Set([adminUser.uid, ownerA.uid, ownerB.uid]).size === 3, "test users do not have unique UIDs");
  });
  await pass("GET /me works and shows no workspace before onboarding", async () => {
    const data = expectStatus(await api("GET", "/me", { token: ownerA.idToken }), 200, "GET /me");
    assert(data.user?.uid === ownerA.uid, "user UID mismatch");
    assert(data.user?.email === ownerA.email, "user email mismatch");
    assert(data.org === null && data.role === null, "new user already has a workspace");
  });
  await pass("Unverified email is blocked from onboarding with 403 EMAIL_NOT_VERIFIED", async () => {
    const res = await api("POST", "/onboarding", { token: ownerA.idToken, body: onboardingPayload("A") });
    expectError(res, 403, "EMAIL_NOT_VERIFIED", "POST /onboarding unverified");
  });
  await pass("Verify emails in Firebase Auth and refresh tokens", async () => {
    await verifyEmail(adminUser);
    await verifyEmail(ownerA);
    await verifyEmail(ownerB);
  });

  group("Super Admin bootstrap, onboarding and admin access");
  await pass("Create platform_admins/{uid} for the admin user", async () => {
    await bootstrapPlatformAdmin(adminUser);
    const data = expectStatus(await api("GET", "/admin/overview", { token: adminUser.idToken }), 200, "GET /admin/overview");
    assert(data.stats && Array.isArray(data.orgs), "admin overview response is missing stats or orgs");
  });

  let orgA = "";
  let orgB = "";
  let orgAName = "";
  let orgBName = "";
  await pass("Workspace A onboards with starter credits and an owner membership", async () => {
    orgAName = onboardingPayload("A").companyName;
    const body = onboardingPayload("A");
    const data = expectStatus(await api("POST", "/onboarding", { token: ownerA.idToken, body }), 201, "POST /onboarding A");
    assert(data.orgId && data.orgId.length > 3, "no orgId returned");
    orgA = data.orgId;
    created.orgs.push({ id: orgA, name: orgAName });
    const me = expectStatus(await api("GET", "/me", { token: ownerA.idToken }), 200, "GET /me A");
    assert(me.org?.id === orgA, "GET /me does not show workspace A");
    assert(me.role === "owner", `expected role owner, got ${me.role}`);
    assert(me.wallet && me.wallet.balance === data.starterCredits, `wallet balance ${me.wallet?.balance} does not match starter credits ${data.starterCredits}`);
    assert(me.org.creditBalance === data.starterCredits, "org creditBalance does not match starter credits");
    if (data.starterCredits > 0) {
      const ledger = expectStatus(await api("GET", "/credits/ledger", { token: ownerA.idToken }), 200, "GET /credits/ledger A");
      assert(
        Array.isArray(ledger.entries) && ledger.entries.some((e) => e.type === "starter" && e.credits === data.starterCredits),
        "starter ledger entry not found"
      );
    }
  });
  await pass("Duplicate onboarding for workspace A is rejected with 409 ALREADY_IN_ORG", async () => {
    const res = await api("POST", "/onboarding", { token: ownerA.idToken, body: onboardingPayload("A") });
    expectError(res, 409, "ALREADY_IN_ORG", "POST /onboarding A again");
  });
  await pass("Workspace B onboards into a separate workspace", async () => {
    orgBName = onboardingPayload("B").companyName;
    const data = expectStatus(await api("POST", "/onboarding", { token: ownerB.idToken, body: onboardingPayload("B") }), 201, "POST /onboarding B");
    orgB = data.orgId;
    created.orgs.push({ id: orgB, name: orgBName });
    assert(orgA && orgB && orgA !== orgB, "workspace A and B have the same orgId");
    const me = expectStatus(await api("GET", "/me", { token: ownerB.idToken }), 200, "GET /me B");
    assert(me.org?.id === orgB && me.role === "owner", "workspace B membership is wrong");
  });
  await pass("Normal users cannot call Super Admin endpoints", async () => {
    expectError(await api("GET", "/admin/overview", { token: ownerA.idToken }), 403, "FORBIDDEN", "A GET /admin/overview");
    expectError(await api("GET", "/admin/orgs", { token: ownerB.idToken }), 403, "FORBIDDEN", "B GET /admin/orgs");
    expectError(
      await api("GET", `/admin/credits/ledger?orgId=${encodeURIComponent(orgA)}`, { token: ownerA.idToken }),
      403,
      "FORBIDDEN",
      "A GET /admin/credits/ledger"
    );
  });
  await pass("Normal users cannot import into the global prospect database", async () => {
    const res = await api("POST", "/import/execute", { token: ownerA.idToken, body: { type: "prospects", records: [ALPHA], confirm: true } });
    expectError(res, 403, "FORBIDDEN", "A POST /import/execute prospects");
  });

  group("Prospect import, masking and search");
  await pass("Super Admin sees both test workspaces with member counts and wallet data", async () => {
    const overview = expectStatus(await api("GET", "/admin/overview", { token: adminUser.idToken }), 200, "GET /admin/overview");
    const ids = overview.orgs.map((o) => o.id);
    assert(ids.includes(orgA) && ids.includes(orgB), "admin overview does not list both workspaces");
    const detail = expectStatus(await api("GET", `/admin/orgs/${orgA}`, { token: adminUser.idToken }), 200, "GET /admin/orgs/orgA");
    assert(detail.org?.id === orgA, "org detail returned the wrong workspace");
    assert(Array.isArray(detail.members) && detail.members.some((m) => m.uid === ownerA.uid), "workspace A members do not include owner A");
    const config = expectStatus(await api("GET", "/admin/config", { token: adminUser.idToken }), 200, "GET /admin/config");
    assert(config.config?.paymentMode === "manual", "admin config paymentMode is not manual");
  });

  const importedIds = [prospectIdForEmail(ALPHA.email), prospectIdForEmail(BETA.email)];
  await pass("Super Admin imports two test prospects and a repeat import is skipped", async () => {
    const first = expectStatus(
      await api("POST", "/import/execute", { token: adminUser.idToken, body: { type: "prospects", records: [ALPHA, BETA], confirm: true } }),
      200,
      "first prospect import"
    );
    assert(first.created === 2, `expected 2 created prospects, got ${first.created} (invalid ${first.invalid}, failed ${first.failed})`);
    for (const id of importedIds) created.prospects.push(id);
    const second = expectStatus(
      await api("POST", "/import/execute", { token: adminUser.idToken, body: { type: "prospects", records: [ALPHA, BETA], confirm: true } }),
      200,
      "repeat prospect import"
    );
    assert(second.created === 0, `repeat import created ${second.created} prospects`);
    assert(second.skippedDuplicates === 2, `repeat import skipped ${second.skippedDuplicates} duplicates, expected 2`);
  });

  let prospectA = null;
  let prospectB = null;
  let searchA = null;
  await pass("Workspace A search returns only masked test prospects and no protected values", async () => {
    const res = await api("GET", `/prospects?q=${encodeURIComponent(RUN_TAG)}&pageSize=10`, { token: ownerA.idToken });
    searchA = expectStatus(res, 200, "GET /prospects masked search");
    assert(Array.isArray(searchA.prospects), "search response has no prospects array");
    assert(searchA.prospects.length === 2, `expected 2 masked prospects for ${RUN_TAG}, got ${searchA.prospects.length} (deploy Firestore indexes?)`);
    prospectA = searchA.prospects.find((p) => String(p.maskedName).endsWith("A****"));
    prospectB = searchA.prospects.find((p) => String(p.maskedName).endsWith("B***"));
    assert(prospectA && prospectB, `could not find masked Alpha and Beta in: ${searchA.prospects.map((p) => p.maskedName).join(", ")}`);
    assert(prospectA.id === importedIds[0], "Alpha prospect ID does not match the deterministic ID");
    assert(prospectB.id === importedIds[1], "Beta prospect ID does not match the deterministic ID");
    const raw = res.text;
    for (const leaked of [ALPHA.email, BETA.email, ALPHA.phone, BETA.phone, `${RUN_TAG}-alpha`, `${RUN_TAG}-beta`, `Smoke ${RUN_TAG}`]) {
      assert(!raw.includes(leaked), `masked search response leaked protected value: ${leaked}`);
    }
    for (const p of searchA.prospects) {
      assert(!("email" in p) && !("phone" in p) && !("fullName" in p) && !("linkedinUrl" in p), "masked prospect object has a protected field");
      assert(p.emailMasked && p.emailMasked.includes("*"), "emailMasked is missing or not masked");
      assert(p.phoneMasked && p.phoneMasked.includes("XXXXX"), "phoneMasked is missing or not masked");
    }
  });

  // Make sure workspace A can pay for two unlocks.
  let unlockCost = 0;
  let balanceA = 0;
  await pass("Workspace A has enough credits for two unlocks (top-up through Super Admin if needed)", async () => {
    const credits = expectStatus(await api("GET", "/credits", { token: ownerA.idToken }), 200, "GET /credits A");
    unlockCost = credits.unlockCost;
    assert(unlockCost > 0, `unlock cost is ${unlockCost}`);
    balanceA = credits.wallet.balance;
    const needed = unlockCost * 2 - balanceA;
    if (needed > 0) {
      const adjust = expectStatus(
        await api("POST", "/admin/credits/adjust", {
          token: adminUser.idToken,
          body: { orgId: orgA, action: "grant", credits: needed, reason: `Smoke test top-up (${RUN_TAG})` },
        }),
        200,
        "admin top-up A"
      );
      assert(adjust.balance === balanceA + needed, "top-up balance mismatch");
      balanceA = adjust.balance;
    }
  });

  group("Unlock, replay and concurrency");
  await pass("Workspace A has an empty unlocked list before unlocking", async () => {
    const data = expectStatus(await api("GET", "/unlocked", { token: ownerA.idToken }), 200, "GET /unlocked A");
    assert(data.total === 0, `expected 0 unlocked prospects, got ${data.total}`);
  });

  const keyA1 = `smoke-${RUN_TAG}-unlock-a1`;
  let unlockedA1 = null;
  await pass("First unlock charges once and returns the full contact details", async () => {
    const res = await api("POST", `/prospects/${prospectA.id}/unlock`, {
      token: ownerA.idToken,
      key: keyA1,
      body: { idempotencyKey: keyA1 },
    });
    unlockedA1 = expectStatus(res, 200, "first unlock");
    assert(unlockedA1.ok === true, "unlock response ok is not true");
    assert(unlockedA1.alreadyUnlocked === false, "first unlock reported alreadyUnlocked");
    assert(unlockedA1.charged === unlockCost, `charged ${unlockedA1.charged} credits, expected ${unlockCost}`);
    assert(unlockedA1.balance === balanceA - unlockCost, `balance ${unlockedA1.balance}, expected ${balanceA - unlockCost}`);
    assert(unlockedA1.contact?.fullName === ALPHA.fullName, "unlocked fullName mismatch");
    assert(unlockedA1.contact?.email === ALPHA.email, "unlocked email mismatch");
    assert(unlockedA1.contact?.phone === ALPHA.phone, "unlocked phone mismatch");
    assert(unlockedA1.contact?.linkedinUrl === ALPHA.linkedinUrl, "unlocked LinkedIn URL mismatch");
    balanceA = unlockedA1.balance;
  });
  await pass("Replaying the same Idempotency-Key returns the prior result without a second charge", async () => {
    const res = await api("POST", `/prospects/${prospectA.id}/unlock`, {
      token: ownerA.idToken,
      key: keyA1,
      body: { idempotencyKey: keyA1 },
    });
    const replay = expectStatus(res, 200, "unlock replay");
    assert(replay.alreadyUnlocked === true, "replay did not report alreadyUnlocked");
    assert(replay.charged === 0, `replay charged ${replay.charged} credits`);
    assert(replay.balance === balanceA, `replay balance ${replay.balance}, expected ${balanceA}`);
    assert(replay.contact?.email === ALPHA.email, "replay did not return the unlocked contact");
  });
  await pass("Reusing the same Idempotency-Key for another prospect returns 409 IDEMPOTENCY_CONFLICT", async () => {
    const res = await api("POST", `/prospects/${prospectB.id}/unlock`, {
      token: ownerA.idToken,
      key: keyA1,
      body: { idempotencyKey: keyA1 },
    });
    expectError(res, 409, "IDEMPOTENCY_CONFLICT", "reused key on another prospect");
    const credits = expectStatus(await api("GET", "/credits", { token: ownerA.idToken }), 200, "GET /credits A");
    assert(credits.wallet.balance === balanceA, "balance changed after the rejected key reuse");
  });
  await pass("Unlocking the same prospect with a new key is free (already unlocked)", async () => {
    const key = `smoke-${RUN_TAG}-unlock-a2`;
    const res = await api("POST", `/prospects/${prospectA.id}/unlock`, {
      token: ownerA.idToken,
      key,
      body: { idempotencyKey: key },
    });
    const again = expectStatus(res, 200, "re-unlock with new key");
    assert(again.alreadyUnlocked === true, "already-unlocked prospect was not reported as alreadyUnlocked");
    assert(again.charged === 0, `already-unlocked prospect was charged ${again.charged} credits`);
    assert(again.balance === balanceA, "balance changed on already-unlocked unlock");
  });
  await pass("Two concurrent unlocks of the same prospect with different keys charge exactly once", async () => {
    const key1 = `smoke-${RUN_TAG}-race-1`;
    const key2 = `smoke-${RUN_TAG}-race-2`;
    const body = (key) => ({ token: ownerA.idToken, key, body: { idempotencyKey: key } });
    const [first, second] = await Promise.all([
      api("POST", `/prospects/${prospectB.id}/unlock`, body(key1)),
      api("POST", `/prospects/${prospectB.id}/unlock`, body(key2)),
    ]);
    const r1 = expectStatus(first, 200, "concurrent unlock 1");
    const r2 = expectStatus(second, 200, "concurrent unlock 2");
    assert(r1.charged + r2.charged === unlockCost, `concurrent unlocks charged ${r1.charged + r2.charged}, expected ${unlockCost}`);
    assert([r1, r2].filter((r) => r.alreadyUnlocked === true).length === 1, "expected exactly one alreadyUnlocked response");
    assert([r1, r2].filter((r) => r.alreadyUnlocked === false).length === 1, "expected exactly one new unlock response");
    assert(r1.balance === balanceA - unlockCost && r2.balance === balanceA - unlockCost, "concurrent unlock balances disagree");
    balanceA = r1.balance;
  });
  await pass("Credit ledger has exactly one unlock entry per prospect and one entry for the replay key", async () => {
    const ledger = expectStatus(await api("GET", "/credits/ledger", { token: ownerA.idToken }), 200, "GET /credits/ledger A");
    const entries = ledger.entries || [];
    const unlockEntries = entries.filter((e) => e.type === "unlock");
    assert(unlockEntries.length === 2, `expected 2 unlock ledger entries, got ${unlockEntries.length}`);
    assert(entries.filter((e) => e.reference === keyA1).length === 1, "the replay key has more than one ledger entry");
    const entryA1 = entries.find((e) => e.id === keyA1);
    assert(entryA1 && entryA1.type === "unlock" && entryA1.credits === unlockCost && entryA1.prospectId === prospectA.id, "ledger entry for key A1 is wrong");
    const wallet = expectStatus(await api("GET", "/credits", { token: ownerA.idToken }), 200, "GET /credits A");
    assert(wallet.wallet.balance === balanceA, `wallet balance ${wallet.wallet.balance} does not match ${balanceA}`);
  });
  await pass("Workspace A now lists 2 unlocked prospects with contact details", async () => {
    const data = expectStatus(await api("GET", "/unlocked?pageSize=20", { token: ownerA.idToken }), 200, "GET /unlocked A");
    assert(data.total === 2, `expected 2 unlocked prospects, got ${data.total}`);
    assert(data.contactVisible === true, "owner cannot see unlocked contact details");
    const entry = (data.entries || []).find((e) => e.prospectId === prospectA.id);
    assert(entry && entry.contact?.email === ALPHA.email, "unlocked list does not show Alpha's contact details");
  });

  let crmContactId = "";
  await pass("Adding the unlocked prospect to CRM works and is idempotent", async () => {
    const first = await api("POST", `/unlocked/${prospectA.id}/add-to-crm`, { token: ownerA.idToken });
    const data = expectStatus(first, 201, "add to CRM first time");
    crmContactId = data.contact?.id;
    assert(crmContactId, "add-to-crm did not return a contact ID");
    assert(data.contact?.email === ALPHA.email && data.contact?.fullName === ALPHA.fullName, "CRM contact is missing unlocked details");
    const again = expectStatus(await api("POST", `/unlocked/${prospectA.id}/add-to-crm`, { token: ownerA.idToken }), 200, "add to CRM again");
    assert(again.alreadyExists === true && again.contact?.id === crmContactId, "add-to-crm is not idempotent");
    const list = expectStatus(await api("GET", "/crm/contacts?pageSize=50", { token: ownerA.idToken }), 200, "GET /crm/contacts A");
    assert(list.total === 1 && list.items?.some((c) => c.id === crmContactId), "CRM contacts list does not contain the new contact");
  });

  group("Tenant isolation");
  await pass("Workspace B has zero unlocks and zero CRM contacts", async () => {
    const unlocked = expectStatus(await api("GET", "/unlocked", { token: ownerB.idToken }), 200, "GET /unlocked B");
    assert(unlocked.total === 0, `workspace B sees ${unlocked.total} unlocked prospects`);
    const contacts = expectStatus(await api("GET", "/crm/contacts", { token: ownerB.idToken }), 200, "GET /crm/contacts B");
    assert(contacts.total === 0, `workspace B sees ${contacts.total} CRM contacts`);
  });
  await pass("Workspace B sees only masked prospects and no protected values", async () => {
    const res = await api("GET", `/prospects?q=${encodeURIComponent(RUN_TAG)}&pageSize=10`, { token: ownerB.idToken });
    expectStatus(res, 200, "GET /prospects B");
    for (const leaked of [ALPHA.email, BETA.email, ALPHA.phone, BETA.phone, `${RUN_TAG}-alpha`, `Smoke ${RUN_TAG}`]) {
      assert(!res.text.includes(leaked), `workspace B search leaked protected value: ${leaked}`);
    }
  });
  await pass("Workspace B prospect detail stays locked after workspace A unlocked it", async () => {
    const res = await api("GET", `/prospects/${prospectA.id}`, { token: ownerB.idToken });
    const data = expectStatus(res, 200, "GET /prospects/:id B");
    assert(data.unlocked === false, "workspace B sees A's unlock");
    assert(data.contact === null, "workspace B received contact details before unlocking");
    assert(!res.text.includes(ALPHA.email) && !res.text.includes(ALPHA.fullName), "workspace B detail leaked protected values");
  });
  await pass("Workspace B cannot read or modify workspace A's CRM contact by ID", async () => {
    const get = await api("GET", `/crm/contacts/${crmContactId}`, { token: ownerB.idToken });
    expectError(get, 404, "NOT_FOUND", "B GET A's contact");
    assert(!get.text.includes(ALPHA.email), "404 response leaked contact data");
    const patch = await api("PATCH", `/crm/contacts/${crmContactId}`, { token: ownerB.idToken, body: { notes: "cross-tenant write" } });
    expectError(patch, 404, "NOT_FOUND", "B PATCH A's contact");
    const list = expectStatus(await api("GET", "/crm/contacts", { token: ownerB.idToken }), 200, "GET /crm/contacts B");
    assert(list.total === 0, "workspace B contact list changed after cross-tenant attempt");
  });
  await pass("Non-admin X-Support-Org header cannot switch workspace", async () => {
    const data = expectStatus(await api("GET", "/me", { token: ownerB.idToken, headers: { "X-Support-Org": orgA } }), 200, "GET /me B with header");
    assert(data.org?.id === orgB && data.member?.supportAccess !== true, "non-admin switched workspace with X-Support-Org");
  });
  await pass("Workspace B unlocks the same prospect independently on its own wallet", async () => {
    const before = expectStatus(await api("GET", "/credits", { token: ownerB.idToken }), 200, "GET /credits B");
    let balanceB = before.wallet.balance;
    const cost = before.unlockCost;
    assert(cost > 0, `unlock cost is ${cost}`);
    if (balanceB < cost) {
      const needed = cost - balanceB;
      const adjust = expectStatus(
        await api("POST", "/admin/credits/adjust", {
          token: adminUser.idToken,
          body: { orgId: orgB, action: "grant", credits: needed, reason: `Smoke test top-up (${RUN_TAG})` },
        }),
        200,
        "admin top-up B"
      );
      assert(adjust.balance === balanceB + needed, "top-up B balance mismatch");
      balanceB = adjust.balance;
    }
    const keyB1 = `smoke-${RUN_TAG}-unlock-b1`;
    const res = await api("POST", `/prospects/${prospectA.id}/unlock`, {
      token: ownerB.idToken,
      key: keyB1,
      body: { idempotencyKey: keyB1 },
    });
    const data = expectStatus(res, 200, "B unlock");
    assert(data.alreadyUnlocked === false, "workspace B was marked alreadyUnlocked from workspace A's unlock");
    assert(data.charged === cost, `workspace B charged ${data.charged}, expected ${cost}`);
    assert(data.balance === balanceB - cost, "workspace B balance is wrong after unlock");
    assert(data.contact?.email === ALPHA.email, "workspace B did not receive the unlocked contact");
    const list = expectStatus(await api("GET", "/unlocked", { token: ownerB.idToken }), 200, "GET /unlocked B");
    assert(list.total === 1, `workspace B unlocked total is ${list.total}, expected 1`);
    const creditsA = expectStatus(await api("GET", "/credits", { token: ownerA.idToken }), 200, "GET /credits A");
    assert(creditsA.wallet.balance === balanceA, "workspace A balance changed after workspace B activity");
  });
  await pass("Forged orgId in a CRM create is ignored and the record lands in workspace B only", async () => {
    const res = await api("POST", "/crm/contacts", {
      token: ownerB.idToken,
      body: { fullName: "Forged Org Contact", email: `forged.${RUN_TAG}@${EMAIL_DOMAIN}`, orgId: orgA },
    });
    const data = expectStatus(res, 201, "B create contact with forged orgId");
    assert(data.id, "created contact has no id");
    expectError(await api("GET", `/crm/contacts/${data.id}`, { token: ownerA.idToken }), 404, "NOT_FOUND", "A reads forged contact");
    const listA = expectStatus(await api("GET", "/crm/contacts", { token: ownerA.idToken }), 200, "GET /crm/contacts A");
    assert(listA.total === 1 && listA.items?.[0]?.id === crmContactId, "forged contact appeared in workspace A");
  });

  group("Super Admin operations and support access");
  await pass("Super Admin support access requires an active grant and is refused after revoke", async () => {
    expectError(
      await api("GET", "/me", { token: adminUser.idToken, headers: { "X-Support-Org": orgA } }),
      403,
      "NO_SUPPORT_GRANT",
      "admin support access before grant"
    );
    const grant = expectStatus(
      await api("POST", `/admin/orgs/${orgA}/support-grants`, {
        token: adminUser.idToken,
        body: { reason: "Smoke test support access", minutes: 5 },
      }),
      200,
      "create support grant"
    );
    assert(grant.ok === true && grant.grant?.uid === adminUser.uid, "support grant response is wrong");
    const me = expectStatus(await api("GET", "/me", { token: adminUser.idToken, headers: { "X-Support-Org": orgA } }), 200, "admin with support grant");
    assert(me.org?.id === orgA, "support access opened the wrong workspace");
    assert(me.member?.supportAccess === true && me.isPlatformAdmin === true, "support access flags are missing");
    const overviewDuringSupport = expectStatus(
      await api("GET", "/admin/overview", { token: adminUser.idToken, headers: { "X-Support-Org": orgA } }),
      200,
      "admin endpoint during owner support access"
    );
    assert(overviewDuringSupport.stats && Array.isArray(overviewDuringSupport.orgs), "owner lost platform admin access while viewing a workspace");
    expectStatus(await api("DELETE", `/admin/orgs/${orgA}/support-grants`, { token: adminUser.idToken }), 200, "revoke support grant");
    expectError(
      await api("GET", "/me", { token: adminUser.idToken, headers: { "X-Support-Org": orgA } }),
      403,
      "NO_SUPPORT_GRANT",
      "admin support access after revoke"
    );
  });

  let balanceB = 0;
  await pass("Super Admin credit grant and reversal change and restore the workspace B wallet", async () => {
    const credits = expectStatus(await api("GET", "/credits", { token: ownerB.idToken }), 200, "GET /credits B");
    balanceB = credits.wallet.balance;
    const adjust = expectStatus(
      await api("POST", "/admin/credits/adjust", {
        token: adminUser.idToken,
        body: { orgId: orgB, action: "grant", credits: 7, reason: `Smoke test grant (${RUN_TAG})` },
      }),
      200,
      "admin grant"
    );
    assert(adjust.balance === balanceB + 7 && adjust.previousBalance === balanceB, "grant balance is wrong");
    assert(adjust.ledgerId, "grant did not return a ledger ID");
    const afterGrant = expectStatus(await api("GET", "/credits", { token: ownerB.idToken }), 200, "GET /credits B after grant");
    assert(afterGrant.wallet.balance === balanceB + 7, "workspace B does not see the granted credits");
    const ledger = expectStatus(await api("GET", "/credits/ledger", { token: ownerB.idToken }), 200, "GET /credits/ledger B");
    const entry = (ledger.entries || []).find((e) => e.id === adjust.ledgerId);
    assert(entry && entry.type === "admin_grant" && entry.credits === 7, "grant ledger entry is wrong or missing");
    const reverse = expectStatus(
      await api("POST", "/admin/credits/reverse", {
        token: adminUser.idToken,
        body: { orgId: orgB, ledgerId: adjust.ledgerId, reason: "Smoke test grant reversal" },
      }),
      200,
      "admin reverse grant"
    );
    assert(reverse.balance === balanceB && reverse.reversalId, "reversal did not restore the balance");
    expectError(
      await api("POST", "/admin/credits/reverse", {
        token: adminUser.idToken,
        body: { orgId: orgB, ledgerId: adjust.ledgerId, reason: "Smoke test second reversal" },
      }),
      409,
      "ALREADY_REVERSED",
      "second reversal of the same entry"
    );
    const afterReverse = expectStatus(await api("GET", "/credits", { token: ownerB.idToken }), 200, "GET /credits B after reversal");
    assert(afterReverse.wallet.balance === balanceB, "workspace B balance is not restored after reversal");
  });
  await pass("Super Admin can suspend and reactivate workspace B", async () => {
    expectStatus(await api("PATCH", `/admin/orgs/${orgB}`, { token: adminUser.idToken, body: { status: "suspended" } }), 200, "suspend B");
    expectError(await api("GET", "/me", { token: ownerB.idToken }), 403, "WORKSPACE_SUSPENDED", "B /me while suspended");
    expectStatus(await api("PATCH", `/admin/orgs/${orgB}`, { token: adminUser.idToken, body: { status: "active" } }), 200, "reactivate B");
    const me = expectStatus(await api("GET", "/me", { token: ownerB.idToken }), 200, "B /me after reactivation");
    assert(me.org?.id === orgB && me.org?.status === "active", "workspace B is not active after reactivation");
  });
  await pass("Admin org detail, analytics and support grant list reflect the test workspaces", async () => {
    const detail = expectStatus(await api("GET", `/admin/orgs/${orgB}`, { token: adminUser.idToken }), 200, "GET /admin/orgs/orgB");
    assert(detail.wallet?.balance === balanceB, `admin sees balance ${detail.wallet?.balance}, expected ${balanceB}`);
    const detailA = expectStatus(await api("GET", `/admin/orgs/${orgA}`, { token: adminUser.idToken }), 200, "GET /admin/orgs/orgA");
    assert(detailA.grants?.some((g) => g.uid === adminUser.uid && g.revokedAt), "revoked support grant is not recorded");
    expectStatus(await api("GET", "/admin/analytics", { token: adminUser.idToken }), 200, "GET /admin/analytics");
  });
  group("CRM tools parity (products, quotes, campaigns, sequences, search, merge, tags, views, scoring, automation)");
  let productId = "";
  let quoteId = "";
  await pass("Products, quotes, campaigns and sequences can be created and listed", async () => {
    const product = expectStatus(await api("POST", "/crm/products", { token: ownerA.idToken, body: { name: `Smoke Product ${RUN_TAG}`, price: 1499, currency: "INR", taxPercent: 18, sku: `SKU-${RUN_TAG}` } }), 201, "create product");
    productId = product.id;
    assert(productId && product.tokens === undefined, "product missing id or leaked internal tokens");
    const quote = expectStatus(await api("POST", "/crm/quotes", { token: ownerA.idToken, body: { title: `Smoke Quote ${RUN_TAG}`, quoteNumber: `Q-${RUN_TAG}`, company: "Alpha", status: "Draft", subtotal: 1500, taxPercent: 18, total: 1770 } }), 201, "create quote");
    quoteId = quote.id;
    assert(quoteId, "quote missing id");
    expectStatus(await api("POST", "/crm/campaigns", { token: ownerA.idToken, body: { name: `Smoke Campaign ${RUN_TAG}`, channel: "Email", status: "Draft", audienceTag: "smoke" } }), 201, "create campaign");
    expectStatus(await api("POST", "/crm/sequences", { token: ownerA.idToken, body: { name: `Smoke Sequence ${RUN_TAG}`, status: "Draft", stepsCount: 2, stepsText: "Day 1 intro; Day 3 follow-up" } }), 201, "create sequence");
    const products = expectStatus(await api("GET", `/crm/products?pageSize=50&q=${encodeURIComponent(RUN_TAG)}`, { token: ownerA.idToken }), 200, "list products");
    assert(products.items?.some((p) => p.id === productId), "created product not listed");
    const quotes = expectStatus(await api("GET", `/crm/quotes?pageSize=50&q=${encodeURIComponent(RUN_TAG)}`, { token: ownerA.idToken }), 200, "list quotes");
    assert(quotes.items?.some((q) => q.id === quoteId), "created quote not listed");
    const campaigns = expectStatus(await api("GET", "/crm/campaigns?pageSize=50", { token: ownerA.idToken }), 200, "list campaigns");
    assert(campaigns.total >= 1, "created campaign not listed");
    const sequences = expectStatus(await api("GET", "/crm/sequences?pageSize=50", { token: ownerA.idToken }), 200, "list sequences");
    assert(sequences.total >= 1, "created sequence not listed");
  });
  await pass("Duplicate contacts are detected, merged into the primary, and the duplicate is removed", async () => {
    const dup = expectStatus(await api("POST", "/crm/contacts", { token: ownerA.idToken, body: { fullName: "Duplicate Alpha", email: ALPHA.email, allowDuplicate: true, tags: [`smoke-${RUN_TAG}`] } }), 201, "create duplicate contact");
    const groups = expectStatus(await api("GET", "/crm/duplicates", { token: ownerA.idToken }), 200, "GET duplicates");
    const group = (groups.groups || []).find((g) => g.entity === "contacts" && g.records?.some((r) => r.id === dup.id) && g.records?.some((r) => r.id === crmContactId));
    assert(group, "duplicate contact pair was not detected");
    assert(group.records.every((r) => r.tokens === undefined), "duplicates leaked internal tokens");
    expectStatus(await api("POST", "/crm/merge", { token: ownerA.idToken, body: { collection: "contacts", primaryId: crmContactId, duplicateId: dup.id } }), 200, "merge duplicate contact");
    expectError(await api("GET", `/crm/contacts/${dup.id}`, { token: ownerA.idToken }), 404, "NOT_FOUND", "merged duplicate still exists");
    const primary = expectStatus(await api("GET", `/crm/contacts/${crmContactId}`, { token: ownerA.idToken }), 200, "merged primary contact");
    assert(primary.item?.email === ALPHA.email && (primary.item?.tags || []).includes(`smoke-${RUN_TAG}`), "merged primary lost email or tags");
  });
  await pass("Cross-record search returns matches without internal fields", async () => {
    const res = expectStatus(await api("GET", `/crm/search?q=${encodeURIComponent(RUN_TAG)}`, { token: ownerA.idToken }), 200, "GET /crm/search");
    assert(res.total >= 2, `expected search matches, got ${res.total}`);
    assert((res.results.products || []).some((p) => p.id === productId), "search did not return the created product");
    assert(JSON.stringify(res).includes("Smoke Product") && !JSON.stringify(res.results).includes("\"tokens\""), "search response missing product or leaked tokens");
  });
  await pass("Reports, quality, scoring, tags, automation and saved views endpoints work", async () => {
    const reports = expectStatus(await api("GET", "/crm/reports", { token: ownerA.idToken }), 200, "GET reports");
    assert(reports.counts?.contacts >= 1 && Array.isArray(reports.insights) && reports.insights.length > 0, "reports payload incomplete");
    const quality = expectStatus(await api("GET", "/crm/quality", { token: ownerA.idToken }), 200, "GET quality");
    assert(quality.summary?.total >= 1 && Array.isArray(quality.items), "quality payload incomplete");
    const scoring = expectStatus(await api("GET", "/crm/scoring", { token: ownerA.idToken }), 200, "GET scoring");
    assert(scoring.method === "rule-based" && scoring.items?.length >= 1, "scoring payload incomplete");
    const tags = expectStatus(await api("GET", "/crm/tags", { token: ownerA.idToken }), 200, "GET tags");
    assert(tags.tags.some((t) => t.tag === `smoke-${RUN_TAG}`), "tag not listed");
    const rename = expectStatus(await api("POST", "/crm/tags/rename", { token: ownerA.idToken, body: { from: `smoke-${RUN_TAG}`, to: `smoke-renamed-${RUN_TAG}` } }), 200, "rename tag");
    assert(rename.updated >= 1, "tag rename updated no records");
    const del = expectStatus(await api("POST", "/crm/tags/delete", { token: ownerA.idToken, body: { tag: `smoke-renamed-${RUN_TAG}` } }), 200, "delete tag");
    assert(del.updated >= 1, "tag delete updated no records");
    const createdView = expectStatus(await api("POST", "/crm/saved-views", { token: ownerA.idToken, body: { name: `Smoke view ${RUN_TAG}`, entity: "leads", query: "alpha", filterKey: "status", filterValue: "New" } }), 201, "create saved view");
    const views = expectStatus(await api("GET", "/crm/saved-views", { token: ownerA.idToken }), 200, "list saved views");
    assert(views.views.some((v) => v.id === createdView.id), "saved view not listed");
    expectStatus(await api("DELETE", `/crm/saved-views/${createdView.id}`, { token: ownerA.idToken }), 200, "delete saved view");
    const auto = expectStatus(await api("GET", "/crm/automation", { token: ownerA.idToken }), 200, "GET automation");
    assert(auto.rules?.length >= 4, "automation rules missing");
    const off = expectStatus(await api("PUT", "/crm/automation", { token: ownerA.idToken, body: { automationEnabled: false, autoFollowUpDays: 2 } }), 200, "disable automation");
    assert(off.settings.automationEnabled === false && off.settings.autoFollowUpDays === 2, "automation settings not saved");
    expectStatus(await api("PUT", "/crm/automation", { token: ownerA.idToken, body: { automationEnabled: true, autoFollowUpDays: 3 } }), 200, "restore automation");
  });
  await pass("CRM tools are tenant isolated", async () => {
    const bReports = expectStatus(await api("GET", "/crm/reports", { token: ownerB.idToken }), 200, "GET reports B");
    assert(bReports.counts?.contacts === 1 && bReports.counts?.opportunities === 0, "workspace B reports include workspace A data");
    const bSearch = expectStatus(await api("GET", `/crm/search?q=${encodeURIComponent(RUN_TAG)}`, { token: ownerB.idToken }), 200, "GET search B");
    assert((bSearch.results.products || []).length === 0 && (bSearch.results.accounts || []).length === 0, "workspace B search returned workspace A products");
    const bDuplicates = expectStatus(await api("GET", "/crm/duplicates", { token: ownerB.idToken }), 200, "GET duplicates B");
    assert((bDuplicates.groups || []).length === 0, "workspace B sees workspace A duplicate groups");
  });
  await runReferralFlow({ adminUser, ownerA, ownerB, orgA, orgB });
}

// ---------------------------------------------------------------------------
// Referral partner, commission, wallet and withdrawal flow
// ---------------------------------------------------------------------------

function decodeFsValue(v) {
  if (!v) return null;
  if ("stringValue" in v) return v.stringValue;
  if ("booleanValue" in v) return v.booleanValue;
  if ("integerValue" in v) return Number(v.integerValue);
  if ("doubleValue" in v) return Number(v.doubleValue);
  return null;
}

function decodeFsFields(fields) {
  return Object.fromEntries(Object.entries(fields || {}).map(([k, v]) => [k, decodeFsValue(v)]));
}

async function saQueryDocs(collectionId, field, value, allDescendants = false) {
  const url = `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/(default)/documents:runQuery`;
  const res = await saRequest(
    "POST",
    url,
    {
      structuredQuery: {
        from: [{ collectionId, ...(allDescendants ? { allDescendants: true } : {}) }],
        where: { fieldFilter: { field: { fieldPath: field }, op: "EQUAL", value: { stringValue: value } } },
      },
    },
    `query ${collectionId} by ${field}`
  );
  return (res.data || [])
    .filter((row) => row.document)
    .map((row) => ({ name: row.document.name, fields: decodeFsFields(row.document.fields) }));
}

async function saDeleteDocs(rows, label) {
  for (const row of rows) {
    await saRequest("DELETE", `https://firestore.googleapis.com/v1/${row.name}`, undefined, `delete ${label}`);
  }
}

async function saListCollectionIds(parentPath) {
  const ids = [];
  let pageToken = null;
  do {
    const body = { pageSize: 100 };
    if (pageToken) body.pageToken = pageToken;
    const res = await saRequest("POST", `${FIRESTORE}/${parentPath}:listCollectionIds`, body, "list collection ids");
    if (res.status === 404) break;
    ids.push(...(res.data?.collectionIds || []));
    pageToken = res.data?.nextPageToken || null;
  } while (pageToken);
  return ids;
}

async function saDeleteTree(parentPath) {
  // Recursively delete every document and subcollection under a document path.
  let collectionIds = [];
  try {
    collectionIds = await saListCollectionIds(parentPath);
  } catch (err) {
    // ignore
  }
  for (const cid of collectionIds) {
    const collPath = `${parentPath}/${cid}`;
    let pageToken = null;
    do {
      const url = `${FIRESTORE}/${collPath}?pageSize=500${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ""}`;
      const res = await saRequest("GET", url, undefined, "list docs for cleanup");
      if (res.status === 404) break;
      const docs = res.data?.documents || [];
      for (const doc of docs) {
        const relative = doc.name.split("/documents/")[1];
        await saDeleteTree(relative);
        await saRequest("DELETE", `https://firestore.googleapis.com/v1/${doc.name}`, undefined, "delete cleanup doc");
      }
      pageToken = res.data?.nextPageToken || null;
      if (docs.length < 500) break;
    } while (pageToken);
  }
}

function referralPhone(suffix) {
  const n = (parseInt(hashKey(`${RUN_TAG}:${suffix}`).slice(0, 8), 16) % 900000000) + 100000000;
  return `+91 9${n}`;
}

function referralLead(suffix, overrides = {}) {
  return {
    companyName: `ReferralCo ${RUN_TAG} ${suffix}`,
    website: `https://ref-${RUN_TAG}-${suffix}.example.com`,
    industry: "Software",
    companySize: "11-50",
    country: "India",
    state: "Maharashtra",
    city: "Pune",
    contactName: `Ref ${suffix} ${RUN_TAG}`,
    jobTitle: "VP Sales",
    email: `lead.${RUN_TAG}.${suffix}@${EMAIL_DOMAIN}`,
    phone: referralPhone(suffix),
    linkedinUrl: `https://www.linkedin.com/in/ref-${RUN_TAG}-${suffix}`,
    source: "Public company website and consented business contact (smoke test)",
    description: "Smoke-test referral lead",
    category: "Software",
    dataSourceDeclaration: true,
    privacyNoticeAcknowledged: true,
    prohibitedDataConfirmed: true,
    ...overrides,
  };
}

function expectedCommissionUnits(ref, tierId, category, credits) {
  const tier = (ref.tiers || []).find((t) => t.id === tierId) || (ref.tiers || [])[0];
  let rateBps = typeof (ref.categoryRates || {})[category] === "number" ? ref.categoryRates[category] : tier ? tier.commissionBps : ref.defaultCommissionBps;
  rateBps = Math.min(10000, Math.max(0, Math.round(Number.isFinite(rateBps) ? rateBps : 0)));
  const totalUnits = Math.max(0, Math.round(credits)) * 100;
  let units = Math.floor((totalUnits * rateBps) / 10000);
  if (!ref.allowFractionalCredits) units = Math.floor(units / 100) * 100;
  if (typeof ref.minCommissionUnits === "number" && ref.minCommissionUnits > 0) units = Math.max(units, Math.round(ref.minCommissionUnits));
  if (typeof ref.maxCommissionUnits === "number" && ref.maxCommissionUnits >= 0) units = Math.min(units, Math.round(ref.maxCommissionUnits));
  units = Math.min(Math.max(0, units), totalUnits);
  return { units, totalUnits, retainedUnits: totalUnits - units, rateBps };
}

async function runReferralFlow({ adminUser, ownerA, ownerB, orgA, orgB }) {
  group("Referral partner onboarding and approval");
  const p1Email = `smoke.${RUN_TAG}.partner1@${EMAIL_DOMAIN}`;
  const p2Email = `smoke.${RUN_TAG}.partner2@${EMAIL_DOMAIN}`;
  const cEmail = `smoke.${RUN_TAG}.owner-c@${EMAIL_DOMAIN}`;
  let p1User, p2User, cUser;
  await pass("Create and verify two partner users and a third workspace user", async () => {
    p1User = await signUp(p1Email);
    p2User = await signUp(p2Email);
    cUser = await signUp(cEmail);
    await verifyEmail(p1User);
    await verifyEmail(p2User);
    await verifyEmail(cUser);
    created.extraDocs.push(`partner_uids/${p1User.uid}`, `partner_uids/${p2User.uid}`, `users/${p1User.uid}`, `users/${p2User.uid}`);
  });

  const registerBody = (name) => ({
    name,
    phone: "+91 9000000000",
    companyName: `Partner Co ${RUN_TAG}`,
    country: "India",
    city: "Pune",
    acceptPartnerTerms: true,
    dataSourceDeclaration: true,
    privacyNoticeAcknowledged: true,
  });
  let p1, p2;
  await pass("Partner registration requires declarations and creates a pending profile with a unique ID", async () => {
    const missing = registerBody("Partner One");
    delete missing.acceptPartnerTerms;
    expectStatus(await api("POST", "/partner/register", { token: p1User.idToken, body: missing }), 400, "register without declaration");
    const res = await api("POST", "/partner/register", { token: p1User.idToken, body: registerBody("Partner One") });
    const data = expectStatus(res, 201, "register partner 1");
    p1 = data.partner;
    assert(p1?.id && data.partnerCode, "partner ID or code missing");
    assert(/^VP-[A-Z0-9]{6}$/.test(data.partnerCode), `unexpected partner code ${data.partnerCode}`);
    assert(data.status === "pending", `new partner status is ${data.status}`);
    created.partners.push({ id: p1.id, uid: p1User.uid });
    const me = expectStatus(await api("GET", "/me", { token: p1User.idToken }), 200, "GET /me partner 1");
    assert(me.partner?.id === p1.id && me.partner?.status === "pending", "/me does not expose the pending partner profile");
    expectError(await api("POST", "/partner/leads", { token: p1User.idToken, body: referralLead("one") }), 403, "PARTNER_NOT_ACTIVE", "pending partner submits lead");
  });
  await pass("Admin approves partner 1 and partner 2; pending partner cannot submit leads", async () => {
    expectStatus(await api("PATCH", `/admin/partners/${p1.id}/status`, { token: adminUser.idToken, body: { status: "active", reason: "Smoke approval" } }), 200, "approve partner 1");
    const reg = expectStatus(await api("POST", "/partner/register", { token: p2User.idToken, body: registerBody("Partner Two") }), 201, "register partner 2");
    p2 = reg.partner;
    assert(p2?.id && p2.id !== p1.id, "partner 2 ID is missing or duplicates partner 1");
    created.partners.push({ id: p2.id, uid: p2User.uid });
    expectStatus(await api("PATCH", `/admin/partners/${p2.id}/status`, { token: adminUser.idToken, body: { status: "active", reason: "Smoke approval" } }), 200, "approve partner 2");
    const me1 = expectStatus(await api("GET", "/partner/me", { token: p1User.idToken }), 200, "GET /partner/me after approval");
    assert(me1.partner.status === "active", `partner 1 status is ${me1.partner.status}`);
  });

  group("Lead submission, duplicate detection, attribution and CSV import");
  const lead1Data = referralLead("one");
  const lead2Data = referralLead("two");
  const lead3Data = referralLead("three");
  let lead1, lead2, lead3, lead4;
  await pass("Partner 1 submits a lead, admin reviews attribution, and admin approval publishes a masked prospect", async () => {
    const res = await api("POST", "/partner/leads", { token: p1User.idToken, body: { ...lead1Data, contributorId: p1.id } });
    const data = expectStatus(res, 201, "submit lead 1");
    assert(data.lead?.status === "submitted" && data.duplicate === false, `lead 1 status ${data.lead?.status} duplicate ${data.duplicate}`);
    assert(data.lead.contributorId === p1.id && data.lead.email === lead1Data.email.toLowerCase(), "lead 1 contributor or email mismatch");
    lead1 = data.lead;
    created.extraDocs.push(`partner_leads/${lead1.id}`);
    const detail = expectStatus(await api("GET", `/admin/partner-leads/${lead1.id}`, { token: adminUser.idToken }), 200, "admin lead detail");
    assert(detail.lead.contributorId === p1.id && detail.partner?.id === p1.id, "original contributor attribution is missing");
    const approved = expectStatus(
      await api("PATCH", `/admin/partner-leads/${lead1.id}`, { token: adminUser.idToken, body: { status: "approved", reason: "Smoke approval" } }),
      200,
      "approve lead 1"
    );
    assert(approved.prospectId, "approved lead has no prospectId");
    lead1.prospectId = approved.prospectId;
    created.prospects.push(lead1.prospectId);
    const after = expectStatus(await api("GET", `/admin/partner-leads/${lead1.id}`, { token: adminUser.idToken }), 200, "admin lead detail after approval");
    assert(after.attribution?.locked === true && after.attribution?.partnerId === p1.id && after.attribution?.status === "active", "immutable attribution record is wrong");
    assert(after.lead.status === "approved" && after.lead.prospectId === lead1.prospectId, "lead is not linked to its prospect");
  });
  await pass("Approval alone creates no partner earnings", async () => {
    const me = expectStatus(await api("GET", "/partner/me", { token: p1User.idToken }), 200, "GET /partner/me after approval");
    assert(me.wallet.lifetimeUnits === 0 && me.wallet.pendingUnits === 0 && me.wallet.approvedUnits === 0, "approval generated earnings");
    assert(me.ledger.filter((e) => e.type === "contributor_commission").length === 0, "commission ledger has an entry before any unlock");
  });
  await pass("Partner 2 submitting the same contact or domain is marked Duplicate and cannot see partner 1's lead", async () => {
    const dup = expectStatus(await api("POST", "/partner/leads", { token: p2User.idToken, body: lead1Data }), 201, "duplicate lead submission");
    assert(dup.duplicate === true && dup.lead?.status === "duplicate", `duplicate lead status is ${dup.lead?.status}`);
    assert(dup.lead.duplicateOf === lead1.id, "duplicateOf does not point at the original lead");
    created.extraDocs.push(`partner_leads/${dup.lead.id}`);
    expectError(await api("GET", `/partner/leads/${lead1.id}`, { token: p2User.idToken }), 404, "NOT_FOUND", "partner 2 reads partner 1 lead");
    const p2Leads = expectStatus(await api("GET", "/partner/leads", { token: p2User.idToken }), 200, "partner 2 leads");
    assert(!p2Leads.leads.some((l) => l.id === lead1.id), "partner 2 sees partner 1's lead");
    const p2Export = await api("GET", "/partner/export?type=leads", { token: p2User.idToken });
    expectStatus(p2Export, 200, "partner 2 export");
    assert(!p2Export.text.includes(lead1.id), "partner 2 export leaked partner 1's original lead record");
    const p2Me = expectStatus(await api("GET", "/partner/me", { token: p2User.idToken }), 200, "partner 2 wallet");
    assert(p2Me.wallet.lifetimeUnits === 0 && p2Me.wallet.pendingUnits === 0, "partner 2 wallet received another partner's earnings");
  });
  await pass("CSV bulk import accepts a unique lead and marks a duplicate; rejection releases the claim", async () => {
    const bulk = expectStatus(
      await api("POST", "/partner/leads/bulk", {
        token: p1User.idToken,
        body: { records: [lead3Data, lead1Data], dataSourceDeclaration: true, privacyNoticeAcknowledged: true, prohibitedDataConfirmed: true },
      }),
      201,
      "bulk lead import"
    );
    assert(bulk.total === 2 && bulk.failed === 0 && bulk.duplicates === 1, `bulk result total=${bulk.total} duplicates=${bulk.duplicates} failed=${bulk.failed}`);
    const createdRow = bulk.results.find((r) => r.ok && r.status === "submitted");
    const dupRow = bulk.results.find((r) => r.ok && r.duplicate === true);
    assert(createdRow && dupRow, "bulk import results are missing submitted or duplicate rows");
    lead3 = { id: createdRow.id, prospectId: "" };
    created.extraDocs.push(`partner_leads/${createdRow.id}`, `partner_leads/${dupRow.id}`);
    expectStatus(await api("PATCH", `/admin/partner-leads/${lead3.id}`, { token: adminUser.idToken, body: { status: "rejected", reason: "Smoke reject" } }), 200, "reject lead 3");
    const rejected = expectStatus(await api("GET", `/partner/leads/${lead3.id}`, { token: p1User.idToken }), 200, "partner reads rejected lead");
    assert(rejected.lead.status === "rejected", `lead 3 status is ${rejected.lead.status}`);
    const resubmit = expectStatus(await api("POST", "/partner/leads", { token: p1User.idToken, body: lead3Data }), 201, "resubmit rejected lead");
    assert(resubmit.duplicate === false && resubmit.lead.status === "submitted", "rejected lead registry claim was not released");
    lead4 = resubmit.lead;
    created.extraDocs.push(`partner_leads/${lead4.id}`);
  });

  group("Contact masking, unlock settlement and commission");
  let refConfig;
  let unlockCost;
  await pass("Approved partner lead is searchable but masked, with no protected contact data and locked detail", async () => {
    const cfg = expectStatus(await api("GET", "/admin/config", { token: adminUser.idToken }), 200, "GET /admin/config");
    refConfig = cfg.config.referral;
    assert(refConfig && typeof refConfig.defaultCommissionBps === "number", "referral configuration is missing");
    const credits = expectStatus(await api("GET", "/credits", { token: ownerA.idToken }), 200, "GET /credits A");
    unlockCost = credits.unlockCost;
    assert(unlockCost > 0, `unlock cost is ${unlockCost}`);
    const search = await api("GET", `/prospects?q=${encodeURIComponent(RUN_TAG)}&pageSize=50`, { token: ownerB.idToken });
    const data = expectStatus(search, 200, "masked search for partner lead");
    const item = (data.prospects || []).find((p) => p.id === lead1.prospectId);
    assert(item, "approved partner lead not found in prospect search");
    for (const leaked of [lead1Data.email, lead1Data.phone, lead1Data.contactName]) {
      assert(!search.text.includes(leaked), `masked search leaked protected value: ${leaked}`);
    }
    assert(!("email" in item) && !("phone" in item) && !("fullName" in item), "masked prospect has a protected field");
    assert(String(item.emailMasked).includes("*") && String(item.phoneMasked).includes("X"), "masked fields are not masked");
    const detailRes = await api("GET", `/prospects/${lead1.prospectId}`, { token: ownerB.idToken });
    const detail = expectStatus(detailRes, 200, "locked prospect detail");
    assert(detail.unlocked === false && detail.contact === null, "prospect detail exposed contact before unlock");
    assert(!detailRes.text.includes(lead1Data.email) && !detailRes.text.includes(lead1Data.contactName), "locked detail leaked protected contact data");
  });
  await pass("Direct client Firestore reads of wallets and partner data are denied by rules", async () => {
    const walletRes = await fetch(`${FIRESTORE}/orgs/${orgA}/wallet/current?key=${encodeURIComponent(API_KEY)}`, {
      headers: { Authorization: `Bearer ${ownerA.idToken}` },
      signal: AbortSignal.timeout(30000),
    });
    assert([401, 403].includes(walletRes.status), `client wallet read returned HTTP ${walletRes.status}`);
    const partnerRes = await fetch(`${FIRESTORE}/partners/${p1.id}/wallet/current?key=${encodeURIComponent(API_KEY)}`, {
      headers: { Authorization: `Bearer ${p1User.idToken}` },
      signal: AbortSignal.timeout(30000),
    });
    assert([401, 403].includes(partnerRes.status), `client partner wallet read returned HTTP ${partnerRes.status}`);
    const orgRes = await fetch(`${FIRESTORE}/partners/${p1.id}?key=${encodeURIComponent(API_KEY)}`, {
      headers: { Authorization: `Bearer ${p1User.idToken}` },
      signal: AbortSignal.timeout(30000),
    });
    assert([401, 403].includes(orgRes.status), `client partner profile read returned HTTP ${orgRes.status}`);
  });
  await pass("Unauthorized roles cannot call partner or admin referral endpoints", async () => {
    expectError(await api("GET", "/partner/me", { token: "invalid-smoke-token" }), 401, "UNAUTHENTICATED", "invalid token partner me");
    expectError(await api("GET", "/admin/referrals/overview"), 401, "UNAUTHENTICATED", "no token admin referral overview");
    expectError(await api("GET", "/partner/leads", { token: ownerA.idToken }), 404, "PARTNER_NOT_FOUND", "customer calls partner leads");
    expectError(await api("GET", "/admin/partners", { token: p1User.idToken }), 403, "FORBIDDEN", "partner calls admin partners");
    expectError(await api("GET", "/admin/referrals/export?type=partners", { token: p1User.idToken }), 403, "FORBIDDEN", "partner calls admin export");
  });
  let beforeA1;
  let expected1;
  let firstUnlock;
  await pass("A paid customer unlock deducts credits, reveals contact only after success, and credits the original contributor once", async () => {
    const credits = expectStatus(await api("GET", "/credits", { token: ownerA.idToken }), 200, "GET /credits A");
    if (credits.wallet.balance < unlockCost) {
      expectStatus(
        await api("POST", "/admin/credits/adjust", {
          token: adminUser.idToken,
          body: { orgId: orgA, action: "grant", credits: unlockCost - credits.wallet.balance, reason: `Referral smoke top-up (${RUN_TAG})` },
        }),
        200,
        "top-up A for referral unlock"
      );
    }
    const balBefore = expectStatus(await api("GET", "/credits", { token: ownerA.idToken }), 200, "GET /credits A before unlock");
    beforeA1 = balBefore.wallet.balance;
    const meBefore = expectStatus(await api("GET", "/partner/me", { token: p1User.idToken }), 200, "partner me before unlock");
    const key = `referral-${RUN_TAG}-unlock-1`;
    const res = await api("POST", `/prospects/${lead1.prospectId}/unlock`, { token: ownerA.idToken, key, body: { idempotencyKey: key } });
    firstUnlock = expectStatus(res, 200, "unlock partner lead 1");
    assert(firstUnlock.alreadyUnlocked === false && firstUnlock.charged === unlockCost, "unlock charge is wrong");
    assert(firstUnlock.balance === beforeA1 - unlockCost, "customer balance did not decrease by unlock cost");
    assert(firstUnlock.contact?.email === lead1Data.email && firstUnlock.contact?.phone === lead1Data.phone, "unlocked contact details are wrong");
    const meAfter = expectStatus(await api("GET", "/partner/me", { token: p1User.idToken }), 200, "partner me after unlock");
    expected1 = expectedCommissionUnits(refConfig, meAfter.partner.tier, lead1Data.category, unlockCost);
    assert(expected1.units > 0, `expected commission is zero (rate ${expected1.rateBps})`);
    assert(meAfter.wallet.lifetimeUnits === meBefore.wallet.lifetimeUnits + expected1.units, `lifetime earnings ${meAfter.wallet.lifetimeUnits} != expected ${meBefore.wallet.lifetimeUnits + expected1.units}`);
    if (refConfig.commissionApprovalRequired) {
      assert(meAfter.wallet.pendingUnits === meBefore.wallet.pendingUnits + expected1.units, `pending earnings ${meAfter.wallet.pendingUnits} != expected ${meBefore.wallet.pendingUnits + expected1.units}`);
      assert(meAfter.wallet.approvedUnits === meBefore.wallet.approvedUnits, "pending commission was immediately approved");
    } else {
      assert(meAfter.wallet.approvedUnits === meBefore.wallet.approvedUnits + expected1.units, `approved earnings ${meAfter.wallet.approvedUnits} != expected ${meBefore.wallet.approvedUnits + expected1.units}`);
    }
    const earnings = expectStatus(await api("GET", "/partner/earnings", { token: p1User.idToken }), 200, "partner earnings");
    const commissions = earnings.ledger.filter((e) => e.type === "contributor_commission" && e.leadId === lead1.prospectId);
    assert(commissions.length === 1, `expected 1 commission entry for lead 1, got ${commissions.length}`);
    const c = commissions[0];
    assert(c.commissionUnits === expected1.units && c.partnerEarningsUnits === expected1.units, "commission units are wrong");
    assert(c.commissionRateBps === expected1.rateBps, "commission rate snapshot is wrong");
    assert(c.creditsDeducted === unlockCost && c.unlockId, "commission is missing unlock reference");
    assert(!("platformRetainedUnits" in c), "partner ledger exposed platform retained share");
    assert(!("orgId" in c) && !("customerUserId" in c), "partner ledger leaked org or customer IDs");
    const ledger = expectStatus(await api("GET", "/credits/ledger", { token: ownerA.idToken }), 200, "customer credit ledger");
    const unlockEntry = ledger.entries.find((e) => e.type === "unlock" && e.prospectId === lead1.prospectId);
    assert(unlockEntry && unlockEntry.partnerId === p1.id && unlockEntry.commissionUnits === expected1.units && unlockEntry.platformRetainedUnits === expected1.retainedUnits && unlockEntry.commissionRateBps === expected1.rateBps, "customer unlock ledger settlement is wrong");
    const me2 = expectStatus(await api("GET", "/partner/me", { token: p2User.idToken }), 200, "partner 2 wallet after unlock");
    assert(me2.wallet.lifetimeUnits === 0 && me2.wallet.pendingUnits === 0 && me2.wallet.approvedUnits === 0, "partner 2 wallet was credited for partner 1's lead");
    const locked = expectStatus(await api("GET", `/prospects/${lead1.prospectId}`, { token: ownerB.idToken }), 200, "workspace B lead detail");
    assert(locked.unlocked === false && locked.contact === null, "workspace B saw workspace A's unlock");
  });
  await pass("Commission approval moves pending earnings to approved without rewriting the commission", async () => {
    const before = expectStatus(await api("GET", "/partner/me", { token: p1User.idToken }), 200, "partner me before approve");
    if (refConfig.commissionApprovalRequired) {
      const queue = expectStatus(await api("GET", "/admin/commissions?status=pending", { token: adminUser.idToken }), 200, "pending commissions");
      const entry = queue.commissions.find((e) => e.partnerId === p1.id && e.leadId === lead1.prospectId);
      assert(entry, "pending commission not found in admin queue");
      created.extraDocs.push(`partners/${p1.id}/ledger/${entry.id}`, `partners/${p1.id}/ledger/apr_${entry.id}`);
      expectStatus(await api("POST", `/admin/partners/${p1.id}/commissions/${entry.id}/approve`, { token: adminUser.idToken, body: { reason: "Smoke approve commission" } }), 200, "approve commission");
      const after = expectStatus(await api("GET", "/partner/me", { token: p1User.idToken }), 200, "partner me after approve");
      assert(after.wallet.pendingUnits === before.wallet.pendingUnits - expected1.units, "pending units did not decrease on approval");
      assert(after.wallet.approvedUnits === before.wallet.approvedUnits + expected1.units, "approved units did not increase on approval");
      assert(after.wallet.lifetimeUnits === before.wallet.lifetimeUnits, "approval changed lifetime earnings");
    } else {
      const queue = expectStatus(await api("GET", "/admin/commissions?status=approved", { token: adminUser.idToken }), 200, "approved commissions");
      const entry = queue.commissions.find((e) => e.partnerId === p1.id && e.leadId === lead1.prospectId);
      assert(entry, "auto-approved commission not found");
      created.extraDocs.push(`partners/${p1.id}/ledger/${entry.id}`, `partners/${p1.id}/ledger/apr_${entry.id}`);
      const again = expectStatus(await api("POST", `/admin/partners/${p1.id}/commissions/${entry.id}/approve`, { token: adminUser.idToken, body: { reason: "Smoke duplicate approval" } }), 200, "approve already approved commission");
      assert(again.alreadyApproved === true, "duplicate commission approval was not idempotent");
    }
  });

  group("Concurrent unlocks, duplicate commission prevention and refund reversal");
  await pass("Partner 1 submits and admin approves lead 2", async () => {
    const sub = expectStatus(await api("POST", "/partner/leads", { token: p1User.idToken, body: lead2Data }), 201, "submit lead 2");
    lead2 = sub.lead;
    created.extraDocs.push(`partner_leads/${lead2.id}`);
    const appr = expectStatus(await api("PATCH", `/admin/partner-leads/${lead2.id}`, { token: adminUser.idToken, body: { status: "approved", reason: "Smoke approve lead 2" } }), 200, "approve lead 2");
    lead2.prospectId = appr.prospectId;
    created.prospects.push(lead2.prospectId);
  });
  await pass("Concurrent unlock attempts on a partner lead charge once and create exactly one commission", async () => {
    const credits = expectStatus(await api("GET", "/credits", { token: ownerB.idToken }), 200, "GET /credits B");
    if (credits.wallet.balance < unlockCost) {
      expectStatus(
        await api("POST", "/admin/credits/adjust", {
          token: adminUser.idToken,
          body: { orgId: orgB, action: "grant", credits: unlockCost - credits.wallet.balance, reason: `Referral smoke top-up B (${RUN_TAG})` },
        }),
        200,
        "top-up B for concurrent referral unlock"
      );
    }
    const before = expectStatus(await api("GET", "/credits", { token: ownerB.idToken }), 200, "GET /credits B before race");
    const balanceBefore = before.wallet.balance;
    const p1Before = expectStatus(await api("GET", "/partner/me", { token: p1User.idToken }), 200, "partner me before race");
    const expected2 = expectedCommissionUnits(refConfig, p1Before.partner.tier, lead2Data.category, unlockCost);
    const k1 = `referral-${RUN_TAG}-race-1`;
    const k2 = `referral-${RUN_TAG}-race-2`;
    const [r1, r2] = await Promise.all([
      api("POST", `/prospects/${lead2.prospectId}/unlock`, { token: ownerB.idToken, key: k1, body: { idempotencyKey: k1 } }),
      api("POST", `/prospects/${lead2.prospectId}/unlock`, { token: ownerB.idToken, key: k2, body: { idempotencyKey: k2 } }),
    ]);
    const d1 = expectStatus(r1, 200, "concurrent referral unlock 1");
    const d2 = expectStatus(r2, 200, "concurrent referral unlock 2");
    assert(d1.charged + d2.charged === unlockCost, `concurrent unlocks charged ${d1.charged + d2.charged}`);
    assert([d1, d2].filter((d) => d.alreadyUnlocked === false).length === 1, "expected exactly one new unlock");
    assert(d1.balance === balanceBefore - unlockCost && d2.balance === balanceBefore - unlockCost, "concurrent balances disagree");
    const newUnlock = d1.alreadyUnlocked === false ? d1 : d2;
    const p1After = expectStatus(await api("GET", "/partner/me", { token: p1User.idToken }), 200, "partner me after race");
    assert(p1After.wallet.lifetimeUnits === p1Before.wallet.lifetimeUnits + expected2.units, "commission was not credited exactly once");
    const ledgers = expectStatus(await api("GET", "/partner/earnings", { token: p1User.idToken }), 200, "partner earnings after race");
    const forLead2 = ledgers.ledger.filter((e) => e.type === "contributor_commission" && e.leadId === lead2.prospectId);
    assert(forLead2.length === 1, `expected 1 commission for lead 2, got ${forLead2.length}`);
    const replay = expectStatus(await api("POST", `/prospects/${lead2.prospectId}/unlock`, { token: ownerB.idToken, key: newUnlock.ledgerId, body: { idempotencyKey: newUnlock.ledgerId } }), 200, "replay referral unlock");
    assert(replay.alreadyUnlocked === true && replay.charged === 0, "replay charged or unlocked again");
    const afterReplay = expectStatus(await api("GET", "/partner/earnings", { token: p1User.idToken }), 200, "partner earnings after replay");
    assert(afterReplay.ledger.filter((e) => e.type === "contributor_commission" && e.leadId === lead2.prospectId).length === 1, "replay created a duplicate commission");
    const lockedForA = expectStatus(await api("GET", `/prospects/${lead2.prospectId}`, { token: ownerA.idToken }), 200, "workspace A lead 2 detail");
    assert(lockedForA.unlocked === false && lockedForA.contact === null, "workspace A saw workspace B's unlock");
    lead2.newUnlock = newUnlock;
    lead2.balanceBefore = balanceBefore;
    lead2.expected = expected2.units;
    lead2.afterReplayBalance = balanceBefore - unlockCost;
  });
  await pass("Refunding an unlock restores customer credits and reverses its commission once; reversed commission cannot be approved", async () => {
    const meBefore = expectStatus(await api("GET", "/partner/me", { token: p1User.idToken }), 200, "partner me before reversal");
    const rev = await api("POST", "/admin/credits/reverse", {
      token: adminUser.idToken,
      body: { orgId: orgB, ledgerId: lead2.newUnlock.ledgerId, reason: "Smoke refund and commission reversal" },
    });
    const reversed = expectStatus(rev, 200, "reverse unlock ledger entry");
    assert(reversed.balance === lead2.balanceBefore, `reversal balance ${reversed.balance} != ${lead2.balanceBefore}`);
    assert(reversed.commissionReversedUnits === lead2.expected, `reversed commission ${reversed.commissionReversedUnits} != ${lead2.expected}`);
    const meAfter = expectStatus(await api("GET", "/partner/me", { token: p1User.idToken }), 200, "partner me after reversal");
    assert(meAfter.wallet.reversedUnits === meBefore.wallet.reversedUnits + lead2.expected, "reversed units did not increase");
    assert(meAfter.wallet.lifetimeUnits === meBefore.wallet.lifetimeUnits, "reversal changed lifetime earnings");
    if (refConfig.commissionApprovalRequired) {
      assert(meAfter.wallet.pendingUnits === meBefore.wallet.pendingUnits - lead2.expected, "pending units did not decrease on reversal");
    } else {
      assert(meAfter.wallet.approvedUnits === meBefore.wallet.approvedUnits - lead2.expected, "approved units did not decrease on reversal");
    }
    const earnings = expectStatus(await api("GET", "/partner/earnings", { token: p1User.idToken }), 200, "partner earnings after reversal");
    const reversalEntry = earnings.ledger.find((e) => e.type === "reversal" && e.leadId === lead2.prospectId);
    assert(reversalEntry && reversalEntry.partnerEarningsUnits === -lead2.expected && reversalEntry.relatedId, "partner reversal ledger entry is wrong or missing");
    const queue = expectStatus(await api("GET", "/admin/commissions", { token: adminUser.idToken }), 200, "all commissions after reversal");
    const comm = queue.commissions.find((c) => c.partnerId === p1.id && c.leadId === lead2.prospectId);
    assert(comm && comm.commissionStatus === "reversed", `commission status is ${comm?.commissionStatus}`);
    created.extraDocs.push(`partners/${p1.id}/ledger/${comm.id}`, `partners/${p1.id}/ledger/apr_${comm.id}`, `partners/${p1.id}/ledger/rev_${comm.id}`);
    if (comm.approvalId) created.extraDocs.push(`partners/${p1.id}/ledger/${comm.approvalId}`);
    if (comm.reversalId) created.extraDocs.push(`partners/${p1.id}/ledger/${comm.reversalId}`);
    expectError(await api("POST", `/admin/partners/${p1.id}/commissions/${comm.id}/approve`, { token: adminUser.idToken, body: { reason: "Approve reversed commission" } }), 409, "ALREADY_REVERSED", "approve reversed commission");
    const unlockedB = expectStatus(await api("GET", "/unlocked", { token: ownerB.idToken }), 200, "B unlocked after refund");
    assert(!unlockedB.entries.some((e) => e.prospectId === lead2.prospectId), "refunded unlock is still listed as unlocked");
  });

  group("Withdrawals, payout privacy, support tickets and admin controls");
  let payoutP1 = { method: "bank", accountHolderName: "Partner One", bankName: "HDFC Bank", accountNumber: "123456789012", ifsc: "HDFC0001234" };
  let withdrawal1;
  await pass("Payout details are stored securely and only masked summaries are returned to the partner", async () => {
    const res = await api("PUT", "/partner/payout", { token: p1User.idToken, body: payoutP1 });
    const data = expectStatus(res, 200, "save partner payout");
    assert(data.payout?.method === "bank" && data.payout?.accountNumberMasked?.endsWith("9012"), "masked payout summary is wrong");
    assert(!res.text.includes(payoutP1.accountNumber) && !res.text.includes(payoutP1.ifsc), "payout response leaked full bank details");
    const getRes = await api("GET", "/partner/payout", { token: p1User.idToken });
    const got = expectStatus(getRes, 200, "get partner payout");
    assert(got.configured === true && !getRes.text.includes(payoutP1.accountNumber), "partner payout GET leaked full details");
    expectStatus(await api("PUT", "/partner/payout", { token: p2User.idToken, body: { ...payoutP1, accountHolderName: "Partner Two" } }), 200, "save partner 2 payout");
  });
  await pass("Withdrawal validation enforces payout, minimum threshold, balance and wallet freeze", async () => {
    const min = refConfig.minWithdrawalPaise;
    const bad = await api("POST", "/partner/withdrawals", { token: p1User.idToken, body: { amountPaise: Math.max(1, min - 1) } });
    expectError(bad, 400, "BELOW_MINIMUM_WITHDRAWAL", "below-minimum withdrawal");
    const wd = expectStatus(await api("GET", "/partner/withdrawals", { token: p1User.idToken }), 200, "partner withdrawals before request");
    const tooMuch = await api("POST", "/partner/withdrawals", { token: p1User.idToken, body: { amountPaise: Math.max(min, wd.wallet.availablePaise + 1) } });
    expectError(tooMuch, 402, "INSUFFICIENT_WITHDRAWABLE_BALANCE", "over-balance withdrawal");
    const noReason = await api("POST", `/admin/partners/${p1.id}/wallet/adjust`, { token: adminUser.idToken, body: { action: "grant", units: 100, reason: "" } });
    expectStatus(noReason, 400, "admin adjustment without reason");
    const rate = refConfig.creditToInrPaise;
    const reserveNeeded = Math.ceil((min * 100) / rate);
    const grant = Math.max(0, reserveNeeded - wd.wallet.availableUnits) + 1000;
    const adj = expectStatus(await api("POST", `/admin/partners/${p1.id}/wallet/adjust`, { token: adminUser.idToken, body: { action: "grant", units: grant, reason: "Smoke withdrawal liquidity grant" } }), 200, "grant partner wallet units");
    if (adj.ledgerId) created.extraDocs.push(`partners/${p1.id}/ledger/${adj.ledgerId}`);
    assert(adj.wallet.availableUnits >= reserveNeeded, "grant did not provide enough withdrawable units");
    expectStatus(await api("POST", `/admin/partners/${p2.id}/wallet/freeze`, { token: adminUser.idToken, body: { frozen: true, reason: "Smoke fraud review" } }), 200, "freeze partner 2 wallet");
    expectError(await api("POST", "/partner/withdrawals", { token: p2User.idToken, body: { amountPaise: min } }), 403, "WALLET_FROZEN", "frozen partner withdrawal");
    expectStatus(await api("POST", `/admin/partners/${p2.id}/wallet/freeze`, { token: adminUser.idToken, body: { frozen: false, reason: "Smoke review complete" } }), 200, "unfreeze partner 2 wallet");
    const again = expectStatus(await api("GET", "/partner/withdrawals", { token: p1User.idToken }), 200, "partner withdrawals after grant");
    const beforeReq = again.wallet;
    const req = expectStatus(await api("POST", "/partner/withdrawals", { token: p1User.idToken, body: { amountPaise: min } }), 201, "request minimum withdrawal");
    assert(req.status === "pending" && req.reservedUnits === reserveNeeded, "withdrawal request response is wrong");
    withdrawal1 = { id: req.id, amountPaise: min, reservedUnits: reserveNeeded, availableBefore: beforeReq.availablePaise, unitsBefore: beforeReq.availableUnits, reservedBefore: beforeReq.reservedUnits, rate };
    created.extraDocs.push(`partner_withdrawals/${req.id}`, `partner_withdrawals/${req.id}/private/payout`, `partners/${p1.id}/ledger/wdreq_${req.id}`);
    const afterReq = expectStatus(await api("GET", "/partner/withdrawals", { token: p1User.idToken }), 200, "partner withdrawals after request");
    assert(afterReq.wallet.reservedUnits === beforeReq.reservedUnits + reserveNeeded, "reserved units did not increase");
    assert(afterReq.wallet.availableUnits === beforeReq.availableUnits - reserveNeeded, "available units did not decrease");
    assert(afterReq.wallet.availablePaise < beforeReq.availablePaise, "available INR did not decrease");
    const p2List = expectStatus(await api("GET", "/partner/withdrawals", { token: p2User.idToken }), 200, "partner 2 withdrawals");
    assert(!p2List.withdrawals.some((w) => w.id === req.id), "partner 2 can see partner 1's withdrawal");
  });
  await pass("Admin reviews full payout privately, approves, requires a payment reference and marks the withdrawal paid", async () => {
    const detailRes = await api("GET", `/admin/withdrawals/${withdrawal1.id}`, { token: adminUser.idToken });
    const detail = expectStatus(detailRes, 200, "admin withdrawal detail");
    assert(detail.payout?.accountNumber === payoutP1.accountNumber, "admin cannot view full payout details");
    const approve = expectStatus(await api("PATCH", `/admin/withdrawals/${withdrawal1.id}`, { token: adminUser.idToken, body: { status: "approved", reason: "Smoke approve withdrawal" } }), 200, "approve withdrawal");
    created.extraDocs.push(`partners/${p1.id}/ledger/wdapprove_${withdrawal1.id}`);
    assert(approve.status === "approved", "withdrawal approval status is wrong");
    expectError(await api("PATCH", `/admin/withdrawals/${withdrawal1.id}`, { token: adminUser.idToken, body: { status: "paid", reason: "Missing ref" } }), 400, "PAYMENT_REFERENCE_REQUIRED", "mark paid without reference");
    const ref = `SMOKE-PAYOUT-${RUN_TAG}`;
    expectStatus(await api("PATCH", `/admin/withdrawals/${withdrawal1.id}`, { token: adminUser.idToken, body: { status: "paid", reason: "Manual bank transfer", paymentReference: ref } }), 200, "mark withdrawal paid");
    created.extraDocs.push(`partners/${p1.id}/ledger/wdpaid_${withdrawal1.id}`);
    const list = await api("GET", "/partner/withdrawals", { token: p1User.idToken });
    const data = expectStatus(list, 200, "partner withdrawals after paid");
    const w = data.withdrawals.find((x) => x.id === withdrawal1.id);
    assert(w?.status === "paid" && w?.paymentReference === ref && w?.paidAt, "partner does not see paid withdrawal or reference");
    assert(!list.text.includes(payoutP1.accountNumber), "partner withdrawals list leaked full payout account number");
    assert(data.wallet.reservedUnits === withdrawal1.reservedBefore, "reserved units were not released on payment");
    assert(data.wallet.paidPaise >= withdrawal1.amountPaise, "paid total did not increase");
    const exportRes = await api("GET", "/partner/export?type=withdrawals", { token: p1User.idToken });
    expectStatus(exportRes, 200, "partner withdrawals CSV");
    assert(!exportRes.text.includes(payoutP1.accountNumber), "partner withdrawals CSV leaked full payout details");
    assert(exportRes.text.includes(withdrawal1.id) && exportRes.text.includes(ref), "partner withdrawals CSV is missing the paid withdrawal");
  });
  await pass("Partner support tickets are isolated and admin can reply", async () => {
    const createdTicket = expectStatus(await api("POST", "/partner/tickets", { token: p1User.idToken, body: { subject: `Smoke ticket ${RUN_TAG}`, message: "Please review my payout details." } }), 201, "create partner ticket");
    const id = createdTicket.id;
    created.extraDocs.push(`partner_tickets/${id}`);
    const ticket = expectStatus(await api("GET", `/partner/tickets/${id}`, { token: p1User.idToken }), 200, "partner ticket detail");
    for (const m of ticket.messages || []) created.extraDocs.push(`partner_tickets/${id}/messages/${m.id}`);
    expectError(await api("GET", `/partner/tickets/${id}`, { token: p2User.idToken }), 404, "NOT_FOUND", "partner 2 reads partner 1 ticket");
    expectStatus(await api("POST", `/partner/tickets/${id}/messages`, { token: p1User.idToken, body: { body: "Adding more information." } }), 200, "partner ticket reply");
    const list = expectStatus(await api("GET", `/admin/partner-tickets/${id}`, { token: adminUser.idToken }), 200, "admin ticket detail");
    for (const m of list.messages || []) created.extraDocs.push(`partner_tickets/${id}/messages/${m.id}`);
    expectStatus(await api("POST", `/admin/partner-tickets/${id}/reply`, { token: adminUser.idToken, body: { body: "We are reviewing this.", status: "in_progress" } }), 200, "admin ticket reply");
  });
  await pass("Admin can change partner tier and suspend/reactivate a partner", async () => {
    expectStatus(await api("PATCH", `/admin/partners/${p2.id}/tier`, { token: adminUser.idToken, body: { tier: "silver", reason: "Smoke tier test" } }), 200, "set partner 2 tier silver");
    const silver = expectStatus(await api("GET", "/partner/me", { token: p2User.idToken }), 200, "partner 2 me silver");
    assert(silver.partner.tier === "silver" && silver.tier.current?.id === "silver", "partner tier change did not take effect");
    expectStatus(await api("PATCH", `/admin/partners/${p2.id}/tier`, { token: adminUser.idToken, body: { tier: "starter", reason: "Smoke tier restore" } }), 200, "restore partner 2 tier");
    expectStatus(await api("PATCH", `/admin/partners/${p2.id}/status`, { token: adminUser.idToken, body: { status: "suspended", reason: "Smoke suspend" } }), 200, "suspend partner 2");
    expectError(await api("POST", "/partner/leads", { token: p2User.idToken, body: referralLead("four") }), 403, "PARTNER_NOT_ACTIVE", "suspended partner submits lead");
    expectStatus(await api("PATCH", `/admin/partners/${p2.id}/status`, { token: adminUser.idToken, body: { status: "active", reason: "Smoke reactivate" } }), 200, "reactivate partner 2");
    const me = expectStatus(await api("GET", "/partner/me", { token: p2User.idToken }), 200, "partner 2 me after reactivate");
    assert(me.partner.status === "active", "partner 2 is not active after reactivation");
  });

  group("Insufficient credits, analytics, CSV exports and audit logs");
  let p1LifetimeBeforeFailedUnlock = 0;
  await pass("A workspace with insufficient credits gets 402 and no commission is created", async () => {
    const onboard = expectStatus(await api("POST", "/onboarding", { token: cUser.idToken, body: onboardingPayload("C") }), 201, "onboard workspace C");
    const orgC = onboard.orgId;
    created.orgs.push({ id: orgC, name: onboardingPayload("C").companyName });
    const wallet = expectStatus(await api("GET", "/credits", { token: cUser.idToken }), 200, "GET /credits C");
    if (wallet.wallet.balance > 0) {
      expectStatus(await api("POST", "/admin/credits/adjust", { token: adminUser.idToken, body: { orgId: orgC, action: "deduct", credits: wallet.wallet.balance, reason: "Smoke set zero balance" } }), 200, "deduct workspace C credits");
    }
    const p1Before = expectStatus(await api("GET", "/partner/me", { token: p1User.idToken }), 200, "partner me before failed unlock");
    p1LifetimeBeforeFailedUnlock = p1Before.wallet.lifetimeUnits;
    const key = `referral-${RUN_TAG}-no-credits`;
    const res = await api("POST", `/prospects/${lead1.prospectId}/unlock`, { token: cUser.idToken, key, body: { idempotencyKey: key } });
    expectError(res, 402, "INSUFFICIENT_CREDITS", "unlock with insufficient credits");
    const p1After = expectStatus(await api("GET", "/partner/me", { token: p1User.idToken }), 200, "partner me after failed unlock");
    assert(p1After.wallet.lifetimeUnits === p1LifetimeBeforeFailedUnlock, "failed unlock created a commission");
    expectError(await api("GET", "/partner/me", { token: cUser.idToken }), 404, "PARTNER_NOT_FOUND", "customer reads partner profile");
    expectError(await api("GET", "/admin/partners", { token: cUser.idToken }), 403, "FORBIDDEN", "customer reads admin partners");
  });
  await pass("Admin overview, analytics and CSV exports contain the real referral data", async () => {
    const overview = expectStatus(await api("GET", "/admin/referrals/overview", { token: adminUser.idToken }), 200, "referral overview");
    assert(overview.stats.partnersTotal >= 2 && overview.stats.partnersActive >= 2, "overview partner counts are wrong");
    assert(overview.stats.totalSubmittedLeads >= 4 && overview.stats.approvedLeads >= 2, "overview lead counts are wrong");
    assert(overview.stats.totalContactUnlocks >= 2, "overview unlock count is wrong");
    assert(overview.stats.grossContributorCommissionsUnits >= expected1.units, "overview commission total is wrong");
    assert(overview.stats.totalPaidWithdrawalsPaise >= withdrawal1.amountPaise, "overview paid withdrawals total is wrong");
    const analytics = expectStatus(await api("GET", "/admin/referrals/analytics", { token: adminUser.idToken }), 200, "referral analytics");
    for (const key of ["highestEarningPartners", "mostUnlockedLeads", "zeroUnlockLeads", "earningsByMonth", "earningsByIndustry", "earningsByCountry", "partnerLeadQuality"]) {
      assert(Array.isArray(analytics[key]), `analytics.${key} is not an array`);
    }
    assert(analytics.highestEarningPartners.some((p) => p.partnerId === p1.id), "partner 1 is missing from highest earning partners");
    assert(analytics.mostUnlockedLeads.some((l) => l.prospectId === lead1.prospectId), "lead 1 is missing from most unlocked leads");
    for (const type of ["partners", "leads", "commissions", "withdrawals", "monthly"]) {
      const res = await api("GET", `/admin/referrals/export?type=${type}`, { token: adminUser.idToken });
      expectStatus(res, 200, `admin export ${type}`);
      assert((res.headers.get("content-type") || "").includes("text/csv"), `admin export ${type} is not CSV`);
      assert(res.text.trim().length > 0, `admin export ${type} is empty`);
    }
    const partnerCsv = await api("GET", "/admin/referrals/export?type=partners", { token: adminUser.idToken });
    assert(partnerCsv.text.includes(p1.partnerCode), "admin partner export is missing partner 1");
    const leadsCsv = await api("GET", "/admin/referrals/export?type=leads", { token: adminUser.idToken });
    assert(leadsCsv.text.includes(lead1Data.email) && leadsCsv.text.includes(lead1.id), "admin lead export is missing lead 1");
    const p1LeadsCsv = await api("GET", "/partner/export?type=leads", { token: p1User.idToken });
    expectStatus(p1LeadsCsv, 200, "partner leads CSV");
    assert(p1LeadsCsv.text.includes(lead1.id) && p1LeadsCsv.text.includes(lead1Data.email), "partner lead CSV is missing lead 1");
    const p1EarningsCsv = await api("GET", "/partner/export?type=earnings", { token: p1User.idToken });
    expectStatus(p1EarningsCsv, 200, "partner earnings CSV");
    assert(p1EarningsCsv.text.includes("contributor_commission") && p1EarningsCsv.text.includes("reversal"), "partner earnings CSV is missing commissions or reversal");
  });
  await pass("Admin audit logs record partner, lead, wallet, commission and withdrawal actions", async () => {
    const partnerAudit = await saQueryDocs("platform_audit", "target", p1.id);
    const actions = new Set(partnerAudit.map((a) => String(a.fields.action || "")));
    for (const action of ["partner.registered", "partner.status_changed", "wallet.adjusted"]) {
      assert(actions.has(action), `platform_audit is missing ${action}`);
    }
    const leadAudit = await saQueryDocs("platform_audit", "target", lead1.id);
    const leadActions = new Set(leadAudit.map((a) => String(a.fields.action || "")));
    assert(leadActions.has("partner.lead_submitted") && leadActions.has("lead.approved"), "platform_audit is missing lead submission or approval");
    const withdrawalAudit = await saQueryDocs("platform_audit", "target", withdrawal1.id);
    const withdrawalActions = new Set(withdrawalAudit.map((a) => String(a.fields.action || "")));
    assert(withdrawalActions.has("partner.withdrawal_requested") && withdrawalActions.has("withdrawal.updated"), "platform_audit is missing withdrawal actions");
  });

  group("Owner controls, health, transactions, workspace data and member access");
  await pass("Platform owner health check reports service checks and normal users are blocked", async () => {
    expectError(await api("GET", "/admin/health", { token: ownerA.idToken }), 403, "FORBIDDEN", "normal user health");
    const health = expectStatus(await api("GET", "/admin/health", { token: adminUser.idToken }), 200, "GET /admin/health");
    assert(["healthy", "degraded", "unhealthy"].includes(health.status), `health status is ${health.status}`);
    assert(Array.isArray(health.checks) && health.checks.length >= 3, "health checks are missing");
    const firestore = health.checks.find((x) => x.name === "Firestore");
    assert(firestore && firestore.status === "ok", "Firestore health check is not ok");
    assert(health.checks.some((x) => x.name === "Worker API" && x.status === "ok"), "Worker API health check is missing");
    assert(health.checkedBy === adminUser.email, `health checkedBy is ${health.checkedBy}`);
  });
  await pass("Platform owner can list and inspect financial transactions", async () => {
    expectError(await api("GET", "/admin/transactions", { token: ownerA.idToken }), 403, "FORBIDDEN", "normal user transactions");
    const list = expectStatus(await api("GET", "/admin/transactions?pageSize=100", { token: adminUser.idToken }), 200, "GET /admin/transactions");
    assert(Array.isArray(list.transactions) && list.transactions.length > 0, "transaction list is empty");
    assert("nextPageToken" in list, "transaction list is missing nextPageToken");
    const tx = list.transactions[0];
    assert(tx.id, "transaction has no id");
    const detail = expectStatus(
      await api("GET", `/admin/transactions/${encodeURIComponent(tx.id)}`, { token: adminUser.idToken }),
      200,
      "GET /admin/transactions/:id"
    );
    assert(detail.transaction?.id === tx.id, "transaction detail id mismatch");
    const filtered = expectStatus(
      await api("GET", `/admin/transactions?pageSize=100&q=${encodeURIComponent(tx.id)}`, { token: adminUser.idToken }),
      200,
      "GET /admin/transactions?q"
    );
    assert(filtered.transactions.some((t) => t.id === tx.id), "transaction search did not return the transaction");
  });
  await pass("Platform owner can view workspace data collections", async () => {
    expectError(
      await api("GET", `/admin/orgs/${orgA}/data?collection=unlocks`, { token: ownerA.idToken }),
      403,
      "FORBIDDEN",
      "normal user workspace data"
    );
    const data = expectStatus(
      await api("GET", `/admin/orgs/${orgA}/data?collection=unlocks&pageSize=100`, { token: adminUser.idToken }),
      200,
      "GET /admin/orgs/:id/data"
    );
    assert(data.collection === "unlocks", "workspace data collection mismatch");
    assert(Array.isArray(data.records) && data.records.some((r) => r.id === lead1.prospectId), "workspace unlock data is missing the unlocked partner lead");
    expectError(
      await api("GET", `/admin/orgs/${orgA}/data?collection=secrets`, { token: adminUser.idToken }),
      400,
      "INVALID_COLLECTION",
      "unknown workspace data collection"
    );
  });
  await pass("Platform owner member controls update roles and block owner assignment without transfer", async () => {
    const memberUid = `smoke-member-${RUN_TAG}`;
    await saRequest(
      "PATCH",
      `${FIRESTORE}/orgs/${orgA}/members/${memberUid}`,
      {
        fields: {
          uid: { stringValue: memberUid },
          email: { stringValue: `smoke.${RUN_TAG}.member@${EMAIL_DOMAIN}` },
          name: { stringValue: "Smoke Member" },
          role: { stringValue: "sales" },
          status: { stringValue: "active" },
          joinedAt: { stringValue: new Date().toISOString() },
        },
      },
      "create smoke workspace member"
    );
    expectStatus(
      await api("PATCH", `/admin/orgs/${orgA}/members/${memberUid}`, {
        token: adminUser.idToken,
        body: { role: "manager", status: "suspended" },
      }),
      200,
      "update member role and status"
    );
    let detail = expectStatus(await api("GET", `/admin/orgs/${orgA}`, { token: adminUser.idToken }), 200, "GET org A after member update");
    let member = detail.members.find((m) => m.uid === memberUid);
    assert(member && member.role === "manager" && member.status === "suspended", "member update was not saved");
    expectError(
      await api("PATCH", `/admin/orgs/${orgA}/members/${memberUid}`, { token: adminUser.idToken, body: { role: "owner" } }),
      400,
      "OWNER_TRANSFER_REQUIRED",
      "assign workspace owner role without transfer"
    );
    detail = expectStatus(await api("GET", `/admin/orgs/${orgA}`, { token: adminUser.idToken }), 200, "GET org A after blocked owner assignment");
    member = detail.members.find((m) => m.uid === memberUid);
    assert(member && member.role === "manager", "blocked owner assignment changed the member role");
    expectError(
      await api("PATCH", `/admin/orgs/${orgA}/members/${ownerA.uid}`, { token: adminUser.idToken, body: { role: "admin" } }),
      400,
      "OWNER_PROTECTED",
      "demote workspace owner"
    );
    expectError(
      await api("PATCH", `/admin/orgs/${orgA}/members/${ownerA.uid}`, { token: adminUser.idToken, body: { status: "suspended" } }),
      400,
      "OWNER_PROTECTED",
      "suspend workspace owner"
    );
  });
  await pass("Platform owner can manage administrators and normal users cannot", async () => {
    expectError(
      await api("POST", "/admin/admins", { token: ownerA.idToken, body: { email: ownerB.email, role: "admin" } }),
      403,
      "FORBIDDEN",
      "normal user grants platform admin"
    );
    const admins = expectStatus(await api("GET", "/admin/admins", { token: adminUser.idToken }), 200, "GET /admin/admins");
    const meRow = admins.admins.find((a) => a.uid === adminUser.uid);
    assert(meRow && meRow.role === "owner" && meRow.active === true, "platform owner role missing from admin list");
    created.extraDocs.push(`platform_admins/${ownerB.uid}`);
    const grant = expectStatus(
      await api("POST", "/admin/admins", {
        token: adminUser.idToken,
        body: { email: ownerB.email, role: "admin", note: "Smoke admin grant" },
      }),
      200,
      "grant platform admin"
    );
    assert(grant.uid === ownerB.uid && grant.role === "admin", "platform admin grant response is wrong");
    expectStatus(await api("DELETE", `/admin/admins/${ownerB.uid}`, { token: adminUser.idToken }), 200, "revoke platform admin");
  });
  await pass("Platform owner unlocks are free and the wallet balance does not change", async () => {
    await saRequest(
      "PATCH",
      `${FIRESTORE}/platform_admins/${ownerA.uid}`,
      {
        fields: {
          uid: { stringValue: ownerA.uid },
          email: { stringValue: ownerA.email },
          note: { stringValue: `Smoke owner grant (${RUN_TAG})` },
          role: { stringValue: "owner" },
          active: { booleanValue: true },
          createdAt: { stringValue: new Date().toISOString() },
        },
      },
      "grant smoke platform owner"
    );
    created.extraDocs.push(`platform_admins/${ownerA.uid}`);
    const me = expectStatus(await api("GET", "/me", { token: ownerA.idToken }), 200, "GET /me platform owner");
    assert(me.isPlatformOwner === true && me.unlimitedCredits === true, "platform owner flags are missing from /me");
    const gamma = {
      fullName: `Smoke ${RUN_TAG} Gamma`,
      email: `smoke.${RUN_TAG}.gamma@${EMAIL_DOMAIN}`,
      phone: "+91 90000 12345",
      linkedinUrl: `https://www.linkedin.com/in/smoke-${RUN_TAG}-gamma`,
      title: "Sales Operations Lead",
      company: `SmokeBase ${RUN_TAG}`,
      domain: `smoke-${RUN_TAG}.example.com`,
      industry: "Software",
      city: "Hyderabad",
      country: "India",
      source: "smoke-test",
      verificationStatus: "unverified",
    };
    const gammaId = prospectIdForEmail(gamma.email);
    const imported = expectStatus(
      await api("POST", "/import/execute", {
        token: adminUser.idToken,
        body: { type: "prospects", records: [gamma], confirm: true },
      }),
      200,
      "import gamma prospect"
    );
    assert(imported.created === 1, `gamma import created ${imported.created} prospects`);
    created.prospects.push(gammaId);
    const before = expectStatus(await api("GET", "/credits", { token: ownerA.idToken }), 200, "GET /credits A before owner unlock");
    const key = `smoke-${RUN_TAG}-owner-free-unlock`;
    const res = await api("POST", `/prospects/${gammaId}/unlock`, {
      token: ownerA.idToken,
      key,
      body: { idempotencyKey: key },
    });
    const unlocked = expectStatus(res, 200, "platform owner unlock");
    assert(unlocked.alreadyUnlocked === false, "platform owner unlock was not a new unlock");
    assert(unlocked.charged === 0, `platform owner unlock charged ${unlocked.charged} credits`);
    assert(
      unlocked.balance === before.wallet.balance,
      `platform owner unlock changed the balance from ${before.wallet.balance} to ${unlocked.balance}`
    );
    assert(unlocked.contact?.email === gamma.email, "platform owner unlock did not return the contact");
  });
}

// ---------------------------------------------------------------------------
// Frontend hosting checks (HTTP level, no browser)
// ---------------------------------------------------------------------------

async function runFrontendChecks() {
  if (SKIP_FRONTEND) {
    console.log("\nFrontend hosting checks skipped (--skip-frontend).");
    return;
  }
  group("Frontend hosting checks");

  const siteOrigin = new URL(SITE_URL).origin;
  let home = null;
  await pass("Landing page is served with security headers and a root element", async () => {
    const res = await fetch(SITE_URL, { signal: AbortSignal.timeout(45000) });
    const html = await res.text();
    home = { res, html };
    assert(res.status === 200, `GET / returned HTTP ${res.status}`);
    assert((res.headers.get("content-type") || "").includes("text/html"), `content-type is ${res.headers.get("content-type")}`);
    assert(html.includes('id="root"'), "HTML does not contain the React root element");
    assert(res.headers.get("x-content-type-options") === "nosniff", "missing X-Content-Type-Options: nosniff");
    assert(res.headers.get("x-frame-options") === "DENY", `X-Frame-Options is ${res.headers.get("x-frame-options")}`);
  });

  let bundle = "";
  await pass("Initial JavaScript assets load and reference the API origin and landing copy", async () => {
    assert(home, "landing page was not fetched");
    const scriptUrls = [...home.html.matchAll(/<script[^>]+src="([^"]+\.js)"/g)].map((m) => new URL(m[1], SITE_URL).toString());
    assert(scriptUrls.length > 0, "no JavaScript entry script found in index.html");
    const seen = new Set();
    const fetched = [];
    const fetchAsset = async (url) => {
      if (seen.has(url)) return;
      seen.add(url);
      const res = await fetch(url, { signal: AbortSignal.timeout(45000) });
      const text = await res.text();
      if (!res.ok) throw new Error(`asset ${url} returned HTTP ${res.status}`);
      fetched.push({ url, text, headers: res.headers });
      return res;
    };
    for (const url of scriptUrls) {
      const res = await fetch(url, { signal: AbortSignal.timeout(45000) });
      const text = await res.text();
      assert(res.status === 200, `entry script ${url} returned HTTP ${res.status}`);
      assert((res.headers.get("content-type") || "").includes("javascript"), `entry script content-type is ${res.headers.get("content-type")}`);
      seen.add(url);
      fetched.push({ url, text, headers: res.headers });
    }
    // Vite lazy chunks are referenced as "assets/<name>.js" inside the entry bundle.
    const chunkRefs = new Set();
    for (const item of fetched) {
      for (const m of item.text.matchAll(/assets\/[A-Za-z0-9_.-]+\.js/g)) {
        chunkRefs.add(new URL(`/${m[0]}`, SITE_URL).toString());
      }
    }
    for (const url of [...chunkRefs].slice(0, 60)) {
      await fetchAsset(url).catch((err) => warn(`chunk not fetched: ${err.message}`));
    }
    bundle = fetched.map((f) => f.text).join("\n");
    assert(bundle.length > 10_000, "built frontend bundle is suspiciously small");
    assert(bundle.includes("Discover. Unlock. Connect. Convert."), "landing hero line not found in the built frontend (is Hosting serving the new apps/cloud build?)");
    assert(bundle.includes("One Powerful Base"), "landing tagline not found in the built frontend");
    assert(
      bundle.includes(new URL(API_BASE).origin),
      `frontend bundle does not contain the API origin ${new URL(API_BASE).origin}. Set VITE_API_BASE to the Worker URL and rebuild before deploying Hosting.`
    );
  });

  await pass("SPA routes are served by the Hosting rewrite", async () => {
    for (const path of ["/pricing", "/signup", "/login", "/forgot-password", "/help", "/legal/privacy", "/app/prospects", "/admin"]) {
      const res = await fetch(`${SITE_URL}${path}`, { signal: AbortSignal.timeout(45000) });
      const html = await res.text();
      assert(res.status === 200, `${path} returned HTTP ${res.status}`);
      assert((res.headers.get("content-type") || "").includes("text/html"), `${path} did not return HTML`);
      assert(html.includes('id="root"'), `${path} did not return the SPA shell`);
    }
  });

  await pass("API CORS preflight allows the Hosting origin", async () => {
    const res = await fetch(`${API_BASE}/me`, {
      method: "OPTIONS",
      headers: {
        Origin: siteOrigin,
        "Access-Control-Request-Method": "GET",
        "Access-Control-Request-Headers": "authorization,content-type,idempotency-key",
      },
      signal: AbortSignal.timeout(30000),
    });
    assert([200, 204].includes(res.status), `preflight returned HTTP ${res.status}`);
    const allow = res.headers.get("access-control-allow-origin");
    assert(
      allow === siteOrigin,
      `API CORS does not allow ${siteOrigin} (got ${allow || "none"}). Add the Hosting origin to ALLOWED_ORIGINS on the Worker and redeploy.`
    );
  });
}

// ---------------------------------------------------------------------------
// Cleanup
// ---------------------------------------------------------------------------

async function cleanup() {
  if (KEEP_DATA) {
    console.log("\nCleanup skipped (--keep-data). Test data remains in the Firebase project.");
    return;
  }
  console.log("\nCleanup");
  const adminUser = created.users.find((u) => u.email === `smoke.${RUN_TAG}.admin@${EMAIL_DOMAIN}`);
  const adminToken = adminUser?.idToken;

  for (const org of created.orgs) {
    try {
      await saDeleteDocs(await saQueryDocs("financial_transactions", "orgId", org.id), "financial transaction");
    } catch (err) {
      warn(`could not delete financial transactions for workspace ${org.id}: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (adminToken) {
      try {
        const res = await api("POST", `/admin/orgs/${org.id}/purge`, {
          token: adminToken,
          body: { confirmName: org.name, confirmDelete: true },
        });
        if (res.status === 200) console.log(`  removed workspace "${org.name}"`);
        else warn(`could not purge workspace "${org.name}" (${org.id}): HTTP ${res.status} ${res.data?.error?.code || ""}`);
      } catch (err) {
        warn(`could not purge workspace "${org.name}" (${org.id}): ${err instanceof Error ? err.message : String(err)}`);
      }
    } else {
      warn(`No admin token; workspace "${org.name}" (${org.id}) was not purged through the API.`);
    }
    // Remove every remaining subcollection (products, sequences, nested ticket messages, etc.).
    try {
      await saDeleteTree(`orgs/${org.id}`);
      await saRequest("DELETE", `${FIRESTORE}/orgs/${org.id}`, undefined, "delete org doc");
    } catch (err) {
      warn(`could not fully remove workspace tree "${org.name}" (${org.id}): ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  for (const id of new Set(created.prospects)) {
    try {
      await saRequest("DELETE", `${FIRESTORE}/prospects/${id}`, undefined, "delete test prospect");
      await saRequest("DELETE", `${FIRESTORE}/prospect_private/${id}`, undefined, "delete test prospect_private");
      await saRequest("DELETE", `${FIRESTORE}/lead_attribution/${id}`, undefined, "delete test lead_attribution");
    } catch (err) {
      warn(`could not delete prospect ${id}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  for (const p of created.partners || []) {
    try {
      await saDeleteDocs(await saQueryDocs("partner_leads", "contributorId", p.id), "partner lead");
      await saDeleteDocs(await saQueryDocs("partner_withdrawals", "partnerId", p.id), "partner withdrawal");
      await saDeleteDocs(await saQueryDocs("partner_tickets", "partnerId", p.id), "partner ticket");
      await saDeleteDocs(await saQueryDocs("lead_registry", "partnerId", p.id), "lead registry");
      await saDeleteDocs(await saQueryDocs("financial_transactions", "partnerId", p.id), "financial transaction");
      await saDeleteTree(`partners/${p.id}`);
      await saRequest("DELETE", `${FIRESTORE}/partners/${p.id}`, undefined, "delete partner data");
      if (p.uid) await saRequest("DELETE", `${FIRESTORE}/partner_uids/${p.uid}`, undefined, "delete partner uid index");
      console.log(`  removed referral partner ${p.id}`);
    } catch (err) {
      warn(`could not remove referral partner ${p.id}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  for (const path of new Set(created.extraDocs || [])) {
    try {
      await saRequest("DELETE", `${FIRESTORE}/${path}`, undefined, "delete referral test data");
    } catch (err) {
      warn(`could not delete ${path}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  if (created.adminUid) {
    try {
      await saRequest("DELETE", `${FIRESTORE}/platform_admins/${created.adminUid}`, undefined, "delete platform_admins doc");
    } catch (err) {
      warn(`could not delete platform_admins/${created.adminUid}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  for (const user of created.users) {
    try {
      await saRequest(
        "POST",
        `${IDENTITY}/projects/${PROJECT_ID}/accounts:delete`,
        { localId: user.uid },
        `delete test user ${user.email}`
      );
      console.log(`  removed user ${user.email}`);
    } catch (err) {
      warn(`could not delete test user ${user.email}: ${err instanceof Error ? err.message : String(err)}`);
    }
    try {
      await saRequest("DELETE", `${FIRESTORE}/users/${user.uid}`, undefined, "delete user doc");
    } catch (err) {
      // ignore
    }
  }

  console.log("  Note: platform_stats counters and platform_audit entries from this run remain in Firestore.");
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
  console.log("V-Base end-to-end smoke test");
  console.log(`  Run tag:   ${RUN_TAG}`);
  console.log(`  Project:   ${PROJECT_ID}`);
  console.log(`  API base:  ${API_BASE}`);
  console.log(`  Site URL:  ${SKIP_FRONTEND ? "(skipped)" : SITE_URL}`);
  console.log(`  Cleanup:   ${KEEP_DATA ? "OFF (--keep-data)" : "ON"}`);

  let apiError = null;
  try {
    await runApiFlow();
  } catch (err) {
    apiError = err;
  }
  let frontendError = null;
  try {
    await runFrontendChecks();
  } catch (err) {
    frontendError = err;
  }

  await cleanup().catch((err) => warn(`cleanup failed: ${err instanceof Error ? err.message : String(err)}`));

  const failed = results.filter((r) => !r.ok);
  const passed = results.filter((r) => r.ok);
  console.log("\nSummary");
  console.log(`  Passed: ${passed.length}`);
  console.log(`  Failed: ${failed.length + (apiError && !(apiError instanceof SmokeAbort) ? 1 : 0) + (frontendError && !(frontendError instanceof SmokeAbort) ? 1 : 0)}`);
  if (apiError && !(apiError instanceof SmokeAbort)) {
    console.log(`  API flow stopped by an unexpected error: ${apiError instanceof Error ? apiError.message : String(apiError)}`);
  }
  if (failed.length) {
    console.log("  Failed checks:");
    for (const f of failed) console.log(`   - [${f.group}] ${f.name}: ${f.error}`);
  }
  const ok = failed.length === 0 && !(apiError && !(apiError instanceof SmokeAbort)) && !(frontendError && !(frontendError instanceof SmokeAbort));
  console.log(ok ? "\nRESULT: PASS" : "\nRESULT: FAIL");
  process.exitCode = ok ? 0 : 1;
}

main().catch(async (err) => {
  console.error(`Fatal: ${err instanceof Error ? err.stack || err.message : String(err)}`);
  try {
    await cleanup();
  } catch {
    // ignore cleanup errors here
  }
  process.exit(1);
});
