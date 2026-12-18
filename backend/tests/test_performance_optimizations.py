import json
import uuid
from datetime import datetime, timezone

from app import auth as auth_mod
from app.database import execute_query, execute_write
from app.routers.pins import get_pins_by_project, invalidate_project_photos_cache, project_photos
from app.routers.team import get_team_members
from app.routers.users import list_users
from app.services import storage as storage_mod
from app.services.cache import cache


def test_summary_project_pins_skips_heavy_joins_while_keeping_assignee_enrichment(admin_user):
    now_iso = datetime.now(timezone.utc).isoformat()
    proj_id = f"proj-perf-{uuid.uuid4().hex[:8]}"
    sheet_id = f"sht-perf-{uuid.uuid4().hex[:8]}"
    pin_id = f"pin-perf-{uuid.uuid4().hex[:8]}"
    user_id = f"usr-perf-{uuid.uuid4().hex[:8]}"
    comp_id = f"cmp-perf-{uuid.uuid4().hex[:8]}"
    photo_id = f"pht-perf-{uuid.uuid4().hex[:8]}"
    cmt_id = f"cmt-perf-{uuid.uuid4().hex[:8]}"

    try:
        execute_write(
            "INSERT INTO companies (id, name, type, trade, created_at) VALUES (:id, 'Perf Electric', 'subcontractor', 'EL', :now)",
            {"id": comp_id, "now": now_iso},
        )
        execute_write(
            "INSERT INTO users (id, name, email, role, company, company_id, avatar_url, status, created_at) "
            "VALUES (:id, 'Elena Sparks', :email, 'sub_contractor', 'Perf Electric', :cid, :av, 'active', :now)",
            {
                "id": user_id,
                "email": f"{user_id}@test.local",
                "cid": comp_id,
                "av": "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJ",
                "now": now_iso,
            },
        )
        execute_write(
            "INSERT INTO projects (id, name, code, status, created_at) VALUES (:id, 'Perf Proj', 'PRF', 'active', :now)",
            {"id": proj_id, "now": now_iso},
        )
        execute_write(
            "INSERT INTO sheets (id, project_id, sheet_number, name, created_at, updated_at) VALUES (:id, :pid, 'E-1', 'Plan', :now, :now)",
            {"id": sheet_id, "pid": proj_id, "now": now_iso},
        )
        execute_write(
            "INSERT INTO pins (id, project_id, sheet_id, item_number, title, status, priority, assigned_to_user_id, assigned_subcontractor_id, x_pct, y_pct, created_at, updated_at) "
            "VALUES (:id, :pid, :sid, 701, 'Panel Clearance', 'open', 'high', :uid, :cid, 10.0, 20.0, :now, :now)",
            {"id": pin_id, "pid": proj_id, "sid": sheet_id, "uid": user_id, "cid": comp_id, "now": now_iso},
        )
        execute_write(
            "INSERT INTO pin_photos (id, pin_id, url, thumbnail_url, type, caption, created_at) "
            "VALUES (:id, :pid, 'https://cdn.local/full.webp', 'https://cdn.local/thumb.webp', 'issue', 'Cap', :now)",
            {"id": photo_id, "pid": pin_id, "now": now_iso},
        )
        execute_write(
            "INSERT INTO comments (id, pin_id, author_id, body, created_at) VALUES (:id, :pid, :uid, 'Long field note', :now)",
            {"id": cmt_id, "pid": pin_id, "uid": user_id, "now": now_iso},
        )

        # Summary mode (Dashboard load)
        summary = get_pins_by_project(
            project_id=proj_id,
            status=None,
            discipline=None,
            priority=None,
            search=None,
            include_details=False,
            current_user=admin_user,
        )
        assert len(summary) == 1
        assert summary[0]["assigned_to_name"] == "Elena Sparks"
        assert summary[0]["assigned_subcontractor_name"] == "Perf Electric"
        assert "photos" not in summary[0]
        assert "comments" not in summary[0]
        assert "history" not in summary[0]

        # Detailed mode remains backwards-compatible
        full = get_pins_by_project(
            project_id=proj_id,
            status=None,
            discipline=None,
            priority=None,
            search=None,
            include_details=True,
            current_user=admin_user,
        )
        assert len(full[0]["photos"]) == 1
        assert len(full[0]["comments"]) == 1

        # Team and users endpoints strip base64 data:image blobs cleanly and exclude password_hash
        team = get_team_members(current_user=admin_user)
        team_user = next(m for m in team if m["id"] == user_id)
        assert team_user["avatar"] == f"/api/auth/avatar?uid={user_id}"

        users = list_users(current_user=admin_user)
        u_row = next(u for u in users if u["id"] == user_id)
        assert "password_hash" not in u_row
        assert u_row["avatar_url"] == f"/api/auth/avatar?uid={user_id}"
    finally:
        execute_write("DELETE FROM comments WHERE id=:id", {"id": cmt_id})
        execute_write("DELETE FROM pin_photos WHERE id=:id", {"id": photo_id})
        execute_write("DELETE FROM pins WHERE id=:id", {"id": pin_id})
        execute_write("DELETE FROM sheets WHERE id=:id", {"id": sheet_id})
        execute_write("DELETE FROM projects WHERE id=:id", {"id": proj_id})
        execute_write("DELETE FROM users WHERE id=:id", {"id": user_id})
        execute_write("DELETE FROM companies WHERE id=:id", {"id": comp_id})


