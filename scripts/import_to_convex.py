"""Copy companies, contacts and leads from PostgreSQL into Convex.

Run it from the repo root:

    .venv/Scripts/python.exe scripts/import_to_convex.py --dry-run
    .venv/Scripts/python.exe scripts/import_to_convex.py

The database URL is read from `backend/.env` (`DATABASE_URL`) unless
`DATABASE_URL` is already set in the environment. The Convex deployment comes
from `CONVEX_URL`. The script signs its own Convex token with
`CONVEX_AUTH_SECRET`, the same secret the API uses, so no access key is needed.

The rows are upserted by `legacyId`, so running the script twice updates the
same rows instead of making copies. Only active (not archived) rows are copied,
because the Convex upsert always writes `isArchived: false`.
"""

from __future__ import annotations

import argparse
import asyncio
import datetime
import json
import os
import sys
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import asyncpg

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "backend" / "src"))

from nexus.core.convex_token import issue_convex_token  # noqa: E402

ENV_FILE = ROOT / "backend" / ".env"
BATCH_SIZE = 25
WORKERS = 4

DEFAULT_CONVEX_URL = "https://good-panda-959.convex.cloud"


def read_env_file(path: Path) -> dict[str, str]:
    values: dict[str, str] = {}
    if not path.exists():
        return values
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, value = line.partition("=")
        values[key.strip()] = value.strip().strip('"').strip("'")
    return values


def database_dsn() -> str:
    dsn = os.environ.get("DATABASE_URL") or read_env_file(ENV_FILE).get("DATABASE_URL", "")
    if not dsn:
        sys.exit("DATABASE_URL is not set and backend/.env has no DATABASE_URL.")
    return dsn.replace("postgresql+asyncpg://", "postgresql://")


def asyncpg_kwargs(dsn: str) -> dict[str, object]:
    """asyncpg takes no `sslmode` query parameter; turn it into `ssl`."""
    kwargs: dict[str, object] = {}
    if "sslmode=require" in dsn:
        kwargs["ssl"] = True
    for marker in ("?sslmode=require", "&sslmode=require", "?sslmode=prefer"):
        dsn = dsn.replace(marker, "")
    return kwargs


def to_ms(value: object) -> int | None:
    """PostgreSQL timestamp -> epoch milliseconds, the unit Convex stores."""
    if value is None:
        return None
    if isinstance(value, datetime.datetime):
        if value.tzinfo is None:
            value = value.replace(tzinfo=datetime.UTC)
        return int(value.timestamp() * 1000)
    return None


def json_list(value: object) -> list[str] | None:
    """asyncpg returns jsonb as text; accept both shapes."""
    if value is None:
        return None
    if isinstance(value, str):
        try:
            value = json.loads(value)
        except ValueError:
            return None
    if isinstance(value, list):
        return [str(item) for item in value]
    return None


def compact(row: dict[str, object]) -> dict[str, object]:
    """Drop empty values: Convex optional fields reject null."""
    return {key: value for key, value in row.items() if value is not None and value != ""}


def call_convex(url: str, path: str, args: dict[str, object]) -> dict[str, object]:
    body = json.dumps({"path": path, "args": args, "format": "json"}).encode()
    request = urllib.request.Request(
        f"{url}/api/mutation", data=body, headers={"Content-Type": "application/json"}
    )
    try:
        with urllib.request.urlopen(request, timeout=180) as response:
            payload = json.loads(response.read())
    except urllib.error.HTTPError as error:
        sys.exit(f"{path} failed: {error.read()[:400]!r}")
    if payload.get("status") != "success":
        sys.exit(f"{path} failed: {payload.get('errorMessage')}")
    return payload["value"]


