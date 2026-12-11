"""CRM domain models introduced by the enterprise CRM upgrade.

These tables sit *beside* the original V-Base tables rather than replacing
them: an Account is a :class:`nexus.database.models.Company`, a Contact stays a
Contact, and a Lead stays a Lead. That is deliberate — the existing importer,
duplicate manager and contact-intelligence data must keep working, and the CRM
must never create a second copy of the same organisation or person.

The only genuinely new concepts are the ones the old schema had no home for:

* pipelines and their ordered, configurable stages;
* opportunities (deals) with an amount, probability and expected close date;
* a unified ``activities`` record for tasks, calls, meetings and logged email;
* catalog products, quotes and quote line items;
* the automation rule/execution ledger;
* saved segments, notifications, owner-assignment history and email templates.

Numeric money columns use ``Numeric(14, 2)`` (not float) so totals are exact;
every monetary value carries its own currency code instead of assuming one.
"""

from __future__ import annotations

import datetime
from typing import Any

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    Numeric,
    String,
    Text,
    UniqueConstraint,
    false,
    func,
    text,
    true,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from nexus.common.orm.orm.modelbase import Base
from nexus.database.models import organization_column

# ---------------------------------------------------------------------------
# Shared helpers
# ---------------------------------------------------------------------------


def _json_list(**kwargs: Any):
    return mapped_column(
        JSONB,
        nullable=True,
        default=list,
        server_default=text("'[]'::jsonb"),
        **kwargs,
    )


def _json_object(**kwargs: Any):
    return mapped_column(
        JSONB,
        nullable=True,
        default=dict,
        server_default=text("'{}'::jsonb"),
        **kwargs,
    )


def _created() -> Mapped[datetime.datetime]:
    return mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)


def _updated() -> Mapped[datetime.datetime]:
    return mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False
    )


#: Opportunity lifecycle. ``open`` is the only state a Kanban board shows by
#: default; won/lost are terminal and are what forecasting reports read.
OPPORTUNITY_STATUSES: tuple[str, ...] = ("open", "won", "lost")

#: Activity types the internal system records. No channel is implied to be
#: externally delivered: ``email`` means "logged by a user", unless a provider
#: integration supplies real delivery events (see ``email_messages``).
ACTIVITY_TYPES: tuple[str, ...] = ("task", "call", "meeting", "email", "note", "follow_up")
ACTIVITY_STATUSES: tuple[str, ...] = ("open", "in_progress", "completed", "cancelled")
ACTIVITY_PRIORITIES: tuple[str, ...] = ("Low", "Medium", "High", "Urgent")

#: Automation trigger vocabulary. The engine evaluates these names only.
AUTOMATION_TRIGGERS: tuple[str, ...] = (
    "lead_created",
    "lead_updated",
    "lead_status_changed",
    "lead_assigned",
    "opportunity_created",
    "opportunity_stage_changed",
    "deal_won",
    "deal_lost",
    "task_due",
    "task_overdue",
    "follow_up_due",
    "data_quality_issue",
)

AUTOMATION_ACTIONS: tuple[str, ...] = (
    "assign_owner",
    "update_field",
    "add_tags",
    "remove_tags",
    "create_task",
    "schedule_follow_up",
    "notify",
    "log_activity",
    "set_lifecycle_stage",
    "create_review_item",
)


# ---------------------------------------------------------------------------
# Pipelines and stages
# ---------------------------------------------------------------------------


