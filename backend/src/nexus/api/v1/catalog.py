"""Products, quotes and line items.

Money is computed on the server with :class:`decimal.Decimal`, never in the
browser, and every total is persisted so a quote cannot render differently
later. The rounding rule is explicit: each line is rounded to two decimals
after its discount, tax is charged on the discounted line, and the document
total is subtotal − discount + tax.

A quote is an *internal price summary*. The printable endpoint says so; it is
not a contract, an invoice, or a payment request, and no signature is modelled.
"""

from __future__ import annotations

import datetime
import html
from decimal import ROUND_HALF_UP, Decimal
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import HTMLResponse
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from nexus.api.deps import get_current_user
from nexus.core.audit import record_activity, record_audit
from nexus.core.db import get_session
from nexus.core.permissions import require_permission
from nexus.database import Company, Contact, Opportunity, Product, Quote, QuoteLineItem

router = APIRouter(tags=["catalog"])

TWO = Decimal("0.01")


def _money(value: Any) -> Decimal:
    return Decimal(str(value or 0)).quantize(TWO, rounding=ROUND_HALF_UP)


def _num(value: Any, default: str = "0") -> Decimal:
    try:
        return Decimal(str(value))
    except Exception as exc:  # noqa: BLE001 - a bad body is a 400
        raise HTTPException(status_code=400, detail=f"Invalid number: {value!r}") from exc


def _product(row: Product) -> dict[str, Any]:
    return {
        "id": row.id,
        "name": row.name,
        "sku": row.sku,
        "description": row.description,
        "unit_price": float(row.unit_price or 0),
        "currency": row.currency,
        "tax_rate": float(row.tax_rate or 0),
        "billing_type": row.billing_type,
        "is_active": row.is_active,
        "created_at": row.created_at.isoformat() if row.created_at else None,
    }


def _line(row: QuoteLineItem) -> dict[str, Any]:
    return {
        "id": row.id,
        "product_id": row.product_id,
        "description": row.description,
        "quantity": float(row.quantity or 0),
        "unit_price": float(row.unit_price or 0),
        "discount_pct": float(row.discount_pct or 0),
        "tax_rate": float(row.tax_rate or 0),
        "line_total": float(row.line_total or 0),
        "position": row.position,
    }


async def _quote_payload(session: AsyncSession, quote: Quote) -> dict[str, Any]:
    items = list(
        (
            await session.execute(
                select(QuoteLineItem)
                .where(QuoteLineItem.quote_id == quote.id)
                .order_by(QuoteLineItem.position, QuoteLineItem.id)
            )
        )
        .scalars()
        .all()
    )
    account = await session.get(Company, quote.account_id) if quote.account_id else None
    contact = await session.get(Contact, quote.contact_id) if quote.contact_id else None
    opportunity = await session.get(Opportunity, quote.opportunity_id) if quote.opportunity_id else None
    return {
        "id": quote.id,
        "quote_number": quote.quote_number,
        "opportunity_id": quote.opportunity_id,
        "opportunity_name": opportunity.name if opportunity else None,
        "account_id": quote.account_id,
        "account_name": account.name if account else None,
        "contact_id": quote.contact_id,
        "contact_name": contact.display_name if contact else None,
        "status": quote.status,
        "currency": quote.currency,
        "valid_until": quote.valid_until.isoformat() if quote.valid_until else None,
        "subtotal": float(quote.subtotal or 0),
        "discount_total": float(quote.discount_total or 0),
        "tax_total": float(quote.tax_total or 0),
        "total": float(quote.total or 0),
        "notes": quote.notes,
        "terms": quote.terms,
        "items": [_line(i) for i in items],
        "created_at": quote.created_at.isoformat() if quote.created_at else None,
        "updated_at": quote.updated_at.isoformat() if quote.updated_at else None,
    }


async def _recalculate(session: AsyncSession, quote: Quote) -> None:
    items = list(
        (await session.execute(select(QuoteLineItem).where(QuoteLineItem.quote_id == quote.id)))
        .scalars()
        .all()
    )
    subtotal = Decimal("0")
    discount = Decimal("0")
    tax = Decimal("0")
    for item in items:
        quantity = _num(item.quantity)
        price = _num(item.unit_price)
        gross = _money(quantity * price)
        line_discount = _money(gross * _num(item.discount_pct) / Decimal("100"))
        net = _money(gross - line_discount)
        line_tax = _money(net * _num(item.tax_rate) / Decimal("100"))
        item.line_total = net
        subtotal += gross
        discount += line_discount
        tax += line_tax
    quote.subtotal = _money(subtotal)
    quote.discount_total = _money(discount)
    quote.tax_total = _money(tax)
    quote.total = _money(subtotal - discount + tax)


