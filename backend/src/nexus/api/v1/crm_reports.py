"""CRM dashboard, reports, exports and recent/pinned records.

Every number comes from PostgreSQL at request time. Definitions are explicit
where they could be misread: pipeline value is *not* revenue, weighted forecast
is probability-adjusted pipeline, and won value is realised closed-won revenue.
The raw records behind each figure are reachable through the filters the UI
passes to the list endpoints.
"""

from __future__ import annotations

import csv
import datetime
import io
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from sqlalchemy import and_, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from nexus.api.deps import get_current_user
from nexus.core.audit import record_activity
from nexus.core.db import get_session
from nexus.core.permissions import apply_owner_scope, require_permission, role_of, sees_all_records
from nexus.database import (
    Activity,
    ActivityLog,
    Company,
    Contact,
    DuplicateCandidate,
    ImportJob,
    Lead,
    Opportunity,
    Pipeline,
    PipelineStage,
    RecordView,
    User,
)

router = APIRouter(tags=["crm-reports"])


def _now() -> datetime.datetime:
    return datetime.datetime.now(datetime.UTC)


def _scope_owner(user: Any, owner_id: int | None) -> int | None:
    """Representatives are pinned to their own pipeline in aggregates."""
    if not sees_all_records(user):
        return user.id
    return owner_id


def _owner_filter(column, owner_id: int | None):
    return column == owner_id if owner_id is not None else None


async def _count(session: AsyncSession, model, *predicates) -> int:
    stmt = select(func.count(model.id))
    for predicate in predicates:
        if predicate is not None:
            stmt = stmt.where(predicate)
    return int((await session.execute(stmt)).scalar() or 0)


def _rows(result) -> list[Any]:
    return list(result.all())


