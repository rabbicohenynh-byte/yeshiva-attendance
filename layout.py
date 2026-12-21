"""Sheet geometry shared by the PDF generator and the scanner (OMR).

All coordinates are PDF points (1/72 in) on US Letter, origin at the TOP-LEFT, y pointing down.
"""
from __future__ import annotations

from datetime import date, timedelta

PAGE_W, PAGE_H = 612.0, 792.0
MARGIN = 22.0
MARKER = 36.0
# ArUco marker ids at each corner: 0=top-left, 1=top-right, 2=bottom-right, 3=bottom-left
MARKERS = {
    0: (MARGIN, MARGIN),
    1: (PAGE_W - MARGIN - MARKER, MARGIN),
    2: (PAGE_W - MARGIN - MARKER, PAGE_H - MARGIN - MARKER),
    3: (MARGIN, PAGE_H - MARGIN - MARKER),
}
QR_SIZE = 78.0
QR_POS = (PAGE_W - MARGIN - MARKER - 10 - QR_SIZE, MARGIN - 6)  # top-left of QR box
TABLE_TOP = 162.0
TABLE_BOTTOM = PAGE_H - MARGIN - MARKER - 14.0
LEFT = 36.0
RIGHT = PAGE_W - 36.0
NAME_X = 58.0
WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri"]


def marker_corners(mid: int):
    """Four corners in ArUco order (TL, TR, BR, BL) for marker id `mid`."""
    x, y = MARKERS[mid]
    return [(x, y), (x + MARKER, y), (x + MARKER, y + MARKER), (x, y + MARKER)]


def group_days(tpl: dict, start: date) -> list[date]:
    if tpl.get("mode") == "weekly":
        monday = start - timedelta(days=start.weekday())
        return [monday + timedelta(days=i) for i in range(5)]
    return [start]


def sheet_layout(tpl: dict, n_students: int, start: date) -> dict:
    statuses = tpl["statuses"]
    if tpl.get("mode") == "segments" and tpl.get("segments"):
        labels = list(tpl["segments"])
        days = [start] * len(labels)
    else:
        days = group_days(tpl, start)
        labels = [d.strftime("%a") for d in days] if len(days) > 1 else [""]
    segment_names = labels if tpl.get("mode") == "segments" else [""] * len(days)
    n_s, n_g = len(statuses), len(days)
    rh = float(tpl.get("row_height") or 22.0)
    rows_per_page = max(1, int((TABLE_BOTTOM - TABLE_TOP) // rh))
    pages = max(1, -(-n_students // rows_per_page))

    weekly = n_g > 1  # several column groups (days of the week, or sections like Shachris / Mincha)
    notes_w = 105.0 if (tpl.get("notes_column") and not weekly) else 0.0
    code_w = 52.0 if tpl.get("show_code", True) else 0.0
    name_w = 150.0 if weekly else 165.0
    bx0 = NAME_X + name_w + code_w + 6
    bx1 = RIGHT - notes_w - (8 if notes_w else 0)
    gap = 0.8 if n_g > 1 else 0.0
    units = n_g * n_s + (n_g - 1) * gap
    spacing = min(30.0, (bx1 - bx0) / units)
    radius = min(7.5, spacing * 0.38, rh * 0.34)

    groups = []
    for g in range(n_g):
        xs = [bx0 + spacing * (g * (n_s + gap) + s + 0.5) for s in range(n_s)]
        groups.append({"day": days[g], "xs": xs, "label": labels[g], "segment": segment_names[g]})

    return {
        "rows_per_page": rows_per_page, "pages": pages, "row_height": rh, "radius": radius,
        "groups": groups, "statuses": statuses, "code_x": NAME_X + name_w, "show_code": code_w > 0,
        "notes_x": (RIGHT - notes_w) if notes_w else None, "bubble_left": bx0, "bubble_right": bx1,
    }


def page_rows(layout: dict, n_students: int, page_no: int) -> list[tuple[int, float]]:
    """(student index, row center y) for rows on 1-based page `page_no`."""
    rpp, rh = layout["rows_per_page"], layout["row_height"]
    start = (page_no - 1) * rpp
    out = []
    for i in range(start, min(n_students, start + rpp)):
        out.append((i, TABLE_TOP + (i - start + 0.5) * rh))
    return out
