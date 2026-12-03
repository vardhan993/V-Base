"""End-to-end tests for the enterprise CRM surface.

Runs against real PostgreSQL and the real migration chain (the shared conftest
drops the schema and upgrades to head), so these tests also prove the new
migrations apply cleanly on top of the original V-Base schema.

Coverage: pipelines and guarded stage moves, deal close rules, activity views
and recurrence, quote arithmetic and printing, automation execution and
dedupe, dashboard/report figures from real rows, live segments, the unified
timeline, accounts, and role enforcement (including owner scoping).
"""

from __future__ import annotations

from .conftest import run_sql, unique


def promote_to_superuser(email: str) -> None:
    run_sql(
        "UPDATE users SET is_superuser = true, role = 'admin' WHERE email = :email",
        {"email": email},
    )


def current_email(client) -> str:
    return client.get("/api/v1/auth/me").json()["email"]


def _pipeline(client, name: str, stages: list[dict]):
    response = client.post("/api/v1/pipelines", json={"name": name, "stages": stages})
    assert response.status_code == 201, response.text
    return response.json()["id"]


def _opportunity(client, **overrides):
    payload = {"name": unique("Deal"), "amount": 100000, "currency": "INR", **overrides}
    response = client.post("/api/v1/opportunities", json=payload)
    assert response.status_code == 201, response.text
    return response.json()


# ---------------------------------------------------------------------------
# Pipelines and deals
# ---------------------------------------------------------------------------


def test_default_pipeline_is_seeded_with_eight_stages(auth_client):
    body = auth_client.get("/api/v1/pipelines").json()
    assert body["items"], "migration must seed a default pipeline"
    default = next(p for p in body["items"] if p["is_default"])
    names = [s["name"] for s in default["stages"]]
    assert names[0] == "New Opportunity"
    assert names[-2:] == ["Won", "Lost"]
    assert default["stages"][-2]["is_won"] is True
    assert default["stages"][-1]["is_lost"] is True


def test_opportunity_defaults_to_first_stage_and_computes_weighted_value(auth_client):
    body = _opportunity(auth_client, amount=250000)
    assert body["stage_name"] == "New Opportunity"
    assert body["status"] == "open"
    assert body["weighted_value"] == 25000.0  # 10% stage probability
    assert body["pipeline_id"]


def test_stage_required_fields_block_the_move_until_satisfied(auth_client):
    promote_to_superuser(current_email(auth_client))
    pipeline_id = _pipeline(
        auth_client,
        unique("Enterprise"),
        [
            {"name": "Intake", "probability": 10},
            {"name": "Qualified", "probability": 50, "required_fields": ["amount"]},
            {"name": "Won", "probability": 100, "is_won": True},
        ],
    )
    deal = _opportunity(auth_client, pipeline_id=pipeline_id, amount=0)
    stages = auth_client.get("/api/v1/pipelines").json()["items"]
    pipeline = next(p for p in stages if p["id"] == pipeline_id)
    qualified = next(s for s in pipeline["stages"] if s["name"] == "Qualified")

    blocked = auth_client.post(
        f"/api/v1/opportunities/{deal['id']}/stage", json={"stage_id": qualified["id"]}
    )
    assert blocked.status_code == 422
    assert "amount" in blocked.text

    assert auth_client.patch(f"/api/v1/opportunities/{deal['id']}", json={"amount": 50000}).status_code == 200
    moved = auth_client.post(
        f"/api/v1/opportunities/{deal['id']}/stage", json={"stage_id": qualified["id"]}
    )
    assert moved.status_code == 200, moved.text
    assert moved.json()["stage_name"] == "Qualified"
    assert moved.json()["probability"] == 50


def test_foreign_stage_is_rejected(auth_client):
    promote_to_superuser(current_email(auth_client))
    other = _pipeline(auth_client, unique("Other"), [{"name": "One"}])
    stages = next(p for p in auth_client.get("/api/v1/pipelines").json()["items"] if p["id"] == other)
    deal = _opportunity(auth_client)
    response = auth_client.post(
        f"/api/v1/opportunities/{deal['id']}/stage", json={"stage_id": stages["stages"][0]["id"]}
    )
    assert response.status_code == 400


