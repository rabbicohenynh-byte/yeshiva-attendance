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
  const bubble = (row, sec, opt, n) => ({ x: sections(n)[sec].cx + (opt - 1) * GAP, y: rowY(row) });
  const pages = nStudents => Math.max(1, Math.ceil(nStudents / ROWS));

  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const qrText = (id, page) => `ATT2:${id}:${page}`;

  function qrSvg(text) {
    const q = qrcode(0, 'M'); q.addData(text); q.make();
    const n = q.getModuleCount(), m = QR.size / n;
    let d = '';
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) d += `M${(QR.x + c * m).toFixed(2)} ${(QR.y + r * m).toFixed(2)}h${m.toFixed(2)}v${m.toFixed(2)}h-${m.toFixed(2)}z`;
    return `<path d="${d}" fill="#000"/>`;
  }

  // info: {id, school, className, grade, room, session ('Morning'), rebbe, dayLong, sections: [..], students: [{first,last,code}]}
  function svgPage(info, page) {
    const n = info.sections.length, secs = sections(n), total = pages(info.students.length);
    const studs = info.students.slice(page * ROWS, (page + 1) * ROWS);
    const t = (x, y, s, opt = '') => `<text x="${x}" y="${y}" ${opt}>${esc(s)}</text>`;
    let o = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${PAGE.w} ${PAGE.h}" class="sheet-page" font-family="Helvetica, Arial, sans-serif">`;
    o += `<rect width="${PAGE.w}" height="${PAGE.h}" fill="#fff"/>`;
    for (const [x, y] of Object.values(MARKS)) o += `<rect x="${x - MARK / 2}" y="${y - MARK / 2}" width="${MARK}" height="${MARK}" fill="#000"/>`;
    o += qrSvg(qrText(info.id, page));
    o += t(QR.x + QR.size / 2, QR.y + QR.size + 10, `${info.id} · page ${page + 1} of ${total}`, 'font-size="7" fill="#666" text-anchor="middle"');
    o += t(76, 50, info.school || 'Attendance', 'font-size="11" fill="#555"');
    o += t(76, 72, `${info.className}${info.grade ? ' · Grade ' + info.grade : ''}`, 'font-size="18" font-weight="700"');
    o += t(76, 90, `${info.session} session · ${info.rebbe}${info.room ? ' · Room ' + info.room : ''}`, 'font-size="11"');
    o += t(42, 122, info.dayLong, 'font-size="14" font-weight="700"');
    o += t(42, 140, 'Fill one bubble per section: H = here, A = absent, L = late. Leave blank = here. To fix a mistake, erase fully.', 'font-size="8.5" fill="#666" font-style="italic"');
    // header
    o += t(34, 182, '#', 'font-size="8" font-weight="700" fill="#444"') + t(54, 182, 'Talmid', 'font-size="8" font-weight="700" fill="#444"') + t(226, 182, 'ID', 'font-size="8" font-weight="700" fill="#444"');
    secs.forEach((s, i) => {
      o += t(s.cx, 164, info.sections[i], `font-size="${n > 3 ? 8.5 : 10}" font-weight="700" text-anchor="middle"`);
      CODES.forEach((c, k) => { o += t(s.cx + (k - 1) * GAP, 182, c, 'font-size="8" font-weight="700" fill="#444" text-anchor="middle"'); });
      if (i) o += `<line x1="${s.x0}" y1="154" x2="${s.x0}" y2="${Y0 + Math.max(studs.length, 1) * ROW_H}" stroke="#bbb" stroke-width="0.6"/>`;
    });
    o += `<line x1="30" y1="${Y0 - 2}" x2="590" y2="${Y0 - 2}" stroke="#222" stroke-width="1"/>`;
    studs.forEach((st, i) => {
      const y = rowY(i), num = page * ROWS + i + 1;
      if (i % 2) o += `<rect x="30" y="${Y0 + i * ROW_H}" width="252" height="${ROW_H}" fill="#f2f2f2"/>`;
      o += t(34, y + 3.5, num, 'font-size="9" fill="#444"');
      const name = `${st.last}, ${st.first}`;
      o += t(54, y + 4, name.length > 30 ? name.slice(0, 29) + '…' : name, 'font-size="10.5"');
      o += t(226, y + 3.5, st.code, 'font-size="8" font-family="Courier, monospace" fill="#444"');
      secs.forEach((s, si) => CODES.forEach((c, k) => {
        const b = bubble(i, si, k, n);
        o += `<circle cx="${b.x}" cy="${b.y}" r="${R}" fill="#fff" stroke="#222" stroke-width="0.9"/>`;
        o += t(b.x, b.y + 2.6, c, 'font-size="7" fill="#c8c8c8" text-anchor="middle"');
      }));
      o += `<line x1="30" y1="${Y0 + (i + 1) * ROW_H}" x2="590" y2="${Y0 + (i + 1) * ROW_H}" stroke="#ddd" stroke-width="0.5"/>`;
    });
    o += t(42, 728, 'Rebbe signature: ______________________', 'font-size="9" fill="#444"') + t(330, 728, 'Substitute: ______________________', 'font-size="9" fill="#444"');
    return o + '</svg>';
  }

  window.SheetLayout = { PAGE, MARK, MARKS, QR, ROW_H, Y0, ROWS, R, GAP, CODES, sections, rowY, bubble, pages, svgPage, qrText };
})();
