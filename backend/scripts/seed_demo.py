"""Seed a small, realistic demo workspace.

Run against a development database only:

    cd backend
    PYTHONPATH=src DATABASE_URL="postgresql+asyncpg://vbase:vbase_dev_pw@127.0.0.1:5433/vbase" \
        ../.venv/Scripts/python.exe scripts/seed_demo.py

The script is re-runnable: if the marker company already exists it reports that
and exits without adding a second copy. Everything it writes is real rows in
PostgreSQL — there is no fixture layer or mock in the app.

Demo sign-ins (password ``DemoPass123!`` for each):

    crm.demo@vbasedemo.com   admin
    priya.manager@vbasedemo.com  manager
    arjun.rep@vbasedemo.com      rep
    sara.rep@vbasedemo.com       rep
"""

from __future__ import annotations

import asyncio
import datetime as dt
import sys
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from nexus.core.config import settings
from nexus.core.security import hash_password
from nexus.database import (
    Activity,
    AutomationRule,
    Company,
    Contact,
    Lead,
    Opportunity,
    OpportunityContact,
    Pipeline,
    PipelineStage,
    Product,
    Quote,
    QuoteLineItem,
    Segment,
    User,
)

MARKER = "Northwind Traders"
PASSWORD = "DemoPass123!"


def _now() -> dt.datetime:
    return dt.datetime.now(dt.UTC)


def _date(days: int) -> dt.date:
    return (_now() + dt.timedelta(days=days)).date()


def _at(days: int, hours: int = 10) -> dt.datetime:
    moment = (_now() + dt.timedelta(days=days)).replace(
        hour=hours, minute=0, second=0, microsecond=0
    )
    return moment


async def _user(session: AsyncSession, email: str, username: str, name: str, role: str, team: str) -> User:
    existing = (await session.execute(select(User).where(User.email == email))).scalars().first()
    if existing:
        existing.role = role
        existing.is_superuser = role == "admin"
        existing.team = team
        return existing
    user = User(
        email=email,
        username=username,
        hashed_password=hash_password(PASSWORD),
        full_name=name,
        role=role,
        is_superuser=role == "admin",
        team=team,
        plan="growth",
    )
    session.add(user)
    await session.flush()
    return user


