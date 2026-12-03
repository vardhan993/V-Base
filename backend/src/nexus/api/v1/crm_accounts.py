"""Accounts (existing Companies) and the unified record timeline.

Accounts are *not* a new table: a V-Base company already is an organisation,
and duplicating it would split the imported contact intelligence. These
endpoints add the CRM view over ``companies`` — owner, parent/subsidiary link,
open pipeline, outstanding work — plus the relationship panel a salesperson
needs when they open an account.
"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from nexus.api.deps import get_current_user
from nexus.core.audit import record_audit, snapshot
from nexus.core.db import get_session
from nexus.core.permissions import can_view_owner
from nexus.database import (
    Activity,
    ActivityLog,
    Call,
    Company,
    Contact,
    EmailMessage,
    Lead,
    Note,
    Opportunity,
    OwnerAssignment,
    PipelineStage,
    User,
)

router = APIRouter(tags=["crm-accounts"])


async def _user_names(session: AsyncSession, ids: set[int]) -> dict[int, str]:
    if not ids:
        return {}
    rows = await session.execute(select(User.id, User.full_name, User.username).where(User.id.in_(ids)))
    return {r[0]: (r[1] or r[2]) for r in rows.all()}


@router.get("/crm/accounts")
async def list_accounts(
    q: str = Query("", max_length=200),
    industry: str = Query("", max_length=200),
    owner_id: int | None = Query(None),
    min_employees: int | None = Query(None, ge=0),
    has_open_deals: bool | None = Query(None),
    page: int = Query(1, ge=1),
    page_size: int = Query(50, ge=1, le=200),
    session: AsyncSession = Depends(get_session),
    current_user=Depends(get_current_user),
):
    stmt = select(Company).where(Company.is_archived.is_(False))
    if q:
        like = f"%{q}%"
        stmt = stmt.where(or_(Company.name.ilike(like), Company.domain.ilike(like)))
    if industry:
        stmt = stmt.where(Company.industry.ilike(f"%{industry}%"))
    if owner_id is not None:
        stmt = stmt.where(Company.owner_id == owner_id)
    if min_employees is not None:
        stmt = stmt.where(Company.employee_count >= min_employees)
    if has_open_deals is not None:
        open_ids = select(Opportunity.account_id).where(
            Opportunity.status == "open", Opportunity.account_id.isnot(None)
        )
        stmt = stmt.where(Company.id.in_(open_ids) if has_open_deals else Company.id.notin_(open_ids))

    total = int((await session.execute(select(func.count()).select_from(stmt.subquery()))).scalar() or 0)
    companies = list(
        (
            await session.execute(
                stmt.order_by(Company.name).offset((page - 1) * page_size).limit(page_size)
            )
        )
        .scalars()
        .all()
    )
    ids = [c.id for c in companies]
    owners = await _user_names(session, {c.owner_id for c in companies if c.owner_id})

    contact_counts = dict(
        (
            await session.execute(
                select(Contact.company_id, func.count(Contact.id))
                .where(Contact.company_id.in_(ids), Contact.is_archived.is_(False))
                .group_by(Contact.company_id)
            )
        ).all()
    ) if ids else {}
    deal_rows = (
        await session.execute(
            select(
                Opportunity.account_id,
                func.count(Opportunity.id),
                func.coalesce(func.sum(Opportunity.amount), 0),
            )
            .where(Opportunity.account_id.in_(ids), Opportunity.status == "open", Opportunity.is_archived.is_(False))
            .group_by(Opportunity.account_id)
        )
    ).all() if ids else []
    deals = {r[0]: {"open_deals": int(r[1]), "open_value": float(r[2] or 0)} for r in deal_rows}
    task_rows = (
        await session.execute(
            select(Activity.company_id, func.count(Activity.id))
            .where(
                Activity.company_id.in_(ids),
                Activity.status.in_(["open", "in_progress"]),
            )
            .group_by(Activity.company_id)
        )
    ).all() if ids else []
    tasks = {r[0]: int(r[1]) for r in task_rows}

    return {
        "items": [
            {
                "id": c.id,
                "name": c.name,
                "domain": c.domain,
                "website": c.website,
                "industry": c.industry,
                "employee_count": c.employee_count,
                "city": c.city,
                "country": c.country,
                "company_status": c.company_status,
                "owner_id": c.owner_id,
                "owner_name": owners.get(c.owner_id) if c.owner_id else None,
                "parent_company_id": c.parent_company_id,
                "contacts": contact_counts.get(c.id, 0),
                "open_deals": deals.get(c.id, {}).get("open_deals", 0),
                "open_value": deals.get(c.id, {}).get("open_value", 0.0),
                "outstanding_activities": tasks.get(c.id, 0),
                "data_quality_score": c.data_quality_score,
                "updated_at": c.updated_at.isoformat() if c.updated_at else None,
            }
            for c in companies
        ],
        "total": total,
        "page": page,
        "page_size": page_size,
    }


@router.get("/crm/accounts/{company_id}")
async def account_detail(
    company_id: int,
    session: AsyncSession = Depends(get_session),
    current_user=Depends(get_current_user),
):
    company = await session.get(Company, company_id)
    if company is None:
        raise HTTPException(status_code=404, detail="Account not found")

    contacts = list(
        (
            await session.execute(
                select(Contact)
                .where(Contact.company_id == company.id, Contact.is_archived.is_(False))
                .order_by(Contact.full_name)
                .limit(200)
            )
        )
        .scalars()
        .all()
    )
    open_deals = list(
        (
            await session.execute(
                select(Opportunity)
                .where(
                    Opportunity.account_id == company.id,
                    Opportunity.status == "open",
                    Opportunity.is_archived.is_(False),
                )
                .order_by(Opportunity.amount.desc())
            )
        )
        .scalars()
        .all()
    )
    closed_deals = list(
        (
            await session.execute(
                select(Opportunity)
                .where(Opportunity.account_id == company.id, Opportunity.status.in_(["won", "lost"]))
                .order_by(Opportunity.closed_at.desc())
                .limit(50)
            )
        )
        .scalars()
        .all()
    )
    outstanding = list(
        (
            await session.execute(
                select(Activity)
                .where(
                    Activity.company_id == company.id,
                    Activity.status.in_(["open", "in_progress"]),
                )
                .order_by(Activity.due_at.asc().nulls_last())
                .limit(100)
            )
        )
        .scalars()
        .all()
    )
    parent = await session.get(Company, company.parent_company_id) if company.parent_company_id else None
    children = list(
        (
            await session.execute(
                select(Company.id, Company.name).where(Company.parent_company_id == company.id)
            )
        ).all()
    )
    owners = await _user_names(session, {company.owner_id} if company.owner_id else set())
    stage_rows = (
        await session.execute(select(PipelineStage.id, PipelineStage.name))
    ).all()
    stages = {r[0]: r[1] for r in stage_rows}

    return {
        "id": company.id,
        "name": company.name,
        "domain": company.domain,
        "website": company.website,
        "industry": company.industry,
        "employee_count": company.employee_count,
        "company_size": company.company_size,
        "city": company.city,
        "country": company.country,
        "company_status": company.company_status,
        "notes": company.notes,
        "owner_id": company.owner_id,
        "owner_name": owners.get(company.owner_id) if company.owner_id else None,
        "parent": {"id": parent.id, "name": parent.name} if parent else None,
        "subsidiaries": [{"id": row[0], "name": row[1]} for row in children],
        "contacts": [
            {
                "id": c.id,
                "name": c.display_name,
                "job_title": c.job_title,
                "email": c.email,
                "phone": c.phone,
                "stage": c.stage,
                "decision_role": c.decision_role,
                "do_not_contact": c.do_not_contact,
            }
            for c in contacts
        ],
        "open_opportunities": [
            {
                "id": o.id,
                "name": o.name,
                "amount": float(o.amount or 0),
                "currency": o.currency,
                "probability": o.probability,
                "weighted_value": round(float(o.amount or 0) * int(o.probability or 0) / 100, 2),
                "stage_name": stages.get(o.stage_id),
                "expected_close_date": o.expected_close_date.isoformat() if o.expected_close_date else None,
            }
            for o in open_deals
        ],
        "closed_opportunities": [
            {
                "id": o.id,
                "name": o.name,
                "amount": float(o.amount or 0),
                "status": o.status,
                "loss_reason": o.loss_reason,
                "closed_at": o.closed_at.isoformat() if o.closed_at else None,
            }
            for o in closed_deals
        ],
        "outstanding_activities": [
            {
                "id": a.id,
                "type": a.type,
                "title": a.title,
                "due_at": a.due_at.isoformat() if a.due_at else None,
                "priority": a.priority,
            }
            for a in outstanding
        ],
        "totals": {
            "contacts": len(contacts),
            "open_pipeline": round(sum(float(o.amount or 0) for o in open_deals), 2),
            "weighted_pipeline": round(
                sum(float(o.amount or 0) * int(o.probability or 0) / 100 for o in open_deals), 2
            ),
            "won_value": round(
                sum(float(o.amount or 0) for o in closed_deals if o.status == "won"), 2
            ),
        },
    }


@router.patch("/crm/accounts/{company_id}")
async def update_account(
    company_id: int,
    body: dict[str, Any],
    session: AsyncSession = Depends(get_session),
    current_user=Depends(get_current_user),
):
    company = await session.get(Company, company_id)
    if company is None:
        raise HTTPException(status_code=404, detail="Account not found")
    before = snapshot(company, ["owner_id", "parent_company_id", "company_status", "industry"])
    if "owner_id" in body:
        owner_id = body["owner_id"]
        owner_id = int(owner_id) if owner_id is not None else None
        if owner_id is not None and await session.get(User, owner_id) is None:
            raise HTTPException(status_code=404, detail="Owner not found")
        if company.owner_id != owner_id:
            session.add(
                OwnerAssignment(
                    entity_type="company",
                    entity_id=company.id,
                    from_user_id=company.owner_id,
                    to_user_id=owner_id,
                    changed_by_id=current_user.id,
                )
            )
        company.owner_id = owner_id
    if "parent_company_id" in body:
        parent_id = body["parent_company_id"]
        parent_id = int(parent_id) if parent_id is not None else None
        if parent_id == company.id:
            raise HTTPException(status_code=400, detail="An account cannot be its own parent")
        if parent_id is not None and await session.get(Company, parent_id) is None:
            raise HTTPException(status_code=404, detail="Parent account not found")
        company.parent_company_id = parent_id
    for field in ("company_status", "industry"):
        if field in body:
            setattr(company, field, body[field])
    await record_audit(
        session,
        action="update",
        entity_type="company",
        entity_id=company.id,
        user_id=current_user.id,
        before=before,
        after=snapshot(company, ["owner_id", "parent_company_id", "company_status", "industry"]),
    )
    await session.commit()
    return {"id": company.id, "owner_id": company.owner_id, "parent_company_id": company.parent_company_id}


# ---------------------------------------------------------------------------
# Unified timeline
# ---------------------------------------------------------------------------

_TIMELINE_ENTITIES = {
    "lead": (Lead, Activity.lead_id, "leads"),
    "contact": (Contact, Activity.contact_id, "contacts"),
    "company": (Company, Activity.company_id, "companies"),
    "opportunity": (Opportunity, Activity.opportunity_id, "opportunities"),
}


@router.get("/crm/timeline/{entity_type}/{entity_id}")
async def record_timeline(
    entity_type: str,
    entity_id: int,
    limit: int = Query(100, ge=1, le=300),
    session: AsyncSession = Depends(get_session),
    current_user=Depends(get_current_user),
):
    """Everything that happened to one record, merged newest-first.

    Sources: activities, logged calls, notes, email records written by a
    configured provider, and the audit/activity ledger. Entries only exist
    because something real was recorded — nothing is synthesised.
    """
    if entity_type not in _TIMELINE_ENTITIES:
        raise HTTPException(status_code=400, detail="Unsupported entity type")
    model, activity_column, log_entity = _TIMELINE_ENTITIES[entity_type]
    record = await session.get(model, entity_id)
    if record is None:
        raise HTTPException(status_code=404, detail="Record not found")
    if entity_type == "opportunity" and not can_view_owner(current_user, record.owner_id):
        raise HTTPException(status_code=404, detail="Record not found")
    if entity_type == "lead" and not can_view_owner(current_user, record.owner_id):
        raise HTTPException(status_code=404, detail="Record not found")

    entries: list[dict[str, Any]] = []

    activities = list(
        (
            await session.execute(
                select(Activity).where(activity_column == entity_id).order_by(Activity.created_at.desc()).limit(limit)
            )
        )
        .scalars()
        .all()
    )
    owner_names = await _user_names(session, {a.owner_id for a in activities if a.owner_id})
    for a in activities:
        entries.append(
            {
                "kind": "activity",
                "subtype": a.type,
                "id": a.id,
                "title": a.title,
                "body": a.description,
                "status": a.status,
                "outcome": a.outcome,
                "actor": owner_names.get(a.owner_id) if a.owner_id else None,
                "at": (a.due_at if a.type in {"meeting", "call"} and a.due_at else a.created_at).isoformat()
                if (a.due_at or a.created_at)
                else None,
            }
        )

    if entity_type in {"contact", "company"}:
        call_stmt = select(Call).where(
            Call.contact_id == entity_id if entity_type == "contact" else Call.company_id == entity_id
        )
        calls = list((await session.execute(call_stmt.order_by(Call.created_at.desc()).limit(limit))).scalars().all())
        for c in calls:
            entries.append(
                {
                    "kind": "call",
                    "subtype": c.direction,
                    "id": c.id,
                    "title": f"{c.direction.title()} call — {c.outcome}",
                    "body": c.notes,
                    "status": c.outcome,
                    "outcome": c.outcome,
                    "actor": None,
                    "at": c.created_at.isoformat() if c.created_at else None,
                }
            )

    note_column = {
        "contact": Note.contact_id,
        "company": Note.company_id,
        "lead": Note.lead_id,
    }.get(entity_type)
    if note_column is not None:
        notes = list(
            (
                await session.execute(
                    select(Note).where(note_column == entity_id).order_by(Note.created_at.desc()).limit(limit)
                )
            )
            .scalars()
            .all()
        )
        for n in notes:
            entries.append(
                {
                    "kind": "note",
                    "subtype": "pinned" if n.pinned else "note",
                    "id": n.id,
                    "title": "Note",
                    "body": n.body,
                    "status": None,
                    "outcome": None,
                    "actor": None,
                    "at": n.created_at.isoformat() if n.created_at else None,
                }
            )

    if entity_type == "contact":
        mails = list(
            (
                await session.execute(
                    select(EmailMessage)
                    .where(EmailMessage.contact_id == entity_id)
                    .order_by(EmailMessage.sent_at.desc())
                    .limit(limit)
                )
            )
            .scalars()
            .all()
        )
        for m in mails:
            entries.append(
                {
                    "kind": "email",
                    "subtype": m.status,
                    "id": m.id,
                    "title": f"Email: {m.subject or '(no subject)'}",
                    "body": m.body_preview,
                    "status": m.status,
                    "outcome": None,
                    "actor": None,
                    "at": m.sent_at.isoformat() if m.sent_at else None,
                }
            )

    logs = list(
        (
            await session.execute(
                select(ActivityLog)
                .where(ActivityLog.entity_type == log_entity, ActivityLog.entity_id == entity_id)
                .order_by(ActivityLog.created_at.desc())
                .limit(limit)
            )
        )
        .scalars()
        .all()
    )
    log_actors = await _user_names(session, {log.user_id for log in logs if log.user_id})
    for log in logs:
        entries.append(
            {
                "kind": "audit",
                "subtype": log.action,
                "id": log.id,
                "title": log.action.replace("_", " ").title(),
                "body": log.description,
                "status": None,
                "outcome": None,
                "actor": log_actors.get(log.user_id) if log.user_id else None,
                "at": log.created_at.isoformat() if log.created_at else None,
            }
        )

    entries.sort(key=lambda e: e["at"] or "", reverse=True)
    return {"entity_type": entity_type, "entity_id": entity_id, "entries": entries[:limit]}
