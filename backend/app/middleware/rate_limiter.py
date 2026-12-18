"""
middleware/rate_limiter.py
Sliding-window rate limiter with an optional Redis backend and an in-process fallback.

Two limits:
  * every /api/ request: RATE_LIMIT_REQUESTS per RATE_LIMIT_WINDOW_SECONDS per client IP
  * sign-in endpoints (LOGIN_PATHS): AUTH_RATE_LIMIT_REQUESTS per AUTH_RATE_LIMIT_WINDOW_SECONDS
    per client IP, plus a lockout after LOGIN_FAILURE_LIMIT failed passwords for one email
    within LOGIN_FAILURE_WINDOW_SECONDS (see login_locked / record_login_failure).

Client IP: on Vercel the platform sets x-real-ip itself, so that header is trusted there.
Elsewhere the socket address is used, and X-Forwarded-For only when TRUST_PROXY=true
(set it only behind a proxy you run, which overwrites the header).

The in-process store is per instance, so on Vercel it only slows an attacker down;
set REDIS_URL (for example Upstash from the Vercel Marketplace) for a shared limit.

Env: RATE_LIMIT_ENABLED, RATE_LIMIT_REQUESTS, RATE_LIMIT_WINDOW_SECONDS,
     AUTH_RATE_LIMIT_REQUESTS, AUTH_RATE_LIMIT_WINDOW_SECONDS,
     LOGIN_FAILURE_LIMIT, LOGIN_FAILURE_WINDOW_SECONDS, TRUST_PROXY, REDIS_URL
"""
import collections
import hashlib
import logging
import os
import threading
import time
from typing import Optional

from fastapi import Request, Response
from fastapi.responses import JSONResponse
from starlette.middleware.base import BaseHTTPMiddleware

logger = logging.getLogger(__name__)

RATE_LIMIT_ENABLED = os.getenv("RATE_LIMIT_ENABLED", "true").lower() == "true"
WINDOW = int(os.getenv("RATE_LIMIT_WINDOW_SECONDS", "60"))
LIMIT = int(os.getenv("RATE_LIMIT_REQUESTS", "120"))
AUTH_WINDOW = int(os.getenv("AUTH_RATE_LIMIT_WINDOW_SECONDS", "60"))
AUTH_LIMIT = int(os.getenv("AUTH_RATE_LIMIT_REQUESTS", "10"))
LOGIN_FAILURE_LIMIT = int(os.getenv("LOGIN_FAILURE_LIMIT", "5"))
LOGIN_FAILURE_WINDOW = int(os.getenv("LOGIN_FAILURE_WINDOW_SECONDS", "900"))
TRUST_PROXY = os.getenv("TRUST_PROXY", "false").lower() == "true"
ON_VERCEL = bool(os.getenv("VERCEL"))
REDIS_URL = os.getenv("REDIS_URL", "")

# Endpoints that check a password or mint a session. Other /api/auth/ routes
# (me, demo-status, avatar) are read on every page load and use the general limit.
LOGIN_PATHS = frozenset({
    "/api/auth/login",
    "/api/auth/supabase-login",
    "/api/auth/demo-session",
    "/api/auth/complete-onboarding",
})

_redis: Optional[object] = None
_redis_warned = False


def _get_redis():
    global _redis, _redis_warned
    if _redis is not None:
        return _redis
    if not REDIS_URL:
        if ON_VERCEL and not _redis_warned:
            _redis_warned = True
            logger.warning("REDIS_URL is not set: rate limits are per instance on Vercel.")
        return None
    try:
        import redis as _r
        _redis = _r.Redis.from_url(REDIS_URL, decode_responses=True)
        _redis.ping()
        return _redis
    except Exception:
        return None


_store: dict = {}
_lock = threading.Lock()


def _in_process_hits(key, window, add: bool) -> int:
    now = time.time()
    with _lock:
        dq = _store.setdefault(key, collections.deque())
        while dq and dq[0] < now - window:
            dq.popleft()
        if add:
            dq.append(now)
        return len(dq)


