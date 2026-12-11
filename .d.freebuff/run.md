# V-Base preview - how to run

## How to reproduce the artifacts

COPY files from the main checkout (never symlink):

- `backend/.env.example` → `backend/.env` (fill in real values; the template documents every variable)
- `apps/web/.env.example` → `apps/web/.env` (leave `VITE_API_BASE` blank for dev proxy)

Install dependencies:

- Backend Python deps: the project uses a `.venv` at repo root with `backend/src` on `PYTHONPATH`. Install with `pip install -e backend` (or your own venv).
- Frontend Node deps: `cd apps/web && npm install` (requires Node 24 / npm 11 per `package.json` engines).

Preconditions the project needs to serve:

- A running PostgreSQL instance (the backend refuses to start without a DB URL). The `scripts/windows/postgres.bat` helper starts a throwaway Docker container on `127.0.0.1:5433` with database `vbase` and the credentials in `backend/.env.example`. Run `scripts/windows/postgres.bat` first, then `scripts/windows/migrate.ps1` to apply migrations.
- Docker must be available locally for the `postgres.bat` helper to work; alternatively point `DATABASE_URL` at your own PostgreSQL.
- No Node service worker, WebSocket, or browser-only API is required for the preview to render; the SPA communicates over HTTP to the proxied API.

## How to run the server

Frontend (Vite dev, port 5173, proxies `/api` to the backend on 8000):

```powershell
cd D:\V-Base\apps\web
npm run dev
```

Backend (FastAPI/uvicorn, port 8000, runs from `backend/src`):

```powershell
cd D:\V-Base
$env:PYTHONPATH = (Join-Path $PWD "backend\src")
python -m uvicorn nexus.app:app --host 127.0.0.1 --port 8000 --log-level info
```

The frontend dev server proxies `/api/*` to `http://127.0.0.1:8000`, so both need to be running for a fully working preview. The frontend alone will show the SPA shell but API calls will fail (the proxied target is not present).

Run doc updated: 2026-10-15
