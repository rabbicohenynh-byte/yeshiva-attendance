"""Daily text messages to morning / afternoon teachers.

* Afternoon text (e.g. 12:15): each afternoon teacher gets, for each of their classes, the students who were
  absent / tardy / excused during THIS MORNING's session (or a note that morning attendance isn't in yet).
* Morning text (e.g. 7:30): each morning teacher gets, for each class, who was absent during the PREVIOUS
  SCHOOL DAY's afternoon session.
* Optional office summary: the same information for every class, sent to office phone numbers.

Texts are sent with Twilio (https://www.twilio.com). Until Twilio is set up, "test mode" logs the texts
in the app instead of sending them.

Command line (for Windows Task Scheduler / cron instead of the built-in scheduler):
    python notify.py morning            # send today's morning texts now
    python notify.py afternoon --dry    # show what would be sent
"""
from __future__ import annotations

import base64
import json
import os
import re
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import defaultdict
from datetime import date, datetime, timedelta

from models import (Attendance, ClassPeriod, SchoolClass, SessionLocal, Teacher, TextLog, current_year,
                    get_setting, set_setting)

SLOTS = ("morning", "afternoon")
DEFAULTS = {
    "sms_enabled": "0",             # scheduler on/off
    "sms_live": "0",                # 0 = test mode (log only), 1 = really send
    "sms_morning_time": "07:30",
    "sms_afternoon_time": "12:15",
    "sms_name_format": "initial",   # initial = "Maya L." | full = "Maya Lopez"
    "sms_include_tardy": "1",
    "sms_office_numbers": "",
    "sms_no_school_dates": "",      # comma/newline separated YYYY-MM-DD
    "sms_app_url": "",
    "twilio_sid": "",
    "twilio_token": "",
    "twilio_from": "",              # +15551234567 or a Messaging Service SID (MG...)
}
MAX_BODY = 640  # ~4 SMS segments


def setting(db, key):
    env = os.environ.get(key.upper())
    if env:
        return env
    return get_setting(db, key, DEFAULTS.get(key, ""))


def normalize_phone(p: str) -> str:
    p = (p or "").strip()
    digits = re.sub(r"\D", "", p)
    if p.startswith("+") and 8 <= len(digits) <= 15:
        return "+" + digits
    if len(digits) == 10:
        return "+1" + digits
    if len(digits) == 11 and digits.startswith("1"):
        return "+" + digits
    return ""


def no_school(db, day: date) -> bool:
    if day.weekday() >= 5:
        return True
    raw = setting(db, "sms_no_school_dates")
    return day.isoformat() in {x.strip() for x in re.split(r"[,\s]+", raw) if x.strip()}


def previous_school_day(db, day: date) -> date:
    d = day - timedelta(days=1)
    for _ in range(30):
        if not no_school(db, d):
            return d
        d -= timedelta(days=1)
    return d


def _name(st, fmt):
    first = st.preferred_name or st.first_name
    return f"{first} {st.last_name}" if fmt == "full" else f"{first} {st.last_name[:1]}.".strip()


def class_status(db, cls: SchoolClass, session: str, day: date, fmt: str, include_tardy: bool) -> str:
    """One line describing a class's attendance for a session (AM/PM) on a day."""
    cps = [cp for cp in cls.periods if cp.session == session]
    if not cps:
        return f"{cls.name}: no {'morning' if session == 'AM' else 'afternoon'} teacher set up."
    recs = db.query(Attendance).filter(Attendance.class_period_id.in_([c.id for c in cps]),
                                       Attendance.day == day).all()
    if not recs:
        return f"{cls.name}: {'morning' if session == 'AM' else 'afternoon'} attendance not turned in yet."
    by_seg = defaultdict(lambda: defaultdict(list))
    seg_order = []
    for r in sorted(recs, key=lambda r: (r.student.last_name, r.student.first_name)):
        if r.segment not in seg_order:
            seg_order.append(r.segment)
        if r.category == "present" or (r.category == "tardy" and not include_tardy):
            continue
        by_seg[r.segment][r.category].append(_name(r.student, fmt))
    if not by_seg:
        return f"{cls.name}: everyone present ({len({r.student_id for r in recs})})."
    tpl = cps[0].effective_template(db)
    order = (tpl.segments if tpl else []) + [s for s in seg_order if s not in (tpl.segments if tpl else [])]
    chunks = []
    for seg in order:
        groups = by_seg.get(seg)
        if not groups:
            continue
        parts = []
        for cat, label in (("absent", "Absent"), ("excused", "Excused"), ("tardy", "Late" if seg else "Tardy")):
            if groups.get(cat):
                parts.append(f"{label} ({len(groups[cat])}): {', '.join(groups[cat])}")
        chunks.append((f"{seg} - " if seg else "") + "; ".join(parts))
    line = f"{cls.name}: " + " / ".join(chunks)
    return line if line.endswith(".") else line + "."


