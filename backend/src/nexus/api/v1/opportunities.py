"""Pipelines, stages and opportunities (deals).

Every rule the UI depends on is enforced here, not in React:

* a deal may only enter a stage that belongs to its own pipeline;
* a stage's ``required_fields`` must be populated before the move is accepted;
* a stage change records the previous stage in the audit log and fires the
  ``opportunity_stage_changed`` automation trigger;
* closing a deal requires a loss reason for ``lost`` and sets ``closed_at`` in
  the same transaction, so the constraint cannot be violated;
* representatives only see (and can only mutate) records they own or that are
  unassigned — scoping happens in SQL, so a guessed id returns 404.
"""

from __future__ import annotations

import datetime
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from nexus.api.deps import get_current_user
from nexus.core.audit import record_activity, record_audit, snapshot
from nexus.core.automation import dispatch
from nexus.core.db import get_session
from nexus.core.permissions import (
    apply_owner_scope,
    can_view_owner,
    require_admin,
    require_permission,
)
from nexus.database import (
    Activity,
    Company,
    Contact,
    Opportunity,
    OpportunityContact,
    OwnerAssignment,
    Pipeline,
    PipelineStage,
    Quote,
    User,
)

router = APIRouter(tags=["opportunities"])

_AUDIT_FIELDS = [
    "name",
    "account_id",
    "primary_contact_id",
    "owner_id",
    "pipeline_id",
    "stage_id",
    "amount",
    "currency",
    "probability",
    "expected_close_date",
    "status",
    "next_action",
    "next_action_at",
    "loss_reason",
]

#: Nothing may be set through a raw field patch that would bypass the explicit
#: close/reopen/stage endpoints (which carry validation and history).
_PROTECTED = {"status", "closed_at", "won_at", "lost_at", "stage_id", "pipeline_id"}


async def _stage_required_fields(session: AsyncSession, stage: PipelineStage) -> list[str]:
    return [str(f) for f in (stage.required_fields or [])]


def _missing_fields(opp: Opportunity, required: list[str]) -> list[str]:
    missing = []
    for field in required:
        value = getattr(opp, field, None)
        if value in (None, "", [], 0) and field != "amount":
            missing.append(field)
        elif field == "amount" and (value is None or float(value) <= 0):
            missing.append(field)
    return missing


async def _names(session: AsyncSession, model, ids: set[int]) -> dict[int, str]:
    if not ids:
        return {}
    rows = await session.execute(select(model.id, model.name).where(model.id.in_(ids)))
    return {row[0]: row[1] for row in rows.all()}


async def _user_names(session: AsyncSession, ids: set[int]) -> dict[int, str]:
    if not ids:
        return {}
    rows = await session.execute(
        select(User.id, User.full_name, User.username, User.email).where(User.id.in_(ids))
    )
    return {r[0]: (r[1] or r[2] or r[3]) for r in rows.all()}


async def _contact_names(session: AsyncSession, ids: set[int]) -> dict[int, str]:
    if not ids:
        return {}
    rows = await session.execute(
        select(Contact.id, Contact.full_name, Contact.first_name, Contact.last_name).where(
            Contact.id.in_(ids)
        )
    )
    out = {}
    for row in rows.all():
        out[row[0]] = row[1] or " ".join(p for p in (row[2], row[3]) if p) or f"Contact {row[0]}"
    return out


async def serialise_many(session: AsyncSession, rows: list[Opportunity]) -> list[dict[str, Any]]:
    account_names = await _names(session, Company, {r.account_id for r in rows if r.account_id})
    owner_names = await _user_names(session, {r.owner_id for r in rows if r.owner_id})
    contact_names = await _contact_names(session, {r.primary_contact_id for r in rows if r.primary_contact_id})
    stage_rows = await session.execute(
        select(PipelineStage.id, PipelineStage.name, PipelineStage.probability, PipelineStage.is_won, PipelineStage.is_lost).where(
            PipelineStage.id.in_({r.stage_id for r in rows})
        )
    )
    stages = {r[0]: {"name": r[1], "probability": r[2], "is_won": r[3], "is_lost": r[4]} for r in stage_rows.all()}
    pipeline_names = await _names(session, Pipeline, {r.pipeline_id for r in rows})
    now = datetime.datetime.now(datetime.UTC)

    out = []
    for row in rows:
        stage = stages.get(row.stage_id, {})
        amount = float(row.amount or 0)
        probability = int(row.probability or 0)
        close_date = row.expected_close_date
        overdue = bool(
            row.status == "open" and close_date is not None and close_date < now.date()
        )
        out.append(
            {
                "id": row.id,
                "name": row.name,
                "account_id": row.account_id,
                "account_name": account_names.get(row.account_id) if row.account_id else None,
                "primary_contact_id": row.primary_contact_id,
                "primary_contact_name": contact_names.get(row.primary_contact_id) if row.primary_contact_id else None,
                "owner_id": row.owner_id,
                "owner_name": owner_names.get(row.owner_id) if row.owner_id else None,
                "pipeline_id": row.pipeline_id,
                "pipeline_name": pipeline_names.get(row.pipeline_id),
                "stage_id": row.stage_id,
                "stage_name": stage.get("name"),
                "stage_is_won": bool(stage.get("is_won")),
                "stage_is_lost": bool(stage.get("is_lost")),
                "amount": amount,
                "currency": row.currency,
                "probability": probability,
                "weighted_value": round(amount * probability / 100, 2),
                "expected_close_date": close_date.isoformat() if close_date else None,
                "status": row.status,
                "lead_source": row.lead_source,
                "campaign": row.campaign,
                "next_action": row.next_action,
                "next_action_at": row.next_action_at.isoformat() if row.next_action_at else None,
                "competitors": row.competitors or [],
                "notes": row.notes,
                "loss_reason": row.loss_reason,
                "closed_at": row.closed_at.isoformat() if row.closed_at else None,
                "is_archived": row.is_archived,
                "overdue_close": overdue,
                "days_stalled": max(0, (now - row.updated_at).days) if row.status == "open" else 0,
                "created_at": row.created_at.isoformat() if row.created_at else None,
                "updated_at": row.updated_at.isoformat() if row.updated_at else None,
            }
        )
    return out


