"""Workflow automation: rules, guarded test execution, history and dispatch.

Manual test execution is a *dry run*: conditions are evaluated against the real
record and the actions that would run are reported, but nothing is written.
``run`` (with ``dry_run=false``) executes through the same engine the live
triggers use, with the same dedupe and daily-cap guards.
"""

from __future__ import annotations

import datetime
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from nexus.api.deps import get_current_user
from nexus.core.audit import record_audit
from nexus.core.automation import (
    ENTITY_MODELS,
    conditions_match,
    dispatch,
    get_entity,
    scheduled_dispatch,
)
from nexus.core.db import get_session
from nexus.core.permissions import require_permission
from nexus.database import (
    ACTIVITY_PRIORITIES,
    ACTIVITY_TYPES,
    AUTOMATION_ACTIONS,
    AUTOMATION_TRIGGERS,
    AutomationRule,
    AutomationRun,
)

router = APIRouter(tags=["automation"])

#: Builder metadata so the UI never offers an action the engine cannot run.
ACTION_SCHEMA: list[dict[str, Any]] = [
    {"type": "assign_owner", "label": "Assign an owner", "params": ["user_id"]},
    {"type": "update_field", "label": "Update an approved field", "params": ["field", "value"]},
    {"type": "add_tags", "label": "Add tags", "params": ["tags"]},
    {"type": "remove_tags", "label": "Remove tags", "params": ["tags"]},
    {"type": "create_task", "label": "Create a task", "params": ["title", "due_in_days", "activity_type", "priority"]},
    {"type": "schedule_follow_up", "label": "Schedule a follow-up", "params": ["days", "title"]},
    {"type": "notify", "label": "Create an in-app notification", "params": ["title", "body", "user_id"]},
    {"type": "log_activity", "label": "Add an activity entry", "params": ["description"]},
    {"type": "set_lifecycle_stage", "label": "Move a lead's lifecycle stage", "params": ["stage"]},
    {"type": "create_review_item", "label": "Create an internal review item", "params": ["title"]},
]


def _serialise(rule: AutomationRule) -> dict[str, Any]:
    return {
        "id": rule.id,
        "name": rule.name,
        "description": rule.description,
        "trigger": rule.trigger,
        "conditions": rule.conditions or [],
        "actions": rule.actions or [],
        "is_active": rule.is_active,
        "run_once_per_record": rule.run_once_per_record,
        "max_runs_per_day": rule.max_runs_per_day,
        "last_run_at": rule.last_run_at.isoformat() if rule.last_run_at else None,
        "created_at": rule.created_at.isoformat() if rule.created_at else None,
    }


def _validate(body: dict[str, Any]) -> None:
    trigger = str(body.get("trigger") or "")
    if trigger not in AUTOMATION_TRIGGERS:
        raise HTTPException(
            status_code=400,
            detail=f"trigger must be one of: {', '.join(AUTOMATION_TRIGGERS)}",
        )
    actions = body.get("actions") or []
    if not isinstance(actions, list) or not actions:
        raise HTTPException(status_code=400, detail="At least one action is required")
    for action in actions:
        if str(action.get("type")) not in AUTOMATION_ACTIONS:
            raise HTTPException(status_code=400, detail=f"Unknown action '{action.get('type')}'")
    conditions = body.get("conditions") or []
    if not isinstance(conditions, list):
        raise HTTPException(status_code=400, detail="conditions must be a list")
    for condition in conditions:
        if not isinstance(condition, dict) or not condition.get("field"):
            raise HTTPException(status_code=400, detail="Each condition needs a field")


@router.get("/automation/meta")
async def automation_meta(current_user=Depends(get_current_user)):
    return {
        "triggers": list(AUTOMATION_TRIGGERS),
        "actions": ACTION_SCHEMA,
        "operators": ["eq", "ne", "contains", "gt", "gte", "lt", "lte", "in", "is_set", "is_not_set", "overdue"],
        "activity_types": list(ACTIVITY_TYPES),
        "priorities": list(ACTIVITY_PRIORITIES),
        "note": "Scheduled triggers are evaluated by the automation poller or POST /automation/dispatch.",
    }


@router.get("/automation/rules")
async def list_rules(
    session: AsyncSession = Depends(get_session), current_user=Depends(get_current_user)
):
    rules = list(
        (await session.execute(select(AutomationRule).order_by(AutomationRule.created_at.desc())))
        .scalars()
        .all()
    )
    return {"items": [_serialise(r) for r in rules]}


@router.post("/automation/rules", status_code=201)
async def create_rule(
    body: dict[str, Any],
    session: AsyncSession = Depends(get_session),
    current_user=Depends(get_current_user),
):
    require_permission(current_user, "manage_automation")
    _validate(body)
    name = (body.get("name") or "").strip()
    if not name:
        raise HTTPException(status_code=400, detail="Rule name is required")
    rule = AutomationRule(
        name=name[:200],
        description=body.get("description"),
        trigger=body["trigger"],
        conditions=body.get("conditions") or [],
        actions=body["actions"],
        is_active=bool(body.get("is_active", True)),
        run_once_per_record=bool(body.get("run_once_per_record", True)),
        max_runs_per_day=max(1, int(body.get("max_runs_per_day") or 200)),
        created_by_id=current_user.id,
    )
    session.add(rule)
    await session.flush()
    await record_audit(
        session,
        action="create",
        entity_type="automation_rule",
        entity_id=rule.id,
        user_id=current_user.id,
        after={"name": rule.name, "trigger": rule.trigger, "actions": rule.actions},
    )
    await session.commit()
    await session.refresh(rule)
    return _serialise(rule)


