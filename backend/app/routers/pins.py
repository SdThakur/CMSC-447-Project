"""
routers/pins.py — Full CRUD for punch-list pins (v1 API):
  GET  /api/sheets/:id/pins
  GET  /api/projects/:id/pins
  GET  /api/pins/:id
  POST /api/pins
  PUT  /api/pins/:id
  PATCH /api/pins/:id/status
  POST /api/pins/:id/assign
  DELETE /api/pins/:id
  POST /api/pins/:id/photos
  POST /api/pins/:id/comments
  GET  /api/projects/:id/comments
  GET  /api/projects/:id/photos
  GET  /api/pins/:id/audit-logs
"""
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, UploadFile, File, Form, Query

from ..auth import get_current_user, sanitize_avatar_url
from ..database import execute_query, execute_one, execute_write, add_audit_log, get_audit_logs, settings
from ..permissions import can_user_access_project, can_user_access_pin, has_permission, validate_status_transition
from ..services.cache import cache
from ..services.image_processor import process_field_photo
from ..services.storage import (
    delete_from_supabase_storage,
    get_writable_uploads_dir,
    persist_local_upload,
    upload_to_supabase_storage,
)
from ..sio import sio

router = APIRouter(tags=["pins"])

MAX_PHOTO_BYTES = 15 * 1024 * 1024
DISALLOWED_PHOTO_EXTENSIONS = {".svg", ".html", ".htm", ".js", ".exe", ".bat", ".sh"}

UPLOADS_DIR = get_writable_uploads_dir()


def _initials_from_company(company: str) -> str:
    parts = company.strip().split()
    parts = [p for p in parts if p]
    if len(parts) >= 2:
        return (parts[0][0] + parts[-1][0]).upper()
    if len(company.strip()) >= 2:
        return company.strip()[:2].upper()
    return company.strip().upper()


def _clean_assignee_name(val: Optional[str]) -> Optional[str]:
    txt = str(val or "").strip()
    if not txt or txt.lower() == "unassigned":
        return None
    return txt


def _normalize_photo_row(ph: dict) -> dict:
    item = dict(ph)
    if not item.get("thumbnail_url") and item.get("url"):
        item["thumbnail_url"] = item["url"]
    return item


def invalidate_project_photos_cache(project_id: Optional[str]) -> None:
    """Clear short-lived cached photo feed entries when a project's photos/pins change."""
    if project_id:
        cache.delete(f"project_photos:{project_id}")
    else:
        cache.flush_pattern("project_photos:*")


def _load_user_and_company_maps() -> tuple[dict, dict]:
    """Load id-indexed user and company lookup maps (15s TTL outside tests, safe avatars)."""
    import os

    testing = os.getenv("TESTING", "").lower() in ("1", "true", "yes")
    user_map = None if testing else cache.get("lookup:users")
    if not isinstance(user_map, dict):
        users = execute_query("SELECT id, name, role, avatar_url, company FROM users")
        user_map = {}
        for u in users:
            uid = u.get("id")
            if not uid:
                continue
            row = dict(u)
            row["avatar_url"] = sanitize_avatar_url(uid, row.get("avatar_url"))
            user_map[str(uid)] = row
        if not testing:
            cache.set("lookup:users", user_map, ttl=15)

    comp_map = None if testing else cache.get("lookup:companies")
    if not isinstance(comp_map, dict):
        companies = execute_query("SELECT id, name FROM companies")
        comp_map = {str(c["id"]): c.get("name") for c in companies if c.get("id")}
        if not testing:
            cache.set("lookup:companies", comp_map, ttl=15)

    return user_map, comp_map


def _enrich_pins_list(pins: list, include_details: bool = False) -> list:
    """Resolve user/company names and optionally attach photos, comments, and audit history onto pin dicts."""
    if not pins:
        return pins

    user_map, comp_map = _load_user_and_company_maps()

    photos_by_pin: dict[str, list] = {}
    comments_by_pin: dict[str, list] = {}
    history_by_pin: dict[str, list] = {}
    if include_details:
        pin_ids = {str(p["id"]) for p in pins if p.get("id")}
        project_ids = {str(p["project_id"]) for p in pins if p.get("project_id")}

        if len(pin_ids) == 1:
            only_pid = next(iter(pin_ids))
            raw_photos = execute_query("SELECT * FROM pin_photos WHERE pin_id=:pid ORDER BY created_at ASC", {"pid": only_pid})
            raw_comments = execute_query("SELECT * FROM comments WHERE pin_id=:pid ORDER BY created_at ASC", {"pid": only_pid})
            raw_logs = get_audit_logs(pin_id=only_pid)
        elif len(project_ids) == 1:
            only_proj = next(iter(project_ids))
            raw_photos = execute_query(
                "SELECT * FROM pin_photos WHERE pin_id IN (SELECT id FROM pins WHERE project_id=:pid) ORDER BY created_at ASC",
                {"pid": only_proj},
            )
            raw_comments = execute_query(
                "SELECT * FROM comments WHERE pin_id IN (SELECT id FROM pins WHERE project_id=:pid) ORDER BY created_at ASC",
                {"pid": only_proj},
            )
            raw_logs = get_audit_logs(project_id=only_proj)
        else:
            raw_photos = execute_query("SELECT * FROM pin_photos ORDER BY created_at ASC")
            raw_comments = execute_query("SELECT * FROM comments ORDER BY created_at ASC")
            raw_logs = get_audit_logs()

        for ph in raw_photos:
            pid = str(ph.get("pin_id") or "")
            if pid in pin_ids:
                photos_by_pin.setdefault(pid, []).append(_normalize_photo_row(ph))

        for cm in raw_comments:
            pid = str(cm.get("pin_id") or "")
            if pid in pin_ids:
                c_item = dict(cm)
                author = user_map.get(str(c_item.get("author_id") or ""))
                if author:
                    c_item.setdefault("author_name", author.get("name"))
                    if not c_item.get("author_name"):
                        c_item["author_name"] = author.get("name")
                    c_item["author_role"] = author.get("role") or "sub_contractor"
                    c_item["author_avatar"] = author.get("avatar_url")
                    c_item["author_company"] = author.get("company")
                comments_by_pin.setdefault(pid, []).append(c_item)

        for lg in raw_logs:
            pid = str(lg.get("pin_id") or "")
            if pid in pin_ids:
                history_by_pin.setdefault(pid, []).append(lg)

    enriched = []
    for raw in pins:
        p = dict(raw)

        creator = user_map.get(str(p.get("created_by_user_id") or ""))
        if creator and not p.get("created_by_name"):
            p["created_by_name"] = creator.get("name")

        assignee_uid = str(p.get("assigned_to_user_id") or "")
        assignee_user = user_map.get(assignee_uid)
        clean_existing_name = _clean_assignee_name(p.get("assigned_to_name"))
        if assignee_user and not clean_existing_name:
            p["assigned_to_name"] = assignee_user.get("name")
        else:
            p["assigned_to_name"] = clean_existing_name

        if not p.get("assigned_contractor_name") and p.get("assigned_contractor_id"):
            p["assigned_contractor_name"] = comp_map.get(str(p.get("assigned_contractor_id"))) or None
        if not p.get("assigned_subcontractor_name") and p.get("assigned_subcontractor_id"):
            p["assigned_subcontractor_name"] = comp_map.get(str(p.get("assigned_subcontractor_id"))) or None

        if not p.get("assigned_to_company"):
            p["assigned_to_company"] = (
                p.get("assigned_subcontractor_name")
                or (assignee_user or {}).get("company")
                or p.get("assigned_contractor_name")
                or ""
            )

        if not p.get("assigned_subcontractor_name") and p.get("assigned_to_company"):
            if p.get("assigned_to_company") != p.get("assigned_contractor_name"):
                p["assigned_subcontractor_name"] = p.get("assigned_to_company")

        if include_details:
            pid = str(p.get("id") or "")
            p["photos"] = photos_by_pin.get(pid, [])
            p["comments"] = comments_by_pin.get(pid, [])
            p["history"] = history_by_pin.get(pid, [])

        enriched.append(p)
    return enriched


