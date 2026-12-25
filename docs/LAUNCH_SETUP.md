# V-Base launch setup

This runbook takes a clean checkout to a deployed, verified V-Base on free plans only: Firebase Spark + Cloudflare Workers free.

Three scripts do the work:

| Script | Purpose |
|---|---|
| `scripts/setup-firebase.mjs` | Create or select the Firebase project, create the Web app and Firestore (default) database, write `.firebaserc` and `apps/cloud/.env.production`, deploy Firestore rules + indexes |
| `scripts/bootstrap-super-admin.mjs` | Create or re-activate the first Super Admin by writing `platform_admins/{uid}` |
| `scripts/deploy-cloud.mjs` | Billing guard, Worker secret, Worker deploy, frontend build, Hosting deploy, post-deploy checks |
| `scripts/smoke-e2e.mjs` | End-to-end verification of signup, isolation, unlock, replay and admin checks (see `README.md`) |

No script creates, links, or enables a billing account, Cloud Functions, or Cloud Storage.

---

## 0. Prerequisites

- Node.js 20 or newer.
- A Google account for Firebase, and the Firebase CLI:
  ```bash
  npm install -g firebase-tools
  firebase login
  ```
- A Cloudflare account (free) and Wrangler login:
  ```bash
  cd api
  npx wrangler login
  cd ..
  ```
  For CI, set `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` instead of logging in.
- Nothing else. No credit card is needed.

The service-account key is generated in step 2, after the project exists. Keep it outside the repository (for example `~/.vbase/firebase-sa.json`). It is gitignored only when placed in the paths in `.gitignore`, so the safe choice is a folder outside the repo.

---

## 1. Firebase project setup

Choose a globally unique project ID (for example `vbase-prod-4821`) and a Firestore location near your users (`asia-south1`, `nam5`, `europe-west3`, …). Run `firebase firestore:locations` for the list. The location cannot be changed later.

```bash
node scripts/setup-firebase.mjs --project <project-id> --create \
  --display-name "V-Base" --firestore-location asia-south1
```

For an existing project that already has a Firestore database:

```bash
node scripts/setup-firebase.mjs --project <project-id>
```

The script:

1. Checks the Firebase CLI and login.
2. Uses the project, or creates it with `--create` (Spark plan by default, no billing).
3. Creates a Web app "V-Base Cloud" when the project has none.
4. Creates the Firestore `(default)` database in standard edition when it is missing (needs `--firestore-location`).
5. Writes `.firebaserc` and `apps/cloud/.env.production` (public Web app config only; both gitignored).
6. Deploys `firestore.rules` (deny all browser access) and `firestore.indexes.json`.
7. Prints the short list of console-only steps.

### Console-only steps (once)

1. **Enable sign-in methods:** open `https://console.firebase.google.com/project/<project-id>/authentication/providers`.
   - Enable **Email/Password** (required).
   - Optionally enable **Google**.
2. **Authorized domains:** `Authentication > Settings > Authorized domains`.
   - `<project-id>.web.app` and `<project-id>.firebaseapp.com` are added automatically.
   - Add your custom domain if you use one.
3. **Templates (optional):** `Authentication > Templates` — review the verification and password-reset email wording. Firebase sends these emails automatically; no paid email service is used.

### Manual alternative (if you prefer the console)

1. Create the project in the Firebase console (Spark, no billing).
2. Add a Web app and copy the config values.
3. Create a Firestore database: **Standard edition**, production mode, choose the location.
4. Write `.firebaserc` with `{ "projects": { "default": "<project-id>" } }`.
5. Run `firebase deploy --only firestore:rules,firestore:indexes --project <project-id>`.

Do **not** upgrade the project to Blaze or link a billing account.

### Verify Spark in the console

Firebase console → Project settings → Usage and billing should show the **Spark** plan and no billing account. The deploy script also checks this through the Cloud Billing API.

---

## 2. Service account and Worker secrets

### Generate the key

Firebase console → Project settings → Service accounts → **Generate new private key**. Save the JSON file outside the repository.

This one key is used for:

- the Worker secret `FIREBASE_SERVICE_ACCOUNT` (runtime Firestore access and ID-token checks);
- `scripts/deploy-cloud.mjs` (Firebase CLI runs with `GOOGLE_APPLICATION_CREDENTIALS`, deploy reads billing state and Web app config);
- `scripts/bootstrap-super-admin.mjs` (Firestore write + Auth lookup);
- `scripts/smoke-e2e.mjs` (test users, verification, cleanup).

