import inspect
import io
import uuid
from datetime import datetime, timezone
from pathlib import Path

import pytest
from fastapi import HTTPException, UploadFile
from starlette.datastructures import Headers

from app.database import execute_write
from app.routers.pins import (
    MAX_PHOTO_BYTES,
    add_comment,
    add_photo,
    get_pin,
    get_pins_by_project,
    get_pins_by_sheet,
    pin_audit_logs,
    project_comments,
    project_photos,
)


def _run_sync(result):
    if inspect.iscoroutine(result):
        try:
            result.send(None)
        except StopIteration as exc:
            return exc.value
        raise RuntimeError("Coroutine suspended unexpectedly")
    return result


async def _noop_emit(*args, **kwargs):
    return None


class _SyncUploadFile(UploadFile):
    async def read(self, size: int = -1) -> bytes:
        return self.file.read(size)


def _make_photo(filename: str, content: bytes, content_type: str = "image/jpeg") -> UploadFile:
    return _SyncUploadFile(
        filename=filename,
        file=io.BytesIO(content),
        headers=Headers({"content-type": content_type}),
    )


def test_pin_photos_comments_and_history_persist_across_reloads_and_owner_rbac(admin_user, sub_user, monkeypatch):
    monkeypatch.setattr("app.routers.pins.sio.emit", _noop_emit)

    now_iso = datetime.now(timezone.utc).isoformat()
    proj_id = f"proj-pht-{uuid.uuid4().hex[:8]}"
    sheet_id = f"sht-pht-{uuid.uuid4().hex[:8]}"
    pin_id = f"pin-pht-{uuid.uuid4().hex[:8]}"
    owner_id = f"usr-owner-{uuid.uuid4().hex[:8]}"
    owner_user = {
        "id": owner_id,
        "name": "Owner Rep",
        "email": f"{owner_id}@test.local",
        "role": "owner",
        "company": "UMBC Owner",
    }
    saved_disk_paths = []

    try:
        execute_write(
            "INSERT INTO users (id, name, email, role, company, status, created_at) "
            "VALUES (:id, :name, :email, 'owner', :comp, 'active', :now)",
            {"id": owner_id, "name": "Owner Rep", "email": owner_user["email"], "comp": "UMBC Owner", "now": now_iso},
        )
        execute_write(
            "INSERT INTO projects (id, name, code, status, created_at) VALUES (:id, :name, :code, 'active', :now)",
            {"id": proj_id, "name": "Photo Test Project", "code": "PTP", "now": now_iso},
        )
        execute_write(
            "INSERT INTO sheets (id, project_id, sheet_number, name, file_path, created_at, updated_at) "
            "VALUES (:id, :pid, 'A-101', 'Ground Plan', '/uploads/sheet.pdf', :now, :now)",
            {"id": sheet_id, "pid": proj_id, "now": now_iso},
        )
        execute_write(
            "INSERT INTO pins (id, project_id, sheet_id, item_number, title, status, priority, x_pct, y_pct, created_at, updated_at) "
            "VALUES (:id, :pid, :sid, 101, 'Lighting Conduit Exposed', 'open', 'high', 50.0, 50.0, :now, :now)",
            {"id": pin_id, "pid": proj_id, "sid": sheet_id, "now": now_iso},
        )

        # Reject unsafe extension (.svg) and oversized photo
        with pytest.raises(HTTPException) as exc_svg:
            _run_sync(
                add_photo(
                    pin_id=pin_id,
                    photo=_make_photo("evil.svg", b"<svg></svg>", "image/svg+xml"),
                    url=None,
                    caption="Bad",
                    type="progress",
                    current_user=admin_user,
                )
            )
        assert exc_svg.value.status_code == 415

        with pytest.raises(HTTPException) as exc_big:
            _run_sync(
                add_photo(
                    pin_id=pin_id,
                    photo=_make_photo("huge.jpg", b"x" * (MAX_PHOTO_BYTES + 1)),
                    url=None,
                    caption="Too Big",
                    type="progress",
                    current_user=admin_user,
                )
            )
        assert exc_big.value.status_code == 413

        # Upload real photo with Supabase Storage mocked
        uploaded_buckets = []

        def _fake_upload(content, filename, content_type, bucket="pin-photos", label="photo"):
            uploaded_buckets.append(bucket)
            saved_disk_paths.append(Path(__file__).parent.parent / "uploads" / filename)
            return f"https://example.supabase.co/storage/v1/object/public/{bucket}/{filename}"

        monkeypatch.setattr("app.routers.pins.upload_to_supabase_storage", _fake_upload)

        photo_row = _run_sync(
            add_photo(
                pin_id=pin_id,
                photo=_make_photo("progress_wall.jpg", b"\xff\xd8\xff\xe0\x00\x10JFIF"),
                url=None,
                caption="Framing repaired",
                type="progress",
                current_user=admin_user,
            )
        )
        assert uploaded_buckets == ["pin-photos"]
        assert photo_row["url"].startswith("https://example.supabase.co/storage/v1/object/public/pin-photos/")
        assert photo_row["caption"] == "Framing repaired"
        assert photo_row["type"] == "progress"

        # Owner (has comment.create, NOT photo.create) can post discussion comments & view audit logs
        owner_comment = _run_sync(
            add_comment(
                pin_id=pin_id,
                body={"body": "Verified conduit strap installed cleanly."},
                current_user=owner_user,
            )
        )
        assert owner_comment["body"] == "Verified conduit strap installed cleanly."
        assert owner_comment["author_name"] == "Owner Rep"
        assert owner_comment["author_role"] == "owner"

        # Unassigned sub_contractor still blocked (403)
        with pytest.raises(HTTPException) as exc_sub_cmt:
            _run_sync(add_comment(pin_id=pin_id, body={"body": "hi"}, current_user=sub_user))
        assert exc_sub_cmt.value.status_code == 403

        logs = pin_audit_logs(pin_id=pin_id, current_user=owner_user)
        assert any(l["action"] == "PHOTO_UPLOADED" for l in logs)
        assert any(l["action"] == "COMMENT_ADDED" for l in logs)

        # Reload hydration: project pins & sheet pins both include photos, comments, and history
        proj_pins = get_pins_by_project(
            project_id=proj_id,
            status=None,
            discipline=None,
            priority=None,
            search=None,
            current_user=admin_user,
        )
        assert len(proj_pins) == 1
        hydrated = proj_pins[0]
        assert len(hydrated["photos"]) == 1
        assert hydrated["photos"][0]["id"] == photo_row["id"]
        assert len(hydrated["comments"]) == 1
        assert hydrated["comments"][0]["body"] == "Verified conduit strap installed cleanly."
        assert hydrated["comments"][0]["author_name"] == "Owner Rep"
        assert hydrated["comments"][0]["author_role"] == "owner"
        assert len(hydrated["history"]) >= 2

        sheet_pins = get_pins_by_sheet(sheet_id=sheet_id, current_user=admin_user)
        assert len(sheet_pins[0]["photos"]) == 1
        assert len(sheet_pins[0]["comments"]) == 1

        single = get_pin(pin_id=pin_id, current_user=admin_user)
        assert single["comments"][0]["author_role"] == "owner"

        # Feed endpoints also return persisted records
        p_photos = project_photos(project_id=proj_id, current_user=admin_user)
        assert len(p_photos) == 1
        assert p_photos[0]["caption"] == "Framing repaired"

        p_comments = project_comments(project_id=proj_id, current_user=admin_user)
        assert len(p_comments) == 1
        assert p_comments[0]["body"] == "Verified conduit strap installed cleanly."
    finally:
        for p in saved_disk_paths:
            if Path(p).exists():
                Path(p).unlink(missing_ok=True)
        execute_write("DELETE FROM audit_logs WHERE project_id=:pid", {"pid": proj_id})
        execute_write("DELETE FROM comments WHERE pin_id=:id", {"id": pin_id})
        execute_write("DELETE FROM pin_photos WHERE pin_id=:id", {"id": pin_id})
        execute_write("DELETE FROM pins WHERE id=:id", {"id": pin_id})
        execute_write("DELETE FROM sheets WHERE id=:id", {"id": sheet_id})
        execute_write("DELETE FROM projects WHERE id=:id", {"id": proj_id})
        execute_write("DELETE FROM users WHERE id=:id", {"id": owner_id})


def test_storage_skips_readonly_disk_on_vercel_when_remote_url_exists(monkeypatch):
    from app.services import storage as storage_svc
    from app.routers import pins as pins_router

    monkeypatch.setenv("VERCEL", "1")
    monkeypatch.setattr(
        pins_router,
        "upload_to_supabase_storage",
        lambda *a, **kw: "https://example.supabase.co/storage/v1/object/public/pin-photos/test.png",
    )

    def _raise_ro(*args, **kwargs):
        raise OSError(30, "Read-only file system", "/var/task/backend/uploads")

    monkeypatch.setattr(storage_svc, "get_writable_uploads_dir", _raise_ro)

    result_url = _run_sync(
        pins_router._save_upload(_make_photo("field.png", b"\x89PNG\r\n\x1a\nfake", "image/png"))
    )
    assert result_url.startswith("https://example.supabase.co/storage/v1/object/public/pin-photos/")
