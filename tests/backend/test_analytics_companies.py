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
    assert body["total_companies"] == 7
    assert body["unset_count"] == 2
    assert body["industry_count"] == 2

    top = [(row["industry"], row["count"]) for row in body["industries"]]
    assert top == [("music", 3), ("Movies & Film", 2)]

    # What the bars show plus the note always equals the whole active base.
    assert sum(row["count"] for row in body["industries"]) + body["unset_count"] == body["total_companies"]


def test_industry_count_is_not_capped_at_the_chart_limit(auth_client):
    for index in range(22):
        _add_company(f"Sector {index:02d}")

    response = auth_client.get("/api/v1/analytics/companies-by-industry")
    assert response.status_code == 200, response.text
    body = response.json()

    # The chart receives at most 20 groups, but the tile must count all 22.
    assert len(body["industries"]) == 20
    assert body["industry_count"] == 22
    assert body["unset_count"] == 0
    assert body["total_companies"] == 22
