// Cloudflare Worker: the whole back end. The web pages in /public are served as static assets.
import { Hono } from 'hono';
import { all, get, run, stmt, batch, getSettings, setSetting } from './db.js';
import { requireAuth, issue, clearSession, publicUser, ensureAdmin, hashPassword, checkPassword, tempPassword,
  passwordProblem, staff, onlyAdmin, onlyStaff, onlyStaffOrPrincipal, gradeIds } from './auth.js';
import { ensureMigrated } from './migrate.js';
import { normGrade, gradeLabel, byGrade } from './grades.js';

const app = new Hono();
const api = new Hono();
const body = async c => c.req.json().catch(() => ({}));
const bad = (c, msg, code = 400) => c.json({ error: msg }, code);
const str = (v, max = 200) => String(v ?? '').trim().slice(0, max);
const int = v => (v === '' || v == null || isNaN(Number(v)) ? null : Math.trunc(Number(v)));
const isDay = d => /^\d{4}-\d{2}-\d{2}$/.test(String(d || ''));
const SESSIONS = ['AM', 'PM'];
const CODES = ['H', 'A', 'L'];
// A saved mark: H, A, L, or L with when he came in, e.g. "L:After Borchu"
const validCode = code => typeof code === 'string' && (CODES.includes(code) || /^L:[^\n]{1,30}$/.test(code));
const log = (env, who, action, detail = '') => run(env, 'INSERT INTO log (who, action, detail) VALUES (?,?,?)', who, action, String(detail).slice(0, 500));

export const DEFAULT_SETTINGS = {
  school_name: 'Yeshiva',
  am_sections: JSON.stringify(['Maariv', 'Night Seder', 'Shachris', 'First Seder']),
  pm_sections: JSON.stringify(['Mincha', 'Second Seder']),
  year: '',
  school_days: JSON.stringify([0, 1, 2, 3, 4, 5]), // Sunday..Friday
  // Bubbles in each section's Late box on the sheet (up to 4). A section left out gets one plain L bubble.
  late_options: JSON.stringify({
    'Maariv': [],
    'Night Seder': [],
    'Shachris': ['After Borchu', 'After S"E'],
    'First Seder': ['After 10', '10:30', 'After 11'],
    'Mincha': [],
    'Second Seder': ['10 min', '15 min', '20+ min'],
  }),
};
async function settings(env) {
  const s = { ...DEFAULT_SETTINGS, ...(await getSettings(env)) };
  delete s.jwt_secret;
  for (const k of ['am_sections', 'pm_sections', 'school_days', 'late_options']) { try { s[k] = JSON.parse(s[k]); } catch { s[k] = JSON.parse(DEFAULT_SETTINGS[k]); } }
  // Sites set up before Maariv was added: if the morning list is still the old standard one, add Maariv.
  if (JSON.stringify(s.am_sections) === JSON.stringify(['Night Seder', 'Shachris', 'First Seder'])) s.am_sections = ['Maariv', ...s.am_sections];
  // Second Seder used to default to 5/10/15/30+; if it was saved that way, use the new 10/15/20+.
  if (JSON.stringify(s.late_options['Second Seder']) === JSON.stringify(['5 min', '10 min', '15 min', '30+ min'])) s.late_options = { ...s.late_options, 'Second Seder': ['10 min', '15 min', '20+ min'] };
  if (!s.year) { const d = new Date(); const y = d.getMonth() >= 7 ? d.getFullYear() : d.getFullYear() - 1; s.year = `${y}-${y + 1}`; }
  return s;
}

// What the signed-in user may see and change.
async function scope(c) {
  const u = c.get('user');
  if (staff(u)) return { all: true, classIds: null, can: () => true, sees: () => true, office: true };
  if (u.role === 'principal') {
    const g = gradeIds(u);
    if (!g.length) return { all: true, classIds: null, can: () => true, sees: () => true, principal: true };
    const ids = new Set(g);
    return { all: false, classIds: ids, can: cid => ids.has(Number(cid)), sees: cid => ids.has(Number(cid)), principal: true };
  }
  const cls = u.teacher_id ? await all(c.env, 'SELECT id, am_teacher_id, pm_teacher_id FROM classes WHERE active = 1 AND (am_teacher_id = ? OR pm_teacher_id = ?)', u.teacher_id, u.teacher_id) : [];
  const edit = new Set();
  for (const k of cls) { if (k.am_teacher_id === u.teacher_id) edit.add(`${k.id}|AM`); if (k.pm_teacher_id === u.teacher_id) edit.add(`${k.id}|PM`); }
  const ids = new Set(cls.map(k => k.id));
  return { all: false, classIds: ids, can: (cid, s) => edit.has(`${cid}|${s}`), sees: cid => ids.has(Number(cid)) };
}