# ---------------------------------------------------------------------------
# Products
# ---------------------------------------------------------------------------


@router.get("/products")
async def list_products(
    q: str = Query("", max_length=200),
    active_only: bool = Query(False),
    session: AsyncSession = Depends(get_session),
    current_user=Depends(get_current_user),
):
    stmt = select(Product)
    if q:
        stmt = stmt.where(func.lower(Product.name).like(f"%{q.lower()}%"))
    if active_only:
        stmt = stmt.where(Product.is_active.is_(True))
    rows = list((await session.execute(stmt.order_by(Product.name))).scalars().all())
    return {"items": [_product(r) for r in rows], "total": len(rows)}


@router.post("/products", status_code=201)
async def create_product(
    body: dict[str, Any],
    session: AsyncSession = Depends(get_session),
    current_user=Depends(get_current_user),
):
    require_permission(current_user, "manage_products")
    name = (body.get("name") or "").strip()
    if not name:
        raise HTTPException(status_code=400, detail="Product name is required")
    if body.get("sku"):
        existing = (
            await session.execute(select(Product).where(Product.sku == body["sku"]))
        ).scalars().first()
        if existing:
            raise HTTPException(status_code=409, detail="That SKU already exists")
    row = Product(
        name=name[:200],
        sku=(body.get("sku") or None),
        description=body.get("description"),
        unit_price=_num(body.get("unit_price")),
        currency=str(body.get("currency") or "INR")[:3].upper(),
        tax_rate=_num(body.get("tax_rate")),
        billing_type=str(body.get("billing_type") or "one_time"),
        is_active=bool(body.get("is_active", True)),
        created_by_id=current_user.id,
    )
    if row.unit_price < 0 or row.tax_rate < 0 or row.tax_rate > 100:
        raise HTTPException(status_code=400, detail="Price must be >= 0 and tax rate 0-100")
    session.add(row)
    await session.commit()
    await session.refresh(row)
    return _product(row)


@router.patch("/products/{product_id}")
async def update_product(
    product_id: int,
    body: dict[str, Any],
    session: AsyncSession = Depends(get_session),
    current_user=Depends(get_current_user),
):
    require_permission(current_user, "manage_products")
    row = await session.get(Product, product_id)
    if row is None:
        raise HTTPException(status_code=404, detail="Product not found")
    for field in ("name", "sku", "description", "billing_type"):
        if field in body:
            setattr(row, field, body[field])
    if "currency" in body:
        row.currency = str(body["currency"])[:3].upper()
    if "unit_price" in body:
        row.unit_price = _num(body["unit_price"])
    if "tax_rate" in body:
        row.tax_rate = _num(body["tax_rate"])
    if "is_active" in body:
        row.is_active = bool(body["is_active"])
    await session.commit()
    await session.refresh(row)
    return _product(row)


@router.delete("/products/{product_id}", status_code=204)
async def delete_product(
    product_id: int,
    session: AsyncSession = Depends(get_session),
    current_user=Depends(get_current_user),
):
    require_permission(current_user, "manage_products")
    row = await session.get(Product, product_id)
    if row is None:
        raise HTTPException(status_code=404, detail="Product not found")
    in_use = (
        await session.execute(
            select(func.count(QuoteLineItem.id)).where(QuoteLineItem.product_id == product_id)
        )
    ).scalar() or 0
    if in_use:
        row.is_active = False
        await session.commit()
        return
    await session.delete(row)
    await session.commit()


# ---------------------------------------------------------------------------
# Quotes
# ---------------------------------------------------------------------------


