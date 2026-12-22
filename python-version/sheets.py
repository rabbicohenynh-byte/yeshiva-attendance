"""PDF generation: attendance bubble sheets and student ID badges."""
from __future__ import annotations

import io
from functools import lru_cache

import cv2
from PIL import Image
from reportlab.graphics import renderPDF
from reportlab.graphics.barcode import qr
from reportlab.graphics.shapes import Drawing
from reportlab.lib.colors import Color, black, white
from reportlab.lib.pagesizes import letter
from reportlab.lib.utils import ImageReader
from reportlab.pdfgen import canvas

import layout as L

ARUCO_DICT = cv2.aruco.DICT_4X4_50
LIGHT = Color(0.78, 0.78, 0.78)
MID = Color(0.45, 0.45, 0.45)


@lru_cache(maxsize=8)
def _marker_image(mid: int) -> ImageReader:
    d = cv2.aruco.getPredefinedDictionary(ARUCO_DICT)
    img = cv2.aruco.generateImageMarker(d, mid, 240)
    return ImageReader(Image.fromarray(img))


def _qr(c: canvas.Canvas, value: str, x: float, y_top: float, size: float):
    w = qr.QrCodeWidget(value, barLevel="M", barBorder=2)
    b = w.getBounds()
    bw, bh = b[2] - b[0], b[3] - b[1]
    d = Drawing(size, size, transform=[size / bw, 0, 0, size / bh, 0, 0])
    d.add(w)
    renderPDF.draw(d, c, x, L.PAGE_H - y_top - size)


def _Y(y: float) -> float:  # top-left coords -> reportlab bottom-left
    return L.PAGE_H - y


def _fit(c, text, font, size, max_w):
    while size > 6 and c.stringWidth(text, font, size) > max_w:
        size -= 0.5
    return size


