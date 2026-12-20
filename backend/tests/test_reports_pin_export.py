import inspect
import uuid
from datetime import datetime, timezone

import pytest
from fastapi import HTTPException

from app.database import execute_one, execute_write
from app.routers.reports import export_csv, export_punch_report


def _run_sync(result):
    if inspect.iscoroutine(result):
        try:
            result.send(None)
        except StopIteration as exc:
            return exc.value
        raise RuntimeError("Coroutine suspended unexpectedly")
    return result


def test_single_pin_export_csv_pdf_and_rbac(admin_user, sub_user):
    now_iso = datetime.now(timezone.utc).isoformat()
    project = execute_one("SELECT id FROM projects LIMIT 1")
    assert project is not None
    project_id = project["id"]

    sheet = execute_one("SELECT id FROM sheets WHERE project_id=:pid LIMIT 1", {"pid": project_id})
    created_sheet = False
    if sheet is None:
        sheet_id = f"sheet-test-{uuid.uuid4().hex[:8]}"
        execute_write(
            "INSERT INTO sheets (id, project_id, sheet_number, name, created_at, updated_at) "
            "VALUES (:id, :pid, :num, :name, :now, :now)",
            {"id": sheet_id, "pid": project_id, "num": "T-101", "name": "Test Sheet", "now": now_iso},
        )
        created_sheet = True
    else:
        sheet_id = sheet["id"]

    pin1_id = f"pin-exp-{uuid.uuid4().hex[:8]}"
    pin2_id = f"pin-exp-{uuid.uuid4().hex[:8]}"

    try:
        execute_write(
            "INSERT INTO pins (id, project_id, sheet_id, item_number, title, discipline, room_location, description, priority, status, x_pct, y_pct, created_at, updated_at) "
            "VALUES (:id, :pid, :sid, :num, :title, :discipline, :loc, :desc, :prio, :status, :x, :y, :now, :now)",
            {
                "id": pin1_id,
                "pid": project_id,
                "sid": sheet_id,
                "num": 9901,
                "title": "Single Export Target Pin",
                "discipline": "Mechanical / plumbing & Fire Protection",
                "loc": "Gate 1 — North Mechanical Corridor",
                "desc": "Verify damper clearance and duct sealing.",
                "prio": "high",
                "status": "open",
                "x": 25.0,
                "y": 35.0,
                "now": now_iso,
            },
        )
        execute_write(
            "INSERT INTO pins (id, project_id, sheet_id, item_number, title, discipline, priority, status, x_pct, y_pct, created_at, updated_at) "
            "VALUES (:id, :pid, :sid, :num, :title, :discipline, :prio, :status, :x, :y, :now, :now)",
            {
                "id": pin2_id,
                "pid": project_id,
                "sid": sheet_id,
                "num": 9902,
                "title": "Unrelated Second Pin",
                "discipline": "Plumbing",
                "prio": "low",
                "status": "open",
                "x": 55.0,
                "y": 65.0,
                "now": now_iso,
            },
        )

        # CSV single-pin export
        csv_res = _run_sync(
            export_csv(
                project_id=project_id,
                sheetId=None,
                buildingId=None,
                floorLevel=None,
                pinId=pin1_id,
                current_user=admin_user,
            )
        )
        assert csv_res.status_code == 200
        assert "Pin_9901_" in csv_res.headers.get("Content-Disposition", "")
        csv_body = csv_res.body.decode("utf-8")
        assert "Single Export Target Pin" in csv_body
        assert "Unrelated Second Pin" not in csv_body

        # PDF single-pin export
        pdf_res = _run_sync(
            export_punch_report(
                project_id=project_id,
                sheetId=None,
                buildingId=None,
                floorLevel=None,
                pinId=pin1_id,
                current_user=admin_user,
            )
        )
        assert pdf_res.status_code == 200
        assert pdf_res.media_type == "application/pdf"
        assert "Pin_9901_" in pdf_res.headers.get("Content-Disposition", "")
        assert pdf_res.body.startswith(b"%PDF")

        # RBAC: sub_contractor cannot export
        with pytest.raises(HTTPException) as exc_sub:
            _run_sync(
                export_csv(
                    project_id=project_id,
                    sheetId=None,
                    buildingId=None,
                    floorLevel=None,
                    pinId=pin1_id,
                    current_user=sub_user,
                )
            )
        assert exc_sub.value.status_code == 403

        # Missing pinId returns 404
        with pytest.raises(HTTPException) as exc_missing:
            _run_sync(
                export_csv(
                    project_id=project_id,
                    sheetId=None,
                    buildingId=None,
                    floorLevel=None,
                    pinId="pin-does-not-exist",
                    current_user=admin_user,
                )
            )
        assert exc_missing.value.status_code == 404
    finally:
        execute_write("DELETE FROM pins WHERE id IN (:p1, :p2)", {"p1": pin1_id, "p2": pin2_id})
        if created_sheet:
            execute_write("DELETE FROM sheets WHERE id=:sid", {"sid": sheet_id})