def _resolve_assignment_fields(
    user_id: Optional[str],
    contractor_id: Optional[str],
    subcontractor_id: Optional[str],
    raw_assignee_name: Optional[str] = None,
    raw_company: Optional[str] = None,
    raw_contractor_name: Optional[str] = None,
    raw_subcontractor_name: Optional[str] = None,
) -> dict:
    """Resolve canonical ID and name columns from users and companies tables."""
    uid = str(user_id).strip() if user_id else None
    cid = str(contractor_id).strip() if contractor_id else None
    sid = str(subcontractor_id).strip() if subcontractor_id else None

    assignee_user = execute_one("SELECT id, name, company FROM users WHERE CAST(id AS TEXT)=:id", {"id": uid}) if uid else None
    sub_company = execute_one("SELECT id, name FROM companies WHERE CAST(id AS TEXT)=:id", {"id": sid}) if sid else None
    con_company = execute_one("SELECT id, name FROM companies WHERE CAST(id AS TEXT)=:id", {"id": cid}) if cid else None

    resolved_assignee_name = (assignee_user or {}).get("name") or _clean_assignee_name(raw_assignee_name)
    resolved_sub_name = (sub_company or {}).get("name") or _clean_assignee_name(raw_subcontractor_name)
    resolved_con_name = (con_company or {}).get("name") or _clean_assignee_name(raw_contractor_name)
    resolved_company = (
        resolved_sub_name
        or str(raw_company or "").strip()
        or ((assignee_user or {}).get("company") or "").strip()
        or resolved_con_name
        or ""
    )
    if not resolved_sub_name and resolved_company and resolved_company != resolved_con_name:
        resolved_sub_name = resolved_company

    return {
        "assigned_to_user_id": uid,
        "assigned_to_name": resolved_assignee_name,
        "assigned_contractor_id": cid,
        "assigned_contractor_name": resolved_con_name,
        "assigned_subcontractor_id": sid,
        "assigned_subcontractor_name": resolved_sub_name,
        "assigned_to_company": resolved_company,
    }


async def _save_upload_with_thumbnail(
    file: UploadFile,
    thumbnail_file: Optional[UploadFile] = None,
) -> tuple[str, Optional[str]]:
    ext = Path(file.filename or "photo.jpg").suffix.lower() or ".jpg"
    if ext in DISALLOWED_PHOTO_EXTENSIONS:
        raise HTTPException(415, f"Unsupported or unsafe photo extension: {ext}")
    content = await file.read()
    if not content:
        raise HTTPException(400, "Uploaded photo is empty.")
    if len(content) > MAX_PHOTO_BYTES:
        raise HTTPException(413, "Photo exceeds 15 MB maximum upload size.")

    client_thumb_bytes: Optional[bytes] = None
    if thumbnail_file is not None and hasattr(thumbnail_file, "read"):
        thumb_ext = Path(getattr(thumbnail_file, "filename", None) or "thumb.webp").suffix.lower() or ".webp"
        if thumb_ext not in DISALLOWED_PHOTO_EXTENSIONS:
            raw_thumb = await thumbnail_file.read()
            if raw_thumb and len(raw_thumb) <= MAX_PHOTO_BYTES:
                client_thumb_bytes = raw_thumb

    assets = process_field_photo(
        content,
        filename=file.filename or "photo.jpg",
        content_type=file.content_type,
        client_thumb_bytes=client_thumb_bytes,
    )

    stamp = int(datetime.now().timestamp() * 1000)
    base_token = uuid.uuid4().hex
    filename = f"{stamp}-{base_token}{assets.full_ext}"
    public_url = upload_to_supabase_storage(
        assets.full_bytes,
        filename,
        assets.full_content_type or "image/jpeg",
        bucket="pin-photos",
        label="photo",
    )
    persist_local_upload(assets.full_bytes, filename, public_url=public_url)
    full_url = public_url or f"/uploads/{filename}"

    thumb_url: Optional[str] = None
    if assets.thumb_bytes:
        thumb_filename = f"thumbs/{stamp}-{base_token}{assets.thumb_ext}"
        try:
            thumb_public = upload_to_supabase_storage(
                assets.thumb_bytes,
                thumb_filename,
                assets.thumb_content_type or "image/webp",
                bucket="pin-photos",
                label="photo thumbnail",
            )
            persist_local_upload(assets.thumb_bytes, thumb_filename, public_url=thumb_public)
            thumb_url = thumb_public or f"/uploads/{thumb_filename}"
        except Exception:
            delete_from_supabase_storage(full_url, default_bucket="pin-photos")
            raise

    return full_url, thumb_url


