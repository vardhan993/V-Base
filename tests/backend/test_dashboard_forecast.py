"""The CRM dashboard endpoint behind the home page's deal forecast.

Regression guard: ``/crm/dashboard`` used to 500 for any user who had viewed a
record, because a single-entity select was iterated as SQLAlchemy Rows and the
code read attributes off the Row instead of the model. The unit suite never
noticed because it never created a recent view.
"""

from __future__ import annotations

from .conftest import run_sql, unique


def _promote(email: str) -> None:
    run_sql(
        "UPDATE users SET is_superuser = true, role = 'admin' WHERE email = :email",
        {"email": email},
    )


def test_dashboard_survives_recent_views(signed_up):
    client, user = signed_up
    _promote(user["email"])

    contact = client.post(
        "/api/v1/contacts",
        json={"first_name": "Viewer", "last_name": unique("V")},
    ).json()

    recorded = client.post(
        "/api/v1/crm/recent-views",
        json={"entity_type": "contact", "entity_id": contact["id"], "label": "Viewed contact"},
    )
    assert recorded.status_code == 200, recorded.text

    dashboard = client.get("/api/v1/crm/dashboard")
    assert dashboard.status_code == 200, dashboard.text
    body = dashboard.json()
    assert body["recent_views"][0]["label"] == "Viewed contact"

    listing = client.get("/api/v1/crm/recent-views")
    assert listing.status_code == 200, listing.text
    assert listing.json()["items"][0]["entity_id"] == contact["id"]


def test_dashboard_exposes_pipeline_and_forecast_figures(signed_up):
    client, user = signed_up
    _promote(user["email"])

    dashboard = client.get("/api/v1/crm/dashboard")
    assert dashboard.status_code == 200, dashboard.text
    pipeline = dashboard.json()["pipeline"]
    for key in ("open_count", "pipeline_value", "weighted_forecast", "won_value", "average_deal_size"):
        assert key in pipeline
        assert isinstance(pipeline[key], (int, float))
    # A weighted forecast can never exceed the pipeline it is derived from.
    assert pipeline["weighted_forecast"] <= pipeline["pipeline_value"]
