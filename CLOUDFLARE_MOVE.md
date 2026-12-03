# Move V-Base frontend to your own Cloudflare Workers host

This is the move-in-a-nutshell for the V-Base React SPA. The project already
builds a Cloudflare-friendly bundle: a Worker that serves the built SPA from an
assets binding and proxies `/api/*` to the backend.

The handoff assumes you have your own Cloudflare account and will deploy this
from your machine or your own CI. Nothing in this workspace can deploy into your
Cloudflare account without your credentials.

## What to deploy

From `apps/web/`:

- Worker entrypoint: `worker/index.js`
- Built static files: `dist/` (contains `dist/index.html` and `dist/assets/`)
- Config: `wrangler.jsonc`
- Manifest reference: `sites-manifest.json`

`wrangler.jsonc` is the canonical deploy config. Its key bits:

- `name: "vbase"`
- `main: "./worker/index.js"`
- `compatibility_date: "2026-10-01"`
- `assets.directory: "./dist"`
- `assets.not_found_handling: "single-page-application"`
- `assets.html_handling: "auto-trailing-slash"`
- `vars.API_ORIGIN` is empty by default and must be set for a real backend.

## How the worker works

`worker/index.js` does two things:

1. Anything under `/api` or `/api/...` is reverse-proxied to
   `env.API_ORIGIN`. If `API_ORIGIN` is empty, `/api/*` returns a clear 503.
2. Everything else is served by `env.ASSETS.fetch(request)`, which includes the
   SPA `index.html` and the hashed JS/CSS in `dist/assets/`.

That means the worker treats the frontend and the API as one origin. The API
sets an HttpOnly session cookie and checks an exact Origin allow-list, so
same-origin serving keeps the cookie first-party and removes CORS.

## Build first

From `apps/web/`:

- `npm run build`

That runs `tsc -b && vite build` and writes `dist/`. Deploy the result of that
build, not the source tree.

## Deploy

Two common paths. Pick one.

### Wrangler from the command line

From `apps/web/`:

- `npx wrangler deploy`

If you want to set `API_ORIGIN` at deploy time for a one-off:

- `npx wrangler deploy --var API_ORIGIN=https://vbase-api.example.com`

### Wrangler with config + variables

A cleaner long-term path is to put `API_ORIGIN` into Wrangler config/secrets
once, then deploy normally:

- Set it as a Wrangler variable or secret in your project config, then
  `npx wrangler deploy`.

For a permanent backend URL, prefer a secret if the value should not be public
in config. For a plain proxy target this project treats `API_ORIGIN` as a
normal worker variable, so either a variable or a secret is fine as long as the
worker can read `env.API_ORIGIN`.

## Environment variables that matter

### Frontend worker

- `API_ORIGIN` — the backend base URL the worker proxies to, e.g.
  `https://vbase-api.example.com`. Must be an absolute URL. When unset, the SPA
  still loads but `/api/*` returns 503.

The browser bundle itself does not need `API_ORIGIN`. `apps/web/src/lib/api.ts`
defaults to same-origin `/api/v1`, and the worker makes that same-origin by
proxying `/api/*`. If you ever host the SPA away from the worker proxy for some
reason, set `VITE_API_BASE` at build time, e.g.
`VITE_API_BASE=https://vbase-api.example.com/api/v1`, but the intended setup is
same-origin proxying.

### Backend

The backend must allow the new frontend origin. In `backend/.env` or your
deployment env:

- `FRONTEND_URL` — exact browser origin that calls the API, including scheme, e.g.
  `https://vbase.your-subdomain.workers.dev`
- `EXTRA_ALLOWED_ORIGINS` — comma-separated extra origins for preview deploys or
  custom domains
- `ENVIRONMENT=production` — forces secure cookies in production
- `SECRET_KEY` — real random session key, not the placeholder
- `DATABASE_URL` — real PostgreSQL DSN, `postgresql+asyncpg://...`

`FRONTEND_URL` must match the deployed frontend origin exactly. If it still says
`http://localhost:5173` or the old Freebuff URL, login and API calls will be
refused.

## Backend hosting note

This move only relocates the frontend worker. The backend is FastAPI + PostgreSQL:

- Backend package: `backend/`
- Python entrypoints in `backend/pyproject.toml`: `vbase-run`, `vbase-migrate`,
  `vbase-admin`, `vbase-backup`
- Requires PostgreSQL; there is no SQLite fallback

If the backend is not already running somewhere reachable, the worker will return
502 for `/api/*`. If both frontend and backend are moving, deploy the backend
first or at the same time, then point `API_ORIGIN` at it.

## Suggested rollout order

1. Deploy the backend somewhere reachable, if it is not already.
2. Deploy the frontend worker with `API_ORIGIN` set to the live backend.
3. Set `FRONTEND_URL` on the backend to the worker origin.
4. Open the worker origin and confirm the app shell loads.
5. Sign in, then confirm `/api/v1/auth/me` and a real page like `/dashboard` or
   `/companies` work.

## Minimal verification

After deploy, check:

- The worker origin serves `index.html` and the SPA bundle.
- `/api/` returns something other than the 503 “API origin is not configured”
  response once `API_ORIGIN` is set.
- Login works and the session cookie is set.
- A normal page in the app loads through the worker proxy, not directly against
  the backend origin.

## Files that must not be uploaded as public assets

Do not ship these as static assets or bundle them into the worker:

- `backend/.env`, `apps/web/.env`, `.env`
- `backups/*`, `uploads/*`
- Any file containing secrets, session keys, or database credentials

Only the built `dist/` and `worker/index.js` belong in the Worker deployment.

## If you want me to verify the new host

Once the Worker is live, give me the new origin and I can open it and confirm:

- the app shell renders
- `/api/*` is wired correctly
- login and a real app page work

If the backend is moving too, I can only verify the frontend side unless you
also point me at the backend or give me a way to reach it.
