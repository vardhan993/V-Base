"""One isolation test per tenant table.

Migration 0013 gave every remaining tenant table an ``organization_id``. These
tests prove the two halves of the guarantee for each table:

* a row created under organization A is stamped with A (it is visible to A);
* the same row is invisible to organization B, both by primary key and in a
  count over the whole table.

The rows are created through the ORM on a real connection, so the
``before_flush`` stamp and the ``with_loader_criteria`` filter are what is being
tested, not a hand-written WHERE clause.

Two extra tests guard the edges: ORM bulk UPDATE/DELETE are also filtered (the
merge endpoints use them), and no snapshot table may silently miss the column.
"""

from __future__ import annotations

import datetime
from typing import Any

import pytest
import sqlalchemy as sa
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from nexus.core import tenancy
from nexus.core.db import build_connect_args
from nexus.core.tenancy import TENANT_MODELS
from nexus.database import SNAPSHOT_TABLES

from .conftest import TEST_DATABASE_URL, run_sql, unique

_BY_TABLE = {model.__table__.name: model for model in TENANT_MODELS}

#: Account and platform tables: they belong to a person or to the whole app, not
#: to one company. ``contact_messages`` is the public landing-page inbox, which
#: reaches the support mailbox, not a tenant workspace.
GLOBAL_TABLES = frozenset(
    {"users", "sessions", "password_reset_tokens", "settings", "contact_messages"}
)

#: Required values a generic filler cannot guess because a CHECK constraint
#: restricts the column to a small vocabulary.
_VALUE_OVERRIDES: dict[tuple[str, str], Any] = {
    ("calls", "direction"): "inbound",
    ("calls", "outcome"): "connected",
    ("duplicate_candidates", "entity_type"): "contact",
    ("duplicate_candidates", "match_score"): 0.5,
    ("custom_fields", "entity_type"): "contact",
    ("crm_segments", "entity"): "contact",
    ("crm_automation_rules", "trigger"): "lead_created",
    ("crm_automation_runs", "trigger"): "lead_created",
}


def _signup_and_identify(client, label: str) -> tuple[int, int]:
    """Create an account; return ``(user_id, organization_id)``."""
    token = unique("tenant")
    response = client.post(
        "/api/v1/auth/signup",
        json={
            "email": f"{token}@example.com",
            "username": token,
            "password": "Str0ngPassw0rd!",
            "full_name": label,
        },
    )
    assert response.status_code == 201, response.text
    row = run_sql(
        "SELECT id, organization_id FROM users WHERE email = :email", {"email": f"{token}@example.com"}
    )[0]
    assert row["organization_id"] is not None
    return row["id"], row["organization_id"]


def _dependencies(model: Any) -> list[Any]:
    """The model plus every tenant model it needs, parents before children."""
    ordered: list[Any] = []
    seen: set[str] = set()

    def visit(current: Any) -> None:
        if current.__table__.name in seen:
            return
        seen.add(current.__table__.name)
        for foreign_key in current.__table__.foreign_keys:
            parent = _BY_TABLE.get(foreign_key.column.table.name)
            if parent is not None:
                visit(parent)
        ordered.append(current)

    visit(model)
    return ordered


def _generic_value(column: Any) -> Any:
    column_type = column.type
    if isinstance(column_type, (sa.String, sa.Text)):
        return "x"
    if isinstance(column_type, sa.Boolean):
        return False
    if isinstance(column_type, sa.Integer):
        return 1
    if isinstance(column_type, (sa.Numeric, sa.Float)):
        return 0.5
    if isinstance(column_type, sa.DateTime):
        return datetime.datetime.now(datetime.UTC)
    if isinstance(column_type, sa.Date):
        return datetime.date(2026, 12, 9)
    return {}


def _row_values(model: Any, ids: dict[str, int], user_id: int) -> dict[str, Any]:
    """Values for the required columns of one row, without ``organization_id``."""
    table = model.__table__
    values: dict[str, Any] = {}
    for column in table.columns:
        if column.primary_key or column.name == "organization_id" or column.nullable:
            continue
        if column.default is not None or column.server_default is not None:
            continue
        foreign_keys = list(column.foreign_keys)
        if foreign_keys:
            target = foreign_keys[0].column.table.name
            values[column.name] = user_id if target == "users" else ids[target]
            continue
        values[column.name] = _VALUE_OVERRIDES.get(
            (table.name, column.name), _generic_value(column)
        )

    if table.name == "notes":
        # ck_notes_exactly_one_parent: a note may name only one parent record.
        values.pop("company_id", None)
        values.pop("lead_id", None)
        values["contact_id"] = ids["contacts"]
    return values


