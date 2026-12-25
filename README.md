# V-Base

### Discover. Unlock. Connect. Convert.
**Your Business Data. One Powerful Base.**

V-Base is a multi-tenant B2B prospect intelligence and sales CRM platform. Customers search a prospect base, preview **masked** business profiles, spend credits to unlock contact details, and then manage those contacts, companies, leads, deals, tasks and activities in a private workspace.

The commercial stack runs on free tiers only:

| Layer | Technology |
|---|---|
| Frontend | React 19, Vite, TypeScript, Tailwind CSS, Radix UI primitives, Lucide icons |
| Hosting | Firebase Hosting (SPA rewrites, security headers) |
| Authentication | Firebase Authentication (email/password, Google sign-in where enabled, email verification, password reset) |
| Database | Cloud Firestore (Spark plan), server-side pagination, workspace-scoped subcollections |
| Backend API | Cloudflare Workers, TypeScript, Hono, namespace `/api/v1` |
| Privileged Firestore access | Firestore REST API with a Google service account held in Cloudflare secrets |
| Legacy stack (preserved) | `apps/web` + `backend` (FastAPI/PostgreSQL) — kept as the legacy app and data source; Render deployment config removed; not used by the new product |

**Canonical live site:** https://v-basedb.web.app (API: `https://v-base.chitralakeerthivardhan.workers.dev/api/v1`).
The old address `https://vbasecrm.freebuff.page/` is a separate, earlier deployment of the preserved `apps/web` + `backend` stack on Freebuff Sites / Render / Neon. Its CRM features have been ported to the new Firebase + Cloudflare Workers app; the legacy folders are kept for reference and data migration only.

Nothing here enables paid billing. A feature that needs a paid plan is labelled as such.

---

## Repository layout

```
api/                        Cloudflare Worker backend (Hono + TypeScript)
  src/index.ts              App entry, CORS, auth middleware, error handling
  src/lib/firebase.ts       Service-account OAuth + Firestore REST client
  src/lib/auth.ts           Firebase ID-token verification, caller/tenant resolution
  src/lib/access.ts         Role permissions, rate limits, usage counters, audit, stats
  src/lib/mask.ts           Server-side masking and tokenizer
  src/lib/prospects.ts      Public/private prospect document builder + projection
  src/lib/credits.ts        Atomic unlock engine, ledger, admin adjustments, reversals
  src/lib/config.ts         Platform configuration defaults + unlock cost logic
  src/routes/*.ts           auth, orgs, prospects, credits, crm, support, admin, export, import, public
  tests/                    Vitest unit tests (masking, document separation, idempotency, CSV)
  wrangler.jsonc            Worker config (vars only; secrets are set with wrangler secret)
  .dev.vars.example         Local dev secret template

apps/cloud/                 Commercial frontend (React + Vite + TypeScript)
  src/pages/                Landing, pricing, legal, help, auth, onboarding, dashboard,
                            prospects, unlocked, CRM (records + Kanban), CRM tools
                            (reports, quality, duplicates, tags, saved views, scoring,
                            automation), advanced search, products, quotes, campaigns,
                            sequences, credits, team, settings (backup + import),
                            support, Super Admin, partner dashboard and referral admin
  src/components/           App layout, command palette (Ctrl+K), shadcn-style UI kit
  src/lib/                  Firebase client, API client, auth context, types, utils
  .env.example              Firebase web config + API base URL

firebase.json               Firebase Hosting + Firestore rules/indexes config
firestore.rules             Deny-all client access; everything goes through the Worker
firestore.indexes.json      Composite indexes for prospect search and CRM queries
.firebaserc.example         Firebase project mapping template
scripts/setup-firebase.mjs  Create/configure the Firebase project, web app, database, rules
scripts/deploy-cloud.mjs    Billing-guarded reproducible deploy (Worker secret + Worker + Hosting)
scripts/bootstrap-super-admin.mjs  Create or re-activate the first Super Admin
scripts/smoke-e2e.mjs       End-to-end smoke test against a real deployed project
scripts/lib/                Shared helpers for those scripts
scripts/migrate_prospects_to_firestore.py
                            Back up legacy PostgreSQL contacts and import them via the
                            admin import endpoint (masking happens on the server)

apps/web/ + backend/        Legacy single-tenant FastAPI/PostgreSQL app (reference/data source)
docs/                       Historical docs (legacy Render/Convex notes are outdated)
```