@router.get("/quotes")
async def list_quotes(
    status_: str = Query("", alias="status"),
    opportunity_id: int | None = Query(None),
    q: str = Query("", max_length=100),
    page: int = Query(1, ge=1),
    page_size: int = Query(50, ge=1, le=200),
    session: AsyncSession = Depends(get_session),
    current_user=Depends(get_current_user),
):
    stmt = select(Quote)
    if status_:
        stmt = stmt.where(Quote.status == status_)
    if opportunity_id is not None:
        stmt = stmt.where(Quote.opportunity_id == opportunity_id)
    if q:
        stmt = stmt.where(Quote.quote_number.ilike(f"%{q}%"))
    total = (await session.execute(select(func.count()).select_from(stmt.subquery()))).scalar() or 0
    rows = list(
        (
            await session.execute(
                stmt.order_by(Quote.created_at.desc()).offset((page - 1) * page_size).limit(page_size)
            )
        )
        .scalars()
        .all()
    )
    return {"items": [await _quote_payload(session, r) for r in rows], "total": total, "page": page}


@router.post("/quotes", status_code=201)
async def create_quote(
    body: dict[str, Any],
    session: AsyncSession = Depends(get_session),
    current_user=Depends(get_current_user),
):
    require_permission(current_user, "issue_quotes")
    opportunity = None
    if body.get("opportunity_id"):
        opportunity = await session.get(Opportunity, int(body["opportunity_id"]))
        if opportunity is None:
            raise HTTPException(status_code=404, detail="Opportunity not found")

    valid_until = body.get("valid_until")
    if valid_until:
        try:
            valid_until = datetime.date.fromisoformat(str(valid_until)[:10])
        except ValueError as exc:
            raise HTTPException(status_code=400, detail="Invalid valid_until") from exc

    quote = Quote(
        quote_number="PENDING",
        opportunity_id=opportunity.id if opportunity else None,
        account_id=body.get("account_id") or (opportunity.account_id if opportunity else None),
        contact_id=body.get("contact_id") or (opportunity.primary_contact_id if opportunity else None),
        status="draft",
        currency=str(body.get("currency") or (opportunity.currency if opportunity else "INR"))[:3].upper(),
        valid_until=valid_until,
        notes=body.get("notes"),
        terms=body.get("terms")
        or "Internal price summary. Not a contract, invoice or payment request.",
        created_by_id=current_user.id,
    )
    session.add(quote)
    await session.flush()
    quote.quote_number = f"Q-{datetime.date.today().year}-{quote.id:05d}"

    for position, raw in enumerate(body.get("items") or []):
        quantity = _num(raw.get("quantity"), "1")
        unit_price = _num(raw.get("unit_price"))
        discount = _num(raw.get("discount_pct"))
        tax_rate = _num(raw.get("tax_rate"))
        description = (raw.get("description") or "").strip()
        if not description:
            raise HTTPException(status_code=400, detail="Every line needs a description")
        session.add(
            QuoteLineItem(
                quote_id=quote.id,
                product_id=raw.get("product_id"),
                description=description[:300],
                quantity=quantity,
                unit_price=unit_price,
                discount_pct=discount,
                tax_rate=tax_rate,
                line_total=_money(quantity * unit_price * (Decimal("1") - discount / Decimal("100"))),
                position=position,
            )
        )
    await session.flush()
    await _recalculate(session, quote)
    await record_audit(
        session,
        action="create",
        entity_type="quote",
        entity_id=quote.id,
        user_id=current_user.id,
        after={"quote_number": quote.quote_number, "total": float(quote.total)},
    )
    await session.commit()
    await session.refresh(quote)
    return await _quote_payload(session, quote)


@router.get("/quotes/{quote_id}")
async def get_quote(
    quote_id: int,
    session: AsyncSession = Depends(get_session),
    current_user=Depends(get_current_user),
):
    quote = await session.get(Quote, quote_id)
    if quote is None:
        raise HTTPException(status_code=404, detail="Quote not found")
    return await _quote_payload(session, quote)


@router.patch("/quotes/{quote_id}")
async def update_quote(
    quote_id: int,
    body: dict[str, Any],
    session: AsyncSession = Depends(get_session),
    current_user=Depends(get_current_user),
):
    require_permission(current_user, "issue_quotes")
    quote = await session.get(Quote, quote_id)
    if quote is None:
        raise HTTPException(status_code=404, detail="Quote not found")
    if quote.status in {"accepted", "declined"}:
        raise HTTPException(status_code=409, detail="Accepted/declined quotes are read-only")
    for field in ("notes", "terms"):
        if field in body:
            setattr(quote, field, body[field])
    if "valid_until" in body:
        value = body["valid_until"]
        quote.valid_until = datetime.date.fromisoformat(str(value)[:10]) if value else None
    if "currency" in body:
        quote.currency = str(body["currency"])[:3].upper()
    await session.commit()
    await session.refresh(quote)
    return await _quote_payload(session, quote)