async def _serialise(session: AsyncSession, row: Opportunity) -> dict[str, Any]:
    return (await serialise_many(session, [row]))[0]


async def _load_owned(session: AsyncSession, opp_id: int, user: User) -> Opportunity:
    stmt = apply_owner_scope(select(Opportunity).where(Opportunity.id == opp_id), Opportunity.owner_id, user)
    row = (await session.execute(stmt)).scalars().first()
    if row is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Opportunity not found")
    return row


async def _default_pipeline(session: AsyncSession) -> Pipeline:
    pipeline = (
        await session.execute(
            select(Pipeline)
            .where(Pipeline.is_default.is_(True))
            .order_by(Pipeline.id.asc())
            .limit(1)
        )
    ).scalars().first()
    if pipeline is None:
        # Never reuse an unrelated custom pipeline as the default: a new deal
        # must land in the standard process, not in whichever pipeline happens
        # to exist first.
        name = "Sales Pipeline"
        suffix = 2
        while (
            await session.execute(select(Pipeline.id).where(Pipeline.name == name))
        ).scalar() is not None:
            name = f"Sales Pipeline {suffix}"
            suffix += 1
        pipeline = Pipeline(name=name, is_default=True)
        session.add(pipeline)
        await session.flush()
        for position, (name, probability, won, lost) in enumerate(
            [
                ("New Opportunity", 10, False, False),
                ("Discovery", 20, False, False),
                ("Qualified", 40, False, False),
                ("Proposal Sent", 70, False, False),
                ("Won", 100, True, False),
                ("Lost", 0, False, True),
            ]
        ):
            session.add(
                PipelineStage(
                    pipeline_id=pipeline.id,
                    name=name,
                    position=position,
                    probability=probability,
                    is_won=won,
                    is_lost=lost,
                )
            )
        await session.flush()
    return pipeline


async def _first_stage(session: AsyncSession, pipeline_id: int) -> PipelineStage:
    stage = (
        await session.execute(
            select(PipelineStage)
            .where(PipelineStage.pipeline_id == pipeline_id)
            .order_by(PipelineStage.position.asc())
            .limit(1)
        )
    ).scalars().first()
    if stage is None:
        raise HTTPException(status_code=400, detail="This pipeline has no stages yet")
    return stage


async def _record_owner_change(
    session: AsyncSession, opp: Opportunity, new_owner: int | None, actor: User
) -> None:
    if opp.owner_id != new_owner:
        session.add(
            OwnerAssignment(
                entity_type="opportunity",
                entity_id=opp.id,
                from_user_id=opp.owner_id,
                to_user_id=new_owner,
                changed_by_id=actor.id,
            )
        )


# ---------------------------------------------------------------------------
# Pipelines and stages
# ---------------------------------------------------------------------------


@router.get("/pipelines")
async def list_pipelines(
    session: AsyncSession = Depends(get_session), current_user=Depends(get_current_user)
):
    # A workspace whose automation/purge removed every pipeline must still be
    # usable: recreate the default process rather than showing an empty board.
    if not (
        await session.execute(select(func.count(Pipeline.id)).where(Pipeline.is_default.is_(True)))
    ).scalar():
        await _default_pipeline(session)
        await session.commit()
    pipelines = list(
        (await session.execute(select(Pipeline).order_by(Pipeline.is_default.desc(), Pipeline.id))).scalars().all()
    )
    stages = list(
        (
            await session.execute(
                select(PipelineStage).order_by(PipelineStage.pipeline_id, PipelineStage.position)
            )
        )
        .scalars()
        .all()
    )
    counts_rows = await session.execute(
        select(Opportunity.stage_id, func.count(Opportunity.id), func.coalesce(func.sum(Opportunity.amount), 0))
        .where(Opportunity.is_archived.is_(False), Opportunity.status == "open")
        .group_by(Opportunity.stage_id)
    )
    counts = {r[0]: {"count": int(r[1]), "value": float(r[2] or 0)} for r in counts_rows.all()}

    out = []
    for pipeline in pipelines:
        pipeline_stages = [
            {
                "id": s.id,
                "name": s.name,
                "position": s.position,
                "probability": s.probability,
                "is_won": s.is_won,
                "is_lost": s.is_lost,
                "required_fields": s.required_fields or [],
                "opportunity_count": counts.get(s.id, {}).get("count", 0),
                "pipeline_value": counts.get(s.id, {}).get("value", 0),
            }
            for s in stages
            if s.pipeline_id == pipeline.id
        ]
        out.append(
            {
                "id": pipeline.id,
                "name": pipeline.name,
                "description": pipeline.description,
                "is_default": pipeline.is_default,
                "is_active": pipeline.is_active,
                "stages": pipeline_stages,
                "opportunity_count": sum(s["opportunity_count"] for s in pipeline_stages),
                "pipeline_value": round(sum(s["pipeline_value"] for s in pipeline_stages), 2),
            }
        )
    return {"items": out}


