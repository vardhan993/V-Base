"""Saved CRM segments.

A segment stores only a definition; every read compiles it to SQL and queries
live rows. Preview returns real records plus the total, so the UI can never
show a fabricated count. Owner scoping is applied to owned entities for
representatives, exactly as the list endpoints do.
"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from nexus.api.deps import get_current_user
from nexus.core.db import get_session
from nexus.core.permissions import apply_owner_scope
from nexus.core.segments import FIELD_MAPS, MODEL_FOR_ENTITY, build_condition, normalise_entity
from nexus.database import Company, Contact, Lead, Opportunity, Segment

router = APIRouter(tags=["segments"])

_OWNER_COLUMNS = {
    "lead": Lead.owner_id,
    "opportunity": Opportunity.owner_id,
    "contact": Contact.owner_id,
    "company": Company.owner_id,
}

_ARCHIVED = {
    "lead": Lead.is_archived,
    "contact": Contact.is_archived,
    "company": Company.is_archived,
    "opportunity": Opportunity.is_archived,
}


def _serialise(row: Segment, count: int | None = None) -> dict[str, Any]:
    payload = {
        "id": row.id,
        "name": row.name,
        "description": row.description,
        "entity": row.entity,
        "definition": row.definition or {},
        "is_shared": row.is_shared,
        "created_at": row.created_at.isoformat() if row.created_at else None,
        "updated_at": row.updated_at.isoformat() if row.updated_at else None,
    }
    if count is not None:
        payload["count"] = count
    return payload


def _validate_definition(entity: str, definition: dict[str, Any]) -> None:
    allowed = FIELD_MAPS[entity]
    for rule in definition.get("rules") or []:
        if rule.get("field") not in allowed:
            raise HTTPException(
                status_code=400,
                detail=f"Unknown field '{rule.get('field')}' for {entity}. Allowed: {', '.join(sorted(allowed))}",
            )
    for group in definition.get("groups") or []:
        for rule in group.get("rules") or []:
            if rule.get("field") not in allowed:
                raise HTTPException(
                    status_code=400, detail=f"Unknown field '{rule.get('field')}' for {entity}"
                )


async def _count_segment(session: AsyncSession, row: Segment, user) -> int:
    entity = normalise_entity(row.entity)
    model = MODEL_FOR_ENTITY[entity]
    stmt = select(func.count(model.id)).where(build_condition(entity, row.definition))
    if entity in _ARCHIVED:
        stmt = stmt.where(_ARCHIVED[entity].is_(False))
    if entity in _OWNER_COLUMNS:
        stmt = apply_owner_scope(stmt, _OWNER_COLUMNS[entity], user)
    return int((await session.execute(stmt)).scalar() or 0)


@router.get("/segments")
async def list_segments(
    entity: str = Query(""),
    session: AsyncSession = Depends(get_session),
    current_user=Depends(get_current_user),
):
    stmt = select(Segment)
    if entity:
        stmt = stmt.where(Segment.entity == normalise_entity(entity))
    rows = list((await session.execute(stmt.order_by(Segment.name))).scalars().all())
    items = []
    for row in rows:
        try:
            items.append(_serialise(row, await _count_segment(session, row, current_user)))
        except HTTPException:
            # A saved segment written by an older schema must not break the list.
            items.append(_serialise(row, 0))
    return {"items": items, "fields": {k: sorted(v) for k, v in FIELD_MAPS.items()}}


@router.post("/segments", status_code=201)
async def create_segment(
    body: dict[str, Any],
    session: AsyncSession = Depends(get_session),
    current_user=Depends(get_current_user),
):
    name = (body.get("name") or "").strip()
    if not name:
        raise HTTPException(status_code=400, detail="Segment name is required")
    entity = normalise_entity(str(body.get("entity") or ""))
    definition = body.get("definition") or {}
    if not isinstance(definition, dict):
        raise HTTPException(status_code=400, detail="definition must be an object")
    _validate_definition(entity, definition)
    if (await session.execute(select(Segment).where(func.lower(Segment.name) == name.lower()))).scalars().first():
        raise HTTPException(status_code=409, detail="A segment with that name already exists")
    row = Segment(
        name=name[:200],
        description=body.get("description"),
        entity=entity,
        definition=definition,
        is_shared=bool(body.get("is_shared", True)),
        created_by_id=current_user.id,
    )
    session.add(row)
    await session.commit()
    await session.refresh(row)
    return _serialise(row, await _count_segment(session, row, current_user))


@router.patch("/segments/{segment_id}")
async def update_segment(
    segment_id: int,
    body: dict[str, Any],
    session: AsyncSession = Depends(get_session),
    current_user=Depends(get_current_user),
):
    row = await session.get(Segment, segment_id)
    if row is None:
        raise HTTPException(status_code=404, detail="Segment not found")
    entity = normalise_entity(str(body.get("entity") or row.entity))
    definition = body.get("definition", row.definition) or {}
    _validate_definition(entity, definition)
    row.entity = entity
    row.definition = definition
    if "name" in body:
        name = (body["name"] or "").strip()
        if not name:
            raise HTTPException(status_code=400, detail="Segment name cannot be blank")
        row.name = name[:200]
    if "description" in body:
        row.description = body["description"]
    if "is_shared" in body:
        row.is_shared = bool(body["is_shared"])
    await session.commit()
    await session.refresh(row)
    return _serialise(row, await _count_segment(session, row, current_user))


@router.delete("/segments/{segment_id}", status_code=204)
async def delete_segment(
    segment_id: int,
    session: AsyncSession = Depends(get_session),
    current_user=Depends(get_current_user),
):
    row = await session.get(Segment, segment_id)
    if row is None:
        raise HTTPException(status_code=404, detail="Segment not found")
    await session.delete(row)
    await session.commit()


@router.post("/segments/preview")
async def preview_segment(
    body: dict[str, Any],
    page: int = Query(1, ge=1),
    page_size: int = Query(25, ge=1, le=200),
    session: AsyncSession = Depends(get_session),
    current_user=Depends(get_current_user),
):
    entity = normalise_entity(str(body.get("entity") or ""))
    definition = body.get("definition") or {}
    _validate_definition(entity, definition)
    model = MODEL_FOR_ENTITY[entity]
    condition = build_condition(entity, definition)
    stmt = select(model).where(condition)
    if entity in _ARCHIVED:
        stmt = stmt.where(_ARCHIVED[entity].is_(False))
    if entity in _OWNER_COLUMNS:
        stmt = apply_owner_scope(stmt, _OWNER_COLUMNS[entity], current_user)

    total = int((await session.execute(select(func.count()).select_from(stmt.subquery()))).scalar() or 0)
    rows = list(
        (await session.execute(stmt.order_by(model.id.desc()).offset((page - 1) * page_size).limit(page_size)))
        .scalars()
        .all()
    )

    def label(row) -> str:
        if entity == "lead":
            return row.display_name or row.email or f"Lead {row.id}"
        if entity == "contact":
            return row.display_name or row.email or f"Contact {row.id}"
        if entity == "company":
            return row.name
        if entity == "opportunity":
            return row.name
        return row.title

    def extra(row) -> dict[str, Any]:
        if entity == "lead":
            return {
                "email": row.email,
                "company_name": row.company_name,
                "lifecycle_stage": row.lifecycle_stage,
                "lead_score": row.lead_score,
            }
        if entity == "contact":
            return {
                "email": row.email,
                "company_name": row.company_name,
                "stage": row.stage,
                "job_title": row.job_title,
            }
        if entity == "company":
            return {"industry": row.industry, "country": row.country, "employee_count": row.employee_count}
        if entity == "opportunity":
            return {
                "status": row.status,
                "amount": float(row.amount or 0),
                "currency": row.currency,
                "expected_close_date": row.expected_close_date.isoformat() if row.expected_close_date else None,
            }
        return {"type": row.type, "status": row.status, "due_at": row.due_at.isoformat() if row.due_at else None}

    return {
        "entity": entity,
        "total": total,
        "page": page,
        "page_size": page_size,
        "items": [{"id": row.id, "label": label(row), **extra(row)} for row in rows],
    }


@router.get("/segments/{segment_id}/records")
async def segment_records(
    segment_id: int,
    page: int = Query(1, ge=1),
    page_size: int = Query(25, ge=1, le=200),
    session: AsyncSession = Depends(get_session),
    current_user=Depends(get_current_user),
):
    row = await session.get(Segment, segment_id)
    if row is None:
        raise HTTPException(status_code=404, detail="Segment not found")
    return await preview_segment(
        {"entity": row.entity, "definition": row.definition},
        page=page,
        page_size=page_size,
        session=session,
        current_user=current_user,
    )