@router.post("/quotes/{quote_id}/items", status_code=201)
async def add_line_item(
    quote_id: int,
    body: dict[str, Any],
    session: AsyncSession = Depends(get_session),
    current_user=Depends(get_current_user),
):
    require_permission(current_user, "issue_quotes")
    quote = await session.get(Quote, quote_id)
    if quote is None:
        raise HTTPException(status_code=404, detail="Quote not found")
    if quote.status in {"accepted", "declined"}:
        raise HTTPException(status_code=409, detail="Accepted/declined quotes are read-only")
    description = (body.get("description") or "").strip()
    if not description:
        raise HTTPException(status_code=400, detail="Description is required")
    position = (
        await session.execute(
            select(func.coalesce(func.max(QuoteLineItem.position), -1)).where(QuoteLineItem.quote_id == quote.id)
        )
    ).scalar() or 0
    item = QuoteLineItem(
        quote_id=quote.id,
        product_id=body.get("product_id"),
        description=description[:300],
        quantity=_num(body.get("quantity"), "1"),
        unit_price=_num(body.get("unit_price")),
        discount_pct=_num(body.get("discount_pct")),
        tax_rate=_num(body.get("tax_rate")),
        position=int(position) + 1,
    )
    session.add(item)
    await session.flush()
    await _recalculate(session, quote)
    await session.commit()
    await session.refresh(item)
    return _line(item)


@router.patch("/quotes/{quote_id}/items/{item_id}")
async def update_line_item(
    quote_id: int,
    item_id: int,
    body: dict[str, Any],
    session: AsyncSession = Depends(get_session),
    current_user=Depends(get_current_user),
):
    require_permission(current_user, "issue_quotes")
    quote = await session.get(Quote, quote_id)
    item = await session.get(QuoteLineItem, item_id)
    if quote is None or item is None or item.quote_id != quote.id:
        raise HTTPException(status_code=404, detail="Line item not found")
    if quote.status in {"accepted", "declined"}:
        raise HTTPException(status_code=409, detail="Accepted/declined quotes are read-only")
    if "description" in body:
        item.description = str(body["description"])[:300]
    for field in ("quantity", "unit_price", "discount_pct", "tax_rate"):
        if field in body:
            setattr(item, field, _num(body[field]))
    if "product_id" in body:
        item.product_id = body["product_id"]
    await session.flush()
    await _recalculate(session, quote)
    await session.commit()
    await session.refresh(item)
    return _line(item)


@router.delete("/quotes/{quote_id}/items/{item_id}", status_code=204)
async def delete_line_item(
    quote_id: int,
    item_id: int,
    session: AsyncSession = Depends(get_session),
    current_user=Depends(get_current_user),
):
    require_permission(current_user, "issue_quotes")
    quote = await session.get(Quote, quote_id)
    item = await session.get(QuoteLineItem, item_id)
    if quote is None or item is None or item.quote_id != quote.id:
        raise HTTPException(status_code=404, detail="Line item not found")
    if quote.status in {"accepted", "declined"}:
        raise HTTPException(status_code=409, detail="Accepted/declined quotes are read-only")
    await session.delete(item)
    await session.flush()
    await _recalculate(session, quote)
    await session.commit()


@router.post("/quotes/{quote_id}/status")
async def set_quote_status(
    quote_id: int,
    body: dict[str, Any],
    session: AsyncSession = Depends(get_session),
    current_user=Depends(get_current_user),
):
    require_permission(current_user, "issue_quotes")
    quote = await session.get(Quote, quote_id)
    if quote is None:
        raise HTTPException(status_code=404, detail="Quote not found")
    target = str(body.get("status") or "")
    allowed = {
        "draft": {"sent"},
        "sent": {"accepted", "declined", "expired"},
        "accepted": set(),
        "declined": set(),
        "expired": set(),
    }
    if target not in allowed.get(quote.status, set()):
        raise HTTPException(
            status_code=409,
            detail=f"Cannot move a {quote.status} quote to {target}",
        )
    quote.status = target
    await record_activity(
        session,
        action="quote_status_changed",
        user_id=current_user.id,
        entity_type="quotes",
        entity_id=quote.id,
        description=f"Quote {quote.quote_number} marked {target}",
    )
    await session.commit()
    await session.refresh(quote)
    return await _quote_payload(session, quote)