@router.post("/pipelines", status_code=status.HTTP_201_CREATED)
async def create_pipeline(
    body: dict[str, Any],
    session: AsyncSession = Depends(get_session),
    current_user=Depends(get_current_user),
):
    require_permission(current_user, "manage_pipelines")
    name = (body.get("name") or "").strip()
    if not name:
        raise HTTPException(status_code=400, detail="Pipeline name is required")
    if (await session.execute(select(Pipeline).where(func.lower(Pipeline.name) == name.lower()))).scalars().first():
        raise HTTPException(status_code=409, detail="A pipeline with that name already exists")
    pipeline = Pipeline(
        name=name[:150],
        description=body.get("description"),
        is_default=bool(body.get("is_default")),
        created_by_id=current_user.id,
    )
    if pipeline.is_default:
        await session.execute(
            Pipeline.__table__.update().values(is_default=False)
        )
    session.add(pipeline)
    await session.flush()
    stages = body.get("stages") or []
    for position, stage in enumerate(stages):
        session.add(
            PipelineStage(
                pipeline_id=pipeline.id,
                name=str(stage.get("name") or f"Stage {position + 1}")[:120],
                position=position,
                probability=max(0, min(100, int(stage.get("probability") or 0))),
                is_won=bool(stage.get("is_won")),
                is_lost=bool(stage.get("is_lost")),
                required_fields=list(stage.get("required_fields") or []),
            )
        )
    await record_audit(
        session,
        action="create",
        entity_type="pipeline",
        entity_id=pipeline.id,
        user_id=current_user.id,
        after={"name": pipeline.name, "stages": len(stages)},
    )
    await session.commit()
    return {"id": pipeline.id, "name": pipeline.name}


@router.patch("/pipelines/{pipeline_id}")
async def update_pipeline(
    pipeline_id: int,
    body: dict[str, Any],
    session: AsyncSession = Depends(get_session),
    current_user=Depends(get_current_user),
):
    require_permission(current_user, "manage_pipelines")
    pipeline = await session.get(Pipeline, pipeline_id)
    if pipeline is None:
        raise HTTPException(status_code=404, detail="Pipeline not found")
    if "name" in body:
        name = (body["name"] or "").strip()
        if not name:
            raise HTTPException(status_code=400, detail="Pipeline name cannot be blank")
        pipeline.name = name[:150]
    if "description" in body:
        pipeline.description = body["description"]
    if body.get("is_default") is True:
        await session.execute(Pipeline.__table__.update().values(is_default=False))
        pipeline.is_default = True
    if "is_active" in body:
        pipeline.is_active = bool(body["is_active"])
    await session.commit()
    return {"id": pipeline.id, "name": pipeline.name}


@router.put("/pipelines/{pipeline_id}/stages")
async def replace_stages(
    pipeline_id: int,
    body: dict[str, Any],
    session: AsyncSession = Depends(get_session),
    current_user=Depends(get_current_user),
):
    """Replace the ordered stage list, refusing to drop a stage still in use."""
    require_permission(current_user, "manage_pipelines")
    pipeline = await session.get(Pipeline, pipeline_id)
    if pipeline is None:
        raise HTTPException(status_code=404, detail="Pipeline not found")
    stages = body.get("stages") or []
    if not stages:
        raise HTTPException(status_code=400, detail="A pipeline needs at least one stage")
    if len({str(s.get("name", "")).strip().lower() for s in stages}) != len(stages):
        raise HTTPException(status_code=400, detail="Stage names must be unique within a pipeline")

    existing = {
        s.id: s
        for s in (await session.execute(select(PipelineStage).where(PipelineStage.pipeline_id == pipeline_id)))
        .scalars()
        .all()
    }
    kept_ids: set[int] = set()
    for position, raw in enumerate(stages):
        try:
            stage_id = int(raw.get("id")) if raw.get("id") is not None else None
        except (TypeError, ValueError):
            stage_id = None
        probability = max(0, min(100, int(raw.get("probability") or 0)))
        is_won, is_lost = bool(raw.get("is_won")), bool(raw.get("is_lost"))
        if is_won and is_lost:
            raise HTTPException(status_code=400, detail="A stage cannot be both won and lost")
        name = (raw.get("name") or f"Stage {position + 1}").strip()[:120]
        if stage_id and stage_id in existing:
            stage = existing[stage_id]
            stage.name, stage.position = name, position
            stage.probability, stage.is_won, stage.is_lost = probability, is_won, is_lost
            stage.required_fields = list(raw.get("required_fields") or [])
            kept_ids.add(stage_id)
        else:
            session.add(
                PipelineStage(
                    pipeline_id=pipeline_id,
                    name=name,
                    position=position,
                    probability=probability,
                    is_won=is_won,
                    is_lost=is_lost,
                    required_fields=list(raw.get("required_fields") or []),
                )
            )
    removed = set(existing) - kept_ids
    if removed:
        in_use = (
            await session.execute(
                select(func.count(Opportunity.id)).where(Opportunity.stage_id.in_(removed))
            )
        ).scalar() or 0
        if in_use:
            raise HTTPException(
                status_code=409,
                detail=f"{in_use} opportunity(ies) still use a stage you tried to remove. Move them first.",
            )
        for stage_id in removed:
            await session.delete(existing[stage_id])
    await session.commit()
    return {"id": pipeline_id, "stages": len(stages)}


@router.delete("/pipelines/{pipeline_id}", status_code=204)
async def delete_pipeline(
    pipeline_id: int,
    session: AsyncSession = Depends(get_session),
    current_user=Depends(get_current_user),
):
    require_admin(current_user)
    pipeline = await session.get(Pipeline, pipeline_id)
    if pipeline is None:
        raise HTTPException(status_code=404, detail="Pipeline not found")
    in_use = (
        await session.execute(
            select(func.count(Opportunity.id)).where(Opportunity.pipeline_id == pipeline_id)
        )
    ).scalar() or 0
    if in_use:
        raise HTTPException(
            status_code=409,
            detail=f"{in_use} opportunity(ies) use this pipeline. Reassign them first.",
        )
    await session.delete(pipeline)
    await session.commit()