The console-generated service account normally has the needed access. If a later step reports a permission error, grant the service account **Project Viewer** (`roles/browser`) for the billing read and the Firebase roles needed for Hosting/rules deploy (Editor or Firebase Admin covers both).

Never commit the key. Never paste it into `wrangler.jsonc`, `apps/cloud/.env*`, or chat.

### Worker secrets and vars (done automatically by step 3)

The deploy script sets the secret and the production variables for you:

- Secret: `FIREBASE_SERVICE_ACCOUNT` — uploaded with `wrangler secret put`, piped from the key file. The value is never printed.
- Vars, passed with `wrangler deploy --var`:
  - `FIREBASE_PROJECT_ID=<project-id>`
  - `ENVIRONMENT=production`
  - `ALLOWED_ORIGINS=<site origin>,https://<project-id>.web.app,https://<project-id>.firebaseapp.com[, extra origins]`

If you prefer to do it manually:

```bash
cd api
npx wrangler secret put FIREBASE_SERVICE_ACCOUNT   # paste the full JSON when prompted
npx wrangler deploy \
  --var FIREBASE_PROJECT_ID:<project-id> \
  --var ENVIRONMENT:production \
  --var ALLOWED_ORIGINS:https://<project-id>.web.app
```

`api/.dev.vars` is only for local development and stays gitignored.

---

## 3. Reproducible deploy

Set the environment once per shell.

PowerShell:

```powershell
$env:FIREBASE_PROJECT_ID = "<project-id>"
$env:FIREBASE_SERVICE_ACCOUNT = "C:/Users/<you>/.vbase/firebase-sa.json"
# Optional for a custom domain:
# $env:VBASE_SITE_URL = "https://app.example.com"
# $env:VBASE_API_URL  = "https://api.example.com/api/v1"
# $env:ALLOWED_ORIGINS = "https://www.example.com"
node scripts/deploy-cloud.mjs --check   # preflight only, changes nothing
node scripts/deploy-cloud.mjs
```

bash / Git Bash:

```bash
export FIREBASE_PROJECT_ID=<project-id>
export FIREBASE_SERVICE_ACCOUNT=~/.vbase/firebase-sa.json
node scripts/deploy-cloud.mjs --check
node scripts/deploy-cloud.mjs
```

`FIREBASE_SERVICE_ACCOUNT` accepts either a file path or the JSON itself. `GOOGLE_APPLICATION_CREDENTIALS` is also accepted.

### What the script does

| Step | Action |
|---|---|
| 1 | Preflight: Node version, Firebase CLI, `firebase.json` contains no Functions/Storage, service account loaded |
| 2 | **Billing guard:** reads `cloudbilling.googleapis.com/v1/projects/<id>/billingInfo`; aborts if `billingEnabled` is true or cannot be read |
| 3 | Checks the Firestore `(default)` database exists |
| 4 | Reads the public Web app config from Firebase Management API (or uses `VITE_FIREBASE_*`, or `apps/cloud/.env.production`) |
| 5 | `npm install` in `api/` and `apps/cloud/`; checks Wrangler and Cloudflare login |
| 6 | `npm run type-check` in both projects |
| 7 | Deploys `firestore.rules` and `firestore.indexes.json` |
| 8 | Uploads `FIREBASE_SERVICE_ACCOUNT` secret, deploys Worker `v-base` with production vars, reads the Worker URL |
| 9 | Builds `apps/cloud` with `VITE_API_BASE` and the Firebase web config injected, deploys Hosting |
| 10 | Verifies `GET <api>/health`, `GET <site>/`, security headers, and the CORS preflight from the site origin |

`--check` stops after step 4 and changes nothing.

### Flags

- `--project <id>` — Firebase project ID (overrides the env var).
- `--check` — preflight only.
- `--skip-install` — skip dependency install (dependencies must already exist).
- `--skip-checks` — skip TypeScript checks.
- `--skip-billing-check` — continue when billing status cannot be read (permission error only). The script still aborts when billing is confirmed enabled. Use it only after confirming Spark yourself in the console.

### Billing guard behavior