async def _save_upload(file: UploadFile) -> str:
    """Backwards-compatible helper returning only the primary uploaded URL."""
    full_url, _ = await _save_upload_with_thumbnail(file)
    return full_url


# ---------------------------------------------------------------------------
# GET pins by sheet
# ---------------------------------------------------------------------------

@router.get("/api/sheets/{sheet_id}/pins")
def get_pins_by_sheet(sheet_id: str, current_user: dict = Depends(get_current_user)):
    sheet = execute_one("SELECT * FROM sheets WHERE id=:id", {"id": sheet_id})
    if not sheet:
        raise HTTPException(404, "Sheet not found")
    if not can_user_access_project(current_user, sheet["project_id"]):
        raise HTTPException(403, "Forbidden")
    pins = execute_query("SELECT * FROM pins WHERE sheet_id=:sid ORDER BY item_number ASC", {"sid": sheet_id})
    if current_user.get("role") != "admin":
        pins = [p for p in pins if can_user_access_pin(current_user, p)]
    return _enrich_pins_list(pins, include_details=True)


# ---------------------------------------------------------------------------
# GET pins by project
# ---------------------------------------------------------------------------

@router.get("/api/projects/{project_id}/pins")
def get_pins_by_project(
    project_id: str,
    status: Optional[str] = Query(None),
    discipline: Optional[str] = Query(None),
    priority: Optional[str] = Query(None),
    search: Optional[str] = Query(None),
    include_details: bool = Query(True),
    current_user: dict = Depends(get_current_user),
):
    if not can_user_access_project(current_user, project_id):
        raise HTTPException(403, "Forbidden: You do not have permission to view punch items for this project.")
    pins = execute_query("SELECT * FROM pins WHERE project_id=:pid ORDER BY item_number ASC", {"pid": project_id})
    if current_user.get("role") != "admin":
        pins = [p for p in pins if can_user_access_pin(current_user, p)]
    want_details = include_details if isinstance(include_details, bool) else True
    pins = _enrich_pins_list(pins, include_details=want_details)
    if status:
        pins = [p for p in pins if p.get("status") == status]
    if discipline:
        pins = [p for p in pins if p.get("discipline") == discipline]
    if priority:
        pins = [p for p in pins if p.get("priority") == priority]
    if search:
        q = search.lower()
        pins = [p for p in pins if
                q in (p.get("title") or "").lower() or
                q in (p.get("description") or "").lower() or
                q in (p.get("room_location") or "").lower() or
                q in (p.get("assigned_to_name") or "").lower() or
                q in (p.get("assigned_subcontractor_name") or "").lower() or
                q in (p.get("assigned_contractor_name") or "").lower() or
                q in (p.get("assigned_to_company") or "").lower()]
    return pins


# ---------------------------------------------------------------------------
# GET single pin with photos/comments/history
# ---------------------------------------------------------------------------

@router.get("/api/pins/{pin_id}")
def get_pin(pin_id: str, current_user: dict = Depends(get_current_user)):
    pin = execute_one("SELECT * FROM pins WHERE id=:id", {"id": pin_id})
    if not pin:
        raise HTTPException(404, "Pin not found")
    if not can_user_access_pin(current_user, pin):
        raise HTTPException(403, "Forbidden: You do not have permission to view this punch item.")

    pin = _enrich_pins_list([pin])[0]
    raw_photos = execute_query("SELECT * FROM pin_photos WHERE pin_id=:pid ORDER BY created_at ASC", {"pid": pin_id})
    photos = [_normalize_photo_row(ph) for ph in raw_photos]
    comments = execute_query(
        """SELECT c.*, u.name as author_name, u.role as author_role, u.avatar_url as author_avatar, u.company as author_company
           FROM comments c LEFT JOIN users u ON CAST(u.id AS TEXT)=CAST(c.author_id AS TEXT)
           WHERE c.pin_id=:pid ORDER BY c.created_at ASC""",
        {"pid": pin_id},
    )
    history = get_audit_logs(pin_id=pin_id)
    return {**pin, "photos": photos, "comments": comments, "history": history}


# ---------------------------------------------------------------------------
# POST /api/pins — create
# ---------------------------------------------------------------------------

