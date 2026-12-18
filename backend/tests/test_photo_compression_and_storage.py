import inspect
import io
import uuid
from datetime import datetime, timezone
from pathlib import Path

import pytest
from fastapi import UploadFile
from PIL import Image
from starlette.datastructures import Headers

from app.database import execute_write
from app.routers.pins import add_photo, delete_pin, get_pin, project_photos
from app.services import storage as storage_svc
from app.services.image_processor import process_field_photo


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


def _make_upload(filename: str, content: bytes, content_type: str) -> UploadFile:
    return _SyncUploadFile(
        filename=filename,
        file=io.BytesIO(content),
        headers=Headers({"content-type": content_type}),
    )


def _make_jpeg_bytes(width: int, height: int, *, orientation: int | None = None) -> bytes:
    img = Image.new("RGB", (width, height), color=(180, 95, 25))
    buf = io.BytesIO()
    if orientation is not None:
        exif = Image.Exif()
        exif[274] = orientation  # Orientation tag (6 = 90deg CW)
        img.save(buf, format="JPEG", quality=92, exif=exif)
    else:
        img.save(buf, format="JPEG", quality=92)
    return buf.getvalue()


def test_pillow_safety_net_exif_transpose_webp_and_pdf_bypass():
    # Rotated portrait photo stored as 2400x1200 with EXIF Orientation=6 (90 CW -> should become 960x1920 upright)
    exif_raw = _make_jpeg_bytes(2400, 1200, orientation=6)
    res = process_field_photo(exif_raw, filename="portrait.jpg", content_type="image/jpeg")
    assert res.full_ext == ".webp"
    assert res.full_content_type == "image/webp"
    assert res.thumb_bytes is not None
    assert res.thumb_ext == ".webp"
    assert res.was_recompressed is True

    with Image.open(io.BytesIO(res.full_bytes)) as full_img:
        assert full_img.size == (960, 1920)
    with Image.open(io.BytesIO(res.thumb_bytes)) as thumb_img:
        assert max(thumb_img.size) == 320
        assert thumb_img.height > thumb_img.width

    # Already compressed client WebP <= 1920px passes through without double re-encoding
    passthrough = process_field_photo(
        res.full_bytes,
        filename="client.webp",
        content_type="image/webp",
        client_thumb_bytes=res.thumb_bytes,
    )
    assert passthrough.was_recompressed is False
    assert passthrough.full_bytes == res.full_bytes
    assert passthrough.thumb_bytes == res.thumb_bytes

    # PDF blueprint bypasses image compression untouched
    pdf_bytes = b"%PDF-1.4\n1 0 obj\n<<>>\nendobj"
    pdf_res = process_field_photo(pdf_bytes, filename="A-101.pdf", content_type="application/pdf")
    assert pdf_res.full_bytes == pdf_bytes
    assert pdf_res.full_ext == ".pdf"
    assert pdf_res.thumb_bytes is None


