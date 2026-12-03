"""CSV/XLSX import for opportunities (deals).

This is intentionally separate from the contact/company import wizard: deals
carry numeric money, dates, stage and owner references, and coercing those
through the row-normaliser used for people would quietly mangle them. Rows are
validated, previewed without writing, and only then committed.

Every row's outcome is reported. A row is rejected — never silently skipped —
when its account does not exist, its stage is unknown, its owner email is not a
user in this workspace, its amount is negative, or its date is unparseable. The
goal is that what the CSV says is what the pipeline shows.
"""

from __future__ import annotations

import csv
import datetime
import io
from decimal import Decimal, InvalidOperation
from typing import Any

import pandas as pd
from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from fastapi.responses import Response
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from nexus.api.deps import get_current_user
from nexus.core.config import settings
from nexus.core.db import get_session
from nexus.core.permissions import require_permission
from nexus.database import Company, Opportunity, Pipeline, PipelineStage, User

router = APIRouter(tags=["opportunity-import"])

#: Canonical header -> accepted aliases, lower-cased and stripped.
_COLUMNS: dict[str, tuple[str, ...]] = {
    "name": ("name", "deal", "deal name", "opportunity", "opportunity name", "title"),
    "account": ("account", "company", "account name", "company name", "organisation"),
    "stage": ("stage", "pipeline stage", "deal stage"),
    "amount": ("amount", "value", "deal value", "revenue"),
    "currency": ("currency", "ccy"),
    "probability": ("probability", "win probability", "prob %", "probability %"),
    "expected_close_date": (
        "expected_close_date",
        "close date",
        "expected close",
        "expected close date",
        "closing date",
    ),
    "owner_email": ("owner_email", "owner email", "owner", "rep", "sales rep"),
    "lead_source": ("lead_source", "source", "lead source"),
    "next_action": ("next_action", "next step", "next action"),
    "notes": ("notes", "note", "description"),
}

_TEMPLATE_HEADERS = [
    "name",
    "account",
    "stage",
    "amount",
    "currency",
    "probability",
    "expected_close_date",
    "owner_email",
    "lead_source",
    "next_action",
    "notes",
]


def _normalise_header(value: Any) -> str:
    return " ".join(str(value).strip().lower().replace("_", " ").split())


def _read_table(filename: str, content: bytes) -> pd.DataFrame:
    ext = filename.rsplit(".", 1)[-1].lower() if "." in filename else ""
    # ``allowed_upload_extensions`` is configured with leading dots (".csv").
    suffix = f".{ext}" if ext else ""
    if suffix not in settings.allowed_upload_extensions:
        raise HTTPException(
            status_code=400,
            detail=f"Unsupported file type: {ext or 'unknown'}. Allowed: {', '.join(settings.allowed_upload_extensions)}",
        )
    try:
        if ext == "csv":
            try:
                return pd.read_csv(io.BytesIO(content), dtype=str, keep_default_na=False, encoding="utf-8-sig")
            except UnicodeDecodeError:
                return pd.read_csv(io.BytesIO(content), dtype=str, keep_default_na=False, encoding="latin-1")
        return pd.read_excel(io.BytesIO(content), dtype=str)
    except Exception as exc:  # a malformed file is a client error, not a 500
        raise HTTPException(status_code=400, detail=f"Could not read {filename}: {exc}") from exc


def _value(row: dict[str, Any], key: str) -> str:
    raw = row.get(key)
    if raw is None:
        return ""
    if isinstance(raw, float) and pd.isna(raw):
        return ""
    return str(raw).strip()


def _parse_date(raw: str) -> datetime.date | None:
    if not raw:
        return None
    parsed = pd.to_datetime(raw, errors="coerce", dayfirst=True)
    if parsed is None or pd.isna(parsed):
        raise ValueError(f"'{raw}' is not a date (use YYYY-MM-DD)")
    return parsed.date()


