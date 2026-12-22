"""School attendance system - web app.

Run:  python app.py      then open http://localhost:5000  (other devices: http://<this-computer-ip>:5000)
"""
from __future__ import annotations

import csv
import io
import json
import os
import secrets
import uuid
import zipfile
from collections import Counter, defaultdict
from datetime import date, datetime, timedelta
from functools import wraps

from flask import (Flask, Response, abort, flash, g, redirect, render_template, request, send_file,
                   send_from_directory, session, url_for)
from sqlalchemy import func, or_
from werkzeug.security import check_password_hash, generate_password_hash
from werkzeug.utils import secure_filename

import importer
import layout as L
import notify
import omr
import reports_pdf
import sheets
from models import (CATEGORIES, DATA_DIR, SESSION_NAMES, Attendance, ClassPeriod, Contact, Enrollment, Scan, ScanRow,
                    SchoolClass, SchoolYear, SessionLocal, Sheet, Student, Teacher, Template, TextLog, User,
                    current_year, get_setting, init_db, set_setting)

PHOTO_DIR = os.path.join(DATA_DIR, "photos")
SCAN_DIR = os.path.join(DATA_DIR, "scans")
IMPORT_DIR = os.path.join(DATA_DIR, "imports")
for d in (PHOTO_DIR, SCAN_DIR, IMPORT_DIR):
    os.makedirs(d, exist_ok=True)


def _secret_key():
    p = os.path.join(DATA_DIR, ".secret_key")
    if not os.path.exists(p):
        with open(p, "w") as f:
            f.write(secrets.token_hex(32))
    return open(p).read().strip()


app = Flask(__name__)
app.config.update(SECRET_KEY=os.environ.get("SECRET_KEY") or _secret_key(), MAX_CONTENT_LENGTH=512 * 1024 * 1024)
init_db()
if os.environ.get("ATTENDANCE_SCHEDULER", "1") != "0":
    notify.start_scheduler()  # sends the daily morning/afternoon texts at the times set on the Texts page

# Pages a teacher login may open. Every one of them also checks that the class/student is the teacher's own.
TEACHER_ENDPOINTS = {
    "dashboard", "logout", "account", "students", "student_view", "emergency_card", "photo", "badges", "classes",
    "class_view", "print_sheets", "print_one", "sheets_list", "sheet_reprint", "scan_upload", "scan_batch",
    "scan_detail", "scan_img", "review", "take_attendance", "reports", "chronic", "reports_print",
}


# ---------------------------------------------------------------- helpers
@app.before_request
def _open_db():
    g.db = SessionLocal()
    open_paths = ("login", "setup", "static")
    if request.endpoint in open_paths:
        return
    if not g.db.query(User).first():
        return redirect(url_for("setup"))
    if not session.get("uid"):
        return redirect(url_for("login", next=request.path))
    g.user = g.db.get(User, session["uid"])
    if not g.user:
        session.clear()
        return redirect(url_for("login"))
    if g.user.role == "teacher" and request.endpoint not in TEACHER_ENDPOINTS:
        abort(403)


@app.teardown_request
def _close_db(exc):
    db = g.pop("db", None)
    if db:
        db.close()


def admin_required(fn):
    @wraps(fn)
    def wrapper(*a, **kw):
        if getattr(g, "user", None) is None or g.user.role != "admin":
            abort(403)
        return fn(*a, **kw)
    return wrapper


def is_teacher() -> bool:
    return getattr(g, "user", None) is not None and g.user.role == "teacher"


def my_cp_ids(db) -> set[int] | None:
    """Class-period ids the signed-in user may see. None = everything (admin / office staff)."""
    if not is_teacher():
        return None
    if not g.user.teacher_id:
        return set()
    return {i for (i,) in db.query(ClassPeriod.id).filter(ClassPeriod.teacher_id == g.user.teacher_id)}


def my_class_ids(db) -> set[int] | None:
    ids = my_cp_ids(db)
    if ids is None:
        return None
    return {c for (c,) in db.query(ClassPeriod.class_id).filter(ClassPeriod.id.in_(ids or [0]))}


def require_class(db, class_id):
    allowed = my_class_ids(db)
    if allowed is not None and class_id not in allowed:
        abort(403)


def require_cp(db, cp_id):
    allowed = my_cp_ids(db)
    if allowed is not None and cp_id not in allowed:
        abort(403)


def require_student(db, st: Student):
    allowed = my_class_ids(db)
    if allowed is not None and not any(e.class_id in allowed for e in st.enrollments):
        abort(403)


@app.context_processor
def _ctx():
    db = getattr(g, "db", None)
    pending = 0
    year = None
    if db is not None and session.get("uid") and getattr(g, "user", None) is not None:
        q = db.query(ScanRow).filter_by(flagged=True, resolved=False)
        cps = my_cp_ids(db)
        if cps is not None:
            q = q.join(Scan).join(Sheet).filter(Sheet.class_period_id.in_(cps or [0]))
        pending = q.count()
        year = current_year(db)
    return {"pending_reviews": pending, "cur_year": year, "today": date.today(), "CATEGORIES": CATEGORIES,
            "is_teacher": is_teacher(), "SESSION_NAMES": SESSION_NAMES}


def parse_date(s, default=None):
    try:
        return datetime.strptime(s, "%Y-%m-%d").date()
    except (TypeError, ValueError):
        return default if default is not None else date.today()


def school_days(start: date, end: date):
    d = start
    while d <= end:
        if d.weekday() < 5:
            yield d
        d += timedelta(days=1)


def form_bool(name):
    return request.form.get(name) in ("1", "on", "true", "yes")


def category_for(statuses: list[dict], code: str) -> str:
    for s in statuses:
        if s["code"] == code:
            return s.get("category", "present")
    return "present"


def save_attendance(db, student_id, cp_id, day, code, statuses, source="manual", scan_id=None, note=None, segment=""):
    rec = db.query(Attendance).filter_by(student_id=student_id, class_period_id=cp_id, day=day, segment=segment).first()
    if not code:
        if rec:
            db.delete(rec)
        return
    if not rec:
        rec = Attendance(student_id=student_id, class_period_id=cp_id, day=day, segment=segment)
        db.add(rec)
    rec.code, rec.category, rec.source, rec.scan_id = code, category_for(statuses, code), source, scan_id
    if note is not None:
        rec.note = note
    rec.updated_at = datetime.now()


def year_classes(db, year_id=None):
    year_id = year_id or current_year(db).id
    return db.query(SchoolClass).filter_by(school_year_id=year_id).order_by(SchoolClass.grade, SchoolClass.name).all()


def year_periods(db, year_id=None):
    year_id = year_id or current_year(db).id
    q = db.query(ClassPeriod).join(SchoolClass).filter(SchoolClass.school_year_id == year_id)
    cps = my_cp_ids(db)
    if cps is not None:
        q = q.filter(ClassPeriod.id.in_(cps or [0]))
    return q.order_by(SchoolClass.grade, SchoolClass.name, ClassPeriod.period).all()


def visible_classes(db, year_id=None):
    allowed = my_class_ids(db)
    return [c for c in year_classes(db, year_id) if allowed is None or c.id in allowed]


# ---------------------------------------------------------------- auth
@app.route("/setup", methods=["GET", "POST"])
def setup():
    if g.db.query(User).first():
        return redirect(url_for("login"))
    if request.method == "POST":
        u, p = request.form["username"].strip(), request.form["password"]
        if len(p) < 8:
            flash("Password must be at least 8 characters.", "error")
        else:
            g.db.add(User(username=u, password_hash=generate_password_hash(p), role="admin"))
            if request.form.get("school_name"):
                for t in g.db.query(Template).all():
                    t.school_name = request.form["school_name"].strip()
            g.db.commit()
            flash("Admin account created. Please sign in.", "ok")
            return redirect(url_for("login"))
    return render_template("setup.html")


