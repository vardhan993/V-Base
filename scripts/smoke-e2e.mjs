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
    expectError(
      await api("GET", "/admin/overview", { token: adminUser.idToken, headers: { "X-Support-Org": orgA } }),
      403,
      "FORBIDDEN",
      "admin endpoint during support access"
    );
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
    if (!adminToken) {
      warn(`No admin token; workspace "${org.name}" (${org.id}) was not purged.`);
      continue;
    }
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
  }

  for (const id of new Set(created.prospects)) {
    try {
      await saRequest("DELETE", `${FIRESTORE}/prospects/${id}`, undefined, "delete test prospect");
      await saRequest("DELETE", `${FIRESTORE}/prospect_private/${id}`, undefined, "delete test prospect_private");
    } catch (err) {
      warn(`could not delete prospect ${id}: ${err instanceof Error ? err.message : String(err)}`);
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
