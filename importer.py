"""CSV / Excel import with column mapping (works with exports from most student information systems)."""
from __future__ import annotations

import csv
import io
import random
import re
import string

from models import ClassPeriod, Contact, Enrollment, SchoolClass, Student, Teacher

STUDENT_FIELDS = {
    "code": ["student id", "id", "student number", "studentid", "student_id", "student code", "sis id", "local id"],
    "first_name": ["first name", "first", "firstname", "given name", "student first name"],
    "last_name": ["last name", "last", "lastname", "surname", "family name", "student last name"],
    "full_name": ["name", "full name", "student name", "student"],
    "preferred_name": ["preferred name", "nickname", "goes by"],
    "dob": ["dob", "date of birth", "birthdate", "birth date", "birthday"],
    "gender": ["gender", "sex"],
    "grade": ["grade", "grade level", "gr"],
    "address": ["address", "street", "street address", "address 1", "home address"],
    "city": ["city", "town"],
    "state": ["state", "province"],
    "zip": ["zip", "zip code", "postal code", "zipcode"],
    "allergies": ["allergies", "allergy"],
    "medical_conditions": ["medical conditions", "medical", "conditions", "health conditions", "medical alert"],
    "medications": ["medications", "medication", "meds"],
    "doctor_name": ["doctor", "physician", "doctor name"],
    "doctor_phone": ["doctor phone", "physician phone"],
    "emergency_notes": ["emergency notes", "emergency info", "emergency medical"],
    "notes": ["notes", "comments"],
    "class_name": ["class", "homeroom", "section", "class name"],
}
for n in (1, 2, 3):
    STUDENT_FIELDS[f"contact{n}_name"] = [f"parent {n} name", f"parent{n} name", f"guardian {n} name", f"contact {n} name",
                                          f"parent {n}", f"guardian {n}"] + (["parent name", "guardian name", "mother", "mother name"] if n == 1 else
                                                                            ["father", "father name"] if n == 2 else [])
    STUDENT_FIELDS[f"contact{n}_relationship"] = [f"parent {n} relationship", f"guardian {n} relationship",
                                                  f"contact {n} relationship"] + (["relationship"] if n == 1 else [])
    STUDENT_FIELDS[f"contact{n}_phone"] = [f"parent {n} phone", f"parent{n} phone", f"guardian {n} phone",
                                           f"contact {n} phone"] + (["parent phone", "guardian phone", "phone", "mother phone", "home phone"] if n == 1 else
                                                                    ["father phone"] if n == 2 else ["emergency phone"])
    STUDENT_FIELDS[f"contact{n}_email"] = [f"parent {n} email", f"guardian {n} email", f"contact {n} email"] + \
        (["parent email", "email", "mother email"] if n == 1 else ["father email"] if n == 2 else [])

CLASS_FIELDS = {
    "class_name": ["class", "class name", "homeroom", "section", "course"],
    "grade": ["grade", "grade level"],
    "room": ["room", "room number"],
    "period": ["period", "per", "block"],
    "session": ["session", "am pm", "am/pm", "morning afternoon", "time of day", "shift"],
    "subject": ["subject", "course name"],
    "teacher_name": ["teacher", "teacher name", "instructor"],
    "teacher_email": ["teacher email", "email"],
}

ENROLL_FIELDS = {
    "student_code": ["student id", "id", "student number", "student code", "code"],
    "class_name": ["class", "class name", "homeroom", "section"],
}

KINDS = {"students": STUDENT_FIELDS, "classes": CLASS_FIELDS, "enrollments": ENROLL_FIELDS}


def _norm(s: str) -> str:
    return re.sub(r"[^a-z0-9]+", " ", (s or "").lower()).strip()