api.use('*', async (c, next) => { await ensureMigrated(c.env); await ensureAdmin(c.env); await next(); });

// ---------------------------------------------------------------- sign in
api.post('/login', async c => {
  const { username, password } = await body(c);
  const u = await get(c.env, 'SELECT * FROM users WHERE username = ? AND active = 1', str(username, 60));
  const now = new Date();
  if (u && u.locked_until && u.locked_until > now.toISOString()) {
    const mins = Math.ceil((Date.parse(u.locked_until) - now) / 60000);
    return bad(c, `Too many wrong passwords. Try again in ${mins} minute${mins === 1 ? '' : 's'}.`, 429);
  }
  if (!u || !(await checkPassword(password, u.password_hash))) {
    if (u) {
      const n = u.failed_logins + 1;
      const lock = n >= 5 ? new Date(now.getTime() + 15 * 60e3).toISOString() : null;
      await run(c.env, 'UPDATE users SET failed_logins = ?, locked_until = ? WHERE id = ?', lock ? 0 : n, lock, u.id);
      if (lock) await log(c.env, u.username, 'locked', '5 wrong passwords');
    }
    return bad(c, 'Wrong username or password', 401);
  }
  await run(c.env, "UPDATE users SET failed_logins = 0, locked_until = NULL, last_login = datetime('now') WHERE id = ?", u.id);
  await issue(c, u);
  await log(c.env, u.username, 'sign in');
  return c.json(publicUser(u));
});
// Before anyone has signed in: lets the sign-in page show the starting username and password.
api.get('/first-run', async c => {
  const r = await get(c.env, "SELECT COUNT(*) AS n, SUM(CASE WHEN username = 'admin' AND must_change_password = 1 AND last_login IS NULL THEN 1 ELSE 0 END) AS fresh FROM users");
  return c.json({ first: r.n === 1 && r.fresh === 1 });
});
api.post('/logout', c => { clearSession(c); return c.json({ ok: true }); });

api.use('*', requireAuth);

api.get('/me', c => c.json(c.get('user')));
api.post('/password', async c => {
  const { current, password } = await body(c);
  const me = c.get('user');
  const u = await get(c.env, 'SELECT * FROM users WHERE id = ?', me.id);
  if (!(await checkPassword(current, u.password_hash))) return bad(c, 'Your current password is not right.');
  const p = passwordProblem(password);
  if (p) return bad(c, p);
  if (password === current) return bad(c, 'Pick a password different from the old one.');
  await run(c.env, 'UPDATE users SET password_hash = ?, must_change_password = 0, token_version = token_version + 1 WHERE id = ?', await hashPassword(password), u.id);
  await issue(c, { ...u, token_version: u.token_version + 1 });
  await log(c.env, u.username, 'changed password');
  return c.json({ ok: true });
});

// ---------------------------------------------------------------- everything the app needs to start
const studentCols = 'id, code, first, last, class_id, dob, address, home_phone, contacts, allergies, meds, conditions, doctor, insurance, medical_notes, notes, photo, active';
api.get('/boot', async c => {
  const u = c.get('user'), sc = await scope(c);
  const s = await settings(c.env);
  const teachers = await all(c.env, `SELECT id, first, last, title${sc.all || sc.principal ? ', phone, email, texts' : ''}, active FROM teachers ORDER BY last, first`);
  let classes = (await all(c.env, 'SELECT * FROM classes')).sort((a, b) => b.active - a.active || byGrade(a, b));
  let students = await all(c.env, `SELECT ${studentCols} FROM students WHERE active = 1 ORDER BY last, first`);
  if (!sc.all) {
    classes = classes.filter(k => sc.sees(k.id));
    students = students.filter(st => sc.sees(st.class_id));
  }
  const reviews = (await get(c.env, `SELECT COUNT(*) AS n FROM reviews${sc.all ? '' : ` WHERE class_id IN (${[...sc.classIds].join(',') || 0})`}`)).n;
  const users = u.role === 'admin' ? (await all(c.env, 'SELECT * FROM users ORDER BY role, name')).map(publicUser) : [];
  return c.json({ me: u, settings: s, teachers, classes, students: students.map(st => ({ ...st, contacts: JSON.parse(st.contacts || '[]') })), reviews, users });
});