@app.route("/login", methods=["GET", "POST"])
def login():
    if request.method == "POST":
        u = g.db.query(User).filter_by(username=request.form["username"].strip()).first()
        if u and check_password_hash(u.password_hash, request.form["password"]):
            session.clear()
            session["uid"] = u.id
            nxt = request.args.get("next") or ""
            return redirect(nxt if nxt.startswith("/") and not nxt.startswith("//") else url_for("dashboard"))
        flash("Wrong username or password.", "error")
    return render_template("login.html")


@app.route("/logout")
def logout():
    session.clear()
    return redirect(url_for("login"))


@app.route("/users", methods=["GET", "POST"])
@admin_required
def users():
    if request.method == "POST":
        if request.form.get("delete"):
            u = g.db.get(User, int(request.form["delete"]))
            if u and u.id != g.user.id:
                g.db.delete(u)
        else:
            u = g.db.query(User).filter_by(username=request.form["username"].strip()).first()
            if not u:
                u = User(username=request.form["username"].strip())
                g.db.add(u)
            if len(request.form["password"]) < 8:
                flash("Password must be at least 8 characters.", "error")
                return redirect(url_for("users"))
            u.password_hash = generate_password_hash(request.form["password"])
            u.role = request.form.get("role", "staff")
            u.teacher_id = int(request.form["teacher_id"]) if u.role == "teacher" and request.form.get("teacher_id") else None
            if u.role == "teacher" and not u.teacher_id:
                g.db.rollback()
                flash("Pick which teacher this login belongs to.", "error")
                return redirect(url_for("users"))
        g.db.commit()
        return redirect(url_for("users"))
    return render_template("users.html", users=g.db.query(User).order_by(User.username).all(),
                           teachers=g.db.query(Teacher).filter_by(active=True).order_by(Teacher.last_name).all())


@app.route("/account", methods=["GET", "POST"])
def account():
    if request.method == "POST":
        if not check_password_hash(g.user.password_hash, request.form["current"]):
            flash("Current password is wrong.", "error")
        elif len(request.form["new"]) < 8:
            flash("New password must be at least 8 characters.", "error")
        else:
            g.user.password_hash = generate_password_hash(request.form["new"])
            g.db.commit()
            flash("Password changed.", "ok")
        return redirect(url_for("account"))
    return render_template("account.html")


# ---------------------------------------------------------------- dashboard
@app.route("/")
def dashboard():
    db = g.db
    day = parse_date(request.args.get("date"))
    periods = year_periods(db)
    cps = my_cp_ids(db)
    # Per class period: count STUDENTS (a student can have several marks, one per section like Shachris)
    worst = {}
    rank = {"present": 0, "tardy": 1, "excused": 2, "absent": 3}
    for cp_id, sid, cat in db.query(Attendance.class_period_id, Attendance.student_id, Attendance.category).filter(
            Attendance.day == day):
        if rank.get(cat, 0) >= rank.get(worst.get((cp_id, sid)), -1):
            worst[(cp_id, sid)] = cat
    counts = defaultdict(Counter)
    for (cp_id, _sid), cat in worst.items():
        counts[cp_id][cat] += 1
    rows = []
    for cp in periods:
        c = counts.get(cp.id, Counter())
        rows.append({"cp": cp, "counts": c, "taken": sum(c.values()) > 0, "roster": len(cp.school_class.students)})
    aq = db.query(Attendance).filter(Attendance.day == day, Attendance.category.in_(["absent", "excused"]))
    if cps is not None:
        aq = aq.filter(Attendance.class_period_id.in_(cps or [0]))
    absent = aq.join(Student).order_by(Student.last_name).all()
    # "Before your session" panel: what the previous teacher recorded for each of my AM/PM classes
    handoff = []
    fmt = notify.setting(db, "sms_name_format")
    for cp in periods:
        if cp.session == "PM":
            handoff.append((cp, "This morning", notify.class_status(db, cp.school_class, "AM", day, "full", True)))
        elif cp.session == "AM":
            prev = notify.previous_school_day(db, day)
            handoff.append((cp, f"{prev.strftime('%a %m/%d')} afternoon",
                            notify.class_status(db, cp.school_class, "PM", prev, "full", True)))
    seen, absent_students = set(), []
    for a in absent:
        if a.student_id not in seen:
            seen.add(a.student_id)
            absent_students.append(a)
    n_students = (db.query(Student).filter_by(active=True).count() if cps is None else
                  len({s.id for cp in periods for s in cp.school_class.students}))
    return render_template("dashboard.html", day=day, rows=rows, absent=absent_students, handoff=handoff,
                           n_students=n_students,
                           missing=sum(1 for r in rows if not r["taken"]))


# ---------------------------------------------------------------- students
@app.route("/students")
def students():
    db = g.db
    q = db.query(Student)
    s = request.args.get("q", "").strip()
    if s:
        like = f"%{s}%"
        q = q.filter(or_(Student.first_name.ilike(like), Student.last_name.ilike(like), Student.code.ilike(like),
                         Student.preferred_name.ilike(like)))
    allowed = my_class_ids(db)
    if allowed is not None:
        q = q.filter(Student.id.in_(db.query(Enrollment.student_id).filter(Enrollment.class_id.in_(allowed or [0]))))
    if request.args.get("class_id"):
        q = q.join(Enrollment).filter(Enrollment.class_id == int(request.args["class_id"]))
    if request.args.get("grade"):
        q = q.filter(Student.grade == request.args["grade"])
    if not request.args.get("inactive"):
        q = q.filter(Student.active.is_(True))
    if request.args.get("unassigned"):
        yr = current_year(db).id
        enrolled = db.query(Enrollment.student_id).join(SchoolClass).filter(SchoolClass.school_year_id == yr)
        q = q.filter(~Student.id.in_(enrolled))
    rows = q.order_by(Student.last_name, Student.first_name).all()
    grades = sorted({g_ for (g_,) in db.query(Student.grade).distinct() if g_})
    return render_template("students.html", students=rows, classes=visible_classes(db), grades=grades)


STUDENT_TEXT_FIELDS = ["code", "first_name", "last_name", "preferred_name", "dob", "gender", "grade", "address", "city",
                       "state", "zip", "allergies", "medical_conditions", "medications", "doctor_name", "doctor_phone",
                       "emergency_notes", "notes"]


def _save_photo(st: Student, f):
    if not f or not f.filename:
        return
    ext = os.path.splitext(f.filename)[1].lower()
    if ext not in (".jpg", ".jpeg", ".png", ".gif", ".webp"):
        flash("Photo must be JPG, PNG, GIF or WEBP.", "error")
        return
    name = f"{secure_filename(st.code)}_{uuid.uuid4().hex[:6]}{ext}"
    f.save(os.path.join(PHOTO_DIR, name))
    st.photo = name


@app.route("/students/new", methods=["GET", "POST"])
@app.route("/students/<int:sid>/edit", methods=["GET", "POST"])
def student_edit(sid=None):
    db = g.db
    st = db.get(Student, sid) if sid else None
    if sid and not st:
        abort(404)
    if request.method == "POST":
        if not st:
            st = Student(code="", first_name="", last_name="")
            db.add(st)
        for f in STUDENT_TEXT_FIELDS:
            setattr(st, f, request.form.get(f, "").strip())
        if not st.code:
            st.code = importer.gen_code(db)
        dup = db.query(Student).filter(Student.code == st.code, Student.id != (st.id or 0)).first()
        if dup:
            flash(f"Student ID {st.code} is already used by {dup.display_name}.", "error")
            db.rollback()
            return render_template("student_edit.html", st=st, classes=year_classes(db))
        st.active = form_bool("active") if sid else True
        _save_photo(st, request.files.get("photo"))
        db.flush()
        # contacts
        st.contacts.clear()
        db.flush()
        names = request.form.getlist("c_name")
        for i, name in enumerate(names):
            phone = request.form.getlist("c_phone")[i].strip()
            if not (name.strip() or phone):
                continue
            st.contacts.append(Contact(
                name=name.strip(), relationship_=request.form.getlist("c_rel")[i].strip(), phone=phone,
                alt_phone=request.form.getlist("c_alt")[i].strip(), email=request.form.getlist("c_email")[i].strip(),
                is_emergency=str(i) in request.form.getlist("c_emerg"),
                can_pickup=str(i) in request.form.getlist("c_pickup"), priority=i + 1))
        if not sid and request.form.get("class_id"):
            db.add(Enrollment(student_id=st.id, class_id=int(request.form["class_id"])))
        db.commit()
        flash("Student saved.", "ok")
        return redirect(url_for("student_view", sid=st.id))
    return render_template("student_edit.html", st=st, classes=year_classes(db))


