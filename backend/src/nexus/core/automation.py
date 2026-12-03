"""The CRM automation engine.

A rule is ``trigger + conditions + actions``. The engine is deliberately
conservative:

* every run is written to ``crm_automation_runs`` with a unique ``dedupe_key``,
  so the same rule cannot fire twice for the same record in the same window;
* an action never re-dispatches a trigger, which removes the classic
  automation feedback loop;
* ``max_runs_per_day`` caps a rule, so a bad bulk import cannot generate
  thousands of tasks;
* field updates are allow-listed per entity, so an automation cannot rewrite a
  deal amount, owner or stage without an explicit, validated action;
* a failing rule is recorded as ``failed`` and the remaining rules still run.

Scheduling is database-driven: :func:`scheduled_dispatch` finds due records and
dispatches, and the API can be driven either by the in-process poll loop or by
an external cron hitting ``POST /automation/dispatch``.
"""

from __future__ import annotations

import datetime
import logging
import re
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from nexus.core.audit import record_activity
from nexus.database import (
    LEAD_STAGES,
    Activity,
    AutomationRule,
    AutomationRun,
    Company,
    CompanyTag,
    Contact,
    ContactTag,
    CrmNotification,
    Lead,
    LeadTag,
    Opportunity,
    Tag,
)

logger = logging.getLogger("nexus.automation")

ENTITY_MODELS = {
    "lead": Lead,
    "opportunity": Opportunity,
    "activity": Activity,
    "contact": Contact,
    "company": Company,
}

#: Fields an automation may write. Anything else is refused and reported.
UPDATABLE_FIELDS: dict[str, set[str]] = {
    "lead": {
        "lifecycle_stage",
        "lead_status",
        "priority",
        "owner_id",
        "next_follow_up_at",
        "industry",
        "city",
        "country",
        "campaign",
        "consent_status",
        "disqualified_reason",
    },
    "opportunity": {
        "owner_id",
        "next_action",
        "next_action_at",
        "probability",
        "expected_close_date",
        "notes",
    },
    "activity": {"owner_id", "status", "priority", "due_at", "outcome"},
    "contact": {"owner_id", "stage", "relationship_status", "decision_role"},
    "company": {"owner_id", "company_status", "industry"},
}

_TAG_MODELS = {"lead": (LeadTag, "lead_id"), "contact": (ContactTag, "contact_id"),
               "company": (CompanyTag, "company_id")}

_TOKEN = re.compile(r"\{\{\s*([a-zA-Z0-9_]+)\s*\}\}")


def render_template(text: str, row: Any) -> str:
    """Substitute ``{{field}}`` tokens with the record's real values."""

    def repl(match: re.Match[str]) -> str:
        value = getattr(row, match.group(1), None)
        if value is None:
            return ""
        if hasattr(value, "isoformat"):
            return value.isoformat()
        return str(value)

    return _TOKEN.sub(repl, text or "")


async def get_entity(session: AsyncSession, entity_type: str, entity_id: int):
    model = ENTITY_MODELS.get(entity_type)
    if model is None:
        return None
    return await session.get(model, entity_id)


def _value(row: Any, field: str) -> Any:
    value = getattr(row, field, None)
    if isinstance(value, datetime.datetime) and value.tzinfo is None:
        return value.replace(tzinfo=datetime.UTC)
    return value


def conditions_match(row: Any, conditions: list[dict[str, Any]] | None) -> bool:
    """Evaluate all conditions (AND). Unknown fields fail closed."""
    for condition in conditions or []:
        field = str(condition.get("field") or "")
        op = str(condition.get("op") or "eq").lower()
        expected = condition.get("value")
        actual = _value(row, field)
        if field == "":
            continue
        if op in {"is_set", "not_empty"}:
            ok = actual not in (None, "", [])
        elif op in {"is_not_set", "is_empty"}:
            ok = actual in (None, "", [])
        elif op in {"eq", "="}:
            ok = str(actual).lower() == str(expected).lower() if actual is not None else False
        elif op in {"ne", "!="}:
            ok = str(actual).lower() != str(expected).lower()
        elif op == "contains":
            ok = expected is not None and str(expected).lower() in str(actual or "").lower()
        elif op in {"gt", "gte", "lt", "lte"}:
            try:
                left, right = float(actual), float(expected)
            except (TypeError, ValueError):
                ok = False
            else:
                ok = {"gt": left > right, "gte": left >= right, "lt": left < right, "lte": left <= right}[op]
        elif op == "in":
            values = expected if isinstance(expected, list) else str(expected or "").split(",")
            ok = str(actual) in {str(v) for v in values}
        elif op == "before":
            ok = bool(actual and str(actual) < str(expected))
        elif op == "after":
            ok = bool(actual and str(actual) > str(expected))
        elif op == "overdue":
            ok = bool(actual and actual < datetime.datetime.now(datetime.UTC))
        else:
            ok = False
        if not ok:
            return False
    return True