// ---------------------------------------------------------------- settings (admin)
api.post('/settings', onlyAdmin, async c => {
  const b = await body(c);
  const secs = v => JSON.stringify((Array.isArray(v) ? v : []).map(x => str(x, 40)).filter(Boolean).slice(0, 6));
  if (b.school_name != null) await setSetting(c.env, 'school_name', str(b.school_name, 100));
  if (b.year != null) await setSetting(c.env, 'year', str(b.year, 20));
  if (b.late_options && typeof b.late_options === 'object') {
    const lo = {};
    for (const [k, v] of Object.entries(b.late_options).slice(0, 12)) lo[str(k, 40)] = (Array.isArray(v) ? v : []).map(x => str(x, 16)).filter(Boolean).slice(0, 4);
    await setSetting(c.env, 'late_options', JSON.stringify(lo));
  }
  for (const k of ['am_sections', 'pm_sections']) {
    if (b[k] == null) continue;
    const v = secs(b[k]);
    if (v === '[]') return bad(c, 'Each session needs at least one section.');
    await setSetting(c.env, k, v);
  }
  if (Array.isArray(b.school_days)) await setSetting(c.env, 'school_days', JSON.stringify(b.school_days.map(Number).filter(n => n >= 0 && n <= 6)));
  await log(c.env, c.get('user').username, 'settings');
  return c.json(await settings(c.env));
});

// ---------------------------------------------------------------- rebbeim
api.post('/teachers', onlyStaff, async c => {
  const b = await body(c);
  const f = [str(b.first, 60), str(b.last, 60), str(b.title, 20) || 'Rabbi', str(b.phone, 40), str(b.email, 120), b.texts ? 1 : 0, b.active === false ? 0 : 1];
  if (!f[0] || !f[1]) return bad(c, 'Enter a first and last name.');
  let id = int(b.id);
  if (id) await run(c.env, 'UPDATE teachers SET first=?, last=?, title=?, phone=?, email=?, texts=?, active=? WHERE id=?', ...f, id);
  else id = (await run(c.env, 'INSERT INTO teachers (first, last, title, phone, email, texts, active) VALUES (?,?,?,?,?,?,?)', ...f)).meta.last_row_id;
  // Classes he teaches: {am: [classIds], pm: [classIds]}
  if (b.assign) {
    const st = [];
    for (const [s, col] of [['am', 'am_teacher_id'], ['pm', 'pm_teacher_id']]) {
      const want = new Set((b.assign[s] || []).map(Number));
      st.push(stmt(c.env, `UPDATE classes SET ${col} = NULL WHERE ${col} = ?`, id));
      for (const cid of want) st.push(stmt(c.env, `UPDATE classes SET ${col} = ? WHERE id = ?`, id, cid));
    }
    await batch(c.env, st);
  }
  await log(c.env, c.get('user').username, 'rebbe saved', `${f[0]} ${f[1]}`);
  return c.json({ id });
});