def test_enhanced_pdf_blueprint_pins_zoom_and_details(tmp_path):
    import base64
    import io
    import pypdfium2 as pdfium
    from PIL import Image, ImageDraw
    from app.services.export import (
        _render_pin_zoom_crop_png,
        _render_sheet_with_pins_png,
        generate_punch_list_report,
    )

    # Create a clean white blueprint image with architectural room lines to verify proportions & zoom
    sheet_path = tmp_path / "portrait_plan.png"
    base_img = Image.new("RGB", (600, 900), (255, 255, 255))
    ImageDraw.Draw(base_img).rectangle([360, 140, 540, 340], outline=(0, 0, 0), width=4)
    base_img.save(sheet_path)

    # Create a tiny field inspection photo as data URI
    photo_img = Image.new("RGB", (160, 120), (45, 95, 165))
    photo_buf = io.BytesIO()
    photo_img.save(photo_buf, format="PNG")
    photo_uri = "data:image/png;base64," + base64.b64encode(photo_buf.getvalue()).decode("ascii")

    sheet = {
        "id": "sheet-enh-1",
        "sheet_number": "A-204",
        "name": "Level 2 West Wing Plan",
        "building": "Building B",
        "floor": "Level 2",
        "file_path": str(sheet_path),
    }
    pin = {
        "id": "pin-enh-101",
        "sheet_id": "sheet-enh-1",
        "item_number": 101,
        "title": "Water Leakage Above Suspended Ceiling",
        "discipline": "plumbing",
        "trade": "PLM",
        "room_location": "Room 204 Corridor",
        "grid_ref": "Grid B-4",
        "x_pct": 75.0,
        "y_pct": 25.0,
        "priority": "critical",
        "status": "open",
        "assigned_subcontractor_name": "Apex Mechanical & Plumbing",
        "assigned_contractor_name": "Summit General Contractors",
        "created_by_name": "Alex Inspector",
        "created_at": "2026-12-01T10:00:00Z",
        "due_date": "2026-12-10",
        "description": "Active dripping near chilled water valve.\n1. Pressure test branch.\n2. Replace damaged ceiling tile.",
        "remediation_notes": "Isolate riser B2 prior to gasket replacement.",
        "photos": [
            {"photo_type": "before", "caption": "Ceiling stain at B-4", "url": photo_uri},
            {"photo_type": "during", "caption": "Valve close-up", "url": photo_uri},
        ],
        "comments": [
            {"author_name": "Alex Inspector", "created_at": "2026-12-02", "body": "Confirmed active drip at flange."},
        ],
    }

    # 1. Full sheet overview PNG preserves portrait orientation & draws enlarged colored pin pixels
    full_png = _render_sheet_with_pins_png(sheet, [pin], max_width=2000)
    with Image.open(io.BytesIO(full_png)) as rendered_full:
        fw, fh = rendered_full.size
        assert fh > fw  # Portrait orientation preserved
        assert fw >= 1200  # High-resolution output
        # Non-white pixels should exist where the enlarged marker/tag was drawn
        non_white = sum(1 for px in rendered_full.get_flattened_data() if px != (255, 255, 255))
        assert non_white > 1500

    # 2. Zoomed locator crop PNG defaults to 8.0x zoom and renders at expected dimensions
    crop_png = _render_pin_zoom_crop_png(sheet, pin, crop_w=880, crop_h=560)
    assert crop_png == _render_pin_zoom_crop_png(sheet, pin, crop_w=880, crop_h=560, zoom=8.0)
    assert crop_png != _render_pin_zoom_crop_png(sheet, pin, crop_w=880, crop_h=560, zoom=5.0)
    with Image.open(io.BytesIO(crop_png)) as rendered_crop:
        assert rendered_crop.size == (880, 560)
        crop_non_white = sum(1 for px in rendered_crop.get_flattened_data() if px != (255, 255, 255))
        assert crop_non_white > 1000

    # 3. Full PDF generation succeeds, creates >=2 pages (overview + item detail), and contains expected text
    pdf_bytes = generate_punch_list_report(
        project={"id": "proj-1", "name": "Tower West", "code": "TWR-01", "location": "Austin, TX"},
        pins=[pin],
        sheets=[sheet],
        audit_logs=[],
    )
    assert pdf_bytes.startswith(b"%PDF")
    pdf_doc = pdfium.PdfDocument(pdf_bytes)
    assert len(pdf_doc) >= 2
    extracted_text = "\n".join(pdf_doc[i].get_textpage().get_text_range() for i in range(len(pdf_doc)))
    norm_text = " ".join(extracted_text.split())
    assert "A-204" in norm_text and "Item details" in norm_text
    assert "Water Leakage Above Suspended Ceiling" in norm_text
    assert "Room 204 Corridor" in norm_text
    assert "Apex Mechanical & Plumbing" in norm_text
    assert "Pressure test branch." in norm_text
    assert "Confirmed active drip at flange." in norm_text
    assert "On the plan" in norm_text
    assert "Room 204 Corridor, Grid B-4" in norm_text
    assert "Page 1 of" in norm_text


