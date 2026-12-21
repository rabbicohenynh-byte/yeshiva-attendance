"""Load sample data so you can try the app:  python demo_data.py
Logins: admin / password123 (everything) and teacher logins smith, chen, lee, ortiz, park / teacher123"""
import random
from datetime import date, timedelta

from werkzeug.security import generate_password_hash

from models import (Attendance, ClassPeriod, set_setting, Contact, Enrollment, SchoolClass, SessionLocal, Student, Teacher,
                    Template, User, current_year, init_db)

FIRST = "Maya Liam Ava Noah Emma Lucas Mia Ethan Zoe Mason Ella Leo Aria Owen Nora Jack Lily Eli Chloe Ben Ruby Sam Isla Max Ivy Finn".split()
LAST = "Lopez Smith Patel Nguyen Johnson Garcia Kim Brown Davis Wilson Cohen Rivera Ali Clark Lewis Young Hall Allen".split()

init_db()
random.seed(7)
with SessionLocal() as db:
    if not db.query(User).first():
        db.add(User(username="admin", password_hash=generate_password_hash("password123"), role="admin"))
    yr = current_year(db)
    teachers = [Teacher(first_name=f, last_name=l, email=f"{f[0].lower()}{l.lower()}@school.org",
                        phone=f"555-300-00{i:02d}", sms_opt_in=True)
                for i, (f, l) in enumerate([("Jane", "Smith"), ("Robert", "Chen"), ("Ann", "Lee"), ("David", "Ortiz"),
                                            ("Grace", "Park")])]
    db.add_all(teachers)
    db.flush()
    for t in teachers:
        db.add(User(username=t.last_name.lower(), password_hash=generate_password_hash("teacher123"), role="teacher",
                    teacher_id=t.id))
    # Morning teachers Smith/Chen/Lee; afternoon teachers Ortiz (3A, 3B) and Park (4A)
    pm_for = {0: 3, 1: 3, 2: 4}
    segs = {sess: db.query(Template).filter_by(default_for=sess).one().segments for sess in ("AM", "PM")}
    n = 1000
    today = date.today()
    for ci, (name, grade) in enumerate([("3A", "3"), ("3B", "3"), ("4A", "4")]):
        cls = SchoolClass(name=name, grade=grade, room=str(101 + ci), school_year_id=yr.id)
        db.add(cls)
        db.flush()
        cps = [ClassPeriod(class_id=cls.id, period="AM", session="AM", teacher_id=teachers[ci].id),
               ClassPeriod(class_id=cls.id, period="PM", session="PM", teacher_id=teachers[pm_for[ci]].id)]
        db.add_all(cps)
        db.flush()
        for i in range(random.randint(22, 29)):
            n += 1
            f, l = random.choice(FIRST), random.choice(LAST)
            st = Student(code=str(n), first_name=f, last_name=l, grade=grade, dob=f"{2026 - 6 - int(grade)}-0{random.randint(1, 9)}-1{random.randint(0, 9)}",
                         address=f"{random.randint(10, 999)} Maple Ave", city="Springfield", state="IL", zip="62701",
                         allergies="Peanuts" if random.random() < 0.08 else "",
                         medical_conditions="Asthma - inhaler in nurse office" if random.random() < 0.06 else "")
            db.add(st)
            db.flush()
            db.add(Contact(student_id=st.id, name=f"{random.choice(FIRST)} {l}", relationship_="Mother", phone=f"555-01{n % 100:02d}"))
            db.add(Contact(student_id=st.id, name=f"{random.choice(FIRST)} {l}", relationship_="Father", phone=f"555-02{n % 100:02d}", priority=2))
            db.add(Enrollment(student_id=st.id, class_id=cls.id))
            chronic = random.random() < 0.1
            for back in range(0, 30):
                d = today - timedelta(days=back)
                if d.weekday() >= 5:
                    continue
                for cp in cps:
                    for seg in segs[cp.session]:
                        roll = random.random()
                        code, cat = ("H", "present")
                        if roll < (0.15 if chronic else 0.03):
                            code, cat = ("A", "absent")
                        elif roll < (0.20 if chronic else 0.06):
                            code, cat = ("L", "tardy")
                        db.add(Attendance(student_id=st.id, class_period_id=cp.id, day=d, segment=seg, code=code,
                                          category=cat, source="manual"))
    set_setting(db, "sms_name_format", "initial")
    db.commit()
print("Demo data loaded. Run: python app.py  then sign in as admin / password123")