@router.delete("/quotes/{quote_id}", status_code=204)
async def delete_quote(
    quote_id: int,
    session: AsyncSession = Depends(get_session),
    current_user=Depends(get_current_user),
):
    require_permission(current_user, "manage_products")
    quote = await session.get(Quote, quote_id)
    if quote is None:
        raise HTTPException(status_code=404, detail="Quote not found")
    await session.delete(quote)
    await session.commit()


@router.get("/quotes/{quote_id}/print", response_class=HTMLResponse)
async def print_quote(
    quote_id: int,
    session: AsyncSession = Depends(get_session),
    current_user=Depends(get_current_user),
):
    """Printable HTML a browser can save as PDF. No external service involved."""
    quote = await session.get(Quote, quote_id)
    if quote is None:
        raise HTTPException(status_code=404, detail="Quote not found")
    payload = await _quote_payload(session, quote)
    rows = "".join(
        "<tr>"
        f"<td>{html.escape(i['description'])}</td>"
        f"<td class='n'>{i['quantity']:g}</td>"
        f"<td class='n'>{i['unit_price']:,.2f}</td>"
        f"<td class='n'>{i['discount_pct']:g}%</td>"
        f"<td class='n'>{i['tax_rate']:g}%</td>"
        f"<td class='n'>{i['line_total']:,.2f}</td>"
        "</tr>"
        for i in payload["items"]
    )
    document = f"""<!doctype html>
<html><head><meta charset="utf-8"><title>{html.escape(payload['quote_number'])}</title>
<style>
 body{{font-family:system-ui,Segoe UI,Arial,sans-serif;color:#0f172a;margin:32px;}}
 h1{{font-size:22px;margin:0 0 4px}} .muted{{color:#64748b;font-size:12px}}
 table{{width:100%;border-collapse:collapse;margin-top:20px;font-size:13px}}
 th,td{{border-bottom:1px solid #e2e8f0;padding:8px;text-align:left}}
 th{{background:#f8fafc;font-size:11px;text-transform:uppercase;letter-spacing:.04em;color:#475569}}
 .n{{text-align:right}} .totals{{margin-top:16px;margin-left:auto;width:280px;font-size:13px}}
 .totals div{{display:flex;justify-content:space-between;padding:4px 0}}
 .grand{{border-top:1px solid #0f172a;font-weight:700}}
 .note{{margin-top:24px;font-size:11px;color:#64748b;border-top:1px dashed #cbd5e1;padding-top:10px}}
</style></head><body>
<h1>V-Base — Price Summary</h1>
<div class="muted">{html.escape(payload['quote_number'])} · {html.escape(payload['status'].upper())}
 · {html.escape(payload['currency'])}</div>
<p><strong>{html.escape(payload['account_name'] or 'Account')}</strong><br>
{html.escape(payload['contact_name'] or '')}
{(' · ' + html.escape(payload['opportunity_name'])) if payload['opportunity_name'] else ''}</p>
<table><thead><tr><th>Description</th><th class="n">Qty</th><th class="n">Unit price</th>
<th class="n">Discount</th><th class="n">Tax</th><th class="n">Line total</th></tr></thead>
<tbody>{rows or "<tr><td colspan='6'>No line items</td></tr>"}</tbody></table>
<div class="totals">
 <div><span>Subtotal</span><span>{payload['subtotal']:,.2f}</span></div>
 <div><span>Discount</span><span>−{payload['discount_total']:,.2f}</span></div>
 <div><span>Tax</span><span>{payload['tax_total']:,.2f}</span></div>
 <div class="grand"><span>Total</span><span>{payload['total']:,.2f} {html.escape(payload['currency'])}</span></div>
</div>
<p class="note">Internal price summary prepared with V-Base. This is not a contract, invoice,
payment request or offer capable of acceptance. Prices exclude any taxes not listed above
and are valid until {html.escape(payload['valid_until'] or 'further notice')}.
{html.escape(payload['notes'] or '')}</p>
</body></html>"""
    return HTMLResponse(document)