def test_pdf_hides_raw_sheet_filename_and_formats_address(tmp_path):
    import pypdfium2 as pdfium
    from PIL import Image
    from app.services.export import (
        _format_project_address,
        _format_sheet_display,
        generate_punch_list_report,
    )

    assert _format_project_address(
        {"zip": "21250", "city": "Baltimore", "line1": "1000 Hilltop Circle", "state": "MD"}
    ) == "1000 Hilltop Circle, Baltimore, MD 21250"
    assert _format_project_address(
        {"zip": "21250", "city": "Baltimore", "line1": "1000 Hilltop Circle", "line2": "Suite 102", "state": "MD"}
    ) == "1000 Hilltop Circle, Suite 102, Baltimore, MD 21250"

    sheet_path = tmp_path / "blank_plan.png"
    Image.new("RGB", (800, 600), (255, 255, 255)).save(sheet_path)

    sheet = {
        "id": "sht-eng-1",
        "sheet_number": "A-101",
        "file_name": "ENGINEERING-BUILDING-AED-GROUND-1ST-2ND-AND-3RD-FLOORS-2-1.pdf",
        "name": "ENGINEERING-BUILDING-AED-GROUND-1ST-2ND-AND-3RD-FLOORS-2-1 — Engineering Building — Ground Floor",
        "building_name": "Engineering Building",
        "floor_level": "Ground Floor",
        "file_path": str(sheet_path),
    }
    sheet_lbl, bldg_floor_lbl, head_lead, head_rest = _format_sheet_display(sheet)
    assert sheet_lbl == "A-101"
    assert bldg_floor_lbl == "Engineering Building — Ground Floor"
    assert head_lead == "A-101"
    assert head_rest == "Engineering Building — Ground Floor"

    pdf_bytes = generate_punch_list_report(
        project={
            "id": "prj-umbc",
            "name": "UMBC Campus",
            "code": "UMBC-01",
            "address": {"zip": "21250", "city": "Baltimore", "line1": "1000 Hilltop Circle", "state": "MD"},
        },
        pins=[{
            "id": "pin-1",
            "sheet_id": "sht-eng-1",
            "item_number": 101,
            "title": "Exit Sign Fixture Out",
            "discipline": "electrical systems",
            "room_location": "Rom 202",
            "x_pct": 51.5,
            "y_pct": 51.4,
            "status": "open",
            "priority": "high",
        }],
        sheets=[sheet],
        audit_logs=[],
    )
    pdf_doc = pdfium.PdfDocument(pdf_bytes)
    norm_text = " ".join(pdf_doc[i].get_textpage().get_text_range() for i in range(len(pdf_doc)))
    norm_text = " ".join(norm_text.split())

    assert "1000 Hilltop Circle, Baltimore, MD 21250" in norm_text
    assert "{'zip':" not in norm_text
    assert "ENGINEERING-BUILDING-AED-GROUND-1ST-2ND-AND-3RD-FLOORS-2-1" not in norm_text
    assert "A-101 · Engineering Building, Ground Floor 1 item" in norm_text
    assert "Sheet A-101" in norm_text
    assert "Engineering Building, Ground Floor, Rom 202" in norm_text


