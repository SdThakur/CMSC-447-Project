"""services/punch_report.py — the punch list PDF report (GET .../export/punch-report).

Layout, on US Letter:
  * page 1: title, project facts, status counts, then for each sheet the floor plan
    with pins, a legend and a table of that sheet's items;
  * "Item details": one card per item with its fields, a close-up of the plan,
    photos, status history and comments;
  * every page: a footer with the project, the export time and "Page X of Y".

Pins are drawn like the app's viewer (components/viewer/PinLayer.css): a white disc
with a redline outline and a trade-coloured ring, a trade tag, solid red when critical
and still open, and a dashed grey outline once resolved. Colours come from the app's
theme (frontend/src/styles/theme.css) so the printout matches the screen.
"""
from __future__ import annotations

import io
from datetime import date, datetime, timezone
from xml.sax.saxutils import escape

# ---------------------------------------------------------------------------
# Palette (frontend/src/styles/theme.css)
# ---------------------------------------------------------------------------

GRAPHITE = "#22282B"
GRAPHITE_80 = "#3A4246"
GRAPHITE_60 = "#4A5256"
GRAPHITE_45 = "#5F676B"
GRAPHITE_14 = "#D3D8D6"
GRAPHITE_08 = "#E6E9E8"
VELLUM = "#F2F4F3"
REDLINE = "#C4122F"
HIVIS_INK = "#B34A00"

# Status groups as the app shows them (ui/Chip.jsx PUNCH_STATUS).
STATUS_GROUPS = {
    "open": ("Open", "#1D5FA6", "#E7F0FA"),
    "progress": ("In progress", "#8A5A00", "#FFF4D6"),
    "review": ("In review", "#6D28D9", "#EDE9FE"),
    "resolved": ("Resolved", "#15803D", "#DCFCE7"),
}
_STATUS_TO_GROUP = {
    "open": "open", "assigned": "open", "rejected": "open", "reopened": "open", "pending": "open",
    "in progress": "progress",
    "in review": "review", "pending review": "review",
    "submitted for contractor review": "review", "submitted for admin review": "review",
    "resolved": "resolved", "closed": "resolved", "completed": "resolved",
    "verified": "resolved", "approved": "resolved",
}
_STATUS_DETAIL = {
    "submitted for contractor review": "In review (contractor)",
    "submitted for admin review": "In review (admin)",
    "closed": "Closed",
    "rejected": "Sent back",
    "assigned": "Assigned",
}

PRIORITY_STYLE = {
    "critical": ("Critical", REDLINE),
    "urgent": ("Critical", REDLINE),
    "high": ("High", HIVIS_INK),
    "medium": ("Medium", GRAPHITE_60),
    "low": ("Low", GRAPHITE_45),
}

# Trade codes and colours (frontend/src/data/mockData.js TRADES).
TRADES = {
    "MP": ("Mechanical / plumbing", "#0369A1"),
    "AC": ("Architectural / finishes", "#4F46E5"),
    "EL": ("Electrical", "#A16207"),
    "FP": ("Fire protection", "#B91C1C"),
    "ST": ("Structural", "#7C3AED"),
    "GL": ("Glazing / curtainwall", "#0F766E"),
    "DW": ("Drywall / partitions", "#C2410C"),
    "FL": ("Flooring", "#15803D"),
}
_TRADE_WORDS = (
    ("mechanical", "MP"), ("plumbing", "MP"), ("hvac", "MP"),
    ("architectural", "AC"), ("finish", "AC"),
    ("electrical", "EL"),
    ("fire", "FP"),
    ("structural", "ST"),
    ("glazing", "GL"), ("curtain", "GL"),
    ("drywall", "DW"), ("partition", "DW"),
    ("flooring", "FL"), ("screed", "FL"),
)


# ---------------------------------------------------------------------------
# Small helpers
# ---------------------------------------------------------------------------

def _word(value) -> str:
    return " ".join(str(value or "").strip().lower().replace("_", " ").split())


def status_group(status) -> str:
    return _STATUS_TO_GROUP.get(_word(status), "open")


def status_label(status) -> str:
    """Short label for a status, e.g. 'In progress' or 'In review (admin)'."""
    key = _word(status)
    return _STATUS_DETAIL.get(key) or STATUS_GROUPS[status_group(status)][0]


def priority_style(priority) -> tuple[str, str]:
    key = _word(priority) or "medium"
    return PRIORITY_STYLE.get(key, (key.capitalize(), GRAPHITE_60))


def trade_code(pin: dict) -> str:
    raw = str(pin.get("stamp_initials") or pin.get("trade_code") or pin.get("trade") or "").strip().upper()
    if raw in TRADES:
        return raw
    disc = _word(pin.get("discipline"))
    for needle, code in _TRADE_WORDS:
        if needle in disc:
            return code
    return raw[:3] if raw else ""