@router.get("/crm/dashboard")
async def dashboard(
    owner_id: int | None = Query(None),
    session: AsyncSession = Depends(get_session),
    current_user=Depends(get_current_user),
):
    now = _now()
    today = now.replace(hour=0, minute=0, second=0, microsecond=0)
    week_start = today - datetime.timedelta(days=7)
    month_start = today.replace(day=1)
    owner = _scope_owner(current_user, owner_id)

    lead_live = Lead.is_archived.is_(False)
    contact_live = Contact.is_archived.is_(False)
    company_live = Company.is_archived.is_(False)
    lead_owner = _owner_filter(Lead.owner_id, owner)
    opp_owner = _owner_filter(Opportunity.owner_id, owner)
    act_owner = _owner_filter(Activity.owner_id, owner)

    counts = {
        "leads": await _count(session, Lead, lead_live, lead_owner),
        "contacts": await _count(session, Contact, contact_live),
        "companies": await _count(session, Company, company_live),
        "prospects": await _count(session, Lead, lead_live, Lead.lead_status.in_(["New", "Open", "Working"]), lead_owner),
        "customers": await _count(
            session, Company, company_live, Company.company_status.in_(["Customer", "Active Customer"])
        ),
        "opportunities_open": await _count(
            session, Opportunity, Opportunity.status == "open", Opportunity.is_archived.is_(False), opp_owner
        ),
    }

    new_today = {
        "leads": await _count(session, Lead, lead_live, Lead.created_at >= today, lead_owner),
        "contacts": await _count(session, Contact, contact_live, Contact.created_at >= today),
    }
    new_week = {
        "leads": await _count(session, Lead, lead_live, Lead.created_at >= week_start, lead_owner),
        "contacts": await _count(session, Contact, Contact.created_at >= week_start, contact_live),
    }
    new_month = {
        "leads": await _count(session, Lead, lead_live, Lead.created_at >= month_start, lead_owner),
        "contacts": await _count(session, Contact, contact_live, Contact.created_at >= month_start),
    }

    async def group(model, column, predicate, limit=12):
        stmt = select(column, func.count(model.id)).where(predicate).group_by(column).order_by(
            func.count(model.id).desc()
        ).limit(limit)
        return [{"label": row[0] or "Unknown", "value": int(row[1])} for row in _rows(await session.execute(stmt))]

    leads_by_source = await group(Lead, Lead.lead_source, and_(lead_live, lead_owner) if lead_owner is not None else lead_live)
    leads_by_industry = await group(Lead, Lead.industry, and_(lead_live, lead_owner) if lead_owner is not None else lead_live)
    leads_by_country = await group(Lead, Lead.country, and_(lead_live, lead_owner) if lead_owner is not None else lead_live)
    lifecycle_stmt = (
        select(Lead.lifecycle_stage, func.count(Lead.id)).where(lead_live).group_by(Lead.lifecycle_stage)
    )
    if lead_owner is not None:
        lifecycle_stmt = lifecycle_stmt.where(lead_owner)
    lifecycle_counts = {row[0]: int(row[1]) for row in _rows(await session.execute(lifecycle_stmt))}
    from nexus.database import LEAD_STAGES

    leads_by_stage = [{"label": s, "value": lifecycle_counts.get(s, 0)} for s in LEAD_STAGES]

    # Deals carry their own currency, so summing them into one "pipeline value"
    # adds rupees to dollars and produces a number that means nothing. Aggregate
    # per currency first; the headline figures are then the largest currency and
    # every other currency is reported separately instead of being folded in.
    pipeline_rows = _rows(
        await session.execute(
            select(
                Opportunity.status,
                Opportunity.currency,
                func.count(Opportunity.id),
                func.coalesce(func.sum(Opportunity.amount), 0),
                func.coalesce(func.sum(Opportunity.amount * Opportunity.probability / 100.0), 0),
            )
            .where(Opportunity.is_archived.is_(False))
            .group_by(Opportunity.status, Opportunity.currency)
        )
    )

    def currency_bucket(code: str) -> dict[str, Any]:
        return {
            "currency": code,
            "open_count": 0,
            "pipeline_value": 0.0,
            "weighted_forecast": 0.0,
            "won_count": 0,
            "won_value": 0.0,
            "lost_count": 0,
            "lost_value": 0.0,
            "average_deal_size": 0.0,
        }

    buckets: dict[str, dict[str, Any]] = {}
    for status_value, currency, count, total, weighted in pipeline_rows:
        code = (currency or "INR").upper()
        bucket = buckets.setdefault(code, currency_bucket(code))
        if status_value == "open":
            bucket["open_count"] += int(count)
            bucket["pipeline_value"] += float(total or 0)
            bucket["weighted_forecast"] += float(weighted or 0)
        elif status_value == "won":
            bucket["won_count"] += int(count)
            bucket["won_value"] += float(total or 0)
        elif status_value == "lost":
            bucket["lost_count"] += int(count)
            bucket["lost_value"] += float(total or 0)

    currency_rows: list[dict[str, Any]] = []
    for bucket in buckets.values():
        if bucket["won_count"]:
            bucket["average_deal_size"] = round(bucket["won_value"] / bucket["won_count"], 2)
        for key in ("pipeline_value", "weighted_forecast", "won_value", "lost_value"):
            bucket[key] = round(bucket[key], 2)
        currency_rows.append(bucket)
    currency_rows.sort(key=lambda b: (b["pipeline_value"], b["won_value"]), reverse=True)

    pipeline = {
        **(currency_rows[0] if currency_rows else currency_bucket("INR")),
        "pipeline_by_currency": currency_rows,
        "currencies": [b["currency"] for b in currency_rows],
        "mixed_currencies": len(currency_rows) > 1,
    }

    upcoming_stmt = (
        select(Activity.type, func.count(Activity.id))
        .where(
            Activity.status.in_(["open", "in_progress"]),
            Activity.due_at.isnot(None),
            Activity.due_at >= now,
            Activity.due_at <= now + datetime.timedelta(days=7),
        )
        .group_by(Activity.type)
    )
    if act_owner is not None:
        upcoming_stmt = upcoming_stmt.where(act_owner)
    upcoming_by_type = {row[0]: int(row[1]) for row in _rows(await session.execute(upcoming_stmt))}
    activities = {
        "upcoming": sum(upcoming_by_type.values()),
        "by_type": upcoming_by_type,
        "due_today": await _count(
            session,
            Activity,
            Activity.status.in_(["open", "in_progress"]),
            Activity.due_at >= today,
            Activity.due_at < today + datetime.timedelta(days=1),
            act_owner,
        ),
        "overdue": await _count(
            session,
            Activity,
            Activity.status.in_(["open", "in_progress"]),
            Activity.due_at.isnot(None),
            Activity.due_at < now,
            act_owner,
        ),
        "completed_30d": await _count(
            session,
            Activity,
            Activity.status == "completed",
            Activity.completed_at >= now - datetime.timedelta(days=30),
            act_owner,
        ),
    }

    overdue_opps = await _count(
        session,
        Opportunity,
        Opportunity.status == "open",
        Opportunity.is_archived.is_(False),
        Opportunity.expected_close_date.isnot(None),
        Opportunity.expected_close_date < now.date(),
        opp_owner,
    )
    stalled_opps = await _count(
        session,
        Opportunity,
        Opportunity.status == "open",
        Opportunity.is_archived.is_(False),
        Opportunity.updated_at < now - datetime.timedelta(days=21),
        opp_owner,
    )

    converted_leads = await _count(session, Lead, lead_live, Lead.converted_at.isnot(None), lead_owner)
    converted_with_opp = await _count(
        session, Opportunity, Opportunity.lead_id.isnot(None), opp_owner
    )
    total_leads = counts["leads"] or 0
    funnel = []
    ordered = [s for s in LEAD_STAGES]
    for index, stage in enumerate(ordered[:-1]):
        current = lifecycle_counts.get(stage, 0)
        following = sum(lifecycle_counts.get(s, 0) for s in ordered[index + 1 :])
        funnel.append(
            {
                "from": stage,
                "to": ordered[index + 1],
                "from_count": current,
                "to_count": following,
                "rate": round(100 * following / current, 1) if current else None,
            }
        )

    coverage = {
        "email": await _count(session, Contact, contact_live, Contact.email.isnot(None)),
        "phone": await _count(session, Contact, contact_live, Contact.phone.isnot(None)),
        "linkedin": await _count(session, Contact, contact_live, Contact.linkedin_url.isnot(None)),
        "total": counts["contacts"] or 0,
    }
    coverage["email_pct"] = round(100 * coverage["email"] / max(1, coverage["total"]), 1)
    coverage["phone_pct"] = round(100 * coverage["phone"] / max(1, coverage["total"]), 1)
    coverage["linkedin_pct"] = round(100 * coverage["linkedin"] / max(1, coverage["total"]), 1)

    duplicates_open = await _count(
        session, DuplicateCandidate, DuplicateCandidate.status == "open"
    )
    quality = {
        "duplicates_open": duplicates_open,
        "contacts_below_50": await _count(
            session, Contact, contact_live, Contact.data_quality_score < 50
        ),
        "companies_below_50": await _count(
            session, Company, company_live, Company.data_quality_score < 50
        ),
        "leads_below_50": await _count(
            session, Lead, lead_live, Lead.data_quality_score < 50, lead_owner
        ),
        "contacts_missing_email": await _count(
            session, Contact, contact_live, Contact.email.is_(None)
        ),
        "leads_overdue_follow_up": await _count(
            session,
            Lead,
            lead_live,
            Lead.next_follow_up_at.isnot(None),
            Lead.next_follow_up_at < now,
            lead_owner,
        ),
    }

    activity_rows = _rows(
        await session.execute(
            select(ActivityLog, User.full_name, User.username)
            .outerjoin(User, User.id == ActivityLog.user_id)
            .order_by(ActivityLog.created_at.desc())
            .limit(10)
        )
    )
    recent_activity = [
        {
            "id": log.id,
            "action": log.action,
            "entity_type": log.entity_type,
            "entity_id": log.entity_id,
            "description": log.description,
            "actor": full_name or username,
            "created_at": log.created_at.isoformat() if log.created_at else None,
        }
        for log, full_name, username in activity_rows
    ]

    views = _rows(
        await session.execute(
            select(RecordView)
            .where(RecordView.user_id == current_user.id)
            .order_by(RecordView.last_viewed_at.desc())
            .limit(8)
        )
    )
    recent_views = [
        {
            "entity_type": v.entity_type,
            "entity_id": v.entity_id,
            "label": v.label,
            "is_pinned": v.is_pinned,
            "last_viewed_at": v.last_viewed_at.isoformat() if v.last_viewed_at else None,
        }
        # `_rows` keeps the SQLAlchemy Row shape, so a single-entity select
        # must be unpacked before attribute access; without the tuple unpack
        # every user who had viewed a record got a 500 from this endpoint.
        for (v,) in views
    ]
    pinned = [v for v in recent_views if v["is_pinned"]]

    owner_rows = _rows(
        await session.execute(
            select(
                User.id,
                User.full_name,
                User.username,
                func.count(Opportunity.id),
                func.coalesce(func.sum(Opportunity.amount), 0),
                func.coalesce(func.sum(Opportunity.amount * Opportunity.probability / 100.0), 0),
            )
            .join(Opportunity, Opportunity.owner_id == User.id)
            .where(Opportunity.status == "open", Opportunity.is_archived.is_(False))
            .group_by(User.id, User.full_name, User.username)
            .order_by(func.sum(Opportunity.amount).desc())
            .limit(10)
        )
    )
    owner_performance = [
        {
            "user_id": row[0],
            "name": row[1] or row[2],
            "open_deals": int(row[3]),
            "pipeline_value": float(row[4] or 0),
            "weighted_forecast": float(row[5] or 0),
        }
        for row in owner_rows
    ]

    return {
        "generated_at": now.isoformat(),
        "role": role_of(current_user),
        "owner_filter": owner,
        "counts": counts,
        "new": {"today": new_today, "week": new_week, "month": new_month},
        "leads": {
            "by_source": leads_by_source,
            "by_industry": leads_by_industry,
            "by_country": leads_by_country,
            "by_lifecycle_stage": leads_by_stage,
            "funnel": funnel,
            "converted": converted_leads,
            "conversion_rate": round(100 * converted_leads / total_leads, 1) if total_leads else None,
            "converted_with_opportunity": converted_with_opp,
        },
        "pipeline": pipeline,
        "opportunities": {"overdue_close": overdue_opps, "stalled_21d": stalled_opps},
        "activities": activities,
        "coverage": coverage,
        "quality": quality,
        "recent_activity": recent_activity,
        "recent_views": recent_views,
        "pinned": pinned,
        "sales_performance": owner_performance,
    }


