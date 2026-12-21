"""Database models for the attendance system (SQLAlchemy 2.0, SQLite by default)."""
from __future__ import annotations

import json
import os
from datetime import date, datetime

from sqlalchemy import (Boolean, Date, DateTime, Float, ForeignKey, Integer, String, Text,
                        UniqueConstraint, create_engine, event)
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, relationship, sessionmaker

DATA_DIR = os.environ.get("ATTENDANCE_DATA", os.path.join(os.path.dirname(os.path.abspath(__file__)), "data"))
os.makedirs(DATA_DIR, exist_ok=True)
DB_URL = os.environ.get("ATTENDANCE_DB", f"sqlite:///{os.path.join(DATA_DIR, 'attendance.db')}")

engine = create_engine(DB_URL, future=True)


@event.listens_for(engine, "connect")
def _sqlite_fk(dbapi_conn, _):
    if DB_URL.startswith("sqlite"):
        cur = dbapi_conn.cursor()
        cur.execute("PRAGMA foreign_keys=ON")
        cur.close()


SessionLocal = sessionmaker(bind=engine, expire_on_commit=False, future=True)


class Base(DeclarativeBase):
    pass


# Status categories used for reporting regardless of what letter a template uses.
CATEGORIES = ["present", "absent", "tardy", "excused"]


class User(Base):
    __tablename__ = "users"
    id: Mapped[int] = mapped_column(primary_key=True)
    username: Mapped[str] = mapped_column(String(80), unique=True)
    password_hash: Mapped[str] = mapped_column(String(255))
    role: Mapped[str] = mapped_column(String(20), default="admin")  # admin | staff | teacher
    teacher_id: Mapped[int | None] = mapped_column(ForeignKey("teachers.id", ondelete="CASCADE"), nullable=True)
    teacher: Mapped["Teacher | None"] = relationship()


class SchoolYear(Base):
    __tablename__ = "school_years"
    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(40), unique=True)  # e.g. 2026-2027
    is_current: Mapped[bool] = mapped_column(Boolean, default=False)
    classes: Mapped[list["SchoolClass"]] = relationship(back_populates="year")


class Template(Base):
    """Sheet template. Teachers (or individual class periods) can each have their own."""
    __tablename__ = "templates"
    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(80))
    school_name: Mapped[str] = mapped_column(String(120), default="")
    title: Mapped[str] = mapped_column(String(80), default="Attendance")
    mode: Mapped[str] = mapped_column(String(10), default="daily")  # daily | weekly | segments
    # For mode "segments": JSON list of section names on one sheet, e.g. ["Night Seder", "Shachris", "First Seder"]
    segments_json: Mapped[str] = mapped_column(Text, default="[]")
    default_for: Mapped[str] = mapped_column(String(2), default="")  # "AM"/"PM": used for that session's classes
    # JSON list of {"code": "A", "label": "Absent", "category": "absent"}
    statuses_json: Mapped[str] = mapped_column(Text)
    blank_means: Mapped[str] = mapped_column(String(10), default="P")  # status code, or "" = needs review
    row_height: Mapped[float] = mapped_column(Float, default=22.0)
    show_code: Mapped[bool] = mapped_column(Boolean, default=True)
    notes_column: Mapped[bool] = mapped_column(Boolean, default=True)
    instructions: Mapped[str] = mapped_column(Text, default="Fill in ONE bubble completely with dark pen or pencil.")
    is_default: Mapped[bool] = mapped_column(Boolean, default=False)

    @property
    def statuses(self) -> list[dict]:
        return json.loads(self.statuses_json or "[]")

    @property
    def segments(self) -> list[str]:
        return json.loads(self.segments_json or "[]") if self.mode == "segments" else []

    def snapshot(self) -> dict:
        return {
            "name": self.name, "school_name": self.school_name, "title": self.title, "mode": self.mode,
            "statuses": self.statuses, "segments": self.segments, "blank_means": self.blank_means, "row_height": self.row_height,
            "show_code": self.show_code, "notes_column": self.notes_column, "instructions": self.instructions,
        }


