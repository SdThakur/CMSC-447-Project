"""
tests/test_security_phase1.py — Regression tests for the Phase 1 security fixes.

Covers: no unauthenticated/admin fallback, token claims never trusted over the DB,
JWT secret policy, signed file links, no public /uploads, avatar path traversal,
offline sync checks, project/pin access checks, and the read-only demo session.
"""
import time
import uuid
from datetime import datetime, timezone

import jwt as pyjwt
import pytest

from app import config as config_module
from app.auth import ALGORITHM, create_token
from app.config import settings
from app.database import execute_one, execute_write
from app.services import file_signing
from app.services.storage import get_writable_uploads_dir

SUB_ID = "00000000-0000-0000-0000-000000009902"
PROJECT_ID = "proj-1"


def _new_project_with_sheet():
    pid = f"proj-sec-{uuid.uuid4().hex[:6]}"
    sid = f"sht-sec-{uuid.uuid4().hex[:6]}"
    now = datetime.now(timezone.utc).isoformat()
    execute_write(
        "INSERT INTO projects (id,name,code,address,status,created_at) VALUES (:id,'Sec','SEC','x','active',:now)",
        {"id": pid, "now": now},
    )
    execute_write(
        "INSERT INTO sheets (id, project_id, sheet_number, name, file_path, created_at, updated_at) "
        "VALUES (:id, :pid, 'S-1', 'Sec plan', '/uploads/sec.pdf', :now, :now)",
        {"id": sid, "pid": pid, "now": now},
    )
    return pid, sid


# ---------------------------------------------------------------------------
# A1–A3: authentication
# ---------------------------------------------------------------------------

@pytest.mark.parametrize("path", ["/api/auth/me", "/api/projects", "/api/team", "/api/documents"])
def test_no_token_is_401(client, path):
    res = client.get(path)
    assert res.status_code == 401


def test_garbage_token_is_401(client):
    res = client.get("/api/projects", headers={"Authorization": "Bearer not-a-real-token"})
    assert res.status_code == 401


def test_token_for_unknown_user_is_401(client):
    token = create_token({"id": "no-such-user-123", "email": "ghost@nowhere.test"})
    res = client.get("/api/auth/me", headers={"Authorization": f"Bearer {token}"})
    assert res.status_code == 401


def test_token_signed_with_old_default_secret_is_401(client):
    forged = pyjwt.encode(
        {"id": SUB_ID, "email": "testsub@ci.test", "exp": int(time.time()) + 600},
        "punchlist-pro-secret-key-2026",
        algorithm=ALGORITHM,
    )
    res = client.get("/api/auth/me", headers={"Authorization": f"Bearer {forged}"})
    assert res.status_code == 401


def test_role_claim_in_token_is_ignored(client):
    # A subcontractor's token that claims to be admin must still act as a subcontractor.
    forged = pyjwt.encode(
        {"id": SUB_ID, "email": "testsub@ci.test", "role": "admin", "exp": int(time.time()) + 600},
        settings.JWT_SECRET,
        algorithm=ALGORITHM,
    )
    res = client.get("/api/auth/me", headers={"Authorization": f"Bearer {forged}"})
    assert res.status_code == 200
    assert res.json()["role"] == "sub_contractor"


def test_create_token_only_carries_identity_claims():
    token = create_token({"id": SUB_ID, "email": "a@b.test", "role": "admin", "company_id": "x"})
    claims = pyjwt.decode(token, settings.JWT_SECRET, algorithms=[ALGORITHM])
    assert set(claims) == {"id", "email", "exp"}


def test_weak_jwt_secret_refused_in_production(monkeypatch):
    monkeypatch.setenv("VERCEL", "1")
    monkeypatch.setattr(settings, "JWT_SECRET", "punchlist-pro-secret-key-2026")
    with pytest.raises(RuntimeError):
        config_module._resolve_jwt_secret()
    monkeypatch.setattr(settings, "JWT_SECRET", "short")
    with pytest.raises(RuntimeError):
        config_module._resolve_jwt_secret()
    strong = "x" * 48
    monkeypatch.setattr(settings, "JWT_SECRET", strong)
    assert config_module._resolve_jwt_secret() == strong


# ---------------------------------------------------------------------------
# A5 / A6 / A8: files
# ---------------------------------------------------------------------------

def test_uploads_are_not_publicly_mounted(client):
    target = get_writable_uploads_dir() / "public-check.txt"
    target.write_text("secret drawing")
    try:
        res = client.get("/uploads/public-check.txt")
        assert res.status_code == 404
        assert "secret drawing" not in res.text
    finally:
        target.unlink(missing_ok=True)


