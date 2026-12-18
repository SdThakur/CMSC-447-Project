"""routers/sync.py — Offline batch sync endpoint: POST /api/sync/batch

Replays pins created while offline. Each mutation gets the same checks as
POST /api/pins: the caller needs `pin.create`, access to the project, and a sheet
that belongs to that project. Replays are idempotent: a pin id that already exists
is reported as synced and left unchanged.
"""
import logging
import uuid
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException

from ..auth import get_current_user
from ..database import execute_one, execute_write
from ..permissions import can_user_access_project, has_permission

router = APIRouter(prefix="/api/sync", tags=["sync"])
logger = logging.getLogger(__name__)

MAX_MUTATIONS = 200
_VALID_PRIORITY = {"low", "medium", "high", "critical"}


def _pct(value, default=50.0) -> float:
    """Pin positions are percentages of the sheet (0-100), as in POST /api/pins."""
    try:
        v = float(value)
    except (TypeError, ValueError):
        return default
    return min(100.0, max(0.0, v))


def _sync_pin_create(data: dict, user: dict, now: str) -> dict:
    project_id = str(data.get("project_id") or "")
    sheet_id = str(data.get("sheet_id") or "")
    pin_id = str(data.get("id") or f"pin-{uuid.uuid4().hex[:8]}")[:64]

    if not project_id or not can_user_access_project(user, project_id):
        return {"id": pin_id, "status": "failed", "error": "No access to this project"}
    sheet = execute_one(
        "SELECT id FROM sheets WHERE CAST(id AS TEXT)=:sid AND CAST(project_id AS TEXT)=:pid",
        {"sid": sheet_id, "pid": project_id},
    )
    if not sheet:
        return {"id": pin_id, "status": "failed", "error": "Sheet not found in this project"}
    title = str(data.get("title") or "").strip()
    if not title:
        return {"id": pin_id, "status": "failed", "error": "title is required"}

    if execute_one("SELECT id FROM pins WHERE CAST(id AS TEXT)=:id", {"id": pin_id}):
        return {"id": pin_id, "status": "synced"}  # already replayed earlier

    max_num = execute_one("SELECT MAX(item_number) AS mx FROM pins WHERE project_id=:pid", {"pid": project_id})
    item_number = (int(max_num.get("mx") or 100) if max_num else 100) + 1
    priority = str(data.get("priority") or "medium").lower()

    execute_write(
        """INSERT INTO pins (id,sheet_id,project_id,item_number,title,description,status,
           priority,discipline,x_pct,y_pct,room_location,due_date,
           created_by_user_id,created_by_name,created_at,updated_at)
           VALUES (:id,:sid,:pid,:num,:title,:desc,:status,:prio,:disc,:x,:y,:room,
           :due,:created_by,:created_by_name,:now,:now)
           ON CONFLICT (id) DO NOTHING""",
        dict(
            id=pin_id, sid=sheet_id, pid=project_id, num=item_number, title=title[:300],
            desc=str(data.get("description") or ""),
            status="open",  # new items always start open; status changes go through PATCH /status
            prio=priority if priority in _VALID_PRIORITY else "medium",
            disc=data.get("discipline") or "architectural",
            x=_pct(data.get("x_pct")), y=_pct(data.get("y_pct")),
            room=data.get("room_location"), due=data.get("due_date"),
            created_by=user.get("id"), created_by_name=user.get("name"), now=now,
        ),
    )
    return {"id": pin_id, "status": "synced"}


@router.post("/batch")
def batch_sync(body: dict, current_user: dict = Depends(get_current_user)):
    mutations = body.get("mutations")
    if not isinstance(mutations, list):
        raise HTTPException(400, "Mutations array required")
    if len(mutations) > MAX_MUTATIONS:
        raise HTTPException(413, f"At most {MAX_MUTATIONS} mutations per batch")
    if not has_permission(current_user, "pin.create"):
        raise HTTPException(403, "Forbidden: Your role cannot create punch list items.")

    results = []
    now = datetime.now(timezone.utc).isoformat()

    for item in mutations:
        item = item if isinstance(item, dict) else {}
        data = item.get("data") if isinstance(item.get("data"), dict) else {}
        if item.get("entity") != "pin" or item.get("type") != "create":
            results.append({"id": data.get("id"), "status": "skipped",
                            "error": f"Unknown entity/type: {item.get('entity')}/{item.get('type')}"})
            continue
        try:
            results.append(_sync_pin_create(data, current_user, now))
        except Exception:
            logger.exception("Offline sync of pin %s failed", data.get("id"))
            results.append({"id": data.get("id"), "status": "failed", "error": "Could not save this item"})

    synced = [r for r in results if r["status"] == "synced"]
    return {"syncedCount": len(synced), "results": results}