---

## Quick start (local)

Prerequisites: Node 20+ (Node 24 recommended), a Firebase project on the **Spark** plan, a Cloudflare account (free).

### 1. Firebase project

1. Create a Firebase project (Spark, no billing account).
2. Authentication → Sign-in method: enable **Email/Password**. Optionally enable **Google**.
3. Authentication → Settings → Templates: email verification and password reset emails use Firebase's built-in sender.
4. Project settings → Your apps → add a **Web app**; copy the config values for `apps/cloud/.env`.
5. Project settings → Service accounts → **Generate new private key**. Save the JSON locally. It is only ever stored as a Worker secret.
6. Copy `.firebaserc.example` to `.firebaserc` and set your project ID.

### 2. API (Cloudflare Worker)

```bash
cd api
npm install
cp .dev.vars.example .dev.vars      # fill FIREBASE_PROJECT_ID and FIREBASE_SERVICE_ACCOUNT (JSON on one line)
npm run dev                          # http://127.0.0.1:8787  (/api/v1/health)
```

`.dev.vars` example keys:

```
FIREBASE_PROJECT_ID=your-project-id
ALLOWED_ORIGINS=http://localhost:5174
ENVIRONMENT=development
FIREBASE_SERVICE_ACCOUNT={"type":"service_account","project_id":"...","private_key":"-----BEGIN PRIVATE KEY-----\n...","client_email":"..."}
```

### 3. Frontend

```bash
cd apps/cloud
npm install
cp .env.example .env                # fill the VITE_FIREBASE_* values; leave VITE_API_BASE blank for the Vite proxy
npm run dev                          # http://localhost:5174 (proxies /api to :8787)
```

### 4. Deploy rules and indexes (once per project)

```bash
npm install -g firebase-tools       # or npx firebase-tools
firebase login
firebase deploy --only firestore:rules,firestore:indexes
```

The rules deny **all** direct browser access to Firestore. The Worker uses the service account and is unaffected.

### 5. Create the first Super Admin

Super Admin access is **never** based on an email address or browser data. It is a document in Firestore that only server-side code can write.

Quick way after deploying (see `docs/LAUNCH_SETUP.md`): sign up once in the app, then run:

```bash
FIREBASE_PROJECT_ID=<project-id> FIREBASE_SERVICE_ACCOUNT=<key.json> \
node scripts/bootstrap-super-admin.mjs --email admin@example.com --name "Founder"
```

Or do it by hand in the console:

1. Sign in to V-Base once (so a Firebase Auth user and `users/{uid}` exist).
2. Firebase console → Authentication → Users → copy the new user's **UID**.
3. Firestore Database → create collection `platform_admins` → document ID = that UID → fields:
   - `active` (boolean) = `true`
   - `email` (string) = the admin email
   - `note` (string) = e.g. `Founder`
   - `createdAt` (string) = ISO timestamp
4. Sign in again (or press "Refresh access" in the account menu). The sidebar shows **Super Admin**.
5. From the Super Admin → Admins & users tab, grant or revoke further admins. At least one active admin must remain.

---

## Deployment (free tiers only)

### Automated setup and deploy (recommended)

Three scripts cover the launch setup on Spark + Workers free. The full runbook is in [`docs/LAUNCH_SETUP.md`](docs/LAUNCH_SETUP.md).

```bash
# 1. Create/select the Firebase project, Web app, Firestore database, rules and indexes
node scripts/setup-firebase.mjs --project <project-id> --create --firestore-location asia-south1

# 2. Download a service-account key outside the repo, log in to Cloudflare, then deploy
#    FIREBASE_SERVICE_ACCOUNT=<path-to-key.json>
node scripts/deploy-cloud.mjs --check     # preflight only: billing guard, database check, web config
node scripts/deploy-cloud.mjs             # rules/indexes, Worker secret + deploy, Hosting build + deploy, checks

# 3. After signing up the first user in the deployed app, bootstrap the first Super Admin
node scripts/bootstrap-super-admin.mjs --email admin@example.com --name "Founder"

# 4. Verify with the end-to-end smoke test
node scripts/smoke-e2e.mjs
```