# ---------------------------------------------------------------------------
# Opportunities
# ---------------------------------------------------------------------------


@router.get("/opportunities")
async def list_opportunities(
    q: str = Query("", max_length=300),
    pipeline_id: int | None = Query(None),
    stage_id: int | None = Query(None),
    status_: str = Query("all", alias="status"),
    owner_id: int | None = Query(None),
    account_id: int | None = Query(None),
    contact_id: int | None = Query(None),
    min_amount: float | None = Query(None, ge=0),
    max_amount: float | None = Query(None, ge=0),
    close_before: datetime.date | None = Query(None),
    close_after: datetime.date | None = Query(None),
    overdue_close: bool | None = Query(None),
    stalled_days: int | None = Query(None, ge=0),
    sort: str = Query("updated_at"),
    order: str = Query("desc"),
    page: int = Query(1, ge=1),
    page_size: int = Query(50, ge=1, le=200),
    archived: bool | None = Query(None),
    session: AsyncSession = Depends(get_session),
    current_user=Depends(get_current_user),
):
    base = select(Opportunity).where(
        Opportunity.is_archived.is_(False) if archived is None else Opportunity.is_archived == archived
    )
    if q:
        like = f"%{q}%"
        base = base.where(or_(Opportunity.name.ilike(like), Opportunity.next_action.ilike(like)))
    if pipeline_id is not None:
        base = base.where(Opportunity.pipeline_id == pipeline_id)
    if stage_id is not None:
        base = base.where(Opportunity.stage_id == stage_id)
    if status_ and status_ != "all":
        if status_ not in {"open", "won", "lost"}:
            raise HTTPException(status_code=400, detail="status must be open, won or lost")
        base = base.where(Opportunity.status == status_)
    if owner_id is not None:
        base = base.where(Opportunity.owner_id == owner_id)
    if account_id is not None:
        base = base.where(Opportunity.account_id == account_id)
    if contact_id is not None:
        base = base.where(Opportunity.primary_contact_id == contact_id)
    if min_amount is not None:
        base = base.where(Opportunity.amount >= min_amount)
    if max_amount is not None:
        base = base.where(Opportunity.amount <= max_amount)
    if close_before is not None:
        base = base.where(Opportunity.expected_close_date <= close_before)
    if close_after is not None:
        base = base.where(Opportunity.expected_close_date >= close_after)
    if overdue_close is True:
        base = base.where(
            Opportunity.status == "open",
            Opportunity.expected_close_date.isnot(None),
            Opportunity.expected_close_date < datetime.date.today(),
        )
    if stalled_days is not None:
        cutoff = datetime.datetime.now(datetime.UTC) - datetime.timedelta(days=stalled_days)
        base = base.where(Opportunity.status == "open", Opportunity.updated_at <= cutoff)

    base = apply_owner_scope(base, Opportunity.owner_id, current_user)

    sort_map = {
        "name": Opportunity.name,
        "amount": Opportunity.amount,
        "expected_close_date": Opportunity.expected_close_date,
        "probability": Opportunity.probability,
        "created_at": Opportunity.created_at,
        "updated_at": Opportunity.updated_at,
        "status": Opportunity.status,
    }
    column = sort_map.get(sort, Opportunity.updated_at)
    base = base.order_by(column.desc() if order == "desc" else column.asc())

    total = (await session.execute(select(func.count()).select_from(base.subquery()))).scalar() or 0
    rows = list(
        (await session.execute(base.offset((page - 1) * page_size).limit(page_size))).scalars().all()
    )
    items = await serialise_many(session, rows)
    open_items = [i for i in items if i["status"] == "open"]
    return {
        "items": items,
        "total": total,
        "page": page,
        "page_size": page_size,
        "summary": {
            "open_count": len(open_items),
            "pipeline_value": round(sum(i["amount"] for i in open_items), 2),
            "weighted_forecast": round(sum(i["weighted_value"] for i in open_items), 2),
        },
    }


@router.get("/opportunities/board")
async def opportunity_board(
    pipeline_id: int | None = Query(None),
    owner_id: int | None = Query(None),
    session: AsyncSession = Depends(get_session),
    current_user=Depends(get_current_user),
):
    pipeline = (
        await session.get(Pipeline, pipeline_id) if pipeline_id else await _default_pipeline(session)
    )
    if pipeline is None:
        raise HTTPException(status_code=404, detail="Pipeline not found")
    stages = list(
        (
            await session.execute(
                select(PipelineStage)
                .where(PipelineStage.pipeline_id == pipeline.id)
                .order_by(PipelineStage.position)
            )
        )
        .scalars()
        .all()
    )
    stmt = select(Opportunity).where(
        Opportunity.pipeline_id == pipeline.id,
        Opportunity.is_archived.is_(False),
        Opportunity.status == "open",
    )
    if owner_id is not None:
        stmt = stmt.where(Opportunity.owner_id == owner_id)
    stmt = apply_owner_scope(stmt, Opportunity.owner_id, current_user)
    rows = list((await session.execute(stmt.order_by(Opportunity.updated_at.desc()))).scalars().all())
    cards = await serialise_many(session, rows)
    by_stage: dict[int, list[dict[str, Any]]] = {s.id: [] for s in stages}
    for card in cards:
        by_stage.setdefault(card["stage_id"], []).append(card)
    return {
        "pipeline": {"id": pipeline.id, "name": pipeline.name},
        "columns": [
            {
                "stage_id": s.id,
                "name": s.name,
                "position": s.position,
                "probability": s.probability,
                "is_won": s.is_won,
                "is_lost": s.is_lost,
                "required_fields": s.required_fields or [],
                "items": by_stage.get(s.id, []),
                "total_value": round(sum(i["amount"] for i in by_stage.get(s.id, [])), 2),
                "weighted_value": round(sum(i["weighted_value"] for i in by_stage.get(s.id, [])), 2),
            }
            for s in stages
        ],
    }