DEFAULT_STATUSES = [
    {"code": "P", "label": "Present", "category": "present"},
    {"code": "A", "label": "Absent", "category": "absent"},
    {"code": "T", "label": "Tardy", "category": "tardy"},
    {"code": "E", "label": "Excused", "category": "excused"},
]


class Teacher(Base):
    __tablename__ = "teachers"
    id: Mapped[int] = mapped_column(primary_key=True)
    first_name: Mapped[str] = mapped_column(String(80))
    last_name: Mapped[str] = mapped_column(String(80))
    email: Mapped[str] = mapped_column(String(120), default="")
    phone: Mapped[str] = mapped_column(String(40), default="")
    template_id: Mapped[int | None] = mapped_column(ForeignKey("templates.id", ondelete="SET NULL"), nullable=True)
    active: Mapped[bool] = mapped_column(Boolean, default=True)
    sms_opt_in: Mapped[bool] = mapped_column(Boolean, default=False)
    template: Mapped[Template | None] = relationship()
    assignments: Mapped[list["ClassPeriod"]] = relationship(back_populates="teacher")

    @property
    def full_name(self):
        return f"{self.first_name} {self.last_name}".strip()


class SchoolClass(Base):
    """A class / homeroom / section: a group of students for a school year."""
    __tablename__ = "classes"
    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(80))
    grade: Mapped[str] = mapped_column(String(20), default="")
    room: Mapped[str] = mapped_column(String(40), default="")
    school_year_id: Mapped[int] = mapped_column(ForeignKey("school_years.id"))
    promoted_from_id: Mapped[int | None] = mapped_column(ForeignKey("classes.id"), nullable=True)
    year: Mapped[SchoolYear] = relationship(back_populates="classes")
    periods: Mapped[list["ClassPeriod"]] = relationship(back_populates="school_class", cascade="all, delete-orphan",
                                                        order_by="ClassPeriod.period")
    enrollments: Mapped[list["Enrollment"]] = relationship(back_populates="school_class", cascade="all, delete-orphan")

    @property
    def students(self):
        return sorted((e.student for e in self.enrollments if e.student.active),
                      key=lambda s: (s.last_name.lower(), s.first_name.lower()))


SESSION_NAMES = {"AM": "Morning", "PM": "Afternoon"}


class ClassPeriod(Base):
    """A teacher assigned to a class for a period. One class can have many teachers/periods."""
    __tablename__ = "class_periods"
    id: Mapped[int] = mapped_column(primary_key=True)
    class_id: Mapped[int] = mapped_column(ForeignKey("classes.id", ondelete="CASCADE"))
    teacher_id: Mapped[int | None] = mapped_column(ForeignKey("teachers.id", ondelete="SET NULL"), nullable=True)
    period: Mapped[str] = mapped_column(String(20), default="1")
    subject: Mapped[str] = mapped_column(String(80), default="")
    session: Mapped[str] = mapped_column(String(2), default="")  # AM | PM | "" (not a morning/afternoon slot)
    template_id: Mapped[int | None] = mapped_column(ForeignKey("templates.id", ondelete="SET NULL"), nullable=True)
    school_class: Mapped[SchoolClass] = relationship(back_populates="periods")
    teacher: Mapped[Teacher | None] = relationship(back_populates="assignments")
    template: Mapped[Template | None] = relationship()

    @property
    def when(self):
        return SESSION_NAMES.get(self.session) or f"Period {self.period}"

    @property
    def label(self):
        t = self.teacher.full_name if self.teacher else "No teacher"
        subj = f" {self.subject}" if self.subject else ""
        return f"{self.school_class.name} · {self.when}{subj} · {t}"

    def effective_template(self, db) -> Template:
        if self.template:
            return self.template
        if self.session:
            t = db.query(Template).filter_by(default_for=self.session).first()
            if t:
                return t
        if self.teacher and self.teacher.template:
            return self.teacher.template
        return db.query(Template).filter_by(is_default=True).first() or db.query(Template).first()


