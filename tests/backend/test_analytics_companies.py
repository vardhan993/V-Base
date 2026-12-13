"""The companies-by-industry answer must add up.

The dashboard tile prints ``industry_count`` and the card prints
``unset_count`` of ``total_companies``, so a wrong total is visible to users as
a false picture of the base. These tests pin the three numbers, and pin the
fact that the count is a real distinct count and not the length of the top-20
list the chart draws.
"""

from __future__ import annotations

from .conftest import run_sql, unique


def _org() -> int:
    """The signed-in test account's organization (raw SQL bypasses the ORM)."""
    return int(
        run_sql(
            "SELECT organization_id FROM users WHERE organization_id IS NOT NULL ORDER BY id DESC LIMIT 1"
        )[0]["organization_id"]
    )


def _add_company(industry: str | None, *, archived: bool = False) -> None:
    run_sql(
        "INSERT INTO companies (name, industry, is_archived, organization_id) "
        "VALUES (:name, :industry, :archived, :org)",
        {
            "name": unique("Industry Co"),
            "industry": industry,
            "archived": archived,
            "org": _org(),
        },
    )


def test_companies_by_industry_totals_add_up(auth_client):
    for _ in range(3):
        _add_company("music")
    for _ in range(2):
        _add_company("Movies & Film")
    _add_company(None)
    _add_company("")
    # Archived rows are out of every number: total, groups and the unset count.
    _add_company("music", archived=True)

    response = auth_client.get("/api/v1/analytics/companies-by-industry")
    assert response.status_code == 200, response.text
    body = response.json()

    # 7 active rows (3 + 2 + one NULL + one empty); the archived row is out.
    assert body["total"] == 7
    assert body["unset"] == 2
    assert body["distinct"] == 2

    top = [(row["industry"], row["count"]) for row in body["items"]]
    assert top == [("music", 3), ("Movies & Film", 2)]

    # What the bars show plus the note always equals the whole active base.
    assert sum(row["count"] for row in body["items"]) + body["unset"] == body["total"]


def _add_contact(department: str | None, *, archived: bool = False) -> None:
    run_sql(
        "INSERT INTO contacts (first_name, last_name, department, is_archived, organization_id) "
        "VALUES (:first, :last, :department, :archived, :org)",
        {
            "first": unique("Dept"),
            "last": "Contact",
            "department": department,
            "archived": archived,
            "org": _org(),
        },
    )


def test_contacts_by_department_uses_the_same_totals(auth_client):
    """The contact charts share the industry totals, so they need the same guard."""
    for _ in range(2):
        _add_contact("Sales")
    _add_contact(None)
    _add_contact("Sales", archived=True)

    response = auth_client.get("/api/v1/analytics/contacts-by-department")
    assert response.status_code == 200, response.text
    body = response.json()

    assert body["total"] == 3
    assert body["unset"] == 1
    assert body["distinct"] == 1
    assert [(row["department"], row["count"]) for row in body["items"]] == [("Sales", 2)]


def test_industry_count_is_not_capped_at_the_chart_limit(auth_client):
    for index in range(22):
        _add_company(f"Sector {index:02d}")

    response = auth_client.get("/api/v1/analytics/companies-by-industry")
    assert response.status_code == 200, response.text
    body = response.json()

    # The chart receives at most 20 groups, but the tile must count all 22.
    assert len(body["items"]) == 20
    assert body["distinct"] == 22
    assert body["unset"] == 0
    assert body["total"] == 22
