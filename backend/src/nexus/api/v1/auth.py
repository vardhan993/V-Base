from __future__ import annotations

import datetime
import logging
import re
import secrets

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from sqlalchemy import delete, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from nexus.api.deps import (
    attach_session_cookies,
    clear_session_cookie,
    client_ip,
    get_current_session,
    get_current_user,
)
from nexus.core.audit import record_activity
from nexus.core.config import settings
from nexus.core.convex_token import (
    CONVEX_TOKEN_TTL_SECONDS,
    ConvexTokenUnavailable,
    issue_convex_token,
)
from nexus.core.db import get_session
from nexus.core.email import EmailNotConfigured, EmailSendFailed, send_email
from nexus.core.security import (
    generate_csrf_token,
    generate_token,
    hash_password,
    hash_token,
    verify_password,
)
from nexus.database import AuthSession, Organization, PasswordResetToken, User
from nexus.schemas.auth import (
    ChangePasswordRequest,
    ConvexTokenResponse,
    LoginRequest,
    MeResponse,
    PasswordResetConfirm,
    PasswordResetRequest,
    SessionInfo,
    SignupRequest,
    TokenResponse,
)

router = APIRouter(tags=["auth"])

logger = logging.getLogger(__name__)

#: A freshly created account cannot be the 20th duplicate of an existing email.
_SESSION_TTL = datetime.timedelta(seconds=86400 * 7)

#: Reset links are short-lived: they are a bearer credential in an inbox.
_RESET_TTL = datetime.timedelta(hours=2)


def _utcnow() -> datetime.datetime:
    return datetime.datetime.now(datetime.UTC)


async def _issue_session(
    session: AsyncSession,
    user: User,
    request: Request,
    response: Response,
) -> tuple[str, AuthSession]:
    """Create a session row and attach the session + CSRF cookies."""
    token = generate_token()
    csrf_token = generate_csrf_token()
    auth_session = AuthSession(
        user_id=user.id,
        token_hash=hash_token(token),
        csrf_token=csrf_token,
        ip_address=client_ip(request),
        user_agent=(request.headers.get("user-agent") or "")[:500] or None,
        expires_at=_utcnow() + _SESSION_TTL,
        last_seen_at=_utcnow(),
    )
    session.add(auth_session)
    user.last_login_at = _utcnow()
    await session.flush()
    await session.commit()
    await session.refresh(auth_session)
    attach_session_cookies(response, token, csrf_token)
    return token, auth_session


def _organization_name(full_name: str | None, username: str) -> str:
    person = (full_name or "").strip() or username
    return f"{person}'s workspace"[:200]


async def _organization_slug(session: AsyncSession, username: str) -> str:
    """Slugs are unique and not secret, so two companies never collide."""
    base = re.sub(r"[^a-z0-9]+", "-", username.lower()).strip("-") or "workspace"
    while True:
        candidate = f"{base[:60]}-{secrets.token_hex(3)}"
        taken = (
            await session.execute(select(Organization.id).where(Organization.slug == candidate).limit(1))
        ).first()
        if taken is None:
            return candidate


@router.post("/auth/signup", response_model=TokenResponse, status_code=status.HTTP_201_CREATED)
async def signup(
    body: SignupRequest,
    request: Request,
    response: Response,
    session: AsyncSession = Depends(get_session),
):
    email = body.email.lower().strip()
    username = body.username.strip()

    stmt = select(User).where((User.email == email) | (User.username == username))
    existing = (await session.execute(stmt)).scalars().first()
    if existing is not None:
        if existing.email == email:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Email already registered")
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Username already taken")

    from nexus.core.plans import plan_for_email

    # A new account always starts its own organization: one shared app, rows
    # scoped to the company that created them.
    organization = Organization(
        name=_organization_name(body.full_name, username),
        slug=await _organization_slug(session, username),
    )
    session.add(organization)
    await session.flush()

    user = User(
        email=email,
        username=username,
        organization_id=organization.id,
        hashed_password=hash_password(body.password),
        full_name=body.full_name,
        is_active=True,
        is_superuser=False,
        # Admin emails (OWNER) start on the permanent free admin plan.
        plan=plan_for_email(email),
        preferences={},
    )
    session.add(user)
    await session.flush()

    await record_activity(
        session,
        action="signup",
        user_id=user.id,
        entity_type="users",
        entity_id=user.id,
        description="Account created",
        ip_address=client_ip(request),
        user_agent=request.headers.get("user-agent"),
    )

    token, auth_session = await _issue_session(session, user, request, response)
    return TokenResponse(
        access_token=token,
        token_type="session",
        user_id=user.id,
        email=user.email,
        csrf_token=auth_session.csrf_token,
        expires_at=auth_session.expires_at,
    )


