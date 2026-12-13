"""Request-scoped tenant isolation.

Every tenant table carries ``organization_id``. Instead of asking each router to
remember a ``WHERE organization_id = ...`` clause — one forgotten filter is a
cross-tenant leak — the signed-in user's organization is held in a context
variable and two SQLAlchemy events apply it:

* ``do_orm_execute`` adds ``with_loader_criteria`` to every ORM SELECT, ORM
  UPDATE and ORM DELETE, which also covers lazy loads and relationship queries
  inside the same session, and adds an ``organization_id`` clause by hand for a
  tenant table the statement names directly (``Model.__table__`` in a join, a
  count's ``select_from``, or a bulk Core DELETE);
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
from functools import lru_cache
from typing import Any

from sqlalchemy import Table, event
from sqlalchemy.orm import Session, with_loader_criteria
from sqlalchemy.sql.selectable import Alias, Join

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


#: Membership test for the models a statement may mention.
_TENANT_MODEL_SET = frozenset(TENANT_MODELS)

#: The same tables as ``TENANT_MODELS``, by name, for statements that name a
#: table directly instead of a mapped class.
_TENANT_TABLE_NAMES = frozenset(model.__table__.name for model in TENANT_MODELS)


@lru_cache(maxsize=1024)
def _criteria_for(organization_id: int, models: tuple[Any, ...]) -> tuple[Any, ...]:
    """Criteria for one organization and one set of models, built once.

    Reusing the option objects keeps SQLAlchemy's compiled-statement cache
    stable; building about 50 new options per statement made every query — and
    therefore every import row — several times slower than it needed to be.
    """
    return tuple(_organization_criteria(model, organization_id) for model in models)


def _named_tables(element: Any, found: set[Any]) -> None:
    """Collect the tables a statement names directly, looking through joins.

    A table used on its own — ``select_from(Model.__table__)``,
    ``delete(Model.__table__)`` — is Core, not an ORM entity, so
    ``with_loader_criteria`` leaves it alone. Those tables get an explicit
    ``organization_id`` clause in ``_filter_named_tables``. A table inside a
    nested SELECT or subquery is not reachable from the outer statement and is
    filtered when that inner statement runs.
    """
    if isinstance(element, Table):
        found.add(element)
    elif isinstance(element, Join):
        _named_tables(element.left, found)
        _named_tables(element.right, found)
    elif isinstance(element, Alias) and isinstance(element.element, Table):
        found.add(element)


@lru_cache(maxsize=1)
def _secondary_table_names() -> frozenset[str]:
    """Tables used as a relationship's ``secondary`` (many-to-many link tables).

    The ORM inserts those link rows itself, so they are not stamped through
    ``before_flush`` and their ``organization_id`` is NULL. A relationship load
    filters the parent table; adding a clause for the link table as well would
    hide every link row.
    """
    names: set[str] = set()
    for model in TENANT_MODELS:
        for relationship in model.__mapper__.relationships:
            secondary = relationship.secondary
            for side in (secondary,) if not isinstance(secondary, Join) else (
                secondary.left,
                secondary.right,
            ):
                if isinstance(side, Table):
                    names.add(side.name)
    return frozenset(names)


def _filter_named_tables(
    statement: Any, organization_id: int, mapped: frozenset[str], in_orm_load: bool
) -> Any:
    """Add ``organization_id`` clauses for tenant tables the statement names.

    ``mapped`` holds the tables already covered by a loader criterion; adding a
    second clause for them would only make every query longer. ``in_orm_load``
    marks a statement that also loads an entity, which is how relationship
    queries look; their link tables are left alone (see
    ``_secondary_table_names``).
    """
    tables: set[Any] = set()
    if statement.is_dml:
        target = getattr(statement, "table", None)
        if target is not None:
            _named_tables(target, tables)
    else:
        for element in statement.get_final_froms():
            _named_tables(element, tables)

    def _base_name(table: Any) -> str:
        return table.element.name if isinstance(table, Alias) else table.name

    secondary = _secondary_table_names() if in_orm_load else frozenset()
    for table in sorted(tables, key=_base_name):
        name = _base_name(table)
        if name in _TENANT_TABLE_NAMES and name not in mapped and name not in secondary:
            statement = statement.where(table.c.organization_id == organization_id)
    return statement


@event.listens_for(Session, "do_orm_execute")
def _scope_statement(execute_state: Any) -> None:
    # SELECT covers reads; UPDATE and DELETE cover bulk writes, which otherwise
    # could change one row by primary key across tenants.
    if not (execute_state.is_select or execute_state.is_update or execute_state.is_delete):
        return
    organization_id = _current_organization.get()
    if organization_id is None:
        return
    # Only the models this statement actually touches get a criterion, which is
    # much cheaper than filtering every tenant model on every statement.
    models = tuple(
        sorted(({m.class_ for m in execute_state.all_mappers} & _TENANT_MODEL_SET), key=lambda c: c.__name__)
    )
    # No model came back (for example ``select(func.count()).select_from(Model)``).
    # Fall back to every tenant model so a statement is never left unfiltered.
    statement = execute_state.statement.options(
        *_criteria_for(organization_id, models or TENANT_MODELS)
    )
    # A Core statement names its tables, not entities. An ORM statement can name
    # one too, next to an entity (``select(Model).join(Other.__table__)``), so
    # both get the table pass; the ORM bulk UPDATE/DELETE already has the
    # entity criterion and does not need it.
    if execute_state.is_select or not execute_state.is_orm_statement:
        mapped = frozenset(model.__table__.name for model in models)
        statement = _filter_named_tables(statement, organization_id, mapped, bool(models))
    execute_state.statement = statement


@event.listens_for(Session, "before_flush")
def _stamp_new_rows(session: Session, flush_context: Any, instances: Any) -> None:
    organization_id = _current_organization.get()
    if organization_id is None:
        return
    for obj in session.new:
        if isinstance(obj, TENANT_MODELS) and getattr(obj, "organization_id", None) is None:
            obj.organization_id = organization_id