def draw_sheet(c: canvas.Canvas, spec: dict):
    """spec: sheet_id, template (dict), students [{name, code}], start (date), class_name, grade,
    teacher, period, subject, room, year"""
    tpl = spec["template"]
    students = spec["students"]
    lay = L.sheet_layout(tpl, len(students), spec["start"])
    weekly = tpl.get("mode") == "weekly"
    multi = len(lay["groups"]) > 1
    for page in range(1, lay["pages"] + 1):
        # Corner markers
        for mid in L.MARKERS:
            x, y = L.MARKERS[mid]
            c.drawImage(_marker_image(mid), x, _Y(y + L.MARKER), L.MARKER, L.MARKER)
        # QR code: identifies sheet + page
        _qr(c, f"ATT1:{spec['sheet_id']}:{page}", L.QR_POS[0], L.QR_POS[1], L.QR_SIZE)
        c.setFont("Helvetica", 6.5)
        c.setFillColor(MID)
        c.drawCentredString(L.QR_POS[0] + L.QR_SIZE / 2, _Y(L.QR_POS[1] + L.QR_SIZE + 6),
                            f"{spec['sheet_id']} · p{page}")

        # Header
        c.setFillColor(black)
        hx = L.MARGIN + L.MARKER + 12
        if tpl.get("school_name"):
            c.setFont("Helvetica", 9)
            c.drawString(hx, _Y(34), tpl["school_name"])
        c.setFont("Helvetica-Bold", 16)
        c.drawString(hx, _Y(54), tpl.get("title") or "Attendance")
        c.setFont("Helvetica-Bold", 12)
        cls = f"{spec['class_name']}" + (f"  ·  Grade {spec['grade']}" if spec.get("grade") else "")
        c.drawString(L.LEFT, _Y(84), cls[:70])
        c.setFont("Helvetica", 10)
        when = f"{spec['session']} session" if spec.get("session") else f"Period {spec['period']}"
        line2 = when + (f" · {spec['subject']}" if spec.get("subject") else "") + \
                f"  ·  Teacher: {spec['teacher']}" + (f"  ·  Room {spec['room']}" if spec.get("room") else "")
        c.drawString(L.LEFT, _Y(100), line2[:95])
        days = [g["day"] for g in lay["groups"]]
        if weekly:
            dline = f"Week of {days[0].strftime('%a %b %d, %Y')}"
        else:
            dline = days[0].strftime("%A, %B %d, %Y")
        c.setFont("Helvetica-Bold", 11)
        c.drawString(L.LEFT, _Y(116), dline)
        c.setFont("Helvetica", 9)
        c.drawRightString(L.RIGHT, _Y(116), f"Page {page} of {lay['pages']}   ·   {spec.get('year', '')}")
        c.setFont("Helvetica-Oblique", 8.5)
        c.setFillColor(MID)
        legend = "   ".join(f"{s['code']} = {s['label']}" for s in tpl["statuses"])
        c.drawString(L.LEFT, _Y(130), (tpl.get("instructions") or "")[:110])
        c.drawString(L.LEFT, _Y(141), legend[:120])

        # Column headers
        c.setFillColor(black)
        c.setFont("Helvetica-Bold", 8)
        hy = L.TABLE_TOP - 6
        c.drawString(L.LEFT, _Y(hy), "#")
        c.drawString(L.NAME_X, _Y(hy), "Student")
        if lay["show_code"]:
            c.drawString(lay["code_x"], _Y(hy), "ID")
        for g in lay["groups"]:
            if weekly:
                cx = (g["xs"][0] + g["xs"][-1]) / 2
                c.setFont("Helvetica-Bold", 7.5)
                c.drawCentredString(cx, _Y(hy - 9), g["day"].strftime("%a"))
                c.setFont("Helvetica", 6.5)
                c.drawCentredString(cx, _Y(hy), g["day"].strftime("%m/%d"))
            elif multi:  # named sections, e.g. Shachris
                cx = (g["xs"][0] + g["xs"][-1]) / 2
                width = (g["xs"][-1] - g["xs"][0]) + 2 * lay["radius"] + 8
                c.setFont("Helvetica-Bold", _fit(c, g["label"], "Helvetica-Bold", 9, width))
                c.drawCentredString(cx, _Y(hy - 10), g["label"])
                c.setFont("Helvetica-Bold", 7)
                for s, x in zip(tpl["statuses"], g["xs"]):
                    c.drawCentredString(x, _Y(hy), s["code"])
            else:
                c.setFont("Helvetica-Bold", 8)
                for s, x in zip(tpl["statuses"], g["xs"]):
                    c.drawCentredString(x, _Y(hy), s["code"])
        if lay["notes_x"]:
            c.setFont("Helvetica-Bold", 8)
            c.drawString(lay["notes_x"], _Y(hy), "Notes")
        c.setStrokeColor(black)
        c.setLineWidth(0.8)
        c.line(L.LEFT, _Y(L.TABLE_TOP - 2), L.RIGHT, _Y(L.TABLE_TOP - 2))
        if multi:  # light dividers between days / sections
            c.setStrokeColor(LIGHT)
            c.setLineWidth(0.5)
            for g in lay["groups"][1:]:
                x = g["xs"][0] - (g["xs"][1] - g["xs"][0] if len(g["xs"]) > 1 else 12) * 0.9
                n_rows = len(L.page_rows(lay, len(students), page))
                c.line(x, _Y(L.TABLE_TOP - 18), x, _Y(L.TABLE_TOP + n_rows * lay["row_height"]))

        # Rows
        r = lay["radius"]
        rh = lay["row_height"]
        for idx, cy in L.page_rows(lay, len(students), page):
            st = students[idx]
            c.setFillColor(black)
            c.setFont("Helvetica", 8)
            c.drawString(L.LEFT, _Y(cy + 3), str(idx + 1))
            fs = _fit(c, st["name"], "Helvetica", 10, lay["code_x"] - L.NAME_X - 6 if lay["show_code"] else 160)
            c.setFont("Helvetica", fs)
            c.drawString(L.NAME_X, _Y(cy + 3.5), st["name"])
            if lay["show_code"]:
                c.setFont("Courier", 7.5)
                c.drawString(lay["code_x"], _Y(cy + 2.5), st["code"][:10])
            for g in lay["groups"]:
                for s, x in zip(tpl["statuses"], g["xs"]):
                    c.setStrokeColor(black)
                    c.setLineWidth(0.7)
                    c.setFillColor(white)
                    c.circle(x, _Y(cy), r, stroke=1, fill=1)
                    c.setFillColor(LIGHT)
                    c.setFont("Helvetica", max(4.5, r * 0.95))
                    c.drawCentredString(x, _Y(cy) - r * 0.33, s["code"])
            if lay["notes_x"]:
                c.setStrokeColor(LIGHT)
                c.setLineWidth(0.5)
                c.line(lay["notes_x"], _Y(cy + rh / 2 - 3), L.RIGHT, _Y(cy + rh / 2 - 3))
            c.setStrokeColor(LIGHT)
            c.setLineWidth(0.4)
            c.line(L.LEFT, _Y(cy + rh / 2), lay["bubble_left"] - 4, _Y(cy + rh / 2))

        # Footer
        c.setFillColor(black)
        c.setFont("Helvetica", 8.5)
        fy = L.PAGE_H - L.MARGIN - L.MARKER / 2 + 3
        c.drawString(L.MARGIN + L.MARKER + 14, _Y(fy), "Teacher signature: ______________________")
        c.drawString(L.MARGIN + L.MARKER + 250, _Y(fy), "Substitute? ____________")
        c.setFont("Helvetica", 6.5)
        c.setFillColor(MID)
        c.drawRightString(L.PAGE_W - L.MARGIN - L.MARKER - 12, _Y(fy + 10), "Do not write on corner squares or the QR code")
        c.showPage()


