from __future__ import annotations

from fastapi import APIRouter

from nexus.api.v1 import (
    activities,
    activity,
    analytics,
    auth,
    automation,
    billing,
    calls,
    campaigns,
    catalog,
    contact,
    companies,
    crm_accounts,
    crm_reports,
    exports,
    notes,
    contacts,
    custom_fields,
    duplicates,
    email,
    import_,
    leads,
    lists,
    opportunities,
    opportunity_import,
    quality,
    saved_views,
    search,
    segments,
    sequences,
    tags,
    tasks,
    team,
    users,
)
from nexus.api.v1 import settings as settings_router

api_router = APIRouter()
api_router.include_router(contact.router)
api_router.include_router(auth.router)
api_router.include_router(users.router)
api_router.include_router(companies.router)
api_router.include_router(contacts.router)
api_router.include_router(leads.router)
api_router.include_router(import_.router)
api_router.include_router(search.router)
api_router.include_router(lists.router)
api_router.include_router(tags.router)
api_router.include_router(tasks.router)
api_router.include_router(duplicates.router)
api_router.include_router(quality.router)
api_router.include_router(analytics.router)
api_router.include_router(activity.router)
api_router.include_router(email.router)
api_router.include_router(sequences.router)
api_router.include_router(settings_router.router)
api_router.include_router(custom_fields.router)
api_router.include_router(saved_views.router)
api_router.include_router(calls.router)
api_router.include_router(notes.router)
api_router.include_router(campaigns.router)
api_router.include_router(exports.router)
api_router.include_router(billing.router)
# Enterprise CRM surface
api_router.include_router(opportunities.router)
api_router.include_router(opportunity_import.router)
api_router.include_router(activities.router)
api_router.include_router(catalog.router)
api_router.include_router(automation.router)
api_router.include_router(crm_reports.router)
api_router.include_router(segments.router)
api_router.include_router(crm_accounts.router)
api_router.include_router(team.router)