- `billingEnabled: true` → the script stops before any cloud change. It never calls an API that changes billing.
- Billing info not readable → the script stops with a permission hint, unless `--skip-billing-check` is passed after manual verification.
- No Cloud Functions, no Cloud Storage, no Firebase extensions are deployed.
- `firebase.json` containing a `functions` or `storage` block makes the script abort.

### Custom domain

1. Connect the Hosting custom domain in Firebase console → Hosting → Add custom domain.
2. Optionally connect a Worker custom domain in Cloudflare → Workers → Settings → Domains & Routes.
3. Add the custom origins to `Authentication > Settings > Authorized domains`.
4. Re-run the deploy with `VBASE_SITE_URL` (and `VBASE_API_URL` when the API uses a custom domain). The script adds the site origin to `ALLOWED_ORIGINS` automatically; list any extra origins (for example `https://www.example.com`) in `ALLOWED_ORIGINS`.

### GitHub Actions deploy

`.github/workflows/deploy.yml` runs the checks on every push and pull request. On push to `main` and on manual runs it deploys the Worker and Hosting with `scripts/deploy-cloud.mjs --skip-checks`. It never passes `--skip-billing-check`, so the billing guard stops the run when billing is enabled or cannot be read.

Repository secrets (Settings → Secrets and variables → Actions → Secrets):

| Secret | Value |
|---|---|
| `FIREBASE_SERVICE_ACCOUNT` | Full contents of the service-account JSON key |
| `CLOUDFLARE_API_TOKEN` | Cloudflare API token with Workers Scripts: Edit |

Repository variables (same page → Variables):

| Variable | Required | Value |
|---|---|---|
| `FIREBASE_PROJECT_ID` | yes | Firebase project ID |
| `CLOUDFLARE_ACCOUNT_ID` | yes | Cloudflare account ID (not sensitive) |
| `VBASE_SITE_URL` | no | Custom Hosting URL (default `https://<project-id>.web.app`) |
| `VBASE_API_URL` | yes for smoke | Worker API base, e.g. `https://v-base.<subdomain>.workers.dev/api/v1` |
| `ALLOWED_ORIGINS` | no | Extra browser origins, comma-separated |
| `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_APP_ID` | no | Public web config overrides |
| `FIREBASE_API_KEY` | no | Web API key for the smoke test (falls back to `VITE_FIREBASE_API_KEY`) |

The workflow writes the key to a temporary file, deploys, and deletes the file in an `always()` step. The deploy job runs only when the event is not a pull request: pushes to `main` and manual runs. Deploys on the same ref do not overlap. Pull requests run only the checks job.

A manual run has two options. `deploy` is on by default; turn it off to skip the deploy and only run the smoke test against the already-deployed site. `run_smoke` is off by default; turn it on to run `scripts/smoke-e2e.mjs` after the deploy (or alone when `deploy` is off). The smoke job uses the same secrets and variables. It creates its own test users, workspaces and prospects, then removes them. It needs `VBASE_API_URL` to be set. If the deploy fails, the smoke job does not run.

The project must already exist with a Firestore `(default)` database and a Web app (run `scripts/setup-firebase.mjs` once). The deploy job runs `npm install`, so the first run can take a few minutes.

### Re-running and rollback

- The script is safe to run again: secret upload, Worker deploy, rules/index deploy, Hosting deploy and builds are repeatable.
- Firestore rules rollback: restore `firestore.rules` from git and run `firebase deploy --only firestore:rules --project <project-id>` (or re-run the script).
- Hosting rollback: Firebase console → Hosting → Release history → Roll back.
- Worker rollback: Cloudflare dashboard → Workers → `v-base` → Deployments → Roll back.

---

## 4. First Super Admin bootstrap

Super Admin access is not based on email or browser data. It is the server-side document `platform_admins/{uid}` with `active: true`.

1. Open the deployed site (printed by the deploy script) and sign up with the admin email. Verify the email through the Firebase email link.
2. Run:

   ```bash
   FIREBASE_PROJECT_ID=<project-id> \
   FIREBASE_SERVICE_ACCOUNT=~/.vbase/firebase-sa.json \
   node scripts/bootstrap-super-admin.mjs --email admin@example.com --name "Founder"
   ```

   Options:
   - `--uid <firebase-uid>` — use this instead of looking up by email.
   - `--name "<note>"` — stored as the `note` field (for example "Founder").
   - `--dry-run` — print what would be written; change nothing.

