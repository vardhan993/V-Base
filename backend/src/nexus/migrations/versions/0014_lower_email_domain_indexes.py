"""Add functional indexes on lowercased email and domain.

Import matching compares values case-insensitively, so a normal B-tree index
on the raw column cannot be used. These indexes let the lookup queries in
the import runner use the index instead of scanning the table.

Revision ID: 0014_lower_email_domain_indexes
Revises: 0013_tenant_every_table
Create Date: 2026-12-11
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0014_lower_email_domain_indexes"
down_revision = "0013_tenant_every_table"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_index(
        "ix_companies_domain_lower",
        "companies",
        [sa.text("lower(domain)")],
    )
    op.create_index(
        "ix_contacts_email_lower",
        "contacts",
        [sa.text("lower(email)")],
    )


def downgrade() -> None:
    op.drop_index("ix_contacts_email_lower", table_name="contacts")
    op.drop_index("ix_companies_domain_lower", table_name="companies")
