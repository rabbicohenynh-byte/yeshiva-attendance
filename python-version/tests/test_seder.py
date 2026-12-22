"""Morning (Night Seder / Shachris / First Seder) and afternoon (Mincha / Second Seder) sections:
print -> fill -> scan photo -> per-section attendance, online entry, texts, and upgrading an old database."""
import io
import os
import subprocess
import sys
import tempfile
from datetime import date

import cv2

os.environ["ATTENDANCE_DATA"] = tempfile.mkdtemp()
os.environ["ATTENDANCE_SCHEDULER"] = "0"
HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.join(HERE, "..")
sys.path.insert(0, ROOT)
sys.path.insert(0, HERE)

import app as appmod  # noqa: E402
import layout as L  # noqa: E402
import notify  # noqa: E402
import omr  # noqa: E402
from models import Attendance, Enrollment, SchoolClass, SessionLocal, Sheet, Student, Teacher  # noqa: E402
from test_omr import _fill, _photo  # noqa: E402

DAY = date(2026, 12, 21)


def run():
    c = appmod.app.test_client()
    c.post("/setup", data={"username": "admin", "password": "password123"})
    c.post("/login", data={"username": "admin", "password": "password123"})
    for f, l in (("Avi", "Gold"), ("Dov", "Klein")):
        c.post("/teachers", data={"first_name": f, "last_name": l})
    with SessionLocal() as db:
        am_t, pm_t = [db.query(Teacher).filter_by(last_name=n).one().id for n in ("Gold", "Klein")]
    c.post("/classes/new", data={"name": "Shiur Aleph", "grade": "9", "schedule": "ampm",
                                 "am_teacher_id": am_t, "pm_teacher_id": pm_t})
    with SessionLocal() as db:
        cls = db.query(SchoolClass).one()
        for i in range(12):
            s = Student(code=f"Y{i:03d}", first_name=f"Talmid{i}", last_name=f"Family{i}")
            db.add(s)
            db.flush()
            db.add(Enrollment(student_id=s.id, class_id=cls.id))
        db.commit()
        am, pm = cls.periods[0], cls.periods[1]
        assert am.effective_template(db).segments == ["Night Seder", "Shachris", "First Seder"]
        assert pm.effective_template(db).segments == ["Mincha", "Second Seder"]
        am_id, pm_id = am.id, pm.id

    # Print the morning sheet, fill it in, scan a phone photo of it
    r = c.get(f"/print/period/{am_id}?date={DAY}")
    page = omr.load_pages(r.data, "x.pdf")[0]
    with SessionLocal() as db:
        sh = db.query(Sheet).one()
        tpl, sids = sh.template, sh.student_ids
    lay = L.sheet_layout(tpl, len(sids), DAY)
    assert [g["segment"] for g in lay["groups"]] == ["Night Seder", "Shachris", "First Seder"]
    H, A, Lt = 0, 1, 2
    marks = {(0, 0): [A], (0, 1): [A], (0, 2): [Lt],   # row 0: absent night seder + shachris, late first seder
             (1, 1): [Lt],                              # row 1: late to shachris
             (2, 0): [H], (2, 2): [A],                  # row 2: here (marked), absent first seder
             (3, 1): [H, A]}                            # row 3: two bubbles in shachris -> review
    s = page.shape[1] / L.PAGE_W
    img = _photo(_fill(page.copy(), lay, marks, s, n=len(sids)))
    ok, buf = cv2.imencode(".jpg", img)
    r = c.post("/scan", data={"files": [(io.BytesIO(buf.tobytes()), "photo.jpg")]}, content_type="multipart/form-data")
    html = c.get(r.headers["Location"]).data.decode()
    assert "needs review" in html, html

    with SessionLocal() as db:
        got = {(db.get(Student, a.student_id).code, a.segment): a.code
               for a in db.query(Attendance).filter_by(class_period_id=am_id, day=DAY)}
    with SessionLocal() as db:
        row_codes = [db.get(Student, i).code for i in sids]
    code = lambda i: row_codes[i]  # noqa: E731  (sheet row -> student, rows are sorted by last name)
    assert got[(code(0), "Night Seder")] == "A" and got[(code(0), "Shachris")] == "A" and got[(code(0), "First Seder")] == "L"
    assert got[(code(1), "Shachris")] == "L" and got[(code(1), "Night Seder")] == "H"
    assert got[(code(2), "First Seder")] == "A" and got[(code(5), "Shachris")] == "H"
    assert (code(3), "Shachris") not in got and got[(code(3), "First Seder")] == "H"
    assert len(got) == 12 * 3 - 1, len(got)
    rv = c.get("/review").data.decode()
    assert "Shachris" in rv

    # Afternoon teacher enters online: per-section radio buttons
    r = c.get(f"/attendance/{pm_id}?date={DAY}").data.decode()
    assert "Mincha" in r and "Second Seder" in r and 'name="s_' in r
    with SessionLocal() as db:
        studs = db.query(SchoolClass).one().students
    form = {"date": DAY.isoformat()}
    for st in studs:
        form[f"s_{st.id}_0"] = "H"
        form[f"s_{st.id}_1"] = "H"
    form[f"s_{studs[4].id}_1"] = "A"
    c.post(f"/attendance/{pm_id}", data=form)
    with SessionLocal() as db:
        assert db.query(Attendance).filter_by(class_period_id=pm_id, day=DAY, segment="Second Seder", code="A").count() == 1
        msgs = {m["name"]: m["body"] for m in notify.compose(db, "afternoon", DAY)}
    body = msgs["Dov Klein"]
    print(body)
    assert "Night Seder - Absent (1): Talmid0 F." in body and "Shachris - Absent (1): Talmid0 F.; Late (1)" in body, body
    assert "First Seder - Absent (1): Talmid10 F.; Late (1): Talmid0 F." in body, body

    # Dashboard counts students, not marks; pages render
    dash = c.get(f"/?date={DAY}").data.decode()
    assert "Shiur Aleph" in dash
    for url in ["/templates", "/templates/3", f"/reports?class_id=1&start={DAY}&end={DAY}", "/students/1", "/review"]:
        assert c.get(url).status_code == 200, url
    # Preview PDFs for both seder templates
    for tid in (3, 4):
        assert c.get(f"/templates/{tid}/preview").mimetype == "application/pdf"
    print("Seder sections test passed")