def trade_name(pin: dict) -> str:
    disc = str(pin.get("discipline") or "").strip()
    if disc:
        return disc[:1].upper() + disc[1:]
    code = trade_code(pin)
    return TRADES.get(code, ("",))[0]


def trade_color(code: str) -> str:
    return TRADES.get(code, ("", GRAPHITE_45))[1]


def is_resolved(pin: dict) -> bool:
    return status_group(pin.get("status")) == "resolved"


def is_critical_open(pin: dict) -> bool:
    return _word(pin.get("priority")) in ("critical", "urgent") and not is_resolved(pin)


def _parse_dt(value) -> datetime | None:
    if not value:
        return None
    if isinstance(value, datetime):
        return value if value.tzinfo else value.replace(tzinfo=timezone.utc)
    if isinstance(value, date):
        return datetime(value.year, value.month, value.day, tzinfo=timezone.utc)
    text = str(value).strip()
    if not text:
        return None
    try:
        parsed = datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError:
        try:
            parsed = datetime.strptime(text[:10], "%Y-%m-%d")
        except ValueError:
            return None
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)


def fmt_date(value, fallback: str = "") -> str:
    parsed = _parse_dt(value)
    return f"{parsed.day} {parsed.strftime('%b %Y')}" if parsed else fallback


def is_overdue(pin: dict, today: date) -> bool:
    due = _parse_dt(pin.get("due_date"))
    return bool(due) and not is_resolved(pin) and due.date() < today


def item_number(pin: dict) -> str:
    num = pin.get("item_number")
    return f"#{num}" if num not in (None, "") else "#—"


def assignee_text(pin: dict) -> str:
    person = str(pin.get("assigned_to_name") or "").strip()
    company = str(
        pin.get("assigned_subcontractor_name")
        or pin.get("assigned_to_company")
        or pin.get("assigned_contractor_name")
        or ""
    ).strip()
    if person.lower() == "unassigned":
        person = ""
    if person and company and person.lower() != company.lower():
        return f"{person}, {company}"
    return person or company or "Unassigned"


def location_text(pin: dict, include_place: bool = True, building_floor: str = "") -> str:
    parts = []
    if include_place and building_floor:
        parts.append(building_floor)
    room = str(pin.get("room_location") or pin.get("location") or pin.get("zone") or "").strip()
    if room:
        parts.append(room)
    grid = str(pin.get("grid_location") or pin.get("grid_ref") or "").strip()
    if grid:
        parts.append(grid if grid.lower().startswith("grid") else f"grid {grid}")
    return ", ".join(parts)


# ---------------------------------------------------------------------------
# Pin drawing (Pillow)
# ---------------------------------------------------------------------------

def _rgb(hex_color: str, alpha: int = 255) -> tuple[int, int, int, int]:
    h = hex_color.lstrip("#")
    return int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16), alpha


def _dashed_ring(draw, box, color, width, dashes: int = 12):
    step = 360.0 / dashes
    for i in range(dashes):
        start = i * step
        draw.arc(box, start, start + step * 0.6, fill=color, width=width)