@router.post("/api/pins", status_code=201)
async def create_pin(body: dict, current_user: dict = Depends(get_current_user)):
    user = current_user
    if not has_permission(user, "pin.create"):
        raise HTTPException(403, "Forbidden: Your role cannot create punch list items.")

    project_id = body.get("project_id")
    if not can_user_access_project(user, project_id):
        raise HTTPException(403, "Forbidden: Cannot create punch item on unassigned project.")

    sheet_id = body.get("sheet_id")
    if not sheet_id:
        raise HTTPException(400, "sheet_id is required: please select a building and floor with an uploaded blueprint.")
    sheet = execute_one(
        "SELECT id, file_path, image_url, image_path FROM sheets WHERE CAST(id AS TEXT)=:sid AND CAST(project_id AS TEXT)=:pid",
        {"sid": str(sheet_id), "pid": str(project_id)},
    )
    if not sheet:
        raise HTTPException(400, "Selected building/floor does not have a valid blueprint sheet. Please upload a blueprint first.")
    if not (sheet.get("file_path") or sheet.get("image_url") or sheet.get("image_path")):
        raise HTTPException(400, "Blueprint file is missing for this sheet. Please upload a blueprint PDF or image first.")

    title = body.get("title")
    if not title:
        raise HTTPException(400, "title is required")

    max_num = execute_one("SELECT MAX(item_number) as mx FROM pins WHERE project_id=:pid", {"pid": project_id})
    item_number = (int(max_num.get("mx") or 100) if max_num else 100) + 1
    pin_id = f"pin-{uuid.uuid4().hex[:8]}"
    now = datetime.now(timezone.utc).isoformat()

    assigned_contractor_id = body.get("assigned_contractor_id") or body.get("contractor_company_id")
    assigned_subcontractor_id = body.get("assigned_subcontractor_id") or body.get("subcontractor_company_id")
    assigned_to_company = body.get("assigned_to_company") or body.get("company") or ""
    assigned_to_user_id = body.get("assigned_to_user_id") or body.get("user_id")

    if not assigned_contractor_id and user.get("role") == "general_contractor":
        assigned_contractor_id = user.get("company_id")

    resolved_assign = _resolve_assignment_fields(
        user_id=assigned_to_user_id,
        contractor_id=assigned_contractor_id,
        subcontractor_id=assigned_subcontractor_id,
        raw_assignee_name=body.get("assigned_to_name") or body.get("assignee"),
        raw_company=assigned_to_company,
        raw_contractor_name=body.get("assigned_contractor_name"),
        raw_subcontractor_name=body.get("assigned_subcontractor_name"),
    )
    company_name = resolved_assign["assigned_to_company"]

    stamp = body.get("stamp_initials") or (_initials_from_company(company_name) if company_name else body.get("discipline", "PL")[:2].upper())

    execute_write(
        """INSERT INTO pins (id,sheet_id,project_id,item_number,title,description,status,priority,
           discipline,x_pct,y_pct,grid_location,room_location,due_date,assigned_to_user_id,assigned_to_name,
           assigned_to_company,created_by_user_id,created_by_name,assigned_contractor_id,assigned_contractor_name,
           assigned_subcontractor_id,assigned_subcontractor_name,root_cause,stamp_initials,
           stamp_scale,created_at,updated_at)
           VALUES (:id,:sid,:pid,:num,:title,:desc,:status,:prio,:disc,:x,:y,:grid,:room,:due,:uid,:uname,
           :company,:created_by,:created_by_name,:cid,:cname,:scid,:scname,:root,:stamp,:scale,:now,:now)""",
        dict(id=pin_id, sid=sheet_id, pid=project_id, num=item_number, title=title,
             desc=body.get("description", ""), status=body.get("status", "open"),
             prio=body.get("priority", "medium"), disc=body.get("discipline", "architectural"),
             x=body.get("x_pct", 0.5), y=body.get("y_pct", 0.5),
             grid=body.get("grid_location") or body.get("gridLocation"),
             room=body.get("room_location") or body.get("room"), due=body.get("due_date") or body.get("dueDate"),
             uid=resolved_assign["assigned_to_user_id"], uname=resolved_assign["assigned_to_name"],
             company=company_name, created_by=user.get("id"), created_by_name=user.get("name"),
             cid=resolved_assign["assigned_contractor_id"], cname=resolved_assign["assigned_contractor_name"],
             scid=resolved_assign["assigned_subcontractor_id"], scname=resolved_assign["assigned_subcontractor_name"],
             root=body.get("root_cause"), stamp=stamp, scale=float(body.get("stamp_scale") or 1.0), now=now),
    )

    add_audit_log("CREATED", project_id=project_id, pin_id=pin_id,
                  user_id=user.get("id"), user_name=user.get("name"),
                  user_role=user.get("role"), user_company=user.get("company"),
                  new_value=f"PL-{item_number}: {title}",
                  details=f"Created in {body.get('room_location') or 'Field'}")

    # Inline photos
    photos = body.get("photos", [])
    for ph in photos:
        if not ph:
            continue
        ph_id = f"pht-{uuid.uuid4().hex[:8]}"
        if isinstance(ph, dict):
            ph_url = ph.get("url") or ph.get("src") or ""
            ph_thumb = ph.get("thumbnail_url") or ph_url
            ph_cap = ph.get("caption", "") or ""
            ph_type = ph.get("type", "issue") or "issue"
        else:
            ph_url = str(ph).strip()
            ph_thumb = ph_url
            ph_cap = ""
            ph_type = "issue"
        if not ph_url:
            continue
        execute_write(
            "INSERT INTO pin_photos (id,pin_id,url,thumbnail_url,type,caption,uploaded_by,uploaded_by_id,created_at) "
            "VALUES (:id,:pid,:url,:thumb,:type,:cap,:by,:byid,:now)",
            dict(
                id=ph_id,
                pid=pin_id,
                url=ph_url,
                thumb=ph_thumb,
                type=ph_type,
                cap=ph_cap,
                by=user.get("name"),
                byid=user.get("id"),
                now=now,
            ),
        )

    created = _enrich_pins_list([execute_one("SELECT * FROM pins WHERE id=:id", {"id": pin_id})])[0]
    if photos:
        invalidate_project_photos_cache(project_id)
    await sio.emit("pin:created", created, room=f"project:{project_id}")
    return created


# ---------------------------------------------------------------------------
# PATCH /api/pins/:id/status — status transition
# ---------------------------------------------------------------------------

@router.patch("/api/pins/{pin_id}/status")
async def update_pin_status(pin_id: str, body: dict, current_user: dict = Depends(get_current_user)):
    pin = execute_one("SELECT * FROM pins WHERE id=:id", {"id": pin_id})
    if not pin:
        raise HTTPException(404, "Pin not found")
    if not can_user_access_project(current_user, str(pin.get("project_id"))):
        raise HTTPException(403, "Forbidden: You do not have access to this project.")
    if not isinstance(body.get("status"), str) or not body["status"].strip():
        raise HTTPException(400, "status is required")
    check = validate_status_transition(current_user, pin, body.get("status", ""))
    if not check["valid"]:
        raise HTTPException(403, check["message"])

    old_status = pin["status"]
    execute_write("UPDATE pins SET status=:s, updated_at=:now WHERE id=:id",
                  {"s": body["status"], "now": datetime.now(timezone.utc).isoformat(), "id": pin_id})

    comment_text = body.get("comment", "")
    if comment_text and comment_text.strip():
        execute_write(
            "INSERT INTO comments (id,pin_id,author_id,body,parent_id,created_at) VALUES (:id,:pid,:aid,:body,NULL,:now)",
            dict(id=f"cmt-{uuid.uuid4().hex[:8]}", pid=pin_id, aid=current_user.get("id"),
                 body=comment_text.strip(), now=datetime.now(timezone.utc).isoformat()),
        )

    add_audit_log("STATUS_CHANGED", project_id=pin["project_id"], pin_id=pin_id,
                  user_id=current_user.get("id"), user_name=current_user.get("name"),
                  user_role=current_user.get("role"), user_company=current_user.get("company"),
                  old_value=old_status, new_value=body["status"],
                  details=comment_text or f"Status updated to {body['status']}")

    updated = _enrich_pins_list([execute_one("SELECT * FROM pins WHERE id=:id", {"id": pin_id})])[0]
    invalidate_project_photos_cache(pin.get("project_id"))
    await sio.emit("pin:updated", updated, room=f"project:{pin['project_id']}")
    return updated