@router.post("/auth/login", response_model=TokenResponse)
async def login(
    body: LoginRequest,
    request: Request,
    response: Response,
    session: AsyncSession = Depends(get_session),
):
    email = body.email.lower().strip()
    user = (await session.execute(select(User).where(User.email == email))).scalar_one_or_none()

    # Verify against a dummy hash when the user is missing so response timing
    # does not reveal whether an account exists.
    if user is None:
        verify_password(
            body.password,
            "$argon2id$v=19$m=65536,t=3,p=4$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
        )
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid credentials")

    if not verify_password(body.password, user.hashed_password):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid credentials")

    if not user.is_active:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Account disabled")

    await record_activity(
        session,
        action="login",
        user_id=user.id,
        entity_type="users",
        entity_id=user.id,
        description="User signed in",
        ip_address=client_ip(request),
        user_agent=request.headers.get("user-agent"),
    )

    token, auth_session = await _issue_session(session, user, request, response)
    return TokenResponse(
        access_token=token,
        token_type="session",
        user_id=user.id,
        email=user.email,
        csrf_token=auth_session.csrf_token,
        expires_at=auth_session.expires_at,
    )


@router.post("/auth/logout")
async def logout(
    request: Request,
    response: Response,
    session: AsyncSession = Depends(get_session),
    current_user: User = Depends(get_current_user),
    auth_session: AuthSession = Depends(get_current_session),
):
    auth_session.revoked_at = _utcnow()
    await record_activity(
        session,
        action="logout",
        user_id=current_user.id,
        entity_type="users",
        entity_id=current_user.id,
        description="User signed out",
        ip_address=client_ip(request),
        user_agent=request.headers.get("user-agent"),
    )
    await session.commit()
    clear_session_cookie(response)
    return {"status": "ok"}


@router.get("/auth/me", response_model=MeResponse)
async def me(
    current_user: User = Depends(get_current_user),
    auth_session: AuthSession = Depends(get_current_session),
):
    return MeResponse(
        id=current_user.id,
        email=current_user.email,
        username=current_user.username,
        full_name=current_user.full_name,
        is_active=current_user.is_active,
        plan=current_user.plan,
        is_superuser=current_user.is_superuser,
        preferences=current_user.preferences or {},
        session=SessionInfo(
            id=auth_session.id,
            created_at=auth_session.created_at,
            expires_at=auth_session.expires_at,
            last_seen_at=auth_session.last_seen_at,
        ),
    )


@router.get("/auth/convex-token", response_model=ConvexTokenResponse)
async def convex_token(
    current_user: User = Depends(get_current_user),
) -> ConvexTokenResponse:
    """Signed token for the Convex functions. Short lived; ask again when it runs out."""
    try:
        signed = issue_convex_token(
            user_id=current_user.id,
            organization_id=getattr(current_user, "organization_id", None),
            is_superuser=bool(current_user.is_superuser),
        )
    except ConvexTokenUnavailable as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(exc)
        ) from exc
    return ConvexTokenResponse(token=signed, expires_in=CONVEX_TOKEN_TTL_SECONDS)