def test_losing_a_deal_requires_a_reason_and_sets_closed_at(auth_client):
    deal = _opportunity(auth_client)
    missing = auth_client.post(f"/api/v1/opportunities/{deal['id']}/close", json={"status": "lost"})
    assert missing.status_code == 422

    closed = auth_client.post(
        f"/api/v1/opportunities/{deal['id']}/close",
        json={"status": "lost", "loss_reason": "Budget withdrawn"},
    )
    assert closed.status_code == 200, closed.text
    body = closed.json()
    assert body["status"] == "lost"
    assert body["loss_reason"] == "Budget withdrawn"
    assert body["closed_at"] is not None

    editing = auth_client.patch(f"/api/v1/opportunities/{deal['id']}", json={"amount": 10})
    assert editing.status_code == 409


def test_representative_cannot_delete_a_deal(auth_client):
    deal = _opportunity(auth_client)
    assert auth_client.delete(f"/api/v1/opportunities/{deal['id']}").status_code == 403


def test_representative_cannot_manage_pipelines(auth_client):
    response = auth_client.post("/api/v1/pipelines", json={"name": unique("Nope"), "stages": [{"name": "A"}]})
    assert response.status_code == 403


# ---------------------------------------------------------------------------
# Activities
# ---------------------------------------------------------------------------


def test_activity_views_completion_and_recurrence(auth_client):
    created = auth_client.post(
        "/api/v1/activities",
        json={
            "type": "call",
            "title": "Call the CIO",
            "due_at": "2020-01-01T09:00:00Z",
            "recurrence": "weekly",
            "priority": "High",
        },
    )
    assert created.status_code == 201, created.text
    activity = created.json()
    assert activity["overdue"] is True

    overdue = auth_client.get("/api/v1/activities", params={"view": "overdue"}).json()
    assert any(item["id"] == activity["id"] for item in overdue["items"])

    done = auth_client.post(f"/api/v1/activities/{activity['id']}/complete", json={"outcome": "Connected"})
    assert done.status_code == 200
    assert done.json()["status"] == "completed"
    assert done.json()["next_occurrence_id"], "a recurring activity must spawn its next occurrence"


def test_activity_rejects_unknown_links(auth_client):
    response = auth_client.post(
        "/api/v1/activities", json={"title": "Ghost", "contact_id": 999999}
    )
    assert response.status_code == 404


def test_reminders_create_in_app_notifications(auth_client):
    auth_client.post(
        "/api/v1/activities",
        json={
            "type": "task",
            "title": "Reminder check",
            "due_at": "2030-01-01T09:00:00Z",
            "reminder_at": "2020-01-01T09:00:00Z",
        },
    )
    dispatched = auth_client.post("/api/v1/activities/reminders/dispatch")
    assert dispatched.status_code == 200
    assert dispatched.json()["created"] >= 1
    notifications = auth_client.get("/api/v1/crm/notifications").json()
    assert notifications["unread"] >= 1


# ---------------------------------------------------------------------------
# Products and quotes
# ---------------------------------------------------------------------------


def test_quote_totals_are_computed_server_side_and_printable(auth_client):
    promote_to_superuser(current_email(auth_client))
    product = auth_client.post(
        "/api/v1/products",
        json={"name": "Onboarding", "unit_price": 100, "tax_rate": 18, "currency": "INR"},
    )
    assert product.status_code == 201, product.text

    quote = auth_client.post(
        "/api/v1/quotes",
        json={
            "items": [
                {
                    "description": "Onboarding",
                    "quantity": 2,
                    "unit_price": 100,
                    "discount_pct": 10,
                    "tax_rate": 18,
                }
            ]
        },
    )
    assert quote.status_code == 201, quote.text
    body = quote.json()
    assert body["quote_number"].startswith("Q-")
    assert body["subtotal"] == 200.0
    assert body["discount_total"] == 20.0
    assert body["tax_total"] == 32.4  # tax on the discounted line
    assert body["total"] == 212.4

    printable = auth_client.get(f"/api/v1/quotes/{body['id']}/print")
    assert printable.status_code == 200
    assert "text/html" in printable.headers["content-type"]
    assert "not a contract" in printable.text

    sent = auth_client.post(f"/api/v1/quotes/{body['id']}/status", json={"status": "sent"})
    assert sent.status_code == 200
    illegal = auth_client.post(f"/api/v1/quotes/{body['id']}/status", json={"status": "draft"})
    assert illegal.status_code == 409


