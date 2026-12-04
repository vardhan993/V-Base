"""Trigram indexes backing the substring search on contacts and companies.

Every CRM search box uses ``ILIKE '%term%'``: ``full_name``, ``email``,
``job_title``, ``company_name`` on contacts and ``name``/``domain`` on
companies. A leading wildcard cannot use a btree index, so PostgreSQL falls
back to a sequential scan — fine at a few thousand rows, a visible stall at the
200,000 records the top plan allows. A GIN index over ``pg_trgm`` makes the same
query index-assisted without changing a single line of query code.

Revision ID: 0010_search_indexes
Revises: 0009_record_views
Create Date: 2026-12-04
"""

from __future__ import annotations

from alembic import op

revision = "0010_search_indexes"
down_revision = "0009_record_views"
branch_labels = None
depends_on = None

#: (index name, table, column) — each column is searched with a leading
#: wildcard, so each one needs its own trigram index.
_INDEXES: tuple[tuple[str, str, str], ...] = (
    ("ix_contacts_full_name_trgm", "contacts", "full_name"),
    ("ix_contacts_email_trgm", "contacts", "email"),
    ("ix_contacts_job_title_trgm", "contacts", "job_title"),
    ("ix_contacts_company_name_trgm", "contacts", "company_name"),
    ("ix_companies_name_trgm", "companies", "name"),
    ("ix_companies_domain_trgm", "companies", "domain"),
)


def upgrade() -> None:
    # pg_trgm ships with PostgreSQL as a trusted extension; creating it is
    # idempotent and needs no superuser on Neon or a local cluster.
    op.execute("CREATE EXTENSION IF NOT EXISTS pg_trgm")
    for name, table, column in _INDEXES:
        op.execute(f"CREATE INDEX IF NOT EXISTS {name} ON {table} USING gin ({column} gin_trgm_ops)")


def downgrade() -> None:
    for name, _table, _column in _INDEXES:
        op.execute(f"DROP INDEX IF EXISTS {name}")
    # The extension is left in place: dropping it would fail if anything else
    # in the database happens to use it.