@router.post("/opportunities", status_code=status.HTTP_201_CREATED)
async def create_opportunity(
    body: dict[str, Any],
    session: AsyncSession = Depends(get_session),
    current_user=Depends(get_current_user),
):
    name = (body.get("name") or "").strip()
    if not name:
        raise HTTPException(status_code=400, detail="Deal name is required")

    pipeline = (
        await session.get(Pipeline, int(body["pipeline_id"])) if body.get("pipeline_id") else await _default_pipeline(session)
    )
    if pipeline is None:
        raise HTTPException(status_code=404, detail="Pipeline not found")
    if body.get("stage_id") is not None:
        stage = await session.get(PipelineStage, int(body["stage_id"]))
        if stage is None or stage.pipeline_id != pipeline.id:
            raise HTTPException(status_code=400, detail="Stage does not belong to this pipeline")
    else:
        stage = await _first_stage(session, pipeline.id)

    account = None
    if body.get("account_id") is not None:
        account = await session.get(Company, int(body["account_id"]))
        if account is None:
            raise HTTPException(status_code=404, detail="Account not found")
    contact = None
    if body.get("primary_contact_id") is not None:
        contact = await session.get(Contact, int(body["primary_contact_id"]))
        if contact is None:
            raise HTTPException(status_code=404, detail="Contact not found")
        if account is not None and contact.company_id and contact.company_id != account.id:
            raise HTTPException(
                status_code=400,
                detail="That contact belongs to a different account. Pick a matching contact or link it first.",
            )
        if account is None and contact.company_id:
            account = await session.get(Company, contact.company_id)

    close_date = body.get("expected_close_date")
    if isinstance(close_date, str) and close_date:
        try:
            close_date = datetime.date.fromisoformat(close_date[:10])
        except ValueError as exc:
            raise HTTPException(status_code=400, detail="Invalid expected_close_date") from exc
    elif not isinstance(close_date, datetime.date):
        close_date = None

    owner_id = body.get("owner_id") or current_user.id
    if owner_id is not None and await session.get(User, int(owner_id)) is None:
        raise HTTPException(status_code=404, detail="Owner not found")

    amount = float(body.get("amount") or 0)
    if amount < 0:
        raise HTTPException(status_code=400, detail="Amount cannot be negative")
    probability = body.get("probability")
    probability = int(stage.probability if probability is None else max(0, min(100, int(probability))))

    opp = Opportunity(
        name=name[:300],
        account_id=account.id if account else None,
        primary_contact_id=contact.id if contact else None,
        owner_id=int(owner_id) if owner_id else None,
        pipeline_id=pipeline.id,
        stage_id=stage.id,
        lead_id=int(body["lead_id"]) if body.get("lead_id") else None,
        amount=amount,
        currency=str(body.get("currency") or "INR")[:3].upper(),
        probability=probability,
        expected_close_date=close_date,
        status="open",
        lead_source=body.get("lead_source"),
        campaign=body.get("campaign"),
        next_action=body.get("next_action"),
        competitors=body.get("competitors") or [],
        products_summary=body.get("products_summary"),
        notes=body.get("notes"),
        created_by_id=current_user.id,
    )
    session.add(opp)
    await session.flush()

    for extra in body.get("contact_ids") or []:
        try:
            contact_id = int(extra)
        except (TypeError, ValueError):
            continue
        if contact_id != opp.primary_contact_id and await session.get(Contact, contact_id):
            session.add(OpportunityContact(opportunity_id=opp.id, contact_id=contact_id))

    await record_activity(
        session,
        action="opportunity_created",
        user_id=current_user.id,
        entity_type="opportunities",
        entity_id=opp.id,
        description=f"Created deal {opp.name}",
        metadata={"amount": amount, "stage": stage.name},
    )
    await record_audit(
        session,
        action="create",
        entity_type="opportunity",
        entity_id=opp.id,
        user_id=current_user.id,
        after=snapshot(opp, _AUDIT_FIELDS),
    )
    await dispatch(session, "opportunity_created", "opportunity", opp.id, actor_id=current_user.id)
    await session.commit()
    await session.refresh(opp)
    return await _serialise(session, opp)


@router.get("/opportunities/{opportunity_id}")
async def get_opportunity(
    opportunity_id: int,
    session: AsyncSession = Depends(get_session),
    current_user=Depends(get_current_user),
):
    opp = await _load_owned(session, opportunity_id, current_user)
    payload = await _serialise(session, opp)
    extra = (
        await session.execute(
            select(OpportunityContact, Contact).join(Contact, Contact.id == OpportunityContact.contact_id).where(
                OpportunityContact.opportunity_id == opp.id
            )
        )
    ).all()
    payload["contacts"] = [
        {
            "contact_id": oc.contact_id,
            "role": oc.role,
            "name": c.full_name or " ".join(p for p in (c.first_name, c.last_name) if p) or c.email,
            "email": c.email,
            "job_title": c.job_title,
        }
        for oc, c in extra
    ]
    activities = list(
        (
            await session.execute(
                select(Activity)
                .where(Activity.opportunity_id == opp.id)
                .order_by(Activity.created_at.desc())
                .limit(100)
            )
        )
        .scalars()
        .all()
    )
    payload["activities"] = [
        {
            "id": a.id,
            "type": a.type,
            "title": a.title,
            "status": a.status,
            "due_at": a.due_at.isoformat() if a.due_at else None,
            "created_at": a.created_at.isoformat() if a.created_at else None,
            "outcome": a.outcome,
        }
        for a in activities
    ]
    quotes = list(
        (await session.execute(select(Quote).where(Quote.opportunity_id == opp.id))).scalars().all()
    )
    payload["quotes"] = [
        {
            "id": q.id,
            "quote_number": q.quote_number,
            "status": q.status,
            "total": float(q.total or 0),
            "currency": q.currency,
        }
        for q in quotes
    ]
    history = list(
        (
            await session.execute(
                select(OwnerAssignment)
                .where(OwnerAssignment.entity_type == "opportunity", OwnerAssignment.entity_id == opp.id)
                .order_by(OwnerAssignment.created_at.desc())
                .limit(50)
            )
        )
        .scalars()
        .all()
    )
    names = await _user_names(
        session,
        {h.from_user_id for h in history if h.from_user_id}
        | {h.to_user_id for h in history if h.to_user_id}
        | {h.changed_by_id for h in history if h.changed_by_id},
    )
    payload["owner_history"] = [
        {
            "from": names.get(h.from_user_id),
            "to": names.get(h.to_user_id),
            "by": names.get(h.changed_by_id),
            "at": h.created_at.isoformat() if h.created_at else None,
        }
        for h in history
    ]
    return payload


