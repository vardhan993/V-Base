"""Role-based access control for the CRM.

Three roles exist: ``admin``, ``manager`` and ``rep``. ``is_superuser`` always
wins and means admin, so every pre-existing administrator keeps full access
after the upgrade without a data migration.

The matrix is the single source of truth: routes call
:func:`require_permission`, never a hand-written role check, so UI and API can
never drift apart. Record visibility is enforced by :func:`apply_owner_scope`,
which narrows a query for representatives instead of hiding rows client-side.
"""

from __future__ import annotations

from typing import Any

from fastapi import HTTPException, status
from sqlalchemy import or_
from sqlalchemy.sql import Select

from nexus.database import User

ADMIN = "admin"
MANAGER = "manager"
REP = "rep"
ROLES: tuple[str, ...] = (ADMIN, MANAGER, REP)

#: Everything an administrator may do.
_ALL: frozenset[str] = frozenset(
    {
        "view_all_records",
        "manage_users",
        "manage_pipelines",
        "manage_automation",
        "manage_scoring",
        "manage_settings",
        "import_records",
        "export_records",
        "delete_records",
        "merge_records",
        "view_reports",
        "manage_products",
        "issue_quotes",
        "run_diagnostics",
    }
)

PERMISSIONS: dict[str, frozenset[str]] = {
    ADMIN: _ALL,
    MANAGER: frozenset(
        {
            "view_all_records",
            "manage_pipelines",
            "manage_automation",
            "import_records",
            "export_records",
            "delete_records",
            "merge_records",
            "view_reports",
            "manage_products",
            "issue_quotes",
        }
    ),
    REP: frozenset(
        {
            "import_records",
            "view_reports",
            "issue_quotes",
        }
    ),
}


def role_of(user: User | Any) -> str:
    """Effective role. A superuser is always an administrator."""
    if getattr(user, "is_superuser", False):
        return ADMIN
    role = (getattr(user, "role", None) or REP).lower()
    return role if role in ROLES else REP


def permissions_for(user: User | Any) -> frozenset[str]:
    return PERMISSIONS.get(role_of(user), PERMISSIONS[REP])


def has_permission(user: User | Any, permission: str) -> bool:
    return permission in permissions_for(user)


def require_permission(user: User | Any, permission: str) -> None:
    """Raise 403 unless the caller holds ``permission``."""
    if not has_permission(user, permission):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=f"Your role ({role_of(user)}) is not allowed to perform: {permission}",
        )


def require_admin(user: User | Any, detail: str = "Administrator role required") -> None:
    if role_of(user) != ADMIN:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=detail)


def sees_all_records(user: User | Any) -> bool:
    """Managers and administrators see the whole workspace; reps see their own."""
    return role_of(user) in (ADMIN, MANAGER)


def can_view_owner(user: User | Any, owner_id: int | None) -> bool:
    if sees_all_records(user):
        return True
    return owner_id is None or owner_id == user.id


def apply_owner_scope(stmt: Select, owner_column: Any, user: User | Any) -> Select:
    """Narrow a select to what this user may see.

    Representatives see records they own plus unassigned records, so a shared
    queue still works. Managers and admins are not narrowed at all. This is
    applied in SQL: guessing a record id in the URL cannot bypass it because
    the row simply will not be returned.
    """
    if sees_all_records(user):
        return stmt
    return stmt.where(or_(owner_column.is_(None), owner_column == user.id))