`scripts/deploy-cloud.mjs` sets the Worker secret `FIREBASE_SERVICE_ACCOUNT` without printing it, sets the production vars, and refuses to run when billing is enabled or cannot be verified. It never links a billing account and never deploys Cloud Functions or Cloud Storage.

### Manual deployment

#### Backend → Cloudflare Workers

```bash
cd api
npx wrangler login
# secrets: never commit these values
npx wrangler secret put FIREBASE_SERVICE_ACCOUNT     # paste the full service-account JSON
# production vars (edit wrangler.jsonc [vars] or pass --var)
#   FIREBASE_PROJECT_ID = your-project-id
#   ENVIRONMENT = production
#   ALLOWED_ORIGINS = https://your-project.web.app,https://your-domain.example
npx wrangler deploy
```

The deploy prints the Worker URL, e.g. `https://v-base.<subdomain>.workers.dev`.
Health check: `GET /api/v1/health` → `{"status":"ok",...}`.

#### Frontend → Firebase Hosting

```bash
cd apps/cloud
# set VITE_API_BASE=https://v-base.<subdomain>.workers.dev/api/v1 in .env.production (or the shell)
VITE_API_BASE="https://v-base.<subdomain>.workers.dev/api/v1" npm run build
cd ../..
firebase deploy --only hosting        # serves apps/cloud/dist
```

- SPA routing is handled by the `rewrites` rule in `firebase.json`.
- Security headers are set in `firebase.json` (nosniff, DENY framing, referrer policy, permissions policy).
- Add `https://<project>.web.app` and any custom domain origin to the Worker's `ALLOWED_ORIGINS`.
- Custom domain: Firebase console → Hosting → Add custom domain; Cloudflare Worker custom domain: Workers → Settings → Domains & Routes.
- HTTPS is automatic on both hosts.

### CI

- `.github/workflows/deploy.yml` runs the checks (type-check, tests, frontend build for `api/` and `apps/cloud/`) on every push and pull request. On push to `main` and on manual runs it deploys the Worker and Hosting with `scripts/deploy-cloud.mjs` (type checks skipped because the checks job already ran them). The deploy job needs repository secrets `FIREBASE_SERVICE_ACCOUNT` and `CLOUDFLARE_API_TOKEN`, and the repository variables `FIREBASE_PROJECT_ID` and `CLOUDFLARE_ACCOUNT_ID`. Optional variables: `VBASE_SITE_URL`, `VBASE_API_URL`, `ALLOWED_ORIGINS`, `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_APP_ID`. The workflow never passes `--skip-billing-check`, so the Spark billing guard stays on. A manual run has two options: `deploy` (on by default) and `run_smoke` (off by default). Turn `deploy` off to skip the deploy and only run `scripts/smoke-e2e.mjs` against the already-deployed site. The smoke test needs the variable `VBASE_API_URL`.
- `.github/workflows/keep-alive.yml` and `uptime.yml` no longer reference Render. They read repository variables `VBASE_API_URL` and `VBASE_SITE_URL` and skip cleanly when unset.
- `render.yaml` was removed. The legacy FastAPI service is no longer part of the deployment.

---

## How the product works

### Tenant model