async def _get_or_create_tag(session: AsyncSession, name: str) -> Tag:
    tag = (await session.execute(select(Tag).where(Tag.name == name))).scalars().first()
    if tag is None:
        tag = Tag(name=name[:100], kind="automation")
        session.add(tag)
        await session.flush()
    return tag


async def _apply_action(
    session: AsyncSession,
    rule: AutomationRule,
    entity_type: str,
    row: Any,
    action: dict[str, Any],
    actor_id: int | None,
) -> dict[str, Any]:
    kind = str(action.get("type") or "").strip()
    params = action.get("params") or {}
    result: dict[str, Any] = {"type": kind}

    if kind == "assign_owner":
        field = "owner_id" if hasattr(row, "owner_id") else None
        if field is None:
            raise ValueError(f"{entity_type} has no owner field")
        row.owner_id = params.get("user_id")
        result["user_id"] = row.owner_id

    elif kind == "update_field":
        field = str(params.get("field") or "")
        if field not in UPDATABLE_FIELDS.get(entity_type, set()):
            raise ValueError(f"Field '{field}' cannot be updated on {entity_type} by automation")
        value = params.get("value")
        if field in {"next_follow_up_at", "next_action_at", "due_at"} and isinstance(value, str) and value:
            value = datetime.datetime.fromisoformat(value.replace("Z", "+00:00"))
        setattr(row, field, value)
        result["field"] = field
        result["value"] = str(value) if value is not None else None

    elif kind in {"add_tags", "remove_tags"}:
        if entity_type not in _TAG_MODELS:
            raise ValueError(f"Tags are not supported on {entity_type}")
        assoc, fk = _TAG_MODELS[entity_type]
        names = params.get("tags") or []
        if isinstance(names, str):
            names = [n.strip() for n in names.split(",") if n.strip()]
        entity_id = getattr(row, "id", None)
        touched = []
        for name in names:
            tag = await _get_or_create_tag(session, str(name).strip())
            existing = (
                await session.execute(
                    select(assoc).where(assoc.tag_id == tag.id, getattr(assoc, fk) == entity_id)
                )
            ).scalars().first()
            if kind == "add_tags" and existing is None:
                session.add(assoc(**{fk: entity_id, "tag_id": tag.id}))
                touched.append(tag.name)
            elif kind == "remove_tags" and existing is not None:
                await session.delete(existing)
                touched.append(tag.name)
        result["tags"] = touched

    elif kind == "create_task":
        due_days = params.get("due_in_days")
        due_at = None
        if due_days is not None:
            due_at = datetime.datetime.now(datetime.UTC) + datetime.timedelta(days=float(due_days))
        title = render_template(str(params.get("title") or f"Follow up: {rule.name}"), row)
        task = Activity(
            type=str(params.get("activity_type") or "task"),
            title=title[:300],
            description=params.get("description"),
            priority=str(params.get("priority") or "Medium"),
            due_at=due_at,
            owner_id=params.get("owner_id") or getattr(row, "owner_id", None) or actor_id,
            created_by_id=actor_id,
            source="automation",
            rule_id=rule.id,
            lead_id=getattr(row, "id", None) if entity_type == "lead" else None,
            contact_id=getattr(row, "id", None) if entity_type == "contact" else None,
            company_id=getattr(row, "id", None) if entity_type == "company" else None,
            opportunity_id=getattr(row, "id", None) if entity_type == "opportunity" else None,
            dedupe_key=f"rule:{rule.id}:task:{entity_type}:{getattr(row, 'id', 0)}",
        )
        session.add(task)
        await session.flush()
        result["activity_id"] = task.id

    elif kind == "schedule_follow_up":
        days = float(params.get("days") or 3)
        when = datetime.datetime.now(datetime.UTC) + datetime.timedelta(days=days)
        if entity_type == "lead":
            row.next_follow_up_at = when
        task = Activity(
            type="follow_up",
            title=render_template(str(params.get("title") or "Scheduled follow-up"), row)[:300],
            description=params.get("description"),
            due_at=when,
            owner_id=getattr(row, "owner_id", None) or actor_id,
            created_by_id=actor_id,
            source="automation",
            rule_id=rule.id,
            lead_id=getattr(row, "id", None) if entity_type == "lead" else None,
            contact_id=getattr(row, "id", None) if entity_type == "contact" else None,
            company_id=getattr(row, "id", None) if entity_type == "company" else None,
            opportunity_id=getattr(row, "id", None) if entity_type == "opportunity" else None,
            dedupe_key=f"rule:{rule.id}:followup:{entity_type}:{getattr(row, 'id', 0)}",
        )
        session.add(task)
        await session.flush()
        result["due_at"] = when.isoformat()

    elif kind == "notify":
        target = params.get("user_id") or getattr(row, "owner_id", None) or actor_id
        if target is not None:
            session.add(
                CrmNotification(
                    user_id=int(target),
                    title=render_template(str(params.get("title") or rule.name), row)[:200],
                    body=render_template(str(params.get("body") or ""), row) or None,
                    kind="automation",
                    entity_type=entity_type,
                    entity_id=getattr(row, "id", None),
                )
            )
            result["user_id"] = int(target)

    elif kind == "log_activity":
        await record_activity(
            session,
            action="automation_note",
            user_id=actor_id,
            entity_type={"lead": "leads", "opportunity": "opportunities"}.get(entity_type, entity_type + "s"),
            entity_id=getattr(row, "id", None),
            description=render_template(str(params.get("description") or f"Rule {rule.name} ran"), row),
        )
        result["logged"] = True

    elif kind == "set_lifecycle_stage":
        if entity_type != "lead":
            raise ValueError("set_lifecycle_stage applies to leads only")
        stage = str(params.get("stage") or "")
        if stage not in LEAD_STAGES:
            raise ValueError(f"Unknown lifecycle stage '{stage}'")
        row.lifecycle_stage = stage
        result["stage"] = stage

    elif kind == "create_review_item":
        title = render_template(str(params.get("title") or "Review record"), row)[:300]
        session.add(
            Activity(
                type="task",
                title=title,
                description=params.get("description"),
                priority="High",
                owner_id=getattr(row, "owner_id", None) or actor_id,
                created_by_id=actor_id,
                source="automation",
                rule_id=rule.id,
                dedupe_key=f"rule:{rule.id}:review:{entity_type}:{getattr(row, 'id', 0)}",
            )
        )
        result["review"] = True

    else:
        raise ValueError(f"Unknown action type '{kind}'")

    return result