@pytest.mark.parametrize("uid", ["../../etc/passwd", "..\\..\\x", "a/b", "x" * 80])
def test_avatar_rejects_path_traversal(client, uid):
    res = client.get("/api/auth/avatar", params={"uid": uid})
    assert res.status_code in (400, 422)


def test_signed_link_serves_local_file_and_rejects_tampering(client):
    name = f"sig-{uuid.uuid4().hex[:6]}.txt"
    (get_writable_uploads_dir() / name).write_text("blueprint bytes")
    try:
        link = file_signing.sign_url(f"/uploads/{name}")
        assert link.startswith("/api/files/raw?")
        ok = client.get(link)
        assert ok.status_code == 200 and ok.text == "blueprint bytes"
        assert "private" in ok.headers.get("cache-control", "")

        assert client.get(link.replace("sig=", "sig=0")).status_code == 403
        other = file_signing.sign_url("/uploads/other.txt").split("ref=")[1].split("&")[0]
        assert client.get(link.replace(link.split("ref=")[1].split("&")[0], other)).status_code == 403
    finally:
        (get_writable_uploads_dir() / name).unlink(missing_ok=True)


def test_storage_redirect_outlives_its_browser_cache(client, monkeypatch):
    """A cached 302 must never point at a Supabase link that has already expired."""
    from app.routers import files as files_router

    seen = {}

    def fake_supabase_link(path, expires_in=60):
        seen["ttl"] = expires_in
        return "https://storage.example.test/signed/obj"

    monkeypatch.setattr(files_router, "supabase_signed_download_url", fake_supabase_link)
    link = file_signing.signed_link("sb:avatars/someone.jpg")
    res = client.get(link, follow_redirects=False)
    assert res.status_code == 302
    max_age = int(res.headers["cache-control"].split("max-age=")[1].split(",")[0])
    assert seen["ttl"] > max_age


def test_signed_link_expires():
    link = file_signing.signed_link("local:x.txt", now=time.time() - 10 * 24 * 3600)
    from urllib.parse import parse_qs, urlsplit

    q = parse_qs(urlsplit(link).query)
    assert not file_signing.verify_link(q["ref"][0], int(q["exp"][0]), q["sig"][0])


def test_signed_link_refuses_paths_outside_uploads(client):
    link = file_signing.signed_link("local:../app/config.py")
    assert client.get(link).status_code == 404


def test_json_responses_rewrite_storage_urls(monkeypatch):
    monkeypatch.setattr(settings, "SUPABASE_URL", "https://proj.supabase.co")
    body = (
        b'{"image_url":"https://proj.supabase.co/storage/v1/object/public/blueprints/a b.png",'
        b'"url":"/uploads/photos/p.webp","note":"see /uploads/photos/p.webp","other":"https://example.com/x.png"}'
    )
    out = file_signing.sign_urls_in_json(body).decode()
    assert "storage/v1/object/public" not in out
    assert out.count("/api/files/raw?") == 2
    assert '"note":"see /uploads/photos/p.webp"' in out  # free text untouched
    assert '"other":"https://example.com/x.png"' in out  # foreign URLs untouched


def test_server_never_fetches_arbitrary_urls():
    assert file_signing.server_download_url("http://169.254.169.254/latest/meta-data") is None
    assert file_signing.server_download_url("https://example.com/evil.png") is None


# ---------------------------------------------------------------------------
# A7: offline sync
# ---------------------------------------------------------------------------

def test_sync_requires_project_access_and_is_idempotent(client, admin_headers, sub_headers):
    pid, sid = _new_project_with_sheet()
    pin_id = f"pin-sync-{uuid.uuid4().hex[:6]}"
    mutation = {"entity": "pin", "type": "create",
                "data": {"id": pin_id, "project_id": pid, "sheet_id": sid, "title": "Offline item",
                         "status": "closed", "created_by_user_id": "someone-else", "x_pct": 170}}

    res = client.post("/api/sync/batch", json={"mutations": [mutation]}, headers=sub_headers)
    if res.status_code == 200:
        assert res.json()["results"][0]["status"] == "failed"
    else:
        assert res.status_code == 403
    assert execute_one("SELECT id FROM pins WHERE id=:id", {"id": pin_id}) is None

    first = client.post("/api/sync/batch", json={"mutations": [mutation]}, headers=admin_headers)
    assert first.status_code == 200 and first.json()["syncedCount"] == 1
    row = execute_one("SELECT status, created_by_user_id, x_pct FROM pins WHERE id=:id", {"id": pin_id})
    assert row["status"] == "open"
    assert row["created_by_user_id"] == "00000000-0000-0000-0000-000000009901"
    assert float(row["x_pct"]) == 100.0  # clamped to the sheet

    mutation["data"]["title"] = "Overwrite attempt"
    again = client.post("/api/sync/batch", json={"mutations": [mutation]}, headers=admin_headers)
    assert again.json()["results"][0]["status"] == "synced"
    assert execute_one("SELECT title FROM pins WHERE id=:id", {"id": pin_id})["title"] == "Offline item"


