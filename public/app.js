// Attendance web app (runs in the browser; talks to /api on the Cloudflare Worker).
{
// ================================================================ basics
const $ = s => document.querySelector(s);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const CODES = ['H', 'A', 'L'], LBL = { H: 'Here', A: 'Absent', L: 'Late' }, SESS = { AM: 'Morning', PM: 'Afternoon' };
const iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const parse = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d, 12); };
const addDays = (s, n) => { const d = parse(s); d.setDate(d.getDate() + n); return iso(d); };
const todayIso = () => iso(new Date());
const fmt = (s, o) => parse(s).toLocaleDateString('en-US', o === 'long' ? { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' } : o === 'md' ? { month: 'numeric', day: 'numeric' } : { weekday: 'short', month: 'numeric', day: 'numeric' });
const monthName = m => parse(m + '-01').toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
function toast(msg, err) { const t = $('#toast'); t.textContent = msg; t.className = 'toast' + (err ? ' err' : ''); t.hidden = false; clearTimeout(toast.h); toast.h = setTimeout(() => t.hidden = true, err ? 5000 : 2800); }

async function api(path, opts = {}) {
  const r = await fetch('/api' + path, { method: opts.body ? 'POST' : (opts.method || 'GET'), headers: opts.body ? { 'Content-Type': 'application/json' } : {}, body: opts.body ? JSON.stringify(opts.body) : undefined, credentials: 'same-origin' });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401 && path !== '/login') { D = null; showLogin(); throw new Error(j.error || 'Please sign in'); }
  if (r.status === 403 && j.must_change_password) { showPassword(true); throw new Error(j.error); }
  if (!r.ok) throw new Error(j.error || (r.status >= 500 ? `The server had a problem (${r.status}). Wait a few seconds and try again.` : `Something went wrong (${r.status})`));
  return j;
}

// ================================================================ state
let D = null;                       // data from /api/boot
const ATT = new Map();              // "classId|AM|2026-12-20" -> marks {sid: {section: code}}
const META = new Map();             // same key -> {source, updated_by, updated_at}
const loaded = new Set();           // which month ranges were fetched
let S = { view: 'today', day: todayIso() };
const ui = JSON.parse(sessionStorage.getItem('att-ui') || '{}');
const keep = () => { try { sessionStorage.setItem('att-ui', JSON.stringify(ui)); } catch (e) {} };

const me = () => D.me;
const isStaff = () => ['admin', 'office'].includes(me().role);
const isAdmin = () => me().role === 'admin';
const oversees = () => isStaff() || me().role === 'principal';   // office, admin or a principal (over their grades)
const T = id => D.teachers.find(t => t.id === id);
const tn = t => (t ? `${t.title ? t.title + ' ' : ''}${t.first} ${t.last}` : 'No rebbe');
const C = id => D.classes.find(c => c.id === id);
const ST = id => D.students.find(s => s.id === id);
const nm = s => `${s.first} ${s.last}`;
const activeClasses = () => D.classes.filter(c => c.active);
const roster = cid => D.students.filter(s => s.class_id === cid).sort((a, b) => a.last.localeCompare(b.last) || a.first.localeCompare(b.first));
const secsOf = sess => (sess === 'AM' ? D.settings.am_sections : D.settings.pm_sections);
const teacherOf = (c, sess) => (sess === 'AM' ? c.am_teacher_id : c.pm_teacher_id);
// "class sessions": one per class and AM/PM
const allSessions = () => activeClasses().flatMap(c => ['AM', 'PM'].map(s => ({ c, s, key: `${c.id}|${s}`, t: teacherOf(c, s) })));
// grade order (activeClasses comes sorted by grade), morning before afternoon
const gradeOrder = (a, b) => D.classes.indexOf(a.c) - D.classes.indexOf(b.c) || a.s.localeCompare(b.s);
const mySessions = () => (oversees() ? allSessions() : allSessions().filter(x => x.t === me().teacher_id));
const canEdit = (cid, sess) => oversees() || teacherOf(C(cid) || {}, sess) === me().teacher_id;
const medAlert = s => s.allergies || s.meds || s.conditions;
const pill = (code, txt) => `<span class="pill p-${code || 'none'}">${esc(txt ?? code ?? '—')}</span>`;
const isSchoolDay = d => D.settings.school_days.includes(parse(d).getDay());
function schoolDays(a, b) { const out = []; for (let d = a; d <= b; d = addDays(d, 1)) if (isSchoolDay(d)) out.push(d); return out; }
function lastSchoolDay(d) { for (let i = 0; i < 10; i++) { if (isSchoolDay(d)) return d; d = addDays(d, -1); } return d; }
const prevDay = d => lastSchoolDay(addDays(d, -1));
const marksOf = (cid, sess, day) => ATT.get(`${cid}|${sess}|${day}`);
// A saved mark is H, A, L, or "L:<when he came in>" (e.g. "L:After Borchu"). mark() gives just the letter; full() the whole thing.
const full = (sid, cid, sess, day, sec) => marksOf(cid, sess, day)?.[sid]?.[sec];
const mark = (sid, cid, sess, day, sec) => full(sid, cid, sess, day, sec)?.[0];
const when = v => (v && v.length > 2 ? v.slice(2) : '');                 // "After Borchu"
const lateWord = v => (when(v) ? `late, ${when(v)}` : 'late');
// the choices for one section: H, A and its late choices from Settings (or one plain L)
const choicesOf = sec => ['H', 'A', ...(((D.settings.late_options || {})[sec] || []).length ? D.settings.late_options[sec].map(l => 'L:' + l) : ['L'])];
const chip = c => (c.startsWith('L:') ? c.slice(2) : c);
const taken = (cid, sess, day) => { const m = marksOf(cid, sess, day); return !!m && Object.keys(m).length > 0; };

async function loadRange(a, b) {
  // fetch whole months so moving around is quick
  const months = []; for (let d = a.slice(0, 7) + '-01'; d <= b; d = iso(new Date(parse(d).getFullYear(), parse(d).getMonth() + 1, 1))) months.push(d.slice(0, 7));
  const need = months.filter(m => !loaded.has(m));
  if (!need.length) return;
  const start = need[0] + '-01', last = need[need.length - 1], end = iso(new Date(parse(last + '-01').getFullYear(), parse(last + '-01').getMonth() + 1, 0));
  const rows = await api(`/attendance?start=${start}&end=${end}`);
  for (const r of rows) { const k = `${r.class_id}|${r.session}|${r.day}`; ATT.set(k, r.marks); META.set(k, r); }
  need.forEach(m => loaded.add(m));
}
function forget() { ATT.clear(); META.clear(); loaded.clear(); }
async function reboot() { D = await api('/boot'); }

// ================================================================ sign in / password
function showLogin(msg) {
  $('#top').hidden = true;
  $('#app').innerHTML = `<div class="login"><div class="card"><h1>Attendance</h1><p class="sub">Sign in to continue.</p>
  <form id="loginForm"><label for="lu">Username</label><input id="lu" autocomplete="username" autocapitalize="none" required>
  <label for="lp">Password</label><input id="lp" type="password" autocomplete="current-password" required>
  ${msg ? `<div class="alert">${esc(msg)}</div>` : ''}<div class="acts" style="margin-top:16px"><button class="btn" style="width:100%">Sign in</button></div></form>
  <p class="small muted" style="margin-top:14px">Forgot your password? Ask the office to reset it.</p></div></div>`;
  $('#lu').focus();
  fetch('/api/first-run').then(r => r.json()).then(j => {
    if (j.first && $('#loginForm')) $('#loginForm').insertAdjacentHTML('beforebegin', `<div class="notice"><b>First time?</b> Sign in with username <b>admin</b> and password <b>admin123</b>. You'll then choose your own password.</div>`);
  }).catch(() => {});
}
let lastPw = '';   // the password just typed at sign-in, so the "choose your password" screen doesn't ask for it again
function showPassword(forced) {
  $('#top').hidden = !!forced;
  $('#app').innerHTML = `<div class="login"><div class="card"><h1>${forced ? 'Choose your password' : 'Change password'}</h1>
  <p class="sub">${forced ? 'You signed in with a temporary password. Pick your own to continue.' : 'At least 8 characters.'}</p>
  <form id="pwForm"><div ${forced && lastPw ? 'hidden' : ''}><label for="pc">${forced ? 'The password you just signed in with' : 'Current password'}</label><input id="pc" type="password" autocomplete="current-password" required value="${forced ? esc(lastPw) : ''}"></div>
  <label for="pn">New password (8+ characters)</label><input id="pn" type="password" autocomplete="new-password" minlength="8" required>
  <label for="pn2">New password again</label><input id="pn2" type="password" autocomplete="new-password" minlength="8" required>
  <div id="pwErr"></div><div class="acts" style="margin-top:16px"><button class="btn">Save password</button>${forced ? '<button class="btn sec" type="button" data-act="logout">Sign out</button>' : '<button class="btn sec" type="button" data-go="today">Cancel</button>'}</div></form></div></div>`;
  (forced && lastPw ? $('#pn') : $('#pc')).focus();
}

// ================================================================ navigation
// Two areas: daily attendance, and Setup (office and administrators only) with its own menu.
const DAILY = [['today', 'Today'], ['enter', 'Take attendance'], ['scan', 'Scan'], ['review', 'Review'], ['print', 'Print sheets'], ['reports', 'Reports'], ['students', 'Talmidim'], ['classes', 'My grades', 'notStaff']];
const SETUP = [['setup', 'Overview'], ['classes', 'Grades'], ['rebbeim', 'Rebbeim'], ['logins', 'Logins', 'admin'], ['import', 'Import'], ['settings', 'Settings', 'admin']];
const inSetup = v => isStaff() && SETUP.some(x => x[0] === v);
function allowed(v) {
  if (v === 'printrep' || v === 'password') return true;
  const s = SETUP.find(x => x[0] === v);
  if (s && isStaff()) return s[2] !== 'admin' || isAdmin();
  const d = DAILY.find(x => x[0] === v);
  return !!d && (d[2] !== 'notStaff' || !isStaff());
}
function chrome() {
  $('#top').hidden = false;
  const cur = S.view === 'printrep' ? 'reports' : S.view, setup = inSetup(S.view);
  $('#top').classList.toggle('setup', setup);
  $('.brand').textContent = setup ? '⚙ Setup' : '✓ Attendance';
  $('.brand').dataset.go = setup ? 'setup' : 'today';
  const mb = $('#modeBtn'); mb.hidden = !isStaff();
  mb.textContent = setup ? '← Attendance' : '⚙ Setup'; mb.dataset.go = setup ? 'today' : 'setup';
  $('#nav').innerHTML = (setup ? SETUP.filter(v => allowed(v[0])) : DAILY.filter(v => v[2] !== 'notStaff' || !isStaff())).map(([id, l]) => `<a href="#${id}" ${cur === id ? 'aria-current="page"' : ''}>${id === 'classes' && !isStaff() && oversees() ? 'Grades' : l}${id === 'review' && D.reviews ? `<span class="badge">${D.reviews}</span>` : ''}</a>`).join('');
  $('#meBtn').textContent = me().role === 'rebbe' && T(me().teacher_id) ? tn(T(me().teacher_id)) : me().name;
}
async function go(view, opts = {}) {
  if (!D) return;
  if (!allowed(view)) view = 'today';
  S.view = view;
  if (location.hash.slice(1) !== view) history.replaceState(null, '', '#' + view);
  if (!opts.keepScroll) window.scrollTo(0, 0);
  await render();
}
async function render() {
  chrome();
  try { $('#app').innerHTML = await R[S.view](); labelStacks(); }
  catch (e) { $('#app').innerHTML = `<div class="alert">${esc(e.message)}</div>`; }
}
const refresh = () => render();
// phone layout: stacked tables show each column's name beside its value
function labelStacks(root = document) {
  root.querySelectorAll('table.stack').forEach(t => { const h = [...t.querySelectorAll('thead th')].map(th => th.textContent.trim()); t.querySelectorAll('tbody tr').forEach(tr => [...tr.children].forEach((td, i) => { if (!td.dataset.l && h[i]) td.dataset.l = h[i]; })); });
}

// ================================================================ shared controls
const sel = (id, opts, val, extra = '') => `<select id="${id}" ${extra}>${opts.map(([v, l]) => `<option value="${esc(v)}" ${String(v) === String(val) ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
const sessOpts = list => list.map(x => [x.key, `${x.c.name} · ${SESS[x.s]} · ${tn(T(x.t))}`]);
const dayInput = (id, val) => `<input type="date" id="${id}" value="${val}">`;
function classLine(cid, sess, day) {
  const cls = C(cid);
  if (!day) return 'no earlier school day.';
  if (!taken(cid, sess, day)) return `${sess === 'AM' ? 'morning' : 'afternoon'} attendance not turned in.`;
  const chunks = [];
  for (const sec of secsOf(sess)) {
    const a = [], l = [];
    for (const st of roster(cid)) { const f = full(st.id, cid, sess, day, sec), v = f?.[0]; if (v === 'A') a.push(nm(st)); if (v === 'L') l.push(nm(st) + (when(f) ? ` (${when(f)})` : '')); }
    const parts = []; if (a.length) parts.push(`Absent (${a.length}): ${a.join(', ')}`); if (l.length) parts.push(`Late (${l.length}): ${l.join(', ')}`);
    if (parts.length) chunks.push(`${sec} - ${parts.join('; ')}`);
  }
  return chunks.length ? chunks.join(' / ') : `everyone here (${roster(cid).length})`;
}
function counts(st, sessFilter, days) {   // per section counts for one talmid over days
  const out = {};
  for (const sess of ['AM', 'PM']) {
    if (sessFilter && sess !== sessFilter) continue;
    for (const sec of secsOf(sess)) {
      const c = { H: 0, A: 0, L: 0, dates: [] };
      for (const d of days) {
        // look in every class the talmid could have been in that day (handles moves between classes)
        let v;
        for (const cl of D.classes) { v = mark(st.id, cl.id, sess, d, sec); if (v) break; }
        if (v) { c[v]++; if (v !== 'H') c.dates.push([d, v]); }
      }
      out[sec] = c;
    }
  }
  return out;
}
const pct = t => { const n = t.H + t.A + t.L; return n ? Math.round((t.H + t.L) / n * 100) : null; };
const totalOf = sm => Object.values(sm).reduce((a, c) => ({ H: a.H + c.H, A: a.A + c.A, L: a.L + c.L }), { H: 0, A: 0, L: 0 });
function rangeOf(r) {   // {range: day|week|month|lastmonth|custom, day, month, start, end}; weeks run Sunday..Friday
  if (r.range === 'day') return [r.day, r.day];
  if (r.range === 'week') { const d = parse(r.day || todayIso()); d.setDate(d.getDate() - d.getDay()); const s = iso(d); return [s, addDays(s, 5)]; }
  if (r.range === 'month' || r.range === 'lastmonth') {
    let m = r.month || todayIso().slice(0, 7);
    if (r.range === 'lastmonth') { const d = parse(todayIso().slice(0, 7) + '-01'); d.setDate(0); m = iso(d).slice(0, 7); }
    const d = parse(m + '-01'); return [m + '-01', iso(new Date(d.getFullYear(), d.getMonth() + 1, 0))];
  }
  return r.start <= r.end ? [r.start, r.end] : [r.end, r.start];
}
const rangeText = ([a, b]) => a === b ? fmt(a, 'long') : `${parse(a).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} – ${parse(b).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}`;
function printNow(html, landscape) {
  $('#print').innerHTML = html;
  let st = $('#pageStyle'); if (!st) { st = document.createElement('style'); st.id = 'pageStyle'; document.head.appendChild(st); }
  st.textContent = landscape ? '@page{size:letter landscape;margin:0.4in}' : '@page{size:letter portrait;margin:0.25in}';
  setTimeout(() => window.print(), 50);
}
function photoTag(s, size = 36) { return s.photo ? `<img class="av" src="${esc(s.photo)}" alt="" style="width:${size}px;height:${size}px">` : `<span class="av" style="width:${size}px;height:${size}px;font-size:${size / 2.6}px">${esc((s.first[0] || '') + (s.last[0] || ''))}</span>`; }

// ================================================================ views
const R = {};

R.today = async () => {
  if (!isSchoolDay(S.day) && S.day === todayIso()) S.day = lastSchoolDay(S.day);
  await loadRange(addDays(S.day, -7), S.day);
  const list = mySessions(), day = S.day;
  const absent = [];
  for (const x of list) for (const s of roster(x.c.id)) { const secs = secsOf(x.s).filter(sec => mark(s.id, x.c.id, x.s, day, sec) === 'A'); if (secs.length) absent.push({ s, secs }); }
  const kids = new Set(list.flatMap(x => roster(x.c.id).map(s => s.id))).size;
  const meds = [...new Set(list.flatMap(x => roster(x.c.id)))].filter(medAlert);
  const pd = prevDay(day);
  const ho = list.map(x => x.s === 'PM' ? { x, when: 'This morning', line: classLine(x.c.id, 'AM', day) } : { x, when: `${fmt(pd)} afternoon`, line: classLine(x.c.id, 'PM', pd) });
  if (!activeClasses().length) return `<h1>Welcome</h1><div class="card"><h2>Getting started</h2><ol>
    <li>${isStaff() ? 'Open <a href="#setup">⚙ Setup</a> (top right). <a href="#rebbeim">Add your rebbeim</a> and give each one a login.' : 'Ask the office to add your grades.'}</li>
    <li>${isStaff() ? '<a href="#classes">Add your grades</a> (or bring in a list on <a href="#import">Import</a>) and pick each grade\'s morning and afternoon rebbe.' : ''}</li>
    <li>${isStaff() ? 'Add talmidim on <a href="#students">Talmidim</a> or <a href="#import">Import</a>.' : ''}</li>
    <li>Print sheets, or take attendance on screen.</li></ol></div>`;
  return `<div class="row"><div><h1>${day === todayIso() ? 'Today' : esc(fmt(day))}</h1><p class="sub">${esc(fmt(day, 'long'))}</p></div><div class="f0">${dayInput('dayPick', day)}</div></div>
  <div class="grid g4" style="margin-bottom:16px">
    <div class="card"><div class="muted small">${oversees() ? 'Talmidim' : 'My talmidim'}</div><div class="stat">${kids}</div></div>
    <div class="card"><div class="muted small">Turned in</div><div class="stat">${list.filter(x => taken(x.c.id, x.s, day)).length} / ${list.length}</div></div>
    <div class="card"><div class="muted small">Absent from a section</div><div class="stat" style="color:var(--bad)">${absent.length}</div></div>
    <div class="card"><div class="muted small">Waiting in Review</div><div class="stat">${D.reviews}</div></div>
  </div>
  ${list.length ? `<div class="card"><h2>Before your session, from the previous rebbe</h2><div class="tw"><table class="stack"><thead><tr><th>Grade</th><th>From</th><th>What was marked</th></tr></thead><tbody>
  ${ho.map(r => `<tr><td style="white-space:nowrap"><b>${esc(r.x.c.name)}</b> <span class="small muted">${SESS[r.x.s]}</span></td><td class="small muted">${esc(r.when)}</td><td>${esc(r.line)}</td></tr>`).join('')}</tbody></table></div></div>` : ''}
  <div class="grid g2">
  <div class="card"><h2>Sessions</h2>${list.length ? `<div class="tw"><table class="stack"><thead><tr><th>Grade</th><th>Rebbe</th><th>Status</th><th></th></tr></thead><tbody>
  ${list.map(x => `<tr><td><b>${esc(x.c.name)}</b><div class="small muted">${SESS[x.s]}</div></td><td>${esc(tn(T(x.t)))}</td><td>${taken(x.c.id, x.s, day) ? secsOf(x.s).map(sec => { let a = 0, l = 0; for (const st of roster(x.c.id)) { const v = mark(st.id, x.c.id, x.s, day, sec); if (v === 'A') a++; if (v === 'L') l++; } return `<div class="small">${esc(sec)}: ${a ? pill('A', a + ' absent') : ''}${l ? pill('L', l + ' late') : ''}${!a && !l ? pill('H', 'all here') : ''}</div>`; }).join('') : pill(null, 'Not turned in')}</td>
  <td>${canEdit(x.c.id, x.s) ? `<button class="btn sm sec" data-enter="${x.key}">Enter</button>` : ''}</td></tr>`).join('')}</tbody></table></div>` : '<p class="muted">No grades are assigned to you yet.</p>'}</div>
  <div class="card"><h2>Absent</h2>${absent.length ? `<div class="tw"><table class="stack"><thead><tr><th>Talmid</th><th>Missed</th><th>Parent</th></tr></thead><tbody>
  ${absent.map(a => { const p = a.s.contacts.find(c => c.primary) || a.s.contacts[0]; return `<tr><td><button class="btn link" data-student="${a.s.id}">${esc(nm(a.s))}</button>${medAlert(a.s) ? ' ' + pill('A', 'medical') : ''}<div class="small muted">${esc(C(a.s.class_id)?.name || '')}</div></td><td>${a.secs.map(x => pill('A', x)).join('')}</td><td class="small">${p ? `${esc(p.name)}<br><a href="tel:${esc(p.phone)}">${esc(p.phone)}</a>` : ''}${a.s.home_phone ? `${p ? '<br>' : ''}Home: <a href="tel:${esc(a.s.home_phone)}">${esc(a.s.home_phone)}</a>` : ''}</td></tr>`; }).join('')}</tbody></table></div>` : '<p class="muted">Nobody marked absent.</p>'}</div></div>`;
};

R.enter = async () => {
  const list = mySessions().filter(x => canEdit(x.c.id, x.s));
  if (!list.length) return '<h1>Take attendance</h1><p class="muted">No grades are assigned to you.</p>';
  if (!list.some(x => x.key === ui.enter)) ui.enter = list[0].key;
  const x = list.find(y => y.key === ui.enter), secs = secsOf(x.s), day = S.day;
  await loadRange(day, day);
  const m = marksOf(x.c.id, x.s, day) || {}, meta = META.get(`${x.key}|${day}`);
  return `<h1>Take attendance</h1><p class="sub">H = Here · A = Absent · L = Late.</p>
  <div class="card row"><div><label for="enterSel">Grade</label>${sel('enterSel', sessOpts(list), x.key)}</div><div><label for="dayEnter">Day</label>${dayInput('dayEnter', day)}</div><div class="f0"><button class="btn sec" id="allHere" type="button">Everyone Here</button></div></div>
  ${meta ? `<p class="small muted">Saved ${esc(meta.updated_at)} UTC by ${esc(meta.updated_by)} (${meta.source === 'scan' ? 'scanned sheet' : 'entered on screen'}).</p>` : ''}
  <form class="card" id="enterForm" data-key="${x.key}" data-day="${day}"><div class="tw"><table><thead><tr><th>#</th><th>Talmid</th>${secs.map(s => `<th class="sc">${esc(s)}</th>`).join('')}</tr></thead><tbody>
  ${roster(x.c.id).map((st, i) => `<tr><td class="muted">${i + 1}</td><td style="white-space:nowrap">${esc(st.last)}, ${esc(st.first)}${medAlert(st) ? ' ' + pill('A', 'medical') : ''}</td>
  ${secs.map((sec, j) => `<td class="sc"><div class="seg" role="radiogroup" aria-label="${esc(sec)} for ${esc(nm(st))}">${choicesOf(sec).map(c => `<label><input type="radio" name="m_${st.id}_${j}" value="${esc(c)}" ${m[st.id]?.[sec] === c ? 'checked' : ''}><span class="s-${c[0]}${c.length > 2 ? ' wide' : ''}" title="${esc(c.length > 2 ? 'Late: ' + chip(c) : LBL[c])}">${esc(chip(c))}</span></label>`).join('')}</div></td>`).join('')}</tr>`).join('') || `<tr><td colspan="9" class="muted">No talmidim in this grade yet.</td></tr>`}
  </tbody></table></div><div class="acts" style="justify-content:flex-end;margin-top:12px"><span class="small muted">Rows left empty are not saved.</span><button class="btn" type="submit">Save attendance</button></div></form>`;
};

// ---------------------------------------------------------------- printing sheets
function sheetInfo(sh) {
  const c = C(sh.class_id);
  return { id: sh.id, school: D.settings.school_name, className: c?.name || '', grade: c?.grade, room: c?.room, session: SESS[sh.session], rebbe: tn(T(teacherOf(c || {}, sh.session))), dayLong: fmt(sh.day, 'long'), sections: sh.sections, students: sh.students };
}
const sheetSvgs = sheets => sheets.flatMap(sh => Array.from({ length: SheetLayout.pages(sh.students.length) }, (_, p) => SheetLayout.svgPage(sheetInfo(sh), p))).join('');
R.print = async () => {
  const list = mySessions();
  ui.ps = ui.ps || { who: oversees() ? 'all' : 'mine', day: todayIso(), days: 1, sess: '' };
  const p = ui.ps;
  const tids = [...new Set(list.map(x => x.t).filter(Boolean))];
  if (p.who === 'teacher' && !tids.includes(Number(p.tid))) p.tid = tids[0];
  if (p.who === 'one' && !list.some(x => x.key === p.key)) p.key = list[0]?.key;
  return `<h1>Print sheets</h1><p class="sub">Every grade's sheets at once, one rebbe's, or a single replacement for a lost one. Each sheet has a code, so the scanner knows which grade and day it is.</p>
  <div class="card"><div class="row">
    <div><label for="psWho">Which sheets</label>${sel('psWho', oversees() ? [['all', 'All grades'], ['teacher', "One rebbe's grades"], ['one', 'One sheet (lost or spoiled)']] : [['mine', 'All my grades'], ['one', 'One sheet']], p.who)}</div>
    ${p.who === 'teacher' ? `<div><label for="psT">Rebbe</label>${sel('psT', tids.map(id => [id, tn(T(id))]), p.tid)}</div>` : ''}
    ${p.who === 'one' ? `<div><label for="psKey">Grade</label>${sel('psKey', sessOpts(list), p.key)}</div>` : `<div><label for="psSess">Session</label>${sel('psSess', [['', 'Morning and afternoon'], ['AM', 'Morning only'], ['PM', 'Afternoon only']], p.sess)}</div>`}
    <div><label for="psDay">First day</label>${dayInput('psDay', p.day)}</div>
    <div><label for="psDays">How many school days</label>${sel('psDays', [[1, '1 day'], [2, '2 days'], [3, '3 days'], [5, '5 days'], [6, 'A week (6 days)']], p.days)}</div>
    <div class="f0"><button class="btn" id="psGo" type="button">Make sheets</button></div></div>
    <p class="small muted">Print at 100% (actual size) if you can. Use a pencil or dark pen. Blank = Here.</p></div>
  <div id="psOut"></div>`;
};
function pickSheets() {
  const p = ui.ps, list = mySessions();
  let pick = p.who === 'one' ? list.filter(x => x.key === p.key) : p.who === 'teacher' ? list.filter(x => x.t === Number(p.tid)) : list;
  if (p.who !== 'one' && p.sess) pick = pick.filter(x => x.s === p.sess);
  const days = []; for (let d = p.day; days.length < Number(p.days); d = addDays(d, 1)) if (isSchoolDay(d)) days.push(d);
  pick.sort(gradeOrder);
  return days.flatMap(day => pick.map(x => ({ class_id: x.c.id, session: x.s, day })));
}

// ---------------------------------------------------------------- scanning
R.scan = async () => `<h1>Scan sheets</h1>
  <p class="sub">Upload sheets from the copier/scanner (one PDF with many pages is fine) or take pictures with a phone or iPad. Every talmid on every sheet is read and saved.</p>
  <div class="grid g2"><div class="card">
    <div class="drop" id="drop"><p style="margin:0 0 12px"><b>Drop scanned files here</b><br><span class="small muted">PDF from the scanner, or photos (JPG, PNG, HEIC from iPhone shows as JPG)</span></p>
    <div class="acts" style="justify-content:center"><label class="btn" style="margin:0">Choose files<input type="file" id="scanFiles" accept="image/*,application/pdf,.pdf" multiple hidden></label>
    <label class="btn sec" style="margin:0">Use camera<input type="file" id="scanCam" accept="image/*" capture="environment" hidden></label></div></div>
    <p class="small muted">For a photo: lay the sheet flat on a dark table, all four black corner squares in the picture, no shadows across it.</p></div>
  <div class="card"><h2>Scanning a stack on the copier</h2><ol class="small" style="padding-left:18px;margin:0">
    <li>Put the whole stack in the copier's document feeder (any order, any grade).</li><li>Choose <b>Scan to PDF</b> (or Scan to email / USB / folder), black and white or gray, <b>200–300 dpi</b>.</li>
    <li>Open the PDF here with <b>Choose files</b>. Each page is read on its own.</li></ol>
    <p class="small muted">A website can't run the copier directly, so the copier saves the PDF and you upload it here.</p></div></div>
  <div id="scanOut"></div>`;
const sheetCache = new Map();
async function scanFiles(files) {
  const out = $('#scanOut');
  out.innerHTML = `<div class="card"><h2>Reading…</h2><div id="scanLog"></div></div>`;
  const logEl = $('#scanLog'), results = [];
  const add = html => { logEl.insertAdjacentHTML('beforeend', html); };
  if ([...files].some(f => /pdf/i.test(f.type) || /\.pdf$/i.test(f.name)) && !window.pdfjsLib) await new Promise((ok, no) => { const s = document.createElement('script'); s.src = '/vendor/pdf.min.js'; s.onload = ok; s.onerror = () => no(new Error('Could not load the PDF reader')); document.head.appendChild(s); });
  let pagesDone = 0, saved = 0, toReview = 0, failed = 0;
  for (const f of files) {
    let pages;
    try { pages = await SheetScanner.filePages(f); } catch (e) { add(`<div class="alert">${esc(f.name)}: couldn't open this file (${esc(e.message)}).</div>`); failed++; continue; }
    for (const pg of pages) {
      await new Promise(r => setTimeout(r, 10));
      pagesDone++;
      const loc = SheetScanner.locate(pg.canvas);
      if (loc.error) { failed++; add(`<div class="alert">${esc(pg.label)}: ${esc(loc.error)}</div>`); continue; }
      let sh = sheetCache.get(loc.id);
      try { if (!sh) { sh = await api('/sheets/' + loc.id); sheetCache.set(loc.id, sh); } } catch (e) { failed++; add(`<div class="alert">${esc(pg.label)}: ${esc(e.message)}</div>`); continue; }
      const res = SheetScanner.read(loc, sh);
      const c = C(sh.class_id);
      const label = `${c?.name || 'Class'} · ${SESS[sh.session]} · ${fmt(sh.day)}${SheetLayout.pages(sh.students.length) > 1 ? ` · page ${loc.page + 1}` : ''}`;
      if (!sh.can_save) { failed++; add(`<div class="alert">${esc(label)}: this is not your grade, so it wasn't saved.</div>`); continue; }
      try { await api('/scan', { body: { sheet_id: sh.id, page: loc.page, marks: res.marks, reviews: res.reviews } }); }
      catch (e) { failed++; add(`<div class="alert">${esc(label)}: ${esc(e.message)}</div>`); continue; }
      const ab = [], lt = [];
      for (const r of res.rows) for (const [sec, v] of Object.entries(r.sections)) { if (v === 'A') ab.push(`${nm(r.student)} (${sec})`); if (v[0] === 'L') lt.push(`${nm(r.student)} (${sec}${when(v) ? ', ' + when(v) : ''})`); }
      saved++; toReview += res.reviews.length;
      for (const k of [...loaded]) if (sh.day.startsWith(k)) loaded.delete(k);
      add(`<div class="notice"><b>✓ ${esc(label)}</b> — ${res.rows.length} talmidim read${res.reviews.length ? `, <b>${res.reviews.length} to check in Review</b>` : ''}.
        <div class="small">${ab.length ? 'Absent: ' + esc(ab.join(', ')) : 'Nobody absent.'}${lt.length ? '<br>Late: ' + esc(lt.join(', ')) : ''}</div></div>`);
    }
  }
  D.reviews = (await api('/boot')).reviews; chrome();
  out.querySelector('h2').textContent = `Done: ${saved} of ${pagesDone} page${pagesDone === 1 ? '' : 's'} saved${failed ? `, ${failed} need another try` : ''}`;
  if (toReview) out.querySelector('.card').insertAdjacentHTML('beforeend', `<p><a class="btn" href="#review">Check ${toReview} unclear mark${toReview === 1 ? '' : 's'}</a></p>`);
}

R.review = async () => {
  const items = await api('/reviews');
  if (D.reviews !== items.length) { D.reviews = items.length; chrome(); }
  return `<h1>Review</h1><p class="sub">Bubbles the scanner wasn't sure about: two filled in one section, or a faint mark. Look at the picture and pick the right one.</p>
  ${items.length ? `<div class="card tw"><table class="stack"><thead><tr><th>Talmid</th><th>Grade · section</th><th>What the sheet shows</th><th>Correct mark</th></tr></thead><tbody>
  ${items.map(r => { const st = ST(r.student_id); return `<tr><td><b>${esc(st ? nm(st) : 'Talmid #' + r.student_id)}</b><div class="small muted">${esc(fmt(r.day))}</div></td><td>${esc(C(r.class_id)?.name || '')} · ${SESS[r.session]}<br><b>${esc(r.section)}</b></td>
  <td>${r.crop ? `<img class="crop" src="${esc(r.crop)}" alt="Bubbles for ${esc(r.section)}">` : ''}<div class="small muted">Looks like: ${esc(r.filled || 'faint mark')}</div></td>
  <td>${canEdit(r.class_id, r.session) ? `<div class="seg">${choicesOf(r.section).map(c => `<label><input type="radio" name="rv_${r.id}" value="${esc(c)}" data-review="${r.id}"><span class="s-${c[0]}${c.length > 2 ? ' wide' : ''}" title="${esc(c.length > 2 ? 'Late: ' + chip(c) : LBL[c])}">${esc(chip(c))}</span></label>`).join('')}</div>` : '<span class="small muted">Rebbe or office</span>'}</td></tr>`; }).join('')}
  </tbody></table><p class="small muted">Each choice is saved as soon as you tap it.</p></div>` : '<div class="card muted">Nothing to review.</div>'}`;
};

// ---------------------------------------------------------------- grades (one class per grade)
R.classes = async () => {
  const cls = activeClasses(), old = D.classes.filter(c => !c.active);
  const tOpts = [[0, '— none —'], ...D.teachers.filter(t => t.active).map(t => [t.id, tn(t)])];
  return `<div class="row" style="align-items:center"><div><h1>${oversees() ? 'Grades' : 'My grades'}</h1><p class="sub">${isStaff() ? `${esc(D.settings.year)} · one class per grade, each with a morning and an afternoon rebbe.` : 'Rosters are managed by the office.'}</p></div>
    ${isStaff() && cls.length ? '<div class="f0"><button class="btn sec" data-act="moveUp">New school year…</button></div>' : ''}</div>
  ${isStaff() ? `<form class="card row" id="addClass"><div><label for="ncGrade">Add a grade</label><input id="ncGrade" required placeholder="e.g. 9" style="width:8em"></div><div><label for="ncRoom">Room</label><input id="ncRoom"></div>
  <div><label for="ncAm">Morning rebbe</label>${sel('ncAm', tOpts, 0)}</div><div><label for="ncPm">Afternoon rebbe</label>${sel('ncPm', tOpts, 0)}</div><div class="f0"><button class="btn">Add grade</button></div></form>` : ''}
  ${ui.moveUp ? moveUpForm(cls) : ''}
  <div class="grid g2">${cls.map(c => `<div class="card"><div class="row" style="align-items:center"><div><h2 style="margin:0">${esc(c.name)}</h2><div class="small muted">${c.room ? 'Room ' + esc(c.room) + ' · ' : ''}${roster(c.id).length} talmidim</div></div></div>
  <table><tbody>${['AM', 'PM'].map(s => `<tr><td><b>${SESS[s]}</b><div class="small muted">${esc(secsOf(s).join(', '))}</div></td><td>${isStaff() ? sel(`ct_${c.id}_${s}`, tOpts, teacherOf(c, s) || 0, `data-ct="${c.id}|${s}" aria-label="${SESS[s]} rebbe for ${esc(c.name)}"`) : esc(tn(T(teacherOf(c, s))))}</td></tr>`).join('')}
  ${isStaff() ? `<tr><td>Grade / room</td><td><div class="acts"><input value="${esc(c.grade)}" data-cf="${c.id}|grade" aria-label="Grade" style="width:6em"><input value="${esc(c.room)}" data-cf="${c.id}|room" aria-label="Room" style="width:6em"></div></td></tr>` : ''}</tbody></table>
  <h3>Talmidim</h3><div class="tw"><table><tbody>${roster(c.id).map(st => `<tr><td><button class="btn link" data-student="${st.id}">${esc(st.last)}, ${esc(st.first)}</button>${medAlert(st) ? ' ' + pill('A', 'medical') : ''}</td><td class="small muted">${esc(st.code)}</td>
  <td>${isStaff() ? sel(`mv_${st.id}`, [['', 'Move to…'], ...cls.filter(o => o.id !== c.id).map(o => [o.id, o.name]), ['none', 'No grade']], '', `data-move="${st.id}" aria-label="Move ${esc(nm(st))}"`) : ''}</td></tr>`).join('') || '<tr><td class="muted">No talmidim yet.</td></tr>'}</tbody></table></div>
  ${isStaff() && !roster(c.id).length ? `<button class="btn sm danger" data-archive="${c.id}">Remove this grade</button>` : ''}</div>`).join('')}</div>
  ${old.length && isStaff() ? `<details class="card"><summary>Removed grades (${old.length})</summary><p class="small muted">Kept for reports.</p>${old.map(c => `<div>${esc(c.name)} <span class="small muted">${esc(c.year)}</span></div>`).join('')}</details>` : ''}`;
};
function moveUpForm(cls) {
  const top = cls[cls.length - 1];
  return `<form class="card" id="moveUpForm" style="border-color:var(--brand)"><h2>New school year: everyone moves up a grade</h2>
  <ul class="small" style="padding-left:18px">${cls.slice(0, -1).map((c, i) => `<li>${esc(c.name)} (${roster(c.id).length}) → <b>${esc(cls[i + 1].name)}</b></li>`).join('')}
  <li>${esc(top.name)} (${roster(top.id).length}) → <b>graduate</b> (taken off the list; their past attendance stays in reports)</li></ul>
  <p class="small muted">Each rebbe stays with his grade. ${esc(cls[0].name)} will be empty, ready for the new talmidim (add them or use Import). Download a backup in Settings first.</p>
  <div class="row"><div><label for="muYear">New school year</label><input id="muYear" value="${esc(nextYear(D.settings.year))}"></div>
  <div class="f0 acts"><button class="btn">Move everyone up</button><button class="btn sec" type="button" data-act="moveUp">Cancel</button></div></div></form>`;
}
const nextYear = y => { const m = /^(\d{4})-(\d{4})$/.exec(y || ''); return m ? `${+m[1] + 1}-${+m[2] + 1}` : ''; };

// ---------------------------------------------------------------- talmidim
R.students = async () => {
  const list = D.students.slice().sort((a, b) => a.last.localeCompare(b.last) || a.first.localeCompare(b.first));
  if (ui.student !== 'new' && !list.some(s => s.id === ui.student)) ui.student = list[0]?.id;
  const q = (ui.q || '').toLowerCase();
  const shown = list.filter(s => !q || `${nm(s)} ${s.last}, ${s.first} ${s.code} ${C(s.class_id)?.name || ''}`.toLowerCase().includes(q));
  const st = ui.student === 'new' ? null : ST(ui.student);
  return `<div class="row" style="align-items:center"><div><h1>Talmidim</h1><p class="sub">${list.length} talmidim${oversees() ? '' : ' in your classes'}.</p></div>${oversees() ? '<div class="f0"><button class="btn" data-newstudent="1">Add a talmid</button></div>' : ''}</div>
  <div class="grid" style="grid-template-columns:repeat(auto-fit,minmax(min(100%,270px),1fr))">
  <div class="card list"><input id="q" placeholder="Search name, ID or grade" style="width:100%;margin-bottom:8px" value="${esc(ui.q || '')}" aria-label="Search talmidim">
  ${shown.map(s => `<button class="it" data-student="${s.id}" ${s.id === ui.student ? 'aria-current="true"' : ''}>${photoTag(s)}<span>${esc(s.last)}, ${esc(s.first)}<br><span class="small muted">${esc(C(s.class_id)?.name || 'No grade')} · ${esc(s.code)}</span></span>${medAlert(s) ? '<span class="spacer"></span>' + pill('A', 'medical') : ''}</button>`).join('') || '<p class="muted">No talmidim.</p>'}</div>
  <div class="card" style="grid-column:span 2">${ui.student === 'new' ? studentForm({ first: '', last: '', contacts: [{}, {}], class_id: activeClasses()[0]?.id }) : st ? await studentCard(st) : '<p class="muted">Pick a talmid.</p>'}</div></div>`;
};
async function studentCard(st) {
  if (ui.edit && oversees()) return studentForm(st);
  const tabs = [['info', 'Contacts'], ['medical', 'Medical'], ['att', 'Attendance'], ['card', 'Emergency card']];
  const tab = ui.sTab || 'info';
  let body = '';
  if (tab === 'info') body = `<dl class="kv"><dt>ID</dt><dd>${esc(st.code)}</dd><dt>Grade</dt><dd>${esc(C(st.class_id)?.name || 'No grade')}</dd><dt>Birthday</dt><dd>${esc(st.dob || '—')}</dd><dt>Address</dt><dd>${esc(st.address || '—')}</dd><dt>Home phone</dt><dd>${st.home_phone ? `<a href="tel:${esc(st.home_phone)}">${esc(st.home_phone)}</a>` : '—'}</dd>
    ${st.contacts.map(c => `<dt>${esc(c.rel || 'Contact')}${c.primary ? ' (call first)' : ''}</dt><dd><b>${esc(c.name)}</b><br><a href="tel:${esc(c.phone)}">${esc(c.phone)}</a></dd>`).join('')}${st.notes ? `<dt>Notes</dt><dd>${esc(st.notes)}</dd>` : ''}</dl>`;
  else if (tab === 'medical') body = `${medAlert(st) ? '' : '<p class="muted">No medical alerts on file.</p>'}
    <dl class="kv"><dt>Allergies</dt><dd>${esc(st.allergies || '—')}</dd><dt>Medications</dt><dd>${esc(st.meds || '—')}</dd><dt>Conditions</dt><dd>${esc(st.conditions || '—')}</dd><dt>Doctor</dt><dd>${esc(st.doctor || '—')}</dd><dt>Insurance</dt><dd>${esc(st.insurance || '—')}</dd><dt>Emergency instructions</dt><dd>${esc(st.medical_notes || '—')}</dd></dl>
    <p class="small muted">Rebbeim see medical information only for their own talmidim.</p>`;
  else if (tab === 'att') {
    const end = todayIso(), start = addDays(end, -60);
    await loadRange(start, end);
    const days = schoolDays(start, end), sm = counts(st, null, days), tot = totalOf(sm), n = tot.H + tot.A + tot.L;
    const recent = days.slice().reverse().filter(d => ['AM', 'PM'].some(s => secsOf(s).some(sec => D.classes.some(cl => mark(st.id, cl.id, s, d, sec))))).slice(0, 10);
    body = `<div class="row" style="align-items:center"><div><div class="stat">${pct(tot) ?? '—'}${pct(tot) !== null ? '%' : ''}</div><div class="small muted">attended (Here or Late), last 60 days</div></div>
      <div style="flex:2"><div class="bar" aria-hidden="true"><i style="width:${n ? tot.H / n * 100 : 0}%;background:var(--ok)"></i><i style="width:${n ? tot.L / n * 100 : 0}%;background:var(--warn)"></i><i style="width:${n ? tot.A / n * 100 : 0}%;background:var(--bad)"></i></div><div class="small muted" style="margin-top:4px">${tot.H} here · ${tot.L} late · ${tot.A} absent</div></div></div>
      <h3>By section</h3><div class="tw"><table class="stack"><thead><tr><th>Section</th><th>Here</th><th>Late</th><th>Absent</th></tr></thead><tbody>${Object.entries(sm).map(([sec, c]) => `<tr><td>${esc(sec)}</td><td>${c.H}</td><td>${c.L ? pill('L', c.L) : 0}</td><td>${c.A ? pill('A', c.A) : 0}</td></tr>`).join('')}</tbody></table></div>
      <h3>Recent days</h3>${recent.length ? `<div class="tw"><table><tbody>${recent.map(d => `<tr><td class="small muted" style="white-space:nowrap">${esc(fmt(d))}</td><td>${['AM', 'PM'].flatMap(s => secsOf(s).map(sec => { let v; for (const cl of D.classes) { v = mark(st.id, cl.id, s, d, sec); if (v) break; } return `<span class="small muted">${esc(sec)}</span> ${pill(v, v || '—')}`; })).join(' ')}</td></tr>`).join('')}</tbody></table></div>` : '<p class="muted">Nothing recorded yet.</p>'}`;
  } else body = `<div class="pages">${emergencyCard(st)}</div><div class="acts"><button class="btn" data-printcard="${st.id}">Print emergency card</button></div>`;
  return `<div class="row" style="align-items:center">${photoTag(st, 56)}<div><h2 style="margin:0">${esc(nm(st))}</h2><div class="small muted">ID ${esc(st.code)} · ${esc(C(st.class_id)?.name || 'No grade')}</div></div>${oversees() ? '<div class="f0"><button class="btn sec" data-act="editStudent">Edit</button></div>' : ''}</div>
  ${medAlert(st) ? `<div class="alert">⚠ Medical: ${esc([st.allergies && 'Allergies: ' + st.allergies, st.conditions, st.meds].filter(Boolean).join(' · '))}</div>` : ''}
  <div class="tabs" role="tablist">${tabs.map(([k, l]) => `<button role="tab" data-stab="${k}" aria-selected="${tab === k}">${l}</button>`).join('')}</div>${body}`;
}
function emergencyCard(st) {
  return `<div class="paper ecard"><h4>EMERGENCY CARD</h4><div style="display:flex;gap:12px;align-items:center;margin:8px 0">${st.photo ? `<img src="${esc(st.photo)}" alt="" style="width:64px;height:64px;border-radius:8px;object-fit:cover">` : ''}<div><div style="font-size:18px;font-weight:700">${esc(nm(st))}</div><div class="m" style="margin:0">${esc(C(st.class_id)?.name || '')} · ID ${esc(st.code)}${st.dob ? ' · Born ' + esc(st.dob) : ''}</div></div></div>
  <table><tbody>${[['Allergies', st.allergies, 1], ['Medications', st.meds, 1], ['Conditions', st.conditions, 1], ['Instructions', st.medical_notes, 1], ['Doctor', st.doctor], ['Insurance', st.insurance]].map(([k, v, hot]) => `<tr><td style="width:110px;color:#555">${k}</td><td ${v && hot ? 'class="lo"' : ''}>${esc(v || '—')}</td></tr>`).join('')}
  ${st.contacts.map(c => `<tr><td style="color:#555">${esc(c.rel || 'Contact')}</td><td><b>${esc(c.name)}</b> · ${esc(c.phone)}</td></tr>`).join('')}${st.home_phone ? `<tr><td style="color:#555">Home phone</td><td><b>${esc(st.home_phone)}</b></td></tr>` : ''}<tr><td style="color:#555">Address</td><td>${esc(st.address || '—')}</td></tr></tbody></table><div class="foot"><span>${esc(D.settings.school_name)}</span><span>Printed ${esc(fmt(todayIso()))}</span></div></div>`;
}
function studentForm(st) {
  const f = (id, l, v, ta) => `<div><label for="${id}">${l}</label>${ta ? `<textarea id="${id}">${esc(v)}</textarea>` : `<input id="${id}" value="${esc(v || '')}">`}</div>`;
  const contacts = (st.contacts || []).length ? st.contacts.concat(st.contacts.length < 3 ? [{}] : []) : [{}, {}];
  return `<form id="stuForm" data-id="${st.id || ''}"><h2>${st.id ? 'Edit ' + esc(nm(st)) : 'New talmid'}</h2>
  <div class="row"><div class="f0">${photoTag(st.first ? st : { first: '?', last: '' }, 64)}</div><div><label for="sfPhoto">Picture</label><input type="file" id="sfPhoto" accept="image/*"></div>${st.photo ? '<div class="f0"><label class="in"><input type="checkbox" id="sfNoPhoto"> Remove picture</label></div>' : ''}</div>
  <div class="row">${f('sf_first', 'First name', st.first)}${f('sf_last', 'Last name', st.last)}<div><label for="sf_class">Grade</label>${sel('sf_class', [['', 'No grade'], ...activeClasses().map(c => [c.id, c.name])], st.class_id || '')}</div></div>
  <div class="row">${f('sf_dob', 'Birthday', st.dob)}${f('sf_address', 'Address', st.address)}${f('sf_home', 'Home phone', st.home_phone)}${st.id ? '' : f('sf_code', 'ID (leave empty for automatic)', '')}</div>
  <h3>Parents and contacts</h3>${contacts.map((c, i) => `<div class="row">${f(`sf_cn${i}`, 'Name', c.name)}${f(`sf_cr${i}`, 'Relationship', c.rel || (i === 0 ? 'Mother' : i === 1 ? 'Father' : ''))}${f(`sf_cp${i}`, 'Phone', c.phone)}<div class="f0"><label class="in"><input type="radio" name="sf_primary" value="${i}" ${c.primary || (i === 0 && !contacts.some(x => x.primary)) ? 'checked' : ''}> Call first</label></div></div>`).join('')}
  <h3>Medical</h3><div class="row">${f('sf_allergies', 'Allergies', st.allergies)}${f('sf_meds', 'Medications', st.meds)}</div><div class="row">${f('sf_conditions', 'Conditions', st.conditions)}${f('sf_doctor', 'Doctor and phone', st.doctor)}${f('sf_insurance', 'Insurance', st.insurance)}</div>${f('sf_mnotes', 'Emergency instructions', st.medical_notes, 1)}${f('sf_notes', 'Other notes', st.notes, 1)}
  <div class="acts" style="margin-top:14px"><button class="btn">Save</button><button class="btn sec" type="button" data-act="cancelStudent">Cancel</button><span class="spacer"></span>${st.id ? `<button class="btn danger" type="button" data-removestudent="${st.id}">Remove talmid</button>` : ''}</div></form>`;
}
async function shrinkPhoto(file) {
  const img = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const s = Math.min(img.width, img.height), c = document.createElement('canvas'); c.width = c.height = 240;
  c.getContext('2d').drawImage(img, (img.width - s) / 2, (img.height - s) / 2, s, s, 0, 0, 240, 240);
  return c.toDataURL('image/jpeg', 0.8);
}

// ---------------------------------------------------------------- rebbeim and logins
R.rebbeim = async () => {
  const e = ui.tEdit ? (ui.tEdit === 'new' ? { id: 0, first: '', last: '', title: 'Rabbi', phone: '', email: '', texts: 1 } : T(ui.tEdit)) : null;
  const f = (id, l, v, ph = '') => `<div><label for="${id}">${l}</label><input id="${id}" value="${esc(v || '')}" placeholder="${ph}"></div>`;
  const loginOf = t => D.users.find(u => u.teacher_id === t.id && u.role === 'rebbe');
  return `<div class="row" style="align-items:center"><div><h1>Rebbeim</h1><p class="sub">Add each rebbe, tick the grades he teaches in the morning or afternoon, and give him a login. He sees only his own classes.</p></div><div class="f0"><button class="btn" data-tedit="new">Add a rebbe</button></div></div>
  ${secretBox()}
  ${e ? `<form class="card" id="tForm" data-id="${e.id}"><h2>${e.id ? 'Edit ' + esc(tn(e)) : 'New rebbe'}</h2>
    <div class="row"><div class="f0" style="width:7em"><label for="tf_title">Title</label><input id="tf_title" value="${esc(e.title)}"></div>${f('tf_first', 'First name', e.first)}${f('tf_last', 'Last name', e.last)}</div>
    <div class="row">${f('tf_phone', 'Cell phone', e.phone, '(555) 123-4567')}${f('tf_email', 'Email', e.email)}</div>
    <h3>Grades</h3>${activeClasses().length ? activeClasses().map(c => ['AM', 'PM'].map(s => { const t = teacherOf(c, s); return `<label class="in"><input type="checkbox" data-assign="${s.toLowerCase()}|${c.id}" ${e.id && t === e.id ? 'checked' : ''}> ${esc(c.name)} ${SESS[s].toLowerCase()}${t && t !== e.id ? ` <span class="small muted">(now ${esc(T(t)?.last || '')})</span>` : ''}</label>`; }).join('')).join('') : '<p class="small muted">Add grades first, then come back to tick them.</p>'}
    ${e.id ? '' : `<label class="in" style="margin-top:10px"><input type="checkbox" id="tf_login" checked> Make a login for him</label>`}
    <div class="acts" style="margin-top:12px"><button class="btn">Save</button><button class="btn sec" type="button" data-tedit="">Cancel</button>${e.id ? `<span class="spacer"></span><button class="btn danger" type="button" data-tactive="${e.id}|${e.active ? 0 : 1}">${e.active ? 'Mark as no longer teaching' : 'Teaching again'}</button>` : ''}</div></form>` : ''}
  <div class="card tw"><table class="stack"><thead><tr><th>Rebbe</th><th>Phone</th><th>Morning</th><th>Afternoon</th><th>Login</th><th></th></tr></thead><tbody>
  ${D.teachers.filter(t => t.active || ui.showOld).map(t => { const u = loginOf(t); return `<tr><td><b>${esc(tn(t))}</b>${t.active ? '' : ' <span class="small muted">(not teaching)</span>'}<div class="small muted">${esc(t.email || '')}</div></td><td>${esc(t.phone || '')}</td>
  <td>${activeClasses().filter(c => c.am_teacher_id === t.id).map(c => esc(c.name)).join(', ') || '<span class="muted">—</span>'}</td><td>${activeClasses().filter(c => c.pm_teacher_id === t.id).map(c => esc(c.name)).join(', ') || '<span class="muted">—</span>'}</td>
  <td>${u ? `${esc(u.username)}${u.active ? '' : ' <span class="small muted">(off)</span>'}` : isAdmin() ? `<button class="btn sm sec" data-mklogin="${t.id}">Make login</button>` : '<span class="muted">—</span>'}</td>
  <td><button class="btn sm sec" data-tedit="${t.id}">Edit</button></td></tr>`; }).join('') || '<tr><td colspan="6" class="muted">No rebbeim yet. Press "Add a rebbe".</td></tr>'}</tbody></table>
  ${D.teachers.some(t => !t.active) ? `<label class="in"><input type="checkbox" id="showOld" ${ui.showOld ? 'checked' : ''}> Show rebbeim no longer teaching</label>` : ''}</div>
`;
};
const secretBox = () => (ui.secret ? `<div class="notice"><b>Login for ${esc(ui.secret.who)}</b><br>Username: <span class="secret">${esc(ui.secret.username)}</span> &nbsp; Temporary password: <span class="secret">${esc(ui.secret.temp_password)}</span><br><span class="small">Give these to them. They'll choose their own password the first time they sign in. This password is shown only once.</span> <button class="btn sm sec" data-act="hideSecret">Done</button></div>` : '');
R.logins = async () => `<h1>Logins</h1><p class="sub">Everyone who can sign in. Rebbeim's logins are made on the Rebbeim page.</p>${secretBox()}${logins()}`;
// Setup start page: everything that is set up once a year or now and then
R.setup = async () => {
  const cls = activeClasses(), reb = D.teachers.filter(t => t.active), kids = D.students.length;
  const noLogin = reb.filter(t => !D.users.some(u => u.teacher_id === t.id && u.role === 'rebbe')).length;
  const noRebbe = cls.filter(c => !c.am_teacher_id || !c.pm_teacher_id).length;
  const tiles = [
    ['classes', 'Grades', cls.length ? `${cls.map(c => c.name.replace(' Grade', '')).join(', ')}${noRebbe ? ` · <b>${noRebbe} missing a rebbe</b>` : ''}` : 'Add your grades', 'Morning and afternoon rebbe for each grade, moving talmidim, new school year'],
    ['rebbeim', 'Rebbeim', `${reb.length} rebbeim${isAdmin() && noLogin ? ` · <b>${noLogin} without a login</b>` : ''}`, 'Names, phones, which grades they teach'],
    isAdmin() && ['logins', 'Logins', (n => `${n} ${n === 1 ? 'person' : 'people'} can sign in`)(D.users.filter(u => u.active).length), 'Principals, office, administrators, new temporary passwords'],
    ['import', 'Import', `${kids} talmidim now`, 'Bring in a talmidim list from Excel or CSV'],
    isAdmin() && ['settings', 'Settings', esc(D.settings.year), 'Sections, late choices, school days, backup, delete'],
  ].filter(Boolean);
  return `<h1>Setup</h1><p class="sub">Things you set up once a year or now and then. Daily attendance is under <a href="#today">Attendance</a>.</p>
  <div class="grid tiles">${tiles.map(([id, t, now, what]) => `<a class="card tile" href="#${id}"><h2>${t}</h2><div>${now}</div><div class="small muted">${what}</div></a>`).join('')}</div>
  ${!cls.length || !reb.length ? `<div class="card"><h2>Getting started</h2><ol><li><a href="#rebbeim">Add your rebbeim</a> and give each one a login.</li><li><a href="#classes">Add your grades</a> and pick each grade's morning and afternoon rebbe.</li><li>Add talmidim on <a href="#import">Import</a> or Talmidim.</li><li>Go back to Attendance and print sheets.</li></ol></div>` : ''}`;
};
const gradesText = ids => !ids || !ids.length ? 'Whole school' : ids.map(id => C(id)?.name || '?').join(', ');
function gradePicker(prefix, chosen) {
  return `<label class="small" style="margin-top:6px">Which grades (none ticked = the whole school)</label><div>${activeClasses().map(c => `<label class="in"><input type="checkbox" class="${prefix}G" value="${c.id}" ${chosen.includes(c.id) ? 'checked' : ''}> ${esc(c.name)}</label>`).join('') || '<span class="small muted">No grades yet.</span>'}</div>`;
}
function logins() {
  const nu = ui.newUser;
  return `<div class="card"><div class="row" style="align-items:center"><div><h2 style="margin:0">All logins</h2><p class="small muted">Administrators can do everything. Office logins see everything but can't change logins or settings. Principals see everything in their grades (or the whole school), take or fix attendance and edit talmidim there.</p></div><div class="f0"><button class="btn sec" data-act="newUser">Add principal, office or admin login</button></div></div>
  ${nu ? `<form class="row" id="userForm" style="margin-bottom:12px"><div><label for="uf_name">Name</label><input id="uf_name" required></div><div><label for="uf_user">Username</label><input id="uf_user" required autocapitalize="none"></div><div><label for="uf_role">Kind</label>${sel('uf_role', [['principal', 'Principal'], ['office', 'Office'], ['admin', 'Administrator']], ui.ufRole || 'principal')}</div><div class="f0"><button class="btn">Create</button></div>
  ${(ui.ufRole || 'principal') === 'principal' ? `<div style="flex-basis:100%">${gradePicker('uf', [])}</div>` : ''}</form>` : ''}
  <div class="tw"><table class="stack"><thead><tr><th>Name</th><th>Username</th><th>Kind</th><th>Last sign-in</th><th></th></tr></thead><tbody>
  ${D.users.map(u => `<tr><td>${esc(u.name)}${u.active ? '' : ' <span class="small muted">(turned off)</span>'}</td><td>${esc(u.username)}</td><td>${{ rebbe: 'Rebbe', office: 'Office', principal: 'Principal', admin: 'Administrator' }[u.role]}${u.role === 'principal' ? `<div class="small muted">${esc(gradesText(u.grades))}</div>${ui.userEdit === u.id ? `<form id="ugForm" data-id="${u.id}">${gradePicker('ug', u.grades)}<div class="acts"><button class="btn sm">Save grades</button><button class="btn sm sec" type="button" data-ugedit="">Cancel</button></div></form>` : `<button class="btn link small" data-ugedit="${u.id}">Change grades</button>`}` : ''}</td><td class="small">${esc(u.last_login || 'never')}${u.must_change_password ? '<br><span class="muted">hasn\'t chosen a password yet</span>' : ''}</td>
  <td><div class="acts"><button class="btn sm sec" data-reset="${u.id}">New temporary password</button>${u.id !== me().id ? `<button class="btn sm danger" data-uactive="${u.id}|${u.active ? 0 : 1}">${u.active ? 'Turn off' : 'Turn on'}</button>` : ''}</div></td></tr>`).join('')}</tbody></table></div></div>`;
}

// ---------------------------------------------------------------- reports
R.reports = async () => {
  const cls = activeClasses().concat(isStaff() ? D.classes.filter(c => !c.active) : []);
  ui.rep = ui.rep || { range: 'month', month: todayIso().slice(0, 7), start: addDays(todayIso(), -14), end: todayIso(), sess: '' };
  const r = ui.rep;
  if (!cls.some(c => c.id === r.c)) r.c = cls[0]?.id;
  const c = C(r.c);
  if (!c) return '<h1>Reports</h1><p class="muted">No grades yet.</p>';
  const rg = rangeOf(r), days = schoolDays(rg[0], rg[1] > todayIso() ? todayIso() : rg[1]);
  await loadRange(rg[0], rg[1]);
  const rows = roster(c.id).map(st => { const sm = counts(st, r.sess, days); return { st, sm, tot: totalOf(sm) }; });
  const tt = rows.reduce((a, x) => ({ H: a.H + x.tot.H, A: a.A + x.tot.A, L: a.L + x.tot.L }), { H: 0, A: 0, L: 0 });
  const secList = (r.sess ? [r.sess] : ['AM', 'PM']).flatMap(s => secsOf(s).map(sec => [s, sec]));
  const cellFor = (st, d) => { const off = []; let any = false; for (const [s, sec] of secList) { const f = full(st.id, c.id, s, d, sec), v = f?.[0]; if (v) any = true; if (v && v !== 'H') off.push([v, sec, f]); } return !any ? '<span class="muted">·</span>' : off.length ? off.map(([v, sec, f]) => `<span class="pill p-${v}" title="${esc(sec)}: ${LBL[v]}${when(f) ? ' (' + esc(when(f)) + ')' : ''}">${v}</span>`).join('') : '<span style="color:var(--ok)" title="Here all day">✓</span>'; };
  return `<div class="row" style="align-items:center"><div><h1>Reports</h1></div><div class="f0 acts"><a class="btn" href="#printrep">Print reports</a><button class="btn sec" data-act="csv">Download spreadsheet</button></div></div>
  <div class="card row"><div><label for="repC">Grade</label>${sel('repC', cls.map(x => [x.id, `${x.name}${x.active ? '' : ' (' + x.year + ')'}`]), c.id)}</div>
  <div><label for="repSess">Session</label>${sel('repSess', [['', 'Morning and afternoon'], ['AM', 'Morning'], ['PM', 'Afternoon']], r.sess)}</div>
  <div><label for="repR">Dates</label>${sel('repR', [['week', 'This week'], ['month', 'A month'], ['lastmonth', 'Last month'], ['custom', 'Custom dates']], r.range)}</div>
  ${r.range === 'month' ? `<div><label for="repM">Month</label><input type="month" id="repM" value="${r.month}"></div>` : ''}
  ${r.range === 'custom' ? `<div><label for="repS">From</label>${dayInput('repS', r.start)}</div><div><label for="repE">To</label>${dayInput('repE', r.end)}</div>` : ''}</div>
  <p class="muted" style="margin-top:-6px">${esc(rangeText(rg))} · ${days.length} school day${days.length === 1 ? '' : 's'} so far</p>
  <div class="grid g4" style="margin-bottom:16px"><div class="card"><div class="muted small">Attendance</div><div class="stat">${pct(tt) ?? '—'}${pct(tt) !== null ? '%' : ''}</div></div><div class="card"><div class="muted small">Absences</div><div class="stat" style="color:var(--bad)">${tt.A}</div></div><div class="card"><div class="muted small">Lates</div><div class="stat" style="color:var(--warn)">${tt.L}</div></div><div class="card"><div class="muted small">Below 90%</div><div class="stat">${rows.filter(x => (pct(x.tot) ?? 100) < 90).length}</div></div></div>
  <div class="card"><h2>${esc(c.name)} by day</h2><div class="tw"><table><thead><tr><th>Talmid</th><th>Abs</th><th>Late</th><th>%</th>${days.map(d => `<th class="cell" title="${esc(fmt(d, 'long'))}">${fmt(d).slice(0, 2)}<br>${esc(fmt(d, 'md'))}</th>`).join('')}</tr></thead><tbody>
  ${rows.map(x => `<tr><td style="white-space:nowrap"><button class="btn link" data-student="${x.st.id}" data-tab="att">${esc(x.st.last)}, ${esc(x.st.first)}</button></td><td>${x.tot.A}</td><td>${x.tot.L}</td><td style="${(pct(x.tot) ?? 100) < 90 ? 'color:var(--bad);font-weight:700' : ''}">${pct(x.tot) ?? '—'}</td>${days.map(d => `<td class="cell">${cellFor(x.st, d)}</td>`).join('')}</tr>`).join('') || '<tr><td class="muted">No talmidim.</td></tr>'}</tbody></table></div>
  <p class="small muted">✓ = here for every section · hover a letter to see the section · % = Here or Late out of all sections recorded · red = below 90%.</p></div>`;
};
function reportCsv() {
  const r = ui.rep, c = C(r.c), rg = rangeOf(r), days = schoolDays(rg[0], rg[1] > todayIso() ? todayIso() : rg[1]);
  const secList = (r.sess ? [r.sess] : ['AM', 'PM']).flatMap(s => secsOf(s).map(sec => [s, sec]));
  const q = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lines = [['ID', 'Last', 'First', 'Absent', 'Late', 'Attended %', ...days.flatMap(d => secList.map(([, sec]) => `${d} ${sec}`))].map(q).join(',')];
  for (const st of roster(c.id)) { const tot = totalOf(counts(st, r.sess, days)); lines.push([st.code, st.last, st.first, tot.A, tot.L, pct(tot) ?? '', ...days.flatMap(d => secList.map(([s, sec]) => (full(st.id, c.id, s, d, sec) || '').replace(/^L:(.*)$/, 'L ($1)')))].map(q).join(',')); }
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([lines.join('\r\n')], { type: 'text/csv' })); a.download = `${c.name} ${rg[0]} to ${rg[1]}.csv`; a.click();
}

R.printrep = async () => {
  ui.pr = ui.pr || { tids: [], sess: '', range: 'day', day: todayIso(), month: todayIso().slice(0, 7), start: addDays(todayIso(), -14), end: todayIso(), kind: 'daily' };
  const p = ui.pr, tids = [...new Set(mySessions().map(x => x.t).filter(Boolean))];
  return `<div class="row" style="align-items:center"><div><h1>Print reports</h1><p class="sub">Daily reports for all rebbeim or the ones you pick, or a weekly, monthly or custom summary.</p></div><div class="f0"><a class="btn sec" href="#reports">Back to reports</a></div></div>
  <form class="card" id="prForm"><h2>Which rebbeim</h2>
  ${oversees() ? `<label class="in"><input type="checkbox" id="prAll" ${p.tids.length ? '' : 'checked'}> <b>All rebbeim</b></label><div>${tids.map(id => `<label class="in"><input type="checkbox" class="prT" value="${id}" ${p.tids.includes(id) ? 'checked' : ''}> ${esc(tn(T(id)))}</label>`).join('')}</div>` : `<p>${esc(tn(T(me().teacher_id)))}</p>`}
  <div class="row"><div><label for="prSess">Session</label>${sel('prSess', [['', 'Morning and afternoon'], ['AM', 'Morning only'], ['PM', 'Afternoon only']], p.sess)}</div>
  <div><label for="prR">Dates</label>${sel('prR', [['day', 'One day'], ['week', 'Week (Sunday–Friday)'], ['month', 'Month'], ['custom', 'Custom dates']], p.range)}</div>
  ${p.range === 'day' || p.range === 'week' ? `<div><label for="prD">${p.range === 'week' ? 'Any day in the week' : 'Day'}</label>${dayInput('prD', p.day)}</div>` : ''}
  ${p.range === 'month' ? `<div><label for="prM">Month</label><input type="month" id="prM" value="${p.month}"></div>` : ''}
  ${p.range === 'custom' ? `<div><label for="prS">From</label>${dayInput('prS', p.start)}</div><div><label for="prE">To</label>${dayInput('prE', p.end)}</div>` : ''}</div>
  <h2 style="margin-top:16px">What to print</h2>${[['daily', 'Daily reports: one page per grade for each school day'], ['summary', 'Summary: one page per grade for the whole range'], ['both', 'Both']].map(([v, l]) => `<label class="in"><input type="radio" name="prK" value="${v}" ${p.kind === v ? 'checked' : ''}> ${l}</label>`).join('')}
  <div class="acts" style="margin-top:14px"><button class="btn">Show report</button></div></form><div id="prOut"></div>`;
};
async function buildReport() {
  const p = ui.pr, rg = rangeOf(p), days = schoolDays(rg[0], rg[1] > todayIso() ? todayIso() : rg[1]);
  await loadRange(rg[0], rg[1]);
  const pick = mySessions().filter(x => (oversees() ? (!p.tids.length || p.tids.includes(x.t)) : x.t) && (!p.sess || x.s === p.sess))
    .sort(gradeOrder);
  const pages = [];
  const head = (x, when) => `<h4>${esc(x.c.name)} — ${esc(when)}</h4><div class="m">${SESS[x.s]} session · ${esc(tn(T(x.t)))}${x.c.room ? ' · Room ' + esc(x.c.room) : ''}</div>`;
  for (const x of pick) {
    const secs = secsOf(x.s), ros = roster(x.c.id);
    if (p.kind !== 'daily') {
      const td = days.filter(d => taken(x.c.id, x.s, d));
      pages.push(`<div class="paper">${head(x, rangeText(rg))}<div class="m">${td.length} of ${days.length} school days recorded</div><table><thead><tr><th>Talmid</th>${secs.map(s => `<th style="text-align:center;border-left:1px solid #ddd" colspan="2">${esc(s)}<br><span style="font-weight:400">Absent · Late</span></th>`).join('')}<th>Attended</th><th>Dates absent / late</th></tr></thead><tbody>
      ${ros.map(st => { const by = {}; let H = 0, A = 0, Lt = 0; const per = secs.map(sec => { let a = 0, l = 0; for (const d of td) { const f = full(st.id, x.c.id, x.s, d, sec), v = f?.[0]; if (v === 'H') H++; if (v === 'A') { A++; a++; (by[d] = by[d] || []).push(['A', sec]); } if (v === 'L') { Lt++; l++; (by[d] = by[d] || []).push(['L', sec, f]); } } return [a, l]; });
        const pc = pct({ H, A, L: Lt });
        const notes = Object.keys(by).sort().map(d => `<b>${esc(fmt(d, 'md'))}</b> ` + (secs.length > 1 && by[d].length === secs.length && by[d].every(y => y[0] === 'A') ? 'absent all day' : by[d].map(([v, sec, f]) => v === 'A' ? `absent ${esc(sec)}` : `late ${esc(sec)}${when(f) ? ' (' + esc(when(f)) + ')' : ''}`).join(', '))).join('; ');
        return `<tr><td style="white-space:nowrap">${esc(st.last)}, ${esc(st.first)}</td>${per.map(([a, l]) => `<td style="text-align:center;border-left:1px solid #ddd">${a || ''}</td><td style="text-align:center">${l || ''}</td>`).join('')}<td class="${pc !== null && pc < 90 ? 'lo' : ''}">${pc ?? '—'}${pc !== null ? '%' : ''}</td><td style="font-size:11px">${notes}</td></tr>`; }).join('')}
      </tbody></table>${days.length > td.length ? `<div class="m" style="margin-top:8px">Not turned in: ${days.filter(d => !td.includes(d)).map(d => esc(fmt(d))).join(', ')}</div>` : ''}<div class="foot"><span>${esc(D.settings.school_name)} · attendance report · ${esc(rangeText(rg))}</span><span>Attended = Here or Late · red = below 90%</span></div></div>`);
    }
    if (p.kind !== 'summary') for (const d of days) {
      if (!taken(x.c.id, x.s, d)) { pages.push(`<div class="paper">${head(x, fmt(d, 'long'))}<p><b>Attendance was not turned in for this session.</b></p></div>`); continue; }
      const cnt = Object.fromEntries(secs.map(s => [s, { H: 0, A: 0, L: 0 }]));
      pages.push(`<div class="paper">${head(x, fmt(d, 'long'))}<table><thead><tr><th>#</th><th>Talmid</th><th>ID</th>${secs.map(s => `<th>${esc(s)}</th>`).join('')}</tr></thead><tbody>
      ${ros.map((st, i) => `<tr><td>${i + 1}</td><td>${esc(st.last)}, ${esc(st.first)}</td><td>${esc(st.code)}</td>${secs.map(sec => { const f = full(st.id, x.c.id, x.s, d, sec), v = f?.[0]; if (v) cnt[sec][v]++; return `<td class="${v === 'A' ? 'ab' : v === 'L' ? 'lt' : ''}">${v ? LBL[v] + (when(f) ? ' · ' + esc(when(f)) : '') : '—'}</td>`; }).join('')}</tr>`).join('')}
      <tr><td></td><td><b>Totals</b></td><td></td>${secs.map(s => `<td style="font-size:11px;font-weight:700">${cnt[s].H} here · ${cnt[s].A} absent · ${cnt[s].L} late</td>`).join('')}</tr></tbody></table><div class="foot"><span>${esc(D.settings.school_name)} · daily attendance</span><span>${esc(tn(T(x.t)))}</span></div></div>`);
    }
  }
  return pages;
}

// ---------------------------------------------------------------- import
const FIELDS = [['first', 'First name'], ['last', 'Last name'], ['full', 'Full name (Last, First)'], ['code', 'Talmid ID'], ['grade', 'Grade'], ['class_name', 'Class (if it holds the grade)'], ['dob', 'Birthday'], ['address', 'Address'], ['home_phone', 'Home phone'],
  ['c1_name', 'Mother / contact 1 name'], ['c1_phone', 'Mother / contact 1 phone'], ['c2_name', 'Father / contact 2 name'], ['c2_phone', 'Father / contact 2 phone'],
  ['allergies', 'Allergies'], ['meds', 'Medications'], ['conditions', 'Medical conditions'], ['doctor', 'Doctor'], ['insurance', 'Insurance'], ['medical_notes', 'Emergency instructions'], ['notes', 'Notes']];
const GUESS = { first: /^(first|first ?name|given|talmid first)/i, last: /^(last|last ?name|surname|family)/i, full: /^(name|student|talmid|full ?name|student name)$/i, code: /(^id$|student ?id|code|number)/i, class_name: /(class|shiur|homeroom|section)/i, grade: /grade|level/i,
  dob: /(birth|dob)/i, address: /address|street/i, c1_name: /(mother|mom|parent ?1|guardian ?1)(?!.*(phone|cell|tel))/i, c1_phone: /(mother|mom|parent ?1|guardian ?1).*(phone|cell|tel)|^(cell|cell ?phone)$/i, home_phone: /^(home ?phone|home ?tel(ephone)?|house ?phone|phone|telephone|home)$/i,
  c2_name: /(father|dad|parent ?2|guardian ?2)(?!.*(phone|cell|tel))/i, c2_phone: /(father|dad|parent ?2|guardian ?2).*(phone|cell|tel)/i, allergies: /allerg/i, meds: /medica/i, conditions: /condition|health/i, doctor: /doctor|physician/i, insurance: /insur/i, medical_notes: /emergency|instruction/i, notes: /^notes?$|comment/i };
R.import = async () => {
  const im = ui.imp;
  return `<h1>Import talmidim</h1><p class="sub">Bring in a list from another program (Excel or CSV): names, grades, parents' phones, address and medical information. Talmidim already here are matched by ID or name and updated.</p>
  <div class="card"><label class="btn" style="margin:0">Choose Excel or CSV file<input type="file" id="impFile" accept=".csv,.xlsx,.xls,text/csv" hidden></label>
  <p class="small muted">Tip: export from your old program to Excel or CSV, with one talmid per row and a header row.</p></div>
  ${im ? `<form class="card" id="impForm"><h2>${esc(im.name)} · ${im.rows.length} rows</h2><p class="small muted">Match each column to a field. Columns left on "Skip" aren't imported.</p>
  <div class="tw"><table><thead><tr><th>Column in your file</th><th>Example</th><th>Goes into</th></tr></thead><tbody>
  ${im.headers.map((h, i) => `<tr><td><b>${esc(h)}</b></td><td class="small muted">${esc(im.rows.slice(0, 3).map(r => r[i]).filter(Boolean).join(' · ').slice(0, 60))}</td><td>${sel(`map_${i}`, [['', 'Skip'], ...FIELDS], im.map[i] || '')}</td></tr>`).join('')}</tbody></table></div>
  <p class="small muted">Grades that don't exist yet are added.</p><div class="acts"><button class="btn">Import ${im.rows.length} talmidim</button><button class="btn sec" type="button" data-act="impCancel">Cancel</button></div></form>` : ''}`;
};
async function readSheetFile(file) {
  if (!window.XLSX) await new Promise((ok, no) => { const s = document.createElement('script'); s.src = '/vendor/xlsx.full.min.js'; s.onload = ok; s.onerror = () => no(new Error('Could not load the spreadsheet reader')); document.head.appendChild(s); });
  const wb = XLSX.read(await file.arrayBuffer(), { type: 'array', cellDates: true });
  const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: false, defval: '' }).filter(r => r.some(v => String(v).trim()));
  const headers = (rows.shift() || []).map(h => String(h).trim());
  const map = headers.map(h => { for (const [f, re] of Object.entries(GUESS)) if (re.test(h)) return f; return ''; });
  return { name: file.name, headers, rows, map };
}

