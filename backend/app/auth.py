"""
auth.py — Supabase-backed authentication for PunchList Pro.

Flow:
  1. Frontend calls supabase.auth.signInWithPassword() → gets a Supabase session JWT
  2. Frontend sends that JWT as  Authorization: Bearer <token>  on every API request
  3. This module verifies the JWT by calling Supabase's GET /auth/v1/user endpoint
     (works with any Supabase key format — old JWT or new sb_secret_ style)
  4. We look up the user in our local `users` table by supabase_uid or email
     to attach our role/company_id permissions
  5. Enforces account lifecycle status (active, pending_approval, pending_invitation,
     pending_password_reset, suspended, rejected) and first-login password reset.

Local tokens:
  Tokens signed with JWT_SECRET (backend email/password login and read-only demo
  sessions) are also accepted, but only for users that exist in the database.

There is no unauthenticated fallback: a missing, invalid or expired token is a 401.
"""
import hashlib
from datetime import datetime, timedelta, timezone
from typing import Optional

import bcrypt
import urllib.request
import urllib.error
import json

from fastapi import Depends, HTTPException, Request, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
import jwt

from .config import settings
from .database import execute_one
from .services.cache import cache

USER_AUTH_SELECT = """
    SELECT u.id, u.name, u.email, u.role, u.company, u.company_id,
           u.phone, u.avatar_url, u.presence, u.presence_text,
           u.status, u.trade, u.must_reset_password,
           c.type AS company_type
    FROM users u
    LEFT JOIN companies c ON CAST(c.id AS TEXT) = CAST(u.company_id AS TEXT)
"""


def sanitize_avatar_url(uid: Optional[str], raw_avatar: Optional[str]) -> str:
    """Prevent large base64 data:image strings from leaking into JSON API list/auth payloads."""
    val = (raw_avatar or "").strip()
    if val.startswith("data:image/"):
        return f"/api/auth/avatar?uid={uid or 'default'}"
    return val


def invalidate_team_and_lookup_caches() -> None:
    """Clear short-lived user, company, and team directory caches after writes."""
    cache.delete("team:members")
    cache.delete("lookup:users")
    cache.delete("lookup:companies")

ALGORITHM = "HS256"
_bearer = HTTPBearer(auto_error=False)


# ---------------------------------------------------------------------------
# Supabase token verification via direct HTTP (works with any key format)
# ---------------------------------------------------------------------------

def _verify_supabase_token(raw_token: str) -> Optional[dict]:
    """
    Verify a Supabase access token by calling GET /auth/v1/user (with 45s claim cache).
    Works with both old JWT service keys and the new sb_secret_* key format.
    """
    if not settings.SUPABASE_URL or not settings.SUPABASE_SERVICE_ROLE_KEY:
        return None
    tok_key = "supa_tok:" + hashlib.sha256(raw_token.encode("utf-8")).hexdigest()
    cached_claims = cache.get(tok_key)
    if isinstance(cached_claims, dict) and cached_claims.get("supabase_uid"):
        return cached_claims
    try:
        url = f"{settings.SUPABASE_URL.rstrip('/')}/auth/v1/user"
        req = urllib.request.Request(
            url,
            headers={
                "Authorization": f"Bearer {raw_token}",
                "apikey": settings.SUPABASE_SERVICE_ROLE_KEY,
            },
        )
        with urllib.request.urlopen(req, timeout=5) as resp:
            data = json.loads(resp.read().decode())
            if data.get("id"):
                claims = {
                    "supabase_uid": data["id"],
                    "email": data.get("email", ""),
                }
                cache.set(tok_key, claims, ttl=45)
                return claims
    except urllib.error.HTTPError:
        pass  # 401/403 = invalid token
    except urllib.error.URLError:
        pass  # DNS resolution failed or host unreachable (offline or paused Supabase instance)
    except Exception as e:
        print(f"⚠️  Supabase token verification error: {e}")
    return None


# ---------------------------------------------------------------------------
# Admin Supabase client for server-side operations (routers/auth.py)
# ---------------------------------------------------------------------------

def _get_supabase_client():
    """
    Return a Supabase admin client for server-side operations (sign-in, invite, update).
    Tries supabase-py first; returns None if not compatible with the key format.
    The auth router falls back to direct HTTP if this returns None.
    """
    if not settings.SUPABASE_URL or not settings.SUPABASE_SERVICE_ROLE_KEY:
        return None
    try:
        from supabase import create_client
        return create_client(settings.SUPABASE_URL, settings.SUPABASE_SERVICE_ROLE_KEY)
    except Exception:
        return None