# ---------------------------------------------------------------------------
# PUT /api/pins/:id — full update
# ---------------------------------------------------------------------------

@router.put("/api/pins/{pin_id}")
async def update_pin(pin_id: str, body: dict, current_user: dict = Depends(get_current_user)):
    pin = execute_one("SELECT * FROM pins WHERE id=:id", {"id": pin_id})
    if not pin:
        raise HTTPException(404, "Pin not found")
    if not (has_permission(current_user, "pin.update") or has_permission(current_user, "pin.update.assigned")):
        raise HTTPException(403, "Forbidden: Your role does not have permission to update punch items.")
    if not can_user_access_pin(current_user, pin):
        raise HTTPException(403, "Forbidden: You do not have permission to update this pin")

    new_status = body.get("status")
    if new_status and new_status != pin.get("status"):
        check = validate_status_transition(current_user, pin, new_status)
        if not check["valid"]:
            raise HTTPException(403, check["message"])
        add_audit_log("STATUS_CHANGED", project_id=pin["project_id"], pin_id=pin_id,
                      user_id=current_user.get("id"), user_name=current_user.get("name"),
                      user_role=current_user.get("role"), user_company=current_user.get("company"),
                      old_value=pin["status"], new_value=new_status,
                      details=f"Status changed to {new_status}")

    if "due_date" not in body and "dueDate" in body:
        body["due_date"] = body["dueDate"]
    if "grid_location" not in body and "gridLocation" in body:
        body["grid_location"] = body["gridLocation"]
    if "assigned_to_name" not in body and "assignee" in body:
        body["assigned_to_name"] = body["assignee"]

    if current_user.get("role") == "sub_contractor":
        allowed = ["status", "root_cause"]
    else:
        allowed = [
            "title", "description", "status", "priority", "discipline", "x_pct", "y_pct", "grid_location",
            "room_location", "due_date", "assigned_to_user_id", "assigned_to_name", "assigned_to_company",
            "assigned_contractor_id", "assigned_contractor_name",
            "assigned_subcontractor_id", "assigned_subcontractor_name",
            "root_cause", "stamp_initials", "stamp_scale",
        ]
        if any(k in body for k in (
            "assigned_to_user_id", "assigned_to_name", "assigned_to_company",
            "assigned_contractor_id", "assigned_contractor_name",
            "assigned_subcontractor_id", "assigned_subcontractor_name",
        )):
            resolved_assign = _resolve_assignment_fields(
                user_id=body["assigned_to_user_id"] if "assigned_to_user_id" in body else pin.get("assigned_to_user_id"),
                contractor_id=body["assigned_contractor_id"] if "assigned_contractor_id" in body else pin.get("assigned_contractor_id"),
                subcontractor_id=body["assigned_subcontractor_id"] if "assigned_subcontractor_id" in body else pin.get("assigned_subcontractor_id"),
                raw_assignee_name=body.get("assigned_to_name") if "assigned_to_name" in body else pin.get("assigned_to_name"),
                raw_company=body.get("assigned_to_company") if "assigned_to_company" in body else pin.get("assigned_to_company"),
                raw_contractor_name=body.get("assigned_contractor_name") if "assigned_contractor_name" in body else pin.get("assigned_contractor_name"),
                raw_subcontractor_name=body.get("assigned_subcontractor_name") if "assigned_subcontractor_name" in body else pin.get("assigned_subcontractor_name"),
            )
            body.update(resolved_assign)

    assigned_to_company = body.get("assigned_to_company")
    if not body.get("stamp_initials") and assigned_to_company:
        body["stamp_initials"] = _initials_from_company(assigned_to_company)

    now = datetime.now(timezone.utc).isoformat()
    sets = ", ".join(f"{k}=:{k}" for k in allowed if k in body)
    sets += ", updated_at=:now"
    execute_write(f"UPDATE pins SET {sets} WHERE id=:pin_id",
                  {**{k: body[k] for k in allowed if k in body}, "now": now, "pin_id": pin_id})

    updated = _enrich_pins_list([execute_one("SELECT * FROM pins WHERE id=:id", {"id": pin_id})])[0]
    invalidate_project_photos_cache(pin.get("project_id"))
    await sio.emit("pin:updated", updated, room=f"project:{pin['project_id']}")
    return updated


# ---------------------------------------------------------------------------
# POST /api/pins/:id/assign
# ---------------------------------------------------------------------------