// ---------------------------------------------------------------- settings (admin)
R.settings = async () => {
  const s = D.settings, days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  return `<h1>Settings</h1><form class="card" id="setForm"><div class="row"><div><label for="st_name">Yeshiva name (printed on sheets)</label><input id="st_name" value="${esc(s.school_name)}"></div><div><label for="st_year">School year</label><input id="st_year" value="${esc(s.year)}"></div></div>
  <div class="row"><div><label for="st_am">Morning sections (one per line, up to 6)</label><textarea id="st_am" rows="4">${esc(s.am_sections.join('\n'))}</textarea></div><div><label for="st_pm">Afternoon sections</label><textarea id="st_pm" rows="4">${esc(s.pm_sections.join('\n'))}</textarea></div></div>
  <label>School days</label><div>${days.map((d, i) => `<label class="in"><input type="checkbox" class="sday" value="${i}" ${s.school_days.includes(i) ? 'checked' : ''}> ${d}</label>`).join('')}</div>
  <h3>Late choices</h3><p class="small muted">The bubbles in each section's Late box on the sheet, up to 4, separated by commas (for example: After Borchu, After S"E). Leave empty for one plain L bubble.</p>
  ${[...s.am_sections, ...s.pm_sections].map((sec, i) => `<div class="row" style="align-items:center"><div class="f0" style="width:9em"><b>${esc(sec)}</b></div><div><input id="st_late${i}" data-sec="${esc(sec)}" class="lateIn" value="${esc(((s.late_options || {})[sec] || []).join(', '))}" aria-label="Late choices for ${esc(sec)}"></div></div>`).join('')}
  <p class="small muted">Changing section names or late choices affects new sheets. Attendance already taken keeps what it was.</p><div class="acts"><button class="btn">Save settings</button></div></form>
  <div class="card"><h2>Backup</h2><p>Download everything (talmidim, grades, rebbeim, attendance) as one file. Keep a copy now and then.</p><a class="btn sec" href="/api/backup">Download backup</a></div>
  <div class="card" style="border-color:var(--bad)"><h2>Delete all talmidim</h2><p>Erases every talmid with their contacts, medical information and pictures. Grades, rebbeim and logins stay. <b>This can't be undone</b>, so download a backup first.</p>
  <label class="in"><input type="checkbox" id="delAtt"> Also erase all attendance already taken (and printed-sheet records)</label>
  <div class="row" style="margin-top:8px"><div><label for="delConfirm">Type DELETE to confirm</label><input id="delConfirm" autocomplete="off" autocapitalize="characters"></div><div class="f0"><button class="btn danger" type="button" data-act="deleteAll">Delete all talmidim</button></div></div></div>
  <div class="card"><h2>Activity</h2><button class="btn sec" data-act="showLog">Show recent sign-ins and changes</button><div id="logOut"></div></div>`;
};