// ---------------------------------------------------------------- logins (admin)
api.post('/users', onlyAdmin, async c => {
  const b = await body(c);
  const role = ['admin', 'office', 'principal', 'rebbe'].includes(b.role) ? b.role : 'rebbe';
  const grades = role === 'principal' && Array.isArray(b.grades) ? JSON.stringify(b.grades.map(Number).filter(Boolean)) : '';
  const name = str(b.name, 80), username = str(b.username, 40).toLowerCase();
  const tid = role === 'rebbe' ? int(b.teacher_id) : null;
  if (role === 'rebbe' && !tid) return bad(c, 'Pick which rebbe this login is for.');
  let id = int(b.id);
  if (id) {
    const me = c.get('user');
    if (id === me.id && (role !== 'admin' || b.active === false)) return bad(c, "You can't remove your own administrator access.");
    await run(c.env, 'UPDATE users SET name=?, role=?, teacher_id=?, grades=?, active=?, token_version = token_version + (CASE WHEN ? = 0 THEN 1 ELSE 0 END) WHERE id=?',
      name || username, role, tid, grades, b.active === false ? 0 : 1, b.active === false ? 0 : 1, id);
    await log(c.env, me.username, 'login changed', username);
    return c.json({ id });
  }
  if (!/^[a-z0-9._-]{3,40}$/.test(username)) return bad(c, 'Username: 3 or more letters or numbers, no spaces.');
  if (await get(c.env, 'SELECT id FROM users WHERE username = ?', username)) return bad(c, 'That username is taken.');
  const temp = tempPassword();
  id = (await run(c.env, 'INSERT INTO users (name, username, password_hash, role, teacher_id, grades, must_change_password) VALUES (?,?,?,?,?,?,1)',
    name || username, username, await hashPassword(temp), role, tid, grades)).meta.last_row_id;
  await log(c.env, c.get('user').username, 'login created', username);
  return c.json({ id, username, temp_password: temp });
});
api.post('/users/:id/reset', onlyAdmin, async c => {
  const u = await get(c.env, 'SELECT * FROM users WHERE id = ?', int(c.req.param('id')));
  if (!u) return bad(c, 'Not found', 404);
  const temp = tempPassword();
  await run(c.env, 'UPDATE users SET password_hash = ?, must_change_password = 1, token_version = token_version + 1, failed_logins = 0, locked_until = NULL WHERE id = ?', await hashPassword(temp), u.id);
  await log(c.env, c.get('user').username, 'password reset', u.username);
  return c.json({ username: u.username, temp_password: temp });
});

// ---------------------------------------------------------------- classes
api.post('/classes', onlyStaff, async c => {
  const b = await body(c);
  const grade = normGrade(str(b.grade, 30));
  if (!grade) return bad(c, 'Enter the grade (for example 9).');
  let id = int(b.id);
  const same = (await all(c.env, 'SELECT id, grade FROM classes WHERE active = 1')).find(k => k.id !== id && normGrade(k.grade).toLowerCase() === grade.toLowerCase());
  if (same) return bad(c, `There is already a ${gradeLabel(grade)}.`);
  const s = await settings(c.env);
  const f = [gradeLabel(grade), grade, str(b.room, 40), int(b.am_teacher_id), int(b.pm_teacher_id)];
  if (id) await run(c.env, 'UPDATE classes SET name=?, grade=?, room=?, am_teacher_id=?, pm_teacher_id=? WHERE id=?', ...f, id);
  else id = (await run(c.env, 'INSERT INTO classes (name, grade, room, am_teacher_id, pm_teacher_id, year) VALUES (?,?,?,?,?,?)', ...f, str(b.year, 20) || s.year)).meta.last_row_id;
  return c.json({ id });
});
// New school year: every talmid moves up one grade (rebbeim stay with their grade); the top grade graduates.
// Attendance already taken stays where it was, so last year's reports still work.
api.post('/grades/move-up', onlyStaff, async c => {
  const b = await body(c);
  const cls = (await all(c.env, 'SELECT id, name, grade FROM classes WHERE active = 1')).sort(byGrade);
  if (!cls.length) return bad(c, 'Add your grades first.');
  const top = cls[cls.length - 1];
  const st = [stmt(c.env, 'UPDATE students SET active = 0 WHERE class_id = ? AND active = 1', top.id)];
  for (let i = cls.length - 2; i >= 0; i--) st.push(stmt(c.env, 'UPDATE students SET class_id = ? WHERE class_id = ? AND active = 1', cls[i + 1].id, cls[i].id));
  const year = str(b.year, 20);
  if (year) st.push(stmt(c.env, 'UPDATE classes SET year = ? WHERE active = 1', year));
  await batch(c.env, st);
  if (year) await setSetting(c.env, 'year', year);
  await log(c.env, c.get('user').username, 'moved up a grade', `${top.name} graduated${year ? '; year ' + year : ''}`);
  return c.json({ ok: true });
});
api.post('/classes/:id/archive', onlyStaff, async c => {
  const id = int(c.req.param('id'));
  const n = (await get(c.env, 'SELECT COUNT(*) AS n FROM students WHERE class_id = ? AND active = 1', id)).n;
  if (n) return bad(c, `Move the ${n} talmidim out first.`);
  await run(c.env, 'UPDATE classes SET active = 0 WHERE id = ?', id);
  return c.json({ ok: true });
});

