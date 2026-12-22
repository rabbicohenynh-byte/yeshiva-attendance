"""Printable attendance reports (PDF): daily reports and range summaries, grouped by teacher.

kind = "daily"   -> one page per teacher / class session / school day
kind = "summary" -> one page per teacher / class session covering the whole range (week, month, custom)
kind = "both"    -> summary first, then the daily pages
"""
from __future__ import annotations

import io
from collections import defaultdict
from datetime import date, timedelta

from reportlab.lib import colors
from reportlab.lib.enums import TA_LEFT
from reportlab.lib.pagesizes import landscape, letter
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import inch
from reportlab.platypus import PageBreak, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

from models import Attendance

INK = colors.HexColor("#1d2433")
MUTED = colors.HexColor("#667085")
LINE = colors.HexColor("#d0d5dd")
FILL = {"absent": colors.HexColor("#fce8e6"), "tardy": colors.HexColor("#fef3e0"), "excused": colors.HexColor("#efeafd")}
TXT = {"absent": colors.HexColor("#b3261e"), "tardy": colors.HexColor("#a15c00"), "excused": colors.HexColor("#5b3cc4")}

H1 = ParagraphStyle("h1", fontName="Helvetica-Bold", fontSize=16, leading=19, textColor=INK)
SUB = ParagraphStyle("sub", fontName="Helvetica", fontSize=10, leading=13, textColor=MUTED)
CELL = ParagraphStyle("cell", fontName="Helvetica", fontSize=8.5, leading=10.5, textColor=INK, alignment=TA_LEFT)


def esc(s) -> str:
    return str(s or "").replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


def fmt(d: date, long=False) -> str:
    return d.strftime("%A, %B %-d, %Y") if long else d.strftime("%a %-m/%-d")


def range_label(start: date, end: date) -> str:
    if start == end:
        return fmt(start, True)
    return f"{start.strftime('%b %-d, %Y')} – {end.strftime('%b %-d, %Y')}"


def school_days(db, start: date, end: date) -> list[date]:
    """Days in the range when any attendance was taken anywhere (= school was in session)."""
    rows = db.query(Attendance.day).filter(Attendance.day.between(start, end)).distinct().all()
    return sorted(d for (d,) in rows)


def _cp_data(db, cp, start, end):
    tpl = cp.effective_template(db)
    segs = tpl.segments or [""]
    labels = {s["code"]: s["label"] for s in tpl.statuses}
    recs = db.query(Attendance).filter(Attendance.class_period_id == cp.id, Attendance.day.between(start, end)).all()
    studs = list(cp.school_class.students)
    ids = {s.id for s in studs}
    extra = sorted({r.student for r in recs if r.student_id not in ids}, key=lambda s: (s.last_name, s.first_name))
    marks = {(r.student_id, r.day, r.segment or ""): r for r in recs}
    return segs, labels, studs + extra, marks, recs


def _header(cp, when_text):
    t = cp.teacher.full_name if cp.teacher else "No teacher"
    cls = cp.school_class
    bits = [f"{esc(cp.when)} session", f"Teacher: {esc(t)}"]
    if cls.grade:
        bits.insert(0, f"Grade {esc(cls.grade)}")
    if cls.room:
        bits.append(f"Room {esc(cls.room)}")
    return [Paragraph(f"{esc(cls.name)} — {esc(when_text)}", H1), Paragraph(" · ".join(bits), SUB), Spacer(1, 8)]


def _style(n_rows, extra=()):
    st = [("FONT", (0, 0), (-1, 0), "Helvetica-Bold", 8.5), ("FONT", (0, 1), (-1, -1), "Helvetica", 9),
          ("TEXTCOLOR", (0, 0), (-1, 0), MUTED), ("LINEBELOW", (0, 0), (-1, 0), 1, INK),
          ("LINEBELOW", (0, 1), (-1, -1), 0.4, LINE), ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
          ("TOPPADDING", (0, 0), (-1, -1), 3), ("BOTTOMPADDING", (0, 0), (-1, -1), 3)]
    return TableStyle(st + list(extra))


