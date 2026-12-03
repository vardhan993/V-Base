"""Recently viewed and pinned CRM records per user.

Revision ID: 0009_record_views
Revises: 0008_crm_platform
Create Date: 2026-12-03
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0009_record_views"
down_revision = "0008_crm_platform"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "crm_record_views",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="Cascade"), nullable=False),
        sa.Column("entity_type", sa.String(length=40), nullable=False),
        sa.Column("entity_id", sa.Integer(), nullable=False),
        sa.Column("label", sa.String(length=300), nullable=True),
        sa.Column("is_pinned", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("view_count", sa.Integer(), nullable=False, server_default="1"),
        sa.Column("last_viewed_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "user_id", "entity_type", "entity_id", name="uq_crm_record_views_user_record"
        ),
    )
    op.create_index("ix_crm_record_views_user_id", "crm_record_views", ["user_id"])
    op.create_index("ix_crm_record_views_is_pinned", "crm_record_views", ["is_pinned"])
    op.create_index("ix_crm_record_views_recent", "crm_record_views", ["user_id", "last_viewed_at"])


def downgrade() -> None:
    op.drop_index("ix_crm_record_views_recent", table_name="crm_record_views")
    op.drop_index("ix_crm_record_views_is_pinned", table_name="crm_record_views")
    op.drop_index("ix_crm_record_views_user_id", table_name="crm_record_views")
    op.drop_table("crm_record_views")