R.password = async () => { showPassword(false); return $('#app').innerHTML; };

// ================================================================ events
document.addEventListener('submit', async e => {
  e.preventDefault();
  const f = e.target, v = id => (f.querySelector('#' + id)?.value || '').trim();
  const btn = f.querySelector('button:not([type=button])'); if (btn) btn.disabled = true;
  try {
    if (f.id === 'loginForm') { lastPw = $('#lp').value; await api('/login', { body: { username: v('lu'), password: lastPw } }); await start(); return; }
    if (f.id === 'pwForm') {
      if ($('#pn').value !== $('#pn2').value) throw new Error("The two new passwords don't match.");
      await api('/password', { body: { current: $('#pc').value, password: $('#pn').value } }); lastPw = ''; toast('Password saved.'); await start(); return;
    }
    if (f.id === 'enterForm') {
      const [cid, sess] = f.dataset.key.split('|'), marks = {};
      for (const st of roster(Number(cid))) secsOf(sess).forEach((sec, j) => { const r = f.querySelector(`input[name="m_${st.id}_${j}"]:checked`); if (r) (marks[st.id] = marks[st.id] || {})[sec] = r.value; });
      if (!Object.keys(marks).length) throw new Error('Mark at least one talmid first.');
      const res = await api('/attendance', { body: { class_id: Number(cid), session: sess, day: f.dataset.day, marks } });
      ATT.set(`${cid}|${sess}|${f.dataset.day}`, res.marks); META.set(`${cid}|${sess}|${f.dataset.day}`, { source: 'manual', updated_by: me().username, updated_at: 'just now' });
      toast('Attendance saved.'); await refresh(); return;
    }
    if (f.id === 'addClass') { await api('/classes', { body: { grade: v('ncGrade'), room: v('ncRoom'), am_teacher_id: Number(v('ncAm')) || null, pm_teacher_id: Number(v('ncPm')) || null } }); await reboot(); toast('Grade added.'); await refresh(); return; }
    if (f.id === 'moveUpForm') { await api('/grades/move-up', { body: { year: v('muYear') } }); ui.moveUp = false; forget(); await reboot(); toast('Everyone moved up a grade.'); await refresh(); return; }
    if (f.id === 'stuForm') {
      const contacts = []; for (let i = 0; i < 4; i++) if (f.querySelector('#sf_cn' + i)) contacts.push({ name: v('sf_cn' + i), rel: v('sf_cr' + i), phone: v('sf_cp' + i), primary: f.querySelector(`input[name=sf_primary][value="${i}"]`)?.checked });
      const b = { id: f.dataset.id || undefined, first: v('sf_first'), last: v('sf_last'), class_id: v('sf_class') || null, dob: v('sf_dob'), address: v('sf_address'), home_phone: v('sf_home'), code: v('sf_code'), contacts,
        allergies: v('sf_allergies'), meds: v('sf_meds'), conditions: v('sf_conditions'), doctor: v('sf_doctor'), insurance: v('sf_insurance'), medical_notes: v('sf_mnotes'), notes: v('sf_notes') };
      const file = f.querySelector('#sfPhoto').files[0];
      if (file) b.photo = await shrinkPhoto(file); else if (f.querySelector('#sfNoPhoto')?.checked) b.photo = '';
      const r = await api('/students', { body: b }); ui.student = r.id; ui.edit = false; await reboot(); toast('Saved.'); await refresh(); return;
    }
    if (f.id === 'tForm') {
      const assign = { am: [], pm: [] }; f.querySelectorAll('[data-assign]:checked').forEach(x => { const [s, cid] = x.dataset.assign.split('|'); assign[s].push(Number(cid)); });
      const id = Number(f.dataset.id) || undefined, t = id ? T(id) : null;
      const r = await api('/teachers', { body: { id, title: v('tf_title'), first: v('tf_first'), last: v('tf_last'), phone: v('tf_phone'), email: v('tf_email'), texts: 1, active: t ? !!t.active : true, assign } });
      if (!id && f.querySelector('#tf_login')?.checked && isAdmin()) {
        const base = (v('tf_first')[0] + v('tf_last')).toLowerCase().replace(/[^a-z0-9]/g, '');
        let made = null;
        for (let n = 0; n < 5 && !made; n++) { try { made = await api('/users', { body: { name: `${v('tf_title')} ${v('tf_first')} ${v('tf_last')}`.trim(), username: base + (n ? n + 1 : ''), role: 'rebbe', teacher_id: r.id } }); } catch (err) { if (!/taken/.test(err.message)) throw err; } }
        if (made) ui.secret = { who: `${v('tf_first')} ${v('tf_last')}`, username: made.username, temp_password: made.temp_password };
      }
      ui.tEdit = null; await reboot(); toast('Rebbe saved.'); await refresh(); return;
    }
    if (f.id === 'ugForm') { const u = D.users.find(x => x.id === Number(f.dataset.id)); await api('/users', { body: { ...u, grades: [...f.querySelectorAll('.ugG:checked')].map(x => Number(x.value)) } }); ui.userEdit = null; await reboot(); toast('Grades saved.'); return refresh(); }
    if (f.id === 'userForm') { const r = await api('/users', { body: { name: v('uf_name'), username: v('uf_user'), role: v('uf_role'), grades: [...f.querySelectorAll('.ufG:checked')].map(x => Number(x.value)) } }); ui.secret = { who: v('uf_name'), username: r.username, temp_password: r.temp_password }; ui.newUser = false; await reboot(); await refresh(); return; }
    if (f.id === 'prForm') {
      ui.pr.kind = f.querySelector('input[name=prK]:checked').value; keep();
      const pages = await buildReport();
      $('#prOut').innerHTML = pages.length ? `<div class="acts" style="margin:6px 0 12px"><b>${pages.length} page${pages.length === 1 ? '' : 's'}</b><button class="btn" type="button" data-act="printReport">Print</button></div><div class="pages" id="repPages">${pages.join('')}</div>` : '<div class="card muted">Nothing to print for this choice.</div>';
      $('#prOut').scrollIntoView({ behavior: 'smooth' }); return;
    }
    if (f.id === 'impForm') {
      const im = ui.imp, map = im.headers.map((_, i) => f.querySelector('#map_' + i).value);
      const rows = im.rows.map(r => { const o = {}; map.forEach((fld, i) => { if (fld) o[fld] = String(r[i] ?? '').trim(); });
        if (o.full && (!o.first || !o.last)) { const p = o.full.includes(',') ? o.full.split(',').map(x => x.trim()) : [o.full.split(' ').slice(1).join(' '), o.full.split(' ')[0]]; o.last = o.last || p[0]; o.first = o.first || p[1]; }
        o.contacts = [[o.c1_name, o.c1_phone, 'Mother', true], [o.c2_name, o.c2_phone, 'Father', false]].filter(c => c[0] || c[1]).map(([name, phone, rel, primary]) => ({ name, phone, rel, primary }));
        return o; });
      const r = await api('/students/import', { body: { rows } });
      ui.imp = null; await reboot(); toast(`Imported: ${r.added} added, ${r.updated} updated${r.newClasses ? `, ${r.newClasses} grades added` : ''}.`); go('students'); return;
    }
    if (f.id === 'setForm') {
      const lines = id => v(id).split('\n').map(x => x.trim()).filter(Boolean);
      D.settings = await api('/settings', { body: { school_name: v('st_name'), year: v('st_year'), am_sections: lines('st_am'), pm_sections: lines('st_pm'), late_options: Object.fromEntries([...f.querySelectorAll('.lateIn')].map(x => [x.dataset.sec, x.value.split(',').map(y => y.trim()).filter(Boolean).slice(0, 4)])), school_days: [...f.querySelectorAll('.sday:checked')].map(x => Number(x.value)) } });
      toast('Settings saved.'); await refresh(); return;
    }
  } catch (err) {
    if (f.id === 'loginForm') showLogin(err.message); else if (f.id === 'pwForm') $('#pwErr').innerHTML = `<div class="alert" style="margin-top:12px">${esc(err.message)}</div>`; else toast(err.message, true);
  } finally { if (btn && document.body.contains(btn)) btn.disabled = false; }
});