def upsert(
    url: str,
    token: str,
    path: str,
    rows: list[dict[str, object]],
    dry_run: bool,
    label: str,
) -> dict[int, str]:
    """Send rows in batches; return legacy id -> Convex id."""
    mapping: dict[int, str] = {}
    total_created = 0
    total_updated = 0
    batches = [rows[start : start + BATCH_SIZE] for start in range(0, len(rows), BATCH_SIZE)]
    if dry_run:
        print(f"  {label}: would send {len(rows)} rows in {len(batches)} batches")
        return mapping

    def send(chunk: list[dict[str, object]]) -> dict[str, object]:
        return call_convex(url, path, {"token": token, "rows": chunk})

    done = 0
    with ThreadPoolExecutor(max_workers=WORKERS) as pool:
        for result in pool.map(send, batches):
            done += 1
            total_created += int(result["created"])
            total_updated += int(result["updated"])
            for item in result["ids"]:
                if item.get("legacyId") is not None:
                    mapping[int(item["legacyId"])] = item["id"]
            if done % 20 == 0 or done == len(batches):
                print(
                    f"  {label}: {done}/{len(batches)} batches "
                    f"(new {total_created}, updated {total_updated})",
                    flush=True,
                )
    print(f"  {label}: done — {total_created} new, {total_updated} updated")
    return mapping


COMPANY_SQL = """
select id, name, website, domain, linkedin_url, industry, sub_industry,
       employee_count, company_size, country, state, city, technologies, notes,
       created_at
from companies
where coalesce(is_archived, false) = false
order by id
"""

CONTACT_SQL = """
select id, company_id, first_name, last_name, full_name, job_title, department,
       seniority, email, email_status, phone, phone_status, linkedin_url,
       company_name, city, country, stage, skills, source, notes, created_at
from contacts
where coalesce(is_archived, false) = false
order by id
"""

LEAD_SQL = """
select id, company_id, first_name, last_name, full_name, job_title, department,
       seniority, email, email_status, phone, phone_status, linkedin_url,
       website, company_name, company_domain, industry, employee_count,
       company_size, city, state, country, lead_source, campaign,
       lifecycle_stage, lead_status, priority, owner_id, next_follow_up_at,
       consent_status, do_not_contact, notes, created_at
from leads
where coalesce(is_archived, false) = false
order by id
"""


async def fetch(conn: asyncpg.Connection, sql: str) -> list[asyncpg.Record]:
    return await conn.fetch(sql)


def company_rows(records: list[asyncpg.Record]) -> list[dict[str, object]]:
    rows = []
    for row in records:
        rows.append(
            compact(
                {
                    "legacyId": row["id"],
                    "name": row["name"],
                    "website": row["website"],
                    "domain": row["domain"],
                    "linkedinUrl": row["linkedin_url"],
                    "industry": row["industry"],
                    "subIndustry": row["sub_industry"],
                    "employeeCount": row["employee_count"],
                    "companySize": row["company_size"],
                    "country": row["country"],
                    "state": row["state"],
                    "city": row["city"],
                    "technologies": json_list(row["technologies"]),
                    "notes": row["notes"],
                    "createdAt": to_ms(row["created_at"]),
                }
            )
        )
    return rows


def contact_rows(
    records: list[asyncpg.Record], companies: dict[int, str]
) -> list[dict[str, object]]:
    rows = []
    for row in records:
        rows.append(
            compact(
                {
                    "legacyId": row["id"],
                    "companyId": companies.get(row["company_id"]) if row["company_id"] else None,
                    "firstName": row["first_name"],
                    "lastName": row["last_name"],
                    "fullName": row["full_name"],
                    "jobTitle": row["job_title"],
                    "department": row["department"],
                    "seniority": row["seniority"],
                    "email": row["email"],
                    "emailStatus": row["email_status"],
                    "phone": row["phone"],
                    "phoneStatus": row["phone_status"],
                    "linkedinUrl": row["linkedin_url"],
                    "companyName": row["company_name"],
                    "city": row["city"],
                    "country": row["country"],
                    "stage": row["stage"],
                    "skills": json_list(row["skills"]),
                    "source": row["source"],
                    "notes": row["notes"],
                    "createdAt": to_ms(row["created_at"]),
                }
            )
        )
    return rows


