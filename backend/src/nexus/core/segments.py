"""Compile saved segment definitions into SQLAlchemy conditions.

A segment stores a *definition*, never a row set, so every evaluation queries
live data. Definitions are shaped as::

    {"match": "all" | "any",
     "rules": [{"field": "industry", "op": "contains", "value": "SaaS"}],
     "groups": [{"match": "any", "rules": [...]}]}

Only allow-listed fields and operators compile; an unknown field is rejected
with 400 rather than silently ignored, so a saved segment can never appear to
filter when it does not. Values are always bound parameters, never interpolated
into SQL.
"""

from __future__ import annotations

import datetime
from typing import Any

from fastapi import HTTPException, status
from sqlalchemy import and_, func, or_, true

from nexus.database import Activity, Company, Contact, Lead, Opportunity

#: field name -> (column, kind). ``kind`` drives value coercion.
FIELD_MAPS: dict[str, dict[str, tuple[Any, str]]] = {
    "lead": {
        "full_name": (Lead.full_name, "text"),
        "email": (Lead.email, "text"),
        "job_title": (Lead.job_title, "text"),
        "company_name": (Lead.company_name, "text"),
        "industry": (Lead.industry, "text"),
        "employee_count": (Lead.employee_count, "number"),
        "city": (Lead.city, "text"),
        "country": (Lead.country, "text"),
        "lead_source": (Lead.lead_source, "text"),
        "campaign": (Lead.campaign, "text"),
        "lifecycle_stage": (Lead.lifecycle_stage, "text"),
        "lead_status": (Lead.lead_status, "text"),
        "priority": (Lead.priority, "text"),
        "lead_score": (Lead.lead_score, "number"),
        "owner_id": (Lead.owner_id, "number"),
        "next_follow_up_at": (Lead.next_follow_up_at, "date"),
        "created_at": (Lead.created_at, "date"),
        "updated_at": (Lead.updated_at, "date"),
        "do_not_contact": (Lead.do_not_contact, "bool"),
        "converted_at": (Lead.converted_at, "date"),
        "data_quality_score": (Lead.data_quality_score, "number"),
    },
    "contact": {
        "full_name": (Contact.full_name, "text"),
        "job_title": (Contact.job_title, "text"),
        "email": (Contact.email, "text"),
        "phone": (Contact.phone, "text"),
        "company_name": (Contact.company_name, "text"),
        "seniority": (Contact.seniority, "text"),
        "department": (Contact.department, "text"),
        "city": (Contact.city, "text"),
        "country": (Contact.country, "text"),
        "stage": (Contact.stage, "text"),
        "owner_id": (Contact.owner_id, "number"),
        "linkedin_url": (Contact.linkedin_url, "text"),
        "created_at": (Contact.created_at, "date"),
        "updated_at": (Contact.updated_at, "date"),
        "data_quality_score": (Contact.data_quality_score, "number"),
        "do_not_contact": (Contact.do_not_contact, "bool"),
    },
    "company": {
        "name": (Company.name, "text"),
        "domain": (Company.domain, "text"),
        "industry": (Company.industry, "text"),
        "employee_count": (Company.employee_count, "number"),
        "company_size": (Company.company_size, "text"),
        "city": (Company.city, "text"),
        "country": (Company.country, "text"),
        "owner_id": (Company.owner_id, "number"),
        "created_at": (Company.created_at, "date"),
        "updated_at": (Company.updated_at, "date"),
        "data_quality_score": (Company.data_quality_score, "number"),
    },
    "opportunity": {
        "name": (Opportunity.name, "text"),
        "amount": (Opportunity.amount, "number"),
        "currency": (Opportunity.currency, "text"),
        "probability": (Opportunity.probability, "number"),
        "status": (Opportunity.status, "text"),
        "owner_id": (Opportunity.owner_id, "number"),
        "pipeline_id": (Opportunity.pipeline_id, "number"),
        "stage_id": (Opportunity.stage_id, "number"),
        "expected_close_date": (Opportunity.expected_close_date, "date"),
        "lead_source": (Opportunity.lead_source, "text"),
        "campaign": (Opportunity.campaign, "text"),
        "created_at": (Opportunity.created_at, "date"),
        "updated_at": (Opportunity.updated_at, "date"),
    },
    "activity": {
        "title": (Activity.title, "text"),
        "type": (Activity.type, "text"),
        "status": (Activity.status, "text"),
        "priority": (Activity.priority, "text"),
        "owner_id": (Activity.owner_id, "number"),
        "due_at": (Activity.due_at, "date"),
        "created_at": (Activity.created_at, "date"),
        "outcome": (Activity.outcome, "text"),
    },
}

MODEL_FOR_ENTITY = {
    "lead": Lead,
    "contact": Contact,
    "company": Company,
    "opportunity": Opportunity,
    "activity": Activity,
}