def attendance_summary(records):
    c = Counter(r.category for r in records)
    total = sum(c.values())
    attended = c["present"] + c["tardy"]
    return {"counts": c, "total": total, "rate": (attended / total * 100) if total else None,
            "absence_rate": ((c["absent"] + c["excused"]) / total * 100) if total else None}


@app.route("/students/<int:sid>")
def student_view(sid):
    db = g.db
    st = db.get(Student, sid) or abort(404)
    require_student(db, st)
    start = parse_date(request.args.get("start"), date.today() - timedelta(days=90))
    end = parse_date(request.args.get("end"), date.today())
    recs = (db.query(Attendance).filter(Attendance.student_id == sid, Attendance.day.between(start, end))
            .order_by(Attendance.day.desc()).all())
    by_period = defaultdict(list)
    for r in recs:
        by_period[r.class_period].append(r)
    period_summ = [(cp, attendance_summary(rs)) for cp, rs in by_period.items()]
    # daily view: a day counts as absent if absent in every period recorded that day
    days = defaultdict(list)
    for r in recs:
        days[r.day].append(r)
    year = current_year(db)
    cur_classes = [e.school_class for e in st.enrollments if e.school_class.school_year_id == year.id]
    other = [c for c in year_classes(db) if c not in cur_classes]
    return render_template("student_view.html", st=st, recs=recs, summary=attendance_summary(recs),
                           period_summ=period_summ, start=start, end=end, cur_classes=cur_classes,
                           other_classes=other, past=[e.school_class for e in st.enrollments
                                                      if e.school_class.school_year_id != year.id],
                           days=sorted(days.items(), reverse=True))


@app.route("/students/<int:sid>/classes", methods=["POST"])
def student_classes(sid):
    db = g.db
    st = db.get(Student, sid) or abort(404)
    action = request.form["action"]
    if action == "add" and request.form.get("class_id"):
        cid = int(request.form["class_id"])
        if not db.query(Enrollment).filter_by(student_id=sid, class_id=cid).first():
            db.add(Enrollment(student_id=sid, class_id=cid))
    elif action == "remove":
        db.query(Enrollment).filter_by(student_id=sid, class_id=int(request.form["class_id"])).delete()
    elif action == "move":
        frm, to = int(request.form["from_id"]), int(request.form["class_id"])
        db.query(Enrollment).filter_by(student_id=sid, class_id=frm).delete()
        if not db.query(Enrollment).filter_by(student_id=sid, class_id=to).first():
            db.add(Enrollment(student_id=sid, class_id=to))
    db.commit()
    flash("Class assignment updated.", "ok")
    return redirect(url_for("student_view", sid=st.id))


@app.route("/photos/<path:name>")
def photo(name):
    if is_teacher():
        st = g.db.query(Student).filter_by(photo=name).first() or abort(404)
        require_student(g.db, st)
    return send_from_directory(PHOTO_DIR, name)


@app.route("/students/photos", methods=["GET", "POST"])
def photos_bulk():
    """Upload a ZIP of photos named by student ID (e.g. S123456.jpg)."""
    if request.method == "POST":
        f = request.files.get("zip")
        n, missing = 0, []
        with zipfile.ZipFile(f.stream) as z:
            for info in z.infolist():
                base, ext = os.path.splitext(os.path.basename(info.filename))
                if info.is_dir() or ext.lower() not in (".jpg", ".jpeg", ".png") or base.startswith("."):
                    continue
                st = g.db.query(Student).filter_by(code=base).first()
                if not st:
                    missing.append(base)
                    continue
                name = f"{secure_filename(st.code)}_{uuid.uuid4().hex[:6]}{ext.lower()}"
                with open(os.path.join(PHOTO_DIR, name), "wb") as out:
                    out.write(z.read(info))
                st.photo = name
                n += 1
        g.db.commit()
        flash(f"Attached {n} photos." + (f" No student found for: {', '.join(missing[:20])}" if missing else ""), "ok")
        return redirect(url_for("students"))
    return render_template("photos_bulk.html")


@app.route("/students/badges")
def badges():
    db = g.db
    if request.args.get("class_id"):
        cls = db.get(SchoolClass, int(request.args["class_id"])) or abort(404)
        require_class(db, cls.id)
        studs = [(s, cls.name) for s in cls.students]
    elif request.args.get("sid"):
        s = db.get(Student, int(request.args["sid"])) or abort(404)
        require_student(db, s)
        studs = [(s, "")]
    elif is_teacher():
        abort(403)
    else:
        studs = [(s, "") for s in db.query(Student).filter_by(active=True).order_by(Student.last_name)]
    data = [{"name": s.display_name, "code": s.code, "grade": s.grade, "class_name": c,
             "photo_path": os.path.join(PHOTO_DIR, s.photo) if s.photo else None} for s, c in studs]
    return send_file(io.BytesIO(sheets.render_badges(data)), mimetype="application/pdf",
                     download_name="badges.pdf")


@app.route("/students/<int:sid>/emergency")
def emergency_card(sid):
    st = g.db.get(Student, sid) or abort(404)
    require_student(g.db, st)
    return render_template("emergency_card.html", st=st)


# ---------------------------------------------------------------- classes
@app.route("/classes")
def classes():
    db = g.db
    years = db.query(SchoolYear).order_by(SchoolYear.name.desc()).all()
    yid = int(request.args.get("year_id") or current_year(db).id)
    return render_template("classes.html", classes=visible_classes(db, yid), years=years, year_id=yid,
                           teachers=db.query(Teacher).filter_by(active=True).order_by(Teacher.last_name).all())


@app.route("/classes/new", methods=["POST"])
def class_new():
    db = g.db
    cls = SchoolClass(name=request.form["name"].strip(), grade=request.form.get("grade", "").strip(),
                      room=request.form.get("room", "").strip(),
                      school_year_id=int(request.form.get("year_id") or current_year(db).id))
    db.add(cls)
    db.flush()
    if request.form.get("schedule") == "ampm":
        for sess, field in (("AM", "am_teacher_id"), ("PM", "pm_teacher_id")):
            db.add(ClassPeriod(class_id=cls.id, period=sess, session=sess,
                               teacher_id=int(request.form[field]) if request.form.get(field) else None))
    elif request.form.get("teacher_id"):
        db.add(ClassPeriod(class_id=cls.id, teacher_id=int(request.form["teacher_id"]),
                           period=request.form.get("period") or "1"))
    db.commit()
    return redirect(url_for("class_view", cid=cls.id))