class Student(Base):
    __tablename__ = "students"
    id: Mapped[int] = mapped_column(primary_key=True)
    code: Mapped[str] = mapped_column(String(40), unique=True)  # unique student ID (printed + QR on badge)
    first_name: Mapped[str] = mapped_column(String(80))
    last_name: Mapped[str] = mapped_column(String(80))
    preferred_name: Mapped[str] = mapped_column(String(80), default="")
    dob: Mapped[str] = mapped_column(String(20), default="")
    gender: Mapped[str] = mapped_column(String(20), default="")
    grade: Mapped[str] = mapped_column(String(20), default="")
    address: Mapped[str] = mapped_column(String(200), default="")
    city: Mapped[str] = mapped_column(String(80), default="")
    state: Mapped[str] = mapped_column(String(40), default="")
    zip: Mapped[str] = mapped_column(String(20), default="")
    photo: Mapped[str] = mapped_column(String(200), default="")
    # Emergency medical information
    allergies: Mapped[str] = mapped_column(Text, default="")
    medical_conditions: Mapped[str] = mapped_column(Text, default="")
    medications: Mapped[str] = mapped_column(Text, default="")
    doctor_name: Mapped[str] = mapped_column(String(120), default="")
    doctor_phone: Mapped[str] = mapped_column(String(40), default="")
    emergency_notes: Mapped[str] = mapped_column(Text, default="")
    notes: Mapped[str] = mapped_column(Text, default="")
    active: Mapped[bool] = mapped_column(Boolean, default=True)
    contacts: Mapped[list["Contact"]] = relationship(back_populates="student", cascade="all, delete-orphan",
                                                     order_by="Contact.priority")
    enrollments: Mapped[list["Enrollment"]] = relationship(back_populates="student", cascade="all, delete-orphan")

    @property
    def display_name(self):
        first = self.preferred_name or self.first_name
        return f"{first} {self.last_name}"

    @property
    def sheet_name(self):
        return f"{self.last_name}, {self.preferred_name or self.first_name}"

    @property
    def has_medical_alert(self):
        return bool((self.allergies or "").strip() or (self.medical_conditions or "").strip())


class Contact(Base):
    __tablename__ = "contacts"
    id: Mapped[int] = mapped_column(primary_key=True)
    student_id: Mapped[int] = mapped_column(ForeignKey("students.id", ondelete="CASCADE"))
    name: Mapped[str] = mapped_column(String(120), default="")
    relationship_: Mapped[str] = mapped_column("relationship", String(40), default="")
    phone: Mapped[str] = mapped_column(String(40), default="")
    alt_phone: Mapped[str] = mapped_column(String(40), default="")
    email: Mapped[str] = mapped_column(String(120), default="")
    is_emergency: Mapped[bool] = mapped_column(Boolean, default=True)
    can_pickup: Mapped[bool] = mapped_column(Boolean, default=True)
    priority: Mapped[int] = mapped_column(Integer, default=1)
    student: Mapped[Student] = relationship(back_populates="contacts")


class Enrollment(Base):
    __tablename__ = "enrollments"
    __table_args__ = (UniqueConstraint("student_id", "class_id"),)
    id: Mapped[int] = mapped_column(primary_key=True)
    student_id: Mapped[int] = mapped_column(ForeignKey("students.id", ondelete="CASCADE"))
    class_id: Mapped[int] = mapped_column(ForeignKey("classes.id", ondelete="CASCADE"))
    student: Mapped[Student] = relationship(back_populates="enrollments")
    school_class: Mapped[SchoolClass] = relationship(back_populates="enrollments")


class Sheet(Base):
    """A printed sheet. Its QR code points here; it freezes the roster order and template layout."""
    __tablename__ = "sheets"
    id: Mapped[str] = mapped_column(String(16), primary_key=True)
    class_period_id: Mapped[int] = mapped_column(ForeignKey("class_periods.id", ondelete="CASCADE"))
    start_date: Mapped[date] = mapped_column(Date)
    template_json: Mapped[str] = mapped_column(Text)
    student_ids_json: Mapped[str] = mapped_column(Text)
    pages: Mapped[int] = mapped_column(Integer, default=1)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.now)
    class_period: Mapped[ClassPeriod] = relationship()

    @property
    def template(self) -> dict:
        return json.loads(self.template_json)

    @property
    def student_ids(self) -> list[int]:
        return json.loads(self.student_ids_json)