- `orgs/{orgId}` — workspace: name, owner, plan, seat limit, credit balance summary, settings, daily usage counters.
- `orgs/{orgId}/members/{uid}` — role: `owner`, `admin`, `manager`, `sales`, `viewer`.
- `orgs/{orgId}/wallet/current` — credit wallet: balance, purchased, consumed, promotional, granted.
- `orgs/{orgId}/credit_ledger/{entryId}` — immutable ledger entries.
- `orgs/{orgId}/unlocks/{prospectId}` — one unlock per prospect per workspace.
- `orgs/{orgId}/{contacts|companies|leads|opportunities|tasks|activities}` — CRM records.
- `orgs/{orgId}/support_tickets/{id}/messages/{id}`, `audit_logs`, `notifications`, `saved_searches`, `invitations`, `support_grants`.
- `users/{uid}`, `invite_index/{email}`, `platform_admins/{uid}`, `settings/platform`, `platform_stats/global`, `platform_audit`.
- `prospects/{id}` — **masked preview only** (never contains protected details).
- `prospect_private/{id}` — full name, email, phone, LinkedIn URL. Never returned before a successful unlock.

The Worker derives `orgId`, role, balance and permissions from Firestore, never from the browser. Every org collection is read through its workspace parent path, so a changed URL, ID or request body cannot cross tenants. Platform admins can act on another workspace only through an explicit, time-limited, audited **support grant**.

### Masking and unlocking

- `prospects/{id}` stores `maskedName` (`K**** S*****`), `emailMasked` (`k****@company.com`), `phoneMasked` (`+91 XXXXX 12345`), `linkedinMasked` (`linkedin.com/in/k***********`), availability flags, title, company, industry, location, seniority, tags, source, verification status, completeness and search tokens.
- `maskProspect` projection runs on the server; protected values never exist in an API response, cache or HTML until unlock.
- `POST /api/v1/prospects/:id/unlock` requires an `Idempotency-Key` header (8–128 chars). The Worker:
  1. verifies ID token, workspace membership and role (`prospect.unlock`);
  2. checks the prospect exists and is active;
  3. returns the existing contact (no charge) if the workspace already unlocked it;
  4. replays the same result if the idempotency key already produced a ledger entry (different request → 409);
  5. checks the wallet balance (insufficient → 402 with required/balance);
  6. commits **atomically** with Firestore preconditions: wallet and org must match the read `updateTime`, the ledger entry ID (= idempotency key) must not exist, and the unlock doc must not exist. Concurrent requests fail a precondition, re-read, and either return the existing unlock or retry;
  7. writes an immutable ledger entry (org, user, prospect, credits, previous/new balance, type, reference, reason, timestamp), audit log and platform stats;
  8. returns the contact details and the new balance.
- Unlock cost comes from `settings/platform`: `unlockCost` plus optional `categoryCosts` overrides, all editable by the Super Admin.
- Bulk unlock (`POST /api/v1/prospects/bulk-unlock`) is limited by plan and `bulkUnlockMax`, and uses the base key + prospect ID per item for idempotency.
- Admin adjustments (`grant`, `promotional`, `deduct`, `refund`, `purchase`) require a reason; purchases require a payment reference and count as recorded revenue only when explicitly marked verified. Reversals create a new ledger entry referencing the original and cannot be repeated.

### Prospect search

- `GET /api/v1/prospects` supports: `q` (word token), company, domain, industry, city, state, country, seniority, department, source, verification, category, tag, `hasEmail`, `hasPhone`, `hasLinkedIn`, `minCompleteness`, sort, page, pageSize (max 50).
- Queries use Firestore `array-contains` on a `tokens` field + equality filters. If a composite index is missing, the API falls back to an unordered page instead of failing. Provide the indexes in `firestore.indexes.json` for correct sorted results.
- `GET /api/v1/prospects/suggest?q=` powers the Ctrl+K command palette.
- Saved searches are stored per workspace and shared with the workspace.

### CRM, support, exports, imports

- CRM: contacts, companies, leads (9 statuses), opportunities (8-stage Kanban with drag-and-drop), tasks, activities. Duplicate detection on create (email, phone, domain, prospect ID) with explicit override. New leads create a follow-up task when automation is enabled. Viewer role sees protected contact fields masked.
- Support: tickets with category, priority, status (`Open`, `In Progress`, `Waiting for Customer`, `Resolved`, `Closed`), message threads, admin replies, resolution notes, notifications.
- Exports: `GET /api/v1/export?type=all|contacts|companies|leads|opportunities|tasks|activities|unlocked|credit_ledger&format=json|csv`. JSON backups include a manifest (workspace, exporter, timestamp, counts). Plan flag `exportAllowed` and daily export limit apply. Ledger export is restricted to owners/admins.
- Imports: `POST /api/v1/import/preview` then `/import/execute` (explicit `confirm: true`). The frontend Import Center parses CSV/XLSX, maps columns, shows validation/duplicate counts and a sample, and never overwrites existing records. Prospect import is Super Admin only.
- Notifications: in-app per workspace, bell in the top bar.