# ---------------------------------------------------------------------------
# Recent / pinned records
# ---------------------------------------------------------------------------


@router.get("/crm/recent-views")
async def recent_views(
    pinned_only: bool = Query(False),
    session: AsyncSession = Depends(get_session),
    current_user=Depends(get_current_user),
):
    stmt = select(RecordView).where(RecordView.user_id == current_user.id)
    if pinned_only:
        stmt = stmt.where(RecordView.is_pinned.is_(True))
    rows = _rows(await session.execute(stmt.order_by(RecordView.last_viewed_at.desc()).limit(30)))
    return {
        "items": [
            {
                "entity_type": v.entity_type,
                "entity_id": v.entity_id,
                "label": v.label,
                "is_pinned": v.is_pinned,
                "view_count": v.view_count,
                "last_viewed_at": v.last_viewed_at.isoformat() if v.last_viewed_at else None,
            }
            # `_rows` keeps the Row shape; a single-entity select must be
            # unpacked before attribute access.
            for (v,) in rows
        ]
    }


@router.post("/crm/recent-views")
async def record_view(
    body: dict[str, Any],
    session: AsyncSession = Depends(get_session),
    current_user=Depends(get_current_user),
):
    entity_type = str(body.get("entity_type") or "")
    if entity_type not in {"lead", "contact", "company", "opportunity", "activity", "quote"}:
        raise HTTPException(status_code=400, detail="Unsupported entity_type")
    try:
        entity_id = int(body.get("entity_id"))
    except (TypeError, ValueError) as exc:
        raise HTTPException(status_code=400, detail="entity_id is required") from exc
    row = (
        await session.execute(
            select(RecordView).where(
                RecordView.user_id == current_user.id,
                RecordView.entity_type == entity_type,
                RecordView.entity_id == entity_id,
            )
        )
    ).scalars().first()
    if row is None:
        row = RecordView(
            user_id=current_user.id,
            entity_type=entity_type,
            entity_id=entity_id,
            label=(body.get("label") or None),
        )
        session.add(row)
    else:
        row.view_count = (row.view_count or 0) + 1
        row.last_viewed_at = _now()
        if body.get("label"):
            row.label = str(body["label"])[:300]
    await session.commit()
    return {"entity_type": entity_type, "entity_id": entity_id}


