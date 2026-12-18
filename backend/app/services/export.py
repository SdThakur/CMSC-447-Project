"""
services/export.py — PDF and CSV export services.

Replaces Node.js exportService.js (pdfkit / pdf-lib).
Uses reportlab for punch list report PDF generation and pypdf for annotated plan sets.
"""
import ast
import base64
import csv
import io
import json
import re
import urllib.request
from datetime import datetime
from pathlib import Path

# ---------------------------------------------------------------------------
# Status helpers
# ---------------------------------------------------------------------------

STATUS_COLORS_RGB = {
    "open":                           (0.86, 0.15, 0.15),
    "assigned":                       (0.92, 0.40, 0.13),
    "in_progress":                    (0.14, 0.54, 0.85),
    "submitted_for_contractor_review":(0.85, 0.47, 0.02),
    "submitted_for_admin_review":     (0.55, 0.23, 0.74),
    "closed":                         (0.08, 0.50, 0.24),
    "rejected":                       (0.47, 0.44, 0.42),
    # v2 statuses
    "Pending":                        (0.92, 0.40, 0.13),
    "Open":                           (0.14, 0.54, 0.85),
    "Closed":                         (0.08, 0.50, 0.24),
}


def format_status_label(st: str) -> str:
    return {
        "open": "OPEN", "assigned": "ASSIGNED", "in_progress": "IN PROGRESS",
        "submitted_for_contractor_review": "GC REVIEW",
        "submitted_for_admin_review": "ADMIN REVIEW",
        "closed": "CLOSED", "Pending": "PENDING", "Open": "OPEN", "Closed": "CLOSED",
    }.get(st, (st or "OPEN").upper())


def _norm_pct(val, default: float = 0.5) -> float:
    """Normalize coordinates stored as either 0..1 or 0..100 into 0.0..1.0."""
    try:
        num = float(val)
    except (TypeError, ValueError):
        return default
    if num > 1.0:
        num = num / 100.0
    return max(0.0, min(1.0, num))


def _resolve_upload_path(raw_path: str | None) -> Path | None:
    if not raw_path:
        return None
    p = Path(raw_path)
    if p.exists():
        return p
    if raw_path.startswith("/uploads/"):
        rel = raw_path.lstrip("/")
        candidate = Path(__file__).parent.parent.parent / rel
        if candidate.exists():
            return candidate
        tmp_candidate = Path("/tmp") / rel
        if tmp_candidate.exists():
            return tmp_candidate
    return None


def _load_bytes_from_source(raw_path: str | None) -> tuple[bytes | None, str]:
    """Load file bytes from local disk or remote HTTP(S) URL. Returns (bytes_or_none, lower_ext)."""
    if not raw_path or not isinstance(raw_path, str):
        return None, ""
    if raw_path.startswith(("http://", "https://")):
        ext = Path(raw_path.split("?", 1)[0]).suffix.lower()
        from .file_signing import server_download_url

        fetch_url = server_download_url(raw_path)
        if not fetch_url:
            return None, ext
        try:
            req = urllib.request.Request(fetch_url, headers={"User-Agent": "PunchListPro-Export/1.0"})
            with urllib.request.urlopen(req, timeout=15) as resp:
                return resp.read(), ext
        except Exception:
            return None, ext
    resolved = _resolve_upload_path(raw_path)
    if resolved:
        try:
            return resolved.read_bytes(), resolved.suffix.lower()
        except Exception:
            return None, resolved.suffix.lower()
    return None, ""


