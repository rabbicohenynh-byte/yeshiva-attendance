"""End-to-end OMR test: render a sheet PDF, fake a filled-in phone photo/scan, read it back.

Run:  python -m pytest tests -q     (or)   python tests/test_omr.py
"""
import os
import random
import sys
from datetime import date

import cv2
import numpy as np

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import layout as L  # noqa: E402
import omr  # noqa: E402
import sheets  # noqa: E402
from models import DEFAULT_STATUSES  # noqa: E402

TPL = {"name": "t", "title": "Attendance", "mode": "daily", "statuses": DEFAULT_STATUSES, "blank_means": "P",
       "row_height": 22, "show_code": True, "notes_column": True, "instructions": "Fill one bubble"}
WEEKLY = dict(TPL, mode="weekly", statuses=DEFAULT_STATUSES[1:3], notes_column=False)


def _render(tpl, n, start):
    students = [{"name": f"Student{i:02d}, Test", "code": f"S{i:05d}"} for i in range(n)]
    pdf = sheets.render_sheets([{"sheet_id": "ABC123", "template": tpl, "students": students, "start": start,
                                 "class_name": "3A", "grade": "3", "teacher": "Ms. T", "period": "1",
                                 "subject": "Math", "room": "12", "year": "2026-2027"}])
    return omr.load_pages(pdf, "x.pdf")


def _fill(img, lay, marks, dpi_scale, page=1, n=30, style="solid"):
    """marks: {(row_index, group_index): [status_index, ...]}"""
    for idx, cy in L.page_rows(lay, n, page):
        for gi, g in enumerate(lay["groups"]):
            for si in marks.get((idx, gi), []):
                x, y = g["xs"][si] * dpi_scale, cy * dpi_scale
                r = lay["radius"] * dpi_scale
                if style == "solid":
                    cv2.circle(img, (int(x), int(y)), int(r * 0.9), (70, 70, 80), -1)
                else:  # scribbly pencil fill
                    for k in range(10):
                        dy = (k - 5) * r / 5.5
                        cv2.line(img, (int(x - r * 0.8), int(y + dy)), (int(x + r * 0.8), int(y + dy + 1)),
                                 (90, 90, 95), max(1, int(r / 4)))
    return img


def _photo(img, rotate180=False, seed=0):
    rng = np.random.default_rng(seed)
    h, w = img.shape[:2]
    canvas = np.full((int(h * 1.35), int(w * 1.35), 3), (120, 110, 100), np.uint8)  # desk
    src = np.float32([[0, 0], [w, 0], [w, h], [0, h]])
    jitter = lambda: rng.uniform(-0.05, 0.05)  # noqa: E731
    W2, H2 = canvas.shape[1], canvas.shape[0]
    dst = np.float32([[W2 * (0.1 + jitter()), H2 * (0.08 + jitter())], [W2 * (0.9 + jitter()), H2 * (0.12 + jitter())],
                      [W2 * (0.88 + jitter()), H2 * (0.93 + jitter())], [W2 * (0.12 + jitter()), H2 * (0.9 + jitter())]])
    if rotate180:
        dst = dst[[2, 3, 0, 1]]
    M = cv2.getPerspectiveTransform(src, dst)
    out = cv2.warpPerspective(img, M, (W2, H2), dst=canvas, borderMode=cv2.BORDER_TRANSPARENT)
    # Uneven lighting / shadow
    grad = np.linspace(0.65, 1.05, W2, dtype=np.float32)[None, :, None]
    out = np.clip(out.astype(np.float32) * grad + rng.normal(0, 6, out.shape), 0, 255).astype(np.uint8)
    out = cv2.GaussianBlur(out, (3, 3), 0)
    ok, buf = cv2.imencode(".jpg", out, [cv2.IMWRITE_JPEG_QUALITY, 75])
    return cv2.imdecode(buf, cv2.IMREAD_COLOR)


def _check(tpl, n, marks, expect, rotate180=False, style="solid"):
    start = date(2026, 11, 23)
    pages = _render(tpl, n, start)
    lay = L.sheet_layout(tpl, n, start)
    s = pages[0].shape[1] / L.PAGE_W
    img = _fill(pages[0].copy(), lay, marks, s, n=n, style=style)
    photo = _photo(img, rotate180=rotate180)
    warped = omr.warp_page(photo)
    qr = omr.read_qr(warped, photo)
    assert qr == "ABC123:1".join(["ATT1:", ""]) or qr == "ATT1:ABC123:1", qr
    rows = omr.read_page(warped, tpl, n, start, 1)
    got = {(r["index"], lay["groups"].index(next(g for g in lay["groups"] if g["day"] == r["day"]))): r for r in rows}
    errors = []
    for key, (code, flagged) in expect.items():
        r = got[key]
        if r["flagged"] != flagged or (not flagged and r["code"] != code):
            errors.append((key, r["code"], r["flagged"], r["fills"], "expected", code, flagged))
    assert not errors, errors
    return rows


def test_daily_photo():
    random.seed(1)
    n = 30
    marks, expect = {}, {}
    for i in range(25):  # first page has 25 rows
        choice = random.choice([None, None, 1, 2, 3, 0])
        if i == 5:
            marks[(i, 0)] = [1, 2]
            expect[(i, 0)] = ("A", True)
            continue
        if choice is None:
            expect[(i, 0)] = ("P", False)
        else:
            marks[(i, 0)] = [choice]
            expect[(i, 0)] = (DEFAULT_STATUSES[choice]["code"], False)
    _check(TPL, n, marks, expect)
    _check(TPL, n, marks, expect, rotate180=True, style="pencil")


def test_weekly_photo():
    n = 20
    marks = {(0, 0): [0], (1, 2): [1], (3, 4): [0], (7, 1): [0]}
    expect = {(i, g): ("P", False) for i in range(n) for g in range(5)}
    expect.update({(0, 0): ("A", False), (1, 2): ("T", False), (3, 4): ("A", False), (7, 1): ("A", False)})
    _check(WEEKLY, n, marks, expect)


if __name__ == "__main__":
    test_daily_photo()
    test_weekly_photo()
    print("OMR tests passed")
