"""Activities (tasks, calls, meetings, logged email, notes) and reminders.

This is the internal activity system: it works with no external integration.
An ``email`` activity is a *record* that a person logged an email; nothing here
claims delivery. Delivery/reply/click data only ever comes from
``email_messages``, which is written by a configured provider.

Recurring activities are handled by chaining: completing a recurring activity
creates its next occurrence with a deterministic ``dedupe_key`` derived from the
parent id and the due date, so a retry cannot create twins.
"""

from __future__ import annotations

import datetime
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import and_, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from nexus.api.deps import get_current_user
from nexus.core.audit import record_activity
from nexus.core.db import get_session
from nexus.core.permissions import (
    apply_owner_scope,
    sees_all_records,
)
from nexus.database import (
    ACTIVITY_PRIORITIES,
    ACTIVITY_STATUSES,
    ACTIVITY_TYPES,
    Activity,
    Company,
    Contact,
    CrmNotification,
    EmailTemplate,
    Lead,
    Opportunity,
    User,
)

router = APIRouter(tags=["activities"])

_OPEN_STATUSES = ("open", "in_progress")


def _utcnow() -> datetime.datetime:
    return datetime.datetime.now(datetime.UTC)


def _parse_dt(value: Any, field: str) -> datetime.datetime | None:
    if value in (None, ""):
        return None
    if isinstance(value, datetime.datetime):
        return value if value.tzinfo else value.replace(tzinfo=datetime.UTC)
    try:
        parsed = datetime.datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=f"Invalid {field}") from exc
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=datetime.UTC)


async def _user_names(session: AsyncSession, ids: set[int]) -> dict[int, str]:
    if not ids:
        return {}
    rows = await session.execute(select(User.id, User.full_name, User.username).where(User.id.in_(ids)))
    return {r[0]: (r[1] or r[2]) for r in rows.all()}


async def _label_map(session: AsyncSession, model, ids: set[int], name_col) -> dict[int, str]:
    if not ids:
        return {}
    rows = await session.execute(select(model.id, name_col).where(model.id.in_(ids)))
    return {r[0]: r[1] for r in rows.all()}


async def serialise_many(session: AsyncSession, rows: list[Activity]) -> list[dict[str, Any]]:
    owners = await _user_names(session, {r.owner_id for r in rows if r.owner_id})
    leads = await _label_map(
        session, Lead, {r.lead_id for r in rows if r.lead_id},
        func.coalesce(Lead.full_name, Lead.email, func.concat("Lead ", Lead.id)),
    )
    contacts = await _label_map(
        session, Contact, {r.contact_id for r in rows if r.contact_id},
        func.coalesce(Contact.full_name, Contact.email, func.concat("Contact ", Contact.id)),
    )
    companies = await _label_map(session, Company, {r.company_id for r in rows if r.company_id}, Company.name)
    opportunities = await _label_map(session, Opportunity, {r.opportunity_id for r in rows if r.opportunity_id}, Opportunity.name)
    now = _utcnow()
    out = []
    for row in rows:
        due = row.due_at
        if due is not None and due.tzinfo is None:
            due = due.replace(tzinfo=datetime.UTC)
        out.append(
            {
                "id": row.id,
                "type": row.type,
                "title": row.title,
                "description": row.description,
                "status": row.status,
                "priority": row.priority,
                "outcome": row.outcome,
                "due_at": due.isoformat() if due else None,
                "start_at": row.start_at.isoformat() if row.start_at else None,
                "end_at": row.end_at.isoformat() if row.end_at else None,
                "completed_at": row.completed_at.isoformat() if row.completed_at else None,
                "reminder_at": row.reminder_at.isoformat() if row.reminder_at else None,
                "recurrence": row.recurrence,
                "owner_id": row.owner_id,
                "owner_name": owners.get(row.owner_id) if row.owner_id else None,
                "lead_id": row.lead_id,
                "lead_name": leads.get(row.lead_id) if row.lead_id else None,
                "contact_id": row.contact_id,
                "contact_name": contacts.get(row.contact_id) if row.contact_id else None,
                "company_id": row.company_id,
                "company_name": companies.get(row.company_id) if row.company_id else None,
                "opportunity_id": row.opportunity_id,
                "opportunity_name": opportunities.get(row.opportunity_id) if row.opportunity_id else None,
                "source": row.source,
                "overdue": bool(
                    row.status in _OPEN_STATUSES and due is not None and due < now
                ),
                "created_at": row.created_at.isoformat() if row.created_at else None,
                "updated_at": row.updated_at.isoformat() if row.updated_at else None,
            }
        )
    return out