def _load_sheet_pil_image(sheet: dict, target_w: int = 1400, target_h: int = 900):
    """Load actual PDF/raster blueprint image if available, else draw CAD grid canvas."""
    from PIL import Image, ImageDraw

    image_exts = {".png", ".jpg", ".jpeg", ".webp", ".bmp", ".tiff", ".tif"}

    # 1. Try local/remote image_path, image_url, or file_path if raster
    for candidate_key in ("image_path", "image_url", "file_path"):
        val = sheet.get(candidate_key)
        if not val or not isinstance(val, str):
            continue
        if val.startswith("data:image/"):
            try:
                _, b64 = val.split(",", 1)
                return Image.open(io.BytesIO(base64.b64decode(b64))).convert("RGB")
            except Exception:
                continue
        raw_bytes, ext = _load_bytes_from_source(val)
        if raw_bytes and ext in image_exts:
            try:
                return Image.open(io.BytesIO(raw_bytes)).convert("RGB")
            except Exception:
                continue

    # 2. Render actual uploaded PDF blueprint page (pypdfium2 or pypdf embedded raster fallback)
    for candidate_key in ("file_path", "pdf_url", "image_url"):
        val = sheet.get(candidate_key)
        if not val or not isinstance(val, str):
            continue
        raw_bytes, ext = _load_bytes_from_source(val)
        if not raw_bytes:
            continue
        if ext != ".pdf" and not raw_bytes.startswith(b"%PDF"):
            continue
        page_idx = int(sheet.get("page_index") or 0)

        try:
            import fitz  # PyMuPDF
            doc = fitz.open(stream=raw_bytes, filetype="pdf")
            if len(doc) > 0:
                idx = max(0, min(page_idx, len(doc) - 1))
                page = doc[idx]
                scale = max(1.5, min(3.0, 1600.0 / max(1.0, float(page.rect.width))))
                pix = page.get_pixmap(matrix=fitz.Matrix(scale, scale), alpha=False)
                pil_img = Image.frombytes("RGB", [pix.width, pix.height], pix.samples)
                doc.close()
                return pil_img
        except Exception:
            pass

        try:
            import pypdfium2 as pdfium
            pdf_doc = pdfium.PdfDocument(raw_bytes)
            idx = max(0, min(page_idx, len(pdf_doc) - 1))
            page = pdf_doc[idx]
            pw, ph = page.get_size()
            scale = max(1.5, min(6.0, 4400.0 / max(1.0, float(pw))))
            bitmap = page.render(scale=scale)
            pil_img = bitmap.to_pil().convert("RGB")
            pdf_doc.close()
            return pil_img
        except Exception:
            pass

        try:
            from pypdf import PdfReader
            reader = PdfReader(io.BytesIO(raw_bytes))
            if len(reader.pages) > 0:
                idx = max(0, min(page_idx, len(reader.pages) - 1))
                page = reader.pages[idx]
                best_img = None
                best_area = 0
                for im in page.images:
                    try:
                        decoded = Image.open(io.BytesIO(im.data)).convert("RGB")
                        if decoded.width < 400 or decoded.height < 400:
                            continue
                        area = decoded.width * decoded.height
                        if area > best_area:
                            best_area = area
                            best_img = decoded
                    except Exception:
                        continue
                if best_img is not None:
                    return best_img
        except Exception:
            continue

    # 2. Fallback: crisp architectural drafting grid matching BlueprintViewer
    img = Image.new("RGB", (target_w, target_h), (255, 255, 255))
    draw = ImageDraw.Draw(img)

    # Outer border & inner drafting frame
    draw.rectangle([20, 20, target_w - 20, target_h - 20], outline=(24, 24, 27), width=3)
    draw.rectangle([28, 28, target_w - 28, target_h - 28], outline=(92, 58, 33), width=1)

    # Subtle grid
    cols = ["A", "B", "C", "D", "E", "F", "G", "H"]
    rows = ["1", "2", "3", "4", "5", "6"]
    font = _get_pil_font(14)

    for idx, col in enumerate(cols):
        x = int((idx + 0.5) / len(cols) * (target_w - 80)) + 40
        draw.line([(x, 40), (x, target_h - 90)], fill=(228, 224, 214), width=1)
        draw.text((x - 4, 24), col, fill=(92, 58, 33), font=font)

    for idx, row_lbl in enumerate(rows):
        y = int((idx + 0.5) / len(rows) * (target_h - 140)) + 50
        draw.line([(40, y), (target_w - 40, y)], fill=(228, 224, 214), width=1)
        draw.text((24, y - 7), row_lbl, fill=(92, 58, 33), font=font)

    # Title block bottom right
    tb_x1, tb_y1, tb_x2, tb_y2 = target_w - 390, target_h - 92, target_w - 32, target_h - 32
    draw.rectangle([tb_x1, tb_y1, tb_x2, tb_y2], fill=(248, 247, 244), outline=(24, 24, 27), width=2)
    s_num = sheet.get("sheet_number") or sheet.get("number") or "SHEET"
    s_name = (sheet.get("name") or sheet.get("title") or "Architectural Plan")[:38]
    s_loc = " / ".join(filter(None, [sheet.get("building_name"), sheet.get("floor_level")])) or "Active Floor"
    draw.text((tb_x1 + 12, tb_y1 + 10), f"{s_num} — {s_name}", fill=(24, 24, 27), font=font)
    draw.text((tb_x1 + 12, tb_y1 + 32), f"{s_loc}  |  {sheet.get('version', 'Rev 1')}", fill=(92, 58, 33), font=font)

    return img


