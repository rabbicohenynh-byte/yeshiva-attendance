-- Principal logins: a new kind of login, plus which grades it oversees (empty = the whole school).
CREATE TABLE users_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin','office','principal','rebbe')),
  teacher_id INTEGER REFERENCES teachers(id) ON DELETE SET NULL,
  active INTEGER NOT NULL DEFAULT 1,
  must_change_password INTEGER NOT NULL DEFAULT 0,
  token_version INTEGER NOT NULL DEFAULT 0,
  failed_logins INTEGER NOT NULL DEFAULT 0,
  locked_until TEXT,
  last_login TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  grades TEXT NOT NULL DEFAULT ''
);
INSERT INTO users_new (id, name, username, password_hash, role, teacher_id, active, must_change_password, token_version, failed_logins, locked_until, last_login, created_at)
  SELECT id, name, username, password_hash, role, teacher_id, active, must_change_password, token_version, failed_logins, locked_until, last_login, created_at FROM users;
DROP TABLE users;
ALTER TABLE users_new RENAME TO users;