@router.post("/crm/recent-views/pin")
async def pin_record(
    body: dict[str, Any],
    session: AsyncSession = Depends(get_session),
    current_user=Depends(get_current_user),
):
    entity_type = str(body.get("entity_type") or "")
    try:
        entity_id = int(body.get("entity_id"))
    except (TypeError, ValueError) as exc:
        raise HTTPException(status_code=400, detail="entity_id is required") from exc
    row = (
        await session.execute(
            select(RecordView).where(
                RecordView.user_id == current_user.id,
                RecordView.entity_type == entity_type,
                RecordView.entity_id == entity_id,
            )
        )
    ).scalars().first()
    pinned = bool(body.get("pinned", True))
    if row is None:
        row = RecordView(
            user_id=current_user.id,
            entity_type=entity_type,
            entity_id=entity_id,
            label=body.get("label"),
            is_pinned=pinned,
        )
        session.add(row)
    else:
        row.is_pinned = pinned
    await session.commit()
    return {"pinned": pinned}


# ---------------------------------------------------------------------------
# Reports
# ---------------------------------------------------------------------------


def _date_range(start: datetime.date | None, end: datetime.date | None):
    lower = datetime.datetime.combine(start, datetime.time.min, tzinfo=datetime.UTC) if start else None
    upper = datetime.datetime.combine(end + datetime.timedelta(days=1), datetime.time.min, tzinfo=datetime.UTC) if end else None
    return lower, upper


