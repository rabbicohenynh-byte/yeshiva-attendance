"""Full workflow test: setup -> import -> print -> fill sheet -> scan photo -> review -> reports."""
import io
import os
import re
import sys
import tempfile
from datetime import date

import cv2

TMP = tempfile.mkdtemp()
os.environ["ATTENDANCE_SCHEDULER"] = "0"
os.environ["ATTENDANCE_DATA"] = TMP
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
sys.path.insert(0, os.path.dirname(__file__))

import app as appmod  # noqa: E402
import layout as L  # noqa: E402
import omr  # noqa: E402
from models import SessionLocal, Sheet, Attendance, ScanRow, Student, SchoolClass  # noqa: E402
from test_omr import _fill, _photo  # noqa: E402

CLASSES = """Class,Grade,Room,Period,Subject,Teacher,Teacher Email
3A,3,101,1,Homeroom,Jane Smith,js@x.org
3A,3,101,2,Math,Robert Chen,rc@x.org
4B,4,204,1,Homeroom,Ann Lee,al@x.org
"""
STUDENTS = "Student ID,First Name,Last Name,Grade,Homeroom,Parent 1 Name,Parent 1 Phone,Allergies\n" + "".join(
    f"{1000 + i},Kid{i},Fam{chr(65 + i % 26)}{i},3,3A,Parent {i},555-01{i:02d},{'Peanuts' if i == 3 else ''}\n"
    for i in range(28)) + "2000,Solo,Four,4,4B,P,555,\n"