def _in_process_check(key, limit, window):
    now = time.time()
    with _lock:
        dq = _store.setdefault(key, collections.deque())
        while dq and dq[0] < now - window:
            dq.popleft()
        if len(dq) < limit:
            dq.append(now)
            return True, 0
        return False, int(window - (now - dq[0])) + 1


_LUA = "local k=KEYS[1];local n=tonumber(ARGV[1]);local w=tonumber(ARGV[2]);local l=tonumber(ARGV[3]);redis.call('ZREMRANGEBYSCORE',k,'-inf',n-w);local c=redis.call('ZCARD',k);if c<l then redis.call('ZADD',k,n,n..'-'..math.random(1e6));redis.call('EXPIRE',k,w+1);return {1,0} end;local o=redis.call('ZRANGE',k,0,0,'WITHSCORES');return {0,w-(n-tonumber(o[2]))+1}"


def _redis_check(r, key, limit, window):
    try:
        res = r.eval(_LUA, 1, key, time.time(), window, limit)
        return int(res[0]) == 1, int(res[1])
    except Exception:
        return True, 0


def _check(key, limit, window):
    r = _get_redis()
    return _redis_check(r, key, limit, window) if r else _in_process_check(key, limit, window)


def client_ip(req: Request) -> str:
    if ON_VERCEL:
        vercel_ip = req.headers.get("x-real-ip") or req.headers.get("x-vercel-forwarded-for")
        if vercel_ip:
            return vercel_ip.split(",")[0].strip()
    if TRUST_PROXY:
        xff = req.headers.get("X-Forwarded-For")
        if xff:
            return xff.split(",")[0].strip()
    return req.client.host if req.client else "unknown"


# ---------------------------------------------------------------------------
# Failed-login lockout, keyed by email (hashed so addresses never sit in Redis)
# ---------------------------------------------------------------------------

def _email_key(email: str) -> str:
    digest = hashlib.sha256((email or "").strip().lower().encode()).hexdigest()[:32]
    return f"rl:loginfail:{digest}"


def _failure_count(email: str, add: bool) -> int:
    key = _email_key(email)
    r = _get_redis()
    if r:
        try:
            now = time.time()
            r.zremrangebyscore(key, "-inf", now - LOGIN_FAILURE_WINDOW)
            if add:
                r.zadd(key, {f"{now}": now})
                r.expire(key, LOGIN_FAILURE_WINDOW + 1)
            return int(r.zcard(key))
        except Exception:
            return 0
    return _in_process_hits(key, LOGIN_FAILURE_WINDOW, add)


def login_locked(email: str) -> bool:
    return RATE_LIMIT_ENABLED and _failure_count(email, add=False) >= LOGIN_FAILURE_LIMIT


def record_login_failure(email: str) -> None:
    if RATE_LIMIT_ENABLED:
        _failure_count(email, add=True)


def clear_login_failures(email: str) -> None:
    key = _email_key(email)
    r = _get_redis()
    if r:
        try:
            r.delete(key)
        except Exception:
            pass
    with _lock:
        _store.pop(key, None)


def reset_rate_limits() -> None:
    """Clear the in-process store (tests)."""
    with _lock:
        _store.clear()


class RateLimitMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, req: Request, call_next) -> Response:
        path = req.url.path
        if not RATE_LIMIT_ENABLED or not path.startswith("/api/"):
            return await call_next(req)
        ip = client_ip(req)
        is_login = req.method == "POST" and path in LOGIN_PATHS
        lim, win = (AUTH_LIMIT, AUTH_WINDOW) if is_login else (LIMIT, WINDOW)
        ok, retry = _check(f"rl:{'auth' if is_login else 'api'}:{ip}", lim, win)
        if not ok:
            return JSONResponse(
                {"error": "Too many requests. Try again shortly.", "retry_after": retry},
                status_code=429,
                headers={"Retry-After": str(retry), "X-RateLimit-Limit": str(lim), "X-RateLimit-Remaining": "0"},
            )
        resp = await call_next(req)
        resp.headers["X-RateLimit-Limit"] = str(lim)
        return resp
