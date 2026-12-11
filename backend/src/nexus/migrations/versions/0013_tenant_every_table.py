"""Give every remaining tenant table its own ``organization_id``.

Migration 0012 scoped only contacts, companies and leads. Deals, activities,
quotes, pipelines, tasks, sequences, imports and the rest were still shared, so
one company could read another company's records through those endpoints.

This revision adds the column, a foreign key and an index to every table that
holds one tenant's data, then backfills each row:

1. from the user who owns or created it;
2. else from the parent record it belongs to (a stage from its pipeline, a line
   item from its quote, a recipient from its campaign, and so on);
3. else from the default organization that migration 0012 created.

Parents are processed before their children, so a child inherits the same
organization as its parent and a whole record stays in one tenant. Columns stay
nullable: a row that somehow missed every source is invisible to tenants (the
filter compares against an id) rather than exposed to all of them.

Revision ID: 0013_tenant_every_table
Revises: 0012_organizations
Create Date: 2026-12-09
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0013_tenant_every_table"
down_revision = "0012_organizations"
branch_labels = None
depends_on = None

#: Every table that gets scoped, with the parents a row can inherit its
#: organization from. Order matters: a parent must appear before its children,
#: because a child reads the parent's already backfilled value. Each entry is
#: ``(column on this table, parent table)``.
BACKFILL_SOURCES: dict[str, tuple[tuple[str, str], ...]] = {
    # Owners first: everything else can fall back to these.
    "tags": (("created_by_id", "users"),),
    "lists": (("created_by_id", "users"),),
    "custom_fields": (("created_by_id", "users"),),
    "saved_searches": (("created_by_id", "users"),),
    "saved_views": (("created_by_id", "users"),),
    "email_sequences": (("created_by_id", "users"),),
    "crm_pipelines": (("created_by_id", "users"),),
    "crm_products": (("created_by_id", "users"),),
    "crm_automation_rules": (("created_by_id", "users"),),
    "crm_segments": (("created_by_id", "users"),),
    "crm_email_templates": (("created_by_id", "users"),),
    "import_jobs": (("created_by_id", "users"),),
    "duplicate_candidates": (("resolved_by_id", "users"),),
    "verification_events": (("created_by_id", "users"),),
    "activity_logs": (("user_id", "users"),),
    "audit_logs": (("user_id", "users"),),
    "crm_notifications": (("user_id", "users"),),
    "crm_record_views": (("user_id", "users"),),
    # Child records: the parent is authoritative.
    "contact_emails": (("contact_id", "contacts"),),
    "contact_phones": (("contact_id", "contacts"),),
    "employment_history": (("contact_id", "contacts"),),
    "follow_up_tasks": (
        ("created_by_id", "users"),
        ("contact_id", "contacts"),
        ("company_id", "companies"),
    ),
    "lead_tags": (("lead_id", "leads"), ("tag_id", "tags")),
    "contact_tags": (("contact_id", "contacts"), ("tag_id", "tags")),
    "company_tags": (("company_id", "companies"), ("tag_id", "tags")),
    "list_contacts": (("list_id", "lists"), ("contact_id", "contacts")),
    "list_companies": (("list_id", "lists"), ("company_id", "companies")),
    "import_rows": (("import_job_id", "import_jobs"),),
    "import_errors": (("import_job_id", "import_jobs"),),
    "custom_field_values": (("custom_field_id", "custom_fields"),),
    "email_messages": (("user_id", "users"), ("contact_id", "contacts")),
    "email_sequence_steps": (("sequence_id", "email_sequences"),),
    "email_sequence_enrollments": (
        ("sequence_id", "email_sequences"),
        ("contact_id", "contacts"),
        ("created_by_id", "users"),
    ),
    "calls": (
        ("created_by_id", "users"),
        ("contact_id", "contacts"),
        ("company_id", "companies"),
    ),
    "notes": (
        ("created_by_id", "users"),
        ("contact_id", "contacts"),
        ("company_id", "companies"),
        ("lead_id", "leads"),
    ),
    "campaigns": (("created_by_id", "users"), ("list_id", "lists")),
    "campaign_recipients": (("campaign_id", "campaigns"), ("contact_id", "contacts")),
    "crm_pipeline_stages": (("pipeline_id", "crm_pipelines"),),
    "opportunities": (
        ("created_by_id", "users"),
        ("account_id", "companies"),
        ("primary_contact_id", "contacts"),
        ("lead_id", "leads"),
    ),
    "opportunity_contacts": (
        ("opportunity_id", "opportunities"),
        ("contact_id", "contacts"),
    ),
    "activities": (
        ("created_by_id", "users"),
        ("lead_id", "leads"),
        ("contact_id", "contacts"),
        ("company_id", "companies"),
        ("opportunity_id", "opportunities"),
    ),
    "crm_quotes": (
        ("created_by_id", "users"),
        ("opportunity_id", "opportunities"),
        ("account_id", "companies"),
        ("contact_id", "contacts"),
    ),
    "crm_quote_line_items": (("quote_id", "crm_quotes"), ("product_id", "crm_products")),
    "crm_automation_runs": (("rule_id", "crm_automation_rules"),),
    "crm_owner_assignments": (
        ("to_user_id", "users"),
        ("from_user_id", "users"),
        ("changed_by_id", "users"),
    ),
}


#: Tables that already had the column from 0012. They only need a second pass:
#: a row written by a script or a raw SQL import after 0012 may still be NULL,
#: and a NULL row is invisible to its own tenant.
EXISTING_TENANT_TABLES: dict[str, tuple[tuple[str, str], ...]] = {
    "companies": (("created_by_id", "users"),),
    "contacts": (("created_by_id", "users"), ("company_id", "companies")),
    "leads": (("created_by_id", "users"), ("company_id", "companies")),
}


def _default_organization(connection: sa.Connection) -> int:
    """The organization that owns pre-tenant data, created by migration 0012."""
    org = connection.execute(
        sa.text(
            "SELECT coalesce("
            "  (SELECT id FROM organizations WHERE slug = 'vbase-demo'),"
            "  (SELECT min(id) FROM organizations))"
        )
    ).scalar_one_or_none()
    if org is None:
        raise RuntimeError(
            "No organization exists: run 0012_organizations first so existing rows have an owner."
        )
    return int(org)


def _backfill(table: str, sources: tuple[tuple[str, str], ...], default_org: int) -> None:
    """Copy each row's organization from its owner or parent, else the default."""
    lookups = ", ".join(
        f"(SELECT parent.organization_id FROM {parent} AS parent WHERE parent.id = row.{column})"
        for column, parent in sources
    )
    op.get_bind().execute(
        sa.text(
            f"UPDATE {table} AS row SET organization_id = COALESCE({lookups}, :org) "
            "WHERE row.organization_id IS NULL"
        ),
        {"org": default_org},
    )


def upgrade() -> None:
    connection = op.get_bind()
    default_org = _default_organization(connection)

    # The three tables that 0012 already scoped come first: the new child tables
    # read their organization (a note follows its contact's tenant). This pass
    # also catches rows written after 0012 by a script or a raw SQL import.
    for table, sources in EXISTING_TENANT_TABLES.items():
        _backfill(table, sources, default_org)

    for table, sources in BACKFILL_SOURCES.items():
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

        _backfill(table, sources, default_org)

    # Anything still unowned (no creator, no parent) stays with the existing
    # data rather than becoming invisible to its own users.
    for table in (*EXISTING_TENANT_TABLES, *BACKFILL_SOURCES):
        connection.execute(
            sa.text(f"UPDATE {table} SET organization_id = :org WHERE organization_id IS NULL"),
            {"org": default_org},
        )


def downgrade() -> None:
    for table in reversed(list(BACKFILL_SOURCES)):
        op.drop_index(f"ix_{table}_organization_id", table_name=table)
        op.drop_constraint(f"fk_{table}_organization_id", table, type_="foreignkey")
        op.drop_column(table, "organization_id")
