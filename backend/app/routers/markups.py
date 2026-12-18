"""routers/markups.py — Vector annotation CRUD for blueprint sheets (RBAC & project scoped)"""
import json
import uuid
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException

from ..auth import get_current_user
from ..database import add_audit_log, execute_one, execute_query, execute_write
from ..permissions import can_user_access_project, has_permission
from ..sio import sio

router = APIRouter(tags=["markups"])


def _require_sheet_with_access(sheet_id: str, user: dict) -> dict:
    sheet = execute_one("SELECT id, project_id FROM sheets WHERE id=:id", {"id": sheet_id})
    if not sheet:
        raise HTTPException(404, "Sheet not found")
    if not can_user_access_project(user, str(sheet["project_id"])):
        raise HTTPException(403, "Access forbidden for this sheet's project.")
    return sheet


@router.get("/api/sheets/{sheet_id}/markups")
def get_markups(sheet_id: str, current_user: dict = Depends(get_current_user)):
    if not has_permission(current_user, "sheet.view"):
        raise HTTPException(403, "Forbidden: Your role cannot view blueprint markups.")
    _require_sheet_with_access(sheet_id, current_user)
    rows = execute_query(
        "SELECT * FROM markups WHERE sheet_id=:sid ORDER BY created_at ASC",
        {"sid": sheet_id},
    )
    # markups.data is jsonb in Postgres; the API has always returned it as JSON text.
    return [
        {**m, "data": m["data"] if m.get("data") is None or isinstance(m["data"], str) else json.dumps(m["data"])}
        for m in rows
    ]


@router.post("/api/sheets/{sheet_id}/markups", status_code=201)
async def create_markup(sheet_id: str, body: dict, current_user: dict = Depends(get_current_user)):
    if not has_permission(current_user, "markup.manage"):
        raise HTTPException(403, "Forbidden: Your role does not have permission to draw blueprint markups.")
    sheet = _require_sheet_with_access(sheet_id, current_user)

    markup_id = f"mrk-{uuid.uuid4().hex[:8]}"
    now = datetime.now(timezone.utc).isoformat()
    mtype = body.get("type", "freehand")
    data = body.get("data")
    data_str = json.dumps(data) if data is not None else None
    author_id = current_user.get("id") or body.get("author_id")

    execute_write(
        """INSERT INTO markups (id,sheet_id,author_id,type,data,created_at)
           VALUES (:id,:sid,:aid,:type,:data,:now)""",
        dict(id=markup_id, sid=sheet_id, aid=author_id, type=mtype, data=data_str, now=now),
    )

    add_audit_log(
        action="MARKUP_CREATED",
        project_id=sheet["project_id"],
        user_id=current_user.get("id"),
        user_name=current_user.get("name"),
        user_role=current_user.get("role"),
        user_company=current_user.get("company"),
        new_value=mtype,
        details=f"Added {mtype} markup on sheet {sheet_id}",
    )

    created = execute_one("SELECT * FROM markups WHERE id=:id", {"id": markup_id})
    await sio.emit(
        "markup:added",
        {"sheetId": sheet_id, "markup": created},
        room=f"project:{sheet['project_id']}",
    )
    return created


@router.delete("/api/markups/{markup_id}")
async def delete_markup(markup_id: str, current_user: dict = Depends(get_current_user)):
    if not has_permission(current_user, "markup.manage"):
        raise HTTPException(403, "Forbidden: Your role does not have permission to delete blueprint markups.")

    markup = execute_one("SELECT * FROM markups WHERE id=:id", {"id": markup_id})
    if not markup:
        raise HTTPException(404, "Markup not found")

    sheet = _require_sheet_with_access(str(markup.get("sheet_id")), current_user)
    execute_write("DELETE FROM markups WHERE id=:id", {"id": markup_id})

    await sio.emit(
        "markup:deleted",
        {"sheetId": markup.get("sheet_id"), "markupId": markup_id},
        room=f"project:{sheet['project_id']}",
    )
    return {"message": "Markup deleted"}