async def build_report(
    session: AsyncSession,
    user: Any,
    *,
    start: datetime.date | None = None,
    end: datetime.date | None = None,
    owner_id: int | None = None,
) -> dict[str, Any]:
    owner = _scope_owner(user, owner_id)
    lower, upper = _date_range(start, end)
    now = _now()

    lead_filters = [Lead.is_archived.is_(False)]
    if lower is not None:
        lead_filters.append(Lead.created_at >= lower)
    if upper is not None:
        lead_filters.append(Lead.created_at < upper)
    if owner is not None:
        lead_filters.append(Lead.owner_id == owner)

    source_rows = _rows(
        await session.execute(
            select(
                Lead.lead_source,
                func.count(Lead.id),
                func.count(Lead.converted_contact_id),
                func.coalesce(func.avg(Lead.lead_score), 0),
            )
            .where(and_(*lead_filters))
            .group_by(Lead.lead_source)
            .order_by(func.count(Lead.id).desc())
        )
    )
    lead_sources = [
        {
            "source": row[0] or "Unknown",
            "leads": int(row[1]),
            "converted": int(row[2]),
            "conversion_rate": round(100 * int(row[2]) / int(row[1]), 1) if row[1] else None,
            "avg_score": round(float(row[3] or 0), 1),
        }
        for row in source_rows
    ]

    stage_rows = _rows(
        await session.execute(
            select(Lead.lifecycle_stage, func.count(Lead.id)).where(and_(*lead_filters)).group_by(Lead.lifecycle_stage)
        )
    )
    from nexus.database import LEAD_STAGES

    stage_map = {row[0]: int(row[1]) for row in stage_rows}
    lead_conversion = {
        "stages": [{"stage": s, "leads": stage_map.get(s, 0)} for s in LEAD_STAGES],
        "lead_to_contact": await _count(
            session, Lead, *lead_filters, Lead.converted_contact_id.isnot(None)
        ),
        "lead_to_opportunity": int(
            (
                await session.execute(
                    select(func.count(func.distinct(Opportunity.lead_id))).where(
                        Opportunity.lead_id.isnot(None),
                        *([Opportunity.owner_id == owner] if owner is not None else []),
                    )
                )
            ).scalar()
            or 0
        ),
        "total_leads": await _count(session, Lead, *lead_filters),
    }

    stage_value_rows = _rows(
        await session.execute(
            select(
                Pipeline.name,
                PipelineStage.name,
                PipelineStage.position,
                PipelineStage.probability,
                Opportunity.currency,
                func.count(Opportunity.id),
                func.coalesce(func.sum(Opportunity.amount), 0),
                func.coalesce(func.sum(Opportunity.amount * Opportunity.probability / 100.0), 0),
            )
            .join(PipelineStage, PipelineStage.pipeline_id == Pipeline.id)
            .outerjoin(
                Opportunity,
                and_(
                    Opportunity.stage_id == PipelineStage.id,
                    Opportunity.status == "open",
                    Opportunity.is_archived.is_(False),
                ),
            )
            .group_by(
                Pipeline.name,
                PipelineStage.name,
                PipelineStage.position,
                PipelineStage.probability,
                Opportunity.currency,
                Pipeline.id,
                PipelineStage.id,
            )
            .order_by(Pipeline.id, PipelineStage.position)
        )
    )
    pipeline_by_stage = [
        {
            "pipeline": row[0],
            "stage": row[1],
            "position": row[2],
            "probability": row[3],
            # One row per stage *and currency*: a stage holding rupee and dollar
            # deals yields two rows instead of one meaningless total.
            "currency": (row[4] or "INR").upper(),
            "deals": int(row[5]),
            "value": float(row[6] or 0),
            "weighted": float(row[7] or 0),
        }
        for row in stage_value_rows
    ]

    opp_filters = [Opportunity.is_archived.is_(False)]
    if lower is not None:
        opp_filters.append(Opportunity.created_at >= lower)
    if upper is not None:
        opp_filters.append(Opportunity.created_at < upper)
    if owner is not None:
        opp_filters.append(Opportunity.owner_id == owner)

    # Same rule as the dashboard: never add two currencies together. Values are
    # reported per currency, and the headline figures are the largest currency.
    won_rows = _rows(
        await session.execute(
            select(
                Opportunity.status,
                Opportunity.currency,
                func.count(Opportunity.id),
                func.coalesce(func.sum(Opportunity.amount), 0),
            )
            .where(and_(*opp_filters))
            .group_by(Opportunity.status, Opportunity.currency)
        )
    )

    def empty_status_map() -> dict[str, dict[str, float]]:
        return {key: {"count": 0, "value": 0.0} for key in ("won", "lost", "open")}

    won_by_currency: dict[str, dict[str, dict[str, float]]] = {}
    for status_value, currency, count, total in won_rows:
        code = (currency or "INR").upper()
        bucket = won_by_currency.setdefault(code, empty_status_map())
        if status_value in bucket:
            bucket[status_value]["count"] += int(count)
            bucket[status_value]["value"] += float(total or 0)

    currency_won = []
    for code, bucket in won_by_currency.items():
        total_value = sum(bucket[key]["value"] for key in bucket)
        currency_won.append((total_value, code, bucket))
    currency_won.sort(reverse=True)

    primary_bucket = currency_won[0][2] if currency_won else empty_status_map()
    won_lost: dict[str, Any] = {
        **{key: dict(primary_bucket[key]) for key in ("won", "lost", "open")},
        "currency": currency_won[0][1] if currency_won else "INR",
        "by_currency": [
            {"currency": code, **{key: dict(bucket[key]) for key in ("won", "lost", "open")}}
            for _, code, bucket in currency_won
        ],
        "mixed_currencies": len(currency_won) > 1,
    }
    total_won = sum(bucket["won"]["count"] for _, _, bucket in currency_won)
    total_lost = sum(bucket["lost"]["count"] for _, _, bucket in currency_won)
    won_lost["win_rate"] = round(100 * total_won / (total_won + total_lost), 1) if (total_won + total_lost) else None
    won_lost["average_deal_size"] = (
        round(won_lost["won"]["value"] / won_lost["won"]["count"], 2) if won_lost["won"]["count"] else 0.0
    )

    loss_rows = _rows(
        await session.execute(
            select(
                Opportunity.loss_reason,
                Opportunity.currency,
                func.count(Opportunity.id),
                func.coalesce(func.sum(Opportunity.amount), 0),
            )
            .where(Opportunity.status == "lost", *opp_filters)
            .group_by(Opportunity.loss_reason, Opportunity.currency)
            .order_by(func.count(Opportunity.id).desc())
        )
    )
    loss_reasons = [
        {
            "reason": row[0] or "Not recorded",
            "currency": (row[1] or "INR").upper(),
            "count": int(row[2]),
            "value": float(row[3] or 0),
        }
        for row in loss_rows
    ]

    cycle_stmt = select(
        func.avg(
            func.extract("epoch", Opportunity.closed_at - Opportunity.created_at) / 86400.0
        )
    ).where(Opportunity.status == "won", *opp_filters)
    avg_cycle_days = float((await session.execute(cycle_stmt)).scalar() or 0)

    activity_filters = []
    if lower is not None:
        activity_filters.append(Activity.created_at >= lower)
    if upper is not None:
        activity_filters.append(Activity.created_at < upper)
    if owner is not None:
        activity_filters.append(Activity.owner_id == owner)
    activity_rows = _rows(
        await session.execute(
            select(Activity.type, Activity.status, func.count(Activity.id))
            .where(*activity_filters)
            .group_by(Activity.type, Activity.status)
        )
    )
    activity_summary: dict[str, dict[str, int]] = {}
    for type_value, status_value, count in activity_rows:
        activity_summary.setdefault(type_value, {})[status_value] = int(count)

    owner_activity = _rows(
        await session.execute(
            select(User.id, func.coalesce(User.full_name, User.username), func.count(Activity.id))
            .join(Activity, Activity.owner_id == User.id)
            .where(*activity_filters)
            .group_by(User.id, User.full_name, User.username)
            .order_by(func.count(Activity.id).desc())
        )
    )
    activity_by_owner = [
        {"user_id": row[0], "name": row[1], "activities": int(row[2])} for row in owner_activity
    ]

    follow_up_total = await _count(session, Activity, Activity.type.in_(["task", "follow_up"]), *activity_filters)
    follow_up_done = await _count(
        session,
        Activity,
        Activity.type.in_(["task", "follow_up"]),
        Activity.status == "completed",
        *activity_filters,
    )
    overdue_now = await _count(
        session,
        Activity,
        Activity.status.in_(["open", "in_progress"]),
        Activity.due_at.isnot(None),
        Activity.due_at < now,
        *([Activity.owner_id == owner] if owner is not None else []),
    )
    follow_up = {
        "total": follow_up_total,
        "completed": follow_up_done,
        "completion_rate": round(100 * follow_up_done / follow_up_total, 1) if follow_up_total else None,
        "overdue_now": overdue_now,
    }

    engagement_rows = _rows(
        await session.execute(
            select(Company.id, Company.name, func.count(Activity.id), func.max(Activity.created_at))
            .join(Activity, Activity.company_id == Company.id)
            .where(Activity.created_at >= now - datetime.timedelta(days=90))
            .group_by(Company.id, Company.name)
            .order_by(func.count(Activity.id).desc())
            .limit(15)
        )
    )
    account_engagement = [
        {
            "company_id": row[0],
            "name": row[1],
            "activities_90d": int(row[2]),
            "last_activity": row[3].isoformat() if row[3] else None,
        }
        for row in engagement_rows
    ]

    import_rows = _rows(
        await session.execute(
            select(
                ImportJob.status,
                func.count(ImportJob.id),
                func.coalesce(func.sum(ImportJob.rows_added), 0),
                func.coalesce(func.sum(ImportJob.rows_updated), 0),
                func.coalesce(func.sum(ImportJob.rows_invalid), 0),
            ).group_by(ImportJob.status)
        )
    )
    import_outcomes = [
        {
            "status": row[0],
            "jobs": int(row[1]),
            "rows_added": int(row[2]),
            "rows_updated": int(row[3]),
            "rows_invalid": int(row[4]),
        }
        for row in import_rows
    ]

    contact_live = Contact.is_archived.is_(False)
    total_contacts = await _count(session, Contact, contact_live)
    coverage = {
        "total_contacts": total_contacts,
        "with_email": await _count(session, Contact, contact_live, Contact.email.isnot(None)),
        "with_phone": await _count(session, Contact, contact_live, Contact.phone.isnot(None)),
        "with_linkedin": await _count(session, Contact, contact_live, Contact.linkedin_url.isnot(None)),
        "with_company": await _count(session, Contact, contact_live, Contact.company_id.isnot(None)),
        "invalid_email": await _count(session, Contact, contact_live, Contact.email_status == "invalid"),
    }
    coverage["email_pct"] = round(100 * coverage["with_email"] / max(1, total_contacts), 1)

    data_quality = {
        "duplicates_open": await _count(session, DuplicateCandidate, DuplicateCandidate.status == "open"),
        "leads_below_50": await _count(session, Lead, *(lead_filters + [Lead.data_quality_score < 50])),
        "contacts_below_50": await _count(session, Contact, contact_live, Contact.data_quality_score < 50),
        "companies_below_50": await _count(
            session, Company, Company.is_archived.is_(False), Company.data_quality_score < 50
        ),
        "stale_contacts_180d": await _count(
            session, Contact, contact_live, Contact.updated_at < now - datetime.timedelta(days=180)
        ),
    }

    return {
        "generated_at": now.isoformat(),
        "filters": {
            "start": start.isoformat() if start else None,
            "end": end.isoformat() if end else None,
            "owner_id": owner,
        },
        "definitions": {
            "pipeline_value": "Sum of open opportunity amounts. Not revenue.",
            "weighted_forecast": "Open amount × probability, per deal.",
            "won_value": "Realised closed-won amount.",
            "sales_cycle_days": "Average days from deal creation to close, won deals only.",
        },
        "lead_sources": lead_sources,
        "lead_conversion": lead_conversion,
        "pipeline_by_stage": pipeline_by_stage,
        "won_lost": won_lost,
        "loss_reasons": loss_reasons,
        "sales_cycle_days": round(avg_cycle_days, 1),
        "activities": activity_summary,
        "activity_by_owner": activity_by_owner,
        "follow_up": follow_up,
        "account_engagement": account_engagement,
        "imports": import_outcomes,
        "coverage": coverage,
        "data_quality": data_quality,
    }