async def _load_activity(session: AsyncSession, activity_id: int, user: User) -> Activity:
    stmt = apply_owner_scope(select(Activity).where(Activity.id == activity_id), Activity.owner_id, user)
    row = (await session.execute(stmt)).scalars().first()
    if row is None:
        raise HTTPException(status_code=404, detail="Activity not found")
    return row


async def _validate_links(session: AsyncSession, body: dict[str, Any]) -> dict[str, int | None]:
    links: dict[str, int | None] = {}
    checks = {
        "lead_id": Lead,
        "contact_id": Contact,
        "company_id": Company,
        "opportunity_id": Opportunity,
    }
    for field, model in checks.items():
        if field not in body:
            continue
        value = body.get(field)
        if value in (None, ""):
            links[field] = None
            continue
        try:
            value = int(value)
        except (TypeError, ValueError) as exc:
            raise HTTPException(status_code=400, detail=f"{field} must be an id") from exc
        if await session.get(model, value) is None:
            raise HTTPException(status_code=404, detail=f"{field} record not found")
        links[field] = value
    return links


@router.get("/activities/summary")
async def activity_summary(
    scope: str = Query("mine"),
    session: AsyncSession = Depends(get_session),
    current_user=Depends(get_current_user),
):
    today_start = _utcnow().replace(hour=0, minute=0, second=0, microsecond=0)
    today_end = today_start + datetime.timedelta(days=1)
    rows = list(
        (
            await session.execute(
                apply_owner_scope(
                    select(Activity).where(Activity.status.in_(_OPEN_STATUSES)), Activity.owner_id, current_user
                )
            )
        )
        .scalars()
        .all()
    )
    if scope == "mine":
        rows = [r for r in rows if r.owner_id == current_user.id]
    now = _utcnow()
    return {
        "open": len(rows),
        "today": sum(1 for r in rows if r.due_at and today_start <= _aware(r.due_at) < today_end),
        "overdue": sum(1 for r in rows if r.due_at and _aware(r.due_at) < now),
        "upcoming": sum(1 for r in rows if r.due_at and _aware(r.due_at) >= now),
        "no_due_date": sum(1 for r in rows if r.due_at is None),
    }


def _aware(value: datetime.datetime) -> datetime.datetime:
    return value if value.tzinfo else value.replace(tzinfo=datetime.UTC)


