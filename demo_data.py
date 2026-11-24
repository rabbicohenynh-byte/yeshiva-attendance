"""Load sample data so you can try the app:  python demo_data.py   (login: admin / password123)"""
import random
from datetime import date, timedelta

from werkzeug.security import generate_password_hash

from models import (Attendance, ClassPeriod, Contact, Enrollment, SchoolClass, SessionLocal, Student, Teacher,
                    Template, User, current_year, init_db)

FIRST = "Maya Liam Ava Noah Emma Lucas Mia Ethan Zoe Mason Ella Leo Aria Owen Nora Jack Lily Eli Chloe Ben Ruby Sam Isla Max Ivy Finn".split()
LAST = "Lopez Smith Patel Nguyen Johnson Garcia Kim Brown Davis Wilson Cohen Rivera Ali Clark Lewis Young Hall Allen".split()

init_db()
random.seed(7)
with SessionLocal() as db:
    if not db.query(User).first():
        db.add(User(username="admin", password_hash=generate_password_hash("password123"), role="admin"))
    yr = current_year(db)
    teachers = [Teacher(first_name=f, last_name=l, email=f"{f[0].lower()}{l.lower()}@school.org")
                for f, l in [("Jane", "Smith"), ("Robert", "Chen"), ("Ann", "Lee"), ("David", "Ortiz"), ("Grace", "Park")]]
    db.add_all(teachers)
    weekly = db.query(Template).filter_by(mode="weekly").first()
    teachers[4].template = weekly
    db.flush()
    n = 1000
    today = date.today()
    for ci, (name, grade) in enumerate([("3A", "3"), ("3B", "3"), ("4A", "4")]):
        cls = SchoolClass(name=name, grade=grade, room=str(101 + ci), school_year_id=yr.id)
        db.add(cls)
        db.flush()
        cps = [ClassPeriod(class_id=cls.id, period="1", subject="Homeroom", teacher_id=teachers[ci].id),
               ClassPeriod(class_id=cls.id, period="2", subject="Math", teacher_id=teachers[3].id),
               ClassPeriod(class_id=cls.id, period="3", subject="Science", teacher_id=teachers[4].id)]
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
            for back in range(1, 30):
                d = today - timedelta(days=back)
                if d.weekday() >= 5:
                    continue
                for cp in cps:
                    roll = random.random()
                    code, cat = ("P", "present")
                    if roll < (0.15 if chronic else 0.03):
                        code, cat = ("A", "absent")
                    elif roll < (0.18 if chronic else 0.05):
                        code, cat = ("T", "tardy")
                    elif roll < 0.06:
                        code, cat = ("E", "excused")
                    db.add(Attendance(student_id=st.id, class_period_id=cp.id, day=d, code=code, category=cat, source="manual"))
    db.commit()
print("Demo data loaded. Run: python app.py  then sign in as admin / password123")