@app.route("/classes/<int:cid>", methods=["GET", "POST"])
def class_view(cid):
    db = g.db
    cls = db.get(SchoolClass, cid) or abort(404)
    require_class(db, cid)
    if request.method == "POST" and is_teacher():
        abort(403)
    if request.method == "POST":
        a = request.form["action"]
        if a == "info":
            cls.name = request.form["name"].strip()
            cls.grade = request.form.get("grade", "").strip()
            cls.room = request.form.get("room", "").strip()
        elif a == "add_period":
            sess = request.form.get("session", "")
            db.add(ClassPeriod(class_id=cid, period=request.form.get("period") or sess or "1", session=sess,
                               teacher_id=int(request.form["teacher_id"]) if request.form.get("teacher_id") else None,
                               subject=request.form.get("subject", "").strip(),
                               template_id=int(request.form["template_id"]) if request.form.get("template_id") else None))
        elif a == "edit_period":
            cp = db.get(ClassPeriod, int(request.form["cp_id"]))
            cp.period = request.form.get("period") or cp.period
            cp.subject = request.form.get("subject", "").strip()
            cp.session = request.form.get("session", "")
            cp.teacher_id = int(request.form["teacher_id"]) if request.form.get("teacher_id") else None
            cp.template_id = int(request.form["template_id"]) if request.form.get("template_id") else None
        elif a == "delete_period":
            cp = db.get(ClassPeriod, int(request.form["cp_id"]))
            if db.query(Attendance).filter_by(class_period_id=cp.id).count() and not form_bool("confirm"):
                flash("That period has attendance records. Tick 'confirm' to delete it and its records.", "error")
            else:
                db.delete(cp)
        elif a == "add_students":
            for sid in request.form.getlist("student_ids"):
                if not db.query(Enrollment).filter_by(student_id=int(sid), class_id=cid).first():
                    db.add(Enrollment(student_id=int(sid), class_id=cid))
        elif a in ("remove_students", "move_students"):
            ids = [int(x) for x in request.form.getlist("sel")]
            if a == "move_students" and not request.form.get("target_id"):
                flash("Choose a class to move the students to.", "error")
            else:
                for sid in ids:
                    db.query(Enrollment).filter_by(student_id=sid, class_id=cid).delete()
                    if a == "move_students":
                        tid = int(request.form["target_id"])
                        if not db.query(Enrollment).filter_by(student_id=sid, class_id=tid).first():
                            db.add(Enrollment(student_id=sid, class_id=tid))
                flash(f"{len(ids)} student(s) {'moved' if a == 'move_students' else 'removed'}.", "ok")
        elif a == "delete_class":
            if form_bool("confirm"):
                db.delete(cls)
                db.commit()
                flash("Class deleted.", "ok")
                return redirect(url_for("classes"))
            flash("Tick 'confirm' to delete the class.", "error")
        db.commit()
        return redirect(url_for("class_view", cid=cid))
    enrolled_ids = {e.student_id for e in cls.enrollments}
    yr_enrolled = {sid for (sid,) in db.query(Enrollment.student_id).join(SchoolClass)
                   .filter(SchoolClass.school_year_id == cls.school_year_id)}
    candidates = (db.query(Student).filter(Student.active.is_(True), ~Student.id.in_(enrolled_ids or [0]))
                  .order_by(Student.last_name, Student.first_name).all())
    return render_template("class_view.html", cls=cls, candidates=candidates, unassigned=yr_enrolled,
                           mine=my_cp_ids(db),
                           teachers=db.query(Teacher).filter_by(active=True).order_by(Teacher.last_name).all(),
                           templates=db.query(Template).order_by(Template.name).all(),
                           other_classes=[c for c in year_classes(db, cls.school_year_id) if c.id != cid])


def _promote(db, cls: SchoolClass, year_id: int, name: str, grade: str, carry_students: bool,
             teacher_map: dict[int, int | None] | None = None) -> SchoolClass:
    new = SchoolClass(name=name, grade=grade, room=cls.room, school_year_id=year_id, promoted_from_id=cls.id)
    db.add(new)
    db.flush()
    for cp in cls.periods:
        tid = teacher_map.get(cp.id, cp.teacher_id) if teacher_map is not None else cp.teacher_id
        db.add(ClassPeriod(class_id=new.id, period=cp.period, subject=cp.subject, teacher_id=tid,
                           session=cp.session, template_id=cp.template_id))
    if carry_students:
        for s in cls.students:
            db.add(Enrollment(student_id=s.id, class_id=new.id))
            if grade:
                s.grade = grade
    return new


def _next_grade(gr: str) -> str:
    gr = (gr or "").strip()
    if gr.upper() in ("K", "KG", "KINDERGARTEN"):
        return "1"
    if gr.upper() in ("PK", "PRE-K", "PREK"):
        return "K"
    try:
        return str(int(gr) + 1)
    except ValueError:
        return gr


@app.route("/classes/<int:cid>/promote", methods=["GET", "POST"])
def class_promote(cid):
    """Move an entire class to a new grade / teacher(s) / school year."""
    db = g.db
    cls = db.get(SchoolClass, cid) or abort(404)
    years = db.query(SchoolYear).order_by(SchoolYear.name).all()
    if request.method == "POST":
        mode = request.form.get("mode", "copy")
        tmap = {cp.id: (int(request.form.get(f"teacher_{cp.id}")) if request.form.get(f"teacher_{cp.id}") else None)
                for cp in cls.periods}
        if mode == "in_place":
            cls.name = request.form["name"].strip() or cls.name
            cls.grade = request.form.get("grade", "").strip()
            for cp in cls.periods:
                cp.teacher_id = tmap[cp.id]
            if form_bool("update_student_grade"):
                for s in cls.students:
                    s.grade = cls.grade
            db.commit()
            flash("Class updated.", "ok")
            return redirect(url_for("class_view", cid=cid))
        new = _promote(db, cls, int(request.form["year_id"]), request.form["name"].strip() or cls.name,
                       request.form.get("grade", "").strip(), form_bool("carry"), tmap)
        db.commit()
        flash(f"Created {new.name} in {new.year.name}.", "ok")
        return redirect(url_for("class_view", cid=new.id))
    return render_template("class_promote.html", cls=cls, years=years, next_grade=_next_grade(cls.grade),
                           teachers=db.query(Teacher).filter_by(active=True).order_by(Teacher.last_name).all())


@app.route("/years", methods=["GET", "POST"])
@admin_required
def years():
    db = g.db
    if request.method == "POST":
        a = request.form["action"]
        if a == "add":
            if not db.query(SchoolYear).filter_by(name=request.form["name"].strip()).first():
                db.add(SchoolYear(name=request.form["name"].strip()))
        elif a == "current":
            for y in db.query(SchoolYear):
                y.is_current = y.id == int(request.form["year_id"])
        elif a == "rollover":
            frm, to = int(request.form["from_id"]), int(request.form["to_id"])
            if frm == to:
                flash("Choose two different years.", "error")
                return redirect(url_for("years"))
            n = 0
            for cls in year_classes(db, frm):
                if request.form.get(f"inc_{cls.id}"):
                    _promote(db, cls, to, request.form.get(f"name_{cls.id}") or cls.name,
                             request.form.get(f"grade_{cls.id}", ""), form_bool("carry"))
                    n += 1
            flash(f"Rolled over {n} classes. Review teacher assignments for the new year on the Classes page.", "ok")
        db.commit()
        return redirect(url_for("years"))
    ys = db.query(SchoolYear).order_by(SchoolYear.name).all()
    from_id = int(request.args.get("from_id") or current_year(db).id)
    return render_template("years.html", years=ys, from_id=from_id, from_classes=year_classes(db, from_id),
                           next_grade=_next_grade)