def read_table(data: bytes, filename: str) -> tuple[list[str], list[dict]]:
    if filename.lower().endswith((".xlsx", ".xlsm")):
        import openpyxl
        wb = openpyxl.load_workbook(io.BytesIO(data), read_only=True, data_only=True)
        ws = wb.active
        it = ws.iter_rows(values_only=True)
        headers = [str(h).strip() if h is not None else f"Column {i + 1}" for i, h in enumerate(next(it, []))]
        rows = []
        for r in it:
            if r is None or all(v is None or str(v).strip() == "" for v in r):
                continue
            rows.append({h: ("" if v is None else (v.strftime("%Y-%m-%d") if hasattr(v, "strftime") else str(v)).strip())
                         for h, v in zip(headers, r)})
        return headers, rows
    text = None
    for enc in ("utf-8-sig", "cp1252", "latin-1"):
        try:
            text = data.decode(enc)
            break
        except UnicodeDecodeError:
            continue
    dialect = csv.Sniffer().sniff(text[:4096], delimiters=",;\t|") if text.strip() else csv.excel
    reader = csv.DictReader(io.StringIO(text), dialect=dialect)
    headers = [h.strip() for h in (reader.fieldnames or [])]
    rows = []
    for r in reader:
        row = {(k or "").strip(): (v or "").strip() for k, v in r.items() if k is not None}
        if any(row.values()):
            rows.append(row)
    return headers, rows


def guess_mapping(kind: str, headers: list[str]) -> dict[str, str]:
    fields = KINDS[kind]
    mapping, used = {}, set()
    normed = {h: _norm(h) for h in headers}
    # exact alias / field-name matches first
    for field, aliases in fields.items():
        cands = [_norm(field)] + [_norm(a) for a in aliases]
        for h, nh in normed.items():
            if h not in used and nh in cands:
                mapping[field] = h
                used.add(h)
                break
    return mapping


def gen_code(db) -> str:
    while True:
        code = "S" + "".join(random.choices(string.digits, k=6))
        if not db.query(Student).filter_by(code=code).first():
            return code


def _find_class(db, year_id, name):
    if not name:
        return None
    return db.query(SchoolClass).filter(SchoolClass.school_year_id == year_id,
                                        SchoolClass.name.ilike(name.strip())).first()


def _find_or_create_teacher(db, name: str, email: str = ""):
    name = (name or "").strip()
    if not name and not email:
        return None
    if email:
        t = db.query(Teacher).filter(Teacher.email.ilike(email)).first()
        if t:
            return t
    if "," in name:
        last, first = [p.strip() for p in name.split(",", 1)]
    else:
        parts = name.split()
        first, last = (" ".join(parts[:-1]), parts[-1]) if len(parts) > 1 else ("", name)
    t = db.query(Teacher).filter(Teacher.first_name.ilike(first), Teacher.last_name.ilike(last)).first()
    if not t:
        t = Teacher(first_name=first, last_name=last, email=email)
        db.add(t)
        db.flush()
    return t


def run_import(db, kind: str, rows: list[dict], mapping: dict[str, str], year_id: int, update_existing=True) -> dict:
    stats = {"created": 0, "updated": 0, "skipped": 0, "errors": []}
    get = lambda row, f: (row.get(mapping.get(f, ""), "") or "").strip() if mapping.get(f) else ""  # noqa: E731

    for n, row in enumerate(rows, start=2):
        try:
            if kind == "students":
                _import_student(db, row, get, year_id, stats, update_existing)
            elif kind == "classes":
                _import_class(db, row, get, year_id, stats)
            elif kind == "enrollments":
                _import_enrollment(db, row, get, year_id, stats)
        except Exception as e:  # noqa: BLE001
            stats["errors"].append(f"Row {n}: {e}")
            stats["skipped"] += 1
    db.commit()
    return stats


