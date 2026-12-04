"""Export auditing.

Downloading contacts is the most consequential action in a CRM: it takes
personal data out of the workspace's control. These tests pin what the audit
trail must record — who exported, how many records, in which format, from which
IP — and that a download stays uncacheable.
"""

from __future__ import annotations

from .conftest import run_sql, unique


def _promote(email: str) -> None:
    run_sql(
        "UPDATE users SET is_superuser = true, role = 'admin' WHERE email = :email",
        {"email": email},
    )


def _contact(client) -> dict:
    response = client.post(
        "/api/v1/contacts",
        json={
            "first_name": "Audit",
            "last_name": unique("C"),
            "email": f"{unique('e')}@example.com",
        },
    )
    assert response.status_code in (200, 201), response.text
    return response.json()


def _company(client) -> dict:
    response = client.post("/api/v1/companies", json={"name": unique("Audit Co")})
    assert response.status_code in (200, 201), response.text
    return response.json()


def test_audit_is_empty_before_any_export(signed_up):
    client, user = signed_up
    _promote(user["email"])

    response = client.get("/api/v1/exports/audit")
    assert response.status_code == 200, response.text
    assert response.json() == []


def test_contact_export_is_recorded_and_uncached(signed_up):
    client, user = signed_up
    _promote(user["email"])
    contact = _contact(client)

    export = client.get(f"/api/v1/exports/contacts?ids={contact['id']}")
    assert export.status_code == 200, export.text
    assert export.headers["cache-control"] == "no-store"

    audit = client.get("/api/v1/exports/audit")
    assert audit.status_code == 200, audit.text
    rows = audit.json()
    assert len(rows) == 1
    entry = rows[0]
    assert entry["action"] == "export.contacts"
    assert entry["metadata"]["rows"] == 1
    assert entry["metadata"]["format"] == "csv"
    assert entry["metadata"]["kind"] == "contacts"
    # The request context is captured, so an admin can trace the download.
    assert entry["ip_address"]
    assert entry["created_at"]


def test_company_export_is_recorded(signed_up):
    client, user = signed_up
    _promote(user["email"])
    company = _company(client)

    export = client.get(f"/api/v1/exports/companies?ids={company['id']}&format=xlsx")
    assert export.status_code == 200, export.text

    rows = client.get("/api/v1/exports/audit").json()
    assert [row["action"] for row in rows] == ["export.companies"]
    assert rows[0]["metadata"]["format"] == "xlsx"


def test_vcard_export_is_recorded(signed_up):
    client, user = signed_up
    _promote(user["email"])
    contact = _contact(client)

    card = client.get(f"/api/v1/contacts/{contact['id']}/vcard")
    assert card.status_code == 200, card.text
    assert card.headers["cache-control"] == "no-store"

    rows = client.get("/api/v1/exports/audit").json()
    assert rows[0]["action"] == "export.contact_vcard"
    assert rows[0]["metadata"]["entity_id"] == contact["id"]


def test_export_audit_requires_authentication(anonymous_client):
    assert anonymous_client.get("/api/v1/exports/audit").status_code == 401
