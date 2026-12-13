"""Short-lived signed tokens that let the browser talk to Convex.

The SPA asks the API for one of these after sign-in, then sends it with every
Convex call. Convex checks the signature with the same shared secret, so the
browser never holds a key that can be copied out of the bundle.

Format: ``<payload>.<signature>``, both base64url with no padding.
``payload`` is compact JSON, ``signature`` is HMAC-SHA256 over the payload text.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import time

from nexus.core.config import settings

#: Short on purpose: the SPA fetches a new one when it runs out.
CONVEX_TOKEN_TTL_SECONDS = 300


class ConvexTokenUnavailable(RuntimeError):
    """The signing secret is missing or too weak."""


def _b64url(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def issue_convex_token(
    *,
    user_id: int,
    organization_id: int | None = None,
    is_superuser: bool = False,
    ttl: int = CONVEX_TOKEN_TTL_SECONDS,
) -> str:
    """Sign a token for this user. Raises ConvexTokenUnavailable without a secret."""
    secret = (settings.convex_auth_secret or "").strip()
    if len(secret) < 32:
        raise ConvexTokenUnavailable(
            "Convex sign-in is not set up. Set CONVEX_AUTH_SECRET (32+ characters) on the API "
            "and the same value as VBASE_CONVEX_AUTH_SECRET on the Convex deployment."
        )

    now = int(time.time())
    claims: dict[str, object] = {"sub": str(user_id), "exp": now + ttl, "iat": now}
    if organization_id is not None:
        claims["org"] = organization_id
    if is_superuser:
        claims["adm"] = True

    payload = _b64url(json.dumps(claims, separators=(",", ":"), sort_keys=True).encode("utf-8"))
    signature = hmac.new(secret.encode("utf-8"), payload.encode("utf-8"), hashlib.sha256).digest()
    return f"{payload}.{_b64url(signature)}"