document.addEventListener('change', async e => {
  const t = e.target, v = t.value;
  try {
    if (t.id === 'dayPick' || t.id === 'dayEnter') { if (v) { S.day = v; await refresh(); } return; }
    if (t.id === 'enterSel') { ui.enter = v; keep(); return refresh(); }
    if (t.id?.startsWith('ps')) { const k = { psWho: 'who', psT: 'tid', psKey: 'key', psDay: 'day', psDays: 'days', psSess: 'sess' }[t.id]; if (k) { ui.ps[k] = v; keep(); if (t.id === 'psWho') await refresh(); } return; }
    if (t.id?.startsWith('rep')) { const k = { repC: 'c', repSess: 'sess', repR: 'range', repM: 'month', repS: 'start', repE: 'end' }[t.id]; ui.rep[k] = k === 'c' ? Number(v) : v; keep(); return refresh(); }
    if (t.id?.startsWith('pr') && t.id !== 'prAll') { const k = { prSess: 'sess', prR: 'range', prD: 'day', prM: 'month', prS: 'start', prE: 'end' }[t.id]; if (k) { ui.pr[k] = v; keep(); if (t.id === 'prR') await refresh(); } return; }
    if (t.id === 'prAll') { ui.pr.tids = []; document.querySelectorAll('.prT').forEach(x => x.checked = false); return; }
    if (t.classList.contains('prT')) { ui.pr.tids = [...document.querySelectorAll('.prT:checked')].map(x => Number(x.value)); $('#prAll').checked = !ui.pr.tids.length; return; }
    if (t.id === 'uf_role') { ui.ufRole = v; const keep = [$('#uf_name').value, $('#uf_user').value]; await refresh(); $('#uf_name').value = keep[0]; $('#uf_user').value = keep[1]; return; }
    if (t.id === 'showOld') { ui.showOld = t.checked; return refresh(); }
    if (t.dataset.ct) {
      const [cid, s] = t.dataset.ct.split('|'), c = C(Number(cid));
      await api('/classes', { body: { ...c, am_teacher_id: s === 'AM' ? Number(v) || null : c.am_teacher_id, pm_teacher_id: s === 'PM' ? Number(v) || null : c.pm_teacher_id } });
      await reboot(); toast('Rebbe changed.'); return refresh();
    }
    if (t.dataset.cf) { const [cid, k] = t.dataset.cf.split('|'), c = C(Number(cid)); await api('/classes', { body: { ...c, [k]: v } }); await reboot(); toast('Saved.'); return refresh(); }
    if (t.dataset.move && v) { await api('/students/move', { body: { ids: [Number(t.dataset.move)], class_id: v === 'none' ? null : Number(v) } }); await reboot(); toast('Moved.'); return refresh(); }
    if (t.dataset.review) { await api('/reviews/' + t.dataset.review, { body: { code: v } }); forget(); toast('Saved.'); return refresh(); }
    if (t.id === 'scanFiles' || t.id === 'scanCam') { if (t.files.length) await scanFiles([...t.files]); t.value = ''; return; }
    if (t.id === 'impFile' && t.files[0]) { ui.imp = await readSheetFile(t.files[0]); return refresh(); }
  } catch (err) { toast(err.message, true); }
});
document.addEventListener('input', e => { if (e.target.id === 'q') { ui.q = e.target.value; const pos = e.target.selectionStart; render().then(() => { const q = $('#q'); if (q) { q.focus(); q.setSelectionRange(pos, pos); } }); } });

