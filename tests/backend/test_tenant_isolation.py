"""One shared app, rows isolated per company.

These tests sign in as two different accounts on the same API and prove that the
second cannot read, export or delete the first one's records.
"""

from __future__ import annotations

from .conftest import unique


def _signup(client, label: str) -> str:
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
    return token


def _items(payload):
    return payload["items"] if isinstance(payload, dict) and "items" in payload else payload


def test_a_second_account_cannot_see_or_touch_another_tenants_rows(client):
    _signup(client, "Tenant A")
    created = client.post(
        "/api/v1/contacts",
        json={"first_name": "Ada", "last_name": "Lovelace", "email": f"{unique('ada')}@example.com"},
    )
    assert created.status_code == 201, created.text
    contact_id = created.json()["id"]
    tenant_a_cookies = list(client.cookies.items())

    # A second company signs up on the same app.
    _signup(client, "Tenant B")
    listed = client.get("/api/v1/contacts", params={"page_size": 200})
    assert listed.status_code == 200, listed.text
    assert contact_id not in [row["id"] for row in _items(listed.json())]

    assert client.get(f"/api/v1/contacts/{contact_id}").status_code == 404
    assert client.patch(f"/api/v1/contacts/{contact_id}", json={"job_title": "Hijacked"}).status_code == 404
    assert client.delete(f"/api/v1/contacts/{contact_id}").status_code == 404
    # Export is permission-gated (rep accounts are refused); when it is allowed
    # it must still only contain this tenant's rows.
    export = client.get("/api/v1/contacts/export")
    assert export.status_code in (200, 403)
    if export.status_code == 200:
        assert "ada" not in export.text.lower()

    # The owner's row is untouched and still readable.
    client.cookies.clear()
    for cookie_name, cookie_value in tenant_a_cookies:
        client.cookies.set(cookie_name, cookie_value)
    survived = client.get(f"/api/v1/contacts/{contact_id}")
    assert survived.status_code == 200, survived.text
    assert survived.json()["job_title"] != "Hijacked"


def test_rows_are_stamped_with_the_creating_tenants_organization(client):
    _signup(client, "Tenant A")
    created = client.post("/api/v1/contacts", json={"first_name": "Grace", "email": f"{unique('g')}@example.com"})
    assert created.status_code == 201, created.text

    from .conftest import run_sql

    row = run_sql(
        "SELECT c.organization_id, u.organization_id AS owner_org FROM contacts c "
        "JOIN users u ON u.id = c.created_by_id WHERE c.id = :id",
        {"id": created.json()["id"]},
    )[0]
    assert row["organization_id"] is not None
    assert row["organization_id"] == row["owner_org"]
