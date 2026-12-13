# Moving the V-Base backend to Convex

The app currently runs on FastAPI + PostgreSQL. Convex is a good fit for the
mobile-first goal: realtime queries, no server to cold-start (Render free
instances sleep), and typed functions the React app can call directly.

The cut-over is staged because the existing backend is large: 37 routers,
import engine, auth, sessions, CSRF, roles and 387 tests. Replacing it in one
step would take the live product down.

## Stage 1 — foundation (needs a Convex account)

1. Create a project at <https://dashboard.convex.dev> (free tier).
2. In `apps/web`:

   ```bash
   npm install convex
   npx convex dev          # writes VITE_CONVEX_URL and generates convex/_generated
   ```

3. Add the schema and functions under `apps/web/convex/`:
   - `schema.ts` — `users`, `companies`, `contacts`, `leads`, `activities`,
     `notes`, `tasks`, `importJobs` with the same fields the API returns today.
   - `leads.ts` — list, get, create, update, outcome, plus `trends`.
   - `contacts.ts`, `companies.ts` — list/search/create/update.
   - `ai.ts` — score breakdown and next action, ported from
     `backend/src/nexus/core/lead_scoring.py`.
   - `imports.ts` — an action that parses CSV/XLSX and writes rows in batches.

4. Add auth with [Convex Auth](https://labs.convex.dev/auth) (password or
   Google). Session cookies replace the FastAPI session + CSRF pair.

5. Set `VITE_CONVEX_URL` in the frontend build. `apps/web/src/lib/api.ts` is
   the single place that talks to the API, so a `convex` client module can sit
   beside it and pages can switch one at a time.

## Stage 2 — migrate reads

Point the AI CRM, leads, contacts and companies pages at Convex queries. The
REST API keeps serving every other page, so nothing breaks mid-migration.

## Stage 3 — migrate writes and imports

Move creates, updates, outcomes and the import wizard to Convex mutations and
actions. Copy existing rows with a one-off script that reads
`/api/v1/exports` and calls a Convex import mutation.

## Stage 4 — retire FastAPI

Delete `render.yaml`, the Render service and the keep-alive workflow. Keep the
PostgreSQL dump as the archive.

## What is needed from you

A Convex account (the project is created in your name) and one browser login.
After that the schema, functions and the first migrated screen can be built and
deployed in the same session.

## Per-user sign-in (required)

Convex answers anyone who has the deployment URL, so every public function
needs a signed token for the user who is asking. Nothing secret ships in the
browser bundle.

How it works:

1. The SPA calls `GET /auth/convex-token` on the REST API. The endpoint needs a
   signed-in user.
2. The API signs `{sub, org, adm, iat, exp}` with HMAC-SHA256 and returns it.
   The token lasts 5 minutes.
3. The SPA sends that token as the `token` argument on each Convex call.
4. `convex/auth.ts` checks the signature and the expiry before any data is read
   or written. A bad, missing or expired token is refused.

Set the same secret in two places:

1. Convex deployment env var `VBASE_CONVEX_AUTH_SECRET`
   (`cd apps/web && npx convex env set VBASE_CONVEX_AUTH_SECRET <value>`,
   add `--prod` for the production deployment).
2. API env var `CONVEX_AUTH_SECRET` on the host (Render). Use 32+ characters.

If the Convex value is missing, every function refuses to run. If the API value
is missing or different, `/auth/convex-token` answers 503 and the AI CRM page
shows an error.

Order of a first go-live: set `CONVEX_AUTH_SECRET` on the API, deploy the API,
deploy the Convex functions (`npx convex deploy`), then deploy the site. The code
no longer reads `VITE_CONVEX_ACCESS_KEY` or `VBASE_CONVEX_ACCESS_KEY`.

The production deployment still runs the old access-key code until that
`npx convex deploy`, so keep `VBASE_CONVEX_ACCESS_KEY` set on it until you cut
over. Remove it after the new functions and the new site are live.

## Build the live site against Convex

`apps/web/.env.local` holds the dev deployment URL, and Vite lets `.env.local`
win over `.env`. A plain `npm run build` therefore ships the dev URL. Use the
live build script instead:

```bash
cd apps/web
npm run build:live
# then deploy dist/ to Freebuff Sites with apps/web/deploy-manifest.json
```

`npm run build:live` (`scripts/build-live.mjs`) sets the production Convex URL
for the build, then checks `dist/`: it fails when the prod URL is in no bundle
file, and it fails when the dev deployment name appears at all. Set
`VITE_CONVEX_URL_LIVE` to override the URL.

Check the result before uploading: `grep -rl good-panda-959 dist/assets` must
find `dist/assets/ai-crm-*.js`, and no file may contain the dev subdomain.

### Data copy

`scripts/import_to_convex.py` reads Neon (`DATABASE_URL`) and writes to the
deployment. It signs its own token with `CONVEX_AUTH_SECRET`:

```bash
DATABASE_URL="$(cat .local-secrets/neon_dsn_asyncpg.txt)" \
VBASE_CONVEX_ACCESS_KEY=<access key> \
.venv/Scripts/python.exe scripts/import_to_convex.py
```

One Convex function may read about 32k documents, and this workspace holds more
contacts than that. The quality totals therefore come from `contactQualityPage`
and `companyQualityPage`, which walk each table 8,000 rows at a time; the page
adds the pages up, so the totals stay exact.

## The Convex copy is a snapshot

The copy is one way, from PostgreSQL to Convex. Nothing sends new writes back.

- A lead, contact or company added or edited in the app goes to PostgreSQL only.
- The AI CRM page reads Convex, so it will not show that record until the next
  copy runs.
- A record deleted in PostgreSQL stays in Convex until the next copy and a
  cleanup.
- The copy matches rows by `legacyId`, and by email when a row has no
  `legacyId`. Rows with a duplicate email are merged, so the totals can be
  smaller than in PostgreSQL.

Run the copy again to refresh:

```bash
DATABASE_URL="$(cat .local-secrets/neon_dsn_asyncpg.txt)" \
VBASE_CONVEX_ACCESS_KEY=<access key> \
.venv/Scripts/python.exe scripts/import_to_convex.py
```

Options to keep the two in step: a timer that runs the copy every few minutes
(late rows, simple), a push from the API after each write (fast, needs an
outbox table), or moving the writes to Convex and retiring PostgreSQL. See
the sign-in section above for what each side must have set.
