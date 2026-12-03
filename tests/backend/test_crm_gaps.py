"""Tests for the finishing pieces: deal import, export permissions, search.

The import test exercises the real multipart upload path against PostgreSQL,
including a row that must be rejected rather than silently dropped.
"""

from __future__ import annotations

from .conftest import unique


def current_email(client) -> str:
    return client.get("/api/v1/auth/me").json()["email"]


def promote_to_superuser(email: str) -> None:
    from .conftest import run_sql

    run_sql(
        "UPDATE users SET is_superuser = true, role = 'admin' WHERE email = :email",
        {"email": email},
    )


def _account(client, name: str) -> int:
    response = client.post("/api/v1/companies", json={"name": name})
    assert response.status_code in (200, 201), response.text
    return response.json()["id"]


def test_opportunity_import_previews_then_commits_and_rejects_bad_rows(auth_client):
    promote_to_superuser(current_email(auth_client))
    account_name = unique("Import Account")
    _account(auth_client, account_name)
    pipeline = auth_client.get("/api/v1/pipelines").json()["items"][0]

    csv_body = (
        "name,account,stage,amount,currency,probability,expected_close_date\n"
        f"Imported renewal,{account_name},Qualified,250000,INR,45,2027-01-15\n"
        "Ghost deal,No Such Account,Qualified,1000,INR,,2027-02-01\n"
        "Bad money," + account_name + ",Qualified,not-a-number,INR,,2027-03-01\n"
    )
    files = {"file": ("deals.csv", csv_body, "text/csv")}

    preview = auth_client.post(
        "/api/v1/import/opportunities",
        files=files,
        data={"dry_run": "true"},
    )
    assert preview.status_code == 200, preview.text
    body = preview.json()
    assert body["dry_run"] is True
    assert body["rows_total"] == 3
    assert body["valid"] == 1
    assert body["invalid"] == 2
    assert body["created"] == 0
    reasons = {item["row"]: item["reason"] for item in body["items"] if item["status"] == "invalid"}
    assert "does not exist" in reasons[3]
    assert "not a number" in reasons[4]
    assert auth_client.get("/api/v1/opportunities").json()["items"] == []

    commit = auth_client.post(
        "/api/v1/import/opportunities",
        files={"file": ("deals.csv", csv_body, "text/csv")},
        data={"dry_run": "false", "pipeline_id": str(pipeline["id"])},
    )
    assert commit.status_code == 200, commit.text
    committed = commit.json()
    assert committed["created"] == 1
    assert committed["invalid"] == 2

    deals = auth_client.get("/api/v1/opportunities").json()["items"]
    imported = next(deal for deal in deals if deal["name"] == "Imported renewal")
    assert imported["amount"] == 250000
    assert imported["probability"] == 45
    assert imported["account_name"] == account_name
    assert imported["stage_name"] == "Qualified"


def test_opportunity_import_requires_a_name_column(auth_client):
    promote_to_superuser(current_email(auth_client))
    csv_body = "account,amount\nAcme,1000\n"
    response = auth_client.post(
        "/api/v1/import/opportunities",
        files={"file": ("deals.csv", csv_body, "text/csv")},
        data={"dry_run": "true"},
    )
    assert response.status_code == 400
    assert "deal name column" in response.json()["detail"]


def test_exports_are_denied_to_representatives(auth_client):
    # A fresh signup is a rep, who holds import but not export.
    response = auth_client.get("/api/v1/leads/export")
    assert response.status_code == 403
    assert "export_records" in response.json()["detail"]

    promote_to_superuser(current_email(auth_client))
    allowed = auth_client.get("/api/v1/leads/export")
    assert allowed.status_code == 200
    assert "rows" in allowed.json()

    report_export = auth_client.get("/api/v1/crm/reports/export", params={"report": "lead_sources"})
    assert report_export.status_code == 200
    assert report_export.headers["content-type"].startswith("text/csv")


def test_advanced_search_returns_real_records_across_entities(auth_client):
    promote_to_superuser(current_email(auth_client))
    token = unique("Zephyr")
    account = _account(auth_client, f"{token} Holdings")
    contact = auth_client.post(
        "/api/v1/contacts",
        json={"full_name": f"{token} Person", "email": f"{token.lower()}@example.com"},
    )
    assert contact.status_code in (200, 201), contact.text
    deal = auth_client.post(
        "/api/v1/opportunities",
        json={"name": f"{token} expansion", "amount": 50000, "account_id": account},
    )
    assert deal.status_code == 201, deal.text

    results = auth_client.get("/api/v1/crm/search", params={"q": token}).json()
    assert results["total"] >= 3
    assert results["results"]["company"][0]["id"] == account
    assert any(item["id"] == deal.json()["id"] for item in results["results"]["opportunity"])

    only_deals = auth_client.get(
        "/api/v1/crm/search", params={"q": token, "entities": "opportunity"}
    ).json()
    assert set(only_deals["results"]) == {"opportunity"}
