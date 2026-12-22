// End-to-end test against a local copy of the site:  npx wrangler dev  (fresh .wrangler/state), then  node tests/e2e.js
const { chromium } = require('playwright');
const fs = require('fs'), os = require('os'), path = require('path');
const { execSync } = require('child_process');
const BASE = process.env.BASE || 'http://localhost:8787';
const OUT = path.join(os.tmpdir(), 'att-e2e'); fs.mkdirSync(OUT, { recursive: true });
const ok = (c, msg) => { if (!c) throw new Error('FAILED: ' + msg); console.log('  ✓', msg); };
const day = (() => { const d = new Date(); while (d.getDay() === 6) d.setDate(d.getDate() - 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; })();

(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1280, height: 900 } });
  const p = await ctx.newPage();
  const errs = []; p.on('pageerror', e => errs.push(e.message));
  const shot = n => p.screenshot({ path: path.join(OUT, n + '.png') });

  console.log('Admin first sign-in');
  await p.goto(BASE);
  await p.waitForSelector('.notice:has-text("admin123")'); ok(true, 'sign-in page shows the starting password');
  await p.fill('#lu', 'admin'); await p.fill('#lp', 'admin123'); await p.click('#loginForm button');
  await p.waitForSelector('#pwForm');
  ok(await p.isVisible('text=Choose your password'), 'temporary password must be changed');
  ok(!(await p.isVisible('#pc')), 'does not ask for the starting password again');
  await p.fill('#pn', 'password1'); await p.fill('#pn2', 'password1'); await p.click('#pwForm button.btn:not(.sec)');
  await p.waitForSelector('#pwErr .alert'); ok(true, 'short password refused with a message');
  await p.fill('#pn', 'Gemara-2026!'); await p.fill('#pn2', 'Gemara-2026!'); await p.click('#pwForm button.btn:not(.sec)');
  await p.waitForSelector('text=Getting started');
  ok(true, 'admin signed in with own password');

  console.log('Settings');
  await p.goto(BASE + '/#settings'); await p.waitForSelector('#setForm');
  await p.fill('#st_name', 'Yeshiva Test'); await p.click('#setForm button.btn'); await p.waitForSelector('text=Settings saved');

  console.log('Rebbeim with logins');
  await p.goto(BASE + '/#rebbeim'); await p.waitForSelector('text=Add a rebbe');
  const addRebbe = async (first, last) => {
    await p.click('[data-tedit="new"]'); await p.fill('#tf_first', first); await p.fill('#tf_last', last); await p.fill('#tf_phone', '(555) 201-0001');
    await p.click('#tForm button.btn:not(.sec):not(.danger)'); await p.waitForSelector('.secret');
    const [u, pw] = await p.$$eval('.secret', els => els.map(e => e.textContent));
    await p.click('[data-act=hideSecret]'); return { u, pw };
  };
  const gold = await addRebbe('Avi', 'Gold'), klein = await addRebbe('Dov', 'Klein');
  ok(gold.u === 'agold' && gold.pw.length === 10, `login made: ${gold.u}`);

  console.log('Class');
  await p.goto(BASE + '/#classes'); await p.waitForSelector('#addClass');
  await p.fill('#ncGrade', '9'); await p.selectOption('#ncAm', { label: 'Rabbi Avi Gold' }); await p.selectOption('#ncPm', { label: 'Rabbi Dov Klein' });
  await p.click('#addClass button'); await p.waitForSelector('text=Grade added');
  await p.fill('#ncGrade', '9th'); await p.click('#addClass button'); await p.waitForSelector('text=There is already a 9th Grade'); ok(true, 'only one class per grade');
  await p.fill('#ncGrade', 'Grade 10'); await p.selectOption('#ncAm', { label: 'Rabbi Dov Klein' }); await p.selectOption('#ncPm', { index: 0 }); await p.click('#addClass button'); await p.waitForSelector('h2:has-text("10th Grade")');
  ok((await p.$$eval('#app h2', h => h.map(x => x.textContent))).join('|').startsWith('9th Grade|10th Grade'), 'grades listed in order');

  console.log('Import talmidim from a spreadsheet');
  const csv = ['Student ID,Last Name,First Name,Grade,Mother Name,Mother Phone,Father Name,Father Phone,Home Phone,Address,Allergies,Medications']
    .concat(Array.from({ length: 30 }, (_, i) => `${2001 + i},Family${String.fromCharCode(65 + (i % 26))}${i},Talmid${i},${i < 27 ? '9th' : '10'},Mrs ${i},(555) 300-${1000 + i},Mr ${i},(555) 400-${1000 + i},(555) 500-${1000 + i},${10 + i} Main St,${i === 3 ? 'Peanuts' : ''},${i === 3 ? 'EpiPen' : ''}`)).join('\n');
  fs.writeFileSync(path.join(OUT, 'talmidim.csv'), csv);
  await p.goto(BASE + '/#import'); await p.setInputFiles('#impFile', path.join(OUT, 'talmidim.csv')); await p.waitForSelector('#impForm');
  ok(await p.$eval('#map_0', s => s.value) === 'code' && await p.$eval('#map_4', s => s.value) === 'c1_name' && await p.$eval('#map_8', s => s.value) === 'home_phone', 'columns matched automatically (including Home Phone)');
  await p.click('#impForm button.btn:not(.sec)'); await p.waitForSelector('text=Imported: 30 added');
  ok(true, '30 talmidim imported');

  console.log('Medical info');
  await p.fill('#q', 'FamilyD3'); await p.click('.list .it:has-text("FamilyD3")');
  ok(await p.isVisible('.alert:has-text("Peanuts")'), 'medical alert shown');
  ok(await p.isVisible('dd:has-text("(555) 500-1003")'), 'home phone imported and shown');
  await p.click('[data-stab=medical]'); await p.click('[data-act=editStudent]'); await p.fill('#sf_conditions', 'Asthma'); await p.fill('#sf_home', '(555) 777-0000'); await p.click('#stuForm button.btn:not(.sec):not(.danger)');
  await p.waitForSelector('.alert:has-text("Asthma")'); ok(true, 'medical info edited');
  await p.click('[data-stab=info]'); ok(await p.isVisible('dd:has-text("(555) 777-0000")'), 'home phone edited');
  await p.click('[data-stab=card]'); ok(await p.isVisible('.ecard:has-text("EMERGENCY CARD")'), 'emergency card');

  console.log('Print sheets');
  await p.goto(BASE + '/#print'); await p.waitForSelector('#psGo');
  await p.fill('#psDay', day); await p.dispatchEvent('#psDay', 'change'); await p.click('#psGo'); await p.waitForSelector('#sheetPages svg');
  const nPages = await p.$$eval('#sheetPages svg', s => s.length);
  ok(nPages === 6, `sheets: ${nPages} pages (Aleph AM 2, Aleph PM 2, Bet AM 1, Bet PM 1)`);
  await shot('sheets');
  // turn the first two pages (Shiur Aleph morning, 27 talmidim) into filled-in images
  const imgs = await p.evaluate(async () => {
    const st = (await fetch('/api/boot').then(r => r.json())).settings, secs = SheetLayout.withLate(st.am_sections, st.late_options), g = SheetLayout.geom(secs);
    const svgs = [...document.querySelectorAll('#sheetPages svg')].filter(s => s.textContent.includes('9th Grade') && s.textContent.includes('Morning session')).slice(0, 2), out = [];
    for (const [pi, svg] of svgs.entries()) {
      const k = 200 / 72, img = new Image(); img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg.outerHTML); await img.decode();
      const c = document.createElement('canvas'); c.width = 612 * k; c.height = 792 * k; const x = c.getContext('2d'); x.drawImage(img, 0, 0, c.width, c.height);
      const fill = (row, sec, opt) => { const bb = SheetLayout.bubble(row, sec, opt, secs); x.fillStyle = '#333'; x.beginPath(); x.arc(bb.x * k, bb.y * k, g.R * 0.75 * k, 0, 7); x.fill(); };
      if (pi === 0) { fill(0, 0, 1); fill(1, 2, 2); fill(2, 2, 1); fill(4, 1, 0); fill(4, 1, 1); } else { fill(0, 0, 1); }
      out.push(c.toDataURL('image/jpeg', 0.85));
    }
    return out;
  });
  imgs.forEach((u, i) => fs.writeFileSync(path.join(OUT, `page${i}.jpg`), Buffer.from(u.split(',')[1], 'base64')));
  execSync(`python3 -c "from PIL import Image; a=[Image.open('${OUT}/page%d.jpg'%i).convert('RGB') for i in (0,1)]; a[0].save('${OUT}/stack.pdf', save_all=True, append_images=a[1:], resolution=200)"`);

  console.log('Scan a multi-page PDF from the copier');
  await p.goto(BASE + '/#scan'); await p.waitForSelector('#scanFiles', { state: 'attached' });
  await p.setInputFiles('#scanFiles', path.join(OUT, 'stack.pdf'));
  await p.waitForSelector('#scanOut h2:has-text("Done")', { timeout: 60000 });
  const done = await p.textContent('#scanOut h2'); ok(/2 of 2/.test(done), done);
  ok(await p.isVisible('text=1 to check in Review'), 'double mark sent to Review');
  ok(await p.isVisible('.notice:has-text("Shachris, After Borchu")'), 'late "After Borchu" read from the sheet');
  await shot('scan');

  console.log('Review');
  await p.click('a:has-text("Check 1 unclear")'); await p.waitForSelector('img.crop');
  await p.click('.seg label:has(input[value=A])'); await p.waitForSelector('text=Nothing to review');
  ok(true, 'review settled');

  console.log('Today and reports');
  await p.goto(BASE + '/#today'); await p.waitForSelector('text=Before your session');
  const absentRows = await p.$$eval('h2:has-text("Absent") + div tbody tr', r => r.length);
  ok(absentRows === 4, `${absentRows} talmidim absent from a section`);
  await p.goto(BASE + '/#reports'); await p.waitForSelector('text=by day');
  await p.selectOption('#repR', 'custom'); await p.waitForSelector('#repS');
  await p.goto(BASE + '/#printrep'); await p.waitForSelector('#prForm');
  await p.click('#prForm button.btn'); await p.waitForSelector('#repPages .paper');
  ok(await p.$$eval('#repPages .paper', x => x.length) >= 4, 'daily report pages built');
  await shot('report');

  console.log('Phone photo of a sheet');
  await p.goto(BASE + '/#print'); await p.selectOption('#psWho', 'one'); await p.waitForSelector('#psKey');
  await p.selectOption('#psKey', { index: 3 }); await p.click('#psGo'); await p.waitForSelector('#sheetPages svg');
  const photo = await p.evaluate(async () => {
    const svg = document.querySelector('#sheetPages svg'), k = 2, img = new Image(); img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg.outerHTML); await img.decode();
    const c = document.createElement('canvas'); c.width = 612 * k; c.height = 792 * k; const x = c.getContext('2d'); x.drawImage(img, 0, 0, c.width, c.height);
    const st = (await fetch('/api/boot').then(r => r.json())).settings, secs = SheetLayout.withLate(st.pm_sections, st.late_options);
    const bb = SheetLayout.bubble(1, 1, 1, secs); x.fillStyle = '#222'; x.beginPath(); x.arc(bb.x * k, bb.y * k, 6 * k, 0, 7); x.fill();
    return c.toDataURL('image/png');
  });
  fs.writeFileSync(path.join(OUT, 'flat.png'), Buffer.from(photo.split(',')[1], 'base64'));
  execSync(`python3 -c "
import cv2,numpy as np
im=cv2.imread('${OUT}/flat.png'); h,w=im.shape[:2]
M=cv2.getPerspectiveTransform(np.float32([[0,0],[w,0],[w,h],[0,h]]),np.float32([[1300,1750],[120,1700],[180,90],[1260,160]]))
o=cv2.warpPerspective(im,M,(1450,1850),borderValue=(60,70,80)); o=cv2.GaussianBlur(o,(0,0),1.1)
cv2.imwrite('${OUT}/photo.jpg',o,[cv2.IMWRITE_JPEG_QUALITY,80])"`);
  await p.goto(BASE + '/#scan'); await p.setInputFiles('#scanFiles', path.join(OUT, 'photo.jpg'));
  await p.waitForSelector('#scanOut h2:has-text("Done")', { timeout: 60000 });
  ok(/1 of 1/.test(await p.textContent('#scanOut h2')) && await p.isVisible('text=Absent:'), 'upside-down phone photo read: ' + (await p.textContent('#scanOut .notice .small')).trim());

  console.log('Rebbe login');
  const r = await (await b.newContext()).newPage(); r.on('pageerror', e => errs.push('rebbe: ' + e.message));
  await r.goto(BASE); await r.fill('#lu', klein.u); await r.fill('#lp', klein.pw); await r.click('#loginForm button');
  await r.waitForSelector('#pwForm'); await r.fill('#pn', 'Chumash-5787'); await r.fill('#pn2', 'Chumash-5787'); await r.click('#pwForm button.btn:not(.sec)');
  await r.waitForSelector('text=Before your session');
  const navs = await r.$$eval('#nav a', a => a.map(x => x.textContent));
  ok(!navs.some(n => /Rebbeim|Settings|Import/.test(n)), 'rebbe menu has no office pages: ' + navs.join(', '));
  ok(await r.isHidden('#modeBtn'), 'rebbe has no Setup button');
  const sessions = await r.$$eval('h2:has-text("Sessions") + div tbody tr', t => t.map(x => x.textContent));
  ok(sessions.length === 2, 'rebbe sees only his 2 sessions');
  const res = await r.evaluate(async () => {
    const post = (u, body) => fetch('/api' + u, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(x => x.status);
    const boot = await fetch('/api/boot').then(x => x.json());
    return { teachers: await post('/teachers', { first: 'X', last: 'Y' }), users: await post('/users', { username: 'hack', role: 'admin' }), otherClass: await post('/attendance', { class_id: 1, session: 'AM', day: '2026-12-20', marks: { 1: { Shachris: 'A' } } }),
      ownClass: await post('/attendance', { class_id: 1, session: 'PM', day: '2026-12-20', marks: { 1: { Mincha: 'L' } } }), students: boot.students.length, hasPhone: 'phone' in (boot.teachers[0] || {}), backup: await fetch('/api/backup').then(x => x.status) };
  });
  ok(res.teachers === 403 && res.users === 403 && res.backup === 403, 'rebbe blocked from office actions');
  ok(res.otherClass === 403 && res.ownClass === 200, "rebbe can save only his own session");
  ok(res.students === 30 && !res.hasPhone, 'rebbe sees talmidim of his classes, not rebbeim phone numbers');

  console.log('Wrong passwords lock the account');
  const x = await (await b.newContext()).newPage(); await x.goto(BASE);
  const tries = await x.evaluate(async u => { const out = []; for (let i = 0; i < 6; i++) out.push((await fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: u, password: 'nope' + i }) }).then(r => r.status))); return out; }, gold.u);
  ok(tries.slice(0, 5).every(s => s === 401) && tries[5] === 429, 'locked after 5 wrong passwords: ' + tries.join(','));

  const m = await (await b.newContext({ viewport: { width: 390, height: 844 } })).newPage();
  await m.goto(BASE); await m.fill('#lu', 'admin'); await m.fill('#lp', 'Gemara-2026!'); await m.click('#loginForm button'); await m.waitForSelector('text=Before your session');
  for (const v of ['enter', 'students', 'reports', 'scan', 'rebbeim']) { await m.goto(BASE + '/#' + v); await m.waitForTimeout(400); const sw = await m.evaluate(() => document.documentElement.scrollWidth); if (sw > 392) console.log('  ! wide page on phone:', v, sw); }
  await m.goto(BASE + '/#today'); await m.waitForTimeout(400); await m.screenshot({ path: path.join(OUT, 'phone.png') });
  console.log('Principal login');
  await p.goto(BASE + '/#today'); await p.click('#modeBtn'); await p.waitForSelector('a.tile'); ok((await p.$$eval('#nav a', a => a.map(x => x.textContent))).join() === 'Overview,Grades,Rebbeim,Logins,Import,Settings' && await p.isVisible('header.setup'), 'Setup area has its own menu');
  ok(!(await p.$$eval('#nav a', a => a.map(x => x.textContent))).includes('Today'), 'setup menu has no attendance pages'); await p.click('a.tile:has-text("Logins")'); await p.click('[data-act=newUser]'); await p.waitForSelector('#userForm');
  await p.fill('#uf_name', 'Rabbi Principal'); await p.fill('#uf_user', 'principal10');
  await p.check('#userForm .ufG >> nth=1'); await p.click('#userForm button.btn'); await p.waitForSelector('.secret');
  const ppw = (await p.$$eval('.secret', e => e.map(x => x.textContent)))[1];
  ok(await p.isVisible('td:has-text("Principal") >> text=10th Grade'), 'principal login made for 10th Grade');
  const pr = await (await b.newContext()).newPage(); pr.on('pageerror', e => errs.push('principal: ' + e.message));
  await pr.goto(BASE); await pr.fill('#lu', 'principal10'); await pr.fill('#lp', ppw); await pr.click('#loginForm button');
  await pr.waitForSelector('#pwForm'); await pr.fill('#pn', 'Menahel-5787'); await pr.fill('#pn2', 'Menahel-5787'); await pr.click('#pwForm button.btn:not(.sec)');
  await pr.waitForSelector('text=Before your session');
  const pnav = await pr.$$eval('#nav a', a => a.map(x => x.textContent));
  ok(!pnav.some(n => /Rebbeim|Settings|Import/.test(n)), 'principal menu: ' + pnav.join(', '));
  const pres = await pr.evaluate(async () => {
    const post = (u, body) => fetch('/api' + u, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(x => x.status);
    const boot = await fetch('/api/boot').then(x => x.json());
    const g10 = boot.classes.find(c => c.grade === '10'), kid = boot.students[0];
    return { grades: boot.classes.map(c => c.name), kids: boot.students.length, phone: 'phone' in boot.teachers[0],
      att10: await post('/attendance', { class_id: g10.id, session: 'AM', day: '2026-12-20', marks: { [kid.id]: { Shachris: 'L' } } }),
      att9: await post('/attendance', { class_id: 1, session: 'AM', day: '2026-12-20', marks: { 1: { Shachris: 'A' } } }),
      edit10: await post('/students', { ...kid, notes: 'seen by principal' }), edit9: await post('/students', { id: 1, first: 'X', last: 'Y' }),
      moveOut: await post('/students/move', { ids: [kid.id], class_id: 1 }), teachers: await post('/teachers', { first: 'X', last: 'Y' }), users: await post('/users', { username: 'zz', role: 'admin' }) };
  });
  ok(pres.grades.join() === '10th Grade' && pres.kids === 3 && pres.phone, 'principal sees only 10th Grade (3 talmidim) and rebbeim phones');
  ok(pres.att10 === 200 && pres.att9 === 403, 'principal takes attendance in any session of his grade only');
  ok(pres.edit10 === 200 && pres.edit9 === 403 && pres.moveOut === 403, 'principal edits talmidim only in his grade');
  ok(pres.teachers === 403 && pres.users === 403, 'principal cannot change rebbeim or logins');
  await p.goto(BASE + '/#logins'); await p.click('[data-ugedit]'); await p.uncheck('#ugForm .ugG >> nth=1'); await p.click('#ugForm button.btn:not(.sec)');
  await p.waitForSelector('td:has-text("Principal") >> text=Whole school'); ok(true, 'principal changed to whole school');
  const whole = await pr.evaluate(() => fetch('/api/boot').then(r => r.json()));
  ok(whole.classes.length === 2 && whole.students.length === 30, 'whole-school principal sees every grade');
  console.log('New school year');
  await m.goto(BASE + '/#classes'); await m.click('[data-act=moveUp]'); await m.waitForSelector('#moveUpForm');
  ok(await m.isVisible('li:has-text("10th Grade (3) → graduate")'), 'move-up preview shows who graduates');
  await m.click('#moveUpForm button.btn:not(.sec)'); await m.waitForSelector('text=Everyone moved up a grade');
  const moved = await m.evaluate(() => fetch('/api/boot').then(r => r.json()));
  const g10 = moved.classes.find(c => c.grade === '10');
  ok(moved.students.length === 27 && moved.students.every(x => x.class_id === g10.id) && /^\d{4}-\d{4}$/.test(moved.settings.year), `27 moved to 10th, 3 graduated, year now ${moved.settings.year}`);
  console.log('Delete all talmidim');
  await m.goto(BASE + '/#settings'); await m.waitForSelector('[data-act=deleteAll]');
  await m.click('[data-act=deleteAll]'); await m.waitForSelector('text=Type DELETE in the box'); ok(true, 'needs DELETE typed first');
  await m.fill('#delConfirm', 'delete'); await m.click('[data-act=deleteAll]'); await m.waitForSelector('text=Deleted 30 talmidim');
  const after = await m.evaluate(() => fetch('/api/boot').then(r => r.json()));
  ok(after.students.length === 0 && after.classes.length === 2, 'all talmidim gone, classes kept');
  ok(!errs.length, 'no script errors ' + errs.join(' | '));
  console.log('ALL PASSED. Screenshots in', OUT);
  await b.close();
})().catch(e => { console.error(e.message); process.exit(1); });
