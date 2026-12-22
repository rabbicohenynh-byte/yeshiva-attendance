// Where everything sits on a printed attendance sheet. Used by both the printer (SVG) and the scanner,
// so they always agree. Units are points (1/72 inch) on a US Letter page.
(function () {
  const PAGE = { w: 612, h: 792 };
  const MARK = 36;                                  // solid corner squares the scanner looks for
  const MARKS = { TL: [42, 42], TR: [570, 42], BR: [570, 750], BL: [42, 750] };
  const QR = { x: 476, y: 24, size: 70 };
  const ROW_H = 22, Y0 = 190, ROWS = 24;            // talmidim per page
  const SEC_X0 = 286, SEC_X1 = 588;                 // area for the section bubbles
  const R = 8, GAP = 25;                            // bubble radius and spacing
  const CODES = ['H', 'A', 'L'];

  function sections(n) {
    const w = (SEC_X1 - SEC_X0) / n;
    return Array.from({ length: n }, (_, i) => ({ x0: SEC_X0 + i * w, x1: SEC_X0 + (i + 1) * w, cx: SEC_X0 + (i + 0.5) * w }));
  }
  const rowY = i => Y0 + i * ROW_H + ROW_H / 2;     // centre line of row i on the page
  // secs: the sheet's sections (or, for the original layout, how many there are)
  const bubble = (row, sec, opt, secs) => ({ x: geom(secs).list[sec].xs[opt], y: rowY(row) });
  const pages = nStudents => Math.max(1, Math.ceil(nStudents / ROWS));

  // ---- Sheets with late choices: each section has H, A and a Late box of 1-4 bubbles (e.g. "After Borchu").
  // A sheet's sections are [{name, late: [...]}]. Older sheets stored plain names and use the original H/A/L layout above.
  const NX0 = 236, NX1 = 588;
  const withLate = (names, lateOptions) => names.map(name => ({ name, late: ((lateOptions || {})[name] || []).slice(0, 4) }));
  const isNew = secs => Array.isArray(secs) && typeof secs[0] === 'object';
  const nameOf = sec => (typeof sec === 'object' ? sec.name : sec);
  // codes saved for each bubble of a section: H, A, then "L:<choice>" (or plain L when a section has no choices)
  const opts = sec => (typeof sec === 'object' ? ['H', 'A', ...(sec.late.length ? sec.late.map(l => 'L:' + l) : ['L'])] : CODES);
  function geom(secs) {
    if (!isNew(secs)) {   // original layout (also used when only a count is given)
      const n = typeof secs === 'number' ? secs : secs.length;
      return { R, list: sections(n).map(s => ({ ...s, xs: CODES.map((_, k) => s.cx + (k - 1) * GAP) })) };
    }
    const counts = secs.map(s => opts(s).length), total = counts.reduce((a, b) => a + b, 0);
    const P = Math.min(22, (NX1 - NX0 - 16 * secs.length) / total), r = Math.min(6, P * 0.3);   // bubble radius (about 5.8 pt on a morning sheet)
    const spare = (NX1 - NX0 - 16 * secs.length - total * P) / secs.length;
    let x = NX0;
    const list = secs.map((s, i) => {
      const w = 16 + counts[i] * P + spare, x0 = x, start = x0 + spare / 2 + 4 + P / 2;
      const xs = counts[i] > 0 ? opts(s).map((_, k) => start + k * P + (k >= 2 ? 6 : 0)) : [];
      x += w;
      return { x0, x1: x0 + w, cx: x0 + w / 2, xs, box: [xs[2] - P / 2 + 1, xs[xs.length - 1] + P / 2 - 1] };
    });
    return { R: r, P, list };
  }

  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const qrText = (id, page) => `ATT2:${id}:${page}`;

  function qrSvg(text) {
    const q = qrcode(0, 'M'); q.addData(text); q.make();
    const n = q.getModuleCount(), m = QR.size / n;
    let d = '';
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) d += `M${(QR.x + c * m).toFixed(2)} ${(QR.y + r * m).toFixed(2)}h${m.toFixed(2)}v${m.toFixed(2)}h-${m.toFixed(2)}z`;
    return `<path d="${d}" fill="#000"/>`;
  }

  // short text printed under a late choice, and faintly inside its bubble
  const lines = l => (l.length > 5 && l.includes(' ') ? [l.slice(0, l.indexOf(' ')), l.slice(l.indexOf(' ') + 1)] : [l]);
  const inner = l => l.replace(/^after\s+/i, '').replace(/\s*min(utes)?$/i, '').slice(0, 5);

  // info: {id, school, className, room, session ('Morning'), rebbe, dayLong, sections: [{name, late}], students: [{first,last,code}]}
  function svgPage(info, page) {
    const secsIn = isNew(info.sections) ? info.sections : withLate(info.sections, {});
    const n = secsIn.length, g = geom(secsIn), total = pages(info.students.length);
    const studs = info.students.slice(page * ROWS, (page + 1) * ROWS);
    const t = (x, y, s, opt = '') => `<text x="${x}" y="${y}" ${opt}>${esc(s)}</text>`;
    const bottom = Y0 + Math.max(studs.length, 1) * ROW_H;
    let o = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${PAGE.w} ${PAGE.h}" class="sheet-page" font-family="Helvetica, Arial, sans-serif">`;
    o += `<rect width="${PAGE.w}" height="${PAGE.h}" fill="#fff"/>`;
    for (const [x, y] of Object.values(MARKS)) o += `<rect x="${x - MARK / 2}" y="${y - MARK / 2}" width="${MARK}" height="${MARK}" fill="#000"/>`;
    o += qrSvg(qrText(info.id, page));
    o += t(QR.x + QR.size / 2, QR.y + QR.size + 10, `${info.id} · page ${page + 1} of ${total}`, 'font-size="7" fill="#666" text-anchor="middle"');
    o += t(76, 50, info.school || 'Attendance', 'font-size="11" fill="#555"');
    o += t(76, 72, `${info.className}`, 'font-size="18" font-weight="700"');
    o += t(76, 90, `${info.session} session · ${info.rebbe}${info.room ? ' · Room ' + info.room : ''}`, 'font-size="11"');
    o += t(42, 122, info.dayLong, 'font-size="14" font-weight="700"');
    o += t(42, 140, 'Fill one bubble per section: H = here, A = absent, or when he came in (Late box). Blank = here. Erase mistakes fully.', 'font-size="8.3" fill="#666" font-style="italic"');
    o += t(34, 182, '#', 'font-size="8" font-weight="700" fill="#444"') + t(52, 182, 'Talmid', 'font-size="8" font-weight="700" fill="#444"') + t(198, 182, 'ID', 'font-size="8" font-weight="700" fill="#444"');
    g.list.forEach((s, i) => {
      const sec = secsIn[i], late = opts(sec).slice(2);
      o += t(s.cx, 158, sec.name, `font-size="${n > 3 ? 8.5 : 10}" font-weight="700" text-anchor="middle"`);
      o += t(s.xs[0], 182, 'H', 'font-size="8" font-weight="700" fill="#444" text-anchor="middle"') + t(s.xs[1], 182, 'A', 'font-size="8" font-weight="700" fill="#444" text-anchor="middle"');
      o += `<rect x="${s.box[0]}" y="162" width="${s.box[1] - s.box[0]}" height="${bottom - 162}" rx="3" fill="#fffaea" stroke="#c9a227" stroke-width="0.6"/>`;
      o += t((s.box[0] + s.box[1]) / 2, 168.5, 'LATE', 'font-size="5.5" font-weight="700" fill="#7a5300" text-anchor="middle" letter-spacing="0.5"');
      late.forEach((code, k) => {
        const label = code.length > 2 ? code.slice(2) : 'L', ls = lines(label);
        ls.forEach((ln, j) => { o += t(s.xs[k + 2], ls.length === 2 ? 176 + j * 6.5 : 182, ln, 'font-size="5.6" font-weight="700" fill="#444" text-anchor="middle"'); });
      });
      if (i) o += `<line x1="${s.x0}" y1="150" x2="${s.x0}" y2="${bottom}" stroke="#bbb" stroke-width="0.6"/>`;
    });
    o += `<line x1="30" y1="${Y0 - 2}" x2="590" y2="${Y0 - 2}" stroke="#222" stroke-width="1"/>`;
    studs.forEach((st, i) => {
      const y = rowY(i), num = page * ROWS + i + 1;
      if (i % 2) o += `<rect x="30" y="${Y0 + i * ROW_H}" width="202" height="${ROW_H}" fill="#f2f2f2"/>`;
      o += t(34, y + 3.5, num, 'font-size="9" fill="#444"');
      const name = `${st.last}, ${st.first}`;
      o += t(52, y + 4, name.length > 26 ? name.slice(0, 25) + '…' : name, 'font-size="10.5"');
      o += t(198, y + 3.5, st.code, 'font-size="8" font-family="Courier, monospace" fill="#444"');
      g.list.forEach((s, si) => opts(secsIn[si]).forEach((code, k) => {
        const x = s.xs[k], label = code.length > 2 ? inner(code.slice(2)) : code;
        o += `<circle cx="${x}" cy="${y}" r="${g.R}" fill="#fff" stroke="#222" stroke-width="0.9"/>`;
        o += t(x, y + g.R * 0.27, label, `font-size="${(label.length > 2 ? 0.5 : 0.78) * g.R}" fill="#c4c4c4" text-anchor="middle"`);
      }));
      o += `<line x1="30" y1="${Y0 + (i + 1) * ROW_H}" x2="590" y2="${Y0 + (i + 1) * ROW_H}" stroke="#ddd" stroke-width="0.5"/>`;
    });
    o += t(42, 728, 'Rebbe signature: ______________________', 'font-size="9" fill="#444"') + t(330, 728, 'Substitute: ______________________', 'font-size="9" fill="#444"');
    return o + '</svg>';
  }

  window.SheetLayout = { PAGE, MARK, MARKS, QR, ROW_H, Y0, ROWS, R, GAP, CODES, sections, rowY, bubble, pages, svgPage, qrText, geom, opts, withLate, nameOf, isNew };
})();