# ---------------------------------------------------------------- teachers & templates
@app.route("/teachers", methods=["GET", "POST"])
def teachers():
    db = g.db
    if request.method == "POST":
        tid = request.form.get("id")
        t = db.get(Teacher, int(tid)) if tid else Teacher()
        if not tid:
            db.add(t)
        t.first_name = request.form["first_name"].strip()
        t.last_name = request.form["last_name"].strip()
        t.email = request.form.get("email", "").strip()
        t.phone = request.form.get("phone", "").strip()
        t.template_id = int(request.form["template_id"]) if request.form.get("template_id") else None
        t.active = form_bool("active") if tid else True
        t.sms_opt_in = form_bool("sms_opt_in")
        if t.sms_opt_in and not notify.normalize_phone(t.phone):
            flash(f"{t.full_name}: enter a valid mobile number to receive texts.", "error")
        db.flush()
        if request.form.get("login_username"):
            uname = request.form["login_username"].strip()
            pw = request.form.get("login_password", "")
            u = db.query(User).filter_by(teacher_id=t.id).first() or db.query(User).filter_by(username=uname).first()
            if u and u.teacher_id != t.id:
                flash(f"Username {uname} is already taken.", "error")
            elif not u and len(pw) < 8:
                flash("Login not created: password must be at least 8 characters.", "error")
            else:
                if not u:
                    u = User(role="teacher", teacher_id=t.id, password_hash="")
                    db.add(u)
                u.username = uname
                if pw:
                    if len(pw) < 8:
                        flash("Password not changed: must be at least 8 characters.", "error")
                    else:
                        u.password_hash = generate_password_hash(pw)
                flash(f"Login saved for {t.full_name}: username {uname}.", "ok")
        db.commit()
        return redirect(url_for("teachers"))
    logins = {u.teacher_id: u for u in db.query(User).filter(User.teacher_id.isnot(None))}
    return render_template("teachers.html", teachers=db.query(Teacher).order_by(Teacher.last_name).all(), logins=logins,
                           templates=db.query(Template).order_by(Template.name).all(),
                           edit=db.get(Teacher, int(request.args["edit"])) if request.args.get("edit") else None)


def _parse_statuses(text):
    out = []
    for line in text.splitlines():
        parts = [p.strip() for p in line.split("|")]
        if not parts or not parts[0]:
            continue
        code = parts[0][:3].upper()
        label = parts[1] if len(parts) > 1 and parts[1] else code
        cat = parts[2].lower() if len(parts) > 2 and parts[2].lower() in CATEGORIES else "present"
        out.append({"code": code, "label": label, "category": cat})
    return out


@app.route("/templates")
def templates_list():
    return render_template("templates_list.html", templates=g.db.query(Template).order_by(Template.name).all())


@app.route("/templates/new", methods=["GET", "POST"])
@app.route("/templates/<int:tid>", methods=["GET", "POST"])
def template_edit(tid=None):
    db = g.db
    t = db.get(Template, tid) if tid else None
    if request.method == "POST":
        if request.form.get("action") == "delete" and t:
            if t.is_default:
                flash("Can't delete the default template.", "error")
            else:
                db.delete(t)
                db.commit()
                return redirect(url_for("templates_list"))
        if not t:
            t = Template(name="", statuses_json="[]")
            db.add(t)
        statuses = _parse_statuses(request.form["statuses"])
        if not 1 <= len(statuses) <= 6:
            flash("Use between 1 and 6 status bubbles.", "error")
            db.rollback()
            return redirect(request.url)
        t.name = request.form["name"].strip() or "Untitled"
        t.school_name = request.form.get("school_name", "").strip()
        t.title = request.form.get("title", "").strip() or "Attendance"
        t.mode = request.form.get("mode", "daily")
        segs = [x.strip() for x in request.form.get("segments", "").splitlines() if x.strip()][:6]
        if t.mode == "segments" and not segs:
            flash("List at least one section name (one per line).", "error")
            db.rollback()
            return redirect(request.url)
        t.segments_json = json.dumps(segs)
        new_default_for = request.form.get("default_for", "")
        if new_default_for:
            for o in db.query(Template).filter(Template.default_for == new_default_for, Template.id != (t.id or 0)):
                o.default_for = ""
        t.default_for = new_default_for
        t.statuses_json = json.dumps(statuses)
        t.blank_means = request.form.get("blank_means", "")
        t.row_height = max(16.0, min(32.0, float(request.form.get("row_height") or 22)))
        t.show_code = form_bool("show_code")
        t.notes_column = form_bool("notes_column")
        t.instructions = request.form.get("instructions", "").strip()
        if form_bool("is_default"):
            for o in db.query(Template):
                o.is_default = False
            t.is_default = True
        db.commit()
        flash("Template saved.", "ok")
        if request.form.get("action") == "preview":
            return redirect(url_for("template_preview", tid=t.id))
        return redirect(url_for("template_edit", tid=t.id))
    return render_template("template_edit.html", t=t)


@app.route("/templates/<int:tid>/preview")
def template_preview(tid):
    t = g.db.get(Template, tid) or abort(404)
    studs = [{"name": f"Student, Sample {i + 1}", "code": f"S{100000 + i}"} for i in range(28)]
    pdf = sheets.render_sheets([{"sheet_id": "PREVIEW", "template": t.snapshot(), "students": studs,
                                 "start": date.today(), "class_name": "Sample Class", "grade": "3",
                                 "teacher": "Teacher Name", "period": "1", "subject": "", "room": "101",
                                 "year": current_year(g.db).name}])
    return send_file(io.BytesIO(pdf), mimetype="application/pdf", download_name="preview.pdf")


# ---------------------------------------------------------------- printing
def make_sheet(db, cp: ClassPeriod, start: date) -> dict:
    tpl = cp.effective_template(db)
    snap = tpl.snapshot()
    if snap["mode"] == "weekly":
        start = start - timedelta(days=start.weekday())
    studs = cp.school_class.students
    sheet = Sheet(id=secrets.token_hex(4).upper(), class_period_id=cp.id, start_date=start,
                  template_json=json.dumps(snap), student_ids_json=json.dumps([s.id for s in studs]))
    sheet.pages = L.sheet_layout(snap, len(studs), start)["pages"]
    db.add(sheet)
    return sheet_spec(sheet, cp, studs)


def sheet_spec(sheet: Sheet, cp: ClassPeriod, studs) -> dict:
    return {"sheet_id": sheet.id, "template": sheet.template, "start": sheet.start_date,
            "students": [{"name": s.sheet_name, "code": s.code} for s in studs],
            "class_name": cp.school_class.name, "grade": cp.school_class.grade, "room": cp.school_class.room,
            "teacher": cp.teacher.full_name if cp.teacher else "", "period": cp.period, "subject": cp.subject,
            "session": SESSION_NAMES.get(cp.session, ""),
            "year": cp.school_class.year.name}


@app.route("/print", methods=["GET", "POST"])
def print_sheets():
    db = g.db
    periods = year_periods(db)
    if request.method == "POST":
        allowed = {cp.id for cp in periods}
        ids = [int(x) for x in request.form.getlist("cp_ids") if int(x) in allowed]
        start = parse_date(request.form.get("start"))
        end = parse_date(request.form.get("end"), start)
        if not ids:
            flash("Select at least one class period.", "error")
            return redirect(url_for("print_sheets"))
        specs = []
        group = request.form.get("order", "teacher")
        chosen = [cp for cp in periods if cp.id in ids]
        if group == "teacher":
            chosen.sort(key=lambda cp: ((cp.teacher.last_name if cp.teacher else "~"), cp.period))
        for cp in chosen:
            tpl = cp.effective_template(db)
            if tpl.mode == "weekly":
                mondays = sorted({d - timedelta(days=d.weekday()) for d in school_days(start, end)} or {start})
                for m in mondays:
                    specs.append(make_sheet(db, cp, m))
            else:
                for d in list(school_days(start, end)) or [start]:
                    specs.append(make_sheet(db, cp, d))
        if len(specs) > 600:
            db.rollback()
            flash("That's more than 600 sheets — choose a shorter date range.", "error")
            return redirect(url_for("print_sheets"))
        db.commit()
        pdf = sheets.render_sheets(specs)
        return send_file(io.BytesIO(pdf), mimetype="application/pdf",
                         download_name=f"attendance_{start.isoformat()}.pdf")
    teachers_ = db.query(Teacher).filter_by(active=True).order_by(Teacher.last_name).all()
    return render_template("print.html", periods=periods, teachers=teachers_,
                           preselect=request.args.getlist("cp"))


