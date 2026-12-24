#!/usr/bin/env python3
"""Back up the legacy V-Base PostgreSQL contacts, then load them into V-Base cloud.

Source: the existing FastAPI/PostgreSQL (Neon) database with contacts, companies,
contact_emails and contact_phones tables.
Target: the V-Base cloud API (Cloudflare Worker) import endpoint, which
        - masks names, emails, phones and LinkedIn links on the server,
        - splits each prospect into a masked public document and a protected
          private document in Firestore,
        - detects duplicates by deterministic prospect ID.

Nothing is written to Firestore directly by this script. It signs in as an
existing Super Admin through Firebase Authentication, then calls the same
authenticated API a platform administrator would use.

Usage (from the repository root, with the project virtualenv active):

    # 1. Backup only (no network import):
    python scripts/migrate_prospects_to_firestore.py \
        --dsn "$(cat .local-secrets/neon_dsn_asyncpg.txt)" --skip-import

    # 2. Backup + import:
    set VBASE_API_URL=https://vbase-api.<subdomain>.workers.dev/api/v1
    set VBASE_FIREBASE_API_KEY=...            (from Firebase console, Web API key)
    set VBASE_ADMIN_EMAIL=admin@example.com
    set VBASE_ADMIN_PASSWORD=...
    python scripts/migrate_prospects_to_firestore.py \
        --dsn "$(cat .local-secrets/neon_dsn_asyncpg.txt)"

The backup file is written to backups/legacy-contacts-<timestamp>.json and
contains full contact details: keep it private and out of git.
"""

from __future__ import annotations

import argparse
import asyncio
import datetime as dt
import json
import os
import pathlib
import sys
import urllib.error
import urllib.request

import asyncpg

CONTACTS_SQL = """
SELECT
  c.id,
  c.full_name,
  c.first_name,
  c.last_name,
  c.job_title,
  c.department,
  c.seniority,
  COALESCE(
    NULLIF(c.email, ''),
    (SELECT ce.email FROM contact_emails ce
      WHERE ce.contact_id = c.id ORDER BY ce.is_primary DESC, ce.id ASC LIMIT 1)
  ) AS email,
  COALESCE(
    NULLIF(c.phone, ''),
    (SELECT cp.phone FROM contact_phones cp
      WHERE cp.contact_id = c.id ORDER BY cp.is_primary DESC, cp.id ASC LIMIT 1)
  ) AS phone,
  c.linkedin_url,
  COALESCE(NULLIF(c.company_name, ''), co.name) AS company,
  co.domain,
  co.industry,
  co.company_size,
  COALESCE(NULLIF(c.city, ''), co.city) AS city,
  COALESCE(NULLIF(c.country, ''), co.country) AS country,
  co.state,
  c.source,
  c.email_status,
  c.phone_status,
  c.last_verified
FROM contacts c
LEFT JOIN companies co ON co.id = c.company_id
WHERE COALESCE(c.is_archived, false) = false
ORDER BY c.id
"""


def normalise_dsn(dsn: str) -> str:
    return dsn.strip().replace("postgresql+asyncpg://", "postgresql://", 1)


async def fetch_contacts(dsn: str) -> list[dict]:
    conn = await asyncpg.connect(normalise_dsn(dsn), timeout=30)
    try:
        rows = await conn.fetch(CONTACTS_SQL)
    finally:
        await conn.close()
    out: list[dict] = []
    for r in rows:
        full_name = (r["full_name"] or " ".join(p for p in [r["first_name"], r["last_name"]] if p) or "").strip()
        if not full_name and not r["email"] and not r["phone"] and not r["linkedin_url"]:
            continue
        verification = "unverified"
        if (r["email_status"] or "").lower() in {"verified", "valid"} or (r["phone_status"] or "").lower() in {"verified", "valid"}:
            verification = "source-verified"
        out.append(
            {
                "fullName": full_name,
                "email": r["email"] or "",
                "phone": r["phone"] or "",
                "linkedinUrl": r["linkedin_url"] or "",
                "title": r["job_title"] or "",
                "department": r["department"] or "",
                "seniority": r["seniority"] or "",
                "company": r["company"] or "",
                "domain": r["domain"] or "",
                "industry": r["industry"] or "",
                "companySize": r["company_size"] or "",
                "city": r["city"] or "",
                "state": r["state"] or "",
                "country": r["country"] or "",
                "source": r["source"] or "legacy-vbase-import",
                "verificationStatus": verification,
            }
        )
    return out


