"""Enterprise CRM core: pipelines, deals, activities, quotes, automation.

Additive only. The upgrade never drops or recreates the existing V-Base data;
it adds tables beside ``companies``/``contacts``/``leads`` and three columns
that let those records act as CRM accounts and owned records.

Revision ID: 0008_crm_platform
Revises: 0007_contact_messages
Create Date: 2026-12-03
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0008_crm_platform"
down_revision = "0007_contact_messages"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # ------------------------------------------------------------------
    # Existing records gain CRM roles without losing anything
    # ------------------------------------------------------------------
    op.add_column(
        "users",
        sa.Column("role", sa.String(length=20), nullable=False, server_default="rep"),
    )
    op.add_column("users", sa.Column("team", sa.String(length=100), nullable=True))
    op.create_check_constraint(
        "ck_users_role", "users", "role IN ('admin','manager','rep')"
    )
    op.create_index("ix_users_team", "users", ["team"])

    op.add_column(
        "companies",
        sa.Column(
            "parent_company_id",
            sa.Integer(),
            sa.ForeignKey("companies.id", ondelete="SET NULL"),
            nullable=True,
        ),
    )
    op.add_column(
        "companies",
        sa.Column(
            "owner_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True
        ),
    )
    op.create_index("ix_companies_parent", "companies", ["parent_company_id"])
    op.create_index("ix_companies_owner", "companies", ["owner_id"])

    op.add_column(
        "contacts",
        sa.Column(
            "owner_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True
        ),
    )
    op.add_column("contacts", sa.Column("relationship_status", sa.String(length=30), nullable=True))
    op.add_column("contacts", sa.Column("decision_role", sa.String(length=50), nullable=True))
    op.add_column(
        "contacts",
        sa.Column("preferred_channel", sa.String(length=30), nullable=True),
    )
    op.add_column(
        "contacts",
        sa.Column(
            "do_not_contact", sa.Boolean(), nullable=False, server_default=sa.false()
        ),
    )
    op.create_index("ix_contacts_owner", "contacts", ["owner_id"])

    # Custom fields may now describe leads and opportunities too.
    op.drop_constraint("ck_custom_fields_entity_type", "custom_fields", type_="check")
    op.create_check_constraint(
        "ck_custom_fields_entity_type",
        "custom_fields",
        "entity_type IN ('company','contact','lead','opportunity')",
    )

    # ------------------------------------------------------------------
    # Pipelines
    # ------------------------------------------------------------------
    op.create_table(
        "crm_pipelines",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("name", sa.String(length=150), nullable=False),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("is_default", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("is_active", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("created_by_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.CheckConstraint("length(btrim(name)) > 0", name="ck_crm_pipelines_name"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("name"),
    )
    op.create_index("ix_crm_pipelines_name", "crm_pipelines", ["name"])
    op.create_index("ix_crm_pipelines_is_default", "crm_pipelines", ["is_default"])

    op.create_table(
        "crm_pipeline_stages",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("pipeline_id", sa.Integer(), sa.ForeignKey("crm_pipelines.id", ondelete="Cascade"), nullable=False),
        sa.Column("name", sa.String(length=120), nullable=False),
        sa.Column("position", sa.Integer(), nullable=False),
        sa.Column("probability", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("is_won", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("is_lost", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("required_fields", postgresql.JSONB, nullable=True, server_default=sa.text("'[]'::jsonb")),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.CheckConstraint("position >= 0", name="ck_crm_stages_position"),
        sa.CheckConstraint("probability >= 0 AND probability <= 100", name="ck_crm_stages_probability"),
        sa.CheckConstraint("NOT (is_won AND is_lost)", name="ck_crm_stages_terminal"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("pipeline_id", "name", name="uq_crm_stages_pipeline_name"),
        sa.UniqueConstraint("pipeline_id", "position", name="uq_crm_stages_pipeline_position"),
    )
    op.create_index("ix_crm_pipeline_stages_pipeline_id", "crm_pipeline_stages", ["pipeline_id"])

    # ------------------------------------------------------------------
    # Opportunities
    # ------------------------------------------------------------------
    op.create_table(
        "opportunities",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("name", sa.String(length=300), nullable=False),
        sa.Column("account_id", sa.Integer(), sa.ForeignKey("companies.id", ondelete="SET NULL"), nullable=True),
        sa.Column("primary_contact_id", sa.Integer(), sa.ForeignKey("contacts.id", ondelete="SET NULL"), nullable=True),
        sa.Column("owner_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("pipeline_id", sa.Integer(), sa.ForeignKey("crm_pipelines.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("stage_id", sa.Integer(), sa.ForeignKey("crm_pipeline_stages.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("lead_id", sa.Integer(), sa.ForeignKey("leads.id", ondelete="SET NULL"), nullable=True),
        sa.Column("amount", sa.Numeric(14, 2), nullable=False, server_default="0"),
        sa.Column("currency", sa.String(length=3), nullable=False, server_default="INR"),
        sa.Column("probability", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("expected_close_date", sa.Date(), nullable=True),
        sa.Column("status", sa.String(length=20), nullable=False, server_default="open"),
        sa.Column("lead_source", sa.String(length=200), nullable=True),
        sa.Column("campaign", sa.String(length=200), nullable=True),
        sa.Column("next_action", sa.String(length=300), nullable=True),
        sa.Column("next_action_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("competitors", postgresql.JSONB, nullable=True, server_default=sa.text("'[]'::jsonb")),
        sa.Column("products_summary", sa.Text(), nullable=True),
        sa.Column("notes", sa.Text(), nullable=True),
        sa.Column("loss_reason", sa.String(length=300), nullable=True),
        sa.Column("won_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("lost_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("closed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("is_archived", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("created_by_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.CheckConstraint("amount >= 0", name="ck_opportunities_amount"),
        sa.CheckConstraint("probability >= 0 AND probability <= 100", name="ck_opportunities_probability"),
        sa.CheckConstraint("status IN ('open', 'won', 'lost')", name="ck_opportunities_status"),
        sa.CheckConstraint(
            "(status = 'open' AND closed_at IS NULL) OR (status <> 'open' AND closed_at IS NOT NULL)",
            name="ck_opportunities_closed_consistency",
        ),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_opportunities_name", "opportunities", ["name"])
    op.create_index("ix_opportunities_account_id", "opportunities", ["account_id"])
    op.create_index("ix_opportunities_primary_contact_id", "opportunities", ["primary_contact_id"])
    op.create_index("ix_opportunities_owner_id", "opportunities", ["owner_id"])
    op.create_index("ix_opportunities_pipeline_id", "opportunities", ["pipeline_id"])
    op.create_index("ix_opportunities_stage_id", "opportunities", ["stage_id"])
    op.create_index("ix_opportunities_lead_id", "opportunities", ["lead_id"])
    op.create_index("ix_opportunities_expected_close_date", "opportunities", ["expected_close_date"])
    op.create_index("ix_opportunities_status", "opportunities", ["status"])
    op.create_index("ix_opportunities_is_archived", "opportunities", ["is_archived"])
    op.create_index("ix_opportunities_status_close", "opportunities", ["status", "expected_close_date"])
    op.create_index("ix_opportunities_owner_status", "opportunities", ["owner_id", "status"])
    op.create_index("ix_opportunities_pipeline_stage", "opportunities", ["pipeline_id", "stage_id"])
    op.create_index("ix_opportunities_updated", "opportunities", ["updated_at"])

    op.create_table(
        "opportunity_contacts",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("opportunity_id", sa.Integer(), sa.ForeignKey("opportunities.id", ondelete="Cascade"), nullable=False),
        sa.Column("contact_id", sa.Integer(), sa.ForeignKey("contacts.id", ondelete="Cascade"), nullable=False),
        sa.Column("role", sa.String(length=100), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("opportunity_id", "contact_id", name="uq_opportunity_contacts_pair"),
    )
    op.create_index("ix_opportunity_contacts_opportunity_id", "opportunity_contacts", ["opportunity_id"])
    op.create_index("ix_opportunity_contacts_contact_id", "opportunity_contacts", ["contact_id"])

    # ------------------------------------------------------------------
    # Activities
    # ------------------------------------------------------------------
    op.create_table(
        "activities",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("type", sa.String(length=20), nullable=False, server_default="task"),
        sa.Column("title", sa.String(length=300), nullable=False),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("status", sa.String(length=20), nullable=False, server_default="open"),
        sa.Column("priority", sa.String(length=20), nullable=False, server_default="Medium"),
        sa.Column("outcome", sa.String(length=300), nullable=True),
        sa.Column("due_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("start_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("end_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("completed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("reminder_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("reminder_sent_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("recurrence", sa.String(length=20), nullable=False, server_default="none"),
        sa.Column("recurrence_parent_id", sa.Integer(), sa.ForeignKey("activities.id", ondelete="SET NULL"), nullable=True),
        sa.Column("owner_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("lead_id", sa.Integer(), sa.ForeignKey("leads.id", ondelete="SET NULL"), nullable=True),
        sa.Column("contact_id", sa.Integer(), sa.ForeignKey("contacts.id", ondelete="SET NULL"), nullable=True),
        sa.Column("company_id", sa.Integer(), sa.ForeignKey("companies.id", ondelete="SET NULL"), nullable=True),
        sa.Column("opportunity_id", sa.Integer(), sa.ForeignKey("opportunities.id", ondelete="SET NULL"), nullable=True),
        sa.Column("source", sa.String(length=30), nullable=False, server_default="manual"),
        sa.Column("rule_id", sa.Integer(), nullable=True),
        sa.Column("dedupe_key", sa.String(length=255), nullable=True),
        sa.Column("created_by_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.CheckConstraint("type IN ('task','call','meeting','email','note','follow_up')", name="ck_activities_type"),
        sa.CheckConstraint("status IN ('open','in_progress','completed','cancelled')", name="ck_activities_status"),
        sa.CheckConstraint("priority IN ('Low','Medium','High','Urgent')", name="ck_activities_priority"),
        sa.CheckConstraint("recurrence IN ('none','daily','weekly','monthly')", name="ck_activities_recurrence"),
        sa.CheckConstraint("length(btrim(title)) > 0", name="ck_activities_title"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("dedupe_key"),
    )
    for index_name, cols in (
        ("ix_activities_type", ["type"]),
        ("ix_activities_status", ["status"]),
        ("ix_activities_due_at", ["due_at"]),
        ("ix_activities_reminder_at", ["reminder_at"]),
        ("ix_activities_owner_id", ["owner_id"]),
        ("ix_activities_lead_id", ["lead_id"]),
        ("ix_activities_contact_id", ["contact_id"]),
        ("ix_activities_company_id", ["company_id"]),
        ("ix_activities_opportunity_id", ["opportunity_id"]),
        ("ix_activities_owner_status_due", ["owner_id", "status", "due_at"]),
        ("ix_activities_status_due", ["status", "due_at"]),
        ("ix_activities_account_created", ["company_id", "created_at"]),
    ):
        op.create_index(index_name, "activities", cols)

    # ------------------------------------------------------------------
    # Products, quotes, line items
    # ------------------------------------------------------------------
    op.create_table(
        "crm_products",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("name", sa.String(length=200), nullable=False),
        sa.Column("sku", sa.String(length=80), nullable=True),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("unit_price", sa.Numeric(14, 2), nullable=False, server_default="0"),
        sa.Column("currency", sa.String(length=3), nullable=False, server_default="INR"),
        sa.Column("tax_rate", sa.Numeric(5, 2), nullable=False, server_default="0"),
        sa.Column("billing_type", sa.String(length=20), nullable=False, server_default="one_time"),
        sa.Column("is_active", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("created_by_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.CheckConstraint("unit_price >= 0", name="ck_crm_products_price"),
        sa.CheckConstraint("tax_rate >= 0 AND tax_rate <= 100", name="ck_crm_products_tax"),
        sa.CheckConstraint("billing_type IN ('one_time','monthly','annual')", name="ck_crm_products_billing"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("sku"),
    )
    op.create_index("ix_crm_products_name", "crm_products", ["name"])
    op.create_index("ix_crm_products_is_active", "crm_products", ["is_active"])

    op.create_table(
        "crm_quotes",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("quote_number", sa.String(length=50), nullable=False),
        sa.Column("opportunity_id", sa.Integer(), sa.ForeignKey("opportunities.id", ondelete="SET NULL"), nullable=True),
        sa.Column("account_id", sa.Integer(), sa.ForeignKey("companies.id", ondelete="SET NULL"), nullable=True),
        sa.Column("contact_id", sa.Integer(), sa.ForeignKey("contacts.id", ondelete="SET NULL"), nullable=True),
        sa.Column("status", sa.String(length=20), nullable=False, server_default="draft"),
        sa.Column("currency", sa.String(length=3), nullable=False, server_default="INR"),
        sa.Column("valid_until", sa.Date(), nullable=True),
        sa.Column("subtotal", sa.Numeric(14, 2), nullable=False, server_default="0"),
        sa.Column("discount_total", sa.Numeric(14, 2), nullable=False, server_default="0"),
        sa.Column("tax_total", sa.Numeric(14, 2), nullable=False, server_default="0"),
        sa.Column("total", sa.Numeric(14, 2), nullable=False, server_default="0"),
        sa.Column("notes", sa.Text(), nullable=True),
        sa.Column("terms", sa.Text(), nullable=True),
        sa.Column("created_by_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.CheckConstraint("status IN ('draft','sent','accepted','declined','expired')", name="ck_crm_quotes_status"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("quote_number"),
    )
    op.create_index("ix_crm_quotes_quote_number", "crm_quotes", ["quote_number"])
    op.create_index("ix_crm_quotes_opportunity_id", "crm_quotes", ["opportunity_id"])
    op.create_index("ix_crm_quotes_status", "crm_quotes", ["status"])
    op.create_index("ix_crm_quotes_opportunity_status", "crm_quotes", ["opportunity_id", "status"])

    op.create_table(
        "crm_quote_line_items",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("quote_id", sa.Integer(), sa.ForeignKey("crm_quotes.id", ondelete="Cascade"), nullable=False),
        sa.Column("product_id", sa.Integer(), sa.ForeignKey("crm_products.id", ondelete="SET NULL"), nullable=True),
        sa.Column("description", sa.String(length=300), nullable=False),
        sa.Column("quantity", sa.Numeric(12, 2), nullable=False, server_default="1"),
        sa.Column("unit_price", sa.Numeric(14, 2), nullable=False, server_default="0"),
        sa.Column("discount_pct", sa.Numeric(5, 2), nullable=False, server_default="0"),
        sa.Column("tax_rate", sa.Numeric(5, 2), nullable=False, server_default="0"),
        sa.Column("line_total", sa.Numeric(14, 2), nullable=False, server_default="0"),
        sa.Column("position", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.CheckConstraint("quantity >= 0", name="ck_crm_line_items_quantity"),
        sa.CheckConstraint("unit_price >= 0", name="ck_crm_line_items_price"),
        sa.CheckConstraint("discount_pct >= 0 AND discount_pct <= 100", name="ck_crm_line_items_discount"),
        sa.CheckConstraint("tax_rate >= 0 AND tax_rate <= 100", name="ck_crm_line_items_tax"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_crm_quote_line_items_quote_id", "crm_quote_line_items", ["quote_id"])

    # ------------------------------------------------------------------
    # Automation
    # ------------------------------------------------------------------
    op.create_table(
        "crm_automation_rules",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("name", sa.String(length=200), nullable=False),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("trigger", sa.String(length=50), nullable=False),
        sa.Column("conditions", postgresql.JSONB, nullable=True, server_default=sa.text("'[]'::jsonb")),
        sa.Column("actions", postgresql.JSONB, nullable=True, server_default=sa.text("'[]'::jsonb")),
        sa.Column("is_active", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("run_once_per_record", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("max_runs_per_day", sa.Integer(), nullable=False, server_default="200"),
        sa.Column("last_run_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_by_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.CheckConstraint("length(btrim(name)) > 0", name="ck_crm_rules_name"),
        sa.CheckConstraint("max_runs_per_day > 0", name="ck_crm_rules_max_runs"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_crm_automation_rules_trigger", "crm_automation_rules", ["trigger"])
    op.create_index("ix_crm_automation_rules_is_active", "crm_automation_rules", ["is_active"])
    op.create_index("ix_crm_rules_trigger_active", "crm_automation_rules", ["trigger", "is_active"])

    op.create_table(
        "crm_automation_runs",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("rule_id", sa.Integer(), sa.ForeignKey("crm_automation_rules.id", ondelete="Cascade"), nullable=False),
        sa.Column("trigger", sa.String(length=50), nullable=False),
        sa.Column("entity_type", sa.String(length=50), nullable=True),
        sa.Column("entity_id", sa.Integer(), nullable=True),
        sa.Column("status", sa.String(length=20), nullable=False, server_default="success"),
        sa.Column("actions_executed", postgresql.JSONB, nullable=True, server_default=sa.text("'[]'::jsonb")),
        sa.Column("error", sa.Text(), nullable=True),
        sa.Column("dedupe_key", sa.String(length=255), nullable=True),
        sa.Column("started_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("finished_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.CheckConstraint("status IN ('success','failed','skipped')", name="ck_crm_runs_status"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("dedupe_key"),
    )
    op.create_index("ix_crm_automation_runs_rule_id", "crm_automation_runs", ["rule_id"])
    op.create_index("ix_crm_automation_runs_status", "crm_automation_runs", ["status"])
    op.create_index("ix_crm_runs_rule_created", "crm_automation_runs", ["rule_id", "created_at"])

    # ------------------------------------------------------------------
    # Segments, notifications, templates, owner history
    # ------------------------------------------------------------------
    op.create_table(
        "crm_segments",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("name", sa.String(length=200), nullable=False),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("entity", sa.String(length=30), nullable=False),
        sa.Column("definition", postgresql.JSONB, nullable=True, server_default=sa.text("'{}'::jsonb")),
        sa.Column("is_shared", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("created_by_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.CheckConstraint(
            "entity IN ('lead','contact','company','opportunity','activity')",
            name="ck_crm_segments_entity",
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("name"),
    )
    op.create_index("ix_crm_segments_entity", "crm_segments", ["entity"])

    op.create_table(
        "crm_notifications",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="Cascade"), nullable=False),
        sa.Column("title", sa.String(length=200), nullable=False),
        sa.Column("body", sa.Text(), nullable=True),
        sa.Column("kind", sa.String(length=30), nullable=False, server_default="info"),
        sa.Column("entity_type", sa.String(length=50), nullable=True),
        sa.Column("entity_id", sa.Integer(), nullable=True),
        sa.Column("read_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_crm_notifications_user_id", "crm_notifications", ["user_id"])
    op.create_index("ix_crm_notifications_user_read", "crm_notifications", ["user_id", "read_at"])

    op.create_table(
        "crm_email_templates",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("name", sa.String(length=200), nullable=False),
        sa.Column("subject", sa.String(length=300), nullable=False),
        sa.Column("body", sa.Text(), nullable=False),
        sa.Column("category", sa.String(length=100), nullable=True),
        sa.Column("is_shared", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("usage_count", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("created_by_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.CheckConstraint("length(btrim(name)) > 0", name="ck_crm_templates_name"),
        sa.CheckConstraint("length(btrim(subject)) > 0", name="ck_crm_templates_subject"),
        sa.PrimaryKeyConstraint("id"),
    )

    op.create_table(
        "crm_owner_assignments",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("entity_type", sa.String(length=40), nullable=False),
        sa.Column("entity_id", sa.Integer(), nullable=False),
        sa.Column("from_user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("to_user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("changed_by_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("note", sa.String(length=300), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_crm_owner_assignments_entity_type", "crm_owner_assignments", ["entity_type"])
    op.create_index(
        "ix_crm_owner_assignments_entity",
        "crm_owner_assignments",
        ["entity_type", "entity_id", "created_at"],
    )

    # ------------------------------------------------------------------
    # Seed the default pipeline so the board is usable immediately.
    # ------------------------------------------------------------------
    op.execute(
        """
        WITH p AS (
            INSERT INTO crm_pipelines (name, description, is_default, is_active)
            VALUES ('Sales Pipeline', 'Default enterprise sales process', true, true)
            RETURNING id
        )
        INSERT INTO crm_pipeline_stages (pipeline_id, name, position, probability, is_won, is_lost)
        SELECT p.id, s.name, s.position, s.probability, s.is_won, s.is_lost
        FROM p, (VALUES
            ('New Opportunity', 0, 10, false, false),
            ('Discovery', 1, 20, false, false),
            ('Qualified', 2, 40, false, false),
            ('Meeting Scheduled', 3, 55, false, false),
            ('Proposal Sent', 4, 70, false, false),
            ('Negotiation', 5, 85, false, false),
            ('Won', 6, 100, true, false),
            ('Lost', 7, 0, false, true)
        ) AS s(name, position, probability, is_won, is_lost)
        """
    )

    # Existing administrators keep their rights via is_superuser; the new role
    # column is backfilled so role checks agree with it from day one.
    op.execute("UPDATE users SET role = 'admin' WHERE is_superuser = true")


def downgrade() -> None:
    op.drop_table("crm_owner_assignments")
    op.drop_table("crm_email_templates")
    op.drop_table("crm_notifications")
    op.drop_table("crm_segments")
    op.drop_table("crm_automation_runs")
    op.drop_table("crm_automation_rules")
    op.drop_table("crm_quote_line_items")
    op.drop_table("crm_quotes")
    op.drop_table("crm_products")
    for index_name in (
        "ix_activities_account_created",
        "ix_activities_status_due",
        "ix_activities_owner_status_due",
        "ix_activities_opportunity_id",
        "ix_activities_company_id",
        "ix_activities_contact_id",
        "ix_activities_lead_id",
        "ix_activities_owner_id",
        "ix_activities_reminder_at",
        "ix_activities_due_at",
        "ix_activities_status",
        "ix_activities_type",
    ):
        op.drop_index(index_name, table_name="activities")
    op.drop_table("activities")
    op.drop_table("opportunity_contacts")
    op.drop_table("opportunities")
    op.drop_index("ix_crm_pipeline_stages_pipeline_id", table_name="crm_pipeline_stages")
    op.drop_table("crm_pipeline_stages")
    op.drop_index("ix_crm_pipelines_is_default", table_name="crm_pipelines")
    op.drop_index("ix_crm_pipelines_name", table_name="crm_pipelines")
    op.drop_table("crm_pipelines")

    op.drop_constraint("ck_custom_fields_entity_type", "custom_fields", type_="check")
    op.create_check_constraint(
        "ck_custom_fields_entity_type", "custom_fields", "entity_type IN ('company', 'contact')"
    )
    op.drop_index("ix_contacts_owner", table_name="contacts")
    for column in ("do_not_contact", "preferred_channel", "decision_role", "relationship_status", "owner_id"):
        op.drop_column("contacts", column)
    op.drop_index("ix_companies_owner", table_name="companies")
    op.drop_index("ix_companies_parent", table_name="companies")
    op.drop_column("companies", "owner_id")
    op.drop_column("companies", "parent_company_id")
    op.drop_index("ix_users_team", table_name="users")
    op.drop_constraint("ck_users_role", "users", type_="check")
    op.drop_column("users", "team")
    op.drop_column("users", "role")