# ---------------------------------------------------------------------------
# Access checks found during Phase 1
# ---------------------------------------------------------------------------

def test_user_without_projects_sees_none(client, sub_headers):
    res = client.get("/api/projects", headers=sub_headers)
    assert res.status_code == 200
    ids = {p["id"] for p in res.json()}
    pid, _ = _new_project_with_sheet()
    assert pid not in ids
    assert pid not in {p["id"] for p in client.get("/api/projects", headers=sub_headers).json()}


def test_pin_status_requires_project_access_and_value(client, admin_headers, sub_headers):
    pid, sid = _new_project_with_sheet()
    created = client.post("/api/pins", json={"project_id": pid, "sheet_id": sid, "title": "Access check"},
                          headers=admin_headers)
    assert created.status_code == 201
    pin_id = created.json()["id"]
    assert client.patch(f"/api/pins/{pin_id}/status", json={"status": "in_progress"},
                        headers=sub_headers).status_code == 403
    assert client.patch(f"/api/pins/{pin_id}/status", json={}, headers=admin_headers).status_code == 422
    assert client.delete(f"/api/pins/{pin_id}", headers=sub_headers).status_code == 403


def test_audit_logs_hidden_from_users_without_access(client, sub_headers):
    pid, _ = _new_project_with_sheet()
    execute_write(
        "INSERT INTO audit_logs (id, project_id, action, details, created_at) VALUES (:id, :pid, 'X', 'secret', :now)",
        {"id": f"aud-{uuid.uuid4().hex[:6]}", "pid": pid, "now": datetime.now(timezone.utc).isoformat()},
    )
    res = client.get("/api/audit-logs", headers=sub_headers)
    assert res.status_code == 200
    assert all(str(r.get("project_id") or r.get("projectId") or "") != pid for r in res.json())


# ---------------------------------------------------------------------------
# Read-only demo session
# ---------------------------------------------------------------------------

def test_demo_session_disabled_by_default(client):
    assert client.post("/api/auth/demo-session").status_code == 404
    assert client.get("/api/auth/demo-status").json() == {"enabled": False}


def test_demo_status_reports_enabled(client, monkeypatch):
    monkeypatch.setattr(settings, "DEMO_MODE_ENABLED", True)
    monkeypatch.setattr(settings, "DEMO_PROJECT_ID", PROJECT_ID)
    res = client.get("/api/auth/demo-status")
    assert res.status_code == 200
    assert res.json() == {"enabled": True}


def test_demo_session_is_read_only_and_scoped(client, monkeypatch):
    demo_id = "00000000-0000-0000-0000-000000009950"
    if not execute_one("SELECT id FROM users WHERE id=:id", {"id": demo_id}):
        execute_write(
            "INSERT INTO users (id, name, email, role, status, must_reset_password) "
            "VALUES (:id, 'Demo Visitor', :email, 'sub_contractor', 'active', 0)",
            {"id": demo_id, "email": settings.DEMO_USER_EMAIL},
        )
    monkeypatch.setattr(settings, "DEMO_MODE_ENABLED", True)
    monkeypatch.setattr(settings, "DEMO_PROJECT_ID", PROJECT_ID)

    res = client.post("/api/auth/demo-session")
    assert res.status_code == 200
    headers = {"Authorization": f"Bearer {res.json()['token']}"}

    projects = client.get("/api/projects", headers=headers)
    assert projects.status_code == 200
    assert {p["id"] for p in projects.json()} == {PROJECT_ID}

    other_pid, _ = _new_project_with_sheet()
    assert client.get(f"/api/projects/{other_pid}", headers=headers).status_code == 403
    assert client.get("/api/team", headers=headers).status_code == 403
    assert client.get("/api/audit-logs", headers=headers).status_code == 403
    assert client.post("/api/pins", json={"project_id": PROJECT_ID, "title": "x"}, headers=headers).status_code == 403

    monkeypatch.setattr(settings, "DEMO_MODE_ENABLED", False)
    assert client.get("/api/projects", headers=headers).status_code == 401