class Scan(Base):
    """One scanned page/photo."""
    __tablename__ = "scans"
    id: Mapped[int] = mapped_column(primary_key=True)
    batch: Mapped[str] = mapped_column(String(40))
    user_id: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    original_name: Mapped[str] = mapped_column(String(200), default="")
    page_index: Mapped[int] = mapped_column(Integer, default=0)
    sheet_id: Mapped[str | None] = mapped_column(ForeignKey("sheets.id", ondelete="SET NULL"), nullable=True)
    page_no: Mapped[int] = mapped_column(Integer, default=1)
    status: Mapped[str] = mapped_column(String(20), default="ok")  # ok | review | error
    message: Mapped[str] = mapped_column(Text, default="")
    image_path: Mapped[str] = mapped_column(String(200), default="")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.now)
    sheet: Mapped[Sheet | None] = relationship()
    rows: Mapped[list["ScanRow"]] = relationship(back_populates="scan", cascade="all, delete-orphan")


class ScanRow(Base):
    __tablename__ = "scan_rows"
    id: Mapped[int] = mapped_column(primary_key=True)
    scan_id: Mapped[int] = mapped_column(ForeignKey("scans.id", ondelete="CASCADE"))
    student_id: Mapped[int] = mapped_column(ForeignKey("students.id", ondelete="CASCADE"))
    day: Mapped[date] = mapped_column(Date)
    segment: Mapped[str] = mapped_column(String(40), default="")
    detected: Mapped[str] = mapped_column(String(10), default="")
    fills_json: Mapped[str] = mapped_column(Text, default="[]")
    flagged: Mapped[bool] = mapped_column(Boolean, default=False)
    reason: Mapped[str] = mapped_column(String(80), default="")
    resolved: Mapped[bool] = mapped_column(Boolean, default=False)
    crop_path: Mapped[str] = mapped_column(String(200), default="")
    scan: Mapped[Scan] = relationship(back_populates="rows")
    student: Mapped[Student] = relationship()


class Attendance(Base):
    __tablename__ = "attendance"
    __table_args__ = (UniqueConstraint("student_id", "class_period_id", "day", "segment"),)
    id: Mapped[int] = mapped_column(primary_key=True)
    student_id: Mapped[int] = mapped_column(ForeignKey("students.id", ondelete="CASCADE"))
    class_period_id: Mapped[int] = mapped_column(ForeignKey("class_periods.id", ondelete="CASCADE"))
    day: Mapped[date] = mapped_column(Date, index=True)
    segment: Mapped[str] = mapped_column(String(40), default="")  # e.g. "Shachris"; "" for single-section sheets
    code: Mapped[str] = mapped_column(String(10))
    category: Mapped[str] = mapped_column(String(20))
    source: Mapped[str] = mapped_column(String(20), default="scan")  # scan | manual
    scan_id: Mapped[int | None] = mapped_column(ForeignKey("scans.id", ondelete="SET NULL"), nullable=True)
    note: Mapped[str] = mapped_column(String(200), default="")
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.now, onupdate=datetime.now)
    student: Mapped[Student] = relationship()
    class_period: Mapped[ClassPeriod] = relationship()


class Setting(Base):
    __tablename__ = "settings"
    key: Mapped[str] = mapped_column(String(60), primary_key=True)
    value: Mapped[str] = mapped_column(Text, default="")


class TextLog(Base):
    """Every daily text sent (or attempted). Unique per day/slot/recipient so nothing is sent twice."""
    __tablename__ = "text_log"
    __table_args__ = (UniqueConstraint("day", "slot", "recipient"),)
    id: Mapped[int] = mapped_column(primary_key=True)
    day: Mapped[date] = mapped_column(Date, index=True)
    slot: Mapped[str] = mapped_column(String(12))  # morning | afternoon
    recipient: Mapped[str] = mapped_column(String(80))  # "teacher:<id>" or "office:<phone>"
    phone: Mapped[str] = mapped_column(String(40), default="")
    body: Mapped[str] = mapped_column(Text, default="")
    status: Mapped[str] = mapped_column(String(20), default="")  # sent | failed | test | skipped
    error: Mapped[str] = mapped_column(Text, default="")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.now)


