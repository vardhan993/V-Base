"""Add an ``undone_at`` timestamp to import jobs.

Undo reverses the records an import created or updated. The timestamp records
that the job has been undone so the action cannot be repeated.

Revision ID: 0015_import_job_undone_at
Revises: 0014_lower_email_domain_indexes
Create Date: 2026-12-11
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0015_import_job_undone_at"
down_revision = "0014_lower_email_domain_indexes"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "import_jobs",
        sa.Column("undone_at", sa.DateTime(timezone=True), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("import_jobs", "undone_at")