class Pipeline(Base):
    """A named, ordered sales process."""

    __tablename__ = "crm_pipelines"

    organization_id: Mapped[int | None] = organization_column()
    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    name: Mapped[str] = mapped_column(String(150), unique=True, nullable=False, index=True)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    is_default: Mapped[bool] = mapped_column(
        Boolean, default=False, server_default=false(), nullable=False, index=True
    )
    is_active: Mapped[bool] = mapped_column(
        Boolean, default=True, server_default=true(), nullable=False
    )
    created_by_id: Mapped[int | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    created_at: Mapped[datetime.datetime] = _created()
    updated_at: Mapped[datetime.datetime] = _updated()

    __table_args__ = (CheckConstraint("length(btrim(name)) > 0", name="ck_crm_pipelines_name"),)


class PipelineStage(Base):
    """One column of a pipeline.

    ``probability`` is the default win probability applied to an opportunity
    that enters the stage; ``is_won``/``is_lost`` mark terminal columns.
    ``required_fields`` lists opportunity fields that must be populated before a
    deal may enter the stage — the drag-and-drop endpoint enforces it.
    """

    __tablename__ = "crm_pipeline_stages"

    organization_id: Mapped[int | None] = organization_column()
    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    pipeline_id: Mapped[int] = mapped_column(
        ForeignKey("crm_pipelines.id", ondelete="Cascade"), nullable=False, index=True
    )
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    position: Mapped[int] = mapped_column(Integer, nullable=False)
    probability: Mapped[int] = mapped_column(
        Integer, default=0, server_default=text("0"), nullable=False
    )
    is_won: Mapped[bool] = mapped_column(
        Boolean, default=False, server_default=false(), nullable=False
    )
    is_lost: Mapped[bool] = mapped_column(
        Boolean, default=False, server_default=false(), nullable=False
    )
    required_fields: Mapped[list[str] | None] = _json_list()
    created_at: Mapped[datetime.datetime] = _created()
    updated_at: Mapped[datetime.datetime] = _updated()

    __table_args__ = (
        UniqueConstraint("pipeline_id", "name", name="uq_crm_stages_pipeline_name"),
        UniqueConstraint("pipeline_id", "position", name="uq_crm_stages_pipeline_position"),
        CheckConstraint("position >= 0", name="ck_crm_stages_position"),
        CheckConstraint(
            "probability >= 0 AND probability <= 100", name="ck_crm_stages_probability"
        ),
        CheckConstraint("NOT (is_won AND is_lost)", name="ck_crm_stages_terminal"),
    )


# ---------------------------------------------------------------------------
# Opportunities
# ---------------------------------------------------------------------------


class Opportunity(Base):
    """A deal against an account (Company) in a pipeline stage."""

    __tablename__ = "opportunities"

    organization_id: Mapped[int | None] = organization_column()
    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    name: Mapped[str] = mapped_column(String(300), nullable=False, index=True)
    account_id: Mapped[int | None] = mapped_column(
        ForeignKey("companies.id", ondelete="SET NULL"), nullable=True, index=True
    )
    primary_contact_id: Mapped[int | None] = mapped_column(
        ForeignKey("contacts.id", ondelete="SET NULL"), nullable=True, index=True
    )
    owner_id: Mapped[int | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True
    )
    pipeline_id: Mapped[int] = mapped_column(
        ForeignKey("crm_pipelines.id", ondelete="RESTRICT"), nullable=False, index=True
    )
    stage_id: Mapped[int] = mapped_column(
        ForeignKey("crm_pipeline_stages.id", ondelete="RESTRICT"), nullable=False, index=True
    )
    lead_id: Mapped[int | None] = mapped_column(
        ForeignKey("leads.id", ondelete="SET NULL"), nullable=True, index=True
    )
    amount: Mapped[float] = mapped_column(
        Numeric(14, 2), default=0, server_default=text("0"), nullable=False
    )
    currency: Mapped[str] = mapped_column(
        String(3), default="INR", server_default=text("'INR'"), nullable=False
    )
    probability: Mapped[int] = mapped_column(
        Integer, default=0, server_default=text("0"), nullable=False
    )
    expected_close_date: Mapped[datetime.date | None] = mapped_column(Date, nullable=True, index=True)
    status: Mapped[str] = mapped_column(
        String(20), default="open", server_default=text("'open'"), nullable=False, index=True
    )
    lead_source: Mapped[str | None] = mapped_column(String(200), nullable=True)
    campaign: Mapped[str | None] = mapped_column(String(200), nullable=True)
    next_action: Mapped[str | None] = mapped_column(String(300), nullable=True)
    next_action_at: Mapped[datetime.datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    competitors: Mapped[list[str] | None] = _json_list()
    products_summary: Mapped[str | None] = mapped_column(Text, nullable=True)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    loss_reason: Mapped[str | None] = mapped_column(String(300), nullable=True)
    won_at: Mapped[datetime.datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    lost_at: Mapped[datetime.datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    closed_at: Mapped[datetime.datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    is_archived: Mapped[bool] = mapped_column(
        Boolean, default=False, server_default=false(), nullable=False, index=True
    )
    created_by_id: Mapped[int | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    created_at: Mapped[datetime.datetime] = _created()
    updated_at: Mapped[datetime.datetime] = _updated()

    __table_args__ = (
        CheckConstraint("amount >= 0", name="ck_opportunities_amount"),
        CheckConstraint(
            "probability >= 0 AND probability <= 100", name="ck_opportunities_probability"
        ),
        CheckConstraint(
            "status IN ('open', 'won', 'lost')", name="ck_opportunities_status"
        ),
        CheckConstraint(
            "(status = 'open' AND closed_at IS NULL) OR (status <> 'open' AND closed_at IS NOT NULL)",
            name="ck_opportunities_closed_consistency",
        ),
        Index("ix_opportunities_status_close", "status", "expected_close_date"),
        Index("ix_opportunities_owner_status", "owner_id", "status"),
        Index("ix_opportunities_pipeline_stage", "pipeline_id", "stage_id"),
        Index("ix_opportunities_updated", "updated_at"),
    )


class OpportunityContact(Base):
    """Additional stakeholders on a deal (beyond the primary contact)."""

    __tablename__ = "opportunity_contacts"

    organization_id: Mapped[int | None] = organization_column()
    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    opportunity_id: Mapped[int] = mapped_column(
        ForeignKey("opportunities.id", ondelete="Cascade"), nullable=False, index=True
    )
    contact_id: Mapped[int] = mapped_column(
        ForeignKey("contacts.id", ondelete="Cascade"), nullable=False, index=True
    )
    role: Mapped[str | None] = mapped_column(String(100), nullable=True)
    created_at: Mapped[datetime.datetime] = _created()
    updated_at: Mapped[datetime.datetime] = _updated()

    __table_args__ = (
        UniqueConstraint(
            "opportunity_id", "contact_id", name="uq_opportunity_contacts_pair"
        ),
    )


# ---------------------------------------------------------------------------
# Activities (tasks, calls, meetings, logged email, notes, follow-ups)
# ---------------------------------------------------------------------------


class Activity(Base):
    """A unified CRM activity.

    One table keeps the record timeline uniform: a lead, contact, account and
    deal all render the same rows. ``dedupe_key`` is a nullable unique value
    used by automation to guarantee one generated task per rule/record/day even
    if dispatch runs twice.
    """

    __tablename__ = "activities"

    organization_id: Mapped[int | None] = organization_column()
    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    type: Mapped[str] = mapped_column(
        String(20), nullable=False, default="task", server_default=text("'task'"), index=True
    )
    title: Mapped[str] = mapped_column(String(300), nullable=False)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    status: Mapped[str] = mapped_column(
        String(20), nullable=False, default="open", server_default=text("'open'"), index=True
    )
    priority: Mapped[str] = mapped_column(
        String(20), nullable=False, default="Medium", server_default=text("'Medium'")
    )
    outcome: Mapped[str | None] = mapped_column(String(300), nullable=True)
    due_at: Mapped[datetime.datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True, index=True
    )
    start_at: Mapped[datetime.datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    end_at: Mapped[datetime.datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    completed_at: Mapped[datetime.datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    reminder_at: Mapped[datetime.datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True, index=True
    )
    reminder_sent_at: Mapped[datetime.datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    recurrence: Mapped[str] = mapped_column(
        String(20), nullable=False, default="none", server_default=text("'none'")
    )
    recurrence_parent_id: Mapped[int | None] = mapped_column(
        ForeignKey("activities.id", ondelete="SET NULL"), nullable=True
    )
    owner_id: Mapped[int | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True
    )
    lead_id: Mapped[int | None] = mapped_column(
        ForeignKey("leads.id", ondelete="SET NULL"), nullable=True, index=True
    )
    contact_id: Mapped[int | None] = mapped_column(
        ForeignKey("contacts.id", ondelete="SET NULL"), nullable=True, index=True
    )
    company_id: Mapped[int | None] = mapped_column(
        ForeignKey("companies.id", ondelete="SET NULL"), nullable=True, index=True
    )
    opportunity_id: Mapped[int | None] = mapped_column(
        ForeignKey("opportunities.id", ondelete="SET NULL"), nullable=True, index=True
    )
    source: Mapped[str] = mapped_column(
        String(30), nullable=False, default="manual", server_default=text("'manual'")
    )
    rule_id: Mapped[int | None] = mapped_column(Integer, nullable=True)
    dedupe_key: Mapped[str | None] = mapped_column(String(255), nullable=True, unique=True)
    created_by_id: Mapped[int | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    created_at: Mapped[datetime.datetime] = _created()
    updated_at: Mapped[datetime.datetime] = _updated()

    __table_args__ = (
        CheckConstraint(
            "type IN ('task','call','meeting','email','note','follow_up')",
            name="ck_activities_type",
        ),
        CheckConstraint(
            "status IN ('open','in_progress','completed','cancelled')",
            name="ck_activities_status",
        ),
        CheckConstraint(
            "priority IN ('Low','Medium','High','Urgent')", name="ck_activities_priority"
        ),
        CheckConstraint(
            "recurrence IN ('none','daily','weekly','monthly')",
            name="ck_activities_recurrence",
        ),
        CheckConstraint("length(btrim(title)) > 0", name="ck_activities_title"),
        Index("ix_activities_owner_status_due", "owner_id", "status", "due_at"),
        Index("ix_activities_status_due", "status", "due_at"),
        Index("ix_activities_account_created", "company_id", "created_at"),
    )


# ---------------------------------------------------------------------------
# Products, quotes and line items
# ---------------------------------------------------------------------------


class Product(Base):
    """A catalog item the company sells. Prices are explicit and per-currency."""

    __tablename__ = "crm_products"

    organization_id: Mapped[int | None] = organization_column()
    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    name: Mapped[str] = mapped_column(String(200), nullable=False, index=True)
    sku: Mapped[str | None] = mapped_column(String(80), nullable=True, unique=True)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    unit_price: Mapped[float] = mapped_column(
        Numeric(14, 2), default=0, server_default=text("0"), nullable=False
    )
    currency: Mapped[str] = mapped_column(
        String(3), default="INR", server_default=text("'INR'"), nullable=False
    )
    tax_rate: Mapped[float] = mapped_column(
        Numeric(5, 2), default=0, server_default=text("0"), nullable=False
    )
    billing_type: Mapped[str] = mapped_column(
        String(20), default="one_time", server_default=text("'one_time'"), nullable=False
    )
    is_active: Mapped[bool] = mapped_column(
        Boolean, default=True, server_default=true(), nullable=False, index=True
    )
    created_by_id: Mapped[int | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    created_at: Mapped[datetime.datetime] = _created()
    updated_at: Mapped[datetime.datetime] = _updated()

    __table_args__ = (
        CheckConstraint("unit_price >= 0", name="ck_crm_products_price"),
        CheckConstraint("tax_rate >= 0 AND tax_rate <= 100", name="ck_crm_products_tax"),
        CheckConstraint(
            "billing_type IN ('one_time','monthly','annual')", name="ck_crm_products_billing"
        ),
    )


class Quote(Base):
    """A printable price summary for a deal.

    Explicitly *not* a contract: totals are informational and the document says
    so. No signature, invoicing or payment state is modelled.
    """

    __tablename__ = "crm_quotes"

    organization_id: Mapped[int | None] = organization_column()
    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    quote_number: Mapped[str] = mapped_column(String(50), unique=True, nullable=False, index=True)
    opportunity_id: Mapped[int | None] = mapped_column(
        ForeignKey("opportunities.id", ondelete="SET NULL"), nullable=True, index=True
    )
    account_id: Mapped[int | None] = mapped_column(
        ForeignKey("companies.id", ondelete="SET NULL"), nullable=True
    )
    contact_id: Mapped[int | None] = mapped_column(
        ForeignKey("contacts.id", ondelete="SET NULL"), nullable=True
    )
    status: Mapped[str] = mapped_column(
        String(20), default="draft", server_default=text("'draft'"), nullable=False, index=True
    )
    currency: Mapped[str] = mapped_column(
        String(3), default="INR", server_default=text("'INR'"), nullable=False
    )
    valid_until: Mapped[datetime.date | None] = mapped_column(Date, nullable=True)
    subtotal: Mapped[float] = mapped_column(
        Numeric(14, 2), default=0, server_default=text("0"), nullable=False
    )
    discount_total: Mapped[float] = mapped_column(
        Numeric(14, 2), default=0, server_default=text("0"), nullable=False
    )
    tax_total: Mapped[float] = mapped_column(
        Numeric(14, 2), default=0, server_default=text("0"), nullable=False
    )
    total: Mapped[float] = mapped_column(
        Numeric(14, 2), default=0, server_default=text("0"), nullable=False
    )
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    terms: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_by_id: Mapped[int | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    created_at: Mapped[datetime.datetime] = _created()
    updated_at: Mapped[datetime.datetime] = _updated()

    __table_args__ = (
        CheckConstraint(
            "status IN ('draft','sent','accepted','declined','expired')",
            name="ck_crm_quotes_status",
        ),
        Index("ix_crm_quotes_opportunity_status", "opportunity_id", "status"),
    )


class QuoteLineItem(Base):
    __tablename__ = "crm_quote_line_items"

    organization_id: Mapped[int | None] = organization_column()
    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    quote_id: Mapped[int] = mapped_column(
        ForeignKey("crm_quotes.id", ondelete="Cascade"), nullable=False, index=True
    )
    product_id: Mapped[int | None] = mapped_column(
        ForeignKey("crm_products.id", ondelete="SET NULL"), nullable=True
    )
    description: Mapped[str] = mapped_column(String(300), nullable=False)
    quantity: Mapped[float] = mapped_column(
        Numeric(12, 2), default=1, server_default=text("1"), nullable=False
    )
    unit_price: Mapped[float] = mapped_column(
        Numeric(14, 2), default=0, server_default=text("0"), nullable=False
    )
    discount_pct: Mapped[float] = mapped_column(
        Numeric(5, 2), default=0, server_default=text("0"), nullable=False
    )
    tax_rate: Mapped[float] = mapped_column(
        Numeric(5, 2), default=0, server_default=text("0"), nullable=False
    )
    line_total: Mapped[float] = mapped_column(
        Numeric(14, 2), default=0, server_default=text("0"), nullable=False
    )
    position: Mapped[int] = mapped_column(Integer, default=0, server_default=text("0"), nullable=False)
    created_at: Mapped[datetime.datetime] = _created()
    updated_at: Mapped[datetime.datetime] = _updated()

    __table_args__ = (
        CheckConstraint("quantity >= 0", name="ck_crm_line_items_quantity"),
        CheckConstraint("unit_price >= 0", name="ck_crm_line_items_price"),
        CheckConstraint(
            "discount_pct >= 0 AND discount_pct <= 100", name="ck_crm_line_items_discount"
        ),
        CheckConstraint("tax_rate >= 0 AND tax_rate <= 100", name="ck_crm_line_items_tax"),
    )


# ---------------------------------------------------------------------------
# Automation
# ---------------------------------------------------------------------------


class AutomationRule(Base):
    """A trigger → conditions → actions rule.

    ``max_runs_per_day`` and a unique ``dedupe_key`` on each run are the safety
    valves against runaway loops; the engine never re-dispatches a trigger from
    an action it performs.
    """

    __tablename__ = "crm_automation_rules"

    organization_id: Mapped[int | None] = organization_column()
    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    trigger: Mapped[str] = mapped_column(String(50), nullable=False, index=True)
    conditions: Mapped[list[dict[str, Any]] | None] = _json_list()
    actions: Mapped[list[dict[str, Any]] | None] = _json_list()
    is_active: Mapped[bool] = mapped_column(
        Boolean, default=True, server_default=true(), nullable=False, index=True
    )
    run_once_per_record: Mapped[bool] = mapped_column(
        Boolean, default=True, server_default=true(), nullable=False
    )
    max_runs_per_day: Mapped[int] = mapped_column(
        Integer, default=200, server_default=text("200"), nullable=False
    )
    last_run_at: Mapped[datetime.datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    created_by_id: Mapped[int | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    created_at: Mapped[datetime.datetime] = _created()
    updated_at: Mapped[datetime.datetime] = _updated()

    __table_args__ = (
        CheckConstraint("length(btrim(name)) > 0", name="ck_crm_rules_name"),
        CheckConstraint("max_runs_per_day > 0", name="ck_crm_rules_max_runs"),
        Index("ix_crm_rules_trigger_active", "trigger", "is_active"),
    )


class AutomationRun(Base):
    """One execution attempt, including skipped and failed runs."""

    __tablename__ = "crm_automation_runs"

    organization_id: Mapped[int | None] = organization_column()
    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    rule_id: Mapped[int] = mapped_column(
        ForeignKey("crm_automation_rules.id", ondelete="Cascade"), nullable=False, index=True
    )
    trigger: Mapped[str] = mapped_column(String(50), nullable=False)
    entity_type: Mapped[str | None] = mapped_column(String(50), nullable=True)
    entity_id: Mapped[int | None] = mapped_column(Integer, nullable=True)
    status: Mapped[str] = mapped_column(
        String(20), default="success", server_default=text("'success'"), nullable=False, index=True
    )
    actions_executed: Mapped[list[dict[str, Any]] | None] = _json_list()
    error: Mapped[str | None] = mapped_column(Text, nullable=True)
    dedupe_key: Mapped[str | None] = mapped_column(String(255), nullable=True, unique=True)
    started_at: Mapped[datetime.datetime] = _created()
    finished_at: Mapped[datetime.datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    created_at: Mapped[datetime.datetime] = _created()

    __table_args__ = (
        CheckConstraint(
            "status IN ('success','failed','skipped')", name="ck_crm_runs_status"
        ),
        Index("ix_crm_runs_rule_created", "rule_id", "created_at"),
    )


# ---------------------------------------------------------------------------
# Segments, notifications, templates, ownership history
# ---------------------------------------------------------------------------


class Segment(Base):
    """A saved AND/OR filter definition over one entity, evaluated live.

    Only the definition is stored; rows are always queried fresh so a segment
    can never go stale or show fabricated records.
    """

    __tablename__ = "crm_segments"

    organization_id: Mapped[int | None] = organization_column()
    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    name: Mapped[str] = mapped_column(String(200), unique=True, nullable=False)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    entity: Mapped[str] = mapped_column(String(30), nullable=False, index=True)
    definition: Mapped[dict[str, Any] | None] = _json_object()
    is_shared: Mapped[bool] = mapped_column(
        Boolean, default=True, server_default=true(), nullable=False
    )
    created_by_id: Mapped[int | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    created_at: Mapped[datetime.datetime] = _created()
    updated_at: Mapped[datetime.datetime] = _updated()

    __table_args__ = (
        CheckConstraint(
            "entity IN ('lead','contact','company','opportunity','activity')",
            name="ck_crm_segments_entity",
        ),
        Index("ix_crm_segments_entity", "entity"),
    )


class CrmNotification(Base):
    """An in-app notification for one user. No email/SMS is implied."""

    __tablename__ = "crm_notifications"

    organization_id: Mapped[int | None] = organization_column()
    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="Cascade"), nullable=False, index=True
    )
    title: Mapped[str] = mapped_column(String(200), nullable=False)
    body: Mapped[str | None] = mapped_column(Text, nullable=True)
    kind: Mapped[str] = mapped_column(
        String(30), default="info", server_default=text("'info'"), nullable=False
    )
    entity_type: Mapped[str | None] = mapped_column(String(50), nullable=True)
    entity_id: Mapped[int | None] = mapped_column(Integer, nullable=True)
    read_at: Mapped[datetime.datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime.datetime] = _created()
    updated_at: Mapped[datetime.datetime] = _updated()

    __table_args__ = (Index("ix_crm_notifications_user_read", "user_id", "read_at"),)


class EmailTemplate(Base):
    """A reusable message body with ``{{field}}`` personalisation tokens."""

    __tablename__ = "crm_email_templates"

    organization_id: Mapped[int | None] = organization_column()
    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    subject: Mapped[str] = mapped_column(String(300), nullable=False)
    body: Mapped[str] = mapped_column(Text, nullable=False)
    category: Mapped[str | None] = mapped_column(String(100), nullable=True)
    is_shared: Mapped[bool] = mapped_column(
        Boolean, default=True, server_default=true(), nullable=False
    )
    usage_count: Mapped[int] = mapped_column(
        Integer, default=0, server_default=text("0"), nullable=False
    )
    created_by_id: Mapped[int | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    created_at: Mapped[datetime.datetime] = _created()
    updated_at: Mapped[datetime.datetime] = _updated()

    __table_args__ = (
        CheckConstraint("length(btrim(name)) > 0", name="ck_crm_templates_name"),
        CheckConstraint("length(btrim(subject)) > 0", name="ck_crm_templates_subject"),
    )


class OwnerAssignment(Base):
    """Append-only ownership history for any owned record."""

    __tablename__ = "crm_owner_assignments"

    organization_id: Mapped[int | None] = organization_column()
    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    entity_type: Mapped[str] = mapped_column(String(40), nullable=False, index=True)
    entity_id: Mapped[int] = mapped_column(Integer, nullable=False)
    from_user_id: Mapped[int | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    to_user_id: Mapped[int | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    changed_by_id: Mapped[int | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    note: Mapped[str | None] = mapped_column(String(300), nullable=True)
    created_at: Mapped[datetime.datetime] = _created()
    updated_at: Mapped[datetime.datetime] = _updated()

    __table_args__ = (
        Index("ix_crm_owner_assignments_entity", "entity_type", "entity_id", "created_at"),
    )


class RecordView(Base):
    """Recently viewed and pinned records, per user.

    Kept small on purpose: one row per (user, entity, record), updated in place
    rather than appending history, so it can never grow without bound.
    """

    __tablename__ = "crm_record_views"

    organization_id: Mapped[int | None] = organization_column()
    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="Cascade"), nullable=False, index=True
    )
    entity_type: Mapped[str] = mapped_column(String(40), nullable=False)
    entity_id: Mapped[int] = mapped_column(Integer, nullable=False)
    label: Mapped[str | None] = mapped_column(String(300), nullable=True)
    is_pinned: Mapped[bool] = mapped_column(
        Boolean, default=False, server_default=false(), nullable=False, index=True
    )
    view_count: Mapped[int] = mapped_column(
        Integer, default=1, server_default=text("1"), nullable=False
    )
    last_viewed_at: Mapped[datetime.datetime] = _updated()
    created_at: Mapped[datetime.datetime] = _created()
    updated_at: Mapped[datetime.datetime] = _updated()

    __table_args__ = (
        UniqueConstraint("user_id", "entity_type", "entity_id", name="uq_crm_record_views_user_record"),
        Index("ix_crm_record_views_recent", "user_id", "last_viewed_at"),
    )