def daily_page(db, cp, day, data):
    segs, labels, studs, marks, _ = data
    out = _header(cp, fmt(day, True))
    taken = any(k[1] == day for k in marks)
    if not taken:
        out.append(Paragraph("<b>Attendance was not turned in for this session.</b>", CELL))
        return out
    head = ["#", "Student", "ID"] + [s or "Status" for s in segs]
    rows, extra = [head], []
    counts = defaultdict(lambda: defaultdict(int))
    for i, s in enumerate(studs, 1):
        row = [str(i), s.sheet_name, s.code]
        for j, seg in enumerate(segs):
            r = marks.get((s.id, day, seg))
            if r is None:
                row.append("—")
                continue
            counts[seg][r.category] += 1
            row.append(labels.get(r.code, r.code))
            if r.category in FILL:
                c = 3 + j
                extra += [("BACKGROUND", (c, i), (c, i), FILL[r.category]), ("TEXTCOLOR", (c, i), (c, i), TXT[r.category]),
                          ("FONT", (c, i), (c, i), "Helvetica-Bold", 9)]
        rows.append(row)
    tot = ["", "Totals", ""] + [f"{counts[s]['present']} here · {counts[s]['absent']} absent · {counts[s]['tardy']} late"
                                for s in segs]
    rows.append(tot)
    n = len(rows)
    extra += [("FONT", (0, n - 1), (-1, n - 1), "Helvetica-Bold", 8), ("LINEABOVE", (0, n - 1), (-1, n - 1), 1, INK)]
    seg_w = (10 * inch - 3.6 * inch) / len(segs)
    t = Table(rows, colWidths=[0.35 * inch, 2.45 * inch, 0.8 * inch] + [seg_w] * len(segs), repeatRows=1)
    t.setStyle(_style(n, extra))
    out.append(t)
    return out


def summary_page(db, cp, start, end, days, data):
    segs, labels, studs, marks, recs = data
    out = _header(cp, range_label(start, end))
    taken_days = sorted({k[1] for k in marks})
    missing = [d for d in days if d not in set(taken_days)]
    out.insert(2, Paragraph(f"{len(taken_days)} of {len(days)} school day(s) recorded", SUB))
    multi = len(segs) > 1
    top, head = ["Student"], [""]
    for sg in segs:
        top += [sg or "", ""]
        head += ["Absent", "Late"]
    top += ["Attended", "Dates absent / late"]
    head += ["", ""]
    rows, extra = [top, head], []
    for k in range(len(segs)):
        extra.append(("SPAN", (1 + 2 * k, 0), (2 + 2 * k, 0)))
    extra += [("SPAN", (0, 0), (0, 1)), ("SPAN", (-2, 0), (-2, 1)), ("SPAN", (-1, 0), (-1, 1)),
              ("ALIGN", (1, 0), (-2, 1), "CENTER"), ("FONT", (0, 1), (-1, 1), "Helvetica-Bold", 7.5),
              ("TEXTCOLOR", (0, 1), (-1, 1), MUTED), ("LINEBELOW", (0, 1), (-1, 1), 1, INK), ("LINEBELOW", (1, 0), (-3, 0), 0.4, LINE)]
    for i, s in enumerate(studs, 2):
        row = [Paragraph(esc(s.sheet_name), CELL)]
        tot = defaultdict(int)
        notes = defaultdict(list)
        for seg in segs:
            a = l = 0
            for d in taken_days:
                r = marks.get((s.id, d, seg))
                if not r:
                    continue
                tot[r.category] += 1
                if r.category in ("absent", "excused"):
                    a += 1
                    notes[d].append(("A", seg))
                elif r.category == "tardy":
                    l += 1
                    notes[d].append(("L", seg))
            row += [str(a or ""), str(l or "")]
        n_all = sum(tot.values())
        pct = (tot["present"] + tot["tardy"]) / n_all * 100 if n_all else None
        row.append(f"{pct:.0f}%" if pct is not None else "—")
        parts = []
        for d in sorted(notes):
            items = notes[d]
            if multi and len(items) == len(segs) and all(k == "A" for k, _ in items):
                parts.append(f"<b>{d.strftime('%-m/%-d')}</b> absent all day")
            else:
                parts.append(f"<b>{d.strftime('%-m/%-d')}</b> " + ", ".join(
                    f"{'absent' if k == 'A' else 'late'}{' ' + esc(sg) if sg else ''}" for k, sg in items))
        row.append(Paragraph("; ".join(parts) or "", CELL))
        if pct is not None and pct < 90:
            c = len(row) - 2
            extra += [("TEXTCOLOR", (c, i), (c, i), TXT["absent"]), ("FONT", (c, i), (c, i), "Helvetica-Bold", 9)]
        rows.append(row)
    nseg = len(segs) * 2
    num_w = 0.48 * inch
    note_w = 10 * inch - 1.9 * inch - nseg * num_w - 0.7 * inch
    t = Table(rows, colWidths=[1.9 * inch] + [num_w] * nseg + [0.7 * inch, max(note_w, 2 * inch)], repeatRows=2)
    for k in range(len(segs)):
        c = 1 + 2 * k
        extra.append(("LINEBEFORE", (c, 0), (c, -1), 0.4, LINE))
    extra += [("ALIGN", (1, 2), (nseg + 1, -1), "CENTER")]
    t.setStyle(_style(len(rows), [("LINEBELOW", (0, 1), (-1, -1), 0.4, LINE)] + extra))
    out.append(t)
    if missing:
        out += [Spacer(1, 6), Paragraph("Not turned in: " + ", ".join(fmt(d) for d in missing), SUB)]
    out += [Spacer(1, 4), Paragraph("Attended = Here or Late, out of all sections recorded. Red = below 90%.", SUB)]
    return out