### Roles

| Permission | Owner | Admin | Manager | Sales | Viewer |
|---|---|---|---|---|---|
| Workspace settings / team | yes | yes | no | no | no |
| View credits / ledger / audit | yes | yes | view | no | no |
| Request credits | yes | yes | no | no | no |
| Search prospects + preview | yes | yes | yes | yes | yes |
| Unlock / bulk unlock | yes | yes | yes | yes | no |
| Exports | yes | yes | yes | no | no |
| See unlocked contact details | yes | yes | yes | yes | no |
| CRM read / write | yes | yes | yes | yes | read |
| Transfer ownership / close workspace | yes | no | no | no | no |

---

## Credit and pricing configuration (Super Admin)

Super Admin → **Configuration & packages**:

- **Unlock cost (credits)** — default cost per unlock (default 5). Per-category overrides live in `settings/platform.categoryCosts` (editable via API/config or console).
- **Starter credits** and **starter plan** — applied once when a workspace is created.
- **Credit packages** — Starter, Growth, Professional, Business, Enterprise by default. Each has name, price, currency, credits, validity days, seats, export permission, bulk-unlock permission, support level, extra-credit price, feature list, popular flag and archive state. Packages are templates; the Super Admin controls every value.
- **Limits** — searches/day, unlocks/day, exports/day, bulk unlock max, max page size.
- **Modules** — toggle prospects, CRM, pipeline, tasks, exports, bulk unlock, support.
- **Announcements** — active/hidden banners shown in customer workspaces.
- **Maintenance mode** — blocks customer workspace routes with a custom message.
- **Support contact** — support email, hours and note shown on the landing page, Help Center and Support page. Leave empty if you do not have one; no contact details are invented.
- **Legal texts** — Privacy, Terms, Acceptable Use, Refund and Data Handling are editable placeholders. They are **templates**, not legal advice: have them reviewed before selling.

### Payment flow

Online payments are **not enabled**. Customers submit a credit request from Credits & plans. The Super Admin opens **Credit requests → Mark paid**, enters the payment reference and amount received (verified outside V-Base), and only then credits are added and the plan is activated. No wallet is credited from a browser message or unverified callback. A future Razorpay (or other) integration should call the same server-side adjustment logic only after webhook signature verification and refund handling are implemented and tested.

---

## Backup and recovery

Firebase Spark has **no managed Firestore backups, point-in-time recovery or managed restore**. V-Base uses application-level exports:

- Customer: Settings → **Backup & export** — full JSON backup, per-record CSV exports, unlocked contacts, ledger (owner/admin). A reminder appears when the last full backup is older than 7 days; the date is stored in the browser.
- Super Admin: **Export config** (`GET /api/v1/admin/export`) exports platform configuration, packages, legal texts, org summaries and stats (no CRM contact details).
- Recovery: Import Center → choose type → upload CSV/XLSX → map columns → preview (duplicates skipped) → confirm.
- Workspace closure: immediate suspension, 30-day retention, then Super Admin **Customers → Details → Purge workspace** (type the workspace name; requires `confirmDelete: true`). Account deletion disables the user immediately and is completed by the Super Admin after 30 days.
- Store exports encrypted and outside V-Base. Export files can contain unlocked contact details.

### Legacy data backup and migration

The existing FastAPI/PostgreSQL data is not deleted. To back it up and load it into the new cloud database (masking happens on the server):