def _classes_for(db, teacher: Teacher | None, session: str):
    yr = current_year(db).id
    q = db.query(ClassPeriod).join(SchoolClass).filter(SchoolClass.school_year_id == yr, ClassPeriod.session == session)
    if teacher is not None:
        q = q.filter(ClassPeriod.teacher_id == teacher.id)
    seen, out = set(), []
    for cp in q.order_by(SchoolClass.name):
        if cp.class_id not in seen:
            seen.add(cp.class_id)
            out.append(cp.school_class)
    return out


def _finish(text: str, url: str) -> str:
    tail = f" Details: {url}" if url else ""
    if len(text) + len(tail) > MAX_BODY:
        text = text[: MAX_BODY - len(tail) - 25].rsplit(",", 1)[0] + "… (more in app)"
    return text + tail


def compose(db, slot: str, day: date) -> list[dict]:
    """Return the messages for a slot: [{recipient, name, phone, body}] (phone may be '' if missing)."""
    fmt = setting(db, "sms_name_format")
    tardy = setting(db, "sms_include_tardy") == "1"
    url = setting(db, "sms_app_url").strip()
    if slot == "afternoon":
        my_session, prev_session, prev_day = "PM", "AM", day
        head = f"Afternoon update {day.strftime('%a %m/%d')} - this morning:"
    else:
        my_session, prev_session, prev_day = "AM", "PM", previous_school_day(db, day)
        head = f"Morning update {day.strftime('%a %m/%d')} - {prev_day.strftime('%a %m/%d')} afternoon:"
    msgs = []
    teachers = (db.query(Teacher).join(ClassPeriod).join(SchoolClass)
                .filter(ClassPeriod.session == my_session, SchoolClass.school_year_id == current_year(db).id,
                        Teacher.active.is_(True)).distinct().order_by(Teacher.last_name).all())
    for t in teachers:
        lines = [class_status(db, c, prev_session, prev_day, fmt, tardy) for c in _classes_for(db, t, my_session)]
        if not lines:
            continue
        msgs.append({"recipient": f"teacher:{t.id}", "name": t.full_name,
                     "phone": normalize_phone(t.phone) if t.sms_opt_in else "",
                     "why_no_phone": "" if t.sms_opt_in and normalize_phone(t.phone) else
                     ("not opted in" if not t.sms_opt_in else "no valid mobile number"),
                     "body": _finish(head + " " + " ".join(lines), url)})
    office = [normalize_phone(x) for x in re.split(r"[,\n;]+", setting(db, "sms_office_numbers")) if x.strip()]
    if office:
        all_lines = [class_status(db, c, prev_session, prev_day, fmt, tardy) for c in _classes_for(db, None, prev_session)]
        body = _finish("Office " + head[0].lower() + head[1:] + " " + " ".join(all_lines), url)
        for ph in office:
            if ph:
                msgs.append({"recipient": f"office:{ph}", "name": "Office", "phone": ph, "why_no_phone": "", "body": body})
    return msgs