document.addEventListener('click', async e => {
  const b = e.target.closest('button, [data-go]');
  if (!e.target.closest('.me')) document.querySelector('.menu')?.remove();
  if (!b) return;
  const d = b.dataset;
  try {
    if (d.go) return go(d.go);
    if (b.id === 'meBtn') {
      if (document.querySelector('.menu')) return document.querySelector('.menu').remove();
      b.insertAdjacentHTML('afterend', `<div class="menu"><div class="small muted" style="padding:6px 12px">Signed in as ${esc(me().username)}</div><button data-act="password">Change password</button><button data-act="logout">Sign out</button></div>`); return;
    }
    if (d.act === 'logout') { await api('/logout', { body: {} }).catch(() => {}); D = null; forget(); showLogin(); return; }
    if (d.act === 'password') { document.querySelector('.menu')?.remove(); return go('password'); }
    if (d.enter) { ui.enter = d.enter; return go('enter'); }
    if (d.student) { ui.student = Number(d.student); ui.edit = false; if (d.tab) ui.sTab = d.tab; return S.view === 'students' ? refresh() : go('students'); }
    if (d.newstudent) { ui.student = 'new'; return refresh(); }
    if (d.stab) { ui.sTab = d.stab; return refresh(); }
    if (d.act === 'editStudent') { ui.edit = true; return refresh(); }
    if (d.act === 'cancelStudent') { ui.edit = false; if (ui.student === 'new') ui.student = null; return refresh(); }
    if (d.removestudent) { if (!b.dataset.sure) { b.dataset.sure = 1; b.textContent = 'Tap again to remove'; return; } await api(`/students/${d.removestudent}/remove`, { body: {} }); ui.student = null; ui.edit = false; await reboot(); toast('Talmid removed.'); return refresh(); }
    if (d.printcard) return printNow(emergencyCard(ST(Number(d.printcard))), false);
    if (b.id === 'allHere') { document.querySelectorAll('#enterForm input[value=H]').forEach(r => r.checked = true); return; }
    if (b.id === 'psGo') {
      const items = pickSheets();
      if (!items.length) throw new Error('No grades match that choice.');
      b.disabled = true;
      const sheets = await api('/sheets', { body: { items } });
      const n = sheets.reduce((a, sh) => a + SheetLayout.pages(sh.students.length), 0);
      $('#psOut').innerHTML = `<div class="acts" style="margin:6px 0 12px"><b>${n} page${n === 1 ? '' : 's'} ready</b><button class="btn" data-act="printSheets">Print</button></div><div class="pages" id="sheetPages">${sheetSvgs(sheets)}</div>`;
      b.disabled = false; return;
    }
    if (d.act === 'printSheets') return printNow($('#sheetPages').innerHTML, false);
    if (d.act === 'printReport') return printNow($('#repPages').innerHTML, true);
    if (d.act === 'csv') return reportCsv();
    if (d.act === 'moveUp') { ui.moveUp = !ui.moveUp; return refresh(); }
    if (d.archive) { await api(`/classes/${d.archive}/archive`, { body: {} }); await reboot(); return refresh(); }
    if (d.tedit !== undefined) { ui.tEdit = d.tedit === 'new' ? 'new' : Number(d.tedit) || null; await refresh(); if (ui.tEdit) $('#tForm')?.scrollIntoView(); return; }
    if (d.tactive) { const [id, a] = d.tactive.split('|').map(Number), t = T(id); await api('/teachers', { body: { ...t, active: !!a } }); ui.tEdit = null; await reboot(); return refresh(); }
    if (d.mklogin) {
      const t = T(Number(d.mklogin)), base = (t.first[0] + t.last).toLowerCase().replace(/[^a-z0-9]/g, '');
      let made = null; for (let n = 0; n < 5 && !made; n++) { try { made = await api('/users', { body: { name: tn(t), username: base + (n ? n + 1 : ''), role: 'rebbe', teacher_id: t.id } }); } catch (err) { if (!/taken/.test(err.message)) throw err; } }
      ui.secret = { who: tn(t), username: made.username, temp_password: made.temp_password }; await reboot(); return refresh();
    }
    if (d.ugedit !== undefined) { ui.userEdit = Number(d.ugedit) || null; return refresh(); }
    if (d.act === 'hideSecret') { ui.secret = null; return refresh(); }
    if (d.act === 'newUser') { ui.newUser = !ui.newUser; return refresh(); }
    if (d.reset) { const u = D.users.find(x => x.id === Number(d.reset)); const r = await api(`/users/${d.reset}/reset`, { body: {} }); ui.secret = { who: u.name, username: r.username, temp_password: r.temp_password }; await reboot(); await refresh(); window.scrollTo(0, 0); return; }
    if (d.uactive) { const [id, a] = d.uactive.split('|').map(Number), u = D.users.find(x => x.id === id); await api('/users', { body: { ...u, active: !!a } }); await reboot(); return refresh(); }
    if (d.act === 'deleteAll') {
      if ($('#delConfirm').value.trim().toUpperCase() !== 'DELETE') throw new Error('Type DELETE in the box to confirm.');
      const r = await api('/students/delete-all', { body: { confirm: 'DELETE', attendance: $('#delAtt').checked } });
      forget(); ui.student = null; await reboot(); toast(`Deleted ${r.deleted} talmidim.`); return refresh();
    }
    if (d.act === 'impCancel') { ui.imp = null; return refresh(); }
    if (d.act === 'showLog') { const rows = await api('/log'); $('#logOut').innerHTML = `<div class="tw"><table><tbody>${rows.map(r => `<tr><td class="small" style="white-space:nowrap">${esc(r.at)} UTC</td><td>${esc(r.who)}</td><td>${esc(r.action)}</td><td class="small muted">${esc(r.detail)}</td></tr>`).join('')}</tbody></table></div>`; return; }
  } catch (err) { toast(err.message, true); b.disabled = false; }
});
// drag and drop scans
document.addEventListener('dragover', e => { const z = e.target.closest?.('#drop'); if (z) { e.preventDefault(); z.classList.add('over'); } });
document.addEventListener('dragleave', e => { e.target.closest?.('#drop')?.classList.remove('over'); });
document.addEventListener('drop', e => { const z = e.target.closest?.('#drop'); if (z) { e.preventDefault(); z.classList.remove('over'); if (e.dataTransfer.files.length) scanFiles([...e.dataTransfer.files]); } });
window.addEventListener('hashchange', () => { const v = location.hash.slice(1); if (D && v && v !== S.view) go(v); });
window.addEventListener('afterprint', () => { $('#print').innerHTML = ''; });

// ================================================================ start
async function start() {
  try {
    const u = await api('/me');
    if (u.must_change_password) return showPassword(true);
    await reboot();
    await go(location.hash.slice(1) || 'today');
  } catch (e) { if (!D) showLogin(); }
}
start();
}
