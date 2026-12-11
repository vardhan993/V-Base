"""Add a ``last_heartbeat`` timestamp to import jobs.

The import loop updates this on every committed batch. Stale recovery uses it
to tell a crashed worker apart from a legitimately long-running import.

Revision ID: 0016_import_job_heartbeat
Revises: 0015_import_job_undone_at
Create Date: 2026-12-11
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0016_import_job_heartbeat"
down_revision = "0015_import_job_undone_at"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "import_jobs",
        sa.Column("last_heartbeat", sa.DateTime(timezone=True), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("import_jobs", "last_heartbeat")
