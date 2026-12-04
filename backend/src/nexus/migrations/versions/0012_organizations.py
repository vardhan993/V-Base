"""Multi-tenant foundation: organizations and per-tenant rows.

Additive and backfilling. Every existing account and CRM row is placed in one
default organization, so the shared app keeps all current data exactly where it
already is while new accounts start with their own empty workspace.

Columns stay nullable on purpose: a legacy row that somehow missed the backfill
is invisible to tenants (the filter compares against an organization id) rather
than being exposed to every tenant.

Revision ID: 0012_organizations
Revises: 0011_password_reset
Create Date: 2026-12-04
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0012_organizations"
down_revision = "0011_password_reset"
branch_labels = None
depends_on = None

TENANT_TABLES = ("companies", "contacts", "leads")


def upgrade() -> None:
    op.create_table(
        "organizations",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("name", sa.String(length=200), nullable=False),
        sa.Column("slug", sa.String(length=120), nullable=False),
        sa.Column("is_active", sa.Boolean(), server_default=sa.text("true"), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("slug", name="uq_organizations_slug"),
    )
    op.create_index("ix_organizations_slug", "organizations", ["slug"])

    connection = op.get_bind()
    connection.execute(
        sa.text(
            "INSERT INTO organizations (name, slug) VALUES ('V-Base Demo', 'vbase-demo') "
            "ON CONFLICT (slug) DO NOTHING"
        )
    )
    default_org = connection.execute(
        sa.text("SELECT id FROM organizations WHERE slug = 'vbase-demo'")
    ).scalar_one()

    op.add_column("users", sa.Column("organization_id", sa.Integer(), nullable=True))
    op.create_foreign_key(
        "fk_users_organization_id", "users", "organizations", ["organization_id"], ["id"], ondelete="SET NULL"
    )
    op.create_index("ix_users_organization_id", "users", ["organization_id"])
    connection.execute(
        sa.text("UPDATE users SET organization_id = :org WHERE organization_id IS NULL"), {"org": default_org}
    )

    for table in TENANT_TABLES:
        op.add_column(table, sa.Column("organization_id", sa.Integer(), nullable=True))
        op.create_foreign_key(
            f"fk_{table}_organization_id",
            table,
            "organizations",
            ["organization_id"],
            ["id"],
            ondelete="CASCADE",
        )
        op.create_index(f"ix_{table}_organization_id", table, ["organization_id"])
        connection.execute(
            sa.text(f"UPDATE {table} SET organization_id = :org WHERE organization_id IS NULL"),
            {"org": default_org},
        )


def downgrade() -> None:
    for table in TENANT_TABLES:
        op.drop_index(f"ix_{table}_organization_id", table_name=table)
        op.drop_constraint(f"fk_{table}_organization_id", table, type_="foreignkey")
        op.drop_column(table, "organization_id")

    op.drop_index("ix_users_organization_id", table_name="users")
    op.drop_constraint("fk_users_organization_id", "users", type_="foreignkey")
    op.drop_column("users", "organization_id")

    op.drop_index("ix_organizations_slug", table_name="organizations")
    op.drop_table("organizations")
