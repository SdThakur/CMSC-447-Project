"""The two places the backend reads PDFs with pypdf: sheet page sizes on upload,
and the annotated plan export that copies the uploaded page and stamps pins on it.

Both swallow errors and fall back to defaults, so an incompatible pypdf release
would fail quietly. These tests catch that.
"""
import io


def _two_page_pdf(path):
    from reportlab.pdfgen import canvas

    c = canvas.Canvas(str(path), pagesize=(1224, 792))  # 17 x 11 in, landscape
    c.drawString(100, 700, "Sheet one")
    c.showPage()
    c.setPageSize((612, 792))  # letter portrait
    c.drawString(100, 700, "Sheet two")
    c.showPage()
    c.save()


def test_sheet_page_sizes_come_from_the_pdf(tmp_path):
    from app.routers.sheets import _get_pdf_page_count_and_dims

    pdf = tmp_path / "plans.pdf"
    _two_page_pdf(pdf)

    assert _get_pdf_page_count_and_dims(str(pdf)) == [(1224.0, 792.0), (612.0, 792.0)]


def test_annotated_export_keeps_the_page_and_adds_pins(tmp_path):
    from pypdf import PdfReader

    from app.services.export import generate_annotated_pdf

    pdf = tmp_path / "plans.pdf"
    _two_page_pdf(pdf)
    sheet = {"id": "s2", "file_path": str(pdf), "page_index": 1}
    pins = [{"id": "p1", "sheet_id": "s2", "item_number": 7, "x_pct": 50, "y_pct": 50, "status": "open"}]

    out = generate_annotated_pdf({"name": "Test"}, [sheet], pins, [])
    reader = PdfReader(io.BytesIO(out))

    assert len(reader.pages) == 1
    page = reader.pages[0]
    assert (float(page.mediabox.width), float(page.mediabox.height)) == (612.0, 792.0)
    text = page.extract_text()
    assert "Sheet two" in text  # the uploaded page itself was copied
    assert "#7" in text  # and the pin label was stamped on top