@router.get("/auth/sessions", response_model=list[SessionInfo])
async def list_sessions(
    session: AsyncSession = Depends(get_session),
    current_user: User = Depends(get_current_user),
    auth_session: AuthSession = Depends(get_current_session),
):
    stmt = (
        select(AuthSession)
        .where(
            AuthSession.user_id == current_user.id,
            AuthSession.revoked_at.is_(None),
            AuthSession.expires_at > _utcnow(),
        )
        .order_by(AuthSession.created_at.desc())
    )
    rows = list((await session.execute(stmt)).scalars().all())
    return [
        SessionInfo(
            id=row.id,
            created_at=row.created_at,
            expires_at=row.expires_at,
            last_seen_at=row.last_seen_at,
            ip_address=row.ip_address,
            user_agent=row.user_agent,
            current=row.id == auth_session.id,
        )
        for row in rows
    ]


@router.delete("/auth/sessions", status_code=status.HTTP_200_OK)
async def revoke_other_sessions(
    request: Request,
    session: AsyncSession = Depends(get_session),
    current_user: User = Depends(get_current_user),
    auth_session: AuthSession = Depends(get_current_session),
):
    """Sign out everywhere else, keeping the calling session alive."""
    result = await session.execute(
        update(AuthSession)
        .where(
            AuthSession.user_id == current_user.id,
            AuthSession.id != auth_session.id,
            AuthSession.revoked_at.is_(None),
        )
        .values(revoked_at=_utcnow())
    )
    await record_activity(
        session,
        action="revoke_sessions",
        user_id=current_user.id,
        entity_type="users",
        entity_id=current_user.id,
        description=f"Revoked {result.rowcount} other session(s)",
        ip_address=client_ip(request),
    )
    await session.commit()
    return {"status": "ok", "revoked": result.rowcount or 0}


@router.post("/auth/change-password")
async def change_password(
    body: ChangePasswordRequest,
    request: Request,
    session: AsyncSession = Depends(get_session),
    current_user: User = Depends(get_current_user),
    auth_session: AuthSession = Depends(get_current_session),
):
    if not verify_password(body.current_password, current_user.hashed_password):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Current password is incorrect")
    if body.new_password != body.confirm_password:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="New passwords do not match")
    if len(body.new_password) < 8:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="New password must be at least 8 characters"
        )

    current_user.hashed_password = hash_password(body.new_password)
    # Rotating a password must invalidate every other session.
    revoked = await session.execute(
        update(AuthSession)
        .where(
            AuthSession.user_id == current_user.id,
            AuthSession.id != auth_session.id,
            AuthSession.revoked_at.is_(None),
        )
        .values(revoked_at=_utcnow())
    )
    await record_activity(
        session,
        action="change_password",
        user_id=current_user.id,
        entity_type="users",
        entity_id=current_user.id,
        description=f"Password changed; {revoked.rowcount} other session(s) revoked",
        ip_address=client_ip(request),
    )
    await session.commit()
    return {"status": "ok", "message": "Password changed successfully", "sessions_revoked": revoked.rowcount or 0}


@router.post("/auth/cleanup-sessions", status_code=status.HTTP_200_OK)
async def cleanup_sessions(
    session: AsyncSession = Depends(get_session),
    current_user: User = Depends(get_current_user),
):
    """Delete expired/revoked session rows.

    Superuser-only: the scheduled maintenance script calls the same cleanup
    directly through ``nexus.core.db.session_scope``, so this route exists for
    operators who need to trigger it from the UI.
    """
    if not current_user.is_superuser:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Superuser role required")
    result = await session.execute(
        delete(AuthSession).where((AuthSession.expires_at < _utcnow()) | (AuthSession.revoked_at.is_not(None)))
    )
    await session.commit()
    return {"status": "ok", "deleted": result.rowcount or 0}


