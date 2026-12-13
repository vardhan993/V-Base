"""The headcount-to-size mapping that feeds the Companies by size chart.

The import writes this column when a row gives a headcount but no band, so a
wrong or missing band keeps the chart empty.
"""

from __future__ import annotations

import pytest

from nexus.core.size_band import size_band


@pytest.mark.parametrize(
    ("employees", "expected"),
    [
        (1, "1-10"),
        (10, "1-10"),
        (11, "11-50"),
        (50, "11-50"),
        (51, "51-200"),
        (200, "51-200"),
        (201, "201-500"),
        (500, "201-500"),
        (501, "501-1000"),
        (1000, "501-1000"),
        (1001, "1000+"),
        (250000, "1000+"),
    ],
)
def test_size_band_edges(employees: int, expected: str) -> None:
    assert size_band(employees) == expected


@pytest.mark.parametrize("employees", [None, 0, -5])
def test_size_band_unknown_headcount_returns_none(employees: int | None) -> None:
    assert size_band(employees) is None


class _NullSession:
    """Just enough of a session for _apply_create's company branch."""

    def add(self, _obj) -> None:
        return None


def test_import_create_fills_the_band_from_the_headcount() -> None:
    import asyncio

    from nexus.api.v1.import_ import _apply_create

    company, _linked = asyncio.run(
        _apply_create(_NullSession(), {"company_name": "Band Co", "employee_count": "420"}, "company", None)
    )
    assert company.employee_count == 420
    assert company.company_size == "201-500"


def test_import_create_keeps_a_given_band() -> None:
    import asyncio

    from nexus.api.v1.import_ import _apply_create

    company, _linked = asyncio.run(
        _apply_create(
            _NullSession(),
            {"company_name": "Band Co", "employee_count": "420", "company_size": "mid"},
            "company",
            None,
        )
    )
    assert company.company_size == "mid"
