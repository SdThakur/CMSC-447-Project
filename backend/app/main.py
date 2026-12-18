"""
main.py — FastAPI application factory.

Mounts:
  - FastAPI REST API (all /api/* routes)
  - python-socketio ASGI sub-app (same port, /socket.io/ path)
  - Signed file links (/api/files/raw) and frontend dist/
"""
from contextlib import asynccontextmanager
import os
import sys
from pathlib import Path

import socketio
from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from fastapi.responses import JSONResponse, Response

from .config import settings
from .database import init_db
from .sio import sio
from .middleware.rate_limiter import RateLimitMiddleware
from .services.file_signing import sign_urls_in_json

# ---------------------------------------------------------------------------
# Startup: initialise the DB schema and, if asked, seed data
# ---------------------------------------------------------------------------

def _startup():
    try:
        init_db()
        if os.getenv("RUN_STARTUP_SEED", "false").lower() == "true":
            from .seed import seed_admin_account, seed_baseline_workspace

            seed_baseline_workspace()
            seed_admin_account()
        db_type = "PostgreSQL" if settings.use_postgres else "SQLite"
        print(f"🚀 PunchList Pro API (Python/FastAPI) starting on port {settings.PORT}")
        print(f"📦 Database: {db_type}")
        if settings.use_postgres:
            masked = settings.DATABASE_URL.replace(
                settings.DATABASE_URL.split("@")[0].split(":")[-1], "****"
            ) if "@" in settings.DATABASE_URL else settings.DATABASE_URL
            print(f"   → {masked}")
        print(f"📖 API docs: http://localhost:{settings.PORT}/docs")
    except Exception as e:
        print(f"⚠️  Startup warning: {e}", file=sys.stderr)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    _startup()
    yield


# ---------------------------------------------------------------------------
# FastAPI app
# ---------------------------------------------------------------------------

app = FastAPI(
    title="PunchList Pro API",
    description="Enterprise Construction Punch List Management — Python/FastAPI backend",
    version="2.0.0",
    docs_url="/docs",
    redoc_url="/redoc",
    lifespan=lifespan,
)

# CORS — allow the Vite dev server and production origins
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["*"],
)

# Rate limiting — protects all /api/* routes; stricter on /api/auth/*
app.add_middleware(RateLimitMiddleware)

# Security headers — applied to every response
@app.middleware("http")
async def security_headers(request: Request, call_next):
    response = await call_next(request)
    response.headers.setdefault("X-Frame-Options", "SAMEORIGIN")
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("X-XSS-Protection", "1; mode=block")
    response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
    response.headers.setdefault("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
    if os.getenv("FORCE_HTTPS", "false").lower() == "true":
        response.headers.setdefault(
            "Strict-Transport-Security", "max-age=31536000; includeSubDomains"
        )
    return response


# Signed file links — rewrite stored file URLs in API JSON into short-lived signed links
@app.middleware("http")
async def sign_file_links(request: Request, call_next):
    response = await call_next(request)
    if not request.url.path.startswith("/api/") or request.url.path.startswith("/api/files/"):
        return response
    if not (response.headers.get("content-type") or "").startswith("application/json"):
        return response
    body = b"".join([chunk async for chunk in response.body_iterator])
    signed = sign_urls_in_json(body)
    headers = {k: v for k, v in response.headers.items() if k.lower() != "content-length"}
    return Response(content=signed, status_code=response.status_code, headers=headers,
                    media_type=response.media_type, background=response.background)

# ---------------------------------------------------------------------------
# Static files
# ---------------------------------------------------------------------------

# Uploaded files are NOT mounted publicly; they are served through signed links
# by routers/files.py.

# Serve frontend production build if available
FRONTEND_DIST = Path(__file__).parent.parent.parent / "frontend" / "dist"
if (FRONTEND_DIST / "assets").is_dir():
    app.mount("/assets", StaticFiles(directory=str(FRONTEND_DIST / "assets")), name="assets")

# ---------------------------------------------------------------------------
# Register routers
# ---------------------------------------------------------------------------

from .routers import auth, users, companies, projects, sheets, pins, markups, reports, sync, tasks, documents, audit_logs, team, rbac, files

app.include_router(auth.router)
app.include_router(users.router)
app.include_router(companies.router)
app.include_router(projects.router)
app.include_router(sheets.router)
app.include_router(pins.router)
app.include_router(markups.router)
app.include_router(reports.router)
app.include_router(sync.router)
app.include_router(tasks.router)
app.include_router(documents.router)
app.include_router(audit_logs.router)
app.include_router(team.router)
app.include_router(rbac.router)
app.include_router(files.router)

# ---------------------------------------------------------------------------
# SPA catch-all (serve frontend index.html for non-API routes)
# ---------------------------------------------------------------------------

from fastapi.responses import FileResponse

@app.get("/health")
@app.get("/api/health")
def health():
    return {"status": "ok", "server": "PunchList Pro Python/FastAPI", "version": "2.0.0"}


@app.get("/{full_path:path}")
def spa_fallback(full_path: str):
    # Don't intercept /api or /uploads routes
    if full_path.startswith("api/") or full_path.startswith("uploads/") or full_path.startswith("socket.io"):
        return JSONResponse({"error": "Not found"}, status_code=404)
    # Serve static assets if present in dist (e.g. robots.txt, manifest.json)
    if full_path:
        target = FRONTEND_DIST / full_path
        if target.is_file():
            media_type = "text/plain" if full_path == "robots.txt" else None
            return FileResponse(str(target), media_type=media_type)
    index = FRONTEND_DIST / "index.html"
    if index.exists():
        return FileResponse(str(index))
    return JSONResponse({"message": "PunchList Pro Python/FastAPI backend is running."})


# ---------------------------------------------------------------------------
# Wrap FastAPI app with Socket.IO ASGI app
# socket_app is the ASGI entry point used by uvicorn
# ---------------------------------------------------------------------------

socket_app = socketio.ASGIApp(
    socketio_server=sio,
    other_asgi_app=app,
    socketio_path="/socket.io",
)