@router.get("/activities")
async def list_activities(
    view: str = Query("all"),
    type_: str = Query("", alias="type"),
    status_: str = Query("", alias="status"),
    priority: str = Query(""),
    owner_id: int | None = Query(None),
    lead_id: int | None = Query(None),
    contact_id: int | None = Query(None),
    company_id: int | None = Query(None),
    opportunity_id: int | None = Query(None),
    q: str = Query("", max_length=300),
    start: datetime.date | None = Query(None),
    end: datetime.date | None = Query(None),
    sort: str = Query("due_at"),
    order: str = Query("asc"),
    page: int = Query(1, ge=1),
    page_size: int = Query(100, ge=1, le=300),
    session: AsyncSession = Depends(get_session),
    current_user=Depends(get_current_user),
):
    now = _utcnow()
    stmt = select(Activity)
    if view == "today":
        start_dt = now.replace(hour=0, minute=0, second=0, microsecond=0)
        stmt = stmt.where(
            Activity.status.in_(_OPEN_STATUSES),
            Activity.due_at >= start_dt,
            Activity.due_at < start_dt + datetime.timedelta(days=1),
        )
    elif view == "upcoming":
        stmt = stmt.where(Activity.status.in_(_OPEN_STATUSES), Activity.due_at >= now)
    elif view == "overdue":
        stmt = stmt.where(
            Activity.status.in_(_OPEN_STATUSES),
            Activity.due_at.isnot(None),
            Activity.due_at < now,
        )
    elif view == "completed":
        stmt = stmt.where(Activity.status == "completed")
    elif view == "open":
        stmt = stmt.where(Activity.status.in_(_OPEN_STATUSES))
    elif view not in {"all", "team"}:
        raise HTTPException(status_code=400, detail="Unknown view")

    if view == "team":
        if not sees_all_records(current_user):
            stmt = stmt.where(Activity.owner_id == current_user.id)
    else:
        stmt = apply_owner_scope(stmt, Activity.owner_id, current_user)

    if type_:
        if type_ not in ACTIVITY_TYPES:
            raise HTTPException(status_code=400, detail=f"type must be one of {', '.join(ACTIVITY_TYPES)}")
        stmt = stmt.where(Activity.type == type_)
    if status_:
        if status_ not in ACTIVITY_STATUSES:
            raise HTTPException(status_code=400, detail=f"status must be one of {', '.join(ACTIVITY_STATUSES)}")
        stmt = stmt.where(Activity.status == status_)
    if priority:
        stmt = stmt.where(Activity.priority == priority)
    if owner_id is not None:
        stmt = stmt.where(Activity.owner_id == owner_id)
    if lead_id is not None:
        stmt = stmt.where(Activity.lead_id == lead_id)
    if contact_id is not None:
        stmt = stmt.where(Activity.contact_id == contact_id)
    if company_id is not None:
        stmt = stmt.where(Activity.company_id == company_id)
    if opportunity_id is not None:
        stmt = stmt.where(Activity.opportunity_id == opportunity_id)
    if q:
        stmt = stmt.where(or_(Activity.title.ilike(f"%{q}%"), Activity.description.ilike(f"%{q}%")))
    if start is not None:
        stmt = stmt.where(Activity.due_at >= datetime.datetime.combine(start, datetime.time.min, tzinfo=datetime.UTC))
    if end is not None:
        stmt = stmt.where(
            Activity.due_at < datetime.datetime.combine(end + datetime.timedelta(days=1), datetime.time.min, tzinfo=datetime.UTC)
        )

    sort_map = {"due_at": Activity.due_at, "created_at": Activity.created_at, "priority": Activity.priority, "title": Activity.title}
    column = sort_map.get(sort, Activity.due_at)
    stmt = stmt.order_by(column.asc().nulls_last() if order == "asc" else column.desc().nulls_last())
    total = (await session.execute(select(func.count()).select_from(stmt.subquery()))).scalar() or 0
    rows = list((await session.execute(stmt.offset((page - 1) * page_size).limit(page_size))).scalars().all())
    return {"items": await serialise_many(session, rows), "total": total, "page": page, "page_size": page_size}


@router.get("/activities/calendar")
async def activity_calendar(
    start: datetime.date = Query(...),
    end: datetime.date = Query(...),
    session: AsyncSession = Depends(get_session),
    current_user=Depends(get_current_user),
):
    if end < start:
        raise HTTPException(status_code=400, detail="end must not be before start")
    if (end - start).days > 62:
        raise HTTPException(status_code=400, detail="Calendar window is limited to 62 days")
    start_dt = datetime.datetime.combine(start, datetime.time.min, tzinfo=datetime.UTC)
    end_dt = datetime.datetime.combine(end + datetime.timedelta(days=1), datetime.time.min, tzinfo=datetime.UTC)
    stmt = select(Activity).where(
        or_(
            and_(Activity.start_at.isnot(None), Activity.start_at >= start_dt, Activity.start_at < end_dt),
            and_(Activity.start_at.is_(None), Activity.due_at >= start_dt, Activity.due_at < end_dt),
        )
    )
    stmt = apply_owner_scope(stmt, Activity.owner_id, current_user)
    rows = list((await session.execute(stmt.order_by(Activity.start_at.asc().nulls_last(), Activity.due_at))).scalars().all())
    return {"start": start.isoformat(), "end": end.isoformat(), "items": await serialise_many(session, rows)}