def _dedupe_key(rule: AutomationRule, trigger: str, entity_type: str, entity_id: int) -> str:
    window = "once" if rule.run_once_per_record else datetime.datetime.now(datetime.UTC).strftime("%Y-%m-%d")
    return f"rule:{rule.id}:{trigger}:{entity_type}:{entity_id}:{window}"


async def _runs_today(session: AsyncSession, rule_id: int) -> int:
    start = datetime.datetime.now(datetime.UTC).replace(hour=0, minute=0, second=0, microsecond=0)
    return int(
        (
            await session.execute(
                select(func.count(AutomationRun.id)).where(
                    AutomationRun.rule_id == rule_id, AutomationRun.created_at >= start
                )
            )
        ).scalar()
        or 0
    )


async def dispatch(
    session: AsyncSession,
    trigger: str,
    entity_type: str,
    entity_id: int,
    *,
    actor_id: int | None = None,
    force_rule: AutomationRule | None = None,
    ignore_dedupe: bool = False,
) -> list[dict[str, Any]]:
    """Run every active rule for ``trigger`` against one record.

    The caller owns the transaction and must commit. A rule that fails is
    recorded as failed; it never aborts the request that fired it.
    """
    row = await get_entity(session, entity_type, entity_id)
    if row is None:
        return []

    if force_rule is not None:
        rules = [force_rule]
    else:
        rules = list(
            (
                await session.execute(
                    select(AutomationRule).where(
                        AutomationRule.trigger == trigger, AutomationRule.is_active.is_(True)
                    )
                )
            )
            .scalars()
            .all()
        )

    outcomes: list[dict[str, Any]] = []
    for rule in rules:
        if not conditions_match(row, rule.conditions):
            continue

        key = _dedupe_key(rule, trigger, entity_type, entity_id)
        if not ignore_dedupe:
            existing = (
                await session.execute(select(AutomationRun.id).where(AutomationRun.dedupe_key == key))
            ).scalar()
            if existing is not None:
                continue
            if await _runs_today(session, rule.id) >= rule.max_runs_per_day:
                session.add(
                    AutomationRun(
                        rule_id=rule.id,
                        trigger=trigger,
                        entity_type=entity_type,
                        entity_id=entity_id,
                        status="skipped",
                        error="Daily run cap reached",
                        dedupe_key=key,
                        finished_at=datetime.datetime.now(datetime.UTC),
                    )
                )
                outcomes.append({"rule_id": rule.id, "status": "skipped", "reason": "daily cap"})
                continue

        run = AutomationRun(
            rule_id=rule.id,
            trigger=trigger,
            entity_type=entity_type,
            entity_id=entity_id,
            status="success",
            actions_executed=[],
            dedupe_key=None if ignore_dedupe else key,
        )
        session.add(run)
        executed: list[dict[str, Any]] = []
        try:
            for action in rule.actions or []:
                executed.append(await _apply_action(session, rule, entity_type, row, action, actor_id))
            run.actions_executed = executed
            run.status = "success"
            rule.last_run_at = datetime.datetime.now(datetime.UTC)
        except Exception as exc:  # one bad rule must not break the request
            logger.warning("Automation rule %s failed: %s", rule.id, exc)
            run.status = "failed"
            run.error = str(exc)[:2000]
            run.actions_executed = executed
        run.finished_at = datetime.datetime.now(datetime.UTC)
        outcomes.append({"rule_id": rule.id, "status": run.status, "actions": executed, "error": run.error})

    return outcomes