@router.post("/api/pins/{pin_id}/assign")
async def assign_pin(pin_id: str, body: dict, current_user: dict = Depends(get_current_user)):
    pin = execute_one("SELECT * FROM pins WHERE id=:id", {"id": pin_id})
    if not pin:
        raise HTTPException(404, "Pin not found")
    if not can_user_access_project(current_user, str(pin.get("project_id"))):
        raise HTTPException(403, "Forbidden: You do not have access to this project.")
    if not has_permission(current_user, "pin.assign"):
        raise HTTPException(403, "Forbidden: Subcontractors cannot delegate or reassign punch items.")

    contractor_company_id = body.get("contractor_company_id") if "contractor_company_id" in body else body.get("assigned_contractor_id")
    subcontractor_company_id = body.get("subcontractor_company_id") if "subcontractor_company_id" in body else body.get("assigned_subcontractor_id")
    has_user_key = ("user_id" in body) or ("assigned_to_user_id" in body)
    req_user_id = body.get("user_id") if "user_id" in body else body.get("assigned_to_user_id")

    if current_user.get("role") == "general_contractor":
        if contractor_company_id and contractor_company_id != current_user.get("company_id"):
            raise HTTPException(403, "Forbidden: Contractor cannot reassign work to another contractor.")
        if subcontractor_company_id:
            sub = execute_one("SELECT * FROM companies WHERE id=:id", {"id": subcontractor_company_id})
            if not sub or sub.get("parent_contractor_id") != current_user.get("company_id"):
                raise HTTPException(403, "Forbidden: You can only assign subcontractors under your organization.")

    if current_user.get("role") == "admin":
        has_con_key = ("contractor_company_id" in body) or ("assigned_contractor_id" in body)
        target_cid = contractor_company_id if has_con_key else pin.get("assigned_contractor_id")
    else:
        target_cid = current_user.get("company_id")

    has_sub_key = ("subcontractor_company_id" in body) or ("assigned_subcontractor_id" in body)
    target_sid = subcontractor_company_id if has_sub_key else pin.get("assigned_subcontractor_id")

    # Clear stale foreman user if reassigning to a different company without specifying user_id
    if has_user_key:
        target_uid = req_user_id or None
        raw_assignee_name = body.get("assigned_to_name") or body.get("assignee")
    elif has_sub_key and target_sid != pin.get("assigned_subcontractor_id"):
        target_uid = None
        raw_assignee_name = body.get("assigned_to_name") or body.get("assignee")
    else:
        target_uid = pin.get("assigned_to_user_id")
        raw_assignee_name = body.get("assigned_to_name") or body.get("assignee") or pin.get("assigned_to_name")

    raw_company = body.get("assigned_to_company") if "assigned_to_company" in body else (
        "" if has_sub_key else pin.get("assigned_to_company")
    )

    resolved_assign = _resolve_assignment_fields(
        user_id=target_uid,
        contractor_id=target_cid,
        subcontractor_id=target_sid,
        raw_assignee_name=raw_assignee_name,
        raw_company=raw_company,
        raw_contractor_name=body.get("assigned_contractor_name") if has_sub_key or "assigned_contractor_name" in body else pin.get("assigned_contractor_name"),
        raw_subcontractor_name=body.get("assigned_subcontractor_name"),
    )
    company_name = resolved_assign["assigned_to_company"]
    stamp = body.get("stamp_initials") or (_initials_from_company(company_name) if company_name else pin.get("stamp_initials"))

    execute_write(
        """UPDATE pins SET assigned_contractor_id=:cid, assigned_contractor_name=:cname,
           assigned_subcontractor_id=:sid, assigned_subcontractor_name=:scname,
           assigned_to_user_id=:uid, assigned_to_name=:uname, assigned_to_company=:company,
           stamp_initials=:stamp, updated_at=:now WHERE id=:pid""",
        dict(
            cid=resolved_assign["assigned_contractor_id"],
            cname=resolved_assign["assigned_contractor_name"],
            sid=resolved_assign["assigned_subcontractor_id"],
            scname=resolved_assign["assigned_subcontractor_name"],
            uid=resolved_assign["assigned_to_user_id"],
            uname=resolved_assign["assigned_to_name"],
            company=company_name,
            stamp=stamp,
            now=datetime.now(timezone.utc).isoformat(),
            pid=pin_id,
        ),
    )
    assignee_summary = resolved_assign["assigned_to_name"] or company_name or "Unassigned"
    add_audit_log(
        "ASSIGNED",
        project_id=pin["project_id"],
        pin_id=pin_id,
        user_id=current_user.get("id"),
        user_name=current_user.get("name"),
        user_role=current_user.get("role"),
        user_company=current_user.get("company"),
        old_value=pin.get("assigned_to_name") or pin.get("assigned_to_company") or "Unassigned",
        new_value=assignee_summary,
        details=f"Punch item #{pin.get('item_number') or pin_id} assigned to {assignee_summary}",
    )
    updated = _enrich_pins_list([execute_one("SELECT * FROM pins WHERE id=:id", {"id": pin_id})])[0]
    invalidate_project_photos_cache(pin.get("project_id"))
    await sio.emit("pin:updated", updated, room=f"project:{pin['project_id']}")
    return updated


# ---------------------------------------------------------------------------
# DELETE /api/pins/:id
# ---------------------------------------------------------------------------

@router.delete("/api/pins/{pin_id}")
async def delete_pin(pin_id: str, current_user: dict = Depends(get_current_user)):
    pin = execute_one("SELECT * FROM pins WHERE id=:id", {"id": pin_id})
    if not pin:
        raise HTTPException(404, "Pin not found")
    if not can_user_access_project(current_user, str(pin.get("project_id"))):
        raise HTTPException(403, "Forbidden: You do not have access to this project.")
    if not has_permission(current_user, "pin.delete"):
        raise HTTPException(403, "Forbidden: Your role does not have permission to delete punch items.")
    existing_photos = execute_query("SELECT url, thumbnail_url FROM pin_photos WHERE pin_id=:id", {"id": pin_id})
    execute_write("DELETE FROM pins WHERE id=:id", {"id": pin_id})
    invalidate_project_photos_cache(pin.get("project_id"))
    for ph in existing_photos:
        delete_from_supabase_storage(ph.get("url"), default_bucket="pin-photos")
        if ph.get("thumbnail_url") and ph.get("thumbnail_url") != ph.get("url"):
            delete_from_supabase_storage(ph.get("thumbnail_url"), default_bucket="pin-photos")
    add_audit_log("DELETED", project_id=pin["project_id"], pin_id=pin_id,
                  user_id=current_user.get("id"), user_name=current_user.get("name"),
                  user_role=current_user.get("role"), user_company=current_user.get("company"),
                  old_value=pin.get("title"), details=f"Punch item removed by {current_user.get('name', 'Admin')}")
    await sio.emit("pin:deleted", {"id": pin_id, "sheet_id": pin.get("sheet_id")},
                   room=f"project:{pin['project_id']}")
    return {"message": "Pin deleted successfully"}


# ---------------------------------------------------------------------------
# POST /api/pins/:id/photos
# ---------------------------------------------------------------------------