@app.route("/print/period/<int:cp_id>")
def print_one(cp_id):
    db = g.db
    cp = db.get(ClassPeriod, cp_id) or abort(404)
    require_cp(db, cp_id)
    spec = make_sheet(db, cp, parse_date(request.args.get("date")))
    db.commit()
    return send_file(io.BytesIO(sheets.render_sheets([spec])), mimetype="application/pdf",
                     download_name=f"attendance_{cp.school_class.name}_P{cp.period}.pdf")


@app.route("/sheets")
def sheets_list():
    db = g.db
    q = db.query(Sheet)
    cps = my_cp_ids(db)
    if cps is not None:
        q = q.filter(Sheet.class_period_id.in_(cps or [0]))
    rows = q.order_by(Sheet.created_at.desc()).limit(300).all()
    scanned = {sid for (sid,) in db.query(Scan.sheet_id).filter(Scan.sheet_id.isnot(None)).distinct()}
    return render_template("sheets_list.html", sheets=rows, scanned=scanned)


@app.route("/sheets/<sheet_id>/reprint")
def sheet_reprint(sheet_id):
    """Reprint an exact copy of a lost sheet (same QR code / roster)."""
    db = g.db
    sh = db.get(Sheet, sheet_id) or abort(404)
    require_cp(db, sh.class_period_id)
    studs = [db.get(Student, i) for i in sh.student_ids]
    spec = sheet_spec(sh, sh.class_period, studs)
    return send_file(io.BytesIO(sheets.render_sheets([spec])), mimetype="application/pdf",
                     download_name=f"sheet_{sh.id}.pdf")


# ---------------------------------------------------------------- scanning
def process_image(db, img, batch, original_name, page_index, allowed_cps=None, user_id=None) -> Scan:
    scan = Scan(batch=batch, original_name=original_name, page_index=page_index, user_id=user_id)
    db.add(scan)
    db.flush()
    try:
        warped = omr.warp_page(img)
        qr = omr.read_qr(warped, img)
        if not qr:
            raise omr.ScanError("Could not read the QR code. Make sure it's not covered or blurry.")
        sheet_id, page_no = omr.parse_qr(qr)
        sheet = db.get(Sheet, sheet_id)
        if not sheet:
            raise omr.ScanError(f"Sheet {sheet_id} isn't in this system (printed from another database?).")
        if allowed_cps is not None and sheet.class_period_id not in allowed_cps:
            raise omr.ScanError("This sheet belongs to another teacher's class - give it to the office to scan.")
        scan.sheet_id, scan.page_no = sheet.id, page_no
        bdir = os.path.join(SCAN_DIR, batch)
        os.makedirs(bdir, exist_ok=True)
        import cv2
        rel = f"{batch}/{scan.id}.jpg"
        cv2.imwrite(os.path.join(SCAN_DIR, rel), warped, [cv2.IMWRITE_JPEG_QUALITY, 70])
        scan.image_path = rel
        tpl = sheet.template
        sids = sheet.student_ids
        results = omr.read_page(warped, tpl, len(sids), sheet.start_date, page_no)
        # A re-scan of the same page replaces earlier unresolved review items for it
        old = (db.query(ScanRow).join(Scan).filter(Scan.sheet_id == sheet.id, Scan.page_no == page_no,
                                                    Scan.id != scan.id, ScanRow.resolved.is_(False)).all())
        for o in old:
            o.resolved = True
        flagged = 0
        for r in results:
            sid = sids[r["index"]]
            row = ScanRow(scan_id=scan.id, student_id=sid, day=r["day"], segment=r["segment"], detected=r["code"],
                          fills_json=json.dumps(r["fills"]), flagged=r["flagged"], reason=r["reason"])
            if r["flagged"]:
                flagged += 1
                crel = f"{batch}/{scan.id}_{r['index']}_{r['day'].isoformat()}_{secure_filename(r['segment'])}.jpg"
                with open(os.path.join(SCAN_DIR, crel), "wb") as f:
                    f.write(omr.row_crop(warped, r["y"], float(tpl.get("row_height", 22))))
                row.crop_path = crel
            else:
                save_attendance(db, sid, sheet.class_period_id, r["day"], r["code"], tpl["statuses"], "scan", scan.id,
                                segment=r["segment"])
            db.add(row)
        scan.status = "review" if flagged else "ok"
        scan.message = f"{len(results)} marks read" + (f", {flagged} need review" if flagged else "")
    except omr.ScanError as e:
        scan.status, scan.message = "error", str(e)
    except Exception as e:  # noqa: BLE001
        scan.status, scan.message = "error", f"Unexpected error: {e}"
    return scan


@app.route("/scan", methods=["GET", "POST"])
def scan_upload():
    db = g.db
    if request.method == "POST":
        files = [f for f in request.files.getlist("files") if f and f.filename]
        if not files:
            flash("Choose at least one file or take a photo.", "error")
            return redirect(url_for("scan_upload"))
        batch = datetime.now().strftime("%Y%m%d-%H%M%S-") + uuid.uuid4().hex[:4]
        for f in files:
            data = f.read()
            try:
                pages = omr.load_pages(data, f.filename)
            except omr.ScanError as e:
                db.add(Scan(batch=batch, original_name=f.filename, status="error", message=str(e), user_id=g.user.id))
                continue
            for i, img in enumerate(pages):
                process_image(db, img, batch, f.filename, i, my_cp_ids(db), g.user.id)
                db.commit()
        db.commit()
        return redirect(url_for("scan_batch", batch=batch))
    rq = db.query(Scan.batch, func.count(), func.min(Scan.created_at))
    if is_teacher():
        rq = rq.filter(Scan.user_id == g.user.id)
    recent = (rq.group_by(Scan.batch)
              .order_by(func.min(Scan.created_at).desc()).limit(15).all())
    return render_template("scan.html", recent=recent)


@app.route("/scan/batch/<batch>")
def scan_batch(batch):
    q = g.db.query(Scan).filter_by(batch=batch)
    if is_teacher():
        q = q.filter(Scan.user_id == g.user.id)
    scans = q.order_by(Scan.id).all()
    return render_template("scan_batch.html", scans=scans, batch=batch)


@app.route("/scan/<int:scan_id>")
def scan_detail(scan_id):
    sc = g.db.get(Scan, scan_id) or abort(404)
    if is_teacher() and not (sc.sheet and sc.sheet.class_period_id in my_cp_ids(g.db)):
        abort(403)
    return render_template("scan_detail.html", sc=sc)


@app.route("/scans/img/<path:p>")
def scan_img(p):
    if is_teacher():
        try:
            scan_id = int(os.path.basename(p).split(".")[0].split("_")[0])
        except ValueError:
            abort(404)
        sc = g.db.get(Scan, scan_id)
        if not sc or not sc.sheet or sc.sheet.class_period_id not in my_cp_ids(g.db):
            abort(403)
    return send_from_directory(SCAN_DIR, p)


@app.route("/review", methods=["GET", "POST"])
def review():
    db = g.db
    if request.method == "POST":
        n = 0
        for key, code in request.form.items():
            if not key.startswith("row_") or code == "":
                continue
            row = db.get(ScanRow, int(key[4:]))
            if not row or row.resolved:
                continue
            sheet = row.scan.sheet
            require_cp(db, sheet.class_period_id)
            if code != "skip":
                save_attendance(db, row.student_id, sheet.class_period_id, row.day, code,
                                sheet.template["statuses"], "scan", row.scan_id, segment=row.segment)
            row.resolved = True
            n += 1
        for sc in db.query(Scan).filter_by(status="review"):
            if all(r.resolved or not r.flagged for r in sc.rows):
                sc.status = "ok"
        db.commit()
        flash(f"Saved {n} reviewed marks.", "ok")
        return redirect(request.args.get("next") or url_for("review"))
    q = db.query(ScanRow).filter_by(flagged=True, resolved=False)
    cps = my_cp_ids(db)
    if cps is not None:
        q = q.join(Scan, ScanRow.scan_id == Scan.id).join(Sheet).filter(Sheet.class_period_id.in_(cps or [0]))
    if request.args.get("batch"):
        q = (q.filter(Scan.batch == request.args["batch"]) if cps is not None else
             q.join(Scan).filter(Scan.batch == request.args["batch"]))
    rows = q.order_by(ScanRow.scan_id, ScanRow.id).limit(200).all()
    return render_template("review.html", rows=rows)


