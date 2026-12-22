// Reads filled-in attendance sheets from photos or scanner files, right in the browser.
// 1) find the QR code (which sheet and page), 2) find the four black corner squares,
// 3) map page positions onto the photo, 4) measure how dark each bubble is.
(function () {
  const L = () => window.SheetLayout;
  const FILLED = 0.30, EMPTY = 0.14;                // darkness above the page's empty level

  // ---------- image helpers ----------
  function toGray(canvas) {
    const { width: w, height: h } = canvas;
    const d = canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, w, h).data;
    const g = new Uint8ClampedArray(w * h);
    for (let i = 0, j = 0; i < g.length; i++, j += 4) g[i] = (d[j] * 77 + d[j + 1] * 150 + d[j + 2] * 29) >> 8;
    return { g, w, h, rgba: d };
  }
  function scaled(canvas, maxSide) {
    const k = Math.min(1, maxSide / Math.max(canvas.width, canvas.height));
    if (k === 1) return { c: canvas, k };
    const c = document.createElement('canvas');
    c.width = Math.round(canvas.width * k); c.height = Math.round(canvas.height * k);
    c.getContext('2d').drawImage(canvas, 0, 0, c.width, c.height);
    return { c, k };
  }
  function otsu(g) {
    const hist = new Array(256).fill(0);
    for (const v of g) hist[v]++;
    let sum = 0; for (let i = 0; i < 256; i++) sum += i * hist[i];
    let sB = 0, wB = 0, best = 0, t = 128;
    for (let i = 0; i < 256; i++) {
      wB += hist[i]; if (!wB) continue;
      const wF = g.length - wB; if (!wF) break;
      sB += i * hist[i];
      const mB = sB / wB, mF = (sum - sB) / wF, v = wB * wF * (mB - mF) ** 2;
      if (v > best) { best = v; t = i; }
    }
    return t;
  }

  // ---------- QR ----------
  function findQR(canvas) {
    for (const side of [1400, 2200, 99999]) {
      const { c, k } = scaled(canvas, side);
      const { rgba, w, h } = toGray(c);
      const r = jsQR(rgba, w, h, { inversionAttempts: 'attemptBoth' });
      if (r) {
        const m = /^ATT2:([A-Z0-9]+):(\d+)$/.exec(r.data.trim());
        if (!m) return { error: 'This QR code is not from an attendance sheet.' };
        const p = r.location;
        const pts = [p.topLeftCorner, p.topRightCorner, p.bottomRightCorner, p.bottomLeftCorner];
        return { id: m[1], page: Number(m[2]), center: { x: pts.reduce((a, q) => a + q.x, 0) / 4 / k, y: pts.reduce((a, q) => a + q.y, 0) / 4 / k } };
      }
      if (side >= Math.max(canvas.width, canvas.height)) break;
    }
    return null;
  }

  // ---------- corner squares ----------
  function blobs(gray, thr) {
    const { g, w, h } = gray, lab = new Int32Array(w * h), parent = [0];
    const find = x => { while (parent[x] !== x) x = parent[x] = parent[parent[x]]; return x; };
    let next = 1;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (g[i] > thr) continue;
      const a = x ? lab[i - 1] : 0, b = y ? lab[i - w] : 0;
      if (!a && !b) { lab[i] = next; parent.push(next); next++; }
      else if (a && b) { const ra = find(a), rb = find(b); lab[i] = Math.min(ra, rb); if (ra !== rb) parent[Math.max(ra, rb)] = Math.min(ra, rb); }
      else lab[i] = a || b;
    }
    const st = new Map();
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const l = lab[y * w + x]; if (!l) continue;
      const r = find(l);
      let s = st.get(r);
      if (!s) st.set(r, s = { n: 0, sx: 0, sy: 0, x0: x, x1: x, y0: y, y1: y });
      s.n++; s.sx += x; s.sy += y;
      if (x < s.x0) s.x0 = x; if (x > s.x1) s.x1 = x; if (y < s.y0) s.y0 = y; if (y > s.y1) s.y1 = y;
    }
    return [...st.values()];
  }
  const quadArea = p => Math.abs(p.reduce((a, q, i) => { const r = p[(i + 1) % p.length]; return a + q.x * r.y - r.x * q.y; }, 0)) / 2;
  function orderClockwise(p) {
    const cx = p.reduce((a, q) => a + q.x, 0) / p.length, cy = p.reduce((a, q) => a + q.y, 0) / p.length;
    return p.slice().sort((a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx));
  }
  function findMarks(canvas) {
    const { c, k } = scaled(canvas, 1100);
    const gray = toGray(c);
    const thr = Math.min(otsu(gray.g), 140);
    const minA = gray.w * gray.h * 0.00012;
    const cand = blobs(gray, thr).filter(s => {
      const bw = s.x1 - s.x0 + 1, bh = s.y1 - s.y0 + 1;
      if (s.n < minA || s.x0 <= 0 || s.y0 <= 0 || s.x1 >= gray.w - 1 || s.y1 >= gray.h - 1) return false;
      if (bw > gray.w * 0.2 || bh > gray.h * 0.2) return false;
      return bw / bh > 0.4 && bw / bh < 2.5 && s.n / (bw * bh) > 0.5;
    }).map(s => ({ x: s.sx / s.n, y: s.sy / s.n, n: s.n })).sort((a, b) => b.n - a.n).slice(0, 12);
    let best = null;
    for (let a = 0; a < cand.length; a++) for (let b = a + 1; b < cand.length; b++) for (let c2 = b + 1; c2 < cand.length; c2++) for (let d = c2 + 1; d < cand.length; d++) {
      const four = [cand[a], cand[b], cand[c2], cand[d]];
      const ns = four.map(q => q.n), mean = ns.reduce((x, y) => x + y) / 4;
      if (Math.max(...ns) / Math.min(...ns) > 3) continue;
      const area = quadArea(orderClockwise(four)), ratio = area / mean;
      if (ratio < 90 || ratio > 1000) continue;
      if (!best || area > best.area) best = { four, area };
    }
    return best ? best.four.map(q => ({ x: q.x / k, y: q.y / k })) : null;
  }

  // ---------- homography (page points -> photo pixels) ----------
  function homography(src, dst) {
    const A = [], bv = [];
    for (let i = 0; i < 4; i++) {
      const [x, y] = src[i], [u, v] = dst[i];
      A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); bv.push(u);
      A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); bv.push(v);
    }
    for (let i = 0; i < 8; i++) {                       // Gaussian elimination
      let p = i; for (let r = i + 1; r < 8; r++) if (Math.abs(A[r][i]) > Math.abs(A[p][i])) p = r;
      [A[i], A[p]] = [A[p], A[i]]; [bv[i], bv[p]] = [bv[p], bv[i]];
      for (let r = 0; r < 8; r++) if (r !== i) { const f = A[r][i] / A[i][i]; for (let k = i; k < 8; k++) A[r][k] -= f * A[i][k]; bv[r] -= f * bv[i]; }
    }
    const h = bv.map((v, i) => v / A[i][i]);
    return (x, y) => { const z = h[6] * x + h[7] * y + 1; return [(h[0] * x + h[1] * y + h[2]) / z, (h[3] * x + h[4] * y + h[5]) / z]; };
  }

  // ---------- main ----------
  // Step 1: which sheet is this, and where is the page in the photo?
  function locate(canvas) {
    const qr = findQR(canvas);
    if (!qr) return { error: "Couldn't find the sheet's QR code. Make sure the whole page is in the picture, flat and in focus." };
    if (qr.error) return qr;
    const marks = findMarks(canvas);
    if (!marks) return { error: "Couldn't find the four black corner squares. Make sure all four corners are in the picture.", qr };
    // the corner nearest the QR code is the top-right one; go clockwise from there
    const ord = orderClockwise(marks);
    let tr = 0; ord.forEach((p, i) => { if (Math.hypot(p.x - qr.center.x, p.y - qr.center.y) < Math.hypot(ord[tr].x - qr.center.x, ord[tr].y - qr.center.y)) tr = i; });
    const M = L().MARKS, pagePts = [M.TR, M.BR, M.BL, M.TL];
    const imgPts = [0, 1, 2, 3].map(i => ord[(tr + i) % 4]).map(p => [p.x, p.y]);
    const H = homography(pagePts, imgPts);
    // sanity check: the QR code should land where it was printed
    const [qx, qy] = H(L().QR.x + L().QR.size / 2, L().QR.y + L().QR.size / 2);
    const scale = Math.hypot(imgPts[0][0] - imgPts[3][0], imgPts[0][1] - imgPts[3][1]) / (M.TR[0] - M.TL[0]);
    if (Math.hypot(qx - qr.center.x, qy - qr.center.y) > 25 * scale) return { error: "The sheet's corners didn't line up. Try a straighter, closer picture.", qr };
    return { id: qr.id, page: qr.page, H, gray: toGray(canvas), scale };
  }

  function sample(gray, x, y) {
    const xi = Math.round(x), yi = Math.round(y);
    if (xi < 0 || yi < 0 || xi >= gray.w || yi >= gray.h) return 255;
    return gray.g[yi * gray.w + xi];
  }
  function darkness(loc, cx, cy, R) {
    const { H, gray } = loc;
    let si = 0, ni = 0; const ring = [];
    for (let rr = 0; rr <= 0.6; rr += 0.15) for (let a = 0; a < 12; a++) {
      const t = a / 12 * 2 * Math.PI, [x, y] = H(cx + Math.cos(t) * rr * R, cy + Math.sin(t) * rr * R);
      si += sample(gray, x, y); ni++;
      if (rr === 0) break;
    }
    for (const rr of [1.35, 1.5]) for (let a = 0; a < 16; a++) {
      const t = a / 16 * 2 * Math.PI, [x, y] = H(cx + Math.cos(t) * rr * R, cy + Math.sin(t) * rr * R);
      ring.push(sample(gray, x, y));
    }
    ring.sort((a, b) => a - b);
    const bg = Math.max(ring[Math.floor(ring.length * 0.7)], 1);
    return Math.max(0, (bg - si / ni) / bg);
  }
  function crop(loc, row, s) {
    const y0 = L().Y0 + row * L().ROW_H, k = 3;
    const w = Math.round((s.x1 - s.x0) * k), h = Math.round(L().ROW_H * k);
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const ctx = c.getContext('2d'), img = ctx.createImageData(w, h);
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
      const [x, y] = loc.H(s.x0 + i / k, y0 + j / k), v = sample(loc.gray, x, y), o = (j * w + i) * 4;
      img.data[o] = img.data[o + 1] = img.data[o + 2] = v; img.data[o + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
    return c.toDataURL('image/jpeg', 0.7);
  }

  // Step 2: read every bubble. sheet = {sections: [...], students: [...]} from the server.
  function read(loc, sheet) {
    const ROWS = L().ROWS, g = L().geom(sheet.sections), secs = sheet.sections;
    const studs = sheet.students.slice(loc.page * ROWS, (loc.page + 1) * ROWS);
    const scores = studs.map((_, r) => g.list.map(s => s.xs.map(x => darkness(loc, x, L().rowY(r), g.R))));
    const flat = scores.flat(2).sort((a, b) => a - b);
    const base = flat.length ? flat[Math.floor(flat.length * 0.4)] : 0;  // most bubbles are empty
    const marks = {}, reviews = [], rows = [];
    const show = code => (code.startsWith('L:') ? code.slice(2) : code);
    studs.forEach((st, r) => {
      const row = { student: st, sections: {} };
      secs.forEach((sec, s) => {
        const name = L().nameOf(sec), codes = L().opts(sec), v = scores[r][s].map(x => x - base), all = codes.map((_, o) => o);
        const filled = all.filter(o => v[o] > FILLED), unsure = all.filter(o => v[o] > EMPTY && v[o] <= FILLED);
        let code = null;
        if (filled.length === 1 && !unsure.length) code = codes[filled[0]];
        else if (!filled.length && !unsure.length) code = 'H';               // blank = here
        if (code) { (marks[st.id] = marks[st.id] || {})[name] = code; row.sections[name] = code; }
        else {
          const f = [...filled, ...unsure].map(o => show(codes[o])).join(' + ');
          reviews.push({ student_id: st.id, section: name, filled: f, crop: crop(loc, r, g.list[s]) });
          row.sections[name] = '?';
        }
      });
      rows.push(row);
    });
    return { marks, reviews, rows };
  }

  // Turns a file (photo or multi-page PDF) into page canvases.
  async function filePages(file) {
    if (file.type === 'application/pdf' || /\.pdf$/i.test(file.name)) {
      const lib = window.pdfjsLib;
      lib.GlobalWorkerOptions.workerSrc = '/vendor/pdf.worker.min.js';
      const pdf = await lib.getDocument({ data: await file.arrayBuffer() }).promise;
      const out = [];
      for (let i = 1; i <= pdf.numPages; i++) {
        const page = await pdf.getPage(i), vp = page.getViewport({ scale: 2.2 });
        const c = document.createElement('canvas'); c.width = vp.width; c.height = vp.height;
        await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
        out.push({ canvas: c, label: `${file.name} · page ${i}` });
      }
      return out;
    }
    const img = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const k = Math.min(1, 2600 / Math.max(img.width, img.height));
    const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return [{ canvas: c, label: file.name }];
  }

  window.SheetScanner = { locate, read, filePages };
})();