BCRYPT_ROUNDS = 12
MAX_PASSWORD_BYTES = 72


# ---------------------------------------------------------------------------
# Password helpers
# ---------------------------------------------------------------------------

def hash_password(plain: str) -> str:
    """Generate a fresh salt and return the complete bcrypt hash for storage."""
    password_bytes = plain.encode("utf-8")
    if not password_bytes or len(password_bytes) > MAX_PASSWORD_BYTES:
        raise ValueError("Password must contain between 1 and 72 UTF-8 bytes.")
    return bcrypt.hashpw(
        password_bytes, bcrypt.gensalt(rounds=BCRYPT_ROUNDS)
    ).decode("ascii")


def verify_password(plain: str, hashed: str) -> bool:
    """Check the supplied password without truncating it or exposing the hash."""
    password_bytes = plain.encode("utf-8")
    if not password_bytes or len(password_bytes) > MAX_PASSWORD_BYTES:
        return False
    try:
        return bcrypt.checkpw(password_bytes, hashed.encode("ascii"))
    except (ValueError, UnicodeEncodeError):
        return False


# ---------------------------------------------------------------------------
# Local JWT helpers (backend password login and read-only demo sessions)
# ---------------------------------------------------------------------------

# Only identity claims go into a token. Role, company and status are always read
# from the database, so a token can never grant more than the user row allows.
_TOKEN_CLAIMS = ("id", "email", "demo")


def create_token(payload: dict, expires_delta: Optional[timedelta] = None) -> str:
    expire = datetime.now(timezone.utc) + (expires_delta or timedelta(days=settings.JWT_EXPIRES_DAYS))
    data = {k: payload[k] for k in _TOKEN_CLAIMS if payload.get(k) is not None}
    if "id" in data:
        data["id"] = str(data["id"])
    data["exp"] = expire
    return jwt.encode(data, settings.JWT_SECRET, algorithm=ALGORITHM)


def decode_token(token: str) -> dict:
    return jwt.decode(token, settings.JWT_SECRET, algorithms=[ALGORITHM])


# ---------------------------------------------------------------------------
# Account Lifecycle & Authorization Enforcement
# ---------------------------------------------------------------------------

def enforce_account_status(user: dict, request: Optional[Request] = None):
    """
    Backend-enforced account lifecycle and mandatory first-login password setup.
    Guarantees suspended, pending approval, rejected, or un-onboarded users
    cannot access protected resources even if they possess a valid session token.
    """
    if not user:
        return

    acc_status = (user.get("status") or "active").lower()
    if acc_status == "suspended":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Account is suspended. Please contact your administrator.",
        )
    if acc_status == "rejected":
        reason = user.get("rejection_reason")
        msg = f"Account request was rejected: {reason}" if reason else "Account request was rejected by an administrator."
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=msg,
        )
    if acc_status == "pending_approval":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Account is pending administrator approval before project access can be granted.",
        )

    # Mandatory first-login password reset check
    must_reset = bool(user.get("must_reset_password")) or acc_status in ("pending_password_reset", "pending_invitation")
    if must_reset and request:
        path = request.url.path
        allowed_paths = (
            "/api/auth/me",
            "/api/auth/invitation",
            "/api/auth/complete-onboarding",
            "/api/auth/logout",
            "/api/health",
        )
        if not any(path.startswith(p) for p in allowed_paths):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="First-login password setup required. Please complete onboarding.",
            )


# ---------------------------------------------------------------------------
# FastAPI dependency: get_current_user
# ---------------------------------------------------------------------------

def _hydrate_user_dict(user: dict) -> dict:
    user.pop("password_hash", None)
    uid = str(user.get("id") or "")
    if uid:
        user["id"] = uid
    user.setdefault("company_id", None)
    user.setdefault("status", "active")
    user.setdefault("must_reset_password", False)
    user.setdefault("presence", "active")
    user.setdefault("company_type", user.get("company_type") or user.get("role"))
    safe_avatar = sanitize_avatar_url(uid, user.get("avatar_url"))
    user["avatar_url"] = safe_avatar
    user["avatar"] = safe_avatar
    return user


_UNAUTHORIZED_HEADERS = {"WWW-Authenticate": "Bearer"}
_SAFE_METHODS = ("GET", "HEAD", "OPTIONS")