@router.post("/activities", status_code=status.HTTP_201_CREATED)
async def create_activity(
    body: dict[str, Any],
    session: AsyncSession = Depends(get_session),
    current_user=Depends(get_current_user),
):
    title = (body.get("title") or "").strip()
    if not title:
        raise HTTPException(status_code=400, detail="Activity title is required")
    type_ = str(body.get("type") or "task")
    if type_ not in ACTIVITY_TYPES:
        raise HTTPException(status_code=400, detail=f"type must be one of {', '.join(ACTIVITY_TYPES)}")
    priority = str(body.get("priority") or "Medium")
    if priority not in ACTIVITY_PRIORITIES:
        raise HTTPException(status_code=400, detail=f"priority must be one of {', '.join(ACTIVITY_PRIORITIES)}")
    recurrence = str(body.get("recurrence") or "none")
    if recurrence not in {"none", "daily", "weekly", "monthly"}:
        raise HTTPException(status_code=400, detail="Invalid recurrence")

    owner_id = body.get("owner_id") or current_user.id
    if int(owner_id) != current_user.id and not sees_all_records(current_user):
        raise HTTPException(status_code=403, detail="You can only create activities for yourself")

    links = await _validate_links(session, body)
    due_at = _parse_dt(body.get("due_at"), "due_at")
    start_at = _parse_dt(body.get("start_at"), "start_at")
    end_at = _parse_dt(body.get("end_at"), "end_at")
    if start_at and end_at and end_at < start_at:
        raise HTTPException(status_code=400, detail="end_at must not be before start_at")

    activity = Activity(
        type=type_,
        title=title[:300],
        description=body.get("description"),
        status=str(body.get("status") or "open"),
        priority=priority,
        outcome=body.get("outcome"),
        due_at=due_at or start_at,
        start_at=start_at,
        end_at=end_at,
        reminder_at=_parse_dt(body.get("reminder_at"), "reminder_at"),
        recurrence=recurrence,
        owner_id=int(owner_id),
        lead_id=links.get("lead_id"),
        contact_id=links.get("contact_id"),
        company_id=links.get("company_id"),
        opportunity_id=links.get("opportunity_id"),
        source="manual",
        created_by_id=current_user.id,
    )
    if activity.status not in ACTIVITY_STATUSES:
        raise HTTPException(status_code=400, detail="Invalid status")
    session.add(activity)
    await session.flush()
    await record_activity(
        session,
        action="activity_created",
        user_id=current_user.id,
        entity_type="activities",
        entity_id=activity.id,
        description=f"{activity.type.title()}: {activity.title}",
        metadata={"due_at": due_at.isoformat() if due_at else None},
    )
    await session.commit()
    await session.refresh(activity)
    return (await serialise_many(session, [activity]))[0]


@router.get("/activities/{activity_id}")
async def get_activity(
    activity_id: int,
    session: AsyncSession = Depends(get_session),
    current_user=Depends(get_current_user),
):
    row = await _load_activity(session, activity_id, current_user)
    return (await serialise_many(session, [row]))[0]


@router.patch("/activities/{activity_id}")
async def update_activity(
    activity_id: int,
    body: dict[str, Any],
    session: AsyncSession = Depends(get_session),
    current_user=Depends(get_current_user),
):
    row = await _load_activity(session, activity_id, current_user)
    if "title" in body:
        title = (body["title"] or "").strip()
        if not title:
            raise HTTPException(status_code=400, detail="Title cannot be blank")
        row.title = title[:300]
    if "description" in body:
        row.description = body["description"]
    if "outcome" in body:
        row.outcome = body["outcome"]
    if "type" in body:
        if body["type"] not in ACTIVITY_TYPES:
            raise HTTPException(status_code=400, detail="Invalid type")
        row.type = body["type"]
    if "priority" in body:
        if body["priority"] not in ACTIVITY_PRIORITIES:
            raise HTTPException(status_code=400, detail="Invalid priority")
        row.priority = body["priority"]
    if "status" in body:
        new_status = str(body["status"])
        if new_status not in ACTIVITY_STATUSES:
            raise HTTPException(status_code=400, detail="Invalid status")
        row.status = new_status
        row.completed_at = _utcnow() if new_status == "completed" else None
    if "due_at" in body:
        row.due_at = _parse_dt(body["due_at"], "due_at")
    if "start_at" in body:
        row.start_at = _parse_dt(body["start_at"], "start_at")
    if "end_at" in body:
        row.end_at = _parse_dt(body["end_at"], "end_at")
    if "reminder_at" in body:
        row.reminder_at = _parse_dt(body["reminder_at"], "reminder_at")
        row.reminder_sent_at = None
    if "owner_id" in body:
        if not sees_all_records(current_user) and body["owner_id"] not in (None, current_user.id):
            raise HTTPException(status_code=403, detail="Only a manager can reassign activities")
        row.owner_id = int(body["owner_id"]) if body["owner_id"] else None
    links = await _validate_links(session, body)
    for field, value in links.items():
        setattr(row, field, value)

    await session.commit()
    await session.refresh(row)
    return (await serialise_many(session, [row]))[0]