def test_seder():
    run()


def test_upgrade_old_attendance_table():
    """A database from before sections had UNIQUE(student, period, day); it must be rebuilt with segment."""
    old = subprocess.run(["git", "show", "7850ba0:models.py"], cwd=ROOT, capture_output=True, text=True)
    if old.returncode != 0:
        return
    d, old_dir = tempfile.mkdtemp(), tempfile.mkdtemp()
    with open(os.path.join(old_dir, "models.py"), "w") as f:
        f.write(old.stdout)
    env = dict(os.environ, ATTENDANCE_DATA=d)
    seed = ("import models; from models import *; from datetime import date; models.init_db(); db=SessionLocal();"
            "y=current_year(db); c=SchoolClass(name='X', school_year_id=y.id); db.add(c); db.flush();"
            "cp=ClassPeriod(class_id=c.id, period='AM', session='AM'); s=Student(code='1', first_name='a', last_name='b');"
            "db.add_all([cp, s]); db.flush();"
            "db.add(Attendance(student_id=s.id, class_period_id=cp.id, day=date(2026,1,5), code='A', category='absent'));"
            "db.commit()")
    subprocess.run([sys.executable, "-c", seed], cwd=old_dir, env=env, check=True)
    check = ("import models; from models import *; from datetime import date; models.init_db(); db=SessionLocal();"
             "a=db.query(Attendance).one(); assert a.code=='A' and a.segment=='';"
             "db.add(Attendance(student_id=a.student_id, class_period_id=a.class_period_id, day=a.day, segment='Shachris',"
             " code='H', category='present')); db.commit(); print(db.query(Attendance).count())")
    out = subprocess.run([sys.executable, "-c", check], cwd=ROOT, env=env, capture_output=True, text=True)
    assert out.returncode == 0 and out.stdout.strip() == "2", out.stderr
    print("Old database upgrade test passed")


if __name__ == "__main__":
    run()
    test_upgrade_old_attendance_table()