def test_representative_cannot_manage_products(auth_client):
    response = auth_client.post("/api/v1/products", json={"name": "Nope", "unit_price": 1})
    assert response.status_code == 403


# ---------------------------------------------------------------------------
# Automation
# ---------------------------------------------------------------------------


def test_automation_rule_runs_on_lead_created_and_records_history(auth_client):
    promote_to_superuser(current_email(auth_client))
    rule = auth_client.post(
        "/api/v1/automation/rules",
        json={
            "name": unique("Welcome task"),
            "trigger": "lead_created",
            "conditions": [{"field": "email", "op": "is_set"}],
            "actions": [
                {"type": "create_task", "params": {"title": "Call {{full_name}}", "due_in_days": 2}},
                {"type": "notify", "params": {"title": "New lead: {{full_name}}"}},
            ],
        },
    )
    assert rule.status_code == 201, rule.text
    rule_id = rule.json()["id"]

    lead = auth_client.post(
        "/api/v1/leads",
        json={"full_name": "Priya Nair", "email": f"{unique('priya')}@example.com"},
    )
    assert lead.status_code == 201, lead.text

    runs = auth_client.get("/api/v1/automation/runs", params={"rule_id": rule_id}).json()["items"]
    assert len(runs) == 1
    assert runs[0]["status"] == "success"
    assert runs[0]["actions_executed"][0]["type"] == "create_task"

    tasks = auth_client.get("/api/v1/activities", params={"view": "open"}).json()["items"]
    assert any("Priya Nair" in t["title"] for t in tasks), "task title token must be rendered"

    dry = auth_client.post(
        f"/api/v1/automation/rules/{rule_id}/test",
        json={"entity_type": "lead", "entity_id": lead.json()["id"]},
    )
    assert dry.status_code == 200
    assert dry.json()["dry_run"] is True


def test_representative_cannot_create_automation(auth_client):
    response = auth_client.post(
        "/api/v1/automation/rules",
        json={"name": "x", "trigger": "lead_created", "actions": [{"type": "log_activity"}]},
    )
    assert response.status_code == 403


# ---------------------------------------------------------------------------
# Reporting, segments, timeline, accounts
# ---------------------------------------------------------------------------


def test_dashboard_and_reports_use_real_rows(auth_client):
    deal = _opportunity(auth_client, amount=400000)
    auth_client.post(
        "/api/v1/leads",
        json={"full_name": "Ravi Kumar", "email": f"{unique('ravi')}@example.com", "industry": "SaaS"},
    )

    dashboard = auth_client.get("/api/v1/crm/dashboard").json()
    assert dashboard["counts"]["leads"] >= 1
    assert dashboard["pipeline"]["pipeline_value"] >= 400000
    assert dashboard["pipeline"]["weighted_forecast"] >= 40000
    assert dashboard["counts"]["opportunities_open"] >= 1

    reports = auth_client.get("/api/v1/crm/reports").json()
    assert reports["filters"]["owner_id"] is not None  # scoped for a rep
    assert "Not revenue" in reports["definitions"]["pipeline_value"]
    assert reports["won_lost"]["open"]["count"] >= 1
    assert reports["pipeline_by_stage"], "stage report must include seeded stages"

    # Export needs export_records, which representatives do not hold.
    promote_to_superuser(current_email(auth_client))
    csv_response = auth_client.get("/api/v1/crm/reports/export", params={"report": "lead_sources"})
    assert csv_response.status_code == 200
    assert "text/csv" in csv_response.headers["content-type"]


def test_segment_preview_queries_live_records(auth_client):
    auth_client.post(
        "/api/v1/leads",
        json={"full_name": "Seg One", "email": f"{unique('seg')}@example.com", "industry": "Fintech"},
    )
    created = auth_client.post(
        "/api/v1/segments",
        json={
            "name": unique("Fintech leads"),
            "entity": "lead",
            "definition": {"match": "all", "rules": [{"field": "industry", "op": "eq", "value": "Fintech"}]},
        },
    )
    assert created.status_code == 201, created.text
    assert created.json()["count"] == 1

    preview = auth_client.post(
        "/api/v1/segments/preview",
        json={"entity": "lead", "definition": {"match": "all", "rules": [{"field": "industry", "op": "eq", "value": "Fintech"}]}},
    )
    assert preview.status_code == 200
    assert preview.json()["total"] == 1
    assert preview.json()["items"][0]["label"] == "Seg One"

    bad = auth_client.post(
        "/api/v1/segments/preview",
        json={"entity": "lead", "definition": {"rules": [{"field": "password", "op": "eq", "value": "x"}]}},
    )
    assert bad.status_code == 400