# ---------------------------------------------------------------- manual attendance
@app.route("/attendance/<int:cp_id>", methods=["GET", "POST"])
def take_attendance(cp_id):
    db = g.db
    cp = db.get(ClassPeriod, cp_id) or abort(404)
    require_cp(db, cp_id)
    day = parse_date(request.values.get("date"))
    tpl = cp.effective_template(db)
    studs = cp.school_class.students
    segments = tpl.segments or [""]
    if request.method == "POST":
        for s in studs:
            for i, seg in enumerate(segments):
                save_attendance(db, s.id, cp.id, day, request.form.get(f"s_{s.id}_{i}", ""), tpl.statuses, "manual",
                                note=request.form.get(f"n_{s.id}", "").strip(), segment=seg)
        db.commit()
        flash("Attendance saved.", "ok")
        return redirect(url_for("take_attendance", cp_id=cp_id, date=day.isoformat()))
    existing = {(a.student_id, a.segment): a for a in db.query(Attendance).filter_by(class_period_id=cp_id, day=day)}
    return render_template("take_attendance.html", cp=cp, day=day, tpl=tpl, students=studs, existing=existing,
                           segments=segments)


# ---------------------------------------------------------------- reports
def class_report_data(db, cls, cp_id, start, end):
    cps = [db.get(ClassPeriod, cp_id)] if cp_id else cls.periods
    allowed = my_cp_ids(db)
    if allowed is not None:
        cps = [c for c in cps if c and c.id in allowed]
    cp_ids = [c.id for c in cps]
    recs = (db.query(Attendance).filter(Attendance.class_period_id.in_(cp_ids or [0]),
                                        Attendance.day.between(start, end)).all())
    by_student = defaultdict(list)
    for r in recs:
        by_student[r.student_id].append(r)
    days = sorted({r.day for r in recs})
    studs = list(cls.students)
    extra = {r.student_id for r in recs} - {s.id for s in studs}  # students who moved out
    studs += [db.get(Student, i) for i in extra]
    rows = []
    for s in studs:
        rs = by_student.get(s.id, [])
        grid = {}
        for r in rs:
            grid.setdefault(r.day, []).append(r)
        rows.append({"student": s, "sum": attendance_summary(rs), "grid": grid, "moved": s.id in extra})
    total = attendance_summary(recs)
    daily = []
    for d in days:
        c = Counter(r.category for r in recs if r.day == d)
        daily.append((d, c))
    return {"cps": cps, "rows": rows, "days": days, "total": total, "daily": daily}


def report_range(args, default_days=30):
    """Range from ?range=week|month|lastmonth|custom (+ month=YYYY-MM, start, end). Returns (start, end, range)."""
    today = date.today()
    rng = args.get("range") or ("month" if args.get("month") else "custom")
    if rng == "week":
        return (*reports_pdf.resolve_range("week", parse_date(args.get("day"), today), None, today, today), rng)
    if rng == "month":
        return (*reports_pdf.resolve_range("month", today, args.get("month") or today.strftime("%Y-%m"), today, today), rng)
    if rng == "lastmonth":
        last = today.replace(day=1) - timedelta(days=1)
        return (*reports_pdf.resolve_range("month", today, last.strftime("%Y-%m"), today, today), rng)
    start = parse_date(args.get("start"), today - timedelta(days=default_days))
    end = parse_date(args.get("end"), today)
    return (min(start, end), max(start, end), "custom")


@app.route("/reports")
def reports():
    db = g.db
    start, end, rng = report_range(request.args)
    cid = request.args.get("class_id")
    cp_id = int(request.args["cp_id"]) if request.args.get("cp_id") else None
    data, cls = None, None
    if cid:
        cls = db.get(SchoolClass, int(cid)) or abort(404)
        require_class(db, cls.id)
        data = class_report_data(db, cls, cp_id, start, end)
        if request.args.get("format") == "csv":
            out = io.StringIO()
            w = csv.writer(out)
            w.writerow(["Student ID", "Last", "First", "Present", "Tardy", "Absent", "Excused", "Days recorded",
                        "Attendance %"] + [d.isoformat() for d in data["days"]])
            for r in data["rows"]:
                s, sm = r["student"], r["sum"]
                w.writerow([s.code, s.last_name, s.first_name, sm["counts"]["present"], sm["counts"]["tardy"],
                            sm["counts"]["absent"], sm["counts"]["excused"], sm["total"],
                            f"{sm['rate']:.1f}" if sm["rate"] is not None else ""] +
                           ["/".join(x.code for x in r["grid"].get(d, [])) for d in data["days"]])
            return Response(out.getvalue(), mimetype="text/csv",
                            headers={"Content-Disposition": f"attachment; filename=report_{cls.name}_{start}_{end}.csv"})
    month = request.args.get("month") or (start.strftime("%Y-%m") if rng in ("month", "lastmonth") else date.today().strftime("%Y-%m"))
    return render_template("reports.html", classes=visible_classes(db), cls=cls, data=data, start=start, end=end,
                           cp_id=cp_id, rng=rng, month=month)


@app.route("/reports/print")
def reports_print():
    """Printable PDF reports for all teachers or chosen ones: daily, weekly, monthly or a custom range."""
    db = g.db
    today = date.today()
    allowed = my_cp_ids(db)
    class_ids = {c.id for c in visible_classes(db)}
    cps = [cp for cp in db.query(ClassPeriod).all()
           if cp.class_id in class_ids and (allowed is None or cp.id in allowed)]
    teachers_ = sorted({cp.teacher for cp in cps if cp.teacher}, key=lambda t: (t.last_name, t.first_name))
    if not request.args.get("go"):
        return render_template("reports_print.html", teachers=teachers_, today=today, month=today.strftime("%Y-%m"),
                               start=today - timedelta(days=30), end=today)
    rng = request.args.get("range", "day")
    start, end = reports_pdf.resolve_range(rng, parse_date(request.args.get("day"), today), request.args.get("month"),
                                           parse_date(request.args.get("start"), today),
                                           parse_date(request.args.get("end"), today))
    chosen = {int(x) for x in request.args.getlist("teacher_id") if x.isdigit()}
    sess = request.args.get("session", "")
    pick = [cp for cp in cps if cp.teacher and (not chosen or cp.teacher_id in chosen) and (not sess or cp.session == sess)]
    pick.sort(key=lambda cp: (cp.teacher.last_name, cp.teacher.first_name, cp.session != "AM", cp.school_class.name))
    kind = request.args.get("kind") or ("daily" if rng == "day" else "summary")
    pdf = reports_pdf.build(db, pick, start, end, kind)
    name = f"attendance_report_{start.isoformat()}" + (f"_to_{end.isoformat()}" if end != start else "") + ".pdf"
    return send_file(io.BytesIO(pdf), mimetype="application/pdf", download_name=name)


@app.route("/reports/chronic")
def chronic():
    """Students whose absence rate meets a threshold (10% = common 'chronic absenteeism' definition)."""
    db = g.db
    start = parse_date(request.args.get("start"), date.today() - timedelta(days=60))
    end = parse_date(request.args.get("end"), date.today())
    threshold = float(request.args.get("threshold") or 10)
    rq = db.query(Attendance).filter(Attendance.day.between(start, end))
    cps = my_cp_ids(db)
    if cps is not None:
        rq = rq.filter(Attendance.class_period_id.in_(cps or [0]))
    recs = rq.all()
    by = defaultdict(list)
    for r in recs:
        by[r.student_id].append(r)
    rows = []
    for sid, rs in by.items():
        sm = attendance_summary(rs)
        if sm["absence_rate"] is not None and sm["absence_rate"] >= threshold:
            rows.append((db.get(Student, sid), sm))
    rows.sort(key=lambda x: -x[1]["absence_rate"])
    return render_template("chronic.html", rows=rows, start=start, end=end, threshold=threshold)