def test_supabase_token_verification_is_cached_briefly(monkeypatch):
    cache.flush_pattern("supa_tok:*")
    monkeypatch.setattr(auth_mod.settings, "SUPABASE_URL", "https://example.supabase.co")
    monkeypatch.setattr(auth_mod.settings, "SUPABASE_SERVICE_ROLE_KEY", "sb_secret_test")

    calls = 0

    class _FakeResp:
        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def read(self):
            return json.dumps({"id": "supa-uid-1", "email": "fast@umbc.edu"}).encode("utf-8")

    def _fake_urlopen(req, timeout=5):
        nonlocal calls
        calls += 1
        return _FakeResp()

    monkeypatch.setattr(auth_mod.urllib.request, "urlopen", _fake_urlopen)

    first = auth_mod._verify_supabase_token("jwt-token-xyz")
    second = auth_mod._verify_supabase_token("jwt-token-xyz")
    assert first == {"supabase_uid": "supa-uid-1", "email": "fast@umbc.edu"}
    assert second == first
    assert calls == 1


def test_sqlite_performance_indexes_created():
    idx_rows = execute_query("SELECT name FROM sqlite_master WHERE type='index'")
    idx_names = {r["name"] for r in idx_rows}
    for expected in (
        "idx_project_members_user_id",
        "idx_audit_logs_pin_id",
        "idx_audit_logs_created_at",
        "idx_pins_status",
        "idx_pins_assigned_user",
        "idx_comments_author_id",
        "idx_pin_photos_pin_created",
        "idx_pin_photos_created_at",
    ):
        assert expected in idx_names