async def _spawn_next_occurrence(session: AsyncSession, row: Activity) -> Activity | None:
    if row.recurrence == "none" or row.due_at is None:
        return None
    delta = {
        "daily": datetime.timedelta(days=1),
        "weekly": datetime.timedelta(days=7),
        "monthly": datetime.timedelta(days=30),
    }[row.recurrence]
    next_due = _aware(row.due_at) + delta
    key = f"recur:{row.id}:{next_due.date().isoformat()}"
    existing = (await session.execute(select(Activity.id).where(Activity.dedupe_key == key))).scalar()
    if existing is not None:
        return None
    clone = Activity(
        type=row.type,
        title=row.title,
        description=row.description,
        status="open",
        priority=row.priority,
        due_at=next_due,
        start_at=(_aware(row.start_at) + delta) if row.start_at else None,
        end_at=(_aware(row.end_at) + delta) if row.end_at else None,
        recurrence=row.recurrence,
        recurrence_parent_id=row.id,
        owner_id=row.owner_id,
        lead_id=row.lead_id,
        contact_id=row.contact_id,
        company_id=row.company_id,
        opportunity_id=row.opportunity_id,
        source="recurrence",
        created_by_id=row.created_by_id,
        dedupe_key=key,
    )
    session.add(clone)
    await session.flush()
    return clone


@router.post("/activities/{activity_id}/complete")
async def complete_activity(
    activity_id: int,
    body: dict[str, Any] | None = None,
    session: AsyncSession = Depends(get_session),
    current_user=Depends(get_current_user),
):
    body = body or {}
    row = await _load_activity(session, activity_id, current_user)
    row.status = "completed"
    row.completed_at = _utcnow()
    if body.get("outcome"):
        row.outcome = str(body["outcome"])[:300]
    spawned = await _spawn_next_occurrence(session, row)
    await record_activity(
        session,
        action="activity_completed",
        user_id=current_user.id,
        entity_type="activities",
        entity_id=row.id,
        description=f"Completed {row.type}: {row.title}",
        metadata={"outcome": row.outcome},
    )
    await session.commit()
    await session.refresh(row)
    payload = (await serialise_many(session, [row]))[0]
    payload["next_occurrence_id"] = spawned.id if spawned else None
    return payload


@router.delete("/activities/{activity_id}", status_code=204)
async def delete_activity(
    activity_id: int,
    session: AsyncSession = Depends(get_session),
    current_user=Depends(get_current_user),
):
    row = await _load_activity(session, activity_id, current_user)
    if row.source == "automation" and not sees_all_records(current_user):
        raise HTTPException(status_code=403, detail="Only a manager can delete automation-created activities")
    await session.delete(row)
    await session.commit()


# ---------------------------------------------------------------------------
# Notifications
# ---------------------------------------------------------------------------


@router.get("/crm/notifications")
async def list_notifications(
    unread_only: bool = Query(False),
    limit: int = Query(50, ge=1, le=200),
    session: AsyncSession = Depends(get_session),
    current_user=Depends(get_current_user),
):
    stmt = select(CrmNotification).where(CrmNotification.user_id == current_user.id)
    if unread_only:
        stmt = stmt.where(CrmNotification.read_at.is_(None))
    rows = list(
        (await session.execute(stmt.order_by(CrmNotification.created_at.desc()).limit(limit)))
        .scalars()
        .all()
    )
    unread = (
        await session.execute(
            select(func.count(CrmNotification.id)).where(
                CrmNotification.user_id == current_user.id, CrmNotification.read_at.is_(None)
            )
        )
    ).scalar() or 0
    return {
        "unread": unread,
        "items": [
            {
                "id": n.id,
                "title": n.title,
                "body": n.body,
                "kind": n.kind,
                "entity_type": n.entity_type,
                "entity_id": n.entity_id,
                "read_at": n.read_at.isoformat() if n.read_at else None,
                "created_at": n.created_at.isoformat() if n.created_at else None,
            }
            for n in rows
        ],
    }