def test_add_photo_saves_two_tiers_rolls_back_orphans_and_cleans_on_pin_delete(admin_user, monkeypatch):
    monkeypatch.setattr("app.routers.pins.sio.emit", _noop_emit)
    now_iso = datetime.now(timezone.utc).isoformat()
    proj_id = f"proj-c-{uuid.uuid4().hex[:8]}"
    sheet_id = f"sht-c-{uuid.uuid4().hex[:8]}"
    pin_id = f"pin-c-{uuid.uuid4().hex[:8]}"
    uploaded = []
    deleted = []
    local_files = []

    def _fake_upload(content, filename, content_type, bucket="pin-photos", label="photo"):
        uploaded.append((filename, content_type, len(content)))
        local_files.append(filename)
        return f"https://cdn.example/{bucket}/{filename}"

    def _fake_delete(url, default_bucket="pin-photos"):
        deleted.append(url)

    monkeypatch.setattr("app.routers.pins.upload_to_supabase_storage", _fake_upload)
    monkeypatch.setattr("app.routers.pins.delete_from_supabase_storage", _fake_delete)

    try:
        execute_write(
            "INSERT INTO projects (id, name, code, status, created_at) VALUES (:id, 'T', 'T', 'active', :now)",
            {"id": proj_id, "now": now_iso},
        )
        execute_write(
            "INSERT INTO sheets (id, project_id, sheet_number, name, created_at, updated_at) VALUES (:id, :pid, 'A-1', 'S', :now, :now)",
            {"id": sheet_id, "pid": proj_id, "now": now_iso},
        )
        execute_write(
            "INSERT INTO pins (id, project_id, sheet_id, item_number, title, status, priority, x_pct, y_pct, created_at, updated_at) "
            "VALUES (:id, :pid, :sid, 901, 'Two-Tier Photo Pin', 'open', 'medium', 20.0, 20.0, :now, :now)",
            {"id": pin_id, "pid": proj_id, "sid": sheet_id, "now": now_iso},
        )

        # Direct API upload of uncompressed 2400x1600 JPEG generates full + 320px thumb automatically
        raw_jpeg = _make_jpeg_bytes(2400, 1600)
        row = _run_sync(
            add_photo(
                pin_id=pin_id,
                photo=_make_upload("site_cam.jpg", raw_jpeg, "image/jpeg"),
                url=None,
                caption="Ceiling deck",
                type="progress",
                current_user=admin_user,
            )
        )
        assert len(uploaded) == 2
        assert row["url"].startswith("https://cdn.example/pin-photos/")
        assert row["thumbnail_url"].startswith("https://cdn.example/pin-photos/thumbs/")

        feed = project_photos(project_id=proj_id, current_user=admin_user)
        assert len(feed) == 1
        assert feed[0]["url"] == row["url"]
        assert feed[0]["thumbnail_url"] == row["thumbnail_url"]

        pin_detail = get_pin(pin_id=pin_id, current_user=admin_user)
        assert pin_detail["photos"][0]["thumbnail_url"] == row["thumbnail_url"]

        # Simulate DB failure on insert: both uploaded objects must be rolled back from bucket
        uploaded.clear()
        deleted.clear()
        orig_write = __import__("app.routers.pins", fromlist=["execute_write"]).execute_write

        def _failing_insert(sql, params=None):
            if "INSERT INTO pin_photos" in sql:
                raise RuntimeError("Simulated DB outage")
            return orig_write(sql, params)

        monkeypatch.setattr("app.routers.pins.execute_write", _failing_insert)
        with pytest.raises(RuntimeError, match="Simulated DB outage"):
            _run_sync(
                add_photo(
                    pin_id=pin_id,
                    photo=_make_upload("rollback.jpg", raw_jpeg, "image/jpeg"),
                    url=None,
                    caption="Should rollback",
                    type="issue",
                    current_user=admin_user,
                )
            )
        assert len(deleted) == 2

        # Restore execute_write and delete pin -> cleans up persisted photo URLs from bucket
        monkeypatch.setattr("app.routers.pins.execute_write", orig_write)
        deleted.clear()
        _run_sync(delete_pin(pin_id=pin_id, current_user=admin_user))
        assert set(deleted) == {row["url"], row["thumbnail_url"]}
    finally:
        for fn in local_files:
            p = Path(__file__).parent.parent / "uploads" / fn
            if p.exists():
                p.unlink(missing_ok=True)
        # A project with sheets or pins can't be deleted (RESTRICT), so remove them first.
        execute_write("DELETE FROM pins WHERE project_id=:id", {"id": proj_id})
        execute_write("DELETE FROM sheets WHERE project_id=:id", {"id": proj_id})
        execute_write("DELETE FROM projects WHERE id=:id", {"id": proj_id})


def test_s3_compatible_storage_driver_signs_put_and_delete(monkeypatch):
    monkeypatch.setattr(storage_svc.cfg, "STORAGE_PROVIDER", "s3")
    monkeypatch.setattr(storage_svc.cfg, "S3_ENDPOINT_URL", "https://acct123.r2.cloudflarestorage.com")
    monkeypatch.setattr(storage_svc.cfg, "S3_REGION", "auto")
    monkeypatch.setattr(storage_svc.cfg, "S3_BUCKET_NAME", "punchlist-media")
    monkeypatch.setattr(storage_svc.cfg, "S3_ACCESS_KEY", "test-access-key")
    monkeypatch.setattr(storage_svc.cfg, "S3_SECRET_KEY", "test-secret-key")
    monkeypatch.setattr(storage_svc.cfg, "S3_PUBLIC_BASE_URL", "https://media.example.com")
    monkeypatch.setattr(storage_svc.cfg, "S3_FORCE_PATH_STYLE", True)

    captured_requests = []

    class _FakeResp:
        status = 200

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

    def _fake_urlopen(req, timeout=15):
        captured_requests.append((req.get_method(), req.full_url, dict(req.header_items()), req.data))
        return _FakeResp()

    monkeypatch.setattr(storage_svc.urllib.request, "urlopen", _fake_urlopen)

    url = storage_svc.upload_to_supabase_storage(
        b"webp-data", "1796-photo.webp", "image/webp", bucket="pin-photos", label="photo"
    )
    assert url == "https://media.example.com/pin-photos/1796-photo.webp"
    assert captured_requests[0][0] == "PUT"
    assert captured_requests[0][1] == "https://acct123.r2.cloudflarestorage.com/punchlist-media/pin-photos/1796-photo.webp"
    put_headers = {k.lower(): v for k, v in captured_requests[0][2].items()}
    assert put_headers["authorization"].startswith("AWS4-HMAC-SHA256 Credential=test-access-key/")
    assert "x-amz-content-sha256" in put_headers

    storage_svc.delete_from_supabase_storage(url, default_bucket="pin-photos")
    assert captured_requests[1][0] == "DELETE"
    assert captured_requests[1][1] == "https://acct123.r2.cloudflarestorage.com/punchlist-media/pin-photos/1796-photo.webp"