def _get_pil_font(size: int = 18):
    """Return a crisp scalable bold font (TrueType when available, Pillow sized default fallback)."""
    from PIL import ImageFont

    candidates = [
        "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
        "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
        "C:/Windows/Fonts/segoeuib.ttf",
        "C:/Windows/Fonts/arialbd.ttf",
    ]
    for fp in candidates:
        if Path(fp).exists():
            try:
                return ImageFont.truetype(fp, size=size)
            except Exception:
                continue
    try:
        return ImageFont.load_default(size=size)
    except TypeError:
        return ImageFont.load_default()


def _load_cached_sheet_image(sheet: dict, sheet_cache: dict | None = None, min_width: int = 1800, max_width: int = 2200):
    """Load blueprint PIL image once per export call and normalize into [min_width, max_width]."""
    from PIL import Image

    sid = str(sheet.get("id") or id(sheet))
    variant_key = (sid, min_width, max_width)
    if sheet_cache is not None and variant_key in sheet_cache:
        return sheet_cache[variant_key].copy()

    raw_key = (sid, "raw")
    if sheet_cache is not None and raw_key in sheet_cache:
        img = sheet_cache[raw_key].copy()
    else:
        img = _load_sheet_pil_image(sheet)
        if sheet_cache is not None:
            sheet_cache[raw_key] = img.copy()

    w, h = img.size
    target_w = w
    if w > max_width:
        target_w = max_width
    elif w < min_width:
        target_w = min_width

    if target_w != w and w > 0:
        scale = target_w / float(w)
        img = img.resize((target_w, max(1, int(h * scale))), Image.Resampling.LANCZOS)

    if sheet_cache is not None:
        sheet_cache[variant_key] = img
        return img.copy()
    return img


def _render_sheet_with_pins_png(
    sheet: dict,
    pins: list,
    max_width: int = 2000,
    sheet_cache: dict | None = None,
) -> bytes:
    """Render a high-res blueprint sheet image with enlarged teardrop punch pins overlaid."""
    from .punch_report import draw_plan_pin

    img = _load_cached_sheet_image(sheet, sheet_cache=sheet_cache, min_width=1800, max_width=max_width)
    w, h = img.size
    radius = max(20, min(40, round(w * 0.0125)))

    for pin in pins:
        px = int(_norm_pct(pin.get("x_pct"), 0.5) * w)
        py = int(_norm_pct(pin.get("y_pct"), 0.5) * h)
        draw_plan_pin(img, px, py, radius, pin, _get_pil_font)

    out = io.BytesIO()
    img.convert("RGB").save(out, format="PNG", optimize=True)
    return out.getvalue()