async def scheduled_dispatch(session: AsyncSession, *, limit: int = 50, actor_id: int | None = None) -> dict[str, Any]:
    """Evaluate the date-driven triggers against records that are actually due."""
    now = datetime.datetime.now(datetime.UTC)
    pending: list[tuple[str, str, int]] = []

    due_tasks = (
        await session.execute(
            select(Activity.id).where(
                Activity.type.in_(["task", "follow_up"]),
                Activity.status.in_(["open", "in_progress"]),
                Activity.due_at.isnot(None),
                Activity.due_at < now,
            ).limit(limit)
        )
    ).scalars().all()
    pending.extend(("task_overdue", "activity", int(i)) for i in due_tasks)

    leads_due = (
        await session.execute(
            select(Lead.id).where(
                Lead.is_archived.is_(False),
                Lead.next_follow_up_at.isnot(None),
                Lead.next_follow_up_at <= now,
            ).limit(limit)
        )
    ).scalars().all()
    pending.extend(("follow_up_due", "lead", int(i)) for i in leads_due)

    low_quality = (
        await session.execute(
            select(Contact.id).where(
                Contact.is_archived.is_(False), Contact.data_quality_score < 40
            ).limit(limit)
        )
    ).scalars().all()
    pending.extend(("data_quality_issue", "contact", int(i)) for i in low_quality)

    ran = 0
    failed = 0
    for trigger, entity_type, entity_id in pending[:limit]:
        outcomes = await dispatch(
            session, trigger, entity_type, entity_id, actor_id=actor_id
        )
        ran += len(outcomes)
        failed += sum(1 for o in outcomes if o["status"] == "failed")

    # In-app reminders: an activity whose reminder time has passed and which
    # has never been reminded gets exactly one notification.
    reminders = 0
    due_reminders = (
        await session.execute(
            select(Activity).where(
                Activity.reminder_at.isnot(None),
                Activity.reminder_at <= now,
                Activity.reminder_sent_at.is_(None),
                Activity.status.in_(["open", "in_progress"]),
            ).limit(limit)
        )
    ).scalars().all()
    for activity in due_reminders:
        if activity.owner_id is None:
            continue
        session.add(
            CrmNotification(
                user_id=activity.owner_id,
                title=f"Reminder: {activity.title}"[:200],
                body=f"{activity.type.title()} due {activity.due_at.isoformat() if activity.due_at else 'soon'}",
                kind="reminder",
                entity_type="activity",
                entity_id=activity.id,
            )
        )
        activity.reminder_sent_at = now
        reminders += 1
    await session.commit()
    return {
        "evaluated": len(pending[:limit]),
        "rule_runs": ran,
        "failed": failed,
        "reminders_sent": reminders,
    }