@router.post("/crm/notifications/{notification_id}/read")
async def mark_notification_read(
    notification_id: int,
    session: AsyncSession = Depends(get_session),
    current_user=Depends(get_current_user),
):
    row = await session.get(CrmNotification, notification_id)
    if row is None or row.user_id != current_user.id:
        raise HTTPException(status_code=404, detail="Notification not found")
    row.read_at = _utcnow()
    await session.commit()
    return {"id": row.id, "read": True}


@router.post("/crm/notifications/read-all")
async def mark_all_read(
    session: AsyncSession = Depends(get_session), current_user=Depends(get_current_user)
):
    rows = list(
        (
            await session.execute(
                select(CrmNotification).where(
                    CrmNotification.user_id == current_user.id, CrmNotification.read_at.is_(None)
                )
            )
        )
        .scalars()
        .all()
    )
    for row in rows:
        row.read_at = _utcnow()
    await session.commit()
    return {"marked": len(rows)}


# ---------------------------------------------------------------------------
# Email templates
# ---------------------------------------------------------------------------

_ALLOWED_TOKENS = {
    "first_name",
    "last_name",
    "full_name",
    "company_name",
    "job_title",
    "email",
    "lead_source",
    "opportunity_name",
    "owner_name",
    "my_name",
}


def _render(text: str, values: dict[str, str]) -> str:
    import re

    def repl(match: re.Match[str]) -> str:
        token = match.group(1).strip()
        return values.get(token, "")

    return re.sub(r"\{\{\s*([a-zA-Z0-9_]+)\s*\}\}", repl, text or "")


def _serialise_template(row: EmailTemplate) -> dict[str, Any]:
    return {
        "id": row.id,
        "name": row.name,
        "subject": row.subject,
        "body": row.body,
        "category": row.category,
        "is_shared": row.is_shared,
        "usage_count": row.usage_count,
        "created_at": row.created_at.isoformat() if row.created_at else None,
    }


@router.get("/email-templates")
async def list_templates(
    category: str = Query(""),
    session: AsyncSession = Depends(get_session),
    current_user=Depends(get_current_user),
):
    stmt = select(EmailTemplate)
    if category:
        stmt = stmt.where(EmailTemplate.category == category)
    rows = list((await session.execute(stmt.order_by(EmailTemplate.name))).scalars().all())
    return {"items": [_serialise_template(r) for r in rows], "tokens": sorted(_ALLOWED_TOKENS)}


@router.post("/email-templates", status_code=201)
async def create_template(
    body: dict[str, Any],
    session: AsyncSession = Depends(get_session),
    current_user=Depends(get_current_user),
):
    name = (body.get("name") or "").strip()
    subject = (body.get("subject") or "").strip()
    body_text = body.get("body") or ""
    if not name or not subject:
        raise HTTPException(status_code=400, detail="Template name and subject are required")
    row = EmailTemplate(
        name=name[:200],
        subject=subject[:300],
        body=str(body_text),
        category=body.get("category"),
        is_shared=bool(body.get("is_shared", True)),
        created_by_id=current_user.id,
    )
    session.add(row)
    await session.commit()
    await session.refresh(row)
    return _serialise_template(row)


@router.patch("/email-templates/{template_id}")
async def update_template(
    template_id: int,
    body: dict[str, Any],
    session: AsyncSession = Depends(get_session),
    current_user=Depends(get_current_user),
):
    row = await session.get(EmailTemplate, template_id)
    if row is None:
        raise HTTPException(status_code=404, detail="Template not found")
    for field in ("name", "subject", "body", "category"):
        if field in body:
            setattr(row, field, body[field])
    if "is_shared" in body:
        row.is_shared = bool(body["is_shared"])
    await session.commit()
    return _serialise_template(row)


@router.delete("/email-templates/{template_id}", status_code=204)
async def delete_template(
    template_id: int,
    session: AsyncSession = Depends(get_session),
    current_user=Depends(get_current_user),
):
    row = await session.get(EmailTemplate, template_id)
    if row is None:
        raise HTTPException(status_code=404, detail="Template not found")
    await session.delete(row)
    await session.commit()


