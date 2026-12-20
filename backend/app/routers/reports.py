"""
routers/reports.py — Export & reporting endpoints:
  GET /api/projects/:id/export/annotated-pdf
  GET /api/projects/:id/export/punch-report
  GET /api/projects/:id/export/excel
  GET /api/projects/:id/export/csv
"""
from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import Response
from typing import Optional

from ..auth import get_current_user
from ..database import execute_query, execute_one, get_audit_logs, add_audit_log
from ..permissions import can_user_access_project, can_user_access_pin, has_permission
from ..services.export import (
    generate_annotated_pdf,
    generate_punch_list_report,
    generate_punch_list_csv,
    generate_project_excel,
)

router = APIRouter(tags=["reports"])


def _require_export_access(current_user: dict, project_id: str) -> dict:
    if not has_permission(current_user, "report.export"):
        raise HTTPException(403, "Your role does not have permission to export project reports")
    if not can_user_access_project(current_user, project_id):
        raise HTTPException(403, "Forbidden")
    project = execute_one("SELECT * FROM projects WHERE id=:id", {"id": project_id})
    if not project:
        raise HTTPException(404, "Project not found")
    return project


def _load_scoped_sheets_and_pins(
    project_id: str,
    current_user: dict,
    sheet_id: Optional[str] = None,
    building_id: Optional[str] = None,
    floor_level: Optional[str] = None,
    pin_id: Optional[str] = None,
    pin_ids: Optional[list[str]] = None,
) -> tuple[list, list]:
    """Load sheets and pins filtered to the requested pin(s), sheet, or floor scope."""
    if pin_ids and not pin_id:
        wanted = set(pin_ids)
        pins = [
            p for p in execute_query(
                "SELECT * FROM pins WHERE project_id=:proj ORDER BY item_number ASC",
                {"proj": project_id},
            )
            if str(p.get("id")) in wanted
        ]
        if not pins:
            raise HTTPException(404, "None of the selected punch items were found in this project")
        if current_user.get("role") != "admin":
            if any(not can_user_access_pin(current_user, p) for p in pins):
                raise HTTPException(403, "Forbidden: you do not have access to every selected punch item")
        sheet_ids = {str(p.get("sheet_id")) for p in pins if p.get("sheet_id")}
        sheets = [
            s for s in execute_query(
                "SELECT * FROM sheets WHERE project_id=:proj ORDER BY sheet_number ASC",
                {"proj": project_id},
            )
            if str(s.get("id")) in sheet_ids
        ]
        return sheets, pins

    if pin_id:
        pin = execute_one(
            "SELECT * FROM pins WHERE id=:pid AND project_id=:proj",
            {"pid": pin_id, "proj": project_id},
        )
        if not pin:
            raise HTTPException(404, "Punch item not found")
        if current_user.get("role") != "admin" and not can_user_access_pin(current_user, pin):
            raise HTTPException(403, "Forbidden: you do not have access to this punch item")
        pins = [pin]
        sid = pin.get("sheet_id")
        sheets = (
            execute_query("SELECT * FROM sheets WHERE id=:sid", {"sid": sid})
            if sid
            else []
        )
        return sheets, pins

    if sheet_id:
        sheets = execute_query("SELECT * FROM sheets WHERE id=:id", {"id": sheet_id})
    else:
        sheets = execute_query(
            "SELECT * FROM sheets WHERE project_id=:pid ORDER BY sheet_number ASC",
            {"pid": project_id},
        )
        if building_id:
            b_low = building_id.strip().lower()
            sheets = [
                s for s in sheets
                if (s.get("building_id") or "").strip().lower() == b_low
                or b_low in (s.get("building_name") or "").strip().lower()
            ]
        if floor_level:
            f_low = floor_level.strip().lower()
            sheets = [
                s for s in sheets
                if (s.get("floor_level") or "").strip().lower() == f_low
            ]

    pins = execute_query(
        "SELECT * FROM pins WHERE project_id=:pid ORDER BY item_number ASC",
        {"pid": project_id},
    )
    if sheet_id or building_id or floor_level:
        allowed_sheet_ids = {str(s.get("id")) for s in sheets}
        pins = [p for p in pins if str(p.get("sheet_id")) in allowed_sheet_ids]

    if current_user.get("role") != "admin":
        pins = [p for p in pins if can_user_access_pin(current_user, p)]

    return sheets, pins


