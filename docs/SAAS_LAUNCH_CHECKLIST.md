# V-Base SaaS launch checklist

Run these checks against your real Firebase project and deployed Worker before taking paying customers.
Each item lists the expected result.

The automated smoke test `scripts/smoke-e2e.mjs` covers the first pass of signup, email verification, onboarding, prospect import, masking, unlock, replay, concurrency, tenant isolation, Super Admin checks, support access, and Hosting/CORS checks. Run it first (see `README.md`), then use this checklist for the browser and product flows it does not cover.

## Setup

1. Firebase project on Spark; Email/Password enabled; web app registered; service-account key generated.
2. `firebase deploy --only firestore:rules,firestore:indexes` succeeds.
3. Worker secrets and vars set; `GET /api/v1/health` returns `{"status":"ok"}`.
4. `GET /api/v1/public/config` returns packages and `paymentMode: "manual"`.
5. First Super Admin document `platform_admins/{uid}` created; sidebar shows Super Admin after sign-in.

## Customer flows

1. Sign up with a new email → verification email arrives → verify → onboarding creates workspace.
2. Starter credits appear in the wallet and ledger with type `starter`.
3. Search returns masked prospects only (check browser Network tab: no full email/phone/name/LinkedIn anywhere before unlock).
4. Unlock with enough credits → contact details return, balance drops, one ledger entry, one audit log entry.
5. Unlock the same prospect again → `alreadyUnlocked: true`, `charged: 0`.
6. Replay the same Idempotency-Key → same result, no extra charge.
7. Open two tabs and unlock the same prospect simultaneously → exactly one charge.
8. Unlock with insufficient balance → HTTP 402 `INSUFFICIENT_CREDITS`, Add Credits shown.
9. Create a second workspace and confirm it sees zero unlocks, contacts, credits and ledger entries of the first.
10. Invite a second user; accept with the wrong email → rejected; accept with the right email → member added.
11. Viewer role: cannot unlock, export, edit CRM, or see unlocked contact details.
12. Suspend a member → their requests return 403 `MEMBER_SUSPENDED`.

## CRM and support

1. Add unlocked prospect to CRM → contact created; adding again returns the existing record.
2. Create a lead → follow-up task is created when automation is on.
3. Drag a deal on the pipeline board → stage persists after reload.
4. Create a support ticket → reply from Super Admin → customer sees reply and notification; status changes work.
5. Export full JSON backup and a CSV → file downloads with manifest/filename and correct rows.
6. Import a CSV with two duplicate rows → preview shows duplicates; confirm imports only new rows.

## Super Admin

1. Adjust credits (grant, deduct, purchase with payment reference) → ledger and wallet match.
2. Reverse an adjustment → new reversal entry; second reversal is refused.
3. Mark a credit request paid → credits added, plan activated, recorded revenue increases only for verified purchases.
4. Suspend an organization → its members get 403 `WORKSPACE_SUSPENDED`; reactivate restores access.
5. Support grant → workspace opens for the admin with the support banner; expires after the chosen minutes; audited.
6. Toggle maintenance mode → customer workspace routes return 503 `MAINTENANCE`; public landing still loads.
7. Close a workspace as its owner → access ends; after confirming, purge removes its documents.

## Security negative tests

1. Run the same requests in a browser console with `fetch` and forged org IDs, roles or credit balances in the body → no effect; server values win.
2. Direct Firestore REST read from the browser SDK → denied by rules.
3. Request a protected prospect document ID via `/prospects/:id` → only masked fields returned.
4. Modify a request to use another organization's document IDs → 404/403, never another tenant's record.
5. Expired or invalid ID token → 401 `UNAUTHENTICATED`.
6. Unverified email → 403 `EMAIL_NOT_VERIFIED` on workspace routes.