@router.post("/api/pins/{pin_id}/photos", status_code=201)
async def add_photo(
    pin_id: str,
    photo: Optional[UploadFile] = File(None),
    file: Optional[UploadFile] = File(None),
    thumbnail: Optional[UploadFile] = File(None),
    url: Optional[str] = Form(None),
    caption: str = Form(""),
    type: str = Form("issue"),
    current_user: dict = Depends(get_current_user),
):
    pin = execute_one("SELECT * FROM pins WHERE id=:id", {"id": pin_id})
    if not pin:
        raise HTTPException(404, "Pin not found")
    if not has_permission(current_user, "photo.create"):
        raise HTTPException(403, "Forbidden: Your role cannot upload inspection photos.")
    if not can_user_access_pin(current_user, pin):
        raise HTTPException(403, "Forbidden")

    uploaded_file = (
        (photo if (photo is not None and hasattr(photo, "read")) else None)
        or (file if (file is not None and hasattr(file, "read")) else None)
    )
    photo_url = url if isinstance(url, str) else None
    thumb_url: Optional[str] = photo_url
    uploaded_new_objects = False
    if uploaded_file is not None:
        valid_thumb = thumbnail if (thumbnail is not None and hasattr(thumbnail, "read")) else None
        photo_url, thumb_url = await _save_upload_with_thumbnail(uploaded_file, thumbnail_file=valid_thumb)
        uploaded_new_objects = True
    if not photo_url:
        raise HTTPException(400, "No photo file or URL provided")

    final_thumb_url = thumb_url or photo_url
    photo_id = f"pht-{uuid.uuid4().hex[:8]}"
    now = datetime.now(timezone.utc).isoformat()
    try:
        execute_write(
            "INSERT INTO pin_photos (id,pin_id,url,thumbnail_url,type,caption,uploaded_by,uploaded_by_id,created_at) "
            "VALUES (:id,:pid,:url,:thumb,:type,:cap,:by,:byid,:now)",
            dict(
                id=photo_id,
                pid=pin_id,
                url=photo_url,
                thumb=final_thumb_url,
                type=type,
                cap=caption,
                by=current_user.get("name", "Field Inspector"),
                byid=current_user.get("id"),
                now=now,
            ),
        )
    except Exception:
        if uploaded_new_objects:
            delete_from_supabase_storage(photo_url, default_bucket="pin-photos")
            if final_thumb_url and final_thumb_url != photo_url:
                delete_from_supabase_storage(final_thumb_url, default_bucket="pin-photos")
        raise

    add_audit_log("PHOTO_UPLOADED", project_id=pin["project_id"], pin_id=pin_id,
                  user_id=current_user.get("id"), user_name=current_user.get("name"),
                  user_role=current_user.get("role"), user_company=current_user.get("company"),
                  new_value=type, details=caption or f"Photo attached: {type}")

    invalidate_project_photos_cache(pin.get("project_id"))
    ph = _normalize_photo_row(execute_one("SELECT * FROM pin_photos WHERE id=:id", {"id": photo_id}))
    await sio.emit("photo:added", {"pinId": pin_id, "photo": ph}, room=f"project:{pin['project_id']}")
    return ph


# ---------------------------------------------------------------------------
# POST /api/pins/:id/comments
# ---------------------------------------------------------------------------

@router.post("/api/pins/{pin_id}/comments", status_code=201)
async def add_comment(pin_id: str, body: dict, current_user: dict = Depends(get_current_user)):
    pin = execute_one("SELECT * FROM pins WHERE id=:id", {"id": pin_id})
    if not pin:
        raise HTTPException(404, "Pin not found")
    if not has_permission(current_user, "comment.create"):
        raise HTTPException(403, "Forbidden: Your role cannot post discussion comments.")
    if not can_user_access_pin(current_user, pin):
        raise HTTPException(403, "Forbidden")

    text = body.get("body", "")
    if not text or not text.strip():
        raise HTTPException(400, "Comment body cannot be empty")

    comment_id = f"cmt-{uuid.uuid4().hex[:8]}"
    now = datetime.now(timezone.utc).isoformat()
    execute_write(
        "INSERT INTO comments (id,pin_id,author_id,body,parent_id,created_at) VALUES (:id,:pid,:aid,:body,:parent,:now)",
        dict(id=comment_id, pid=pin_id, aid=current_user.get("id"), body=text.strip(),
             parent=body.get("parent_id"), now=now),
    )
    add_audit_log("COMMENT_ADDED", project_id=pin["project_id"], pin_id=pin_id,
                  user_id=current_user.get("id"), user_name=current_user.get("name"),
                  user_role=current_user.get("role"), user_company=current_user.get("company"),
                  details=text.strip()[:60])

    invalidate_project_photos_cache(pin.get("project_id"))
    comment = execute_one(
        """SELECT c.*, u.name as author_name, u.role as author_role, u.avatar_url as author_avatar, u.company as author_company
           FROM comments c LEFT JOIN users u ON CAST(u.id AS TEXT)=CAST(c.author_id AS TEXT) WHERE c.id=:id""",
        {"id": comment_id},
    )
    if comment and not comment.get("author_name"):
        comment["author_name"] = current_user.get("name") or "Field User"
        comment["author_role"] = current_user.get("role") or "sub_contractor"
    await sio.emit("comment:added", {"pinId": pin_id, "projectId": pin.get("project_id"), "comment": comment},
                   room=f"project:{pin['project_id']}")
    return comment


# ---------------------------------------------------------------------------
# GET /api/projects/:id/comments  (field report feed)
# ---------------------------------------------------------------------------