@router.patch("/opportunities/{opportunity_id}")
async def update_opportunity(
    opportunity_id: int,
    body: dict[str, Any],
    session: AsyncSession = Depends(get_session),
    current_user=Depends(get_current_user),
):
    opp = await _load_owned(session, opportunity_id, current_user)
    if opp.status != "open":
        raise HTTPException(
            status_code=409,
            detail="This deal is closed. Reopen it before editing commercial fields.",
        )
    if _PROTECTED & set(body):
        raise HTTPException(
            status_code=400,
            detail="Use the stage or close endpoints to change stage/status; they record history.",
        )

    before = snapshot(opp, _AUDIT_FIELDS)
    if "name" in body:
        name = (body["name"] or "").strip()
        if not name:
            raise HTTPException(status_code=400, detail="Deal name cannot be blank")
        opp.name = name[:300]
    if "account_id" in body and body["account_id"] is not None:
        if await session.get(Company, int(body["account_id"])) is None:
            raise HTTPException(status_code=404, detail="Account not found")
        opp.account_id = int(body["account_id"])
    if "primary_contact_id" in body:
        value = body["primary_contact_id"]
        if value is None:
            opp.primary_contact_id = None
        else:
            if await session.get(Contact, int(value)) is None:
                raise HTTPException(status_code=404, detail="Contact not found")
            opp.primary_contact_id = int(value)
    if "owner_id" in body:
        new_owner = body["owner_id"]
        new_owner = int(new_owner) if new_owner is not None else None
        if new_owner is not None and await session.get(User, new_owner) is None:
            raise HTTPException(status_code=404, detail="Owner not found")
        await _record_owner_change(session, opp, new_owner, current_user)
        opp.owner_id = new_owner
    if "amount" in body:
        amount = float(body["amount"] or 0)
        if amount < 0:
            raise HTTPException(status_code=400, detail="Amount cannot be negative")
        opp.amount = amount
    if "probability" in body and body["probability"] is not None:
        opp.probability = max(0, min(100, int(body["probability"])))
    if "expected_close_date" in body:
        value = body["expected_close_date"]
        if value in (None, ""):
            opp.expected_close_date = None
        else:
            try:
                opp.expected_close_date = datetime.date.fromisoformat(str(value)[:10])
            except ValueError as exc:
                raise HTTPException(status_code=400, detail="Invalid expected_close_date") from exc
    if "next_action_at" in body:
        value = body["next_action_at"]
        if value in (None, ""):
            opp.next_action_at = None
        else:
            try:
                opp.next_action_at = datetime.datetime.fromisoformat(str(value).replace("Z", "+00:00"))
            except ValueError as exc:
                raise HTTPException(status_code=400, detail="Invalid next_action_at") from exc
    for field in ("currency", "lead_source", "campaign", "next_action", "products_summary", "notes", "loss_reason"):
        if field in body:
            setattr(opp, field, body[field])
    if "competitors" in body:
        value = body["competitors"] or []
        opp.competitors = value if isinstance(value, list) else [v.strip() for v in str(value).split(",") if v.strip()]

    await record_audit(
        session,
        action="update",
        entity_type="opportunity",
        entity_id=opp.id,
        user_id=current_user.id,
        before=before,
        after=snapshot(opp, _AUDIT_FIELDS),
    )
    await session.commit()
    await session.refresh(opp)
    return await _serialise(session, opp)


