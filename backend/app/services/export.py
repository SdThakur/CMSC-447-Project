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


def _draw_teardrop_pin(img, px: int, py: int, radius: int, pin: dict, draw_callout_tag: bool = True):
    """Draw an enlarged teardrop pointer anchored at (px, py) with item # and trade callout pill."""
    from PIL import ImageDraw

    w, h = img.size
    draw = ImageDraw.Draw(img, "RGBA")

    rgb_float = STATUS_COLORS_RGB.get(pin.get("status", "open"), (0.86, 0.15, 0.15))
    fill_rgb = tuple(int(c * 255) for c in rgb_float)

    # Head center sits cleanly above the pinpoint (px, py) so the pin tip points right at the defect
    pointer_len = int(radius * 1.45)
    cx = max(radius + 10, min(w - radius - 10, px))
    cy = max(radius + 10, min(h - pointer_len - 6, py - pointer_len))
    tip_x = max(8, min(w - 8, px))
    tip_y = max(cy + radius + 4, min(h - 6, py))

    # Drop shadow for contrast on busy CAD linework
    shadow_offset = max(3, radius // 10)
    draw.polygon(
        [(cx - int(radius * 0.78), cy + int(radius * 0.48) + shadow_offset),
         (cx + int(radius * 0.78), cy + int(radius * 0.48) + shadow_offset),
         (tip_x, tip_y + shadow_offset)],
        fill=(0, 0, 0, 70),
    )
    draw.ellipse(
        [cx - radius - 4, cy - radius - 4 + shadow_offset, cx + radius + 4, cy + radius + 4 + shadow_offset],
        fill=(0, 0, 0, 70),
    )

    # Outer white/dark outline pointer + head
    draw.polygon(
        [(cx - int(radius * 0.80), cy + int(radius * 0.45)),
         (cx + int(radius * 0.80), cy + int(radius * 0.45)),
         (tip_x, tip_y)],
        fill=(255, 255, 255, 255),
        outline=(24, 24, 27, 255),
    )
    halo = max(4, radius // 8)
    draw.ellipse(
        [cx - radius - halo, cy - radius - halo, cx + radius + halo, cy + radius + halo],
        fill=(255, 255, 255, 255),
        outline=(24, 24, 27, 255),
        width=max(2, radius // 14),
    )

    # Inner colored pointer triangle + colored head
    draw.polygon(
        [(cx - int(radius * 0.66), cy + int(radius * 0.42)),
         (cx + int(radius * 0.66), cy + int(radius * 0.42)),
         (tip_x, tip_y - max(4, halo))],
        fill=fill_rgb + (255,),
    )
    draw.ellipse(
        [cx - radius, cy - radius, cx + radius, cy + radius],
        fill=fill_rgb + (255,),
    )

    # Small pinpoint dot right at the defect anchor (tip_x, tip_y)
    dot_r = max(4, radius // 7)
    draw.ellipse(
        [tip_x - dot_r, tip_y - dot_r, tip_x + dot_r, tip_y + dot_r],
        fill=fill_rgb + (255,),
        outline=(255, 255, 255, 255),
        width=2,
    )

    # Item number centered inside pin head
    item_num = pin.get("item_number")
    trade_code = (pin.get("stamp_initials") or pin.get("trade") or (pin.get("discipline") or "PL")[:2]).upper()[:3]
    head_label = f"#{item_num}" if item_num else trade_code
    font_size = max(14, int(radius * (0.72 if len(head_label) <= 4 else 0.58)))
    font = _get_pil_font(font_size)
    bbox = draw.textbbox((0, 0), head_label, font=font)
    tw, th = bbox[2] - bbox[0], bbox[3] - bbox[1]
    draw.text((cx - tw / 2, cy - th / 2 - bbox[1]), head_label, fill=(255, 255, 255, 255), font=font)

    # Adjacent callout pill (#101 · MP) so trade + pin ID pop cleanly on dense floor plans
    if draw_callout_tag:
        tag_text = f"#{item_num} · {trade_code}" if item_num else trade_code
        tag_font = _get_pil_font(max(13, int(radius * 0.52)))
        tb = draw.textbbox((0, 0), tag_text, font=tag_font)
        pad_x, pad_y = max(8, radius // 4), max(4, radius // 7)
        pill_w = (tb[2] - tb[0]) + pad_x * 2
        pill_h = (tb[3] - tb[1]) + pad_y * 2

        place_left = (cx + radius + 10 + pill_w) > (w - 8)
        rx1 = (cx - radius - 8 - pill_w) if place_left else (cx + radius + 8)
        rx1 = max(6, min(w - pill_w - 6, rx1))
        ry1 = max(6, min(h - pill_h - 6, cy - pill_h // 2))
        draw.rounded_rectangle(
            [rx1, ry1, rx1 + pill_w, ry1 + pill_h],
            radius=max(6, pill_h // 4),
            fill=(24, 24, 27, 235),
            outline=(255, 255, 255, 255),
            width=2,
        )
        draw.text(
            (rx1 + pad_x, ry1 + pad_y - tb[1]),
            tag_text,
            fill=(255, 255, 255, 255),
            font=tag_font,
        )


def _render_sheet_with_pins_png(
    sheet: dict,
    pins: list,
    max_width: int = 2000,
    sheet_cache: dict | None = None,
) -> bytes:
    """Render a high-res blueprint sheet image with enlarged teardrop punch pins overlaid."""
    img = _load_cached_sheet_image(sheet, sheet_cache=sheet_cache, min_width=1800, max_width=max_width)
    w, h = img.size
    radius = max(32, min(56, int(w * 0.028)))

    for pin in pins:
        px = int(_norm_pct(pin.get("x_pct"), 0.5) * w)
        py = int(_norm_pct(pin.get("y_pct"), 0.5) * h)
        _draw_teardrop_pin(img, px, py, radius, pin, draw_callout_tag=True)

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
    """Render a zoomed-in (~8.0x) blueprint area locator snapshot centered on the pin."""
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

    # Draw subtle targeting crosshair lines so exact point on room/wall is unmistakable
    draw = ImageDraw.Draw(cropped, "RGBA")
    cross_arm = 48
    draw.line([(pin_cx - cross_arm, pin_cy), (pin_cx + cross_arm, pin_cy)], fill=(217, 119, 6, 180), width=2)
    draw.line([(pin_cx, pin_cy - cross_arm), (pin_cx, pin_cy + cross_arm)], fill=(217, 119, 6, 180), width=2)

    _draw_teardrop_pin(cropped, pin_cx, pin_cy, radius=28, pin=pin, draw_callout_tag=True)

    # Subtle frame border + bottom locator caption strip
    draw.rectangle([0, 0, crop_w - 1, crop_h - 1], outline=(24, 24, 27, 255), width=3)
    grid_lbl = pin.get("grid_ref") or pin.get("grid_location") or pin.get("gridLocation") or ""
    bldg_cap = sheet.get("building_name") or sheet.get("building") or ""
    floor_cap = sheet.get("floor_level") or sheet.get("floor") or sheet.get("level") or ""
    loc_bits = [x for x in (bldg_cap, floor_cap) if x]
    if grid_lbl:
        loc_bits.append(f"Grid {grid_lbl}")
    caption = " · ".join(x for x in loc_bits if x) or "Zoomed Blueprint Area"
    cap_font = _get_pil_font(15)
    cb = draw.textbbox((0, 0), caption, font=cap_font)
    cw, ch = (cb[2] - cb[0]) + 20, (cb[3] - cb[1]) + 14
    draw.rounded_rectangle([12, crop_h - ch - 12, 12 + cw, crop_h - 12], radius=6, fill=(24, 24, 27, 225))
    draw.text((22, crop_h - ch - 5 - cb[1]), caption, fill=(255, 255, 255, 255), font=cap_font)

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
    """Generate a detailed architectural punch list report PDF with enlarged blueprint maps and zoomed item locators."""
    try:
        from xml.sax.saxutils import escape
        from reportlab.lib.pagesizes import letter
        from reportlab.lib import colors
        from reportlab.lib.units import inch
        from reportlab.platypus import (
            SimpleDocTemplate, Table, TableStyle, Paragraph,
            Spacer, HRFlowable, KeepTogether, Image as RLImage, PageBreak
        )
        from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
        from reportlab.lib.enums import TA_LEFT, TA_RIGHT
        from PIL import Image as PILImage

        buf = io.BytesIO()
        doc = SimpleDocTemplate(
            buf,
            pagesize=letter,
            leftMargin=0.55 * inch,
            rightMargin=0.55 * inch,
            topMargin=0.5 * inch,
            bottomMargin=0.55 * inch,
        )
        styles = getSampleStyleSheet()
        elements = []
        sheet_cache: dict = {}

        ink = colors.HexColor("#18181B")
        text_sec = colors.HexColor("#3F3F46")
        text_muted = colors.HexColor("#71717A")
        amber = colors.HexColor("#D97706")
        card_header_bg = colors.HexColor("#FAF8F4")
        meta_label_bg = colors.HexColor("#F4F4F5")
        border_col = colors.HexColor("#E2DDD4")
        border_subtle = colors.HexColor("#EDE8DF")
        frame_bg = colors.HexColor("#F8FAFC")

        status_hex_map = {
            "open": "#B91C1C",
            "assigned": "#B45309",
            "in_progress": "#1D4ED8",
            "pending_review": "#7C3AED",
            "in_review": "#7C3AED",
            "closed": "#15803D",
            "resolved": "#15803D",
            "completed": "#15803D",
            "rejected": "#991B1B",
        }
        priority_hex_map = {
            "critical": "#991B1B",
            "urgent": "#991B1B",
            "high": "#C2410C",
            "medium": "#B45309",
            "low": "#475569",
        }

        def _fit_rl_image(raw_bytes: bytes, max_w: float, max_h: float, pil_dims: tuple[int, int] | None = None):
            """Return a proportionally scaled ReportLab Image within (max_w, max_h)."""
            if pil_dims and pil_dims[0] > 0 and pil_dims[1] > 0:
                pw, ph = pil_dims
            else:
                with PILImage.open(io.BytesIO(raw_bytes)) as pil_dim:
                    pw, ph = pil_dim.size
            scale = min(max_w / float(pw or 1), max_h / float(ph or 1))
            disp_w = max(0.4 * inch, pw * scale)
            disp_h = max(0.4 * inch, ph * scale)
            img = RLImage(io.BytesIO(raw_bytes), width=disp_w, height=disp_h)
            img.hAlign = "CENTER"
            return img

        def _fmt_multiline(raw_val: object) -> str:
            return escape(str(raw_val or "")).replace("\r\n", "\n").replace("\n", "<br/>")

        title_style = ParagraphStyle(
            "ReportTitle",
            parent=styles["Title"],
            fontName="Helvetica-Bold",
            fontSize=19,
            leading=23,
            textColor=ink,
            alignment=TA_LEFT,
            spaceAfter=3,
        )
        subtitle_style = ParagraphStyle(
            "ReportSubtitle",
            parent=styles["Normal"],
            fontName="Helvetica",
            fontSize=9.2,
            leading=13,
            textColor=text_muted,
            spaceAfter=8,
        )
        section_style = ParagraphStyle(
            "SectionHeading",
            parent=styles["Heading2"],
            fontName="Helvetica-Bold",
            fontSize=12.5,
            leading=16,
            textColor=ink,
            spaceBefore=4,
            spaceAfter=6,
        )
        sub_section_style = ParagraphStyle(
            "SubSectionHeading",
            parent=styles["Normal"],
            fontName="Helvetica-Bold",
            fontSize=10,
            leading=14,
            textColor=ink,
            spaceBefore=2,
            spaceAfter=4,
        )
        card_title_style = ParagraphStyle(
            "CardTitle",
            parent=styles["Normal"],
            fontName="Helvetica-Bold",
            fontSize=10.5,
            leading=14,
            textColor=ink,
        )
        card_meta_right_style = ParagraphStyle(
            "CardMetaRight",
            parent=styles["Normal"],
            fontName="Helvetica-Bold",
            fontSize=8.5,
            leading=12,
            alignment=TA_RIGHT,
            textColor=text_sec,
        )
        meta_label_style = ParagraphStyle(
            "MetaLabel",
            parent=styles["Normal"],
            fontName="Helvetica-Bold",
            fontSize=8.0,
            leading=11,
            textColor=text_muted,
        )
        meta_val_style = ParagraphStyle(
            "MetaVal",
            parent=styles["Normal"],
            fontName="Helvetica",
            fontSize=8.5,
            leading=11.5,
            textColor=ink,
        )
        body_style = ParagraphStyle(
            "CardBody",
            parent=styles["Normal"],
            fontName="Helvetica",
            fontSize=9.0,
            leading=13.5,
            textColor=text_sec,
        )
        caption_style = ParagraphStyle(
            "VisualCaption",
            parent=styles["Normal"],
            fontName="Helvetica-Bold",
            fontSize=8.0,
            leading=11,
            textColor=text_muted,
            spaceAfter=4,
        )
        legend_header_style = ParagraphStyle(
            "LegendHeader",
            parent=styles["Normal"],
            fontName="Helvetica-Bold",
            fontSize=7.8,
            leading=10,
            textColor=colors.white,
        )
        legend_cell_style = ParagraphStyle(
            "LegendCell",
            parent=styles["Normal"],
            fontName="Helvetica",
            fontSize=7.8,
            leading=10.5,
            textColor=ink,
        )

        # Header + Scope Banner
        proj_name_raw = str(project.get("name") or "Project")
        proj_code_raw = str(project.get("code") or "PRJ")
        proj_name = escape(proj_name_raw)
        proj_code = escape(proj_code_raw)
        generated_at = datetime.now().strftime("%Y-%m-%d %H:%M")

        scope_parts = [
            f"{len(sheets)} Blueprint Sheet{'s' if len(sheets) != 1 else ''}",
            f"{len(pins)} Punch Item{'s' if len(pins) != 1 else ''}",
        ]
        proj_loc = _format_project_address(project.get("address") or project.get("location"))
        if proj_loc:
            scope_parts.insert(0, proj_loc)
        scope_label = escape(str(project.get("export_scope") or " · ".join(scope_parts)))

        elements.append(Paragraph("Punch List Field Report", title_style))
        elements.append(Paragraph(
            f"<b>{proj_name}</b> &nbsp;·&nbsp; Code: {proj_code} &nbsp;·&nbsp; Generated {generated_at}<br/>"
            f"<b>Scope:</b> {scope_label}",
            subtitle_style,
        ))
        elements.append(HRFlowable(width="100%", thickness=1.5, color=amber))
        elements.append(Spacer(1, 0.14 * inch))

        # Expanded 7-column KPI Summary Strip (total width = 7.40 * inch)
        total = len(pins)
        closed = sum(
            1 for p in pins if (p.get("status") or "").lower() in ("closed", "resolved", "completed")
        )
        open_count = sum(
            1 for p in pins if (p.get("status") or "").lower() in ("open", "assigned")
        )
        in_progress = sum(
            1 for p in pins if (p.get("status") or "").lower() in ("in_progress", "in progress")
        )
        in_review = sum(
            1 for p in pins if "review" in (p.get("status") or "").lower()
        )
        high_crit = sum(
            1 for p in pins if (p.get("priority") or "").lower() in ("high", "critical", "urgent")
        )
        resolution_rate = round(closed / total * 100, 1) if total > 0 else 0

        stat_data = [
            ["Total Items", "Open / Assign", "In Progress", "In Review", "Closed", "High / Crit", "Resolution"],
            [
                str(total),
                str(open_count),
                str(in_progress),
                str(in_review),
                str(closed),
                str(high_crit),
                f"{resolution_rate}%",
            ],
        ]
        stat_table = Table(
            stat_data,
            colWidths=[0.95 * inch, 1.05 * inch, 1.05 * inch, 1.00 * inch, 0.95 * inch, 1.15 * inch, 1.25 * inch],
        )
        stat_table.setStyle(TableStyle([
            ("BACKGROUND", (0, 0), (-1, 0), ink),
            ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
            ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
            ("FONTSIZE", (0, 0), (-1, 0), 8.0),
            ("FONTNAME", (0, 1), (-1, 1), "Helvetica-Bold"),
            ("FONTSIZE", (0, 1), (-1, 1), 11),
            ("TEXTCOLOR", (0, 1), (-1, 1), ink),
            ("ALIGN", (0, 0), (-1, -1), "CENTER"),
            ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
            ("TOPPADDING", (0, 0), (-1, -1), 6),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 6),
            ("BOX", (0, 0), (-1, -1), 0.6, border_col),
            ("INNERGRID", (0, 0), (-1, -1), 0.4, border_col),
            ("BACKGROUND", (0, 1), (-1, 1), card_header_bg),
        ]))
        elements.append(stat_table)
        elements.append(Spacer(1, 0.18 * inch))

        # Build sheets lookup
        sheet_map = {s["id"]: s for s in sheets if s.get("id")}

        # 1. Full Blueprint Pin Maps + Pin Reference Legend Table (placed up front for building-level orientation)
        if sheets:
            elements.append(Paragraph("Blueprint Pin Maps — Building & Sheet Overview", section_style))

            for idx, sheet in enumerate(sheets):
                sheet_pins = sorted(
                    [p for p in pins if p.get("sheet_id") == sheet.get("id")],
                    key=lambda p: (p.get("item_number") or 0, str(p.get("id") or "")),
                )
                png_bytes = _render_sheet_with_pins_png(
                    sheet,
                    sheet_pins,
                    max_width=2000,
                    sheet_cache=sheet_cache,
                )
                sheet_img = _fit_rl_image(png_bytes, max_w=7.2 * inch, max_h=5.8 * inch)
                _, _, head_lead, head_rest = _format_sheet_display(sheet)
                s_lead = escape(head_lead)
                s_meta = f" &nbsp;—&nbsp; {escape(head_rest)}" if head_rest else ""

                img_frame = Table([[sheet_img]], colWidths=[7.4 * inch])
                img_frame.setStyle(TableStyle([
                    ("BACKGROUND", (0, 0), (-1, -1), frame_bg),
                    ("BOX", (0, 0), (-1, -1), 0.8, border_col),
                    ("ALIGN", (0, 0), (-1, -1), "CENTER"),
                    ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
                    ("TOPPADDING", (0, 0), (-1, -1), 6),
                    ("BOTTOMPADDING", (0, 0), (-1, -1), 6),
                    ("LEFTPADDING", (0, 0), (-1, -1), 6),
                    ("RIGHTPADDING", (0, 0), (-1, -1), 6),
                ]))

                elements.append(KeepTogether([
                    Paragraph(
                        f"<b>{s_lead}</b>{s_meta} "
                        f"<font color='#71717A'>({len(sheet_pins)} pinned item{'s' if len(sheet_pins) != 1 else ''})</font>",
                        sub_section_style,
                    ),
                    img_frame,
                    Spacer(1, 0.1 * inch),
                ]))

                if sheet_pins:
                    legend_rows = [[
                        Paragraph("Pin #", legend_header_style),
                        Paragraph("Punch Title", legend_header_style),
                        Paragraph("Trade / Disc.", legend_header_style),
                        Paragraph("Location & Coords", legend_header_style),
                        Paragraph("Priority", legend_header_style),
                        Paragraph("Status", legend_header_style),
                        Paragraph("Assignee", legend_header_style),
                    ]]
                    for sp in sheet_pins:
                        sp_num = escape(str(sp.get("item_number") or "—"))
                        sp_title = escape(str(sp.get("title") or "Untitled"))
                        sp_disc = str(sp.get("discipline") or "General").strip().capitalize()
                        sp_trade = str(sp.get("trade") or sp.get("trade_code") or "").strip()
                        sp_trade_lbl = escape(f"{sp_trade} · {sp_disc}" if sp_trade else sp_disc)

                        sp_loc_parts = [
                            str(sp.get("room_location") or sp.get("location") or "").strip(),
                            str(sp.get("grid_ref") or sp.get("zone") or "").strip(),
                        ]
                        sp_loc_base = ", ".join([x for x in sp_loc_parts if x]) or "Field Location"
                        x_raw = sp.get("x") if sp.get("x") is not None else sp.get("x_pct")
                        y_raw = sp.get("y") if sp.get("y") is not None else sp.get("y_pct")
                        x_pct = _norm_pct(x_raw, 0.5) * 100.0
                        y_pct = _norm_pct(y_raw, 0.5) * 100.0
                        sp_loc = escape(f"{sp_loc_base} ({x_pct:.0f}%, {y_pct:.0f}%)")

                        sp_prio_raw = str(sp.get("priority") or "medium").lower()
                        sp_prio_hex = priority_hex_map.get(sp_prio_raw, "#3F3F46")
                        sp_prio = f"<font color='{sp_prio_hex}'><b>{escape(sp_prio_raw.upper())}</b></font>"

                        sp_stat_raw = str(sp.get("status") or "open").lower()
                        sp_stat_hex = status_hex_map.get(sp_stat_raw, "#3F3F46")
                        sp_stat = f"<font color='{sp_stat_hex}'><b>{escape(format_status_label(sp_stat_raw))}</b></font>"

                        sp_assign = escape(str(
                            sp.get("assigned_subcontractor_name")
                            or sp.get("assigned_to_company")
                            or sp.get("assigned_to_name")
                            or sp.get("assigned_contractor_name")
                            or "Unassigned"
                        ))

                        legend_rows.append([
                            Paragraph(f"<b>#{sp_num}</b>", legend_cell_style),
                            Paragraph(sp_title, legend_cell_style),
                            Paragraph(sp_trade_lbl, legend_cell_style),
                            Paragraph(sp_loc, legend_cell_style),
                            Paragraph(sp_prio, legend_cell_style),
                            Paragraph(sp_stat, legend_cell_style),
                            Paragraph(sp_assign, legend_cell_style),
                        ])

                    legend_table = Table(
                        legend_rows,
                        colWidths=[0.52 * inch, 1.98 * inch, 1.00 * inch, 1.48 * inch, 0.72 * inch, 0.80 * inch, 0.90 * inch],
                        repeatRows=1,
                    )
                    legend_style_cmds = [
                        ("BACKGROUND", (0, 0), (-1, 0), ink),
                        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
                        ("TOPPADDING", (0, 0), (-1, -1), 4.5),
                        ("BOTTOMPADDING", (0, 0), (-1, -1), 4.5),
                        ("LEFTPADDING", (0, 0), (-1, -1), 5),
                        ("RIGHTPADDING", (0, 0), (-1, -1), 5),
                        ("BOX", (0, 0), (-1, -1), 0.6, border_col),
                        ("INNERGRID", (0, 0), (-1, -1), 0.35, border_subtle),
                    ]
                    for r_idx in range(1, len(legend_rows)):
                        bg = card_header_bg if r_idx % 2 == 1 else colors.white
                        legend_style_cmds.append(("BACKGROUND", (0, r_idx), (-1, r_idx), bg))
                    legend_table.setStyle(TableStyle(legend_style_cmds))
                    elements.append(legend_table)
                else:
                    elements.append(Paragraph(
                        "<i>No punch pins recorded on this sheet for the active scope.</i>",
                        body_style,
                    ))

                elements.append(Spacer(1, 0.2 * inch))
                if idx < len(sheets) - 1:
                    elements.append(PageBreak())

        # 2. Detailed Punch Item Breakdown Cards
        if pins:
            if sheets:
                elements.append(PageBreak())
            item_label = "Detailed Punch Item (1)" if len(pins) == 1 else f"Detailed Punch Items ({len(pins)})"
            elements.append(Paragraph(item_label, section_style))

            sorted_pins = sorted(
                pins,
                key=lambda p: (p.get("item_number") or 0, str(p.get("id") or "")),
            )
            for p_idx, pin in enumerate(sorted_pins):
                sheet = sheet_map.get(pin.get("sheet_id", ""), {})
                item_num = escape(str(pin.get("item_number", "") or "—"))
                title = escape(str(pin.get("title") or "Untitled Item"))

                status_raw = str(pin.get("status") or "open").lower()
                status_text = escape(format_status_label(status_raw))
                status_hex = status_hex_map.get(status_raw, "#3F3F46")

                priority_raw = str(pin.get("priority") or "medium").lower()
                priority_text = escape(priority_raw.upper())
                priority_hex = priority_hex_map.get(priority_raw, "#3F3F46")

                discipline_raw = str(pin.get("discipline") or "General").strip()
                discipline_text = escape(discipline_raw.capitalize() if discipline_raw else "General")
                trade_raw = str(pin.get("trade") or pin.get("trade_code") or "").strip()
                trade_display = f"{discipline_text} ({escape(trade_raw)})" if trade_raw else discipline_text

                raw_sheet_label, raw_bldg_floor, _, _ = _format_sheet_display(sheet, pin)
                sheet_label = escape(raw_sheet_label)
                bldg_floor = escape(raw_bldg_floor)

                room_val = str(pin.get("room_location") or pin.get("location") or "").strip()
                grid_val = str(pin.get("grid_ref") or pin.get("grid_location") or pin.get("zone") or "").strip()
                x_raw = pin.get("x") if pin.get("x") is not None else pin.get("x_pct")
                y_raw = pin.get("y") if pin.get("y") is not None else pin.get("y_pct")
                x_pct = _norm_pct(x_raw, 0.5) * 100.0
                y_pct = _norm_pct(y_raw, 0.5) * 100.0
                loc_parts = [x for x in (room_val, grid_val) if x]
                loc_base = ", ".join(loc_parts) if loc_parts else (raw_sheet_label or "Field Location")
                room_grid_coords = escape(f"{loc_base} · X {x_pct:.1f}%, Y {y_pct:.1f}%")

                sub_val = str(
                    pin.get("assigned_subcontractor_name")
                    or pin.get("assigned_to_company")
                    or "—"
                )
                gc_val = str(
                    pin.get("assigned_contractor_name")
                    or pin.get("assigned_to_name")
                    or "Unassigned"
                )
                reporter_val = str(pin.get("created_by_name") or pin.get("reporter_name") or "Project Team")
                created_val = str(pin.get("created_at") or "—")[:10]
                due_val = str(pin.get("due_date") or "—")[:10]
                closed_val = str(pin.get("closed_at") or pin.get("resolved_at") or "")[:10]
                schedule_text = f"Created {created_val} · Due {due_val}"
                if closed_val:
                    schedule_text += f" · Closed {closed_val}"

                header_left = Paragraph(f"#{item_num} — {title}", card_title_style)
                header_right = Paragraph(
                    f"<font color='{status_hex}'>{status_text}</font> &nbsp;·&nbsp; "
                    f"<font color='{priority_hex}'>{priority_text}</font>",
                    card_meta_right_style,
                )

                # Structured 4-column metadata grid (total width = 7.40 * inch)
                meta_rows = [
                    [
                        Paragraph("Sheet", meta_label_style),
                        Paragraph(sheet_label, meta_val_style),
                        Paragraph("Discipline / Trade", meta_label_style),
                        Paragraph(trade_display, meta_val_style),
                    ],
                    [
                        Paragraph("Building / Floor", meta_label_style),
                        Paragraph(bldg_floor, meta_val_style),
                        Paragraph("Location & Coords", meta_label_style),
                        Paragraph(room_grid_coords, meta_val_style),
                    ],
                    [
                        Paragraph("Assigned Sub", meta_label_style),
                        Paragraph(escape(sub_val), meta_val_style),
                        Paragraph("Contractor / Lead", meta_label_style),
                        Paragraph(escape(gc_val), meta_val_style),
                    ],
                    [
                        Paragraph("Reported By", meta_label_style),
                        Paragraph(escape(reporter_val), meta_val_style),
                        Paragraph("Timeline", meta_label_style),
                        Paragraph(escape(schedule_text), meta_val_style),
                    ],
                ]
                meta_table = Table(
                    meta_rows,
                    colWidths=[1.15 * inch, 2.55 * inch, 1.25 * inch, 2.45 * inch],
                )
                meta_table.setStyle(TableStyle([
                    ("BACKGROUND", (0, 0), (0, -1), meta_label_bg),
                    ("BACKGROUND", (2, 0), (2, -1), meta_label_bg),
                    ("BACKGROUND", (1, 0), (1, -1), colors.white),
                    ("BACKGROUND", (3, 0), (3, -1), colors.white),
                    ("VALIGN", (0, 0), (-1, -1), "TOP"),
                    ("TOPPADDING", (0, 0), (-1, -1), 4.5),
                    ("BOTTOMPADDING", (0, 0), (-1, -1), 4.5),
                    ("LEFTPADDING", (0, 0), (-1, -1), 6),
                    ("RIGHTPADDING", (0, 0), (-1, -1), 6),
                    ("BOX", (0, 0), (-1, -1), 0.6, border_col),
                    ("INNERGRID", (0, 0), (-1, -1), 0.4, border_subtle),
                ]))

                card_header_table = Table(
                    [[header_left, header_right]],
                    colWidths=[5.15 * inch, 2.25 * inch],
                )
                card_header_table.setStyle(TableStyle([
                    ("BACKGROUND", (0, 0), (-1, 0), card_header_bg),
                    ("BOX", (0, 0), (-1, -1), 0.6, border_col),
                    ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
                    ("TOPPADDING", (0, 0), (-1, -1), 6.5),
                    ("BOTTOMPADDING", (0, 0), (-1, -1), 6.5),
                    ("LEFTPADDING", (0, 0), (-1, -1), 8),
                    ("RIGHTPADDING", (0, 0), (-1, -1), 8),
                ]))

                # Description & Remediation Notes
                desc_blocks = []
                desc_raw = (pin.get("description") or "").strip()
                remed_raw = (pin.get("remediation_notes") or pin.get("resolution_notes") or "").strip()
                if desc_raw:
                    desc_blocks.append(f"<b>Field Description:</b><br/>{_fmt_multiline(desc_raw)}")
                if remed_raw:
                    desc_blocks.append(f"<b>Resolution / Action Taken:</b><br/>{_fmt_multiline(remed_raw)}")
                if not desc_blocks:
                    desc_blocks.append("<b>Field Description:</b> <i>No additional description provided.</i>")

                desc_table = Table(
                    [[Paragraph("<br/><br/>".join(desc_blocks), body_style)]],
                    colWidths=[7.4 * inch],
                )
                desc_table.setStyle(TableStyle([
                    ("BACKGROUND", (0, 0), (-1, -1), colors.white),
                    ("BOX", (0, 0), (-1, -1), 0.6, border_col),
                    ("TOPPADDING", (0, 0), (-1, -1), 7),
                    ("BOTTOMPADDING", (0, 0), (-1, -1), 7),
                    ("LEFTPADDING", (0, 0), (-1, -1), 8),
                    ("RIGHTPADDING", (0, 0), (-1, -1), 8),
                ]))

                # Visual Evidence Row: Zoomed Blueprint Crop (Left) + Field Photo(s) (Right)
                zoom_level = 8.0
                zoom_png = _render_pin_zoom_crop_png(
                    sheet,
                    pin,
                    crop_w=880,
                    crop_h=560,
                    zoom=zoom_level,
                    sheet_cache=sheet_cache,
                )
                zoom_rl = _fit_rl_image(zoom_png, max_w=3.45 * inch, max_h=2.2 * inch)
                left_visual_flow = [
                    Paragraph(f"Blueprint Zoom Locator (~{zoom_level:.1f}x) — Pin #{item_num}", caption_style),
                    zoom_rl,
                ]

                loaded_photos = []
                for ph in (pin.get("photos") or [])[:4]:
                    if not isinstance(ph, dict):
                        continue
                    src = ph.get("url") or ph.get("file_url") or ph.get("image_url") or ph.get("path") or ph.get("photo_url")
                    if not src:
                        continue
                    loaded = _load_reportlab_photo_bytes(str(src))
                    if loaded:
                        loaded_photos.append((ph, loaded))

                if loaded_photos:
                    ph_meta, (ph_bytes, ph_w, ph_h) = loaded_photos[0]
                    stage_tag = str(ph_meta.get("photo_type") or ph_meta.get("type") or ph_meta.get("stage") or "Field Photo").upper()
                    ph_cap = str(ph_meta.get("caption") or "").strip()
                    right_label = f"Inspection Photo [{escape(stage_tag)}]"
                    if ph_cap:
                        right_label += f" — {escape(ph_cap[:45])}"
                    ph_rl = _fit_rl_image(ph_bytes, max_w=3.45 * inch, max_h=2.2 * inch, pil_dims=(ph_w, ph_h))
                    right_visual_flow = [
                        Paragraph(right_label, caption_style),
                        ph_rl,
                    ]
                else:
                    right_visual_flow = [
                        Paragraph("Inspection Photos", caption_style),
                        Paragraph(
                            "<font color='#71717A'><i>No field photos attached to this punch item.</i></font>",
                            body_style,
                        ),
                    ]

                visual_table = Table(
                    [[left_visual_flow, right_visual_flow]],
                    colWidths=[3.7 * inch, 3.7 * inch],
                )
                visual_table.setStyle(TableStyle([
                    ("BACKGROUND", (0, 0), (-1, -1), frame_bg),
                    ("BOX", (0, 0), (-1, -1), 0.6, border_col),
                    ("LINEBEFORE", (1, 0), (1, 0), 0.5, border_subtle),
                    ("VALIGN", (0, 0), (-1, -1), "TOP"),
                    ("TOPPADDING", (0, 0), (-1, -1), 6),
                    ("BOTTOMPADDING", (0, 0), (-1, -1), 7),
                    ("LEFTPADDING", (0, 0), (-1, -1), 7),
                    ("RIGHTPADDING", (0, 0), (-1, -1), 7),
                ]))

                # Optional Additional Photos Strip (photos 2..4)
                extra_photos_table = None
                if len(loaded_photos) > 1:
                    extra_cells = []
                    for ph_meta, (ph_bytes, ph_w, ph_h) in loaded_photos[1:4]:
                        stage_tag = str(ph_meta.get("photo_type") or ph_meta.get("type") or ph_meta.get("stage") or "Photo").upper()
                        extra_rl = _fit_rl_image(ph_bytes, max_w=2.25 * inch, max_h=1.45 * inch, pil_dims=(ph_w, ph_h))
                        extra_cells.append([
                            Paragraph(f"[{escape(stage_tag)}]", caption_style),
                            extra_rl,
                        ])
                    while len(extra_cells) < 3:
                        extra_cells.append([Paragraph("", caption_style)])
                    extra_photos_table = Table(
                        [extra_cells],
                        colWidths=[2.466 * inch, 2.466 * inch, 2.468 * inch],
                    )
                    extra_photos_table.setStyle(TableStyle([
                        ("BACKGROUND", (0, 0), (-1, -1), colors.white),
                        ("BOX", (0, 0), (-1, -1), 0.6, border_col),
                        ("INNERGRID", (0, 0), (-1, -1), 0.4, border_subtle),
                        ("VALIGN", (0, 0), (-1, -1), "TOP"),
                        ("TOPPADDING", (0, 0), (-1, -1), 5),
                        ("BOTTOMPADDING", (0, 0), (-1, -1), 6),
                        ("LEFTPADDING", (0, 0), (-1, -1), 5),
                        ("RIGHTPADDING", (0, 0), (-1, -1), 5),
                    ]))

                # Optional Recent Comments / Inspection Log
                comments_table = None
                raw_comments = [c for c in (pin.get("comments") or []) if isinstance(c, dict)]
                if raw_comments:
                    comment_lines = []
                    for c_item in raw_comments[-4:]:
                        c_author = escape(str(c_item.get("author_name") or c_item.get("user_name") or "Reviewer"))
                        c_date = escape(str(c_item.get("created_at") or "")[:10])
                        c_body = _fmt_multiline(c_item.get("body") or c_item.get("content") or c_item.get("comment") or "")
                        if c_body:
                            date_part = f" ({c_date})" if c_date else ""
                            comment_lines.append(f"• <b>{c_author}</b>{date_part}: {c_body}")
                    if comment_lines:
                        comments_table = Table(
                            [[Paragraph("<b>Recent Field Comments:</b><br/>" + "<br/>".join(comment_lines), body_style)]],
                            colWidths=[7.4 * inch],
                        )
                        comments_table.setStyle(TableStyle([
                            ("BACKGROUND", (0, 0), (-1, -1), card_header_bg),
                            ("BOX", (0, 0), (-1, -1), 0.6, border_col),
                            ("TOPPADDING", (0, 0), (-1, -1), 6),
                            ("BOTTOMPADDING", (0, 0), (-1, -1), 6),
                            ("LEFTPADDING", (0, 0), (-1, -1), 8),
                            ("RIGHTPADDING", (0, 0), (-1, -1), 8),
                        ]))

                # Keep card header + metadata always together; keep visual block together if compact so ReportLab never overflows frame height
                top_group = [card_header_table, meta_table]
                if len(desc_raw) + len(remed_raw) <= 550 and extra_photos_table is None and comments_table is None:
                    elements.append(KeepTogether(top_group + [desc_table, visual_table]))
                else:
                    elements.append(KeepTogether(top_group))
                    elements.append(desc_table)
                    elements.append(KeepTogether([visual_table]))
                    if extra_photos_table is not None:
                        elements.append(KeepTogether([extra_photos_table]))
                    if comments_table is not None:
                        elements.append(KeepTogether([comments_table]))

                if p_idx < len(sorted_pins) - 1:
                    elements.append(Spacer(1, 0.18 * inch))
        else:
            elements.append(Paragraph("No punch items match the selected scope.", body_style))

        def _draw_page_footer(canvas, doc_obj):
            canvas.saveState()
            canvas.setStrokeColor(border_col)
            canvas.setLineWidth(0.5)
            canvas.line(0.55 * inch, 0.40 * inch, 7.95 * inch, 0.40 * inch)
            canvas.setFont("Helvetica", 7.8)
            canvas.setFillColor(text_muted)
            footer_left = f"{proj_code_raw} — {proj_name_raw} · Field Punch List Report"
            canvas.drawString(0.55 * inch, 0.25 * inch, footer_left[:85])
            canvas.drawRightString(7.95 * inch, 0.25 * inch, f"Page {doc_obj.page}")
            canvas.restoreState()

        doc.build(elements, onFirstPage=_draw_page_footer, onLaterPages=_draw_page_footer)
        return buf.getvalue()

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
        ("Site Address", project.get("address") or "—"),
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