@router.post("/auth/password-reset/request")
async def request_password_reset(
    body: PasswordResetRequest,
    request: Request,
    session: AsyncSession = Depends(get_session),
):
    """Start a password reset.

    Answers identically whether or not the address is registered: a different
    response for unknown emails turns this endpoint into an account-enumeration
    oracle. Unknown addresses, unconfigured mail and provider failures all look
    the same to the caller; the operator learns the difference from the activity
    log and the application log.
    """
    generic = {
        "status": "ok",
        "message": "If that email is registered, a reset link is on its way. It expires in 2 hours.",
    }

    email = body.email.lower().strip()
    user = (await session.execute(select(User).where(User.email == email))).scalars().first()
    if user is None or not user.is_active:
        return generic

    # Supersede outstanding links before adding the new one, so a user can never
    # have two working reset keys at the same time.
    await session.execute(
        update(PasswordResetToken)
        .where(PasswordResetToken.user_id == user.id, PasswordResetToken.used_at.is_(None))
        .values(used_at=_utcnow())
    )

    token = generate_token()
    session.add(
        PasswordResetToken(
            user_id=user.id,
            token_hash=hash_token(token),
            expires_at=_utcnow() + _RESET_TTL,
            requested_ip=client_ip(request),
        )
    )

    link = f"{settings.frontend_url.rstrip('/')}/#/reset-password?token={token}"
    delivered = True
    try:
        await send_email(
            session,
            user_id=user.id,
            to=user.email,
            subject="Reset your V-Base password",
            text=(
                "Someone asked to reset the password for your V-Base account.\n\n"
                f"Open this link to choose a new one (valid for 2 hours):\n{link}\n\n"
                "If this was not you, ignore this email — your password has not changed."
            ),
            html=(
                '<p>Someone asked to reset the password for your V-Base account.</p>'
                f'<p><a href="{link}">Choose a new password</a> (valid for 2 hours).</p>'
                "<p>If this was not you, ignore this email — your password has not changed.</p>"
            ),
        )
    except (EmailNotConfigured, EmailSendFailed) as exc:
        delivered = False
        logger.warning("Password reset email for user %s was not delivered: %s", user.id, exc)
        if settings.environment != "production":
            # Development has no mail provider; the operator needs a way to
            # finish the flow without reading the database.
            logger.warning("Development reset link for %s: %s", user.email, link)

    await record_activity(
        session,
        action="password_reset_requested",
        user_id=user.id,
        entity_type="users",
        entity_id=user.id,
        description=f"Password reset link generated ({'emailed' if delivered else 'not delivered'})",
        ip_address=client_ip(request),
        user_agent=request.headers.get("user-agent"),
    )
    await session.commit()
    return generic


@router.post("/auth/password-reset/confirm")
async def confirm_password_reset(
    body: PasswordResetConfirm,
    request: Request,
    session: AsyncSession = Depends(get_session),
):
    """Finish a reset with a single-use token.

    A successful reset revokes every existing session: whoever held the old
    password must not keep a live cookie after it has been replaced.
    """
    if body.new_password != body.confirm_password:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="New passwords do not match")
    if len(body.new_password) < 8:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="New password must be at least 8 characters"
        )

    token_hash = hash_token(body.token.strip())
    row = (
        (await session.execute(select(PasswordResetToken).where(PasswordResetToken.token_hash == token_hash)))
        .scalars()
        .first()
    )
    if row is None or row.used_at is not None or row.expires_at <= _utcnow():
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="This reset link is invalid or has expired"
        )

    user = await session.get(User, row.user_id)
    if user is None or not user.is_active:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="This reset link is invalid or has expired"
        )

    user.hashed_password = hash_password(body.new_password)
    row.used_at = _utcnow()
    revoked = await session.execute(
        update(AuthSession)
        .where(AuthSession.user_id == user.id, AuthSession.revoked_at.is_(None))
        .values(revoked_at=_utcnow())
    )
    await record_activity(
        session,
        action="password_reset_completed",
        user_id=user.id,
        entity_type="users",
        entity_id=user.id,
        description=f"Password reset from emailed link; {revoked.rowcount or 0} session(s) revoked",
        ip_address=client_ip(request),
        user_agent=request.headers.get("user-agent"),
    )
    await session.commit()
    return {
        "status": "ok",
        "message": "Password updated. Sign in with your new password.",
        "sessions_revoked": revoked.rowcount or 0,
    }