_ENTITY_ALIASES = {"account": "company", "companies": "company", "deals": "opportunity", "leads": "lead",
                   "contacts": "contact", "opportunities": "opportunity", "activities": "activity"}


def normalise_entity(entity: str) -> str:
    key = (entity or "").strip().lower()
    key = _ENTITY_ALIASES.get(key, key)
    if key not in FIELD_MAPS:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Unsupported entity '{entity}'. Use one of: {', '.join(FIELD_MAPS)}",
        )
    return key


def _coerce(kind: str, value: Any) -> Any:
    if value is None:
        return None
    if kind == "number":
        try:
            return float(value) if isinstance(value, float) or "." in str(value) else int(value)
        except (TypeError, ValueError) as exc:
            raise HTTPException(status_code=400, detail=f"Expected a number, got {value!r}") from exc
    if kind == "bool":
        if isinstance(value, bool):
            return value
        return str(value).strip().lower() in {"1", "true", "yes", "on"}
    if kind == "date":
        if isinstance(value, datetime.datetime):
            return value
        text = str(value).strip().replace("Z", "+00:00")
        try:
            parsed = datetime.datetime.fromisoformat(text)
        except ValueError:
            try:
                parsed = datetime.datetime.combine(
                    datetime.date.fromisoformat(text[:10]), datetime.time.min
                )
            except ValueError as exc:
                raise HTTPException(status_code=400, detail=f"Expected a date, got {value!r}") from exc
        return parsed if parsed.tzinfo else parsed.replace(tzinfo=datetime.UTC)
    return str(value)


def _rule_condition(entity: str, rule: dict[str, Any]):
    field = str(rule.get("field") or "").strip()
    op = str(rule.get("op") or "eq").strip().lower()
    value = rule.get("value")
    columns = FIELD_MAPS[entity]
    if field not in columns:
        raise HTTPException(
            status_code=400,
            detail=f"Unknown field '{field}' for {entity}. Allowed: {', '.join(sorted(columns))}",
        )
    column, kind = columns[field]

    if op in {"is_set", "not_empty"}:
        return column.isnot(None)
    if op in {"is_not_set", "is_empty", "blank"}:
        return or_(column.is_(None), column == "")
    if op in {"overdue"}:
        return and_(column.isnot(None), column < func.now())
    if op in {"within_days", "next_days"}:
        days = int(float(value))
        return and_(
            column.isnot(None),
            column >= func.now(),
            column <= func.now() + datetime.timedelta(days=days),
        )
    if op in {"older_than_days", "not_contacted_days"}:
        days = int(float(value))
        return or_(column.is_(None), column < func.now() - datetime.timedelta(days=days))

    coerced = _coerce(kind, value)
    if op in {"eq", "="}:
        return column == coerced
    if op in {"ne", "!="}:
        return or_(column.is_(None), column != coerced)
    if op in {"contains", "like"}:
        return column.ilike(f"%{coerced}%")
    if op == "not_contains":
        return or_(column.is_(None), ~column.ilike(f"%{coerced}%"))
    if op == "starts_with":
        return column.ilike(f"{coerced}%")
    if op in {"gt", ">"}:
        return column > coerced
    if op in {"gte", ">="}:
        return column >= coerced
    if op in {"lt", "<"}:
        return column < coerced
    if op in {"lte", "<="}:
        return column <= coerced
    if op in {"in", "any_of"}:
        values = value if isinstance(value, list) else [v.strip() for v in str(value).split(",") if v.strip()]
        return column.in_([_coerce(kind, v) for v in values])
    if op in {"not_in", "none_of"}:
        values = value if isinstance(value, list) else [v.strip() for v in str(value).split(",") if v.strip()]
        return or_(column.is_(None), column.notin_([_coerce(kind, v) for v in values]))
    if op == "between":
        if not isinstance(value, list) or len(value) != 2:
            raise HTTPException(status_code=400, detail="between expects [low, high]")
        return column.between(_coerce(kind, value[0]), _coerce(kind, value[1]))
    raise HTTPException(status_code=400, detail=f"Unsupported operator '{op}'")


def build_condition(entity: str, definition: dict[str, Any] | None, *, default_model=None):
    """Compile a definition into a single SQLAlchemy boolean expression."""
    entity = normalise_entity(entity)
    definition = definition or {}
    rules = definition.get("rules") or []
    groups = definition.get("groups") or []
    if not rules and not groups:
        return true()

    compiled: list[Any] = [_rule_condition(entity, rule) for rule in rules if rule.get("field")]
    for group in groups:
        group_rules = [r for r in (group.get("rules") or []) if r.get("field")]
        if not group_rules:
            continue
        conditions = [_rule_condition(entity, r) for r in group_rules]
        compiled.append(or_(*conditions) if str(group.get("match", "any")).lower() == "any" else and_(*conditions))
    if not compiled:
        return true()
    match = str(definition.get("match", "all")).lower()
    return or_(*compiled) if match == "any" else and_(*compiled)