def render_sheets(specs: list[dict]) -> bytes:
    buf = io.BytesIO()
    c = canvas.Canvas(buf, pagesize=letter)
    c.setTitle("Attendance sheets")
    for spec in specs:
        draw_sheet(c, spec)
    c.save()
    return buf.getvalue()


def render_badges(students: list[dict]) -> bytes:
    """Student ID badges: 2 x 5 per letter page. Each has a QR code with the student code.
    students: [{name, code, grade, class_name, photo_path}]"""
    buf = io.BytesIO()
    c = canvas.Canvas(buf, pagesize=letter)
    c.setTitle("Student ID badges")
    bw, bh = 252.0, 144.0  # 3.5 x 2 in
    x0s = [44, 316]
    y0s = [36 + i * (bh + 6) for i in range(5)]
    for i, st in enumerate(students):
        slot = i % 10
        if i and slot == 0:
            c.showPage()
        x, y = x0s[slot % 2], y0s[slot // 2]
        c.setStrokeColor(LIGHT)
        c.roundRect(x, _Y(y + bh), bw, bh, 8)
        if st.get("photo_path"):
            try:
                c.drawImage(st["photo_path"], x + 10, _Y(y + 104), 72, 90, preserveAspectRatio=True, mask="auto")
            except Exception:
                pass
        c.setFillColor(black)
        c.setFont("Helvetica-Bold", 12)
        c.drawString(x + 90, _Y(y + 30), st["name"][:24])
        c.setFont("Helvetica", 9)
        c.drawString(x + 90, _Y(y + 46), f"Grade {st.get('grade', '')}")
        c.drawString(x + 90, _Y(y + 60), (st.get("class_name") or "")[:26])
        c.setFont("Courier-Bold", 10)
        c.drawString(x + 90, _Y(y + 128), st["code"])
        _qr(c, f"STU:{st['code']}", x + bw - 82, y + 50, 74)
    c.save()
    return buf.getvalue()