def test_selected_pins_export_only_includes_the_selection(admin_user):
    """The dashboard's "Export selected" sends pinIds=a,b; nothing else is exported."""
    now_iso = datetime.now(timezone.utc).isoformat()
    project_id = execute_one("SELECT id FROM projects LIMIT 1")["id"]
    sheet_id = f"sheet-sel-{uuid.uuid4().hex[:8]}"
    ids = [f"pin-sel-{uuid.uuid4().hex[:8]}" for _ in range(3)]
    execute_write(
        "INSERT INTO sheets (id, project_id, sheet_number, name, created_at, updated_at) "
        "VALUES (:id, :pid, :num, :name, :now, :now)",
        {"id": sheet_id, "pid": project_id, "num": "S-201", "name": "Selection Sheet", "now": now_iso},
    )
    try:
        for n, pid in enumerate(ids):
            execute_write(
                "INSERT INTO pins (id, project_id, sheet_id, item_number, title, priority, status, x_pct, y_pct, created_at, updated_at) "
                "VALUES (:id, :pid, :sid, :num, :title, 'low', 'open', 10, 10, :now, :now)",
                {"id": pid, "pid": project_id, "sid": sheet_id, "num": 9950 + n, "title": f"Selection pin {n}", "now": now_iso},
            )

        args = dict(project_id=project_id, sheetId=None, buildingId=None, floorLevel=None, pinId=None, current_user=admin_user)
        res = _run_sync(export_csv(pinIds=f"{ids[0]}, {ids[2]},{ids[0]}", **args))
        body = res.body.decode("utf-8")
        assert "Selection pin 0" in body and "Selection pin 2" in body
        assert "Selection pin 1" not in body
        assert "_2_Items_" in res.headers.get("Content-Disposition", "")

        pdf = _run_sync(export_punch_report(pinIds=f"{ids[1]}", **args))
        assert pdf.body.startswith(b"%PDF")
        assert "_1_Items_" in pdf.headers.get("Content-Disposition", "")

        with pytest.raises(HTTPException) as none_found:
            _run_sync(export_csv(pinIds="pin-missing-1,pin-missing-2", **args))
        assert none_found.value.status_code == 404

        with pytest.raises(HTTPException) as too_many:
            _run_sync(export_csv(pinIds=",".join(f"p{i}" for i in range(501)), **args))
        assert too_many.value.status_code == 422
    finally:
        for pid in ids:
            execute_write("DELETE FROM pins WHERE id=:id", {"id": pid})
        execute_write("DELETE FROM sheets WHERE id=:id", {"id": sheet_id})