def _enrich_pins_for_export(pins: list) -> list:
    """Attach user/company names, field photos, and recent comments to each pin for detailed PDF export."""
    if not pins:
        return pins

    users = execute_query("SELECT id, name, role, company FROM users")
    user_map = {str(u["id"]): u for u in users if u.get("id")}

    companies = execute_query("SELECT id, name FROM companies")
    comp_map = {str(c["id"]): c.get("name") for c in companies if c.get("id")}

    pin_ids = [str(p["id"]) for p in pins if p.get("id")]
    photos_by_pin: dict[str, list] = {}
    comments_by_pin: dict[str, list] = {}
    if pin_ids:
        all_photos = execute_query("SELECT * FROM pin_photos ORDER BY created_at ASC")
        for ph in all_photos:
            pid = str(ph.get("pin_id") or "")
            if pid in pin_ids:
                photos_by_pin.setdefault(pid, []).append(ph)
        all_comments = execute_query("SELECT * FROM comments ORDER BY created_at DESC")
        for cm in all_comments:
            pid = str(cm.get("pin_id") or "")
            if pid in pin_ids:
                comments_by_pin.setdefault(pid, []).append(cm)

    enriched = []
    for raw in pins:
        p = dict(raw)
        pid = str(p.get("id") or "")

        creator = user_map.get(str(p.get("created_by_user_id") or ""))
        if creator and not p.get("created_by_name"):
            c_name = creator.get("name") or ""
            c_comp = creator.get("company") or ""
            p["created_by_name"] = f"{c_name} ({c_comp})" if c_comp else c_name

        assignee_user = user_map.get(str(p.get("assigned_to_user_id") or ""))
        if assignee_user and not p.get("assigned_to_name"):
            p["assigned_to_name"] = assignee_user.get("name")

        if not p.get("assigned_contractor_name") and p.get("assigned_contractor_id"):
            p["assigned_contractor_name"] = comp_map.get(str(p.get("assigned_contractor_id"))) or ""
        if not p.get("assigned_subcontractor_name") and p.get("assigned_subcontractor_id"):
            p["assigned_subcontractor_name"] = comp_map.get(str(p.get("assigned_subcontractor_id"))) or ""

        p["photos"] = photos_by_pin.get(pid, [])
        p["comments"] = comments_by_pin.get(pid, [])
        enriched.append(p)
    return enriched


MAX_EXPORT_PIN_IDS = 500


def _parse_pin_ids(pin_ids: Optional[str]) -> Optional[list[str]]:
    """pinIds=a,b,c (the dashboard's selected items) as a list, or None."""
    if not isinstance(pin_ids, str) or not pin_ids:
        return None
    ids = list(dict.fromkeys(x.strip() for x in pin_ids.split(",") if x.strip()))
    if len(ids) > MAX_EXPORT_PIN_IDS:
        raise HTTPException(422, f"Select at most {MAX_EXPORT_PIN_IDS} punch items to export at once")
    return ids or None


def _export_filename(project: dict, pins: list, pin_id: Optional[str], suffix: str, selected: bool = False) -> str:
    code = project.get("code", "PRJ")
    if pin_id and pins:
        item_num = pins[0].get("item_number") or pin_id
        return f"{code}_Pin_{item_num}_{suffix}"
    if selected:
        return f"{code}_{len(pins)}_Items_{suffix}"
    return f"{code}_{suffix}"


