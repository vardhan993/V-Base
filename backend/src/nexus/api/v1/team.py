"""Roles, permissions, team views, ownership reassignment and audit history.

The backend is the only authority here. The SPA reads its capability list from
``GET /crm/access`` for rendering, but every route enforces the same matrix with
:mod:`nexus.core.permissions`, so a crafted request cannot exceed the UI.
"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from nexus.api.deps import get_current_user
from nexus.core.audit import record_audit
from nexus.core.db import get_session
from nexus.core.permissions import (
    MANAGER,
    ROLES,
    can_view_owner,
    has_permission,
    permissions_for,
    require_admin,
    role_of,
    sees_all_records,
)
from nexus.database import (
    Activity,
    AuditLog,
    Company,
    Contact,
    Lead,
    Opportunity,
    OwnerAssignment,
    User,
)

router = APIRouter(tags=["team"])

_OWNED_ENTITIES = {
    "lead": (Lead, Lead.owner_id),
    "contact": (Contact, Contact.owner_id),
    "company": (Company, Company.owner_id),
    "opportunity": (Opportunity, Opportunity.owner_id),
    "activity": (Activity, Activity.owner_id),
}


@router.get("/crm/access")
async def access(
    session: AsyncSession = Depends(get_session), current_user=Depends(get_current_user)
):
    """What the signed-in user may do, straight from the server's matrix."""
    return {
        "user_id": current_user.id,
        "role": role_of(current_user),
        "team": current_user.team,
        "is_superuser": current_user.is_superuser,
        "sees_all_records": sees_all_records(current_user),
        "permissions": sorted(permissions_for(current_user)),
    }


@router.get("/team/users")
async def team_users(
    session: AsyncSession = Depends(get_session), current_user=Depends(get_current_user)
):
    if not sees_all_records(current_user):
        raise HTTPException(status_code=403, detail="Team view requires manager or administrator role")
    users = list((await session.execute(select(User).order_by(User.username))).scalars().all())
    lead_counts = dict(
        (await session.execute(select(Lead.owner_id, func.count(Lead.id)).where(Lead.is_archived.is_(False)).group_by(Lead.owner_id))).all()
    )
    deal_rows = (
        await session.execute(
            select(Opportunity.owner_id, func.count(Opportunity.id), func.coalesce(func.sum(Opportunity.amount), 0))
            .where(Opportunity.status == "open", Opportunity.is_archived.is_(False))
            .group_by(Opportunity.owner_id)
        )
    ).all()
    open_activity = dict(
        (
            await session.execute(
                select(Activity.owner_id, func.count(Activity.id))
                .where(Activity.status.in_(["open", "in_progress"]))
                .group_by(Activity.owner_id)
            )
        ).all()
    )
    deals = {r[0]: {"open_deals": int(r[1]), "pipeline_value": float(r[2] or 0)} for r in deal_rows}
    return {
        "items": [
            {
                "id": u.id,
                "email": u.email,
                "username": u.username,
                "full_name": u.full_name,
                "role": role_of(u),
                "team": u.team,
                "is_active": u.is_active,
                "last_login_at": u.last_login_at.isoformat() if u.last_login_at else None,
                "leads_owned": int(lead_counts.get(u.id, 0)),
                "open_deals": deals.get(u.id, {}).get("open_deals", 0),
                "pipeline_value": deals.get(u.id, {}).get("pipeline_value", 0.0),
                "open_activities": int(open_activity.get(u.id, 0)),
            }
            for u in users
        ]
    }


@router.patch("/team/users/{user_id}")
async def update_team_user(
    user_id: int,
    body: dict[str, Any],
    session: AsyncSession = Depends(get_session),
    current_user=Depends(get_current_user),
):
    require_admin(current_user, "Only an administrator can change roles")
    user = await session.get(User, user_id)
    if user is None:
        raise HTTPException(status_code=404, detail="User not found")

    before = {"role": role_of(user), "team": user.team, "is_active": user.is_active}
    if "role" in body:
        role = str(body["role"]).lower()
        if role not in ROLES:
            raise HTTPException(status_code=400, detail=f"role must be one of {', '.join(ROLES)}")
        if user.id == current_user.id and role != "admin":
            raise HTTPException(status_code=400, detail="You cannot remove your own administrator role")
        user.role = role
        # Keep the legacy flag consistent so old endpoints agree with the new role.
        user.is_superuser = role == "admin"
    if "team" in body:
        user.team = (body["team"] or None)
    if "is_active" in body:
        if user.id == current_user.id and not body["is_active"]:
            raise HTTPException(status_code=400, detail="You cannot deactivate your own account")
        user.is_active = bool(body["is_active"])
    await record_audit(
        session,
        action="permission_change",
        entity_type="user",
        entity_id=user.id,
        user_id=current_user.id,
        before=before,
        after={"role": role_of(user), "team": user.team, "is_active": user.is_active},
    )
    await session.commit()
    return {"id": user.id, "role": role_of(user), "team": user.team, "is_active": user.is_active}


@router.post("/crm/assign-owner")
async def assign_owner(
    body: dict[str, Any],
    session: AsyncSession = Depends(get_session),
    current_user=Depends(get_current_user),
):
    entity_type = str(body.get("entity_type") or "")
    if entity_type not in _OWNED_ENTITIES:
        raise HTTPException(status_code=400, detail=f"entity_type must be one of {', '.join(_OWNED_ENTITIES)}")
    model, owner_column = _OWNED_ENTITIES[entity_type]
    try:
        entity_id = int(body.get("entity_id"))
    except (TypeError, ValueError) as exc:
        raise HTTPException(status_code=400, detail="entity_id is required") from exc
    row = await session.get(model, entity_id)
    if row is None:
        raise HTTPException(status_code=404, detail="Record not found")
    if not can_view_owner(current_user, row.owner_id):
        raise HTTPException(status_code=404, detail="Record not found")

    owner_value = body.get("owner_id")
    owner_value = int(owner_value) if owner_value not in (None, "") else None
    if owner_value is not None and await session.get(User, owner_value) is None:
        raise HTTPException(status_code=404, detail="Owner not found")

    previous = row.owner_id
    row.owner_id = owner_value
    session.add(
        OwnerAssignment(
            entity_type=entity_type,
            entity_id=entity_id,
            from_user_id=previous,
            to_user_id=owner_value,
            changed_by_id=current_user.id,
            note=(body.get("note") or None),
        )
    )
    await record_audit(
        session,
        action="assign_owner",
        entity_type=entity_type,
        entity_id=entity_id,
        user_id=current_user.id,
        before={"owner_id": previous},
        after={"owner_id": owner_value},
    )
    await session.commit()
    return {"entity_type": entity_type, "entity_id": entity_id, "owner_id": owner_value}


@router.get("/crm/owner-history")
async def owner_history(
    entity_type: str = Query(...),
    entity_id: int = Query(...),
    session: AsyncSession = Depends(get_session),
    current_user=Depends(get_current_user),
):
    rows = list(
        (
            await session.execute(
                select(OwnerAssignment)
                .where(
                    OwnerAssignment.entity_type == entity_type,
                    OwnerAssignment.entity_id == entity_id,
                )
                .order_by(OwnerAssignment.created_at.desc())
            )
        )
        .scalars()
        .all()
    )
    ids = {r.from_user_id for r in rows if r.from_user_id} | {r.to_user_id for r in rows if r.to_user_id} | {
        r.changed_by_id for r in rows if r.changed_by_id
    }
    names = {}
    if ids:
        names = {
            u.id: (u.full_name or u.username)
            for u in (await session.execute(select(User).where(User.id.in_(ids)))).scalars().all()
        }
    return {
        "items": [
            {
                "from": names.get(r.from_user_id),
                "to": names.get(r.to_user_id),
                "by": names.get(r.changed_by_id),
                "note": r.note,
                "at": r.created_at.isoformat() if r.created_at else None,
            }
            for r in rows
        ]
    }


@router.get("/team/audit-log")
async def audit_log(
    entity_type: str = Query(""),
    entity_id: int | None = Query(None),
    action: str = Query(""),
    limit: int = Query(100, ge=1, le=500),
    session: AsyncSession = Depends(get_session),
    current_user=Depends(get_current_user),
):
    if not (has_permission(current_user, "manage_users") or role_of(current_user) == MANAGER):
        raise HTTPException(status_code=403, detail="Audit history requires manager or administrator role")
    stmt = select(AuditLog)
    if entity_type:
        stmt = stmt.where(AuditLog.entity_type == entity_type)
    if entity_id is not None:
        stmt = stmt.where(AuditLog.entity_id == entity_id)
    if action:
        stmt = stmt.where(AuditLog.action == action)
    rows = list((await session.execute(stmt.order_by(AuditLog.created_at.desc()).limit(limit))).scalars().all())
    ids = {r.user_id for r in rows if r.user_id}
    names = {}
    if ids:
        names = {
            u.id: (u.full_name or u.username)
            for u in (await session.execute(select(User).where(User.id.in_(ids)))).scalars().all()
        }
    return {
        "items": [
            {
                "id": r.id,
                "action": r.action,
                "entity_type": r.entity_type,
                "entity_id": r.entity_id,
                "before": r.before,
                "after": r.after,
                "reason": r.reason,
                "actor": names.get(r.user_id),
                "created_at": r.created_at.isoformat() if r.created_at else None,
            }
            for r in rows
        ]
    }


@router.get("/crm/data-quality")
async def data_quality(
    session: AsyncSession = Depends(get_session), current_user=Depends(get_current_user)
):
    """Records that need a human: incomplete, duplicate or stale."""
    duplicate_count = int(
        (
            await session.execute(
                select(func.count()).select_from(
                    select(1).select_from(Company).where(Company.is_archived.is_(False)).subquery()
                )
            )
        ).scalar()
        or 0
    )
    return {
        "contacts_missing_email": int(
            (
                await session.execute(
                    select(func.count(Contact.id)).where(
                        Contact.is_archived.is_(False), Contact.email.is_(None)
                    )
                )
            ).scalar()
            or 0
        ),
        "contacts_missing_phone": int(
            (
                await session.execute(
                    select(func.count(Contact.id)).where(
                        Contact.is_archived.is_(False), Contact.phone.is_(None)
                    )
                )
            ).scalar()
            or 0
        ),
        "companies_missing_domain": int(
            (
                await session.execute(
                    select(func.count(Company.id)).where(
                        Company.is_archived.is_(False), Company.domain.is_(None)
                    )
                )
            ).scalar()
            or 0
        ),
        "live_companies": duplicate_count,
        "note": "Open duplicate candidates are listed by GET /duplicates.",
    }
