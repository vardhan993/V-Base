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

## Access key (required)

Convex answers anyone who has the deployment URL. Every public function checks a
shared access key, so both places must have the same value:

1. Convex deployment env var `VBASE_CONVEX_ACCESS_KEY`
   (`cd apps/web && npx convex env set VBASE_CONVEX_ACCESS_KEY <value>`).
2. Web build var `VITE_CONVEX_ACCESS_KEY` in `apps/web/.env.local` and in the
   hosting build settings.

If the Convex var is missing, every function refuses to run. If the build var is
missing or different, the page gets "Not allowed: missing or wrong access key".

This key is in the browser bundle, so it is not per-user security. It blocks a
stranger with only the URL. Add Convex Auth or a signed token from the REST API
before this data becomes sensitive.

## Build the live site against Convex

`apps/web/.env.local` holds the dev deployment URL, and Vite lets `.env.local`
win over `.env`. A plain `npm run build` therefore ships the dev URL. Pass the
production values on the build line so they win:

```bash
cd apps/web
VITE_CONVEX_URL=https://good-panda-959.convex.cloud \
VITE_CONVEX_ACCESS_KEY=<access key> \
npm run build
# then deploy dist/ to Freebuff Sites with apps/web/deploy-manifest.json
```

Check the result before uploading: `grep -rl good-panda-959 dist/assets` must
find `dist/assets/ai-crm-*.js`, and no file may contain the dev subdomain.

### Data copy

`scripts/import_to_convex.py` reads Neon (`DATABASE_URL`) and writes to the
deployment with `VBASE_CONVEX_ACCESS_KEY`:

```bash
DATABASE_URL="$(cat .local-secrets/neon_dsn_asyncpg.txt)" \
VBASE_CONVEX_ACCESS_KEY=<access key> \
.venv/Scripts/python.exe scripts/import_to_convex.py
```

The AI CRM quality card scores the newest 8,000 rows per table, because one
Convex function may read about 32k documents and this workspace has more
contacts than that. The page says "From the newest rows only" when this applies.