3. The script looks up the Firebase Auth user by email, writes `platform_admins/{uid}` with `active: true`, and is idempotent (running it for an active admin makes no change).
4. Sign in to V-Base and reload (or press "Refresh access" in the account menu). The sidebar shows **Super Admin**.
5. Add or remove further admins inside **Super Admin → Admins & users**. The server refuses to remove the last active admin.

Console alternative: Firebase console → Authentication → Users → copy the UID → Firestore → create `platform_admins/{uid}` with `active: true` (boolean), `email`, `note`, `createdAt`.

---

## 5. Post-deploy verification

```bash
# Quick check
curl https://v-base.<subdomain>.workers.dev/api/v1/health

# Full end-to-end smoke test (signup, isolation, unlock, replay, admin)
FIREBASE_PROJECT_ID=<project-id> \
FIREBASE_API_KEY=<web-api-key> \
FIREBASE_SERVICE_ACCOUNT=~/.vbase/firebase-sa.json \
VBASE_API_URL=https://v-base.<subdomain>.workers.dev/api/v1 \
VBASE_SITE_URL=https://<project-id>.web.app \
node scripts/smoke-e2e.mjs
```

The smoke test creates its own test users, workspaces, and prospects, then removes them. It leaves `platform_stats` counters and `platform_audit` entries. Pass `--keep-data` to keep test data for inspection.

Then work through `docs/SAAS_LAUNCH_CHECKLIST.md` for the browser flows that the script does not cover (Kanban drag-and-drop, imports, exports, support reply UX, and the remaining security checks).

---

## 6. Free plan guarantee and limits

What runs on free plans:

- Firebase Authentication (email/password; Google sign-in if enabled) and its built-in verification/reset emails.
- Cloud Firestore on Spark (daily read/write/delete quotas apply).
- Firebase Hosting (static files, SSL, custom domain).
- Cloudflare Workers free plan (daily request limit; CPU limits).
- App-level exports (JSON/CSV backups) — there is no managed Firestore backup on Spark.

Not included and not enabled by these scripts:

- Cloud Functions or any serverless compute on Firebase.
- Cloud Storage / paid Firebase Storage.
- Blaze plan or any paid Firebase service.
- Online payment processing.

If the project ever needs Blaze (for example to remove Spark quotas), do it deliberately in the Firebase console; `scripts/deploy-cloud.mjs` will then refuse to deploy until the billing guard is satisfied or you pass `--skip-billing-check` after review. Never place paid features in this deploy path by accident.

---

## 7. Troubleshooting

| Symptom | Cause and fix |
|---|---|
| `Could not read the billing status … HTTP 403` | Service account cannot view the project. Give it Project Viewer (`roles/browser`) or Editor, or confirm Spark in the console and rerun with `--skip-billing-check`. |
| `Billing is ENABLED on this project` | Project is on Blaze (or a paid plan). Use a Spark project or disable billing in Google Cloud console. The script will not change billing. |
| `No Firestore (default) database exists` | Run `node scripts/setup-firebase.mjs --project <id> --firestore-location <region>`. |
| `Firebase Web app config is missing` | Run `node scripts/setup-firebase.mjs --project <id>` or set `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_APP_ID`. |
| `Cloudflare is not authenticated` | Run `npx wrangler login` inside `api/`, or set `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`. |
| `Firebase CLI not found` | `npm install -g firebase-tools`, or set `FIREBASE_CLI` to the CLI path. |
| `CORS preflight failed for https://…` | Add that origin to `ALLOWED_ORIGINS` and redeploy the Worker (or set `VBASE_SITE_URL` correctly). |
| Smoke test cannot read billing/Auth admin | The service account needs `resourcemanager.projects.get` (for billing) and Firebase Auth admin access (the console-generated Admin SDK key normally has both). |
| Hosting loads but API calls fail with `Failed to fetch` | Frontend was built without `VITE_API_BASE`. Use `scripts/deploy-cloud.mjs`, which injects it. |
| Worker `health` returns 503 `NOT_CONFIGURED` | Secret or `FIREBASE_PROJECT_ID` missing or wrong. Re-run the deploy script and confirm the secret is `FIREBASE_SERVICE_ACCOUNT`. |