async def seed() -> None:
    engine = create_async_engine(settings.database_url)
    maker = async_sessionmaker(engine, expire_on_commit=False)
    async with maker() as session:
        existing = (await session.execute(select(Company).where(Company.name == MARKER))).scalars().first()
        if existing:
            print(f"Demo data already present (company #{existing.id} '{MARKER}') — nothing to do.")
            await engine.dispose()
            return

        admin = await _user(session, "crm.demo@vbasedemo.com", "crmdemo", "CRM Demo", "admin", "Leadership")
        manager = await _user(session, "priya.manager@vbasedemo.com", "priyanair", "Priya Nair", "manager", "Enterprise")
        rep_a = await _user(session, "arjun.rep@vbasedemo.com", "arjunmehta", "Arjun Mehta", "rep", "Enterprise")
        rep_b = await _user(session, "sara.rep@vbasedemo.com", "sarakhan", "Sara Khan", "rep", "SMB")
        owners = [manager, rep_a, rep_b]

        pipeline = (await session.execute(select(Pipeline).where(Pipeline.is_default.is_(True)))).scalars().first()
        if pipeline is None:
            pipeline = Pipeline(name="Sales Pipeline", description="Default sales stages", is_default=True)
            session.add(pipeline)
            await session.flush()
        stages = list(
            (
                await session.execute(
                    select(PipelineStage)
                    .where(PipelineStage.pipeline_id == pipeline.id)
                    .order_by(PipelineStage.position)
                )
            ).scalars()
        )
        if not stages:
            print("No pipeline stages found; start the app once or run migrations first.", file=sys.stderr)
            raise SystemExit(1)
        stage_by_name = {stage.name: stage for stage in stages}

        def stage(name: str) -> PipelineStage:
            return stage_by_name[name]

        # ---------------------------------------------------------------- accounts
        account_specs = [
            ("Northwind Traders", "northwind.example", "Logistics", 240, "Mumbai", "India", "Growth", manager, "Customer"),
            ("Acme Industries", "acme.example", "Manufacturing", 850, "Pune", "India", "Enterprise", rep_a, "Active Customer"),
            ("Lumen Health", "lumenhealth.example", "Healthcare", 120, "Bengaluru", "India", "Growth", rep_b, "Prospect"),
            ("Cobalt Cloud", "cobaltcloud.example", "SaaS", 65, "Hyderabad", "India", "Startup", rep_a, "Prospect"),
            ("Meridian Logistics", "meridian.example", "Logistics", 430, "Chennai", "India", "Enterprise", manager, "Active Customer"),
            ("Fabrikat AI", "fabrikat.example", "Artificial Intelligence", 38, "Pune", "India", "Startup", rep_b, "Prospect"),
            ("Orionet Technologies", "orionet.example", "IT Services", 310, "Noida", "India", "Growth", rep_a, "Customer"),
            ("Harbour Retail Group", "harbour.example", "Retail", 1200, "Kochi", "India", "Enterprise", rep_b, "Prospect"),
        ]
        companies: dict[str, Company] = {}
        for name, domain, industry, employees, city, country, size, owner, status in account_specs:
            company = Company(
                name=name,
                domain=domain,
                website=f"https://{domain}",
                industry=industry,
                employee_count=employees,
                company_size=size,
                city=city,
                country=country,
                company_status=status,
                source="Demo seed",
                owner_id=owner.id,
                created_by_id=admin.id,
                data_quality_score=78,
            )
            session.add(company)
            companies[name] = company
        await session.flush()

        # ---------------------------------------------------------------- contacts
        contact_specs = [
            ("Northwind Traders", "Rohit", "Sharma", "VP Operations", "rohit.sharma@northwind.example", "+91 98200 11223", rep_a, "Economic buyer"),
            ("Northwind Traders", "Neha", "Kulkarni", "Head of IT", "neha.k@northwind.example", "+91 98200 44556", rep_a, "Champion"),
            ("Acme Industries", "Vikram", "Rao", "Procurement Director", "vikram.rao@acme.example", "+91 98220 77889", manager, "Decision maker"),
            ("Acme Industries", "Anita", "Desai", "Plant Manager", "anita.desai@acme.example", "+91 98220 33445", manager, "User"),
            ("Lumen Health", "Dr. Meera", "Iyer", "Chief Medical Officer", "meera.iyer@lumenhealth.example", "+91 99400 22110", rep_b, "Economic buyer"),
            ("Lumen Health", "Karthik", "Menon", "IT Lead", "karthik.menon@lumenhealth.example", "+91 99400 55221", rep_b, "Champion"),
            ("Cobalt Cloud", "Ayesha", "Siddiqui", "Founder", "ayesha@cobaltcloud.example", "+91 90000 77881", rep_a, "Decision maker"),
            ("Cobalt Cloud", "Dev", "Patel", "Engineering Manager", "dev.patel@cobaltcloud.example", "+91 90000 11224", rep_a, "User"),
            ("Meridian Logistics", "Dana", "Whitfield", "Sales Director", "dana.whitfield@meridian.example", "+91 90040 66551", manager, "Economic buyer"),
            ("Meridian Logistics", "Suresh", "Nambiar", "Fleet Manager", "suresh.n@meridian.example", "+91 90040 33447", manager, "User"),
            ("Fabrikat AI", "Piotr", "Kowalski", "Ops Manager", "piotr@fabrikat.example", "+91 90110 22338", rep_b, "Champion"),
            ("Orionet Technologies", "Sanjay", "Patel", "CRM Admin", "sanjay.patel@orionet.example", "+91 98110 99887", rep_a, "Champion"),
            ("Orionet Technologies", "Ritu", "Bansal", "VP Sales", "ritu.bansal@orionet.example", "+91 98110 55443", rep_a, "Economic buyer"),
            ("Harbour Retail Group", "Marta", "Reyes", "Head of Sales", "marta.reyes@harbour.example", "+91 98950 77112", rep_b, "Decision maker"),
            ("Harbour Retail Group", "Joseph", "Thomas", "Store Systems Lead", "joseph.thomas@harbour.example", "+91 98950 44119", rep_b, "User"),
        ]
        contacts: dict[str, Contact] = {}
        for company_name, first, last, title, email, phone, owner, role in contact_specs:
            contact = Contact(
                first_name=first,
                last_name=last,
                full_name=f"{first} {last}",
                job_title=title,
                email=email,
                email_status="valid",
                phone=phone,
                phone_status="valid",
                company_name=company_name,
                company_id=companies[company_name].id,
                city=companies[company_name].city,
                country="India",
                source="Demo seed",
                owner_id=owner.id,
                relationship_status="active",
                decision_role=role,
                preferred_channel="email",
                created_by_id=admin.id,
                data_quality_score=84,
            )
            session.add(contact)
            contacts[email] = contact
        await session.flush()

        # ------------------------------------------------------------------- leads
        lead_specs = [
            ("Nikhil", "Verma", "Head of Data", "nikhil.verma@brightpath.example", "Brightpath Media", "Marketing", "Inbound", "Qualified", "Qualified", "High", 82, rep_a, -1),
            ("Farah", "Ansari", "COO", "farah.ansari@zenith.example", "Zenith Foods", "FMCG", "Referral", "Contacted", "Working", "Medium", 61, rep_b, 2),
            ("Rahul", "Bose", "IT Director", "rahul.bose@vertex.example", "Vertex Engineering", "Engineering", "Website", "New", "New", "Medium", 44, rep_a, 3),
            ("Ishita", "Sen", "Growth Lead", "ishita.sen@pillar.example", "Pillar EdTech", "Education", "Event", "Qualified", "Qualified", "Urgent", 88, rep_b, 0),
            ("Manoj", "Pillai", "Finance Head", "manoj.pillai@kerala.example", "Kerala Spices Co", "Food", "Cold outreach", "Proposal", "Working", "High", 74, manager, 5),
            ("Grace", "Fernandes", "VP Marketing", "grace@wavecrest.example", "Wavecrest Travel", "Travel", "Inbound", "New", "New", "Low", 35, rep_a, -3),
            ("Aditya", "Joshi", "Plant Head", "aditya.joshi@steelcore.example", "Steelcore", "Manufacturing", "Referral", "Qualified", "Qualified", "High", 79, rep_b, 1),
            ("Tara", "Menon", "People Ops", "tara.menon@peoplefirst.example", "PeopleFirst HR", "HR Tech", "Website", "Contacted", "Working", "Medium", 57, rep_a, 4),
            ("Sameer", "Qureshi", "CTO", "sameer.q@finlytics.example", "Finlytics", "FinTech", "Event", "Proposal", "Working", "Urgent", 91, manager, 2),
            ("Laura", "Pinto", "Category Manager", "laura.pinto@freshmart.example", "FreshMart", "Retail", "Cold outreach", "Nurture", "Open", "Low", 41, rep_b, 10),
            ("Yash", "Agarwal", "Founder", "yash@tinywing.example", "Tinywing", "SaaS", "Inbound", "New", "New", "Medium", 52, rep_a, 6),
            ("Divya", "Ramesh", "Ops Director", "divya@clearpath.example", "Clearpath BPO", "BPO", "Referral", "Qualified", "Qualified", "High", 77, rep_b, -2),
            ("Karan", "Singh", "Procurement", "karan.singh@ironclad.example", "Ironclad Systems", "Hardware", "Website", "Disqualified", "Closed", "Low", 22, rep_a, 15),
        ]
        leads: list[Lead] = []
        for first, last, title, email, company_name, industry, source, lifecycle, status, priority, score, owner, follow_up in lead_specs:
            lead = Lead(
                first_name=first,
                last_name=last,
                full_name=f"{first} {last}",
                job_title=title,
                email=email,
                email_status="valid",
                company_name=company_name,
                industry=industry,
                country="India",
                lead_source=source,
                lifecycle_stage=lifecycle,
                lead_status=status,
                priority=priority,
                lead_score=score,
                owner_id=owner.id,
                created_by_id=admin.id,
                next_follow_up_at=_at(follow_up, 11) if status not in {"Closed"} else None,
                data_quality_score=min(100, score + 5),
            )
            session.add(lead)
            leads.append(lead)
        await session.flush()

        # ----------------------------------------------------------- opportunities
        deal_specs = [
            ("Northwind renewal & expansion", "Northwind Traders", "Negotiation", 1_450_000, -14, rep_a, "Renewal", "Confirm legal redlines"),
            ("Acme plant rollout — Phase 2", "Acme Industries", "Proposal Sent", 2_800_000, 21, manager, "Expansion", "Present implementation plan"),
            ("Lumen patient intake platform", "Lumen Health", "Discovery", 950_000, 45, rep_b, "Inbound", "Book clinical workshop"),
            ("Cobalt Cloud annual plan", "Cobalt Cloud", "Qualified", 480_000, 30, rep_a, "Website", "Send security questionnaire"),
            ("Meridian fleet analytics", "Meridian Logistics", "Meeting Scheduled", 1_120_000, 12, manager, "Referral", "Demo to fleet managers"),
            ("Fabrikat AI pilot", "Fabrikat AI", "New Opportunity", 260_000, 60, rep_b, "Event", "Qualify budget"),
            ("Orionet CRM migration", "Orionet Technologies", "Proposal Sent", 1_650_000, 18, rep_a, "Referral", "Follow up on pricing"),
            ("Harbour retail insights", "Harbour Retail Group", "Negotiation", 3_400_000, 28, rep_b, "Cold outreach", "Agree rollout timeline"),
            ("Northwind warehouse module", "Northwind Traders", "Won", 620_000, -40, rep_a, "Expansion", None),
            ("Acme maintenance contract", "Acme Industries", "Won", 1_050_000, -75, manager, "Renewal", None),
            ("Cobalt Cloud starter seats", "Cobalt Cloud", "Lost", 180_000, -20, rep_a, "Inbound", None),
            ("Lumen analytics add-on", "Lumen Health", "Qualified", 390_000, 40, rep_b, "Expansion", "Send sample report"),
            ("Meridian customs module", "Meridian Logistics", "Won", 780_000, -110, manager, "Referral", None),
        ]
        deals: dict[str, Opportunity] = {}
        for name, account_name, stage_name, amount, close_in, owner, source, next_action in deal_specs:
            target_stage = stage(stage_name)
            status = "won" if target_stage.is_won else "lost" if target_stage.is_lost else "open"
            closed_days = -10 if status == "won" else -6 if status == "lost" else None
            created = _at(close_in - 60)
            deal = Opportunity(
                name=name,
                account_id=companies[account_name].id,
                pipeline_id=pipeline.id,
                stage_id=target_stage.id,
                owner_id=owner.id,
                amount=Decimal(amount),
                currency="INR",
                probability=target_stage.probability,
                expected_close_date=_date(close_in),
                status=status,
                lead_source=source,
                next_action=next_action,
                loss_reason="Chose a cheaper point solution" if status == "lost" else None,
                closed_at=_at(closed_days) if closed_days is not None else None,
                won_at=_at(closed_days) if status == "won" else None,
                lost_at=_at(closed_days) if status == "lost" else None,
                created_by_id=admin.id,
                created_at=created,
                updated_at=created if close_in > 25 else _at(-1),
            )
            session.add(deal)
            deals[name] = deal
        await session.flush()

        # Link the primary contact for the active enterprise deals.
        primary_links = {
            "Northwind renewal & expansion": "rohit.sharma@northwind.example",
            "Acme plant rollout — Phase 2": "vikram.rao@acme.example",
            "Lumen patient intake platform": "meera.iyer@lumenhealth.example",
            "Meridian fleet analytics": "dana.whitfield@meridian.example",
            "Harbour retail insights": "marta.reyes@harbour.example",
            "Orionet CRM migration": "sanjay.patel@orionet.example",
        }
        for deal_name, email in primary_links.items():
            deals[deal_name].primary_contact_id = contacts[email].id
        await session.flush()

        extra_stakeholders = [
            ("Northwind renewal & expansion", "neha.k@northwind.example", "Technical evaluator"),
            ("Acme plant rollout — Phase 2", "anita.desai@acme.example", "Site lead"),
            ("Meridian fleet analytics", "suresh.n@meridian.example", "Operations user"),
        ]
        for deal_name, email, role in extra_stakeholders:
            session.add(
                OpportunityContact(
                    opportunity_id=deals[deal_name].id,
                    contact_id=contacts[email].id,
                    role=role,
                )
            )

        # -------------------------------------------------------------- activities
        activity_specs = [
            ("call", "Call Rohit about legal redlines", deals["Northwind renewal & expansion"], rep_a, -2, "open", "High"),
            ("meeting", "Implementation planning with Acme", deals["Acme plant rollout — Phase 2"], manager, 1, "open", "High"),
            ("task", "Send security questionnaire to Cobalt", deals["Cobalt Cloud annual plan"], rep_a, 0, "open", "Medium"),
            ("email", "Share pricing deck with Orionet", deals["Orionet CRM migration"], rep_a, -1, "open", "Urgent"),
            ("task", "Prepare custom demo for Meridian", deals["Meridian fleet analytics"], manager, 3, "open", "High"),
            ("follow_up", "Qualify budget with Fabrikat", deals["Fabrikat AI pilot"], rep_b, 2, "open", "Medium"),
            ("meeting", "Clinical workshop with Lumen", deals["Lumen patient intake platform"], rep_b, 6, "open", "High"),
            ("task", "Draft rollout timeline for Harbour", deals["Harbour retail insights"], rep_b, 4, "open", "Medium"),
            ("note", "Northwind warehouse module signed", deals["Northwind warehouse module"], rep_a, -9, "completed", "Medium"),
            ("call", "Acme maintenance renewal call", deals["Acme maintenance contract"], manager, -30, "completed", "Medium"),
            ("task", "Review loss notes on Cobalt starter", deals["Cobalt Cloud starter seats"], rep_a, -5, "open", "Low"),
            ("note", "Lumen wants a sample analytics report", deals["Lumen analytics add-on"], rep_b, -1, "completed", "Medium"),
            ("call", "Follow up with Divya at Clearpath", None, rep_b, -4, "open", "High"),
            ("task", "Log event leads from SaaSCon", None, rep_a, 5, "open", "Low"),
            ("meeting", "Weekly pipeline review", None, manager, 0, "open", "Medium"),
        ]
        for kind, title, deal, owner, due_days, status, priority in activity_specs:
            session.add(
                Activity(
                    type=kind,
                    title=title,
                    description="Seeded demo activity.",
                    status=status,
                    priority=priority,
                    due_at=_at(due_days, 9 + (due_days % 6)),
                    completed_at=_at(due_days) if status == "completed" else None,
                    owner_id=owner.id,
                    opportunity_id=deal.id if deal else None,
                    company_id=deal.account_id if deal else None,
                    contact_id=deal.primary_contact_id if deal else None,
                    created_by_id=admin.id,
                    source="manual",
                )
            )
        await session.flush()

        # ------------------------------------------------------- products & quotes
        product_specs = [
            ("V-Base Growth plan", "VB-GROWTH", 1499, 18, "monthly"),
            ("V-Base Scale plan", "VB-SCALE", 3999, 18, "monthly"),
            ("Onboarding & migration", "VB-ONBOARD", 75000, 18, "one_time"),
            ("Data enrichment pack", "VB-ENRICH", 25000, 18, "one_time"),
        ]
        products = {}
        for name, sku, price, tax, billing in product_specs:
            product = Product(
                name=name,
                sku=sku,
                unit_price=Decimal(price),
                currency="INR",
                tax_rate=Decimal(tax),
                billing_type=billing,
                created_by_id=admin.id,
            )
            session.add(product)
            products[sku] = product
        await session.flush()

        quote_specs = [
            ("Q-DEMO-1001", "Northwind renewal & expansion", "sent", [("VB-GROWTH", 24), ("VB-ONBOARD", 1)]),
            ("Q-DEMO-1002", "Acme plant rollout — Phase 2", "draft", [("VB-SCALE", 36), ("VB-ENRICH", 2)]),
            ("Q-DEMO-1003", "Meridian fleet analytics", "accepted", [("VB-SCALE", 12), ("VB-ONBOARD", 1)]),
        ]
        for number, deal_name, quote_status, lines in quote_specs:
            deal = deals[deal_name]
            quote = Quote(
                quote_number=number,
                opportunity_id=deal.id,
                account_id=deal.account_id,
                contact_id=deal.primary_contact_id,
                status=quote_status,
                currency="INR",
                valid_until=_date(30),
                notes="Internal price summary for the demo workspace.",
                terms="Prices exclude GST. Not a contract.",
                created_by_id=admin.id,
            )
            subtotal = Decimal("0")
            tax_total = Decimal("0")
            session.add(quote)
            await session.flush()
            for position, (sku, quantity) in enumerate(lines):
                product = products[sku]
                line_net = product.unit_price * quantity
                line_tax = (line_net * product.tax_rate / Decimal("100")).quantize(Decimal("0.01"))
                subtotal += line_net
                tax_total += line_tax
                session.add(
                    QuoteLineItem(
                        quote_id=quote.id,
                        product_id=product.id,
                        description=product.name,
                        quantity=quantity,
                        unit_price=product.unit_price,
                        discount_pct=0,
                        tax_rate=product.tax_rate,
                        line_total=line_net + line_tax,
                        position=position,
                    )
                )
            quote.subtotal = subtotal
            quote.tax_total = tax_total
            quote.total = subtotal + tax_total
        await session.flush()

        # ------------------------------------------------------------- automation
        session.add(
            AutomationRule(
                name="Create a first-call task for qualified leads",
                description="Demo rule: a qualified lead gets a call task for its owner.",
                trigger="lead_status_changed",
                conditions=[{"field": "lifecycle_stage", "op": "eq", "value": "Qualified"}],
                actions=[
                    {
                        "type": "create_task",
                        "params": {"title": "First call — qualified lead", "due_in_days": "1", "priority": "High"},
                    }
                ],
                run_once_per_record=True,
                max_runs_per_day=100,
                created_by_id=admin.id,
            )
        )
        session.add(
            AutomationRule(
                name="Notify the team when a deal is won",
                description="Demo rule: a win posts an in-app notification.",
                trigger="deal_won",
                conditions=[],
                actions=[
                    {
                        "type": "notify",
                        "params": {"title": "Deal won", "message": "A deal moved to a won stage."},
                    }
                ],
                run_once_per_record=True,
                max_runs_per_day=200,
                created_by_id=admin.id,
            )
        )

        # --------------------------------------------------------------- segments
        session.add(
            Segment(
                name="High-score qualified leads",
                description="Leads at Qualified or beyond with a score of 75+.",
                entity="lead",
                definition={
                    "match": "all",
                    "rules": [
                        {"field": "lifecycle_stage", "op": "eq", "value": "Qualified"},
                        {"field": "lead_score", "op": "gte", "value": 75},
                    ],
                },
                is_shared=True,
                created_by_id=manager.id,
            )
        )
        session.add(
            Segment(
                name="Enterprise deals closing this quarter",
                description="Open deals above ₹10 lakh with a close date inside 90 days.",
                entity="opportunity",
                definition={
                    "match": "all",
                    "rules": [
                        {"field": "status", "op": "eq", "value": "open"},
                        {"field": "amount", "op": "gte", "value": 1000000},
                    ],
                },
                is_shared=True,
                created_by_id=manager.id,
            )
        )

        await session.commit()

        counts = {
            "users": 4,
            "accounts": len(companies),
            "contacts": len(contacts),
            "leads": len(leads),
            "opportunities": len(deals),
            "activities": len(activity_specs),
            "products": len(products),
            "quotes": len(quote_specs),
            "automation_rules": 2,
            "segments": 2,
        }
        print("Seeded demo workspace:")
        for key, value in counts.items():
            print(f"  {key:18} {value}")
        print(f"\nSign in with crm.demo@vbasedemo.com / {PASSWORD}")

    await engine.dispose()


if __name__ == "__main__":
    asyncio.run(seed())