async def _create_as_other_tenant(
    table_name: str, org_a: int, org_b: int, user_a: int
) -> tuple[int, int, bool]:
    """Create one row in A, then read it back as B and as A.

    Returns ``(rows_visible_to_b, rows_visible_to_a, readable_by_b)``.
    """
    model = _BY_TABLE[table_name]
    url, connect_args = build_connect_args(TEST_DATABASE_URL)
    engine = create_async_engine(url, connect_args=connect_args, poolclass=sa.pool.NullPool)
    factory = async_sessionmaker(engine, expire_on_commit=False)
    try:
        ids: dict[str, int] = {}
        with tenancy.organization_scope(org_a):
            async with factory() as session:
                row_id = 0
                for dependency in _dependencies(model):
                    obj = dependency(**_row_values(dependency, ids, user_a))
                    session.add(obj)
                    await session.flush()
                    ids[dependency.__table__.name] = obj.id
                    if dependency is model:
                        row_id = obj.id
                await session.commit()

        with tenancy.organization_scope(org_b):
            async with factory() as session:
                visible_to_b = await session.scalar(select(func.count()).select_from(model))
                readable_by_b = await session.get(model, row_id) is not None

        with tenancy.organization_scope(org_a):
            async with factory() as session:
                visible_to_a = await session.scalar(select(func.count()).select_from(model))
        return int(visible_to_b), int(visible_to_a), readable_by_b
    finally:
        await engine.dispose()


def _run(coroutine):
    import asyncio

    return asyncio.run(coroutine)


@pytest.mark.parametrize("model", TENANT_MODELS, ids=lambda m: m.__table__.name)
def test_a_tenant_sees_only_its_own_rows(client, model):
    _, org_a = _signup_and_identify(client, "Tenant A")
    user_a = run_sql(
        "SELECT id FROM users WHERE organization_id = :org ORDER BY id LIMIT 1", {"org": org_a}
    )[0]["id"]
    _, org_b = _signup_and_identify(client, "Tenant B")

    visible_to_b, visible_to_a, readable_by_b = _run(
        _create_as_other_tenant(model.__table__.name, org_a, org_b, user_a)
    )

    assert visible_to_a == 1, "the creating tenant must see its own row (stamped with its org)"
    assert visible_to_b == 0, f"{model.__table__.name}: tenant B can count tenant A's rows"
    assert readable_by_b is False, f"{model.__table__.name}: tenant B can read tenant A's row by id"


def test_bulk_update_and_delete_stay_inside_the_tenant(client):
    """The merge endpoints use ORM UPDATE, which must be filtered too."""
    from nexus.database import Contact

    _, org_a = _signup_and_identify(client, "Tenant A")
    contact_id = run_sql(
        "INSERT INTO contacts (first_name, organization_id) VALUES ('Ada', :org) RETURNING id",
        {"org": org_a},
    )[0]["id"]
    _, org_b = _signup_and_identify(client, "Tenant B")

    url, connect_args = build_connect_args(TEST_DATABASE_URL)
    engine = create_async_engine(url, connect_args=connect_args, poolclass=sa.pool.NullPool)
    factory = async_sessionmaker(engine, expire_on_commit=False)

    async def attempt() -> None:
        with tenancy.organization_scope(org_b):
            async with factory() as session:
                await session.execute(
                    sa.update(Contact).where(Contact.id == contact_id).values(job_title="Hijacked")
                )
                await session.execute(sa.delete(Contact).where(Contact.id == contact_id))
                await session.commit()

    try:
        _run(attempt())
    finally:
        _run(engine.dispose())

    row = run_sql("SELECT job_title FROM contacts WHERE id = :id", {"id": contact_id})[0]
    assert row["job_title"] != "Hijacked"
    assert run_sql("SELECT 1 AS present FROM contacts WHERE id = :id", {"id": contact_id})


def test_every_snapshot_table_is_scoped_or_documented():
    """A new table that holds company data may not arrive unscoped."""
    rows = run_sql(
        "SELECT table_name FROM information_schema.columns "
        "WHERE table_schema = 'public' AND column_name = 'organization_id'"
    )
    scoped = {row["table_name"] for row in rows}
    missing = sorted(
        table for table in SNAPSHOT_TABLES if table not in GLOBAL_TABLES and table not in scoped
    )
    assert missing == [], f"tenant tables without organization_id: {missing}"