@router.post("/email-templates/{template_id}/preview")
async def preview_template(
    template_id: int,
    body: dict[str, Any] | None = None,
    session: AsyncSession = Depends(get_session),
    current_user=Depends(get_current_user),
):
    """Render a template against a real record. Nothing is sent."""
    row = await session.get(EmailTemplate, template_id)
    if row is None:
        raise HTTPException(status_code=404, detail="Template not found")
    body = body or {}
    values: dict[str, str] = {"my_name": current_user.full_name or current_user.username}

    if body.get("contact_id"):
        contact = await session.get(Contact, int(body["contact_id"]))
        if contact is None:
            raise HTTPException(status_code=404, detail="Contact not found")
        values.update(
            {
                "first_name": contact.first_name or "",
                "last_name": contact.last_name or "",
                "full_name": contact.display_name,
                "company_name": contact.company_name or "",
                "job_title": contact.job_title or "",
                "email": contact.email or "",
            }
        )
    if body.get("lead_id"):
        lead = await session.get(Lead, int(body["lead_id"]))
        if lead is None:
            raise HTTPException(status_code=404, detail="Lead not found")
        values.update(
            {
                "first_name": lead.first_name or "",
                "last_name": lead.last_name or "",
                "full_name": lead.display_name,
                "company_name": lead.company_name or "",
                "job_title": lead.job_title or "",
                "email": lead.email or "",
                "lead_source": lead.lead_source or "",
            }
        )
    if body.get("opportunity_id"):
        opp = await session.get(Opportunity, int(body["opportunity_id"]))
        if opp is None:
            raise HTTPException(status_code=404, detail="Opportunity not found")
        values["opportunity_name"] = opp.name

    return {
        "subject": _render(row.subject, values),
        "body": _render(row.body, values),
        "missing_tokens": [
            token
            for token in set(__import__("re").findall(r"\{\{\s*([a-zA-Z0-9_]+)\s*\}\}", row.subject + row.body))
            if not values.get(token)
        ],
    }


@router.post("/email-templates/{template_id}/log-send", status_code=201)
async def log_template_send(
    template_id: int,
    body: dict[str, Any],
    session: AsyncSession = Depends(get_session),
    current_user=Depends(get_current_user),
):
    """Record that a user copied/sent this message — no delivery is implied."""
    row = await session.get(EmailTemplate, template_id)
    if row is None:
        raise HTTPException(status_code=404, detail="Template not found")
    links = await _validate_links(session, body)
    if not any(links.values()):
        raise HTTPException(status_code=400, detail="Link the activity to a record")
    activity = Activity(
        type="email",
        title=str(body.get("subject") or row.subject)[:300],
        description=body.get("body") or row.body,
        status="completed",
        completed_at=_utcnow(),
        due_at=_utcnow(),
        owner_id=current_user.id,
        lead_id=links.get("lead_id"),
        contact_id=links.get("contact_id"),
        company_id=links.get("company_id"),
        opportunity_id=links.get("opportunity_id"),
        source="manual",
        created_by_id=current_user.id,
    )
    session.add(activity)
    row.usage_count = (row.usage_count or 0) + 1
    await record_activity(
        session,
        action="email_logged",
        user_id=current_user.id,
        entity_type="activities",
        entity_id=activity.id,
        description=f"Logged email from template '{row.name}' (delivery not tracked)",
    )
    await session.commit()
    await session.refresh(activity)
    return {
        "activity_id": activity.id,
        "delivery_tracked": False,
        "note": "Logged manually. Delivery, replies and clicks require a configured email provider.",
    }


# ---------------------------------------------------------------------------
# Reminder sweep (also called by the scheduler)
# ---------------------------------------------------------------------------


@router.post("/activities/reminders/dispatch")
async def dispatch_reminders(
    session: AsyncSession = Depends(get_session),
    current_user=Depends(get_current_user),
):
    """Create in-app notifications for activities whose reminder is due."""
    now = _utcnow()
    rows = list(
        (
            await session.execute(
                select(Activity).where(
                    Activity.reminder_at.isnot(None),
                    Activity.reminder_at <= now,
                    Activity.reminder_sent_at.is_(None),
                    Activity.status.in_(_OPEN_STATUSES),
                )
            )
        )
        .scalars()
        .all()
    )
    for row in rows:
        target = row.owner_id or current_user.id
        session.add(
            CrmNotification(
                user_id=target,
                title=f"Reminder: {row.title}"[:200],
                body=f"{row.type.title()} due {row.due_at.isoformat() if row.due_at else 'soon'}",
                kind="reminder",
                entity_type="activity",
                entity_id=row.id,
            )
        )
        row.reminder_sent_at = now
    await session.commit()
    return {"created": len(rows)}