def run():
    c = appmod.app.test_client()
    assert c.get("/").status_code == 302
    c.post("/setup", data={"username": "admin", "password": "password123", "school_name": "Test School"})
    r = c.post("/login", data={"username": "admin", "password": "password123"})
    assert r.status_code == 302

    for kind, text in (("classes", CLASSES), ("students", STUDENTS)):
        r = c.post("/import", data={"step": "upload", "kind": kind, "file": (io.BytesIO(text.encode()), f"{kind}.csv")},
                   content_type="multipart/form-data")
        assert r.status_code == 200, r.data[:500]
        html = r.data.decode()
        token = re.search(r'name="token" value="([^"]+)"', html).group(1)
        # Gather guessed mapping from the selects
        form = {"step": "run", "kind": kind, "token": token, "year_id": "1", "update_existing": "1"}
        for field, sel in re.findall(r'name="map_(\w+)"[^>]*>(.*?)</select>', html, re.S):
            m = re.search(r"<option selected>([^<]+)</option>", sel)
            if m:
                form[f"map_{field}"] = m.group(1)
        r = c.post("/import", data=form)
        assert b"Import finished" in r.data, r.data[:800]
        print(kind, re.search(r"<b>(\d+)</b> created", r.data.decode()).group(0))

    with SessionLocal() as db:
        cls = db.query(SchoolClass).filter_by(name="3A").one()
        assert len(cls.students) == 28, len(cls.students)
        assert len(cls.periods) == 2
        cp_id = cls.periods[0].id
        assert db.query(Student).filter_by(code="1003").one().allergies == "Peanuts"

    # Print all sheets for a day + single
    d = date(2026, 11, 24)
    r = c.post("/print", data={"start": d.isoformat(), "end": d.isoformat(), "cp_ids": ["1", "2", "3"], "order": "teacher"})
    assert r.mimetype == "application/pdf"
    r = c.get(f"/print/period/{cp_id}?date={d.isoformat()}")
    pages = omr.load_pages(r.data, "x.pdf")
    assert len(pages) == 2  # 28 students -> 2 pages
    with SessionLocal() as db:
        sheet = db.query(Sheet).order_by(Sheet.created_at.desc()).first()
        tpl, n = sheet.template, len(sheet.student_ids)
    lay = L.sheet_layout(tpl, n, d)
    s = pages[0].shape[1] / L.PAGE_W
    marks = {(0, 0): [1], (2, 0): [2], (4, 0): [1, 3]}  # A, T, double-mark
    img1 = _photo(_fill(pages[0].copy(), lay, marks, s, page=1, n=n))
    img2 = _fill(pages[1].copy(), lay, {(26, 0): [3]}, s, page=2, n=n)  # E on page 2, scanner-flat
    ok1, b1 = cv2.imencode(".jpg", img1)
    import pymupdf  # build a "scanner PDF" for page 2, rotated upside-down
    ok2, b2 = cv2.imencode(".png", cv2.rotate(img2, cv2.ROTATE_180))
    doc = pymupdf.open()
    pg = doc.new_page(width=612, height=792)
    pg.insert_image(pg.rect, stream=b2.tobytes())
    pdf = doc.tobytes()
    r = c.post("/scan", data={"files": [(io.BytesIO(b1.tobytes()), "photo.jpg"), (io.BytesIO(pdf), "scanner.pdf"),
                                        (io.BytesIO(b"junk"), "bad.jpg")]},
               content_type="multipart/form-data")
    assert r.status_code == 302
    r = c.get(r.headers["Location"])
    html = r.data.decode()
    assert html.count("needs review") == 1 and html.count("✓ saved") == 1 and html.count(">error<") == 1, html

    with SessionLocal() as db:
        recs = {a.student.code: a.code for a in db.query(Attendance).filter_by(class_period_id=cp_id, day=d)}
        sids = sheet.student_ids
        codes = [db.get(Student, i).code for i in sids]
        assert recs[codes[0]] == "A" and recs[codes[2]] == "T" and recs[codes[1]] == "P" and recs[codes[26]] == "E", recs
        assert codes[4] not in recs  # double mark -> pending review
        assert len(recs) == 27
        row = db.query(ScanRow).filter_by(flagged=True, resolved=False).one()

    r = c.get("/review")
    assert b"More than one bubble" in r.data
    c.post("/review", data={f"row_{row.id}": "E"})
    with SessionLocal() as db:
        assert db.query(Attendance).filter_by(class_period_id=cp_id, day=d).count() == 28

    # Pages render
    with SessionLocal() as db:
        sid = db.query(Student).first().id
    for url in ["/", f"/?date={d}", "/students", "/students?q=Kid1", f"/students/{sid}", f"/students/{sid}/edit",
                "/students/new", f"/students/{sid}/emergency", "/students/photos", "/classes", "/classes/1",
                "/classes/1/promote", "/years", "/teachers", "/teachers?edit=1", "/templates", "/templates/1",
                "/templates/new", "/print", "/sheets", "/scan", "/review", f"/attendance/{cp_id}?date={d}",
                f"/reports?class_id=1&start=2026-11-01&end=2026-11-30", "/reports/chronic?start=2026-11-01&end=2026-11-30",
                "/import", "/users", "/import/sample/students.csv"]:
        r = c.get(url)
        assert r.status_code == 200, (url, r.status_code, r.data[:2000])
    for url in ["/students/badges?class_id=1", "/templates/2/preview", f"/sheets/{sheet.id}/reprint", "/backup",
                "/export/students.csv", "/reports?class_id=1&start=2026-11-01&end=2026-11-30&format=csv"]:
        r = c.get(url)
        assert r.status_code == 200 and len(r.data) > 100, url
    r = c.get("/reports?class_id=1&start=2026-11-01&end=2026-11-30")
    assert b"Class attendance rate" in r.data

    # Manual attendance edit
    c.post(f"/attendance/{cp_id}", data={"date": d.isoformat(), f"s_{sid}": "A"})
    # Move a student, promote class to new year
    c.post("/classes/1", data={"action": "move_students", "sel": [str(sid)], "target_id": "2"})
    c.post("/years", data={"action": "add", "name": "2027-2028"})
    r = c.post("/classes/1/promote", data={"mode": "copy", "year_id": "2", "name": "4A", "grade": "4", "carry": "1",
                                           "teacher_1": "3", "teacher_2": "2"})
    assert r.status_code == 302
    with SessionLocal() as db:
        new = db.query(SchoolClass).filter_by(name="4A").one()
        assert len(new.students) == 27 and new.periods[0].teacher_id == 3 and new.year.name == "2027-2028"
    r = c.post("/years", data={"action": "rollover", "from_id": "1", "to_id": "2", "carry": "1",
                               "inc_2": "1", "name_2": "5B", "grade_2": "5"})
    with SessionLocal() as db:
        assert db.query(SchoolClass).filter_by(name="5B").one().grade == "5"
    # Template edit
    r = c.post("/templates/new", data={"name": "Ms Lee", "mode": "daily", "statuses": "H|Here|present\nA|Absent|absent",
                                       "blank_means": "", "row_height": "20", "show_code": "1", "action": "save"})
    assert r.status_code == 302
    print("App workflow test passed")


def test_app():
    run()


if __name__ == "__main__":
    run()
