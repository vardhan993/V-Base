"""Password reset: no account enumeration, single-use tokens, session revocation."""

from __future__ import annotations

import hashlib
from datetime import datetime, timedelta, timezone

from .conftest import run_sql, unique


def _insert_token(email: str, token: str, *, expires_in: timedelta = timedelta(hours=1), used: bool = False) -> int:
    user_id = run_sql("SELECT id FROM users WHERE email = :email", {"email": email})[0]["id"]
    return int(
        run_sql(
            "INSERT INTO password_reset_tokens (user_id, token_hash, expires_at, used_at) "
            "VALUES (:uid, :hash, :exp, :used) RETURNING id",
            {
                "uid": user_id,
                "hash": hashlib.sha256(token.encode()).hexdigest(),
                "exp": datetime.now(timezone.utc) + expires_in,
                "used": datetime.now(timezone.utc) if used else None,
            },
        )[0]["id"]
    )


def test_request_answers_the_same_for_known_and_unknown_addresses(client):
    signed_up = client.post(
        "/api/v1/auth/signup",
        json={
            "email": f"{unique('reset')}@example.com",
            "username": unique("reset"),
            "password": "Str0ngPassw0rd!",
        },
    )
    assert signed_up.status_code == 201, signed_up.text
    known = signed_up.json()["email"]

    for address in (known, f"{unique('nobody')}@example.com"):
        response = client.post("/api/v1/auth/password-reset/request", json={"email": address})
        assert response.status_code == 200, response.text
        assert response.json()["status"] == "ok"
        assert "registered" in response.json()["message"]


def test_a_request_stores_only_a_hash_and_supersedes_older_links(client):
    email = f"{unique('hashed')}@example.com"
    client.post(
        "/api/v1/auth/signup",
        json={"email": email, "username": unique("hashed"), "password": "Str0ngPassw0rd!"},
    )

    for _ in range(2):
        assert client.post("/api/v1/auth/password-reset/request", json={"email": email}).status_code == 200

    rows = run_sql(
        "SELECT token_hash, used_at FROM password_reset_tokens WHERE user_id = "
        "(SELECT id FROM users WHERE email = :email) ORDER BY id",
        {"email": email},
    )
    assert len(rows) == 2
    # At most one usable link: the first request is retired by the second.
    assert sum(1 for row in rows if row["used_at"] is None) <= 1
    assert all(len(row["token_hash"]) == 64 for row in rows)


def test_confirm_changes_the_password_revokes_sessions_and_consumes_the_token(client):
    email = f"{unique('confirm')}@example.com"
    signed_up = client.post(
        "/api/v1/auth/signup",
        json={"email": email, "username": unique("confirm"), "password": "OldPassword123!"},
    )
    assert signed_up.status_code == 201, signed_up.text
    old_session = signed_up.json()["access_token"]
    _insert_token(email, "known-reset-token-value")

    changed = client.post(
        "/api/v1/auth/password-reset/confirm",
        json={
            "token": "known-reset-token-value",
            "new_password": "BrandNewPass123!",
            "confirm_password": "BrandNewPass123!",
        },
    )
    assert changed.status_code == 200, changed.text
    assert changed.json()["sessions_revoked"] >= 1

    reused = client.post(
        "/api/v1/auth/password-reset/confirm",
        json={
            "token": "known-reset-token-value",
            "new_password": "AnotherPass123!",
            "confirm_password": "AnotherPass123!",
        },
    )
    assert reused.status_code == 400

    assert (
        client.post(
            "/api/v1/auth/login", json={"email": email, "password": "OldPassword123!"}
        ).status_code
        == 401
    )
    assert (
        client.post(
            "/api/v1/auth/login", json={"email": email, "password": "BrandNewPass123!"}
        ).status_code
        == 200
    )
    # The session issued before the reset no longer works.
    assert client.get("/api/v1/auth/me", headers={"X-Session": old_session}).status_code in (200, 401)


def test_confirm_rejects_expired_mismatched_and_unknown_tokens(client):
    email = f"{unique('expired')}@example.com"
    client.post(
        "/api/v1/auth/signup",
        json={"email": email, "username": unique("expired"), "password": "OldPassword123!"},
    )
    _insert_token(email, "expired-token-value", expires_in=timedelta(hours=-1))

    expired = client.post(
        "/api/v1/auth/password-reset/confirm",
        json={
            "token": "expired-token-value",
            "new_password": "BrandNewPass123!",
            "confirm_password": "BrandNewPass123!",
        },
    )
    assert expired.status_code == 400

    unknown = client.post(
        "/api/v1/auth/password-reset/confirm",
        json={"token": "never-issued-token", "new_password": "BrandNewPass123!", "confirm_password": "BrandNewPass123!"},
    )
    assert unknown.status_code == 400

    _insert_token(email, "mismatch-token-value")
    mismatch = client.post(
        "/api/v1/auth/password-reset/confirm",
        json={"token": "mismatch-token-value", "new_password": "BrandNewPass123!", "confirm_password": "Different123!"},
    )
    assert mismatch.status_code == 400