@router.patch("/automation/rules/{rule_id}")
async def update_rule(
    rule_id: int,
    body: dict[str, Any],
    session: AsyncSession = Depends(get_session),
    current_user=Depends(get_current_user),
):
    require_permission(current_user, "manage_automation")
    rule = await session.get(AutomationRule, rule_id)
    if rule is None:
        raise HTTPException(status_code=404, detail="Rule not found")
    if "trigger" in body or "actions" in body:
        merged = {
            "trigger": body.get("trigger", rule.trigger),
            "actions": body.get("actions", rule.actions),
            "conditions": body.get("conditions", rule.conditions),
        }
        _validate(merged)
    for field in ("name", "description", "trigger", "conditions", "actions"):
        if field in body:
            setattr(rule, field, body[field])
    for field in ("is_active", "run_once_per_record"):
        if field in body:
            setattr(rule, field, bool(body[field]))
    if "max_runs_per_day" in body:
        rule.max_runs_per_day = max(1, int(body["max_runs_per_day"]))
    await session.commit()
    await session.refresh(rule)
    return _serialise(rule)


@router.delete("/automation/rules/{rule_id}", status_code=204)
async def delete_rule(
    rule_id: int,
    session: AsyncSession = Depends(get_session),
    current_user=Depends(get_current_user),
):
    require_permission(current_user, "manage_automation")
    rule = await session.get(AutomationRule, rule_id)
    if rule is None:
        raise HTTPException(status_code=404, detail="Rule not found")
    await session.delete(rule)
    await session.commit()


@router.post("/automation/rules/{rule_id}/test")
async def test_rule(
    rule_id: int,
    body: dict[str, Any],
    session: AsyncSession = Depends(get_session),
    current_user=Depends(get_current_user),
):
    require_permission(current_user, "manage_automation")
    rule = await session.get(AutomationRule, rule_id)
    if rule is None:
        raise HTTPException(status_code=404, detail="Rule not found")
    entity_type = str(body.get("entity_type") or "")
    if entity_type not in ENTITY_MODELS:
        raise HTTPException(status_code=400, detail=f"entity_type must be one of {', '.join(ENTITY_MODELS)}")
    try:
        entity_id = int(body.get("entity_id"))
    except (TypeError, ValueError) as exc:
        raise HTTPException(status_code=400, detail="entity_id is required") from exc
    row = await get_entity(session, entity_type, entity_id)
    if row is None:
        raise HTTPException(status_code=404, detail="Record not found")
    matched = conditions_match(row, rule.conditions)
    if not body.get("dry_run", True):
        outcomes = await dispatch(
            session, rule.trigger, entity_type, entity_id, actor_id=current_user.id,
            force_rule=rule, ignore_dedupe=False,
        )
        await session.commit()
        return {"dry_run": False, "matched": matched, "outcomes": outcomes}
    return {
        "dry_run": True,
        "matched": matched,
        "would_run": rule.actions if matched else [],
        "note": "Dry run: no records were changed.",
    }


@router.get("/automation/runs")
async def list_runs(
    rule_id: int | None = Query(None),
    status_: str = Query("", alias="status"),
    limit: int = Query(100, ge=1, le=500),
    session: AsyncSession = Depends(get_session),
    current_user=Depends(get_current_user),
):
    stmt = select(AutomationRun)
    if rule_id is not None:
        stmt = stmt.where(AutomationRun.rule_id == rule_id)
    if status_:
        stmt = stmt.where(AutomationRun.status == status_)
    rows = list(
        (await session.execute(stmt.order_by(AutomationRun.created_at.desc()).limit(limit)))
        .scalars()
        .all()
    )
    rules = {
        r.id: r.name
        for r in (await session.execute(select(AutomationRule.id, AutomationRule.name))).all()
    }
    return {
        "items": [
            {
                "id": run.id,
                "rule_id": run.rule_id,
                "rule_name": rules.get(run.rule_id),
                "trigger": run.trigger,
                "entity_type": run.entity_type,
                "entity_id": run.entity_id,
                "status": run.status,
                "actions_executed": run.actions_executed or [],
                "error": run.error,
                "started_at": run.started_at.isoformat() if run.started_at else None,
                "finished_at": run.finished_at.isoformat() if run.finished_at else None,
            }
            for run in rows
        ]
    }


@router.post("/automation/dispatch")
async def run_dispatch(
    session: AsyncSession = Depends(get_session),
    current_user=Depends(get_current_user),
):
    """Evaluate scheduled triggers now (safe to call from an external cron)."""
    require_permission(current_user, "manage_automation")
    return await scheduled_dispatch(session, actor_id=current_user.id)


@router.get("/automation/stats")
async def automation_stats(
    session: AsyncSession = Depends(get_session), current_user=Depends(get_current_user)
):
    active = (
        await session.execute(
            select(func.count(AutomationRule.id)).where(AutomationRule.is_active.is_(True))
        )
    ).scalar() or 0
    since = datetime.datetime.now(datetime.UTC) - datetime.timedelta(days=1)
    rows = (
        await session.execute(
            select(AutomationRun.status, func.count(AutomationRun.id))
            .where(AutomationRun.created_at >= since)
            .group_by(AutomationRun.status)
        )
    ).all()
    return {
        "active_rules": int(active),
        "last_24h": {status: int(count) for status, count in rows},
    }
