"""Currency is never added across currencies.

A pipeline total that mixes rupees and dollars is not a number anyone can act
on, so the dashboard and the reports report each currency separately.
"""

from __future__ import annotations

from .conftest import unique


def _deal(auth_client, amount: float, currency: str, probability: int = 50):
    response = auth_client.post(
        "/api/v1/opportunities",
        json={
            "name": unique("deal"),
            "amount": amount,
            "currency": currency,
            "probability": probability,
        },
    )
    assert response.status_code == 201, response.text
    return response.json()


def test_dashboard_keeps_currencies_apart(auth_client):
    _deal(auth_client, 1000, "INR")
    _deal(auth_client, 500, "USD")

    pipeline = auth_client.get("/api/v1/crm/dashboard").json()["pipeline"]

    assert pipeline["mixed_currencies"] is True
    assert set(pipeline["currencies"]) == {"INR", "USD"}
    # The headline is the largest currency, not the sum of both.
    assert pipeline["currency"] == "INR"
    assert pipeline["pipeline_value"] == 1000.0

    by_currency = {row["currency"]: row for row in pipeline["pipeline_by_currency"]}
    assert by_currency["INR"]["pipeline_value"] == 1000.0
    assert by_currency["USD"]["pipeline_value"] == 500.0
    assert by_currency["USD"]["weighted_forecast"] == 250.0


def test_reports_keep_currencies_apart(auth_client):
    _deal(auth_client, 1000, "INR")
    _deal(auth_client, 500, "USD")

    report = auth_client.get("/api/v1/crm/reports").json()

    assert report["won_lost"]["mixed_currencies"] is True
    assert report["won_lost"]["currency"] == "INR"
    currencies = {row["currency"] for row in report["won_lost"]["by_currency"]}
    assert currencies == {"INR", "USD"}
    # One row per stage *and* currency, so no stage total mixes units.
    stage_currencies = {row["currency"] for row in report["pipeline_by_stage"]}
    assert "USD" in stage_currencies
    assert all(row["value"] <= 1000 for row in report["pipeline_by_stage"] if row["currency"] == "INR")