def _import_student(db, row, get, year_id, stats, update_existing):
    first, last = get(row, "first_name"), get(row, "last_name")
    if not (first or last) and get(row, "full_name"):
        full = get(row, "full_name")
        if "," in full:
            last, first = [p.strip() for p in full.split(",", 1)]
        else:
            parts = full.split()
            first, last = (" ".join(parts[:-1]), parts[-1]) if len(parts) > 1 else (full, "")
    if not (first or last):
        stats["skipped"] += 1
        return
    code = get(row, "code")
    st = db.query(Student).filter_by(code=code).first() if code else None
    if not st and not code:
        q = db.query(Student).filter(Student.first_name.ilike(first), Student.last_name.ilike(last))
        if get(row, "dob"):
            q = q.filter(Student.dob == get(row, "dob"))
        st = q.first()
    if st and not update_existing:
        stats["skipped"] += 1
        return
    created = st is None
    if created:
        st = Student(code=code or gen_code(db), first_name=first, last_name=last)
        db.add(st)
    else:
        st.first_name, st.last_name = first or st.first_name, last or st.last_name
    for f in ["preferred_name", "dob", "gender", "grade", "address", "city", "state", "zip", "allergies",
              "medical_conditions", "medications", "doctor_name", "doctor_phone", "emergency_notes", "notes"]:
        v = get(row, f)
        if v:
            setattr(st, f, v)
    db.flush()
    for n in (1, 2, 3):
        name, phone = get(row, f"contact{n}_name"), get(row, f"contact{n}_phone")
        email = get(row, f"contact{n}_email")
        if not (name or phone or email):
            continue
        existing = next((c for c in st.contacts if (name and c.name.lower() == name.lower()) or
                         (phone and c.phone == phone)), None)
        c = existing or Contact(student_id=st.id, priority=n)
        c.name = name or c.name
        c.phone = phone or c.phone
        c.email = email or c.email
        c.relationship_ = get(row, f"contact{n}_relationship") or c.relationship_
        if not existing:
            db.add(c)
    cls_name = get(row, "class_name")
    if cls_name:
        cls = _find_class(db, year_id, cls_name)
        if not cls:
            cls = SchoolClass(name=cls_name, grade=get(row, "grade"), school_year_id=year_id)
            db.add(cls)
            db.flush()
        if not db.query(Enrollment).filter_by(student_id=st.id, class_id=cls.id).first():
            db.add(Enrollment(student_id=st.id, class_id=cls.id))
    db.flush()
    stats["created" if created else "updated"] += 1


def _import_class(db, row, get, year_id, stats):
    name = get(row, "class_name")
    if not name:
        stats["skipped"] += 1
        return
    cls = _find_class(db, year_id, name)
    created = cls is None
    if created:
        cls = SchoolClass(name=name, school_year_id=year_id)
        db.add(cls)
    if get(row, "grade"):
        cls.grade = get(row, "grade")
    if get(row, "room"):
        cls.room = get(row, "room")
    db.flush()
    teacher = _find_or_create_teacher(db, get(row, "teacher_name"), get(row, "teacher_email"))
    period = get(row, "period") or "1"
    sess = _session(get(row, "session")) or _session(period)
    if sess and not get(row, "period"):
        period = sess
    if teacher or get(row, "period") or sess:
        cp = db.query(ClassPeriod).filter_by(class_id=cls.id, period=period).first()
        if not cp:
            cp = ClassPeriod(class_id=cls.id, period=period)
            db.add(cp)
        cp.teacher_id = teacher.id if teacher else cp.teacher_id
        cp.subject = get(row, "subject") or cp.subject
        if sess:
            cp.session = sess
    db.flush()
    stats["created" if created else "updated"] += 1


def _session(v: str) -> str:
    v = (v or "").strip().lower()
    if v in ("am", "a.m.", "morning", "morn"):
        return "AM"
    if v in ("pm", "p.m.", "afternoon", "aft"):
        return "PM"
    return ""


def _import_enrollment(db, row, get, year_id, stats):
    st = db.query(Student).filter_by(code=get(row, "student_code")).first()
    cls = _find_class(db, year_id, get(row, "class_name"))
    if not st or not cls:
        raise ValueError(f"unknown student '{get(row, 'student_code')}' or class '{get(row, 'class_name')}'")
    if db.query(Enrollment).filter_by(student_id=st.id, class_id=cls.id).first():
        stats["skipped"] += 1
        return
    db.add(Enrollment(student_id=st.id, class_id=cls.id))
    db.flush()
    stats["created"] += 1