def get_setting(db, key, default=""):
    row = db.get(Setting, key)
    return row.value if row is not None else default


def set_setting(db, key, value):
    row = db.get(Setting, key)
    if row is None:
        db.add(Setting(key=key, value=str(value)))
    else:
        row.value = str(value)


def _migrate():
    """Add columns that were introduced after a database was created (SQLite ALTER TABLE ADD COLUMN)."""
    if not DB_URL.startswith("sqlite"):
        return
    from sqlalchemy import inspect, text
    insp = inspect(engine)
    with engine.begin() as conn:
        for table in Base.metadata.sorted_tables:
            if not insp.has_table(table.name):
                continue
            have = {c["name"] for c in insp.get_columns(table.name)}
            for col in table.columns:
                if col.name in have:
                    continue
                ddl_type = col.type.compile(engine.dialect)
                default = col.default.arg if col.default is not None and not callable(col.default.arg) else None
                if isinstance(default, bool):
                    default = int(default)
                dflt = f" DEFAULT {default!r}" if default is not None else ""
                conn.execute(text(f'ALTER TABLE {table.name} ADD COLUMN "{col.name}" {ddl_type}{dflt}'))
        # Older databases: one attendance mark per student/period/day. Rebuild so each section gets its own mark.
        ddl = conn.execute(text("SELECT sql FROM sqlite_master WHERE name='attendance'")).scalar() or ""
        if ddl and "segment)" not in ddl.replace('"', "").replace(" ", ""):
            cols = ", ".join(f'"{c.name}"' for c in Base.metadata.tables["attendance"].columns)
            conn.execute(text("ALTER TABLE attendance RENAME TO attendance_old"))
            conn.execute(text("DROP INDEX IF EXISTS ix_attendance_day"))
            Base.metadata.tables["attendance"].create(conn)
            conn.execute(text(f"INSERT INTO attendance ({cols}) SELECT {cols} FROM attendance_old"))
            conn.execute(text("DROP TABLE attendance_old"))


def init_db():
    Base.metadata.create_all(engine)
    _migrate()
    with SessionLocal() as db:
        if not db.query(Template).first():
            db.add(Template(name="Standard daily", statuses_json=json.dumps(DEFAULT_STATUSES), is_default=True,
                            blank_means="P",
                            instructions="Fill in ONE bubble completely with dark pen or pencil. Blank = Present."))
            db.add(Template(name="Weekly - absences only", mode="weekly", notes_column=False, blank_means="P",
                            statuses_json=json.dumps([DEFAULT_STATUSES[1], DEFAULT_STATUSES[2]]),
                            instructions="Fill A for absent or T for tardy under each day. Blank = Present."))
        seder_statuses = json.dumps([{"code": "H", "label": "Here", "category": "present"},
                                     {"code": "A", "label": "Absent", "category": "absent"},
                                     {"code": "L", "label": "Late", "category": "tardy"}])
        for sess, name, segs in (("AM", "Morning (Night Seder, Shachris, First Seder)", ["Night Seder", "Shachris", "First Seder"]),
                                 ("PM", "Afternoon (Mincha, Second Seder)", ["Mincha", "Second Seder"])):
            if not db.query(Template).filter_by(default_for=sess).first():
                db.add(Template(name=name, title="Attendance", mode="segments", segments_json=json.dumps(segs),
                                statuses_json=seder_statuses, blank_means="H", default_for=sess, notes_column=False,
                                instructions="For each section fill H (here), A (absent) or L (late). Blank = Here."))
        if not db.query(SchoolYear).first():
            today = date.today()
            start = today.year if today.month >= 7 else today.year - 1
            db.add(SchoolYear(name=f"{start}-{start + 1}", is_current=True))
        db.commit()


def current_year(db) -> SchoolYear:
    return db.query(SchoolYear).filter_by(is_current=True).first() or db.query(SchoolYear).order_by(SchoolYear.id.desc()).first()