def test_project_photos_single_query_and_cache(admin_user, monkeypatch):
    now_iso = datetime.now(timezone.utc).isoformat()
    proj_id = f"proj-pht-{uuid.uuid4().hex[:8]}"
    sheet_id = f"sht-pht-{uuid.uuid4().hex[:8]}"
    pin_id = f"pin-pht-{uuid.uuid4().hex[:8]}"
    pht_1 = f"pht-a-{uuid.uuid4().hex[:6]}"
    pht_2 = f"pht-b-{uuid.uuid4().hex[:6]}"
    cmt_id = f"cmt-pht-{uuid.uuid4().hex[:8]}"
    cache.flush_pattern("project_photos:*")

    try:
        execute_write(
            "INSERT INTO projects (id, name, code, status, created_at) VALUES (:id, 'Photo Perf', 'PP', 'active', :now)",
            {"id": proj_id, "now": now_iso},
        )
        execute_write(
            "INSERT INTO sheets (id, project_id, sheet_number, name, created_at, updated_at) VALUES (:id, :pid, 'A-9', 'Level 1', :now, :now)",
            {"id": sheet_id, "pid": proj_id, "now": now_iso},
        )
        execute_write(
            "INSERT INTO pins (id, project_id, sheet_id, item_number, title, description, status, priority, room_location, x_pct, y_pct, created_at, updated_at) "
            "VALUES (:id, :pid, :sid, 888, 'Louvers Check', 'Inspect louver seal', 'open', 'medium', 'Mech 102', 12.0, 22.0, :now, :now)",
            {"id": pin_id, "pid": proj_id, "sid": sheet_id, "now": now_iso},
        )
        execute_write(
            "INSERT INTO comments (id, pin_id, author_id, body, created_at) VALUES (:id, :pid, NULL, 'Latest comment body', :now)",
            {"id": cmt_id, "pid": pin_id, "now": now_iso},
        )
        execute_write(
            "INSERT INTO pin_photos (id, pin_id, url, thumbnail_url, type, caption, uploaded_by, created_at) "
            "VALUES (:id, :pid, 'https://cdn.local/1-full.webp', 'https://cdn.local/1-thumb.webp', 'progress', '', 'Alex', '2026-12-04T10:00:00Z')",
            {"id": pht_1, "pid": pin_id},
        )
        execute_write(
            "INSERT INTO pin_photos (id, pin_id, url, thumbnail_url, type, caption, uploaded_by, created_at) "
            "VALUES (:id, :pid, 'https://cdn.local/2-full.webp', 'https://cdn.local/2-thumb.webp', 'issue', 'Explicit Cap', 'Sam', '2026-12-04T11:00:00Z')",
            {"id": pht_2, "pid": pin_id},
        )

        # Single-JOIN query preserves full metadata shape + fallback caption from latest comment
        rows = project_photos(project_id=proj_id, limit=None, offset=0, current_user=admin_user)
        assert [r["id"] for r in rows] == [pht_2, pht_1]
        assert rows[0]["caption"] == "Explicit Cap"
        assert rows[0]["thumbnail_url"] == "https://cdn.local/2-thumb.webp"
        assert rows[1]["caption"] == "Latest comment body"
        assert rows[1]["comment_body"] == "Latest comment body"
        assert rows[1]["location"] == "Mech 102"

        # Limit / offset slicing works directly in SQL
        page_one = project_photos(project_id=proj_id, limit=1, offset=1, current_user=admin_user)
        assert len(page_one) == 1
        assert page_one[0]["id"] == pht_1

        # Outside TESTING, cache is populated and invalidated cleanly
        monkeypatch.setenv("TESTING", "false")
        cached_first = project_photos(project_id=proj_id, limit=None, offset=0, current_user=admin_user)
        assert len(cached_first) == 2
        assert cache.get(f"project_photos:{proj_id}") is not None
        invalidate_project_photos_cache(proj_id)
        assert cache.get(f"project_photos:{proj_id}") is None
    finally:
        cache.flush_pattern("project_photos:*")
        execute_write("DELETE FROM pin_photos WHERE id IN (:a, :b)", {"a": pht_1, "b": pht_2})
        execute_write("DELETE FROM comments WHERE id=:id", {"id": cmt_id})
        execute_write("DELETE FROM pins WHERE id=:id", {"id": pin_id})
        execute_write("DELETE FROM sheets WHERE id=:id", {"id": sheet_id})
        execute_write("DELETE FROM projects WHERE id=:id", {"id": proj_id})


def test_storage_sets_immutable_cache_control_headers(monkeypatch):
    captured_reqs = []

    class _FakeResp:
        status = 201

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def read(self):
            return b"{}"

    def _fake_urlopen(req, timeout=15):
        captured_reqs.append(req)
        return _FakeResp()

    monkeypatch.setattr(storage_mod.urllib.request, "urlopen", _fake_urlopen)
    monkeypatch.setattr(storage_mod.cfg, "STORAGE_PROVIDER", "supabase")
    monkeypatch.setattr(storage_mod.cfg, "SUPABASE_URL", "https://example.supabase.co")
    monkeypatch.setattr(storage_mod.cfg, "SUPABASE_SERVICE_ROLE_KEY", "sb-service-key")

    out_url = storage_mod.upload_file_to_storage(
        b"webp-bytes", "photo.webp", "image/webp", bucket="pin-photos", label="photo"
    )
    assert out_url == "https://example.supabase.co/storage/v1/object/public/pin-photos/photo.webp"
    assert len(captured_reqs) == 1
    sent_headers = {k.lower(): v for k, v in captured_reqs[0].header_items()}
    assert sent_headers["cache-control"] == "public, max-age=31536000, immutable"

    s3_headers = storage_mod.build_s3_signed_headers(
        "PUT",
        "https://s3.us-east-1.amazonaws.com/bucket/thumbs/a.webp",
        region="us-east-1",
        access_key="AKIA_TEST",
        secret_key="SECRET_TEST",
        payload=b"webp",
        content_type="image/webp",
        cache_control="public, max-age=31536000, immutable",
    )
    assert s3_headers["Cache-Control"] == "public, max-age=31536000, immutable"
    assert "cache-control;" in s3_headers["Authorization"] or ";cache-control;" in s3_headers["Authorization"] or "SignedHeaders=cache-control" in s3_headers["Authorization"]