# ---------------------------------------------------------------- import / export
@app.route("/import", methods=["GET", "POST"])
def import_data():
    db = g.db
    if request.method == "POST" and request.form.get("step") == "upload":
        f = request.files.get("file")
        kind = request.form["kind"]
        if not f or not f.filename:
            flash("Choose a CSV or Excel file.", "error")
            return redirect(url_for("import_data"))
        token = uuid.uuid4().hex
        ext = ".xlsx" if f.filename.lower().endswith((".xlsx", ".xlsm")) else ".csv"
        path = os.path.join(IMPORT_DIR, token + ext)
        f.save(path)
        headers, rows = importer.read_table(open(path, "rb").read(), path)
        return render_template("import_map.html", kind=kind, token=token + ext, headers=headers, rows=rows[:5],
                               n=len(rows), fields=list(importer.KINDS[kind].keys()),
                               guess=importer.guess_mapping(kind, headers),
                               years=db.query(SchoolYear).order_by(SchoolYear.name).all())
    if request.method == "POST" and request.form.get("step") == "run":
        token = os.path.basename(request.form["token"])
        path = os.path.join(IMPORT_DIR, token)
        headers, rows = importer.read_table(open(path, "rb").read(), path)
        kind = request.form["kind"]
        mapping = {f: request.form.get(f"map_{f}") for f in importer.KINDS[kind] if request.form.get(f"map_{f}")}
        stats = importer.run_import(db, kind, rows, mapping, int(request.form["year_id"]),
                                    update_existing=form_bool("update_existing"))
        os.remove(path)
        return render_template("import_done.html", stats=stats, kind=kind)
    return render_template("import.html")


@app.route("/import/sample/<kind>.csv")
def import_sample(kind):
    samples = {
        "students": "Student ID,First Name,Last Name,Grade,DOB,Address,City,State,Zip,Class,Parent 1 Name,"
                    "Parent 1 Relationship,Parent 1 Phone,Parent 1 Email,Parent 2 Name,Parent 2 Phone,Allergies,"
                    "Medical Conditions,Medications,Doctor,Doctor Phone\n"
                    "100234,Maya,Lopez,3,2017-04-12,12 Oak St,Springfield,IL,62701,3A,Ana Lopez,Mother,555-0101,"
                    "ana@example.com,Luis Lopez,555-0102,Peanuts,Asthma,Inhaler as needed,Dr. Kim,555-0199\n",
        "classes": "Class,Grade,Room,Session,Subject,Teacher,Teacher Email\n"
                   "3A,3,101,Morning,,Jane Smith,jsmith@example.com\n3A,3,101,Afternoon,,Robert Chen,rchen@example.com\n",
        "enrollments": "Student ID,Class\n100234,3A\n",
    }
    if kind not in samples:
        abort(404)
    return Response(samples[kind], mimetype="text/csv",
                    headers={"Content-Disposition": f"attachment; filename=sample_{kind}.csv"})


@app.route("/export/students.csv")
def export_students():
    out = io.StringIO()
    w = csv.writer(out)
    w.writerow(["Student ID", "First Name", "Last Name", "Preferred Name", "Grade", "DOB", "Address", "City", "State",
                "Zip", "Class", "Parent 1 Name", "Parent 1 Relationship", "Parent 1 Phone", "Parent 1 Email",
                "Parent 2 Name", "Parent 2 Relationship", "Parent 2 Phone", "Parent 2 Email", "Allergies",
                "Medical Conditions", "Medications", "Doctor", "Doctor Phone", "Emergency Notes", "Active"])
    yr = current_year(g.db).id
    for s in g.db.query(Student).order_by(Student.last_name, Student.first_name):
        cls = ", ".join(e.school_class.name for e in s.enrollments if e.school_class.school_year_id == yr)
        cs = list(s.contacts)[:2] + [None, None]
        cvals = []
        for c in cs[:2]:
            cvals += [c.name, c.relationship_, c.phone, c.email] if c else ["", "", "", ""]
        w.writerow([s.code, s.first_name, s.last_name, s.preferred_name, s.grade, s.dob, s.address, s.city, s.state,
                    s.zip, cls] + cvals + [s.allergies, s.medical_conditions, s.medications, s.doctor_name,
                                           s.doctor_phone, s.emergency_notes, "yes" if s.active else "no"])
    return Response(out.getvalue(), mimetype="text/csv",
                    headers={"Content-Disposition": "attachment; filename=students.csv"})


# ---------------------------------------------------------------- daily texts
TEXT_FIELDS = ["sms_morning_time", "sms_afternoon_time", "sms_name_format", "sms_office_numbers",
               "sms_no_school_dates", "sms_app_url", "twilio_sid", "twilio_from"]


@app.route("/texts", methods=["GET", "POST"])
@admin_required
def texts():
    db = g.db
    day = parse_date(request.values.get("date"))
    if request.method == "POST":
        a = request.form.get("action")
        if a == "settings":
            for k in TEXT_FIELDS:
                set_setting(db, k, request.form.get(k, "").strip())
            for k in ("sms_enabled", "sms_live", "sms_include_tardy"):
                set_setting(db, k, "1" if form_bool(k) else "0")
            if request.form.get("twilio_token"):  # blank = keep the saved token
                set_setting(db, "twilio_token", request.form["twilio_token"].strip())
            db.commit()
            flash("Text settings saved.", "ok")
        elif a == "test":
            to = notify.normalize_phone(request.form.get("test_phone", ""))
            try:
                if not to:
                    raise RuntimeError("Enter a valid mobile number.")
                notify.twilio_send(db, to, "Test from the school attendance system. Daily texts are set up.")
                flash(f"Test text sent to {to}.", "ok")
            except Exception as e:  # noqa: BLE001
                flash(f"Test text failed: {e}", "error")
        elif a in ("send_morning", "send_afternoon"):
            slot = a.split("_")[1]
            st = notify.send_slot(db, slot, day, resend=form_bool("resend"))
            flash(f"{slot.capitalize()} texts for {day}: " + ", ".join(f"{v} {k}" for k, v in st.items() if v), "ok")
        return redirect(url_for("texts", date=day.isoformat()))
    s = {k: notify.setting(db, k) for k in notify.DEFAULTS}
    previews = {slot: notify.compose(db, slot, day) for slot in notify.SLOTS}
    logs = db.query(TextLog).order_by(TextLog.created_at.desc()).limit(100).all()
    teachers = db.query(Teacher).filter_by(active=True).order_by(Teacher.last_name).all()
    return render_template("texts.html", s=s, day=day, previews=previews, logs=logs, teachers=teachers,
                           no_school=notify.no_school(db, day), token_set=bool(s["twilio_token"]),
                           token_from_env=bool(os.environ.get("TWILIO_TOKEN")))


@app.route("/backup")
@admin_required
def backup():
    """Download a zip of the database and photos."""
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        z.write(os.path.join(DATA_DIR, "attendance.db"), "attendance.db")
        for fn in os.listdir(PHOTO_DIR):
            z.write(os.path.join(PHOTO_DIR, fn), f"photos/{fn}")
    buf.seek(0)
    return send_file(buf, mimetype="application/zip",
                     download_name=f"attendance_backup_{date.today().isoformat()}.zip")


if __name__ == "__main__":
    port = int(os.environ.get("PORT", 5000))
    app.run(host="0.0.0.0", port=port, debug=bool(os.environ.get("DEBUG")))