```bash
# Backup only (writes backups/legacy-contacts-<timestamp>.json, gitignored)
.venv/Scripts/python.exe scripts/migrate_prospects_to_firestore.py \
  --dsn "$(cat .local-secrets/neon_dsn_asyncpg.txt)" --skip-import

# Backup + import through the admin API
VBASE_API_URL="https://v-base.<subdomain>.workers.dev/api/v1" \
VBASE_FIREBASE_API_KEY="..." VBASE_ADMIN_EMAIL="admin@example.com" VBASE_ADMIN_PASSWORD="..." \
.venv/Scripts/python.exe scripts/migrate_prospects_to_firestore.py \
  --dsn "$(cat .local-secrets/neon_dsn_asyncpg.txt)"
```

The script needs the legacy Neon database to be reachable. During this build the connection to Neon timed out from this machine, so no backup file was created here; run the command above where Neon is reachable before relying on the cloud prospect base.

---

## Security model

- Firebase ID tokens verified on every protected request (issuer + audience + signature via Google's securetoken JWKS); unverified email accounts are blocked from workspace actions.
- Workspace and role are resolved from Firestore on each request. Support access requires an active grant with an expiry and reason; every action is audited.
- `firestore.rules` deny all client reads/writes. The service-account JSON exists only as a Cloudflare secret and in `.dev.vars` (gitignored).
- CORS allow-list from `ALLOWED_ORIGINS`; responses are `Cache-Control: no-store`.
- Input validation with Zod, allowlist projections, no SQL, Firestore REST parameters only.
- Best-effort per-isolate rate limits plus per-workspace daily usage counters (searches, unlocks, exports) with clear `LIMIT_REACHED` errors.
- Credit changes only through atomic server commits with preconditions; ledger entries are never updated.
- Exports and bulk unlock are plan/role gated; audit logs record unlocks, exports, credit changes, invitations, admin actions.
- Client clears auth/workspace state on sign-out.

---

## End-to-end smoke test (real Firebase project)

`scripts/smoke-e2e.mjs` tests a **deployed** Worker and Hosting site end to end. It uses only Node built-ins (Node 20+).

It covers:

- signup through Firebase Auth for a Super Admin, workspace A owner and workspace B owner;
- email verification enforcement (unverified onboarding is refused), then admin verification and token refresh;
- Super Admin bootstrap in Firestore, onboarding, starter credits and duplicate-onboarding rejection;
- prospect import by the Super Admin, masked-only search, unlock charge, identical replay of the idempotency key, key reuse conflict (409), free already-unlocked unlock, and two concurrent unlocks charging once;
- CRM add-to-crm idempotency and tenant isolation: workspace B cannot read or change A's CRM contact, sees no unlock, sees masked-only data, cannot switch workspace with `X-Support-Org`, unlocks the same prospect on its own wallet, and a forged `orgId` stays in B;
- Super Admin checks: normal users get 403 on admin routes; admin lists orgs, grants and reverses credits, suspends and reactivates a workspace, and support access is refused before a grant and after revoke;
- frontend hosting (HTTP level, no browser): landing page, headers, asset loading, hero copy and API origin in the built bundle, SPA route rewrites, and the CORS preflight from the Hosting origin.

The script creates its own test users, workspaces, and prospects. By default it removes them at the end (workspaces through the admin purge API, prospects and admin document through the service account, users through Firebase Auth admin). `platform_stats` counters and `platform_audit` entries remain. Pass `--keep-data` to keep everything for debugging.

```bash
# PowerShell
$env:FIREBASE_PROJECT_ID="your-project-id"
$env:FIREBASE_API_KEY="your-web-api-key"
$env:FIREBASE_SERVICE_ACCOUNT="C:/path/to/service-account.json"
$env:VBASE_API_URL="https://v-base.<subdomain>.workers.dev/api/v1"
$env:VBASE_SITE_URL="https://<project>.web.app"
node scripts/smoke-e2e.mjs

# bash
FIREBASE_PROJECT_ID=your-project-id FIREBASE_API_KEY=your-web-api-key \
FIREBASE_SERVICE_ACCOUNT=./service-account.json \
VBASE_API_URL=https://v-base.<subdomain>.workers.dev/api/v1 \
VBASE_SITE_URL=https://<project>.web.app \
node scripts/smoke-e2e.mjs

# API only (no Hosting checks yet)
node scripts/smoke-e2e.mjs --skip-frontend
```

Requirements: the Worker must have `FIREBASE_SERVICE_ACCOUNT`, `FIREBASE_PROJECT_ID` and `ALLOWED_ORIGINS` set; Firestore rules and indexes must be deployed; the service-account key must have Firestore and Firebase Auth admin access (the key generated in the Firebase console normally has this). Use `SMOKE_EMAIL_DOMAIN` if `example.com` is not accepted for test accounts. Run `node scripts/smoke-e2e.mjs --help` for all variables.

This script was syntax-checked and its argument checks were run here, but it was **not** executed against a live project because no Firebase project or deployment exists yet.

## Tests and builds (what actually ran)

| Check | Result |
|---|---|
| `cd api && npx tsc --noEmit` | passed |
| `cd api && npx vitest run` | **15 tests passed** (masking, public/private document separation, category cost overrides, idempotency-key validation, CSV escaping) |
| `cd api && npx wrangler deploy --dry-run` | passed — Worker bundles (`403 KiB / 83 KiB gzip`) |
| `cd apps/cloud && npm test` | **4 tests passed** (unlock request sends one idempotency key in header and body) |
| `cd apps/cloud && npm run type-check` | passed |
| `cd apps/cloud && npm run build` | passed (production bundle built) |

Not executed: `scripts/smoke-e2e.mjs` against a deployed project, live deployment, the legacy 387-test backend suite, the legacy `apps/web` build. `wrangler` on this machine is not logged in and no Firebase project credentials exist here, so no cloud resource was created or deployed.

---

## Remaining launch requirements and limitations

1. **Deploy with your credentials**: use `scripts/setup-firebase.mjs` and `scripts/deploy-cloud.mjs` (see `docs/LAUNCH_SETUP.md`), or follow the manual steps above. No URLs are reported because nothing was deployed.
2. **Firebase console setup**: enable Email/Password and (optionally) Google sign-in, add authorized domains for Hosting/custom domain, create the first `platform_admins/{uid}` document.
3. **App Check**: not enforced by the Worker yet. Add it after the Firebase project exists (register the web app, then verify App Check tokens in the Worker). Firestore rules already block direct client access.
4. **Email delivery**: verification and password reset use Firebase's built-in emails. Invitations and support replies are in-app only (invite links are copied manually; support replies create in-app notifications). There is no transactional email provider configured.
5. **Payments**: manual verification only. Do not claim online payments until a provider (e.g. Razorpay) is integrated with webhook signature checks, confirmation and refunds.
6. **Search semantics**: word-token search (`array-contains` on one token) plus equality filters, and offset pagination capped at 200 pages. This is not substring/full-text search; it is the Spark-compatible design. Missing composite indexes fall back to an unsorted page.
7. **Unlocked list reads**: the API reads unlock records for the workspace (capped at 300) and filters in the Worker. Fine for normal volumes; add indexes/queries if a workspace unlocks thousands.
8. **Quota handling**: daily limits and low-credit warnings are implemented; Firebase Spark daily read/write quotas are not monitored in real time. When Firestore rejects a call the API returns a clear `STORAGE_ERROR` (503).
9. **Data quality**: verification status comes from imported source data; V-Base does not perform email/phone verification and never labels a contact verified without a verification event.
10. **Legal**: all legal texts are editable templates and need review for your jurisdiction. Opt-out suppression for outreach is described in the Acceptable Use template but there is no automated suppression list yet.
11. **Legacy app**: `apps/web` and `backend/` remain in the repository as reference/data source; the old Render service is no longer configured. Do not run both product frontends against the same domain.
12. **Category cost overrides** exist in platform config and are honoured by unlock pricing; the Super Admin UI edits the default cost and packages, while category overrides are set via config/API.
13. **No environment was live-tested**: the tests above cover pure logic and builds. Tenant isolation, unlock transactions and admin flows must be smoke-tested against your real Firebase project before taking paying customers (see the launch checklist in `docs/SAAS_LAUNCH_CHECKLIST.md`).
