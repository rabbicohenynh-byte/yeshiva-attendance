-- Attendance database (Cloudflare D1 / SQLite)
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);

CREATE TABLE IF NOT EXISTS teachers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  first TEXT NOT NULL, last TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT 'Rabbi',
  phone TEXT NOT NULL DEFAULT '', email TEXT NOT NULL DEFAULT '',
  texts INTEGER NOT NULL DEFAULT 1,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- role: admin (everything) | office (everything but logins and settings) | rebbe (only his classes)
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin','office','rebbe')),
  teacher_id INTEGER REFERENCES teachers(id) ON DELETE SET NULL,
  active INTEGER NOT NULL DEFAULT 1,
  must_change_password INTEGER NOT NULL DEFAULT 0,
  token_version INTEGER NOT NULL DEFAULT 0,
  failed_logins INTEGER NOT NULL DEFAULT 0,
  locked_until TEXT,
  last_login TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS classes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  grade TEXT NOT NULL DEFAULT '',
  room TEXT NOT NULL DEFAULT '',
  year TEXT NOT NULL DEFAULT '',
  am_teacher_id INTEGER REFERENCES teachers(id) ON DELETE SET NULL,
  pm_teacher_id INTEGER REFERENCES teachers(id) ON DELETE SET NULL,
  active INTEGER NOT NULL DEFAULT 1,
  promoted_from INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS students (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  first TEXT NOT NULL, last TEXT NOT NULL,
  class_id INTEGER REFERENCES classes(id) ON DELETE SET NULL,
  dob TEXT NOT NULL DEFAULT '', address TEXT NOT NULL DEFAULT '',
  contacts TEXT NOT NULL DEFAULT '[]',            -- [{name, rel, phone, primary}]
  allergies TEXT NOT NULL DEFAULT '', meds TEXT NOT NULL DEFAULT '', conditions TEXT NOT NULL DEFAULT '',
  doctor TEXT NOT NULL DEFAULT '', insurance TEXT NOT NULL DEFAULT '', medical_notes TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  photo TEXT NOT NULL DEFAULT '',                  -- small JPEG as a data: URL
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS students_class ON students(class_id);

-- One row per class, session (AM/PM) and day. marks = {"<student id>": {"<section>": "H"|"A"|"L"}}
CREATE TABLE IF NOT EXISTS attendance (
  class_id INTEGER NOT NULL,
  session TEXT NOT NULL CHECK (session IN ('AM','PM')),
  day TEXT NOT NULL,
  marks TEXT NOT NULL DEFAULT '{}',
  source TEXT NOT NULL DEFAULT 'manual',
  updated_by TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (class_id, session, day)
);
CREATE INDEX IF NOT EXISTS attendance_day ON attendance(day);

-- A printed sheet: remembers the roster order it was printed with, so a scan always matches the paper.
CREATE TABLE IF NOT EXISTS sheets (
  id TEXT PRIMARY KEY,
  class_id INTEGER NOT NULL, session TEXT NOT NULL, day TEXT NOT NULL,
  student_ids TEXT NOT NULL, sections TEXT NOT NULL,
  created_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  scanned_at TEXT
);
CREATE INDEX IF NOT EXISTS sheets_day ON sheets(day);

-- Marks the scanner was not sure about.
CREATE TABLE IF NOT EXISTS reviews (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  class_id INTEGER NOT NULL, session TEXT NOT NULL, day TEXT NOT NULL,
  student_id INTEGER NOT NULL, section TEXT NOT NULL,
  filled TEXT NOT NULL DEFAULT '', crop TEXT NOT NULL DEFAULT '', sheet_id TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (class_id, session, day, student_id, section)
);

CREATE TABLE IF NOT EXISTS log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL DEFAULT (datetime('now')),
  who TEXT NOT NULL DEFAULT '', action TEXT NOT NULL, detail TEXT NOT NULL DEFAULT ''
);