def lead_rows(
    records: list[asyncpg.Record], companies: dict[int, str]
) -> list[dict[str, object]]:
    rows = []
    for row in records:
        rows.append(
            compact(
                {
                    "legacyId": row["id"],
                    "companyId": companies.get(row["company_id"]) if row["company_id"] else None,
                    "firstName": row["first_name"],
                    "lastName": row["last_name"],
                    "fullName": row["full_name"],
                    "jobTitle": row["job_title"],
                    "department": row["department"],
                    "seniority": row["seniority"],
                    "email": row["email"],
                    "emailStatus": row["email_status"],
                    "phone": row["phone"],
                    "phoneStatus": row["phone_status"],
                    "linkedinUrl": row["linkedin_url"],
                    "website": row["website"],
                    "companyName": row["company_name"],
                    "companyDomain": row["company_domain"],
                    "industry": row["industry"],
                    "employeeCount": row["employee_count"],
                    "companySize": row["company_size"],
                    "city": row["city"],
                    "state": row["state"],
                    "country": row["country"],
                    "leadSource": row["lead_source"],
                    "campaign": row["campaign"],
                    "lifecycleStage": row["lifecycle_stage"] or "New",
                    "leadStatus": row["lead_status"] or "New",
                    "priority": row["priority"] or "Medium",
                    "ownerId": row["owner_id"],
                    "nextFollowUpAt": to_ms(row["next_follow_up_at"]),
                    "consentStatus": row["consent_status"],
                    "doNotContact": bool(row["do_not_contact"]),
                    "notes": row["notes"],
                    "createdAt": to_ms(row["created_at"]),
                }
            )
        )
    return rows


async def main() -> None:
    parser = argparse.ArgumentParser(description="Copy V-Base Postgres data into Convex.")
    parser.add_argument("--url", default=os.environ.get("CONVEX_URL", DEFAULT_CONVEX_URL))
    parser.add_argument("--dry-run", action="store_true", help="read Postgres, send nothing")
    args = parser.parse_args()

    dsn = database_dsn()
    url = args.url.rstrip("/")
    token = ""
    if not args.dry_run:
        secret = os.environ.get("CONVEX_AUTH_SECRET") or read_env_file(ENV_FILE).get(
            "CONVEX_AUTH_SECRET", ""
        )
        if len(secret) < 32:
            sys.exit("Set CONVEX_AUTH_SECRET (32+ characters) to sign the Convex token.")
        os.environ["CONVEX_AUTH_SECRET"] = secret
        # A copy can take longer than the 5 minutes a normal token lasts.
        token = issue_convex_token(user_id=0, ttl=3600)

    print(f"Database: {dsn.split('@')[-1]}")
    print(f"Convex:   {url}")

    conn = await asyncpg.connect(dsn, **asyncpg_kwargs(dsn))
    try:
        companies = await fetch(conn, COMPANY_SQL)
        contacts = await fetch(conn, CONTACT_SQL)
        leads = await fetch(conn, LEAD_SQL)
    finally:
        await conn.close()

    print(f"Postgres rows: {len(companies)} companies, {len(contacts)} contacts, {len(leads)} leads")

    company_map = upsert(
        url, token, "companies:upsertMany", company_rows(companies), args.dry_run, "companies"
    )
    if not args.dry_run and len(company_map) < len(companies):
        print(f"  warning: only {len(company_map)} company ids came back for {len(companies)} rows")

    upsert(
        url,
        token,
        "contacts:upsertMany",
        contact_rows(contacts, company_map),
        args.dry_run,
        "contacts",
    )
    upsert(
        url, token, "leads:upsertMany", lead_rows(leads, company_map), args.dry_run, "leads"
    )
    print("Done.")


if __name__ == "__main__":
    asyncio.run(main())