def draw_plan_pin(img, px: int, py: int, radius: int, pin: dict, font_loader) -> None:
    """Draw one pin whose stem ends exactly at (px, py), in the app's pin style."""
    from PIL import ImageDraw

    w, h = img.size
    draw = ImageDraw.Draw(img, "RGBA")
    resolved = is_resolved(pin)
    critical = is_critical_open(pin)
    code = trade_code(pin)
    ring_hex = GRAPHITE_45 if resolved else trade_color(code)
    outline_hex = GRAPHITE_45 if resolved else REDLINE

    border = max(2, round(radius * 0.16))
    ring = max(2, round(radius * 0.2))
    stem = round(radius * 1.25)
    tip_x = max(2, min(w - 3, px))
    tip_y = max(2, min(h - 3, py))
    outer = radius + ring
    cx = max(outer + 2, min(w - outer - 2, tip_x))
    cy = max(outer + 2, tip_y - stem - radius)

    # Stem and anchor dot at the exact spot.
    stem_w = max(2, round(radius * 0.12))
    draw.line([(cx, cy + radius), (tip_x, tip_y)], fill=_rgb(GRAPHITE), width=stem_w)
    dot = max(3, round(radius * 0.2))
    draw.ellipse([tip_x - dot, tip_y - dot, tip_x + dot, tip_y + dot],
                 fill=_rgb(outline_hex), outline=_rgb("#FFFFFF"), width=max(1, dot // 3))

    # Soft shadow, trade ring, white gap, disc.
    shadow = max(2, radius // 8)
    draw.ellipse([cx - outer, cy - outer + shadow, cx + outer, cy + outer + shadow], fill=(34, 40, 43, 60))
    draw.ellipse([cx - outer, cy - outer, cx + outer, cy + outer], fill=_rgb(ring_hex))
    gap = max(1, round(radius * 0.08))
    draw.ellipse([cx - radius - gap, cy - radius - gap, cx + radius + gap, cy + radius + gap], fill=_rgb("#FFFFFF"))
    fill_hex = REDLINE if critical else "#FFFFFF"
    head_box = [cx - radius, cy - radius, cx + radius, cy + radius]
    draw.ellipse(head_box, fill=_rgb(fill_hex))
    inner_box = [cx - radius + border // 2, cy - radius + border // 2, cx + radius - border // 2, cy + radius - border // 2]
    if resolved:
        _dashed_ring(draw, inner_box, _rgb(GRAPHITE_45), border)
    else:
        draw.ellipse(inner_box, outline=_rgb(outline_hex), width=border)

    # Item number.
    label = str(pin.get("item_number") or "")
    text_hex = "#FFFFFF" if critical else (GRAPHITE_45 if resolved else REDLINE)
    size = max(9, round(radius * (0.95 if len(label) <= 2 else 0.78 if len(label) == 3 else 0.62)))
    font = font_loader(size)
    tb = draw.textbbox((0, 0), label, font=font)
    draw.text((cx - (tb[2] - tb[0]) / 2 - tb[0], cy - (tb[3] - tb[1]) / 2 - tb[1]), label,
              fill=_rgb(text_hex), font=font)

    # Trade tag at the lower right of the head.
    if code:
        tag_font = font_loader(max(8, round(radius * 0.62)))
        tt = draw.textbbox((0, 0), code, font=tag_font)
        pad_x, pad_y = max(3, radius // 5), max(2, radius // 9)
        tw, th = (tt[2] - tt[0]) + pad_x * 2, (tt[3] - tt[1]) + pad_y * 2
        x1 = min(w - tw - 2, cx + round(radius * 0.45))
        y1 = min(h - th - 2, cy + round(radius * 0.35))
        draw.rounded_rectangle([x1 - 2, y1 - 2, x1 + tw + 2, y1 + th + 2], radius=max(3, th // 3), fill=_rgb("#FFFFFF"))
        draw.rounded_rectangle([x1, y1, x1 + tw, y1 + th], radius=max(2, th // 3), fill=_rgb(ring_hex))
        draw.text((x1 + pad_x - tt[0], y1 + pad_y - tt[1]), code, fill=_rgb("#FFFFFF"), font=tag_font)


def legend_png(pins: list, font_loader, width: int = 2100) -> bytes:
    """A one-line key: pin states, then the trades that appear on this sheet."""
    from PIL import Image, ImageDraw

    height = 120
    img = Image.new("RGB", (width, height), "white")
    draw = ImageDraw.Draw(img)
    text_font = font_loader(34)
    x = 10
    r = 22
    samples = [
        ("Open", {"item_number": "", "status": "open", "priority": "medium", "stamp_initials": ""}),
        ("Critical, not resolved", {"item_number": "", "status": "open", "priority": "critical", "stamp_initials": ""}),
        ("Resolved", {"item_number": "", "status": "resolved", "priority": "medium", "stamp_initials": ""}),
    ]
    for label, sample in samples:
        draw_plan_pin(img, x + r + 6, height - 18, r, sample, font_loader)
        x += r * 2 + 26
        draw.text((x, 30), label, fill=_rgb(GRAPHITE_60), font=text_font)
        x += draw.textlength(label, font=text_font) + 50

    codes = []
    for pin in pins:
        code = trade_code(pin)
        if code in TRADES and code not in codes:
            codes.append(code)
    for code in codes:
        name, color = TRADES[code]
        sw = 30
        draw.rounded_rectangle([x, 34, x + sw * 2, 34 + sw + 4], radius=8, fill=_rgb(color))
        tag_font = font_loader(24)
        tw = draw.textlength(code, font=tag_font)
        draw.text((x + sw - tw / 2, 37), code, fill="white", font=tag_font)
        x += sw * 2 + 12
        draw.text((x, 30), name, fill=_rgb(GRAPHITE_60), font=text_font)
        x += draw.textlength(name, font=text_font) + 44
        if x > width - 200:
            break

    img = img.crop((0, 0, min(width, int(x) + 10), height))
    out = io.BytesIO()
    img.save(out, format="PNG", optimize=True)
    return out.getvalue()


# ---------------------------------------------------------------------------
# Report
# ---------------------------------------------------------------------------

def build_punch_report(project: dict, pins: list, sheets: list, audit_logs: list, helpers) -> bytes:
    """Build the PDF. `helpers` is services.export (image loading and label helpers)."""
    from reportlab.lib import colors
    from reportlab.lib.enums import TA_RIGHT
    from reportlab.lib.pagesizes import letter
    from reportlab.lib.styles import ParagraphStyle
    from reportlab.lib.units import inch
    from reportlab.pdfgen import canvas as rl_canvas
    from reportlab.platypus import (
        CondPageBreak, Image as RLImage, KeepTogether, Paragraph,
        SimpleDocTemplate, Spacer, Table, TableStyle,
    )
    from PIL import Image as PILImage

    C = colors.HexColor
    page_w, page_h = letter
    margin_x = 0.6 * inch
    content_w = page_w - 2 * margin_x
    now = datetime.now(timezone.utc)
    today = now.date()
    sheet_cache: dict = {}
    font_loader = helpers._get_pil_font

    project_name = str(project.get("name") or "Project").strip()
    project_code = str(project.get("code") or "").strip()
    address = helpers._format_project_address(project.get("address") or project.get("location"))
    generated = f"{now.day} {now.strftime('%b %Y, %H:%M')} UTC"

    # -- Text styles ---------------------------------------------------------
    def style(name, size, leading=None, color=GRAPHITE, bold=False, **kw):
        return ParagraphStyle(
            name, fontName="Helvetica-Bold" if bold else "Helvetica", fontSize=size,
            leading=leading or round(size * 1.3, 1), textColor=C(color), **kw,
        )

    s_title = style("title", 24, 28, bold=True)
    s_sub = style("sub", 12, 16, GRAPHITE_60)
    s_h1 = style("h1", 15, 19, bold=True, spaceBefore=4, spaceAfter=2)
    s_h2 = style("h2", 12.5, 16, bold=True)
    s_muted = style("muted", 9, 12, GRAPHITE_45)
    s_label = style("label", 8, 10.5, GRAPHITE_45)
    s_value = style("value", 9.5, 12.5)
    s_body = style("body", 9.5, 13.5, GRAPHITE_80)
    s_cell = style("cell", 8.6, 11)
    s_cell_b = style("cellb", 8.6, 11, bold=True)
    s_head = style("head", 8, 10, GRAPHITE_60, bold=True)
    s_num = style("num", 22, 24, bold=True)
    s_card_title = style("cardtitle", 11.5, 14.5, bold=True)

    def P(text, st=s_cell):
        return Paragraph(text, st)

    def esc(value) -> str:
        return escape(str(value or "")).replace("\n", "<br/>")

    def chip(text, fg, bg, size=8.2):
        from reportlab.pdfbase.pdfmetrics import stringWidth

        width = stringWidth(str(text), "Helvetica-Bold", size) + 11
        return Table(
            [[Paragraph(f'<font color="{fg}"><b>{esc(text)}</b></font>', style("chip", size, size + 2.4))]],
            style=TableStyle([
                ("BACKGROUND", (0, 0), (-1, -1), C(bg)),
                ("LEFTPADDING", (0, 0), (-1, -1), 5), ("RIGHTPADDING", (0, 0), (-1, -1), 5),
                ("TOPPADDING", (0, 0), (-1, -1), 1.5), ("BOTTOMPADDING", (0, 0), (-1, -1), 2.5),
                ("ROUNDEDCORNERS", [3, 3, 3, 3]),
            ]),
            colWidths=[width],
            hAlign="LEFT",
        )

    def status_chip(pin, size=8.2):
        _, fg, bg = STATUS_GROUPS[status_group(pin.get("status"))]
        return chip(status_label(pin.get("status")), fg, bg, size)

    def fit_image(raw: bytes, max_w: float, max_h: float):
        with PILImage.open(io.BytesIO(raw)) as im:
            pw, ph = im.size
        scale = min(max_w / float(pw or 1), max_h / float(ph or 1))
        image = RLImage(io.BytesIO(raw), width=pw * scale, height=ph * scale)
        image.hAlign = "LEFT"
        return image

    def plan_png(sheet, sheet_pins, max_width=2200) -> bytes | None:
        try:
            img = helpers._load_cached_sheet_image(sheet, sheet_cache=sheet_cache, min_width=1800, max_width=max_width)
        except Exception:
            return None
        img = img.convert("RGB")
        w, h = img.size
        radius = max(24, min(48, round(w * 0.019)))
        ordered = sorted(sheet_pins, key=lambda p: (not is_resolved(p), is_critical_open(p)))
        for pin in ordered:  # resolved first so open and critical pins sit on top
            px = round(helpers._norm_pct(pin.get("x_pct"), 0.5) * w)
            py = round(helpers._norm_pct(pin.get("y_pct"), 0.5) * h)
            draw_plan_pin(img, px, py, radius, pin, font_loader)
        out = io.BytesIO()
        img.save(out, format="PNG", optimize=True)
        return out.getvalue()

    def closeup_png(sheet, pin) -> bytes | None:
        try:
            return helpers._render_pin_zoom_crop_png(sheet, pin, crop_w=900, crop_h=600, zoom=5.0, sheet_cache=sheet_cache)
        except Exception:
            return None

    # -- Group pins by sheet ---------------------------------------------------
    sheet_by_id = {str(s.get("id")): s for s in sheets if s.get("id") is not None}
    pins_sorted = sorted(pins, key=lambda p: (int(p.get("item_number") or 0) if str(p.get("item_number") or "").isdigit() else 0))
    pins_by_sheet: dict[str, list] = {}
    loose: list = []
    for pin in pins_sorted:
        sid = str(pin.get("sheet_id") or "")
        (pins_by_sheet.setdefault(sid, []) if sid in sheet_by_id else loose).append(pin)

    def place_of(pin) -> tuple[str, str]:
        sheet = sheet_by_id.get(str(pin.get("sheet_id") or ""))
        if not sheet:
            return "", ""
        sheet_lbl, bldg_floor, _, _ = helpers._format_sheet_display(sheet, pin)
        bldg_floor = "" if bldg_floor == "—" else bldg_floor.replace(" — ", ", ")
        return sheet_lbl.split(" — ")[0], bldg_floor

    logs_by_pin: dict[str, list] = {}
    for log in audit_logs or []:
        pid = str(log.get("pin_id") or "")
        if pid:
            logs_by_pin.setdefault(pid, []).append(log)

    story: list = []

    # -- Title and facts -----------------------------------------------------
    story.append(Paragraph("Punch list report", s_title))
    story.append(Spacer(1, 4))
    story.append(Paragraph(esc(" · ".join(x for x in (project_name, project_code) if x)), s_sub))
    story.append(Spacer(1, 12))

    covers = f"{len(pins)} item{'s' if len(pins) != 1 else ''} on {len(pins_by_sheet)} sheet{'s' if len(pins_by_sheet) != 1 else ''}"
    if project.get("export_scope"):
        covers = f"{project.get('export_scope')}: {covers}"
    facts = [("Address", address or "Not set"), ("Covers", covers), ("Exported", generated)]
    fact_rows = [[P(esc(k), s_label), P(esc(v), s_value)] for k, v in facts]
    story.append(Table(fact_rows, colWidths=[0.9 * inch, content_w - 0.9 * inch], hAlign="LEFT", style=TableStyle([
        ("LEFTPADDING", (0, 0), (-1, -1), 0), ("RIGHTPADDING", (0, 0), (-1, -1), 0),
        ("TOPPADDING", (0, 0), (-1, -1), 1.5), ("BOTTOMPADDING", (0, 0), (-1, -1), 1.5),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
    ])))
    story.append(Spacer(1, 14))

    # -- Status counts -------------------------------------------------------
    counts = {key: 0 for key in STATUS_GROUPS}
    for pin in pins:
        counts[status_group(pin.get("status"))] += 1
    tile_cells = []
    for key, (label, fg, bg) in STATUS_GROUPS.items():
        tile_cells.append([[P(str(counts[key]), s_num)], [P(esc(label), style(f"t{key}", 9, 11, fg, bold=True))]])
    tiles = Table([[Table(cell, style=TableStyle([
        ("LEFTPADDING", (0, 0), (-1, -1), 0), ("RIGHTPADDING", (0, 0), (-1, -1), 0),
        ("TOPPADDING", (0, 0), (-1, -1), 0), ("BOTTOMPADDING", (0, 0), (-1, -1), 1),
    ])) for cell in tile_cells]], colWidths=[content_w / 4] * 4)
    tile_style = [
        ("LEFTPADDING", (0, 0), (-1, -1), 10), ("RIGHTPADDING", (0, 0), (-1, -1), 6),
        ("TOPPADDING", (0, 0), (-1, -1), 8), ("BOTTOMPADDING", (0, 0), (-1, -1), 8),
        ("BACKGROUND", (0, 0), (-1, -1), C(VELLUM)),
        ("LINEAFTER", (0, 0), (-2, 0), 2, colors.white),
    ]
    for i, (_, fg, _) in enumerate(STATUS_GROUPS.values()):
        tile_style.append(("LINEABOVE", (i, 0), (i, 0), 3, C(fg)))
    tiles.setStyle(TableStyle(tile_style))
    story.append(tiles)
    story.append(Spacer(1, 8))

    total = len(pins)
    pct = round(100 * counts["resolved"] / total) if total else 0
    urgent_open = sum(1 for p in pins if _word(p.get("priority")) in ("critical", "urgent", "high") and not is_resolved(p))
    overdue = sum(1 for p in pins if is_overdue(p, today))
    summary = [f"{counts['resolved']} of {total} resolved ({pct}%)."]
    if urgent_open:
        summary.append(f"{urgent_open} high or critical item{'s are' if urgent_open != 1 else ' is'} still open.")
    if overdue:
        summary.append(f'<font color="{REDLINE}"><b>{overdue} overdue.</b></font>')
    if total == 0:
        summary = ["No punch items match this export."]
    story.append(Paragraph(" ".join(summary), s_body))
    story.append(Spacer(1, 18))

    # -- Sheets: plan, legend, item table -----------------------------------
    col_w = [0.48, 2.02, 0.5, 1.28, 0.66, 0.92, 1.08, 0.66]
    scale = content_w / (sum(col_w) * inch)
    col_w = [w * inch * scale for w in col_w]

    def items_table(rows_pins, show_place: bool):
        head = ["#", "Item", "Trade", "Location", "Priority", "Status", "Assigned to", "Due"]
        data = [[P(h, s_head) for h in head]]
        style_cmds = [
            ("LINEBELOW", (0, 0), (-1, 0), 1, C(GRAPHITE)),
            ("VALIGN", (0, 0), (-1, -1), "TOP"),
            ("LEFTPADDING", (0, 0), (-1, -1), 3), ("RIGHTPADDING", (0, 0), (-1, -1), 3),
            ("TOPPADDING", (0, 0), (-1, -1), 4), ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
        ]
        for i, pin in enumerate(rows_pins, start=1):
            code = trade_code(pin)
            prio_txt, prio_col = priority_style(pin.get("priority"))
            _, place = place_of(pin)
            loc = location_text(pin, include_place=show_place, building_floor=place) or "—"
            due = fmt_date(pin.get("due_date"))
            if due and is_overdue(pin, today):
                due_par = P(f'<font color="{REDLINE}"><b>{esc(due)}<br/>overdue</b></font>')
            else:
                due_par = P(esc(due or "—"), style("due", 8.6, 11, GRAPHITE if due else GRAPHITE_45))
            code_par = P(f'<font color="{trade_color(code)}"><b>{esc(code or "—")}</b></font>')
            data.append([
                P(esc(item_number(pin)), s_cell_b),
                P(esc(pin.get("title") or "Untitled item")),
                code_par,
                P(esc(loc)),
                P(f'<font color="{prio_col}"><b>{esc(prio_txt)}</b></font>'),
                status_chip(pin, 7.6),
                P(esc(assignee_text(pin))),
                due_par,
            ])
            style_cmds.append(("LINEBELOW", (0, i), (-1, i), 0.5, C(GRAPHITE_14)))
        table = Table(data, colWidths=col_w, repeatRows=1, hAlign="LEFT")
        table.setStyle(TableStyle(style_cmds))
        return table

    for sid, sheet_pins in pins_by_sheet.items():
        sheet = sheet_by_id[sid]
        sheet_lbl, bldg_floor, _, _ = helpers._format_sheet_display(sheet)
        place = "" if bldg_floor == "—" else bldg_floor.replace(" — ", ", ")
        heading = " · ".join(x for x in (sheet_lbl.split(" — ")[0], place) if x)
        count = f"{len(sheet_pins)} item{'s' if len(sheet_pins) != 1 else ''}"

        block = [
            Paragraph(f'{esc(heading)} <font color="{GRAPHITE_45}" size="10">&nbsp;&nbsp;{count}</font>', s_h1),
            Spacer(1, 6),
        ]
        png = plan_png(sheet, sheet_pins)
        if png:
            plan = fit_image(png, content_w - 2, 4.3 * inch)
            frame = Table([[plan]], colWidths=[content_w], style=TableStyle([
                ("BOX", (0, 0), (-1, -1), 0.75, C(GRAPHITE_14)),
                ("ALIGN", (0, 0), (-1, -1), "CENTER"),
                ("LEFTPADDING", (0, 0), (-1, -1), 1), ("RIGHTPADDING", (0, 0), (-1, -1), 1),
                ("TOPPADDING", (0, 0), (-1, -1), 1), ("BOTTOMPADDING", (0, 0), (-1, -1), 1),
            ]))
            block.append(frame)
            block.append(Spacer(1, 5))
            block.append(fit_image(legend_png(sheet_pins, font_loader), content_w, 0.27 * inch))
        else:
            block.append(Paragraph("The plan for this sheet could not be loaded, so pins are listed only.", s_muted))
        block.append(Spacer(1, 10))
        story.append(CondPageBreak(5.6 * inch))
        story.append(KeepTogether(block))
        story.append(items_table(sheet_pins, show_place=False))
        story.append(Spacer(1, 20))

    if loose:
        story.append(CondPageBreak(2 * inch))
        story.append(Paragraph("Items without a sheet", s_h1))
        story.append(Spacer(1, 6))
        story.append(items_table(loose, show_place=True))
        story.append(Spacer(1, 20))

    # -- Item details --------------------------------------------------------
    if pins_sorted:
        story.append(CondPageBreak(4.2 * inch))
        story.append(Paragraph("Item details", s_h1))
        story.append(Spacer(1, 8))

    half = (content_w - 12) / 2

    def field_grid(rows):
        cells = []
        for left, right in rows:
            row = []
            for pair in (left, right):
                if pair:
                    row += [P(esc(pair[0]), s_label), P(pair[1], s_value)]
                else:
                    row += ["", ""]
            cells.append(row)
        widths = [0.95 * inch, half - 0.95 * inch + 6, 0.95 * inch, half - 0.95 * inch + 6]
        return Table(cells, colWidths=widths, hAlign="LEFT", style=TableStyle([
            ("VALIGN", (0, 0), (-1, -1), "TOP"),
            ("LEFTPADDING", (0, 0), (-1, -1), 0), ("RIGHTPADDING", (0, 0), (-1, -1), 4),
            ("TOPPADDING", (0, 0), (-1, -1), 2), ("BOTTOMPADDING", (0, 0), (-1, -1), 2),
        ]))

    def activity_lines(pin) -> list[str]:
        lines = []
        for log in (logs_by_pin.get(str(pin.get("id") or "")) or [])[:5]:
            action = str(log.get("action") or "").upper()
            who = esc(log.get("user_name") or "Someone")
            when = esc(fmt_date(log.get("created_at")))
            if action == "STATUS_CHANGED" and log.get("new_value"):
                old = esc(status_label(log.get("old_value"))) if log.get("old_value") else ""
                change = f"{old} → {esc(status_label(log.get('new_value')))}" if old else f"set to {esc(status_label(log.get('new_value')))}"
                lines.append(f"{when} · <b>{who}</b>: {change}")
            elif action == "CREATED":
                lines.append(f"{when} · <b>{who}</b>: created the item")
        return lines

    def comment_lines(pin) -> list[str]:
        out = []
        for cm in (pin.get("comments") or [])[:4]:
            body = str(cm.get("body") or cm.get("text") or "").strip()
            if not body:
                continue
            who = esc(cm.get("author_name") or cm.get("user_name") or "Someone")
            when = esc(fmt_date(cm.get("created_at")))
            out.append(f"<b>{who}</b>{', ' + when if when else ''}: {esc(body[:600])}")
        return out

    def notes_block(title, lines):
        if not lines:
            return []
        return [Paragraph(esc(title), s_label), Spacer(1, 1.5)] + [
            Paragraph(line, style("note", 8.8, 12, GRAPHITE_80, leftIndent=0)) for line in lines
        ] + [Spacer(1, 6)]

    for pin in pins_sorted:
        sheet = sheet_by_id.get(str(pin.get("sheet_id") or ""))
        sheet_num, place = place_of(pin)
        prio_txt, prio_col = priority_style(pin.get("priority"))
        code = trade_code(pin)
        trade_txt = " · ".join(x for x in (code if code in TRADES else "", trade_name(pin)) if x) or "—"

        header = Table(
            [[P(f'{esc(item_number(pin))}&nbsp;&nbsp;{esc(pin.get("title") or "Untitled item")}', s_card_title),
              P(f'<font color="{prio_col}"><b>{esc(prio_txt)}</b></font>', style("prio", 9, 12, alignment=TA_RIGHT)),
              status_chip(pin)]],
            colWidths=[content_w - 2.2 * inch, 0.85 * inch, 1.35 * inch],
            style=TableStyle([
                ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
                ("LEFTPADDING", (0, 0), (-1, -1), 0), ("RIGHTPADDING", (0, 0), (-1, -1), 0),
                ("ALIGN", (2, 0), (2, 0), "RIGHT"), ("LEFTPADDING", (2, 0), (2, 0), 8),
                ("LINEBELOW", (0, 0), (-1, 0), 1.2, C(GRAPHITE)),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
            ]),
        )

        due = fmt_date(pin.get("due_date"))
        if due and is_overdue(pin, today):
            due_txt = f'<font color="{REDLINE}"><b>{esc(due)}, overdue</b></font>'
        else:
            due_txt = esc(due or "No due date")
        reporter = str(pin.get("created_by_name") or pin.get("reporter_name") or "").strip()
        reported = ", ".join(x for x in (reporter, fmt_date(pin.get("created_at"))) if x) or "—"
        resolved_on = fmt_date(pin.get("closed_at") or pin.get("resolved_at"))
        where = location_text(pin, include_place=True, building_floor=place) or "—"
        rows = [
            (("Assigned to", esc(assignee_text(pin))), ("Trade", esc(trade_txt))),
            (("Location", esc(where)), ("Sheet", esc(sheet_num or "—"))),
            (("Reported", esc(reported)), ("Due", due_txt)),
        ]
        if resolved_on and is_resolved(pin):
            rows.append((("Resolved", esc(resolved_on)), ("Last updated", esc(fmt_date(pin.get("updated_at"), "—")))))
        else:
            rows.append((("Last updated", esc(fmt_date(pin.get("updated_at"), "—"))), None))

        card = [header, Spacer(1, 6), field_grid(rows), Spacer(1, 7)]
        desc = str(pin.get("description") or "").strip()
        card.append(Paragraph(esc(desc) if desc else f'<font color="{GRAPHITE_45}"><i>No description.</i></font>', s_body))
        for extra_key, extra_label in (("resolution_notes", "Resolution notes"), ("remediation_notes", "Work notes"), ("root_cause", "Root cause")):
            val = str(pin.get(extra_key) or "").strip()
            if val:
                card.append(Spacer(1, 4))
                card.append(Paragraph(f'<font color="{GRAPHITE_45}">{extra_label}:</font> {esc(val)}', s_body))
        card.append(Spacer(1, 8))

        # Close-up and photos side by side; activity fills the right side when there are no photos.
        closeup = closeup_png(sheet, pin) if sheet else None
        photos = []
        for ph in (pin.get("photos") or []):
            if isinstance(ph, dict):
                src = ph.get("url") or ph.get("photo_url") or ph.get("image_url") or ph.get("file_url") or ph.get("path")
                caption = " · ".join(x for x in (str(ph.get("type") or ph.get("photo_type") or "").capitalize(), str(ph.get("caption") or "").strip()) if x)
            else:
                src, caption = ph, ""
            loaded = helpers._load_reportlab_photo_bytes(src)
            if loaded:
                photos.append((loaded[0], caption or "Photo"))
            if len(photos) >= 3:
                break

        notes = notes_block("Status history", activity_lines(pin)) + notes_block("Comments", comment_lines(pin))
        left = []
        if closeup:
            left = [Paragraph("On the plan", s_label), Spacer(1, 2), fit_image(closeup, half, 1.95 * inch)]
        right = []
        if photos:
            first, cap = photos[0]
            right = [Paragraph(esc(cap), s_label), Spacer(1, 2), fit_image(first, half, 1.95 * inch)]
        elif notes:
            right, notes = notes, []

        if left or right:
            row = Table([[left or "", right or ""]], colWidths=[half + 6, half + 6], hAlign="LEFT", style=TableStyle([
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("LEFTPADDING", (0, 0), (-1, -1), 0), ("RIGHTPADDING", (0, 0), (-1, -1), 6),
                ("TOPPADDING", (0, 0), (-1, -1), 0), ("BOTTOMPADDING", (0, 0), (-1, -1), 0),
            ]))
            card.append(row)
            card.append(Spacer(1, 8))

        if len(photos) > 1:
            thumb_w = (content_w - 12) / 3
            cells = [[fit_image(raw, thumb_w - 6, 1.4 * inch), ] for raw, _ in photos[1:]]
            caps = [P(esc(cap), s_label) for _, cap in photos[1:]]
            thumbs = Table([[c[0] for c in cells], caps], colWidths=[thumb_w] * len(cells), hAlign="LEFT",
                           style=TableStyle([("LEFTPADDING", (0, 0), (-1, -1), 0), ("VALIGN", (0, 0), (-1, -1), "TOP")]))
            card.append(thumbs)
            card.append(Spacer(1, 8))

        card += notes
        story.append(KeepTogether(card))
        story.append(Spacer(1, 18))

    # -- Footer with "Page X of Y" -------------------------------------------
    footer_left = " · ".join(x for x in (project_name, "Punch list report", f"Exported {generated}") if x)

    class NumberedCanvas(rl_canvas.Canvas):
        def __init__(self, *args, **kwargs):
            super().__init__(*args, **kwargs)
            self._pages = []

        def showPage(self):
            self._pages.append(dict(self.__dict__))
            self._startPage()

        def save(self):
            total_pages = len(self._pages)
            for state in self._pages:
                self.__dict__.update(state)
                self._footer(total_pages)
                super().showPage()
            super().save()

        def _footer(self, total_pages):
            self.saveState()
            self.setStrokeColor(C(GRAPHITE_14))
            self.setLineWidth(0.5)
            self.line(margin_x, 0.5 * inch, page_w - margin_x, 0.5 * inch)
            self.setFont("Helvetica", 7.8)
            self.setFillColor(C(GRAPHITE_45))
            self.drawString(margin_x, 0.34 * inch, footer_left[:110])
            self.drawRightString(page_w - margin_x, 0.34 * inch, f"Page {self._pageNumber} of {total_pages}")
            self.restoreState()

    buf = io.BytesIO()
    doc = SimpleDocTemplate(
        buf, pagesize=letter,
        leftMargin=margin_x, rightMargin=margin_x, topMargin=0.6 * inch, bottomMargin=0.75 * inch,
        title=f"Punch list report: {project_name}", author="PunchList Pro",
        subject=f"{len(pins)} punch items", creator="PunchList Pro",
    )
    doc.build(story, canvasmaker=NumberedCanvas)
    return buf.getvalue()