// ---------------------------------------------------------------- talmidim
async function nextCode(env) {
  const r = await get(env, "SELECT MAX(CAST(code AS INTEGER)) AS m FROM students WHERE code GLOB '[0-9]*'");
  return String(Math.max(1000, (r && r.m) || 1000) + 1);
}
function studentFields(b) {
  const contacts = (Array.isArray(b.contacts) ? b.contacts : []).slice(0, 6).map(x => ({ name: str(x.name, 80), rel: str(x.rel, 30), phone: str(x.phone, 40), primary: !!x.primary })).filter(x => x.name || x.phone);
  const photo = typeof b.photo === 'string' && b.photo.startsWith('data:image/') && b.photo.length < 120000 ? b.photo : '';
  return { first: str(b.first, 60), last: str(b.last, 60), class_id: int(b.class_id), dob: str(b.dob, 20), address: str(b.address, 200), home_phone: str(b.home_phone, 40), contacts: JSON.stringify(contacts),
    allergies: str(b.allergies, 300), meds: str(b.meds, 300), conditions: str(b.conditions, 300), doctor: str(b.doctor, 200), insurance: str(b.insurance, 200),
    medical_notes: str(b.medical_notes, 1000), notes: str(b.notes, 1000), photo };
}
// A principal may change talmidim only in the grades they oversee.
async function inMyGrades(c, studentId, newClassId) {
  const sc = await scope(c);
  if (sc.all) return true;
  if (studentId) { const st = await get(c.env, 'SELECT class_id FROM students WHERE id = ?', studentId); if (!st || !sc.sees(st.class_id)) return false; }
  return newClassId === undefined || sc.sees(newClassId);
}
api.post('/students', onlyStaffOrPrincipal, async c => {
  const b = await body(c);
  const f = studentFields(b);
  if (!f.first || !f.last) return bad(c, 'Enter a first and last name.');
  let id = int(b.id);
  if (!(await inMyGrades(c, id, f.class_id))) return bad(c, 'That talmid is not in your grades.', 403);
  const keepPhoto = b.photo === undefined;
  if (id) {
    const cols = Object.keys(f).filter(k => !(k === 'photo' && keepPhoto));
    await run(c.env, `UPDATE students SET ${cols.map(k => `${k}=?`).join(', ')} WHERE id = ?`, ...cols.map(k => f[k]), id);
  } else {
    const code = str(b.code, 20) || await nextCode(c.env);
    if (await get(c.env, 'SELECT id FROM students WHERE code = ?', code)) return bad(c, 'That ID is already used.');
    id = (await run(c.env, `INSERT INTO students (code, ${Object.keys(f).join(', ')}) VALUES (?, ${Object.keys(f).map(() => '?').join(', ')})`, code, ...Object.values(f))).meta.last_row_id;
  }
  await log(c.env, c.get('user').username, 'talmid saved', `${f.first} ${f.last}`);
  return c.json({ id });
});
api.post('/students/move', onlyStaffOrPrincipal, async c => {
  const { ids, class_id } = await body(c);
  const cid = int(class_id);
  for (const id of (ids || []).map(int)) if (!(await inMyGrades(c, id, cid))) return bad(c, 'That talmid is not in your grades.', 403);
  await batch(c.env, (ids || []).map(int).filter(Boolean).map(id => stmt(c.env, 'UPDATE students SET class_id = ? WHERE id = ?', cid, id)));
  return c.json({ ok: true });
});
api.post('/students/:id/remove', onlyStaffOrPrincipal, async c => {
  if (!(await inMyGrades(c, int(c.req.param('id'))))) return bad(c, 'That talmid is not in your grades.', 403);
  await run(c.env, 'UPDATE students SET active = 0 WHERE id = ?', int(c.req.param('id')));
  return c.json({ ok: true });
});
// Import from a spreadsheet: rows already matched to fields in the browser. Matches existing talmidim by ID, else by name.
api.post('/students/import', onlyStaff, async c => {
  const { rows } = await body(c);
  if (!Array.isArray(rows) || rows.length > 3000) return bad(c, 'Up to 3000 rows at a time.');
  const classes = await all(c.env, 'SELECT id, name, grade FROM classes WHERE active = 1');
  const byName = new Map();   // normalized grade (or old class name) -> class id
  for (const k of classes) { byName.set(k.name.toLowerCase(), k.id); if (k.grade) byName.set(normGrade(k.grade).toLowerCase(), k.id); }
  const existing = await all(c.env, 'SELECT id, code, first, last FROM students');
  const byCode = new Map(existing.map(s => [s.code, s.id]));
  const byFull = new Map(existing.map(s => [`${s.first}|${s.last}`.toLowerCase(), s.id]));
  let code = Number(await nextCode(c.env));
  const st = [];
  let added = 0, updated = 0, newClasses = 0;
  const s = await settings(c.env);
  for (const r of rows) {
    const f = studentFields(r);
    if (!f.first || !f.last) continue;
    // The grade column (or a "class" column holding the grade) says which grade the talmid is in.
    const cname = normGrade(str(r.grade, 30) || str(r.class_name, 80));
    if (cname && !byName.has(cname.toLowerCase())) {
      const res = await run(c.env, 'INSERT INTO classes (name, grade, year) VALUES (?,?,?)', gradeLabel(cname), cname, s.year);
      byName.set(cname.toLowerCase(), res.meta.last_row_id); newClasses++;
    }
    if (cname) f.class_id = byName.get(cname.toLowerCase());
    const given = str(r.code, 20);
    const id = (given && byCode.get(given)) || byFull.get(`${f.first}|${f.last}`.toLowerCase());
    const cols = Object.keys(f).filter(k => k !== 'photo' && (k === 'first' || k === 'last' || (k === 'contacts' ? f.contacts !== '[]' : f[k] !== '' && f[k] != null)));
    if (id) { st.push(stmt(c.env, `UPDATE students SET ${cols.map(k => `${k}=?`).join(', ')}, active = 1 WHERE id = ?`, ...cols.map(k => f[k]), id)); updated++; }
    else {
      const cc = given && !byCode.has(given) ? given : String(code++);
      byCode.set(cc, -1);
      st.push(stmt(c.env, `INSERT INTO students (code, ${cols.join(', ')}) VALUES (?, ${cols.map(() => '?').join(', ')})`, cc, ...cols.map(k => f[k]))); added++;
    }
  }
  for (let i = 0; i < st.length; i += 50) await batch(c.env, st.slice(i, i + 50));
  await log(c.env, c.get('user').username, 'import', `${added} added, ${updated} updated`);
  return c.json({ added, updated, newClasses });
});