@router.post("/opportunities/{opportunity_id}/stage")
async def move_stage(
    opportunity_id: int,
    body: dict[str, Any],
    session: AsyncSession = Depends(get_session),
    current_user=Depends(get_current_user),
):
    """Move a deal to another stage with full server-side validation."""
    opp = await _load_owned(session, opportunity_id, current_user)
    try:
        stage_id = int(body.get("stage_id"))
    except (TypeError, ValueError) as exc:
        raise HTTPException(status_code=400, detail="stage_id is required") from exc
    stage = await session.get(PipelineStage, stage_id)
    if stage is None or stage.pipeline_id != opp.pipeline_id:
        raise HTTPException(status_code=400, detail="Stage does not belong to this deal's pipeline")
    if opp.status != "open" and not (stage.is_won or stage.is_lost):
        raise HTTPException(status_code=409, detail="Reopen the deal before moving it between open stages")

    required = await _stage_required_fields(session, stage)
    missing = _missing_fields(opp, required)
    if missing:
        raise HTTPException(
            status_code=422,
            detail=f"Stage '{stage.name}' requires: {', '.join(missing)}",
        )

    previous = await session.get(PipelineStage, opp.stage_id)
    before = {"stage_id": opp.stage_id, "stage": previous.name if previous else None}
    opp.stage_id = stage.id
    if "probability" not in body:
        opp.probability = stage.probability

    if stage.is_won or stage.is_lost:
        opp.status = "won" if stage.is_won else "lost"
        opp.closed_at = datetime.datetime.now(datetime.UTC)
        if stage.is_won:
            opp.won_at = opp.closed_at
            opp.probability = 100
        else:
            opp.lost_at = opp.closed_at
            opp.probability = 0
            reason = body.get("loss_reason") or opp.loss_reason
            if not reason:
                raise HTTPException(
                    status_code=422, detail="A loss reason is required to mark a deal lost"
                )
            opp.loss_reason = str(reason)[:300]

    await record_activity(
        session,
        action="opportunity_stage_changed",
        user_id=current_user.id,
        entity_type="opportunities",
        entity_id=opp.id,
        description=f"Moved {opp.name} from {before['stage']} to {stage.name}",
        metadata={"from": before["stage_id"], "to": stage.id, "status": opp.status},
    )
    await record_audit(
        session,
        action="stage_change",
        entity_type="opportunity",
        entity_id=opp.id,
        user_id=current_user.id,
        before=before,
        after={"stage_id": stage.id, "stage": stage.name, "status": opp.status},
    )
    await dispatch(session, "opportunity_stage_changed", "opportunity", opp.id, actor_id=current_user.id)
    if opp.status == "won":
        await dispatch(session, "deal_won", "opportunity", opp.id, actor_id=current_user.id)
    elif opp.status == "lost":
        await dispatch(session, "deal_lost", "opportunity", opp.id, actor_id=current_user.id)
    await session.commit()
    await session.refresh(opp)
    return await _serialise(session, opp)


@router.post("/opportunities/{opportunity_id}/close")
async def close_opportunity(
    opportunity_id: int,
    body: dict[str, Any],
    session: AsyncSession = Depends(get_session),
    current_user=Depends(get_current_user),
):
    opp = await _load_owned(session, opportunity_id, current_user)
    if opp.status != "open":
        raise HTTPException(status_code=409, detail="This deal is already closed")
    target = str(body.get("status") or "").lower()
    if target not in {"won", "lost"}:
        raise HTTPException(status_code=400, detail="status must be 'won' or 'lost'")
    reason = body.get("loss_reason")
    if target == "lost" and not (reason or opp.loss_reason):
        raise HTTPException(status_code=422, detail="A loss reason is required to mark a deal lost")

    stage = (
        await session.execute(
            select(PipelineStage)
            .where(PipelineStage.pipeline_id == opp.pipeline_id, PipelineStage.is_won if target == "won" else PipelineStage.is_lost)
            .order_by(PipelineStage.position)
            .limit(1)
        )
    ).scalars().first()
    before = {"status": opp.status, "stage_id": opp.stage_id}
    opp.status = target
    opp.closed_at = datetime.datetime.now(datetime.UTC)
    if stage is not None:
        opp.stage_id = stage.id
    if target == "won":
        opp.won_at = opp.closed_at
        opp.probability = 100
    else:
        opp.lost_at = opp.closed_at
        opp.probability = 0
        opp.loss_reason = str(reason or opp.loss_reason)[:300]

    await record_activity(
        session,
        action=f"deal_{target}",
        user_id=current_user.id,
        entity_type="opportunities",
        entity_id=opp.id,
        description=f"Marked {opp.name} as {target}",
        metadata={"amount": float(opp.amount or 0)},
    )
    await record_audit(
        session,
        action=target,
        entity_type="opportunity",
        entity_id=opp.id,
        user_id=current_user.id,
        before=before,
        after={"status": target, "stage_id": opp.stage_id},
    )
    await dispatch(session, f"deal_{target}", "opportunity", opp.id, actor_id=current_user.id)
    await session.commit()
    await session.refresh(opp)
    return await _serialise(session, opp)


@router.post("/opportunities/{opportunity_id}/reopen")
async def reopen_opportunity(
    opportunity_id: int,
    session: AsyncSession = Depends(get_session),
    current_user=Depends(get_current_user),
):
    require_permission(current_user, "manage_pipelines")
    opp = await _load_owned(session, opportunity_id, current_user)
    if opp.status == "open":
        raise HTTPException(status_code=409, detail="This deal is already open")
    first = await _first_stage(session, opp.pipeline_id)
    before = {"status": opp.status, "stage_id": opp.stage_id}
    opp.status = "open"
    opp.closed_at = None
    opp.won_at = None
    opp.lost_at = None
    opp.stage_id = first.id
    opp.probability = first.probability
    await record_audit(
        session,
        action="reopen",
        entity_type="opportunity",
        entity_id=opp.id,
        user_id=current_user.id,
        before=before,
        after={"status": "open", "stage_id": first.id},
    )
    await session.commit()
    await session.refresh(opp)
    return await _serialise(session, opp)


@router.post("/opportunities/{opportunity_id}/archive")
async def archive_opportunity(
    opportunity_id: int,
    session: AsyncSession = Depends(get_session),
    current_user=Depends(get_current_user),
):
    opp = await _load_owned(session, opportunity_id, current_user)
    opp.is_archived = True
    await session.commit()
    return await _serialise(session, opp)


@router.post("/opportunities/{opportunity_id}/restore")
async def restore_opportunity(
    opportunity_id: int,
    session: AsyncSession = Depends(get_session),
    current_user=Depends(get_current_user),
):
    opp = await session.get(Opportunity, opportunity_id)
    if opp is None or not can_view_owner(current_user, opp.owner_id):
        raise HTTPException(status_code=404, detail="Opportunity not found")
    opp.is_archived = False
    await session.commit()
    return await _serialise(session, opp)