def build(db, cps, start: date, end: date, kind: str = "summary") -> bytes:
    """cps: ClassPeriod list (already filtered to what the user may see), sorted by teacher then class."""
    days = school_days(db, start, end)
    story = []
    for cp in cps:
        data = _cp_data(db, cp, start, end)
        if kind in ("summary", "both"):
            story += summary_page(db, cp, start, end, days, data) + [PageBreak()]
        if kind in ("daily", "both"):
            for d in days:
                story += daily_page(db, cp, d, data) + [PageBreak()]
    if not story:
        story = [Paragraph("Nothing to print for this selection.", H1)]
    elif isinstance(story[-1], PageBreak):
        story.pop()

    def footer(c, doc):
        c.saveState()
        c.setFont("Helvetica", 8)
        c.setFillColor(MUTED)
        c.drawString(0.5 * inch, 0.35 * inch, f"Attendance report · {range_label(start, end)}")
        c.drawRightString(10.5 * inch, 0.35 * inch, f"Page {doc.page}")
        c.restoreState()

    buf = io.BytesIO()
    doc = SimpleDocTemplate(buf, pagesize=landscape(letter), leftMargin=0.5 * inch, rightMargin=0.5 * inch,
                            topMargin=0.5 * inch, bottomMargin=0.6 * inch, title="Attendance report")
    doc.build(story, onFirstPage=footer, onLaterPages=footer)
    return buf.getvalue()


def resolve_range(rng: str, day: date, month: str | None, start: date, end: date) -> tuple[date, date]:
    """rng: day | week | month | custom. Weeks run Sunday through Friday."""
    if rng == "day":
        return day, day
    if rng == "week":
        s = day - timedelta(days=(day.weekday() + 1) % 7)
        return s, s + timedelta(days=5)
    if rng == "month":
        try:
            y, m = (int(x) for x in (month or "").split("-"))
            first = date(y, m, 1)
        except ValueError:
            first = day.replace(day=1)
        nxt = (first.replace(day=28) + timedelta(days=4)).replace(day=1)
        return first, nxt - timedelta(days=1)
    return (start, end) if start <= end else (end, start)
