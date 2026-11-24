# School Attendance — bubble sheets + scanning

A web app for taking attendance on paper bubble sheets, then scanning them in. You can scan from a copier or scanner in bulk, or take photos with an iPad or phone.

## Quick start

```bash
pip install -r requirements.txt
python app.py
```

Open http://localhost:5000. The first visit asks you to create the admin account.
Other devices on the school network (iPads, phones) use `http://<this-computer's-IP>:5000`.

To try it with sample data first, run `python demo_data.py` before `python app.py`, then sign in as **admin / password123**.

Run the tests: `python tests/test_omr.py && python tests/test_app.py`

## Daily workflow

1. **Print**: go to *Print*, choose a date (or a date range), pick all class periods or filter by teacher or period, and generate one PDF. Sheets are sorted by teacher so each teacher gets their own stack. A lost sheet can be reprinted from *Print → Reprint a lost sheet*, or printed fresh from the class page.
2. **Teachers fill one bubble per student**. A blank row counts as Present by default; this is set per template.
3. **Scan**:
   - *Copier or scanner*: scan the whole stack to one PDF and upload it on the *Scan* page. Pages can be in any order and any rotation.
   - *iPad or phone*: on the *Scan* page, tap **Take photo**. All 4 black corner squares must be in the photo.
4. **Review**: if a row has two bubbles filled or a very faint mark, it goes to *Review* with a picture of that row. Tap the correct status there. Every other row is saved automatically.

## How students are identified

Each page has a **QR code** that points to the exact roster printed on that page: the class, period, teacher, date, and the order of the students. That is how every row on a sheet is matched to one student. Each student also has a unique **Student ID**, which is printed on their row and in the QR code on their **ID badge** (*Students → ID badges*).

The four **corner squares** let the scanner straighten tilted photos and pages scanned upside down.

## Features

- **Classes**: import from CSV or Excel, or add them by hand. A class can have **several teachers, one per period**, and each period gets its own sheet and its own attendance.
- **Assign and reassign students**: on the class page, select students to move or remove them. On a student's page, add, move or remove their classes.
- **Change a whole class's grade or teacher**: *Class → Change grade / teacher / year*. You can edit the class in place, or copy it into a new school year with its students.
- **Year-end rollover**: *School years* copies every class into next year at once. Grades are bumped automatically (K→1, 3→4…). You can rename classes or skip some, such as graduating classes.
- **Templates per teacher**: daily or weekly (Mon–Fri on one page), your own bubble choices (up to 6), row height, an optional notes column, the instructions text, and what a blank row means. Set a template on a teacher, or override it for one class period.
- **Student records**: photo, address, any number of parent, guardian or emergency contacts (phone, email, may-pick-up), allergies, conditions, medications, doctor, and emergency instructions. There is also a printable **emergency card**, and a ⚕️ flag next to the student's name everywhere.
- **Import from another program**: CSV or Excel exports from systems like PowerSchool, Infinite Campus or Skyward. Columns are matched automatically and you can adjust the matches before importing. Photos can be uploaded in bulk as a ZIP with files named by student ID.
- **Reports**: a class report (all periods or one, any date range, a per-day grid, CSV export), a per-student report (by period, with full history), a **chronic absence** list (10%+ absent), and a *Today* dashboard showing which periods haven't turned in attendance and who is absent, with parent phone numbers.
- Online attendance entry, for when a sheet isn't available.
- User accounts (admin and staff), and a full backup download as a ZIP.

## Deployment notes

- Data is stored in `data/` (a SQLite database, photos and scan images). Back up this folder, or use *Users → Download full backup*.
- **Student medical and contact data is sensitive.** Run the app on the school network, or behind HTTPS if it is reachable from the internet, and give staff their own logins.
- For many simultaneous users, run it with a production server, e.g. `pip install waitress && waitress-serve --port=5000 app:app`.

## Files

| File | Purpose |
|---|---|
| `app.py` | Web routes |
| `models.py` | Database tables |
| `layout.py` | Sheet geometry, shared by printing and scanning |
| `sheets.py` | PDF generation for sheets and badges |
| `omr.py` | Scanner: corner-marker alignment, QR reading, bubble reading |
| `importer.py` | CSV/Excel import with column matching |