@router.delete("/opportunities/{opportunity_id}", status_code=204)
async def delete_opportunity(
    opportunity_id: int,
    session: AsyncSession = Depends(get_session),
    current_user=Depends(get_current_user),
):
    require_permission(current_user, "delete_records")
    opp = await _load_owned(session, opportunity_id, current_user)
    await record_audit(
        session,
        action="delete",
        entity_type="opportunity",
        entity_id=opp.id,
        user_id=current_user.id,
        before=snapshot(opp, _AUDIT_FIELDS),
    )
    await session.delete(opp)
    await session.commit()


@router.post("/opportunities/bulk-assign")
async def bulk_assign(
    body: dict[str, Any],
    session: AsyncSession = Depends(get_session),
    current_user=Depends(get_current_user),
):
    """Reassign deals in one transaction, recording every change."""
    require_permission(current_user, "manage_pipelines")
    ids = [int(i) for i in (body.get("opportunity_ids") or []) if str(i).isdigit()]
    owner_id = body.get("owner_id")
    owner_id = int(owner_id) if owner_id is not None else None
    if not ids:
        raise HTTPException(status_code=400, detail="opportunity_ids is required")
    if owner_id is not None and await session.get(User, owner_id) is None:
        raise HTTPException(status_code=404, detail="Owner not found")
    rows = list((await session.execute(select(Opportunity).where(Opportunity.id.in_(ids)))).scalars().all())
    for opp in rows:
        await _record_owner_change(session, opp, owner_id, current_user)
        opp.owner_id = owner_id
    await session.commit()
    return {"updated": len(rows), "owner_id": owner_id}


@router.post("/opportunities/{opportunity_id}/contacts", status_code=201)
async def add_opportunity_contact(
    opportunity_id: int,
    body: dict[str, Any],
    session: AsyncSession = Depends(get_session),
    current_user=Depends(get_current_user),
):
    opp = await _load_owned(session, opportunity_id, current_user)
    try:
        contact_id = int(body.get("contact_id"))
    except (TypeError, ValueError) as exc:
        raise HTTPException(status_code=400, detail="contact_id is required") from exc
    if await session.get(Contact, contact_id) is None:
        raise HTTPException(status_code=404, detail="Contact not found")
    existing = (
        await session.execute(
            select(OpportunityContact).where(
                OpportunityContact.opportunity_id == opp.id,
                OpportunityContact.contact_id == contact_id,
            )
        )
    ).scalars().first()
    if existing:
        return {"contact_id": contact_id, "already_linked": True}
    link = OpportunityContact(opportunity_id=opp.id, contact_id=contact_id, role=body.get("role"))
    session.add(link)
    await session.commit()
    return {"contact_id": contact_id, "role": link.role}


@router.delete("/opportunities/{opportunity_id}/contacts/{contact_id}", status_code=204)
async def remove_opportunity_contact(
    opportunity_id: int,
    contact_id: int,
    session: AsyncSession = Depends(get_session),
    current_user=Depends(get_current_user),
):
    opp = await _load_owned(session, opportunity_id, current_user)
    link = (
        await session.execute(
            select(OpportunityContact).where(
                OpportunityContact.opportunity_id == opp.id,
                OpportunityContact.contact_id == contact_id,
            )
        )
    ).scalars().first()
    if link is None:
        raise HTTPException(status_code=404, detail="Contact is not linked to this deal")
    await session.delete(link)
    await session.commit()


@router.get("/opportunities/forecast/summary")
async def forecast(
    pipeline_id: int | None = Query(None),
    owner_id: int | None = Query(None),
    months: int = Query(6, ge=1, le=24),
    session: AsyncSession = Depends(get_session),
    current_user=Depends(get_current_user),
):
    """Probability-weighted forecast plus realised won value, kept distinct."""
    today = datetime.date.today()
    start = today.replace(day=1)
    end_month = start
    for _ in range(months):
        end_month = (end_month.replace(day=28) + datetime.timedelta(days=4)).replace(day=1)

    stmt = select(Opportunity).where(
        Opportunity.is_archived.is_(False),
        Opportunity.expected_close_date.isnot(None),
        Opportunity.expected_close_date >= start,
        Opportunity.expected_close_date < end_month,
    )
    if pipeline_id is not None:
        stmt = stmt.where(Opportunity.pipeline_id == pipeline_id)
    if owner_id is not None:
        stmt = stmt.where(Opportunity.owner_id == owner_id)
    stmt = apply_owner_scope(stmt, Opportunity.owner_id, current_user)
    rows = list((await session.execute(stmt)).scalars().all())

    buckets: dict[str, dict[str, Any]] = {}
    cursor = start
    for _ in range(months):
        key = cursor.strftime("%Y-%m")
        buckets[key] = {"period": key, "open_value": 0.0, "weighted": 0.0, "won_value": 0.0, "open_count": 0}
        cursor = (cursor.replace(day=28) + datetime.timedelta(days=4)).replace(day=1)

    for row in rows:
        if row.expected_close_date is None:
            continue
        key = row.expected_close_date.strftime("%Y-%m")
        bucket = buckets.get(key)
        if bucket is None:
            continue
        amount = float(row.amount or 0)
        if row.status == "open":
            bucket["open_value"] += amount
            bucket["weighted"] += amount * int(row.probability or 0) / 100
            bucket["open_count"] += 1
        elif row.status == "won":
            bucket["won_value"] += amount
    for bucket in buckets.values():
        bucket["open_value"] = round(bucket["open_value"], 2)
        bucket["weighted"] = round(bucket["weighted"], 2)
        bucket["won_value"] = round(bucket["won_value"], 2)
    return {
        "months": list(buckets.values()),
        "definition": (
            "open_value is the unweighted pipeline; weighted applies each deal's probability; "
            "won_value is realised closed-won revenue. They are not interchangeable."
        ),
    }
