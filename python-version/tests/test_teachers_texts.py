"""Teacher-only access, morning/afternoon sessions, and the daily hand-off texts."""
import os
import subprocess
import sys
import tempfile
from datetime import date, datetime

os.environ["ATTENDANCE_DATA"] = tempfile.mkdtemp()
os.environ["ATTENDANCE_SCHEDULER"] = "0"
ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
sys.path.insert(0, ROOT)

import app as appmod  # noqa: E402
import notify  # noqa: E402
from models import (Attendance, ClassPeriod, SessionLocal, SchoolClass, Student, Teacher, TextLog,  # noqa: E402
                    Enrollment, current_year, set_setting)

MON, FRI = date(2026, 12, 21), date(2026, 12, 18)


def login(c, u, p):
    c.get("/logout")
    r = c.post("/login", data={"username": u, "password": p})
    assert r.status_code == 302, u


def run():
    admin = appmod.app.test_client()
    admin.post("/setup", data={"username": "admin", "password": "password123"})
    login(admin, "admin", "password123")
    # Teachers: A = 3A morning, B = afternoon for both classes, C = 4B morning (no texts)
    for f, l, ph, opt in (("Ann", "Able", "(555) 201-0001", "1"), ("Bo", "Baker", "555-201-0002", "1"),
                          ("Cy", "Cole", "", "")):
        admin.post("/teachers", data={"first_name": f, "last_name": l, "phone": ph, "sms_opt_in": opt,
                                      "login_username": l.lower(), "login_password": "teachpass1"})
    with SessionLocal() as db:
        A, B, C = [db.query(Teacher).filter_by(last_name=n).one().id for n in ("Able", "Baker", "Cole")]
    admin.post("/classes/new", data={"name": "3A", "grade": "3", "schedule": "ampm", "am_teacher_id": A, "pm_teacher_id": B})
    admin.post("/classes/new", data={"name": "4B", "grade": "4", "schedule": "ampm", "am_teacher_id": C, "pm_teacher_id": B})
    with SessionLocal() as db:
        yr = current_year(db).id
        c3 = db.query(SchoolClass).filter_by(name="3A").one()
        c4 = db.query(SchoolClass).filter_by(name="4B").one()
        assert [(p.session, p.teacher_id) for p in c3.periods] == [("AM", A), ("PM", B)]
        studs = []
        for i, (cls, f, l) in enumerate([(c3, "Maya", "Lopez"), (c3, "Liam", "Smith"), (c3, "Ava", "Patel"),
                                         (c4, "Noah", "Kim"), (c4, "Zoe", "Hall")]):
            s = Student(code=f"S{i}", first_name=f, last_name=l)
            db.add(s)
            db.flush()
            db.add(Enrollment(student_id=s.id, class_id=cls.id))
            studs.append(s.id)
        am3, pm3 = c3.periods[0].id, c3.periods[1].id
        am4 = c4.periods[0].id
        for sid, cp, day, code, cat in [(studs[0], am3, MON, "A", "absent"), (studs[1], am3, MON, "T", "tardy"),
                                        (studs[2], am3, MON, "P", "present"),
                                        (studs[2], pm3, FRI, "A", "absent"), (studs[0], pm3, FRI, "P", "present")]:
            db.add(Attendance(student_id=sid, class_period_id=cp, day=day, code=code, category=cat))
        db.commit()
        c3id, c4id = c3.id, c4.id

    # ---- teacher access
    t = appmod.app.test_client()
    login(t, "cole", "teachpass1")  # 4B morning only
    assert t.get("/").status_code == 200
    html = t.get("/classes").data.decode()
    assert "4B" in html and ">3A<" not in html
    assert "Noah" in t.get("/students").data.decode() and "Maya" not in t.get("/students").data.decode()
    for url in [f"/classes/{c3id}", f"/students/{studs[0]}", f"/attendance/{am3}", f"/print/period/{am3}",
                f"/reports?class_id={c3id}", "/teachers", "/import", "/texts", "/users", f"/students/{studs[0]}/edit",
                "/templates", "/years", "/students/badges", "/backup", "/export/students.csv"]:
        assert t.get(url).status_code == 403, url
    for url in [f"/classes/{c4id}", f"/students/{studs[3]}", f"/attendance/{am4}", f"/reports?class_id={c4id}",
                "/review", "/scan", "/print", "/sheets", "/reports/chronic", "/account"]:
        assert t.get(url).status_code == 200, url
    assert t.post(f"/classes/{c4id}", data={"action": "info", "name": "X"}).status_code == 403
    assert t.get(f"/print/period/{am4}").mimetype == "application/pdf"
    # Teacher B sees both classes and the hand-off panel on the dashboard
    login(t, "baker", "teachpass1")
    html = t.get(f"/?date={MON}").data.decode()
    assert "Before your session" in html and "Maya Lopez" in html and "morning attendance not turned in yet" in html
    assert t.post("/account", data={"current": "teachpass1", "new": "newpass99"}).status_code == 302
    login(t, "baker", "newpass99")

    # ---- texts content
    with SessionLocal() as db:
        aft = {m["name"]: m for m in notify.compose(db, "afternoon", MON)}
        mor = {m["name"]: m for m in notify.compose(db, "morning", MON)}
    b = aft["Bo Baker"]["body"]
    assert "Afternoon update Mon 12/21 - this morning:" in b
    assert "3A: Absent (1): Maya L.; Tardy (1): Liam S." in b and "4B: morning attendance not turned in yet." in b, b
    assert aft["Bo Baker"]["phone"] == "+15552010002"
    assert set(aft) == {"Bo Baker"} and set(mor) == {"Ann Able", "Cy Cole"}
    assert "Fri 12/18 afternoon: 3A: Absent (1): Ava P." in mor["Ann Able"]["body"], mor["Ann Able"]["body"]
    assert mor["Cy Cole"]["phone"] == "" and mor["Cy Cole"]["why_no_phone"] == "not opted in"
    print(b)
    print(mor["Ann Able"]["body"])

    # ---- sending: test mode, then live (Twilio mocked), no duplicates
    with SessionLocal() as db:
        st = notify.send_slot(db, "morning", MON)
        assert st["test"] == 1 and st["skipped"] == 1, st
        set_setting(db, "sms_live", "1")
        db.commit()
        sent = []
        notify.twilio_send = lambda db_, to, body: sent.append((to, body)) or "SM123"
        st = notify.send_slot(db, "morning", MON)
        assert st["sent"] == 1 and sent[0][0] == "+15552010001", st
        st = notify.send_slot(db, "morning", MON)
        assert st["already"] == 1 and len(sent) == 1, st
        # Office summary
        set_setting(db, "sms_office_numbers", "555-999-0000")
        db.commit()
        office = [m for m in notify.compose(db, "afternoon", MON) if m["name"] == "Office"]
        assert office and "3A:" in office[0]["body"] and "4B:" in office[0]["body"]
        set_setting(db, "sms_office_numbers", "")
        # No-school day
        set_setting(db, "sms_no_school_dates", "2026-12-22")
        db.commit()
        assert "No school" in notify.send_slot(db, "afternoon", date(2026, 12, 22)).get("note", "")
        assert notify.previous_school_day(db, date(2026, 12, 23)) == MON
        # Scheduler: fires once after the set time, never twice
        set_setting(db, "sms_enabled", "1")
        set_setting(db, "sms_afternoon_time", "12:15")
        db.commit()
    notify.tick(datetime(2026, 12, 21, 12, 0))
    assert len(sent) == 1  # not yet time
    notify.tick(datetime(2026, 12, 21, 12, 16))
    assert len(sent) == 2 and sent[1][0] == "+15552010002", sent
    notify.tick(datetime(2026, 12, 21, 12, 20))
    assert len(sent) == 2
    notify.tick(datetime(2026, 12, 21, 20, 0))  # morning slot is long past its 3-hour window
    assert len(sent) == 2

    # ---- admin texts page renders and its buttons work
    login(admin, "admin", "password123")
    assert b"Bo Baker" in admin.get(f"/texts?date={MON}").data
    admin.post("/texts", data={"action": "settings", "sms_morning_time": "07:30", "sms_afternoon_time": "12:15",
                               "sms_name_format": "full", "twilio_sid": "AC1", "twilio_from": "+15550000000",
                               "twilio_token": "tok"})
    with SessionLocal() as db:
        assert notify.setting(db, "twilio_token") == "tok" and notify.setting(db, "sms_live") == "0"
        assert "Maya Lopez" in notify.compose(db, "afternoon", MON)[0]["body"]
    r = admin.post("/texts", data={"action": "send_afternoon", "date": MON.isoformat(), "resend": "1"})
    assert r.status_code == 302
    for url in ["/teachers", f"/teachers?edit={A}", "/users", f"/classes/{c3id}", "/classes", "/"]:
        assert admin.get(url).status_code == 200, url
    with SessionLocal() as db:
        assert db.query(TextLog).count() >= 3
    print("Teacher access + daily texts test passed")


def test_migration_of_old_database():
    """A database created by the first version gets the new columns added automatically."""
    d = tempfile.mkdtemp()
    old = subprocess.run(["git", "show", "4d2ea5d:models.py"], cwd=ROOT, capture_output=True, text=True)
    if old.returncode != 0:
        return
    old_dir = tempfile.mkdtemp()
    with open(os.path.join(old_dir, "models.py"), "w") as f:
        f.write(old.stdout)
    env = dict(os.environ, ATTENDANCE_DATA=d)
    subprocess.run([sys.executable, "-c", "import models; models.init_db()"], cwd=old_dir, env=env, check=True)
    out = subprocess.run([sys.executable, "-c", "import models; models.init_db();"
                          "from models import *; db=SessionLocal(); print(db.query(ClassPeriod).count(),"
                          " db.query(Teacher).count(), db.query(User).count())"],
                         cwd=ROOT, env=env, capture_output=True, text=True)
    assert out.returncode == 0, out.stderr
    print("Migration test passed")


def test_teachers_texts():
    run()


if __name__ == "__main__":
    run()
    test_migration_of_old_database()
