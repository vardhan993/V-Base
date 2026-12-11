"""Request-scoped tenant isolation.

Every tenant table carries ``organization_id``. Instead of asking each router to
remember a ``WHERE organization_id = ...`` clause — one forgotten filter is a
cross-tenant leak — the signed-in user's organization is held in a context
variable and two SQLAlchemy events apply it:

* ``do_orm_execute`` adds ``with_loader_criteria`` to every ORM SELECT, ORM
  UPDATE and ORM DELETE, which also covers lazy loads and relationship queries
  inside the same session;
* ``before_flush`` stamps ``organization_id`` on newly added rows.

``session.execute(select(Model))``, ``session.get(Model, id)`` and
``session.execute(update(Model) / delete(Model))`` all go through the ORM hook.
Raw ``text()`` SQL does not, so a reporting or maintenance query that uses it
must filter explicitly.

A request with no scope bound (login, signup, migrations, scripts) is not
filtered; the API only serves tenant data through ``get_current_user``, which
always binds a scope when the account has an organization.
"""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from typing import Any

from sqlalchemy import event
from sqlalchemy.orm import Session, with_loader_criteria

from nexus.database.crm_models import (
    Activity,
    AutomationRule,
    AutomationRun,
    CrmNotification,
    EmailTemplate,
    Opportunity,
    OpportunityContact,
    OwnerAssignment,
    Pipeline,
    PipelineStage,
    Product,
    Quote,
    QuoteLineItem,
    RecordView,
    Segment,
)
from nexus.database.models import (
    ActivityLog,
    AuditLog,
    Call,
    Campaign,
    CampaignRecipient,
    Company,
    CompanyTag,
    Contact,
    ContactEmail,
    ContactList,
    ContactPhone,
    ContactTag,
    CustomField,
    CustomFieldValue,
    DuplicateCandidate,
    EmailMessage,
    EmailSequence,
    EmailSequenceEnrollment,
    EmailSequenceStep,
    EmploymentHistory,
    FollowUpTask,
    ImportErrorRow,
    ImportJob,
    ImportRow,
    Lead,
    LeadTag,
    ListCompany,
    ListContact,
    Note,
    SavedSearch,
    SavedView,
    Tag,
    VerificationEvent,
)

#: Models whose rows belong to one organization. Add a model here the same time
#: its table gets an ``organization_id`` column, or its rows stop being isolated.
#: ``users``, ``sessions``, ``password_reset_tokens``, ``settings`` and
#: ``contact_messages`` are deliberately absent: they are account or platform
#: records, not one company's CRM data.
TENANT_MODELS: tuple[Any, ...] = (
    Company,
    Contact,
    Lead,
    # Child records of contacts and companies.
    ContactEmail,
    ContactPhone,
    EmploymentHistory,
    FollowUpTask,
    Tag,
    ContactTag,
    CompanyTag,
    LeadTag,
    ContactList,
    ListContact,
    ListCompany,
    SavedSearch,
    SavedView,
    Call,
    Note,
    Campaign,
    CampaignRecipient,
    # Imports and data quality.
    ImportJob,
    ImportRow,
    ImportErrorRow,
    DuplicateCandidate,
    VerificationEvent,
    CustomField,
    CustomFieldValue,
    # Email.
    EmailMessage,
    EmailSequence,
    EmailSequenceStep,
    EmailSequenceEnrollment,
    # Audit trail.
    ActivityLog,
    AuditLog,
    # CRM platform: pipelines, deals, activities, catalog, quotes, automation.
    Pipeline,
    PipelineStage,
    Opportunity,
    OpportunityContact,
    Activity,
    Product,
    Quote,
    QuoteLineItem,
    AutomationRule,
    AutomationRun,
    Segment,
    CrmNotification,
    EmailTemplate,
    OwnerAssignment,
    RecordView,
)

_current_organization: ContextVar[int | None] = ContextVar("vbase_organization_id", default=None)


def current_organization_id() -> int | None:
    """The organization bound to this task, if any."""
    return _current_organization.get()


def bind_organization(organization_id: int | None):
    """Bind the request's organization; returns the token for ``reset_organization``."""
    return _current_organization.set(organization_id)


def reset_organization(token: object) -> None:
    """Restore the previous binding. Always called when the request ends."""
    _current_organization.reset(token)  # type: ignore[arg-type]


@contextmanager
def organization_scope(organization_id: int | None) -> Iterator[None]:
    """Bind an organization for the duration of a block (tests, scripts, jobs)."""
    token = _current_organization.set(organization_id)
    try:
        yield
    finally:
        _current_organization.reset(token)


def _organization_criteria(model: Any, organization_id: int) -> Any:
    """A loader criterion for one model and one organization.

    The organization is captured in a closure rather than as a default argument:
    SQLAlchemy caches criteria by their closure state, so a per-value closure
    gives each organization its own cache key. A default argument is invisible to
    that cache and would reuse the first tenant's compiled criteria for every
    later request.
    """

    def _condition(cls: Any) -> Any:
        return cls.organization_id == organization_id

    return with_loader_criteria(model, _condition, include_aliases=True)


@event.listens_for(Session, "do_orm_execute")
def _scope_statement(execute_state: Any) -> None:
    # SELECT covers reads; UPDATE and DELETE cover bulk writes, which otherwise
    # could change one row by primary key across tenants.
    if not (execute_state.is_select or execute_state.is_update or execute_state.is_delete):
        return
    organization_id = _current_organization.get()
    if organization_id is None:
        return
    execute_state.statement = execute_state.statement.options(
        *(_organization_criteria(model, organization_id) for model in TENANT_MODELS)
    )


@event.listens_for(Session, "before_flush")
def _stamp_new_rows(session: Session, flush_context: Any, instances: Any) -> None:
    organization_id = _current_organization.get()
    if organization_id is None:
        return
    for obj in session.new:
        if isinstance(obj, TENANT_MODELS) and getattr(obj, "organization_id", None) is None:
            obj.organization_id = organization_id
