# Yeshiva Attendance

An attendance website for the yeshiva. It runs on Cloudflare's free plan at **https://attendance.yeshivanh.workers.dev**, and everyone signs in with a username and password.

- **Grades and talmidim:** the yeshiva has one class per grade, so everything is organized by grade. Import talmidim from another program (Excel/CSV) and move talmidim between grades. At the start of a new school year, one button moves everyone up a grade, and the top grade graduates.
- **Talmid information:** parents' phones, address, picture and medical information (allergies, medications, conditions, doctor, insurance, emergency instructions). There is also a printable emergency card.
- **Rebbeim:** each grade has a morning rebbe and an afternoon rebbe. Each rebbe gets his own login and sees only his own grades.
- **Sections:** the morning is marked for Maariv, Night Seder, Shachris and First Seder; the afternoon for Mincha and Second Seder. Each is marked Here, Absent or Late. Late has its own choices per section, which print as bubbles in a Late box on the sheet:
  - Shachris: After Borchu · After S"E
  - First Seder: After 10 · 10:30 · After 11
  - Second Seder: 10 · 15 · 20+ minutes
  - Maariv, Night Seder, Mincha: one plain Late bubble

  Section names and late choices can be changed in Settings.
- **Bubble sheets:** print sheets for all grades, for one rebbe, or a single replacement for a lost sheet. Each sheet has a code, so the scanner knows the grade and day.
- **Scanning:** scan the filled-in sheets in bulk on the copier (one PDF with many pages) or take pictures with a phone or iPad. Unclear marks go to **Review**, which shows a picture of the marks.
- **Today page:** shows each rebbe who was absent or late in the previous rebbe's session.
- **Reports:** a grade grid by week, month or custom dates, and a spreadsheet download. **Print reports** prints daily reports for all rebbeim or the ones you pick, plus weekly, monthly or custom summaries.
- **School days:** Sunday through Friday (change it in Settings).

## Logins

| Kind | Can do |
|---|---|
| **Administrator** | Everything, including logins, settings and backups |
| **Office** | Everything except logins and settings |
| **Principal** | Over the grades you choose (or the whole school): sees all talmidim there with medical info and parents' phones, takes or fixes attendance for any session, edits talmidim, prints sheets and reports. Doesn't set up rebbeim, grades, logins or settings |
| **Rebbe** | Sees only his own grades and talmidim; takes attendance only for his own session |

- **Passwords** must be 8 or more characters. They are stored scrambled (PBKDF2) and never kept in plain text.
- **Adding a principal:** ⚙ Setup → Logins → **Add principal, office or admin login**, choose Principal and tick their grades (tick none for the whole school). **Change grades** changes it later.
- **Temporary passwords:** a new login gets a temporary password, which is shown once. The person must choose their own password the first time they sign in.
- **Lockout:** after 5 wrong passwords, the login is locked for 15 minutes.
- **Forgotten passwords:** an administrator presses **New temporary password** on ⚙ Setup → Logins. Changing a password signs that person out on every device.

## Putting it on Cloudflare (one time, on your computer)

You need [Node.js](https://nodejs.org) (LTS) and a free Cloudflare account (the same one as the inventory site).

1. Get the code:
   ```bash
   git clone https://github.com/rabbicohenynh-byte/yeshiva-attendance.git
   ```
2. Go into the folder and install what it needs:
   ```bash
   cd yeshiva-attendance
   ```
   ```bash
   npm install
   ```
3. Sign in to Cloudflare (a browser window opens):
   ```bash
   npx wrangler login
   ```
4. Create the database and put the site online:
   ```bash
   npm run cloudflare:setup
   ```
   This creates a free D1 database called `attendance-db`, saves its id in `wrangler.jsonc`, and deploys. The site is then at **https://attendance.yeshivanh.workers.dev**.
5. Commit the updated `wrangler.jsonc` so the database id is saved:
   ```bash
   git commit -am "Save database id" && git push
   ```
6. Open the site. The sign-in page says what to type the first time: username **admin**, password **admin123**. Then choose your own password (8+ characters) on the next screen.

**After changes:** to put a newer version online later, run:
```bash
npm run deploy
```

**Locked out of admin:** run this to set the admin password again (from the project folder, signed in to Cloudflare):
```bash
npm run reset-password -- admin YourNewPassword
```

## Setting it up the first time

The site has two areas. **Attendance** is for every day: Today, Take attendance, Scan, Review, Print sheets, Reports and Talmidim. **⚙ Setup** (button at the top right; office and administrators only) is for things you set up once a year or now and then: Grades, Rebbeim, Logins, Import and Settings. Rebbeim and principals never see Setup.

1. **Settings:** set the yeshiva's name (printed on sheets), the school year, the section names and the school days.
2. **Rebbeim:** press **Add a rebbe** for each rebbe. Fill in his name and cell phone and tick the grades he teaches in the morning or afternoon. Leave **Make a login for him** ticked, then give him the username and temporary password that appear.
3. **Grades:** add each grade (just the number, e.g. 9), or let Import add them from the Grade column, and pick its morning and afternoon rebbe.
4. **Import:** choose the Excel/CSV file from your old program. The columns are matched automatically; check them and press Import. Talmidim who are already in the site are updated instead of added twice.
5. **Print sheets:** choose All grades, the first day, and how many days. Print at 100% (actual size).

**New school year:** on **Grades**, press **New school year…**. It shows who moves where. Each rebbe stays with his grade. The top grade graduates: they come off the list, but their attendance stays in the reports. The lowest grade is left empty for the new talmidim. Download a backup first.

## Scanning sheets

**Copier or scanner (a whole stack at once)**
1. Put all the sheets in the document feeder. Any order and any grade is fine.
2. Choose **Scan to PDF** (or Scan to email, USB or folder). Black and white or gray, 200–300 dpi.
3. On the **Scan** page, press **Choose files** and pick the PDF, or drag it onto the page. Every page is read and saved, and you get a list of who was absent or late.

A website can't run the copier directly, so the copier saves a PDF and you upload it.

**Phone or iPad**
- On the Scan page, press **Use camera**, or choose several photos at once.
- Lay the sheet flat with all four black corner squares in the picture. A sheet that is sideways or upside down is fine.

**Marking the sheets**
- Fill in **A** (absent), or the bubble in the **Late** box for when he came in, with a pencil or dark pen.
- Leave the section blank if the talmid was here.
- If two bubbles are filled, or a mark is very light, it goes to **Review** so someone can choose the right one.

## Moving the data over

There are two ways to bring talmidim over from the old Python version or another program:
- export a spreadsheet and use **Import**; or
- download a backup from **Settings → Download backup** and keep it safe.

## Working on the code

| Path | What it is |
|---|---|
| `src/index.js` | The server (Cloudflare Worker, Hono): logins and all `/api` routes |
| `src/auth.js` | Passwords and sessions |
| `migrations/` | Database tables; the site creates them itself the first time it runs |
| `public/app.js` | The website (one page) |
| `public/layout.js` | Where everything sits on a printed sheet |
| `public/scan.js` | Reads the sheets in the browser (QR code, corner squares, bubbles) |
| `public/vendor/` | Libraries used in the browser (QR, PDF reader, spreadsheet reader) |
| `python-version/` | The earlier Python/Flask version, kept for reference |

To work on it locally:
- `npm run dev` runs a test copy at http://localhost:8787 with its own test database.
- `npm test` runs the full browser test: logins, import, printing, scanning a PDF and a phone photo, Review, reports, rebbe limits and lockout.