@router.get("/api/projects/{project_id}/export/annotated-pdf")
async def export_annotated_pdf(
    project_id: str,
    sheetId: Optional[str] = Query(None),
    buildingId: Optional[str] = Query(None),
    floorLevel: Optional[str] = Query(None),
    pinId: Optional[str] = Query(None),
    pinIds: Optional[str] = Query(None, description="Comma-separated punch item ids (the dashboard selection)"),
    current_user: dict = Depends(get_current_user),
):
    project = _require_export_access(current_user, project_id)
    selected_ids = _parse_pin_ids(pinIds)
    sheets, pins = _load_scoped_sheets_and_pins(project_id, current_user, sheetId, buildingId, floorLevel, pinId, selected_ids)

    markups = execute_query(
        "SELECT m.* FROM markups m JOIN sheets s ON s.id=m.sheet_id WHERE s.project_id=:pid",
        {"pid": project_id},
    )

    pdf_bytes = generate_annotated_pdf(project, sheets, pins, markups)
    filename = _export_filename(project, pins, pinId, "Annotated_PlanSet.pdf", selected=bool(selected_ids))
    add_audit_log(
        "EXPORT_ANNOTATED_PDF",
        user_id=current_user.get("id"),
        user_name=current_user.get("name"),
        user_role=current_user.get("role"),
        project_id=project_id,
        pin_id=pinId,
        details=f"Exported annotated drawing set PDF ({filename}).",
    )
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@router.get("/api/projects/{project_id}/export/punch-report")
async def export_punch_report(
    project_id: str,
    sheetId: Optional[str] = Query(None),
    buildingId: Optional[str] = Query(None),
    floorLevel: Optional[str] = Query(None),
    pinId: Optional[str] = Query(None),
    pinIds: Optional[str] = Query(None, description="Comma-separated punch item ids (the dashboard selection)"),
    current_user: dict = Depends(get_current_user),
):
    project = _require_export_access(current_user, project_id)
    selected_ids = _parse_pin_ids(pinIds)
    sheets, pins = _load_scoped_sheets_and_pins(project_id, current_user, sheetId, buildingId, floorLevel, pinId, selected_ids)
    pins = _enrich_pins_for_export(pins)
    if pinId:
        audit_logs = get_audit_logs(project_id=project_id, pin_id=pinId)
    else:
        audit_logs = get_audit_logs(project_id=project_id)
        if selected_ids:
            chosen = {str(p.get("id")) for p in pins}
            audit_logs = [log for log in audit_logs if str(log.get("pin_id") or "") in chosen]

    pdf_bytes = generate_punch_list_report(project, pins, sheets, audit_logs)
    filename = _export_filename(project, pins, pinId, "PunchList_Report.pdf", selected=bool(selected_ids))
    add_audit_log(
        "EXPORT_PUNCH_REPORT",
        user_id=current_user.get("id"),
        user_name=current_user.get("name"),
        user_role=current_user.get("role"),
        project_id=project_id,
        pin_id=pinId,
        details=f"Exported formal punch list PDF report ({filename}).",
    )
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@router.get("/api/projects/{project_id}/export/excel")
def export_excel(
    project_id: str,
    sheetId: Optional[str] = Query(None),
    buildingId: Optional[str] = Query(None),
    floorLevel: Optional[str] = Query(None),
    pinId: Optional[str] = Query(None),
    pinIds: Optional[str] = Query(None, description="Comma-separated punch item ids (the dashboard selection)"),
    current_user: dict = Depends(get_current_user),
):
    project = _require_export_access(current_user, project_id)
    selected_ids = _parse_pin_ids(pinIds)
    sheets, pins = _load_scoped_sheets_and_pins(project_id, current_user, sheetId, buildingId, floorLevel, pinId, selected_ids)
    members = execute_query(
        """SELECT u.id, u.name, u.email, u.role, u.company, u.company_id
           FROM users u
           JOIN project_members pm ON pm.user_id=u.id
           WHERE pm.project_id=:pid""",
        {"pid": project_id},
    )
    xlsx_bytes = generate_project_excel(project, pins, sheets, members)
    filename = _export_filename(project, pins, pinId, "Project_Report.xlsx", selected=bool(selected_ids))
    add_audit_log(
        "EXPORT_EXCEL",
        user_id=current_user.get("id"),
        user_name=current_user.get("name"),
        user_role=current_user.get("role"),
        project_id=project_id,
        pin_id=pinId,
        details=f"Exported Excel project report ({filename}).",
    )
    return Response(
        content=xlsx_bytes,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@router.get("/api/projects/{project_id}/export/csv")
def export_csv(
    project_id: str,
    sheetId: Optional[str] = Query(None),
    buildingId: Optional[str] = Query(None),
    floorLevel: Optional[str] = Query(None),
    pinId: Optional[str] = Query(None),
    pinIds: Optional[str] = Query(None, description="Comma-separated punch item ids (the dashboard selection)"),
    current_user: dict = Depends(get_current_user),
):
    project = _require_export_access(current_user, project_id)
    selected_ids = _parse_pin_ids(pinIds)
    sheets, pins = _load_scoped_sheets_and_pins(project_id, current_user, sheetId, buildingId, floorLevel, pinId, selected_ids)
    csv_content = generate_punch_list_csv(pins, sheets)
    filename = _export_filename(project, pins, pinId, "PunchList.csv", selected=bool(selected_ids))
    add_audit_log(
        "EXPORT_CSV",
        user_id=current_user.get("id"),
        user_name=current_user.get("name"),
        user_role=current_user.get("role"),
        project_id=project_id,
        pin_id=pinId,
        details=f"Exported CSV punch list ({filename}).",
    )
    return Response(
        content=csv_content,
        media_type="text/csv",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )
