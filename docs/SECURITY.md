# Security

This document is the result of a full audit of V-Base (API + SPA). It lists what
protects the app, what changed in this round, and the steps that stay with the
operator because they need a real provider account.

## Controls in place

| Area | What protects it |
| --- | --- |
| Passwords | Argon2id (64 MiB, t=3, p=4) through `argon2-cffi`. Plain passwords are never stored or logged. `needs_rehash` upgrades old hashes on sign-in. |
| Sessions | Opaque 48-byte random token in an `HttpOnly`, `SameSite=Lax`, `Secure` (production) cookie. Only the SHA-256 of the token is stored, so a database leak cannot be replayed. Sessions can be revoked and expire. |
| CSRF | Origin/Referer allow-list plus a double-submit token (`vbase_csrf` cookie echoed in `X-CSRF-Token`) on every unsafe request. |
| Access control | Role matrix in `backend/src/nexus/core/permissions.py` (admin / manager / rep), checked on the server for every route. Record visibility is narrowed in SQL, so guessing an id returns nothing. |
| Tenant isolation | `organization_id` on every tenant table, enforced centrally by `nexus/core/tenancy.py` (contextvar + `with_loader_criteria` + flush hook). Queries are fail-closed. |
| SQL injection | SQLAlchemy Core/ORM everywhere; the few raw statements use bound parameters or a fixed table list. |
| XSS | React escapes all values. The bundle has no `dangerouslySetInnerHTML`, `innerHTML`, `eval` or `new Function`. |
| Rate limiting | Per-IP sliding window: 10/min on credential endpoints, 240/min on writes and session probes, 5/min on the public contact form. |
| Security headers | API: `nosniff`, `DENY`, referrer policy, CSP `default-src 'none'`, Permissions-Policy, COOP/CORP, HSTS in production, no `Server` header. SPA (Worker): full CSP, HSTS, `nosniff`, `DENY`, Permissions-Policy. |
| CORS | Exact origin allow-list. Localhost origins are added only outside production. |
| Debug surface | `/docs`, `/redoc` and `/openapi.json` are off when `ENVIRONMENT=production`; `DB_ECHO` is off; the production boot refuses the placeholder `SECRET_KEY` or the dev `DATABASE_URL`. |
| Database transport | TLS is used whenever `DATABASE_URL` says `sslmode=…`, and is forced in production for any non-loopback host that omitted it. |
| Uploads | Extension allow-list, 50 MB cap, filenames reduced to a safe basename, and every stored path is checked to stay inside the uploads directory. |
| Secrets | Only `.env.example` files are tracked. `.env`, `.local-secrets/`, `uploads/`, `backups/` and `dist/` are ignored. |

## Fixed in this round

- **Whole-database endpoints were open to any signed-in user.** `GET/POST
  /settings/keys`, `POST /settings/backup`, `GET /settings/backups`,
  `POST /settings/backup/verify`, `GET /settings/export-db` and
  `GET /settings/download-db` read or wrote across every tenant. They now
  require the operator account (`require_superuser`).
- **Settings values could leak credentials.** `GET /settings/keys` masks any
  value whose key contains `api_key`, `secret`, `token`, `password` or
  `refresh`, so a stored provider key is never returned in full.
- **`/settings/app` exposed server internals.** Paths, the `pg_dump` path and
  the database host are returned only to the operator.
- **Localhost was a trusted origin in production.** CORS and the CSRF origin
  gate now accept only `FRONTEND_URL` and `EXTRA_ALLOWED_ORIGINS` when
  `ENVIRONMENT=production`.
- **The SPA shipped no browser security policy.** The Worker now sets CSP,
  HSTS, `nosniff`, frame denial and Permissions-Policy on every response.
- **Admin screens were reachable by URL for any signed-in user.** `/backup` and
  `/crm/scoring` are now behind an operator guard, and the menu hides them from
  other roles. The API already refused these calls; this keeps the UI honest.
- **`react-router` had two high-severity advisories.** Updated; `npm audit` now
  reports 0 vulnerabilities.

## Mobile layout

The shell is full height on phones (`100dvh`), respects safe-area insets,
uses a hamburger drawer for navigation, and table cells wrap instead of
forcing a wider-than-screen grid. Page padding drops to 12 px below the `sm`
breakpoint.

## Operator checklist (needs provider access)

1. `SECRET_KEY`: 48 random bytes — `python -c "import secrets; print(secrets.token_urlsafe(48))"`.
2. `DATABASE_URL`: keep `?sslmode=require` on the Neon/Render string.
3. `FRONTEND_URL` and `EXTRA_ALLOWED_ORIGINS`: the exact deployed origins, no
   trailing slash, no wildcard.
4. Rotate any key that was ever pasted into chat, a commit or a screenshot.
5. Keep `pg_dump` backups out of the repository, and download them from the
   Backup page only as the operator account.
6. Razorpay / Gmail keys stay in the environment or the settings table; never in
   `VITE_*` variables, which are public.

## Known limits

- Rate limiting is in-process. Render Free runs one instance, so the limit is
  global in practice; behind several instances each one enforces its own window.
  A shared store (Redis) is the fix if the app scales out.
- Session revocation is per row; there is no device list for the end user yet.
- `tags.name`, `crm_pipelines.name` and `crm_quotes.quote_number` are globally
  unique, so two tenants cannot reuse the same name. Not a data leak, but a
  usability limit of the shared schema.
