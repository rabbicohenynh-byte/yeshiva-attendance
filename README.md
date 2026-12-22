# School Attendance — bubble sheets + scanning

A web app for taking attendance on paper bubble sheets, then scanning them in. You can scan from a copier or scanner in bulk, or take photos with an iPad or phone.

## Quick start

```bash
pip install -r requirements.txt
python app.py
```

Open http://localhost:5000. The first visit asks you to create the admin account.
Other devices on the school network (iPads, phones) use `http://<this-computer's-IP>:5000`.

To try it with sample data first, run `python demo_data.py` before `python app.py`, then sign in as **admin / password123**, or as a teacher: **smith / teacher123** (morning) or **ortiz / teacher123** (afternoon).

Run the tests: `python tests/test_omr.py && python tests/test_app.py && python tests/test_teachers_texts.py && python tests/test_seder.py && python tests/test_reports.py`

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

## Teacher logins

Go to *Teachers → Edit* and fill in **Username** and **Password** under "Teacher login", or use *Users* and choose the role **Teacher**. A teacher who signs in sees only:
- their own classes and the students in them, including contacts and the emergency card (read-only)
- their own sheets to print and scan, their review items, and reports for their classes
- a **"Before your session"** box on the *Today* page showing who the previous teacher marked absent or tardy

Teachers cannot edit rosters, students, templates, other teachers, imports or settings. Office **staff** see everything; **admins** can also manage users, school years, texts and backups. Anyone can change their own password by clicking their name at the top right.

## Morning and afternoon teachers

When you add a class, pick a **Morning teacher** and an **Afternoon teacher**. Each one gets their own sheet. On an existing class, set each row's **Session** to Morning or Afternoon. Class imports accept a `Session` column (Morning/Afternoon or AM/PM).

## Sections: Night Seder, Shachris, First Seder / Mincha, Second Seder

Morning teachers get one sheet per day with three sections: **Night Seder, Shachris, First Seder**. Afternoon teachers get two: **Mincha, Second Seder**. Each section has three bubbles: **H** = Here, **A** = Absent, **L** = Late. A blank section counts as Here; you can change that on the template.

- This happens automatically for every class session marked Morning or Afternoon, using the templates *"Morning (Night Seder, Shachris, First Seder)"* and *"Afternoon (Mincha, Second Seder)"*.
- To rename sections or add another, open *Templates*, choose the **Sections** layout, and list the names one per line (up to 6).
- Every section is saved as its own mark, so reports, student pages and texts show exactly which seder a student missed. Online entry (*Enter*) shows one row of H/A/L buttons per section.
- A database from an older version is upgraded automatically the first time the new version starts.

## Reports by month, week or custom dates, and printing them

- **Reports**: pick a class, then *This week*, *A month* (choose which month), *Last month* or *Custom dates*. You get a grid with one column per school day. A ✓ means the student was here for every section; otherwise you see the A/L letters (hover a letter to see which section).
- **Reports → Print reports** makes a PDF for **all rebbeim** or the ones you tick. You can limit it to morning or afternoon, and choose **one day**, **a week (Sunday–Friday)**, **a month** or **custom dates**.
  - *Daily reports*: one page per class for each school day, showing every talmid's mark in each section.
  - *Summary*: one page per class for the whole range, with absences and lates per section, the attendance percentage, and the dates missed.
  - Teachers who sign in can print only their own classes.
- Sunday counts as a school day whenever attendance is taken that day.

## Daily texts (admin → *Texts*)

| When (adjustable) | Who gets it | What it says |
|---|---|---|
| 7:30 am | each **morning** teacher | who was absent, excused or tardy in their class during the **previous school day's afternoon** |
| 12:15 pm | each **afternoon** teacher | who was absent, excused or tardy in their class **this morning** |
| both | optional office numbers | the same, for every class |

Example: `Afternoon update Mon 12/21 - this morning: 3A: Absent (1): Maya L.; Tardy (1): Liam S. 4B: morning attendance not turned in yet.`

Setup:
1. On each teacher, enter a mobile number and tick **Receives daily texts**.
2. Create a Twilio account, buy a local number, and complete the **A2P 10DLC** registration (brand + campaign). This is a US carrier requirement and approval can take a few days to a few weeks. Describe the use as *"Internal staff notifications: daily attendance summaries to teachers who opted in."*
3. Paste the Account SID, Auth Token and From number on the *Texts* page. Use **Send test** to try it.
4. Leave **Live** off for a few days and compare the previews and log with what really happened. Then turn on **Live** and **Send automatically**.
5. Add holidays to **No-school days**. Weekends are skipped automatically.

The schedule runs inside the app, so the app must be running at those times. If you would rather use Windows Task Scheduler or cron, run `python notify.py morning` / `python notify.py afternoon` (add `--dry` to preview). Nobody is texted twice for the same day. Replies of STOP are handled by Twilio.

**Privacy:** texts show *first name + last initial* by default. Texts go to personal phones, so consider getting teachers' written opt-in and checking your district's policy.

## Running in the cloud

The repository includes a `Dockerfile`, so any host that runs containers can run the app (Render, Railway, Fly.io, DigitalOcean, or a VPS). The important part is a **persistent disk** mounted at `/data`, which holds the database, photos and scans. Without one, your data is lost whenever the server restarts.

Example on Render: *New → Web Service → connect this GitHub repo → Docker*. Then add a **Disk** mounted at `/data` (1 GB is plenty to start). This costs about $7/month for the service plus a few cents per GB for the disk.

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
| `notify.py` | Daily morning/afternoon texts (Twilio) and their scheduler |