def post_json(url: str, body: dict, headers: dict[str, str] | None = None) -> dict:
    data = json.dumps(body).encode("utf-8")
    req = urllib.request.Request(url, data=data, method="POST", headers={"Content-Type": "application/json", **(headers or {})})
    try:
        with urllib.request.urlopen(req, timeout=120) as resp:
            return json.loads(resp.read().decode("utf-8") or "{}")
    except urllib.error.HTTPError as err:
        detail = err.read().decode("utf-8", "replace")[:1000]
        raise RuntimeError(f"HTTP {err.code} from {url}: {detail}") from err


def firebase_sign_in(api_key: str, email: str, password: str) -> str:
    url = f"https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key={api_key}"
    res = post_json(url, {"email": email, "password": password, "returnSecureToken": True})
    token = res.get("idToken")
    if not token:
        raise RuntimeError("Firebase sign-in returned no idToken.")
    return token


def main() -> int:
    parser = argparse.ArgumentParser(description="Back up legacy contacts and import them into V-Base cloud.")
    parser.add_argument("--dsn", default=os.environ.get("DATABASE_URL", ""), help="Legacy PostgreSQL DSN (postgresql://... or postgresql+asyncpg://...)")
    parser.add_argument("--dump", default="", help="Backup file path (default backups/legacy-contacts-<timestamp>.json)")
    parser.add_argument("--skip-import", action="store_true", help="Only write the backup file; do not call the API")
    parser.add_argument("--api-url", default=os.environ.get("VBASE_API_URL", ""), help="API base including /api/v1")
    parser.add_argument("--chunk", type=int, default=400, help="Rows per import request (max 2000)")
    args = parser.parse_args()

    if not args.dsn:
        print("ERROR: pass --dsn or set DATABASE_URL", file=sys.stderr)
        return 2

    print("Reading legacy contacts from PostgreSQL…")
    records = asyncio.run(fetch_contacts(args.dsn))
    print(f"Found {len(records)} contacts to migrate.")

    stamp = dt.datetime.now(dt.timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    dump_path = pathlib.Path(args.dump or f"backups/legacy-contacts-{stamp}.json")
    dump_path.parent.mkdir(parents=True, exist_ok=True)
    dump_path.write_text(
        json.dumps(
            {
                "manifest": {
                    "kind": "legacy-postgres-contacts-backup",
                    "createdAt": dt.datetime.now(dt.timezone.utc).isoformat(),
                    "contactCount": len(records),
                    "note": "Contains full contact details. Store securely, never commit.",
                },
                "contacts": records,
            },
            ensure_ascii=False,
            indent=2,
        ),
        encoding="utf-8",
    )
    print(f"Backup written to {dump_path}")

    if args.skip_import:
        return 0
    if not records:
        return 0

    api_url = args.api_url.rstrip("/")
    api_key = os.environ.get("VBASE_FIREBASE_API_KEY", "")
    admin_email = os.environ.get("VBASE_ADMIN_EMAIL", "")
    admin_password = os.environ.get("VBASE_ADMIN_PASSWORD", "")
    if not api_url or not api_key or not admin_email or not admin_password:
        print("ERROR: set VBASE_API_URL (…/api/v1), VBASE_FIREBASE_API_KEY, VBASE_ADMIN_EMAIL and VBASE_ADMIN_PASSWORD.", file=sys.stderr)
        return 2

    token = firebase_sign_in(api_key, admin_email, admin_password)
    headers = {"Authorization": f"Bearer {token}"}
    # Verify super admin access and preview the first chunk.
    preview = post_json(f"{api_url}/import/preview", {"type": "prospects", "records": records[: min(50, len(records))]}, headers)
    print(f"Preview: {preview.get('valid', 0)} valid, {preview.get('existingDuplicates', 0)} existing, {preview.get('invalid', [])[:3]} invalid (first {min(50, len(records))} rows)")

    totals = {"created": 0, "skippedDuplicates": 0, "invalid": 0, "failed": 0}
    chunk = max(1, min(2000, args.chunk))
    for start in range(0, len(records), chunk):
        batch = records[start : start + chunk]
        result = post_json(f"{api_url}/import/execute", {"type": "prospects", "records": batch, "confirm": True}, headers)
        for key in totals:
            totals[key] += int(result.get(key, 0) or 0)
        print(f"  rows {start + 1}-{start + len(batch)}: created {result.get('created', 0)}, duplicates {result.get('skippedDuplicates', 0)}, invalid {result.get('invalid', 0)}, failed {result.get('failed', 0)}")

    print("Import finished:", json.dumps(totals))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