# What a read-only demo session may call. Everything else (team directory, users,
# companies, audit logs, reports, exports) is refused, and project-scoped routes are
# further limited to DEMO_PROJECT_ID by permissions.can_user_access_project.
_DEMO_ALLOWED_PREFIXES = (
    "/api/auth/me",
    "/api/projects",
    "/api/sheets",
    "/api/pins",
    "/api/markups",
    "/api/documents",
    "/api/rbac",
)


def _unauthorized(detail: str = "Authentication required") -> HTTPException:
    return HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail=detail, headers=_UNAUTHORIZED_HEADERS)


def _user_from_local_token(raw_token: str) -> Optional[dict]:
    """Resolve a JWT_SECRET-signed token to its database user. None if not a valid local token."""
    try:
        decoded = decode_token(raw_token)
    except jwt.PyJWTError:
        return None

    user = None
    user_id = decoded.get("id")
    if user_id:
        user = execute_one(f"{USER_AUTH_SELECT} WHERE CAST(u.id AS TEXT)=:id", {"id": str(user_id)})
    if not user and decoded.get("email"):
        user = execute_one(
            f"{USER_AUTH_SELECT} WHERE LOWER(u.email)=LOWER(:email)", {"email": decoded.get("email")}
        )
    if not user:
        # Signature is valid but the account no longer exists: never trust token claims as a user.
        raise _unauthorized("Account not found")

    _hydrate_user_dict(user)
    if decoded.get("demo"):
        if not settings.DEMO_MODE_ENABLED or (user.get("email") or "").lower() != settings.DEMO_USER_EMAIL:
            raise _unauthorized("Demo session is not available")
        user["is_demo"] = True
        user["role"] = "owner"  # read-only executive view
    return user


def _user_from_supabase_token(raw_token: str) -> Optional[dict]:
    supabase_claims = _verify_supabase_token(raw_token)
    if not supabase_claims:
        return None
    uid = supabase_claims["supabase_uid"]
    email = supabase_claims["email"]

    # Look up by supabase_uid first (fastest after first login)
    user = execute_one(f"{USER_AUTH_SELECT} WHERE u.supabase_uid=:uid", {"uid": uid})
    # Fallback: look up by email (links existing seed users on first Supabase login)
    if not user and email:
        user = execute_one(f"{USER_AUTH_SELECT} WHERE LOWER(u.email)=LOWER(:email)", {"email": email})
        if user:
            try:
                from .database import execute_write
                execute_write("UPDATE users SET supabase_uid=:uid WHERE id=:id", {"uid": uid, "id": user["id"]})
            except Exception:
                pass  # non-fatal
    if user:
        return _hydrate_user_dict(user)

    # Supabase user exists but has no local row → minimal profile pending approval
    return {
        "id": f"supa-{uid[:8]}",
        "supabase_uid": uid,
        "email": email,
        "role": "sub_contractor",
        "name": email.split("@")[0],
        "company_id": None,
        "status": "pending_approval",
        "must_reset_password": False,
    }


def authenticate_token(raw_token: Optional[str], request: Optional[Request] = None) -> dict:
    """
    Resolve a bearer token to an active user, or raise 401/403.

    Used by the REST dependency below and by the Socket.IO connect handler.
    """
    if not raw_token:
        raise _unauthorized()

    user = _user_from_local_token(raw_token) or _user_from_supabase_token(raw_token)
    if not user:
        raise _unauthorized("Invalid or expired token")

    enforce_account_status(user, request)

    if user.get("is_demo") and request is not None:
        if request.method not in _SAFE_METHODS:
            raise HTTPException(status.HTTP_403_FORBIDDEN, "The demo workspace is read-only.")
        path = request.url.path
        if not any(path == p or path.startswith(p + "/") or path.startswith(p + "?") for p in _DEMO_ALLOWED_PREFIXES):
            raise HTTPException(status.HTTP_403_FORBIDDEN, "Not available in the demo workspace.")
        if "/export" in path:
            raise HTTPException(status.HTTP_403_FORBIDDEN, "Not available in the demo workspace.")
    return user


def get_current_user(
    request: Request = None,
    credentials: Optional[HTTPAuthorizationCredentials] = Depends(_bearer),
) -> dict:
    """
    FastAPI dependency: requires `Authorization: Bearer <token>`.

    Tokens are never accepted from the query string (they would leak into logs and
    browser history); file links use short-lived signed URLs instead (see
    services/file_signing.py).
    """
    raw_token = credentials.credentials if credentials else None
    return authenticate_token(raw_token, request)