def twilio_send(db, to: str, body: str) -> str:
    sid, token, frm = setting(db, "twilio_sid"), setting(db, "twilio_token"), setting(db, "twilio_from")
    if not (sid and token and frm):
        raise RuntimeError("Twilio Account SID, Auth Token and From number must be set.")
    data = {"To": to, "Body": body}
    data["MessagingServiceSid" if frm.startswith("MG") else "From"] = frm
    req = urllib.request.Request(
        f"https://api.twilio.com/2010-04-01/Accounts/{sid}/Messages.json",
        data=urllib.parse.urlencode(data).encode(), method="POST",
        headers={"Authorization": "Basic " + base64.b64encode(f"{sid}:{token}".encode()).decode()})
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            return json.loads(r.read()).get("sid", "")
    except urllib.error.HTTPError as e:
        try:
            msg = json.loads(e.read()).get("message", str(e))
        except Exception:  # noqa: BLE001
            msg = str(e)
        raise RuntimeError(msg) from None


def send_slot(db, slot: str, day: date | None = None, force_test: bool = False, resend: bool = False) -> dict:
    """Send (or log in test mode) all texts for a slot. Already-sent recipients are skipped unless resend."""
    day = day or date.today()
    live = setting(db, "sms_live") == "1" and not force_test
    stats = {"sent": 0, "test": 0, "failed": 0, "skipped": 0, "already": 0}
    if no_school(db, day):
        return dict(stats, note="No school that day - nothing sent.")
    for m in compose(db, slot, day):
        log = db.query(TextLog).filter_by(day=day, slot=slot, recipient=m["recipient"]).first()
        if log and log.status in ("sent", "test") and not resend and (log.status == "sent" or not live):
            stats["already"] += 1
            continue
        if not log:
            log = TextLog(day=day, slot=slot, recipient=m["recipient"])
            db.add(log)
        log.phone, log.body, log.error, log.created_at = m["phone"], m["body"], "", datetime.now()
        if not m["phone"]:
            log.status, log.error = "skipped", f"{m['name']}: {m['why_no_phone']}"
            stats["skipped"] += 1
        elif not live:
            log.status = "test"
            stats["test"] += 1
        else:
            try:
                log.error = "Twilio id " + twilio_send(db, m["phone"], m["body"])
                log.status = "sent"
                stats["sent"] += 1
            except Exception as e:  # noqa: BLE001
                log.status, log.error = "failed", str(e)
                stats["failed"] += 1
        db.commit()
    return stats


# ---------------------------------------------------------------- built-in scheduler
_started = False


def _due(db, slot: str, now: datetime) -> bool:
    hh, mm = (setting(db, f"sms_{slot}_time") or DEFAULTS[f"sms_{slot}_time"]).split(":")
    at = now.replace(hour=int(hh), minute=int(mm), second=0, microsecond=0)
    # Fire once per day, only within 3 hours after the set time (so a late server start doesn't text at night)
    return at <= now <= at + timedelta(hours=3) and get_setting(db, f"sms_last_{slot}") != now.date().isoformat()


def tick(now: datetime | None = None):
    now = now or datetime.now()
    with SessionLocal() as db:
        if setting(db, "sms_enabled") != "1" or no_school(db, now.date()):
            return
        for slot in SLOTS:
            if _due(db, slot, now):
                set_setting(db, f"sms_last_{slot}", now.date().isoformat())
                db.commit()
                send_slot(db, slot, now.date())


def start_scheduler():
    global _started
    if _started:
        return
    _started = True

    def loop():
        while True:
            try:
                tick()
            except Exception as e:  # noqa: BLE001
                print("text scheduler error:", e, file=sys.stderr)
            time.sleep(30)
    threading.Thread(target=loop, daemon=True, name="text-scheduler").start()


if __name__ == "__main__":
    args = sys.argv[1:]
    if not args or args[0] not in SLOTS:
        print(__doc__)
        sys.exit(1)
    with SessionLocal() as db:
        if "--dry" in args:
            for m in compose(db, args[0], date.today()):
                print(f"[{m['name']} {m['phone'] or '(' + m['why_no_phone'] + ')'}]\n  {m['body']}\n")
        else:
            print(send_slot(db, args[0]))