def test_timeline_merges_activities_and_audit(auth_client):
    deal = _opportunity(auth_client)
    auth_client.post(
        "/api/v1/activities",
        json={"type": "meeting", "title": "Discovery call", "opportunity_id": deal["id"]},
    )
    timeline = auth_client.get(f"/api/v1/crm/timeline/opportunity/{deal['id']}")
    assert timeline.status_code == 200, timeline.text
    kinds = {entry["kind"] for entry in timeline.json()["entries"]}
    assert "activity" in kinds
    assert "audit" in kinds


def test_accounts_relationship_panel(auth_client):
    company = auth_client.post(
        "/api/v1/companies", json={"name": unique("Acme"), "industry": "Software"}
    )
    assert company.status_code == 201, company.text
    company_id = company.json()["id"]
    _opportunity(auth_client, account_id=company_id, amount=75000)

    listing = auth_client.get("/api/v1/crm/accounts").json()
    account = next(a for a in listing["items"] if a["id"] == company_id)
    assert account["open_deals"] == 1
    assert account["open_value"] == 75000.0

    detail = auth_client.get(f"/api/v1/crm/accounts/{company_id}").json()
    assert detail["totals"]["open_pipeline"] == 75000.0
    assert len(detail["open_opportunities"]) == 1


# ---------------------------------------------------------------------------
# Permissions and visibility
# ---------------------------------------------------------------------------


def test_owner_scoping_hides_other_representatives_records(client):
    # First rep creates a deal.
    token_a = unique("rep")
    client.post(
        "/api/v1/auth/signup",
        json={
            "email": f"{token_a}@example.com",
            "username": token_a,
            "password": "Str0ngPassw0rd!",
            "full_name": "Rep A",
        },
    )
    deal = _opportunity(client)
    assert client.get(f"/api/v1/opportunities/{deal['id']}").status_code == 200
    client.post("/api/v1/auth/logout")

    # Second rep is assigned to the same workspace but owns nothing.
    token_b = unique("rep")
    client.post(
        "/api/v1/auth/signup",
        json={
            "email": f"{token_b}@example.com",
            "username": token_b,
            "password": "Str0ngPassw0rd!",
            "full_name": "Rep B",
        },
    )
    assert client.get(f"/api/v1/opportunities/{deal['id']}").status_code == 404
    assert client.patch(f"/api/v1/opportunities/{deal['id']}", json={"amount": 1}).status_code == 404


def test_access_endpoint_reports_effective_role(auth_client):
    access = auth_client.get("/api/v1/crm/access").json()
    assert access["role"] == "rep"
    assert access["sees_all_records"] is False
    assert "manage_users" not in access["permissions"]

    promote_to_superuser(current_email(auth_client))
    access = auth_client.get("/api/v1/crm/access").json()
    assert access["role"] == "admin"
    assert access["sees_all_records"] is True
    assert "manage_users" in access["permissions"]


def test_admin_can_change_another_users_role(auth_client):
    admin_email = current_email(auth_client)
    promote_to_superuser(current_email(auth_client))
    second = unique("member")
    auth_client.post(
        "/api/v1/auth/signup",
        json={
            "email": f"{second}@example.com",
            "username": second,
            "password": "Str0ngPassw0rd!",
            "full_name": "Second Member",
        },
    )
    # Signing up replaces the browser session, so sign the administrator back in.
    relogin = auth_client.post(
        "/api/v1/auth/login",
        json={"email": admin_email, "password": "Str0ngPassw0rd!"},
    )
    assert relogin.status_code == 200, relogin.text
    users = auth_client.get("/api/v1/team/users").json()["items"]
    member = next(u for u in users if u["username"] == second)
    updated = auth_client.patch(
        f"/api/v1/team/users/{member['id']}", json={"role": "manager", "team": "Enterprise"}
    )
    assert updated.status_code == 200, updated.text
    assert updated.json()["role"] == "manager"
    assert updated.json()["team"] == "Enterprise"

    audit = auth_client.get("/api/v1/team/audit-log", params={"entity_type": "user"}).json()
    assert any(row["action"] == "permission_change" for row in audit["items"])