@router.get("/crm/reports")
async def reports(
    start: datetime.date | None = Query(None),
    end: datetime.date | None = Query(None),
    owner_id: int | None = Query(None),
    session: AsyncSession = Depends(get_session),
    current_user=Depends(get_current_user),
):
    require_permission(current_user, "view_reports")
    if start and end and end < start:
        raise HTTPException(status_code=400, detail="end must not be before start")
    return await build_report(session, current_user, start=start, end=end, owner_id=owner_id)


@router.get("/crm/reports/export")
async def export_report(
    report: str = Query("lead_sources"),
    start: datetime.date | None = Query(None),
    end: datetime.date | None = Query(None),
    owner_id: int | None = Query(None),
    session: AsyncSession = Depends(get_session),
    current_user=Depends(get_current_user),
):
    require_permission(current_user, "view_reports")
    require_permission(current_user, "export_records")
    data = await build_report(session, current_user, start=start, end=end, owner_id=owner_id)
    sections = {
        "lead_sources": data["lead_sources"],
        "pipeline_by_stage": data["pipeline_by_stage"],
        "activity_by_owner": data["activity_by_owner"],
        "loss_reasons": data["loss_reasons"],
        "account_engagement": data["account_engagement"],
        "imports": data["imports"],
    }
    if report not in sections:
        raise HTTPException(status_code=400, detail=f"report must be one of {', '.join(sections)}")
    rows = sections[report]
    buffer = io.StringIO()
    if rows:
        writer = csv.DictWriter(buffer, fieldnames=list(rows[0].keys()))
        writer.writeheader()
        writer.writerows(rows)
    await record_activity(
        session,
        action="export.report",
        user_id=current_user.id,
        entity_type="report",
        description=f"Exported the {report} report ({len(rows)} rows)",
        metadata={
            "report": report,
            "rows": len(rows),
            "start": start.isoformat() if start else None,
            "end": end.isoformat() if end else None,
            "owner_id": owner_id,
            "format": "csv",
        },
    )
    await session.commit()
    return Response(
        content=buffer.getvalue(),
        media_type="text/csv",
        headers={
            "Content-Disposition": f'attachment; filename="vbase-{report}.csv"',
            # Report exports contain CRM records; keep them out of any cache.
            "Cache-Control": "no-store",
        },
    )