// ---------------------------------------------------------------- attendance
api.get('/attendance', async c => {
  const sc = await scope(c);
  const start = c.req.query('start'), end = c.req.query('end');
  if (!isDay(start) || !isDay(end)) return bad(c, 'Pick dates.');
  const cid = int(c.req.query('class_id'));
  let rows = await all(c.env, `SELECT class_id, session, day, marks, source, updated_by, updated_at FROM attendance WHERE day BETWEEN ? AND ?${cid ? ' AND class_id = ?' : ''}`,
    ...(cid ? [start, end, cid] : [start, end]));
  if (!sc.all) rows = rows.filter(r => sc.sees(r.class_id));
  return c.json(rows.map(r => ({ ...r, marks: JSON.parse(r.marks) })));
});
// Merges the marks into the saved ones: {class_id, session, day, marks: {sid: {section: code}}, source}
async function saveMarks(env, who, cid, session, day, marks, source) {
  const row = await get(env, 'SELECT marks FROM attendance WHERE class_id = ? AND session = ? AND day = ?', cid, session, day);
  const cur = row ? JSON.parse(row.marks) : {};
  for (const [sid, secs] of Object.entries(marks || {})) {
    if (!/^\d+$/.test(sid) || typeof secs !== 'object') continue;
    cur[sid] = { ...(cur[sid] || {}) };
    for (const [sec, code] of Object.entries(secs)) {
      if (validCode(code)) cur[sid][String(sec).slice(0, 40)] = code;
      else if (code === null) delete cur[sid][sec];
    }
  }
  await run(env, `INSERT INTO attendance (class_id, session, day, marks, source, updated_by, updated_at) VALUES (?,?,?,?,?,?,datetime('now'))
    ON CONFLICT(class_id, session, day) DO UPDATE SET marks = excluded.marks, source = excluded.source, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
    cid, session, day, JSON.stringify(cur), source, who);
  return cur;
}
api.post('/attendance', async c => {
  const b = await body(c), sc = await scope(c);
  const cid = int(b.class_id);
  if (!SESSIONS.includes(b.session) || !isDay(b.day) || !cid) return bad(c, 'Missing class, session or day.');
  if (!sc.can(cid, b.session)) return bad(c, 'That is not your grade.', 403);
  const marks = await saveMarks(c.env, c.get('user').username, cid, b.session, b.day, b.marks, b.source === 'scan' ? 'scan' : 'manual');
  // a mark entered by hand settles anything waiting in Review for it
  const st = [];
  for (const [sid, secs] of Object.entries(b.marks || {})) for (const sec of Object.keys(secs || {}))
    st.push(stmt(c.env, 'DELETE FROM reviews WHERE class_id = ? AND session = ? AND day = ? AND student_id = ? AND section = ?', cid, b.session, b.day, int(sid), sec));
  for (let i = 0; i < st.length; i += 50) await batch(c.env, st.slice(i, i + 50));
  return c.json({ marks });
});

// ---------------------------------------------------------------- printed sheets and scanning
api.post('/sheets', async c => {
  const { items } = await body(c), sc = await scope(c), s = await settings(c.env);
  if (!Array.isArray(items) || !items.length || items.length > 400) return bad(c, 'Nothing to print.');
  const out = [], st = [];
  for (const it of items) {
    const cid = int(it.class_id);
    if (!SESSIONS.includes(it.session) || !isDay(it.day) || !sc.sees(cid)) continue;
    const studs = await all(c.env, 'SELECT id, code, first, last FROM students WHERE class_id = ? AND active = 1 ORDER BY last COLLATE NOCASE, first COLLATE NOCASE', cid);
    const id = [...crypto.getRandomValues(new Uint8Array(5))].map(n => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[n % 32]).join('');
    const sections = (it.session === 'AM' ? s.am_sections : s.pm_sections).map(name => ({ name, late: (s.late_options[name] || []).slice(0, 4) }));
    st.push(stmt(c.env, 'INSERT INTO sheets (id, class_id, session, day, student_ids, sections, created_by) VALUES (?,?,?,?,?,?,?)',
      id, cid, it.session, it.day, JSON.stringify(studs.map(x => x.id)), JSON.stringify(sections), c.get('user').username));
    out.push({ id, class_id: cid, session: it.session, day: it.day, sections, students: studs });
  }
  await batch(c.env, st);
  return c.json(out);
});
api.get('/sheets/:id', async c => {
  const sh = await get(c.env, 'SELECT * FROM sheets WHERE id = ?', str(c.req.param('id'), 12).toUpperCase());
  if (!sh) return bad(c, 'This sheet was not printed from this site.', 404);
  const sc = await scope(c);
  if (!sc.sees(sh.class_id)) return bad(c, 'That is not your grade.', 403);
  const ids = JSON.parse(sh.student_ids);
  const studs = ids.length ? await all(c.env, `SELECT id, code, first, last FROM students WHERE id IN (${ids.map(() => '?').join(',')})`, ...ids) : [];
  const byId = new Map(studs.map(x => [x.id, x]));
  return c.json({ ...sh, sections: JSON.parse(sh.sections), students: ids.map(id => byId.get(id) || { id, code: '', first: '(removed)', last: '' }), can_save: sc.can(sh.class_id, sh.session) });
});
// Results of reading one sheet page in the browser.
api.post('/scan', async c => {
  const b = await body(c), sc = await scope(c);
  const sh = await get(c.env, 'SELECT * FROM sheets WHERE id = ?', str(b.sheet_id, 12));
  if (!sh) return bad(c, 'Unknown sheet.', 404);
  if (!sc.can(sh.class_id, sh.session)) return bad(c, 'That is not your grade.', 403);
  const allowed = new Set(JSON.parse(sh.student_ids).map(String));
  const marks = {};
  for (const [sid, secs] of Object.entries(b.marks || {})) if (allowed.has(sid)) marks[sid] = secs;
  const who = c.get('user').username;
  await saveMarks(c.env, who, sh.class_id, sh.session, sh.day, marks, 'scan');
  const st = [stmt(c.env, "UPDATE sheets SET scanned_at = datetime('now') WHERE id = ?", sh.id)];
  // marks read clearly settle old review items; unclear ones (re)enter Review
  for (const [sid, secs] of Object.entries(marks)) for (const sec of Object.keys(secs))
    st.push(stmt(c.env, 'DELETE FROM reviews WHERE class_id = ? AND session = ? AND day = ? AND student_id = ? AND section = ?', sh.class_id, sh.session, sh.day, int(sid), sec));
  for (const r of (b.reviews || []).slice(0, 200)) {
    if (!allowed.has(String(r.student_id))) continue;
    const crop = typeof r.crop === 'string' && r.crop.startsWith('data:image/') && r.crop.length < 40000 ? r.crop : '';
    st.push(stmt(c.env, `INSERT INTO reviews (class_id, session, day, student_id, section, filled, crop, sheet_id) VALUES (?,?,?,?,?,?,?,?)
      ON CONFLICT(class_id, session, day, student_id, section) DO UPDATE SET filled = excluded.filled, crop = excluded.crop, sheet_id = excluded.sheet_id, created_at = datetime('now')`,
      sh.class_id, sh.session, sh.day, int(r.student_id), str(r.section, 40), str(r.filled, 10), crop, sh.id));
  }
  for (let i = 0; i < st.length; i += 50) await batch(c.env, st.slice(i, i + 50));
  await log(c.env, who, 'scan', `sheet ${sh.id}`);
  return c.json({ ok: true, class_id: sh.class_id, session: sh.session, day: sh.day });
});
api.get('/reviews', async c => {
  const sc = await scope(c);
  let rows = await all(c.env, 'SELECT * FROM reviews ORDER BY day DESC, class_id, student_id LIMIT 500');
  if (!sc.all) rows = rows.filter(r => sc.sees(r.class_id));
  return c.json(rows);
});
api.post('/reviews/:id', async c => {
  const sc = await scope(c), { code } = await body(c);
  const r = await get(c.env, 'SELECT * FROM reviews WHERE id = ?', int(c.req.param('id')));
  if (!r) return bad(c, 'Already settled.', 404);
  if (!sc.can(r.class_id, r.session)) return bad(c, 'That is not your grade.', 403);
  if (!validCode(code)) return bad(c, 'Pick Here, Absent or Late.');
  await saveMarks(c.env, c.get('user').username, r.class_id, r.session, r.day, { [r.student_id]: { [r.section]: code } }, 'scan');
  await run(c.env, 'DELETE FROM reviews WHERE id = ?', r.id);
  return c.json({ ok: true });
});

// ---------------------------------------------------------------- backup (admin)
// Erase every talmid (and unclear marks waiting in Review). Optionally also all attendance and printed-sheet records.
api.post('/students/delete-all', onlyAdmin, async c => {
  const b = await body(c);
  if (b.confirm !== 'DELETE') return bad(c, 'Type DELETE to confirm.');
  const n = (await get(c.env, 'SELECT COUNT(*) AS n FROM students')).n;
  const st = [stmt(c.env, 'DELETE FROM reviews'), stmt(c.env, 'DELETE FROM students')];
  if (b.attendance) st.push(stmt(c.env, 'DELETE FROM attendance'), stmt(c.env, 'DELETE FROM sheets'));
  await batch(c.env, st);
  await log(c.env, c.get('user').username, 'deleted all talmidim', `${n} talmidim${b.attendance ? ' and all attendance' : ''}`);
  return c.json({ deleted: n });
});
api.get('/backup', onlyAdmin, async c => {
  const out = { made: new Date().toISOString() };
  for (const t of ['settings', 'teachers', 'classes', 'students', 'attendance', 'sheets']) out[t] = await all(c.env, `SELECT * FROM ${t}`);
  out.settings = out.settings.filter(r => r.key !== 'jwt_secret');
  out.users = (await all(c.env, 'SELECT * FROM users')).map(publicUser);
  return new Response(JSON.stringify(out), { headers: { 'Content-Type': 'application/json', 'Content-Disposition': `attachment; filename="attendance-backup-${out.made.slice(0, 10)}.json"` } });
});
api.get('/log', onlyAdmin, async c => c.json(await all(c.env, 'SELECT * FROM log ORDER BY id DESC LIMIT 300')));

api.onError((err, c) => { console.error(err); return c.json({ error: err.message || 'Server error' }, 500); });
api.notFound(c => bad(c, 'Not found', 404));

app.route('/api', api);
app.all('*', c => c.env.ASSETS.fetch(c.req.raw));

export default { fetch: app.fetch };