def _parse_money(raw: str, field: str) -> Decimal:
    if not raw:
        return Decimal("0")
    cleaned = raw.replace(",", "").replace("₹", "").replace("$", "").strip()
    try:
        value = Decimal(cleaned)
    except InvalidOperation as exc:
        raise ValueError(f"{field} '{raw}' is not a number") from exc
    if value < 0:
        raise ValueError(f"{field} cannot be negative")
    return value.quantize(Decimal("0.01"))


@router.get("/import/opportunities/template")
async def opportunity_template(current_user=Depends(get_current_user)):
    """A CSV with the exact headers the importer recognises."""
    require_permission(current_user, "import_records")
    buffer = io.StringIO()
    writer = csv.writer(buffer)
    writer.writerow(_TEMPLATE_HEADERS)
    writer.writerow(
        [
            "Acme renewal",
            "Acme Industries",
            "Discovery",
            "450000",
            "INR",
            "25",
            "2026-12-31",
            "",
            "Expansion",
            "Book technical workshop",
            "",
        ]
    )
    return Response(
        content=buffer.getvalue(),
        media_type="text/csv",
        headers={"Content-Disposition": 'attachment; filename="vbase-opportunities-template.csv"'},
    )


@router.post("/import/opportunities")
async def import_opportunities(
    file: UploadFile = File(...),
    dry_run: bool = Form(True),
    pipeline_id: int | None = Form(None),
    session: AsyncSession = Depends(get_session),
    current_user=Depends(get_current_user),
):
    """Validate (and optionally create) opportunities from a spreadsheet.

    ``dry_run=true`` (the default) writes nothing. The same payload committed
    with ``dry_run=false`` creates the rows the preview reported as valid.
    """
    require_permission(current_user, "import_records")
    content = await file.read()
    if not content:
        raise HTTPException(status_code=400, detail="The uploaded file is empty")
    if len(content) > settings.max_upload_bytes:
        raise HTTPException(
            status_code=400,
            detail=f"File too large. Maximum: {settings.max_upload_bytes // (1024 * 1024)}MB",
        )

    frame = _read_table(file.filename or "upload", content)
    if frame.empty:
        raise HTTPException(status_code=400, detail="The file has no data rows")

    # Column resolution: a duplicate alias must not silently pick the last one.
    resolved: dict[str, str] = {}
    seen: dict[str, str] = {}
    for column in frame.columns:
        normalised = _normalise_header(column)
        for canonical, aliases in _COLUMNS.items():
            if normalised in aliases and canonical not in resolved:
                resolved[canonical] = column
                seen[canonical] = column
                break
    if "name" not in resolved:
        raise HTTPException(
            status_code=400,
            detail="The file needs a deal name column. Recognised headers: "
            + ", ".join(_TEMPLATE_HEADERS),
        )

    pipeline = None
    if pipeline_id is not None:
        pipeline = await session.get(Pipeline, pipeline_id)
        if pipeline is None:
            raise HTTPException(status_code=400, detail="Pipeline not found")
    else:
        pipeline = (
            await session.execute(select(Pipeline).where(Pipeline.is_default.is_(True)))
        ).scalars().first()
        if pipeline is None:
            pipeline = (await session.execute(select(Pipeline).order_by(Pipeline.id))).scalars().first()
    if pipeline is None:
        raise HTTPException(status_code=400, detail="No pipeline exists. Create one first.")

    stages = list(
        (await session.execute(select(PipelineStage).where(PipelineStage.pipeline_id == pipeline.id))).scalars().all()
    )
    stages_by_name = {stage.name.strip().lower(): stage for stage in stages}
    default_stage = min(stages, key=lambda stage: stage.position)

    companies = list((await session.execute(select(Company))).scalars().all())
    accounts_by_name = {" ".join(c.name.strip().lower().split()): c for c in companies}
    users_by_email = {
        (user.email or "").strip().lower(): user
        for user in (await session.execute(select(User))).scalars().all()
        if user.email
    }

    items: list[dict[str, Any]] = []
    created = 0
    invalid = 0
    # Created rows are held until the end of the file and flushed once. A flush
    # per row is a round trip per row, which made a few thousand rows take
    # minutes against a remote database.
    pending: list[tuple[dict[str, Any], Opportunity]] = []

    def record(row_number: int, outcome: str, reason: str | None = None, deal_id: int | None = None) -> None:
        items.append(
            {"row": row_number, "status": outcome, "reason": reason, "opportunity_id": deal_id}
        )

    for index, raw in enumerate(frame.to_dict(orient="records"), start=2):  # row 1 is the header
        row = {canonical: _value(raw, column) for canonical, column in resolved.items()}
        name = row.get("name", "").strip()
        if not name:
            invalid += 1
            record(index, "invalid", "Missing deal name")
            continue

        account_name = row.get("account", "").strip()
        account = None
        if account_name:
            account = accounts_by_name.get(" ".join(account_name.lower().split()))
            if account is None:
                invalid += 1
                record(index, "invalid", f"Account '{account_name}' does not exist")
                continue

        stage_name = row.get("stage", "").strip()
        stage = stages_by_name.get(stage_name.lower()) if stage_name else default_stage
        if stage is None:
            invalid += 1
            record(index, "invalid", f"Stage '{stage_name}' is not in pipeline '{pipeline.name}'")
            continue

        try:
            amount = _parse_money(row.get("amount", ""), "amount")
            close_date = _parse_date(row.get("expected_close_date", ""))
        except ValueError as exc:
            invalid += 1
            record(index, "invalid", str(exc))
            continue

        probability_raw = row.get("probability", "").strip().rstrip("%")
        try:
            probability = int(float(probability_raw)) if probability_raw else stage.probability
        except ValueError:
            invalid += 1
            record(index, "invalid", f"probability '{row.get('probability')}' is not a number")
            continue
        if probability < 0 or probability > 100:
            invalid += 1
            record(index, "invalid", "probability must be between 0 and 100")
            continue

        owner = None
        owner_email = row.get("owner_email", "").strip().lower()
        if owner_email:
            owner = users_by_email.get(owner_email)
            if owner is None:
                invalid += 1
                record(index, "invalid", f"Owner '{owner_email}' is not a user in this workspace")
                continue

        currency = (row.get("currency", "") or "INR").upper()[:3]
        deal_status = "won" if stage.is_won else "lost" if stage.is_lost else "open"
        now = datetime.datetime.now(datetime.UTC)

        if dry_run:
            created += 1
            record(index, "valid", None, None)
            continue

        deal = Opportunity(
            name=name[:300],
            account_id=account.id if account else None,
            pipeline_id=pipeline.id,
            stage_id=stage.id,
            owner_id=owner.id if owner else None,
            amount=amount,
            currency=currency,
            probability=probability,
            expected_close_date=close_date,
            status=deal_status,
            lead_source=row.get("lead_source") or None,
            next_action=row.get("next_action") or None,
            notes=row.get("notes") or None,
            closed_at=now if deal_status != "open" else None,
            won_at=now if deal_status == "won" else None,
            lost_at=now if deal_status == "lost" else None,
            created_by_id=current_user.id,
        )
        session.add(deal)
        created += 1
        entry = {"row": index, "status": "created", "reason": None, "opportunity_id": None}
        items.append(entry)
        pending.append((entry, deal))

    if pending:
        # One round trip for the whole file; ids are only known after the flush,
        # so the per-row report is filled in here rather than inside the loop.
        await session.flush()
        for entry, deal in pending:
            entry["opportunity_id"] = deal.id

    if not dry_run:
        await session.commit()

    return {
        "dry_run": dry_run,
        "filename": file.filename,
        "pipeline": {"id": pipeline.id, "name": pipeline.name},
        "rows_total": len(frame.index),
        "created": created if not dry_run else 0,
        "valid": created,
        "invalid": invalid,
        "items": items[:500],
        "truncated": len(items) > 500,
        "recognised_columns": sorted(seen),
        "ignored_columns": [str(c) for c in frame.columns if c not in seen.values()],
        "note": "Preview only — nothing was written." if dry_run else "Rows were written to PostgreSQL.",
    }
