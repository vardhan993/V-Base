"""Statement shapes that must not slip past the tenant filter.

``_scope_statement`` filters by the models a statement mentions. A statement that
mentions a table in a way the ORM does not report as a model — a bare count with
``select_from``, a join, or a bulk delete built on ``Model.__table__`` — is the
place where a missing filter would let one tenant see or delete another's rows.

Each test below fails if the filter is missing: the same statement run as the
other tenant must still return nothing and change nothing.
"""

from __future__ import annotations

import asyncio
from typing import Any

import sqlalchemy as sa
from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from nexus.core import tenancy
from nexus.core.db import build_connect_args
from nexus.database import Company, Contact

from .conftest import TEST_DATABASE_URL, run_sql, unique


def _signup(client, label: str) -> int:
    """Create an account; return its organization id."""
    token = unique("shape")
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
        "SELECT organization_id FROM users WHERE email = :email", {"email": f"{token}@example.com"}
    )[0]
    assert row["organization_id"] is not None
    return row["organization_id"]


def _seed(org: int) -> tuple[int, int]:
    """Create one company and one contact for ``org`` with raw SQL."""
    company_id = run_sql(
        "INSERT INTO companies (name, organization_id) VALUES (:name, :org) RETURNING id",
        {"name": unique("Shape Co-"), "org": org},
    )[0]["id"]
    contact_id = run_sql(
        "INSERT INTO contacts (first_name, company_id, organization_id) "
        "VALUES ('Ada', :company, :org) RETURNING id",
        {"company": company_id, "org": org},
    )[0]["id"]
    return company_id, contact_id


def _run(org: int, statement: Any) -> list[Any]:
    """Run one statement under ``org`` on its own engine; return the first column."""

    async def go() -> list[Any]:
        url, connect_args = build_connect_args(TEST_DATABASE_URL)
        engine = create_async_engine(url, connect_args=connect_args, poolclass=sa.pool.NullPool)
        factory = async_sessionmaker(engine, expire_on_commit=False)
        try:
            with tenancy.organization_scope(org):
                async with factory() as session:
                    result = await session.execute(statement)
                    await session.commit()
                    if not statement.is_select:
                        return []
                    return list(result.scalars().all())
        finally:
            await engine.dispose()

    return asyncio.run(go())


def test_count_with_select_from_is_filtered(client):
    """A count whose FROM is supplied by ``select_from`` still gets the filter."""
    org_a = _signup(client, "Shape A")
    company_id, _ = _seed(org_a)
    org_b = _signup(client, "Shape B")

    assert _run(org_a, select(func.count()).select_from(Company)) == [1]
    assert _run(org_b, select(func.count()).select_from(Company)) == [0]

    # The same count built on the table object, not the mapped class.
    assert _run(org_a, select(func.count()).select_from(Company.__table__)) == [1]
    assert _run(org_b, select(func.count()).select_from(Company.__table__)) == [0]
    assert run_sql("SELECT 1 AS present FROM companies WHERE id = :id", {"id": company_id})


def test_join_is_filtered(client):
    """A join between two tenant tables returns only the bound tenant's rows."""
    org_a = _signup(client, "Shape A")
    _, contact_id = _seed(org_a)
    org_b = _signup(client, "Shape B")

    orm_join = (
        select(Contact.id)
        .select_from(Contact)
        .join(Company, Contact.company_id == Company.id)
        .order_by(Contact.id)
    )
    assert _run(org_a, orm_join) == [contact_id]
    assert _run(org_b, orm_join) == []

    table_join = (
        select(Contact.__table__.c.id)
        .select_from(Contact.__table__)
        .join(Company.__table__, Contact.__table__.c.company_id == Company.__table__.c.id)
        .order_by(Contact.__table__.c.id)
    )
    assert _run(org_a, table_join) == [contact_id]
    assert _run(org_b, table_join) == []


def test_bulk_delete_on_table_is_filtered(client):
    """A core DELETE on ``Model.__table__`` may not cross the tenant boundary."""
    org_a = _signup(client, "Shape A")
    company_id, contact_id = _seed(org_a)
    org_b = _signup(client, "Shape B")

    # Tenant B deletes from both tables with no WHERE clause of its own.
    _run(org_b, delete(Contact.__table__))
    _run(org_b, delete(Company.__table__))
    assert run_sql("SELECT 1 AS present FROM companies WHERE id = :id", {"id": company_id})
    assert run_sql("SELECT 1 AS present FROM contacts WHERE id = :id", {"id": contact_id})

    # The same shape as the owner does delete its own rows, so the test above
    # is not passing because the statement does nothing.
    _run(org_a, delete(Contact.__table__))
    assert run_sql("SELECT 1 AS present FROM contacts WHERE id = :id", {"id": contact_id}) == []