@router.get("/crm/search")
async def crm_search(
    q: str = Query("", min_length=1, max_length=200),
    entities: str = Query("lead,contact,company,opportunity,activity"),
    limit: int = Query(8, ge=1, le=25),
    session: AsyncSession = Depends(get_session),
    current_user=Depends(get_current_user),
):
    """Cross-entity search over real records, scoped to what the user may see."""
    wanted = {e.strip().lower() for e in entities.split(",") if e.strip()}
    like = f"%{q}%"
    results: dict[str, list[dict[str, Any]]] = {}

    if "lead" in wanted:
        stmt = apply_owner_scope(
            select(Lead).where(
                Lead.is_archived.is_(False),
                or_(
                    Lead.full_name.ilike(like),
                    Lead.email.ilike(like),
                    Lead.company_name.ilike(like),
                    Lead.job_title.ilike(like),
                ),
            ),
            Lead.owner_id,
            current_user,
        )
        rows = (await session.execute(stmt.limit(limit))).scalars().all()
        results["lead"] = [
            {"id": r.id, "label": r.display_name or r.email or f"Lead {r.id}",
             "detail": " · ".join(x for x in (r.job_title, r.company_name) if x)}
            for r in rows
        ]
    if "contact" in wanted:
        rows = (
            await session.execute(
                select(Contact).where(
                    Contact.is_archived.is_(False),
                    or_(
                        Contact.full_name.ilike(like),
                        Contact.email.ilike(like),
                        Contact.company_name.ilike(like),
                        Contact.job_title.ilike(like),
                    ),
                ).limit(limit)
            )
        ).scalars().all()
        results["contact"] = [
            {"id": r.id, "label": r.display_name or r.email or f"Contact {r.id}",
             "detail": " · ".join(x for x in (r.job_title, r.company_name) if x)}
            for r in rows
        ]
    if "company" in wanted or "account" in wanted:
        rows = (
            await session.execute(
                select(Company).where(
                    Company.is_archived.is_(False),
                    or_(Company.name.ilike(like), Company.domain.ilike(like), Company.industry.ilike(like)),
                ).limit(limit)
            )
        ).scalars().all()
        results["company"] = [
            {"id": r.id, "label": r.name, "detail": " · ".join(x for x in (r.industry, r.city) if x)}
            for r in rows
        ]
    if "opportunity" in wanted or "deal" in wanted:
        stmt = apply_owner_scope(
            select(Opportunity).where(
                Opportunity.is_archived.is_(False),
                or_(Opportunity.name.ilike(like), Opportunity.next_action.ilike(like)),
            ),
            Opportunity.owner_id,
            current_user,
        )
        rows = (await session.execute(stmt.limit(limit))).scalars().all()
        results["opportunity"] = [
            {"id": r.id, "label": r.name, "detail": f"{r.currency} {float(r.amount or 0):,.0f} · {r.status}"}
            for r in rows
        ]
    if "activity" in wanted:
        stmt = apply_owner_scope(
            select(Activity).where(or_(Activity.title.ilike(like), Activity.description.ilike(like))),
            Activity.owner_id,
            current_user,
        )
        rows = (await session.execute(stmt.limit(limit))).scalars().all()
        results["activity"] = [
            {"id": r.id, "label": r.title, "detail": f"{r.type} · {r.status}"} for r in rows
        ]
    return {"query": q, "results": results, "total": sum(len(v) for v in results.values())}