@router.get("/api/projects/{project_id}/comments")
def project_comments(project_id: str, current_user: dict = Depends(get_current_user)):
    if not can_user_access_project(current_user, project_id):
        raise HTTPException(403, "Forbidden")

    pins = execute_query("SELECT * FROM pins WHERE project_id=:pid", {"pid": project_id})
    pin_ids = {p["id"] for p in pins}
    pin_map = {p["id"]: p for p in pins}
    sheets = execute_query("SELECT * FROM sheets WHERE project_id=:pid", {"pid": project_id})
    sheet_map = {s["id"]: s for s in sheets}
    users = execute_query("SELECT * FROM users")
    user_map = {u["id"]: u for u in users}
    photos_all = execute_query("SELECT * FROM pin_photos WHERE pin_id IN (SELECT id FROM pins WHERE project_id=:pid)", {"pid": project_id})
    photo_map: dict = {}
    for ph in photos_all:
        photo_map.setdefault(ph["pin_id"], []).append(_normalize_photo_row(ph))

    comments = execute_query(
        "SELECT * FROM comments WHERE pin_id IN (SELECT id FROM pins WHERE project_id=:pid) ORDER BY created_at DESC",
        {"pid": project_id},
    )
    result = []
    for c in comments:
        if c["pin_id"] not in pin_ids:
            continue
        pin = pin_map.get(c["pin_id"], {})
        sheet = sheet_map.get(pin.get("sheet_id", ""), {})
        author = user_map.get(c.get("author_id", ""), {})
        result.append({
            "id": c["id"], "pin_id": c["pin_id"], "body": c["body"], "created_at": c["created_at"],
            "author_id": c.get("author_id"), "author_name": author.get("name") or c.get("author_name") or "Field Inspector",
            "author_avatar": author.get("avatar_url"), "author_role": author.get("role", "sub_contractor"),
            "author_company": author.get("company") or pin.get("assigned_to_company") or "Trade Partner",
            "pin_title": pin.get("title") or f"Issue #{pin.get('item_number','')}",
            "pin_item_number": pin.get("item_number"), "pin_status": pin.get("status", "open"),
            "pin_priority": pin.get("priority", "medium"), "pin_discipline": pin.get("discipline", "architectural"),
            "location": pin.get("room_location") or sheet.get("name") or "Site Location",
            "sheet_id": pin.get("sheet_id"), "sheet_number": sheet.get("sheet_number"), "sheet_name": sheet.get("name"),
            "photos": photo_map.get(c["pin_id"], []),
        })
    return result


# ---------------------------------------------------------------------------
# GET /api/projects/:id/photos
# ---------------------------------------------------------------------------

@router.get("/api/projects/{project_id}/photos")
def project_photos(
    project_id: str,
    limit: Optional[int] = Query(None, ge=1, le=500),
    offset: int = Query(0, ge=0),
    current_user: dict = Depends(get_current_user),
):
    if not can_user_access_project(current_user, project_id):
        raise HTTPException(403, "Forbidden")

    import os

    testing = os.getenv("TESTING", "").lower() in ("1", "true", "yes")
    resolved_limit = limit if (isinstance(limit, int) and not isinstance(limit, bool)) else None
    resolved_offset = offset if (isinstance(offset, int) and not isinstance(offset, bool)) else 0
    use_cache = not testing and resolved_limit is None and resolved_offset == 0
    cache_key = f"project_photos:{project_id}"
    if use_cache:
        cached = cache.get(cache_key)
        if isinstance(cached, list):
            return cached

    sql = """
        SELECT
            ph.id,
            ph.pin_id,
            ph.url,
            ph.thumbnail_url,
            ph.type,
            ph.caption,
            ph.uploaded_by,
            ph.created_at,
            p.title AS pin_title,
            p.item_number AS pin_item_number,
            p.status AS pin_status,
            p.description AS pin_description,
            p.room_location AS pin_room_location,
            p.sheet_id AS sheet_id,
            s.sheet_number AS sheet_number,
            s.name AS sheet_name,
            (
                SELECT c.body
                FROM comments c
                WHERE c.pin_id = ph.pin_id
                ORDER BY c.created_at DESC
                LIMIT 1
            ) AS latest_comment
        FROM pin_photos ph
        INNER JOIN pins p ON p.id = ph.pin_id
        LEFT JOIN sheets s ON s.id = p.sheet_id
        WHERE p.project_id = :pid
        ORDER BY ph.created_at DESC
    """
    params: dict = {"pid": project_id}
    if resolved_limit is not None:
        sql += " LIMIT :limit OFFSET :offset"
        params["limit"] = resolved_limit
        params["offset"] = resolved_offset
    elif resolved_offset > 0:
        sql += " LIMIT -1 OFFSET :offset" if not settings.use_postgres else " OFFSET :offset"
        params["offset"] = resolved_offset

    rows = execute_query(sql, params)
    result = []
    for ph in rows:
        latest_comment = ph.get("latest_comment")
        caption = ph.get("caption") or latest_comment or ph.get("pin_title")
        comment_body = latest_comment or ph.get("caption") or ph.get("pin_description") or ""
        result.append({
            "id": ph["id"],
            "url": ph["url"],
            "thumbnail_url": ph.get("thumbnail_url") or ph["url"],
            "caption": caption,
            "comment_body": comment_body,
            "uploaded_by": ph.get("uploaded_by") or "Field Inspector",
            "created_at": ph["created_at"],
            "type": ph.get("type") or "issue",
            "pin_id": ph["pin_id"],
            "pin_title": ph.get("pin_title"),
            "pin_item_number": ph.get("pin_item_number"),
            "pin_status": ph.get("pin_status"),
            "location": ph.get("pin_room_location") or ph.get("sheet_name") or "Site Location",
            "sheet_id": ph.get("sheet_id"),
            "sheet_number": ph.get("sheet_number"),
            "sheet_name": ph.get("sheet_name"),
        })

    if use_cache:
        cache.set(cache_key, result, ttl=30)
    return result


# ---------------------------------------------------------------------------
# GET /api/pins/:id/audit-logs
# ---------------------------------------------------------------------------

@router.get("/api/pins/{pin_id}/audit-logs")
def pin_audit_logs(pin_id: str, current_user: dict = Depends(get_current_user)):
    pin = execute_one("SELECT * FROM pins WHERE id=:id", {"id": pin_id})
    if not pin:
        raise HTTPException(404, "Pin not found")
    if not has_permission(current_user, "pin.view"):
        raise HTTPException(403, "Forbidden: Your role cannot view punch item audit logs.")
    if not can_user_access_pin(current_user, pin):
        raise HTTPException(403, "Forbidden")
    return get_audit_logs(project_id=pin["project_id"], pin_id=pin_id)