def _render_pin_zoom_crop_png(
    sheet: dict,
    pin: dict,
    crop_w: int = 880,
    crop_h: int = 560,
    zoom: float = 8.0,
    sheet_cache: dict | None = None,
) -> bytes:
    """Render a close-up of the plan around the pin (zoom = sheet width / crop width)."""
    from PIL import Image, ImageDraw

    base = _load_cached_sheet_image(sheet, sheet_cache=sheet_cache, min_width=3200, max_width=4400)
    bw, bh = base.size
    x_val = pin.get("x_pct") if pin.get("x_pct") is not None else pin.get("x")
    y_val = pin.get("y_pct") if pin.get("y_pct") is not None else pin.get("y")
    target_px = int(_norm_pct(x_val, 0.5) * bw)
    target_py = int(_norm_pct(y_val, 0.5) * bh)

    # Crop ~1/zoom (e.g. 12.5% at 8.0x) of sheet width keeping output aspect ratio (crop_w / crop_h)
    zoom_factor = max(1.0, float(zoom))
    aspect = crop_w / float(crop_h)
    win_w = max(200, int(round(bw / zoom_factor)))
    win_h = max(140, int(win_w / aspect))
    if win_h > bh:
        win_h = bh
        win_w = min(bw, int(win_h * aspect))

    x1 = max(0, min(bw - win_w, target_px - win_w // 2))
    y1 = max(0, min(bh - win_h, target_py - win_h // 2))
    cropped = base.crop((x1, y1, x1 + win_w, y1 + win_h)).resize((crop_w, crop_h), Image.Resampling.LANCZOS)

    # Re-project exact pin coordinate into resized crop space
    scale_x = crop_w / float(win_w)
    scale_y = crop_h / float(win_h)
    pin_cx = int((target_px - x1) * scale_x)
    pin_cy = int((target_py - y1) * scale_y)

    # Faint crosshair so the exact spot on a wall or fixture is clear
    draw = ImageDraw.Draw(cropped, "RGBA")
    arm = max(40, crop_w // 14)
    draw.line([(pin_cx - arm, pin_cy), (pin_cx + arm, pin_cy)], fill=(29, 95, 166, 150), width=2)
    draw.line([(pin_cx, pin_cy - arm), (pin_cx, pin_cy + arm)], fill=(29, 95, 166, 150), width=2)

    from .punch_report import draw_plan_pin

    draw_plan_pin(cropped, pin_cx, pin_cy, max(26, crop_w // 22), pin, _get_pil_font)

    # Thin frame and a small place caption in the lower left
    draw.rectangle([0, 0, crop_w - 1, crop_h - 1], outline=(211, 216, 214, 255), width=2)
    grid_lbl = pin.get("grid_ref") or pin.get("grid_location") or pin.get("gridLocation") or ""
    room_lbl = pin.get("room_location") or ""
    caption = ", ".join(str(x) for x in (room_lbl, f"grid {grid_lbl}" if grid_lbl else "") if x)
    if caption:
        cap_font = _get_pil_font(max(14, crop_w // 48))
        cb = draw.textbbox((0, 0), caption, font=cap_font)
        cw, ch = (cb[2] - cb[0]) + 18, (cb[3] - cb[1]) + 12
        draw.rounded_rectangle([10, crop_h - ch - 10, 10 + cw, crop_h - 10], radius=5, fill=(34, 40, 43, 220))
        draw.text((19, crop_h - ch - 4 - cb[1]), caption, fill=(255, 255, 255, 255), font=cap_font)

    out = io.BytesIO()
    cropped.convert("RGB").save(out, format="PNG", optimize=True)
    return out.getvalue()


def _load_reportlab_photo_bytes(url_or_path: str | None) -> tuple[bytes, int, int] | None:
    """Resolve photo bytes (data URI, local upload, or Supabase URL) and return (jpeg_bytes, w, h)."""
    from PIL import Image

    if not url_or_path or not isinstance(url_or_path, str):
        return None
    raw_bytes = None
    if url_or_path.startswith("data:image/"):
        try:
            _, b64 = url_or_path.split(",", 1)
            raw_bytes = base64.b64decode(b64)
        except Exception:
            return None
    else:
        raw_bytes, _ = _load_bytes_from_source(url_or_path)
    if not raw_bytes:
        return None
    try:
        im = Image.open(io.BytesIO(raw_bytes)).convert("RGB")
        if im.width > 1000:
            ratio = 1000.0 / float(im.width)
            im = im.resize((1000, max(1, int(im.height * ratio))), Image.Resampling.LANCZOS)
        out = io.BytesIO()
        im.save(out, format="JPEG", quality=85)
        return out.getvalue(), im.width, im.height
    except Exception:
        return None


# ---------------------------------------------------------------------------
# Annotated Plan Set PDF (embed uploaded PDFs + draw enlarged pin markers)
# ---------------------------------------------------------------------------

def generate_annotated_pdf(project: dict, sheets: list, pins: list, markups: list) -> bytes:
    """
    Merges uploaded PDF sheets (local or Supabase URL) and draws enlarged pin markers.
    Falls back to generating a CAD-style sheet page per sheet.
    """
    try:
        from pypdf import PdfWriter, PdfReader, PageObject
        from reportlab.pdfgen import canvas as rl_canvas
        from reportlab.lib.utils import ImageReader

        writer = PdfWriter()
        sheet_cache: dict = {}

        for sheet in sheets:
            sheet_pins = [p for p in pins if p.get("sheet_id") == sheet.get("id")]
            w = float(sheet.get("width_pts") or 1056)
            h = float(sheet.get("height_pts") or 816)
            pdf_source = sheet.get("file_path") or sheet.get("pdf_url")
            pdf_bytes, ext = _load_bytes_from_source(pdf_source)

            if pdf_bytes and (ext == ".pdf" or pdf_bytes.startswith(b"%PDF")):
                try:
                    reader = PdfReader(io.BytesIO(pdf_bytes))
                    page_idx = min(int(sheet.get("page_index") or 0), len(reader.pages) - 1)
                    src_page = reader.pages[page_idx]
                    writer.add_page(src_page)
                    w = float(src_page.mediabox.width)
                    h = float(src_page.mediabox.height)
                except Exception:
                    writer.add_page(PageObject.create_blank_page(width=w, height=h))
            else:
                sheet_png = _render_sheet_with_pins_png(sheet, [], sheet_cache=sheet_cache)
                img_pdf_buf = io.BytesIO()
                c_img = rl_canvas.Canvas(img_pdf_buf, pagesize=(w, h))
                c_img.drawImage(ImageReader(io.BytesIO(sheet_png)), 0, 0, width=w, height=h, preserveAspectRatio=True)
                c_img.save()
                img_pdf_buf.seek(0)
                writer.add_page(PdfReader(img_pdf_buf).pages[0])

            if sheet_pins:
                overlay_buf = io.BytesIO()
                c = rl_canvas.Canvas(overlay_buf, pagesize=(w, h))
                pin_r = max(14.0, min(26.0, min(w, h) * 0.024))
                for pin in sheet_pins:
                    x = _norm_pct(pin.get("x_pct"), 0.5) * w
                    y = h - _norm_pct(pin.get("y_pct"), 0.5) * h
                    rgb = STATUS_COLORS_RGB.get(pin.get("status", "open"), (0.86, 0.15, 0.15))
                    c.setFillColorRGB(1, 1, 1)
                    c.setStrokeColorRGB(0.09, 0.09, 0.11)
                    c.setLineWidth(1.5)
                    c.circle(x, y, pin_r + 2.5, stroke=1, fill=1)
                    c.setFillColorRGB(*rgb)
                    c.circle(x, y, pin_r, stroke=0, fill=1)
                    c.setFillColorRGB(1, 1, 1)
                    c.setFont("Helvetica-Bold", max(8, int(pin_r * 0.62)))
                    item_num = pin.get("item_number")
                    lbl = f"#{item_num}" if item_num else (pin.get("stamp_initials") or "PL")[:3]
                    c.drawCentredString(x, y - pin_r * 0.22, lbl)
                c.save()
                overlay_buf.seek(0)
                writer.pages[-1].merge_page(PdfReader(overlay_buf).pages[0])

        out = io.BytesIO()
        writer.write(out)
        return out.getvalue()

    except ImportError:
        return _minimal_report_pdf(project, pins)


# ---------------------------------------------------------------------------
# Punch List Report PDF (formal document with pin table)
# ---------------------------------------------------------------------------

def _format_project_address(raw_addr) -> str:
    """Format dict/JSON/string project addresses cleanly as 'line1[, line2], city, state zip'."""
    if not raw_addr:
        return ""
    addr = raw_addr
    if isinstance(addr, str):
        txt = addr.strip()
        if not txt:
            return ""
        if txt.startswith("{"):
            parsed = None
            try:
                parsed = json.loads(txt)
            except Exception:
                try:
                    parsed = ast.literal_eval(txt)
                except Exception:
                    parsed = None
            if isinstance(parsed, dict):
                addr = parsed
        if isinstance(addr, str):
            return txt
    if not isinstance(addr, dict):
        return str(addr).strip()

    line1 = str(addr.get("line1") or addr.get("street") or addr.get("address1") or "").strip()
    line2 = str(addr.get("line2") or addr.get("address2") or addr.get("suite") or "").strip()
    city = str(addr.get("city") or "").strip()
    state = str(addr.get("state") or addr.get("region") or "").strip()
    zip_code = str(addr.get("zip") or addr.get("postal_code") or addr.get("postalCode") or "").strip()

    street = ", ".join(x for x in (line1, line2) if x)
    state_zip = " ".join(x for x in (state, zip_code) if x)
    city_state_zip = ", ".join(x for x in (city, state_zip) if x)
    return ", ".join(x for x in (street, city_state_zip) if x)


def _format_sheet_display(sheet: dict, pin: dict | None = None) -> tuple[str, str, str, str]:
    """Return (sheet_label, building_floor_label, map_heading_parts_lead, map_heading_rest) without raw upload filenames."""
    sheet_num = str(sheet.get("sheet_number") or sheet.get("number") or "").strip()
    bldg_val = str(
        (pin or {}).get("building_name")
        or (pin or {}).get("building")
        or sheet.get("building_name")
        or sheet.get("building")
        or ""
    ).strip()
    floor_val = str(
        (pin or {}).get("floor_level")
        or (pin or {}).get("floor")
        or (pin or {}).get("level")
        or sheet.get("floor_level")
        or sheet.get("floor")
        or sheet.get("level")
        or ""
    ).strip()

    # Collect uploaded filename stems so raw file slugs embedded in sheet.name are hidden
    upload_stems: set[str] = set()
    for src_key in ("file_name", "file_path", "image_path", "image_url"):
        src_val = str(sheet.get(src_key) or "").strip()
        if not src_val:
            continue
        stem = Path(src_val.split("?")[0]).stem.strip()
        if stem:
            upload_stems.add(stem.lower())
            stripped_ts = re.sub(r"^\d{10,}-", "", stem)
            if stripped_ts:
                upload_stems.add(stripped_ts.lower())

    raw_name = str(sheet.get("name") or sheet.get("title") or "").strip()
    ignore_lower = {x.lower() for x in (bldg_val, floor_val, sheet_num) if x}
    clean_parts: list[str] = []
    for seg in re.split(r"\s+—\s+", raw_name):
        seg_clean = seg.strip()
        if not seg_clean:
            continue
        seg_no_page = re.sub(r"\s*\(Sheet\s+\d+\s+of\s+\d+\)\s*$", "", seg_clean, flags=re.IGNORECASE).strip()
        low = seg_clean.lower()
        low_no_page = seg_no_page.lower()
        if low in ignore_lower or low_no_page in ignore_lower:
            continue
        if low in upload_stems or low_no_page in upload_stems:
            continue
        if re.search(r"\.(pdf|png|jpe?g|webp|tiff?)$", seg_no_page, re.IGNORECASE):
            continue
        if " " not in seg_no_page and ("-" in seg_no_page or "_" in seg_no_page) and len(seg_no_page) >= 12:
            continue
        clean_parts.append(seg_clean)

    clean_title = " — ".join(clean_parts)
    sheet_label = " — ".join(x for x in (sheet_num, clean_title) if x) or "Unlinked Sheet"
    bldg_floor_label = " — ".join(x for x in (bldg_val, floor_val) if x) or "—"

    heading_parts: list[str] = []
    seen_heading: set[str] = set()
    for part in (sheet_num, clean_title, bldg_val, floor_val):
        if part and part.lower() not in seen_heading:
            seen_heading.add(part.lower())
            heading_parts.append(part)
    head_lead = heading_parts[0] if heading_parts else "Sheet"
    head_rest = " — ".join(heading_parts[1:]) if len(heading_parts) > 1 else ""
    return sheet_label, bldg_floor_label, head_lead, head_rest


def generate_punch_list_report(project: dict, pins: list, sheets: list, audit_logs: list) -> bytes:
    """The punch list PDF: summary, floor plans with pins, item tables and item details."""
    try:
        import sys
        from .punch_report import build_punch_report

        return build_punch_report(project, pins, sheets, audit_logs, sys.modules[__name__])
    except ImportError:
        return _minimal_report_pdf(project, pins)


# ---------------------------------------------------------------------------
# CSV Export
# ---------------------------------------------------------------------------

def generate_punch_list_csv(pins: list, sheets: list) -> str:
    """Generate a CSV punch list matching the Node.js generatePunchListCsv output."""
    sheet_map = {s["id"]: s for s in sheets}
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow([
        "Item #", "Title", "Status", "Priority", "Discipline", "Room/Location",
        "Assigned To", "Root Cause", "Sheet Number", "Sheet Name",
        "Due Date", "Created At", "Stamp Initials",
    ])
    for pin in sorted(pins, key=lambda p: p.get("item_number", 0)):
        sheet = sheet_map.get(pin.get("sheet_id", ""), {})
        writer.writerow([
            pin.get("item_number", ""),
            pin.get("title", ""),
            pin.get("status", "open"),
            pin.get("priority", "medium"),
            pin.get("discipline", "architectural"),
            pin.get("room_location", ""),
            pin.get("assigned_to_company", ""),
            pin.get("root_cause", ""),
            sheet.get("sheet_number", ""),
            sheet.get("name", ""),
            pin.get("due_date", ""),
            str(pin.get("created_at", ""))[:10],
            pin.get("stamp_initials", ""),
        ])
    return buf.getvalue()


# ---------------------------------------------------------------------------
# Excel (.xlsx) Export
# ---------------------------------------------------------------------------

def generate_project_excel(
    project: dict,
    pins: list,
    sheets: list,
    members: list | None = None,
) -> bytes:
    """Generate a multi-sheet Excel (.xlsx) workbook with Project Info, Punch Items, and Team."""
    from openpyxl import Workbook
    from openpyxl.styles import Font, PatternFill, Alignment, Border, Side

    wb = Workbook()

    header_fill = PatternFill(start_color="18181B", end_color="18181B", fill_type="solid")
    amber_fill = PatternFill(start_color="FEF3C7", end_color="FEF3C7", fill_type="solid")
    stripe_fill = PatternFill(start_color="F8F7F4", end_color="F8F7F4", fill_type="solid")
    header_font = Font(name="Calibri", size=11, bold=True, color="FFFFFF")
    bold_font = Font(name="Calibri", size=11, bold=True, color="18181B")
    body_font = Font(name="Calibri", size=11, color="18181B")
    thin_side = Side(style="thin", color="DCD5C8")
    cell_border = Border(left=thin_side, right=thin_side, top=thin_side, bottom=thin_side)

    total = len(pins)
    closed_count = sum(1 for p in pins if (p.get("status") or "").lower() in ("closed", "resolved"))
    open_count = sum(1 for p in pins if (p.get("status") or "").lower() in ("open", "assigned"))
    in_progress_count = sum(1 for p in pins if (p.get("status") or "").lower() == "in_progress")
    in_review_count = sum(1 for p in pins if "review" in (p.get("status") or "").lower())
    resolution_rate = round((closed_count / total) * 100, 1) if total > 0 else 0.0

    # ── Sheet 1: Project Overview ────────────────────────────────────────
    ws_overview = wb.active
    ws_overview.title = "Project Overview"
    ws_overview.append(["PunchList Pro — Project Deliverable Summary"])
    ws_overview["A1"].font = Font(name="Calibri", size=15, bold=True, color="D97706")
    ws_overview.append([])

    info_rows = [
        ("Project Name", project.get("name", "Project")),
        ("Project Code", project.get("code", "PRJ")),
        ("Client / Owner", project.get("client_name") or "—"),
        ("Site Address", _format_project_address(project.get("address")) or "—"),
        ("Status", (project.get("status") or "active").upper()),
        ("Target Completion", str(project.get("target_completion") or "—")[:10]),
        ("Exported At", datetime.now().strftime("%Y-%m-%d %H:%M")),
    ]
    ws_overview.append(["Field", "Value"])
    for cell in ws_overview[3]:
        cell.fill = header_fill
        cell.font = header_font
        cell.alignment = Alignment(horizontal="left", vertical="center")
    for label, val in info_rows:
        ws_overview.append([label, val])
        row = ws_overview[ws_overview.max_row]
        row[0].font = bold_font
        row[1].font = body_font
        for c in row:
            c.border = cell_border

    ws_overview.append([])
    ws_overview.append(["KPI Summary", "Count"])
    for cell in ws_overview[ws_overview.max_row]:
        cell.fill = header_fill
        cell.font = header_font
    kpi_rows = [
        ("Total Punch Items", total),
        ("Open / Assigned", open_count),
        ("In Progress", in_progress_count),
        ("In Review", in_review_count),
        ("Closed / Resolved", closed_count),
        ("Resolution Rate", f"{resolution_rate}%"),
        ("Total Blueprint Sheets", len(sheets)),
    ]
    for label, val in kpi_rows:
        ws_overview.append([label, val])
        row = ws_overview[ws_overview.max_row]
        row[0].font = bold_font
        row[1].font = body_font
        if label == "Resolution Rate":
            row[1].fill = amber_fill
        for c in row:
            c.border = cell_border

    ws_overview.column_dimensions["A"].width = 28
    ws_overview.column_dimensions["B"].width = 48

    # ── Sheet 2: Punch Items ─────────────────────────────────────────────
    ws_pins = wb.create_sheet(title="Punch Items")
    sheet_map = {s["id"]: s for s in sheets}
    pin_headers = [
        "Item #", "Title", "Status", "Priority", "Discipline",
        "Location / Room", "Assigned To", "Sheet Number", "Sheet Name",
        "X (%)", "Y (%)", "Due Date", "Created At", "Stamp Initials",
    ]
    ws_pins.append(pin_headers)
    ws_pins.freeze_panes = "A2"
    for cell in ws_pins[1]:
        cell.fill = header_fill
        cell.font = header_font
        cell.alignment = Alignment(horizontal="left", vertical="center")

    for idx, pin in enumerate(sorted(pins, key=lambda p: p.get("item_number", 0)), start=2):
        sheet = sheet_map.get(pin.get("sheet_id", ""), {})
        ws_pins.append([
            pin.get("item_number", ""),
            pin.get("title", ""),
            format_status_label(pin.get("status", "open")),
            (pin.get("priority") or "medium").upper(),
            (pin.get("discipline") or "architectural").capitalize(),
            pin.get("room_location") or pin.get("room") or "",
            pin.get("assigned_to_company") or pin.get("assignee") or "",
            sheet.get("sheet_number") or sheet.get("number") or "",
            sheet.get("name") or sheet.get("title") or "",
            pin.get("x_pct", ""),
            pin.get("y_pct", ""),
            str(pin.get("due_date") or "")[:10],
            str(pin.get("created_at") or "")[:10],
            pin.get("stamp_initials", ""),
        ])
        for cell in ws_pins[idx]:
            cell.font = body_font
            cell.border = cell_border
            if idx % 2 == 1:
                cell.fill = stripe_fill

    pin_widths = [10, 38, 18, 12, 16, 22, 24, 14, 26, 10, 10, 14, 14, 14]
    for i, w in enumerate(pin_widths, start=1):
        col_letter = ws_pins.cell(row=1, column=i).column_letter
        ws_pins.column_dimensions[col_letter].width = w

    # ── Sheet 3: Team & Assignments ──────────────────────────────────────
    ws_team = wb.create_sheet(title="Team & Assignments")
    team_headers = ["Name", "Email", "Role", "Company", "Assigned Items", "Open Items", "Closed Items"]
    ws_team.append(team_headers)
    ws_team.freeze_panes = "A2"
    for cell in ws_team[1]:
        cell.fill = header_fill
        cell.font = header_font
        cell.alignment = Alignment(horizontal="left", vertical="center")

    for idx, m in enumerate(members or [], start=2):
        uid = m.get("id")
        cid = m.get("company_id")
        assigned = [
            p for p in pins
            if (uid and p.get("assigned_to_user_id") == uid)
            or (cid and p.get("assigned_subcontractor_id") == cid)
        ]
        m_closed = sum(1 for p in assigned if (p.get("status") or "").lower() in ("closed", "resolved"))
        m_open = len(assigned) - m_closed
        ws_team.append([
            m.get("name", ""),
            m.get("email", ""),
            (m.get("role") or "").replace("_", " ").title(),
            m.get("company") or m.get("company_name") or "",
            len(assigned),
            m_open,
            m_closed,
        ])
        for cell in ws_team[idx]:
            cell.font = body_font
            cell.border = cell_border
            if idx % 2 == 1:
                cell.fill = stripe_fill

    for i, w in enumerate([24, 30, 22, 26, 16, 14, 14], start=1):
        col_letter = ws_team.cell(row=1, column=i).column_letter
        ws_team.column_dimensions[col_letter].width = w

    # ── Sheet 4: Blueprint Maps (Embedded PNGs with Pins Overlaid) ───────
    ws_maps = wb.create_sheet(title="Blueprint Maps")
    ws_maps.append(["Blueprint Sheet Pin Maps"])
    ws_maps["A1"].font = Font(name="Calibri", size=14, bold=True, color="D97706")
    ws_maps.column_dimensions["A"].width = 24
    ws_maps.column_dimensions["B"].width = 40
    ws_maps.column_dimensions["C"].width = 20

    if sheets:
        from openpyxl.drawing.image import Image as XLImage
        from PIL import Image as PILImage

        current_row = 3
        for sheet in sheets:
            sheet_pins = [p for p in pins if p.get("sheet_id") == sheet.get("id")]
            s_num = sheet.get("sheet_number") or sheet.get("number") or "Sheet"
            s_name = sheet.get("name") or sheet.get("title") or ""
            ws_maps.cell(row=current_row, column=1, value=s_num).font = bold_font
            ws_maps.cell(row=current_row, column=2, value=s_name).font = body_font
            ws_maps.cell(row=current_row, column=3, value=f"{len(sheet_pins)} pins").font = body_font

            png_bytes = _render_sheet_with_pins_png(sheet, sheet_pins, max_width=1000)
            pil_img = PILImage.open(io.BytesIO(png_bytes))
            xl_img = XLImage(io.BytesIO(png_bytes))
            xl_img.width = 760
            xl_img.height = max(240, int(760 * (pil_img.height / float(pil_img.width or 1))))
            ws_maps.add_image(xl_img, f"A{current_row + 1}")
            current_row += max(22, int(xl_img.height / 18) + 4)
    else:
        ws_maps.cell(row=3, column=1, value="No blueprint sheets uploaded for this project yet.").font = body_font

    out = io.BytesIO()
    wb.save(out)
    return out.getvalue()


# ---------------------------------------------------------------------------
# Minimal fallback PDF (if reportlab not yet installed)
# ---------------------------------------------------------------------------

def _minimal_report_pdf(project: dict, pins: list) -> bytes:
    lines = [
        f"PUNCHLIST PRO — {project.get('name', 'Project')}",
        f"Generated: {datetime.now().isoformat()}",
        f"Total items: {len(pins)}",
        "",
    ]
    for pin in pins:
        lines.append(f"[{pin.get('item_number')}] {pin.get('title')} — {pin.get('status')}")
    text = "\n".join(lines)
    # Minimal valid PDF
    content = (
        "%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n"
        "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n"
        "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792]\n"
        "/Contents 4 0 R /Resources << /Font << /F1 << /Type /Font "
        "/Subtype /Type1 /BaseFont /Helvetica >> >> >> >>\nendobj\n"
        f"4 0 obj\n<< /Length {len(text) + 50} >>\nstream\nBT /F1 10 Tf 50 750 Td\n"
        + text.replace("\n", "\\n Tj T*\n") + " Tj\nET\nendstream\nendobj\n"
        "xref\n0 5\n0000000000 65535 f\n0000000009 00000 n\n"
        "0000000058 00000 n\n0000000115 00000 n\n0000000274 00000 n\n"
        "trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n0\n%%EOF"
    )
    return content.encode("latin-1", errors="replace")
