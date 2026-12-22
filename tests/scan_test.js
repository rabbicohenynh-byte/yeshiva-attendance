const { chromium } = require('playwright'); const fs = require('fs'); const { execSync } = require('child_process');
const D = require('os').tmpdir() + '/scan-test/';
(async () => {
  fs.mkdirSync(D, {recursive: true});
  const b = await chromium.launch(); const p = await b.newPage(); p.on('pageerror', e => console.log('ERR', e.message));
  await p.goto('file:///home/user/attendance/tests/scan_harness.html');
  const png = await p.evaluate(() => render());
  fs.writeFileSync(D + 'clean.png', Buffer.from(png.split(',')[1], 'base64'));
  execSync(`python3 ${__dirname}/distort.py ${D}`);
  const truth = await p.evaluate(() => truth); const sheet = await p.evaluate(() => sheet);
  for (const f of fs.readdirSync(D).filter(f => f.endsWith('.jpg') || f === 'clean.png').sort()) {
    const r = await p.evaluate(u => scan(u), 'data:image/' + (f.endsWith('png') ? 'png' : 'jpeg') + ';base64,' + fs.readFileSync(D + f).toString('base64'));
    if (r.error) { console.log(f, 'ERROR', r.error); continue; }
    // expected
    let wrong = [];
    sheet.students.forEach((st, row) => sheet.sections.forEach((sec, s) => {
      const t = truth.filter(x => x[0] === row && x[1] === s);
      const codes = ['H', 'A', ...sec.late.map(l => 'L:' + l)], name = sec.name;
      const exp = t.length === 0 ? 'H' : t.length > 1 ? '?' : t[0][3] >= 0.3 ? codes[t[0][2]] : t[0][3] >= 0.15 ? codes[t[0][2]] + '|?' : 'H|?';
      const got = r.marks[st.id]?.[name] || (r.reviews.some(x => x[0] === st.id && x[1] === name) ? '?' : '-');
      if (!exp.split('|').includes(got)) wrong.push(`${row}/${name}: want ${exp} got ${got}`);
    }));
    console.log(f, r.id, r.page, r.ms + 'ms', wrong.length ? 'WRONG ' + wrong.join('; ') : 'all correct', 'reviews:', JSON.stringify(r.reviews));
  }
  await b.close();
})();
