"""Optical mark recognition for attendance sheets.

Pipeline for each page image (scanner page or phone/iPad photo):
 1. Find the four ArUco corner markers -> homography to the canonical page (handles tilt,
    perspective, and upside-down pages because each corner has a unique id).
 2. Read the QR code -> sheet id + page number (which roster, class period, date).
 3. For every bubble, measure how dark it is after flattening uneven lighting.
 4. Decide each student's mark; ambiguous rows are flagged for human review.
"""
from __future__ import annotations

import io

import cv2
import numpy as np

import layout as L

SCALE = 2.0  # pixels per point in the warped page (~144 dpi)
W, H = int(L.PAGE_W * SCALE), int(L.PAGE_H * SCALE)
ARUCO = cv2.aruco.getPredefinedDictionary(cv2.aruco.DICT_4X4_50)

# Fill thresholds (fraction of dark pixels inside a bubble, after subtracting the sheet's empty baseline)
FILLED = 0.32
EMPTY = 0.12


class ScanError(Exception):
    pass


def load_pages(data: bytes, filename: str) -> list[np.ndarray]:
    """Return BGR images for every page in an uploaded file (PDF, multipage TIFF, JPG, PNG, HEIC-as-JPEG...)."""
    name = (filename or "").lower()
    if name.endswith(".pdf") or data[:4] == b"%PDF":
        import pymupdf
        out = []
        with pymupdf.open(stream=data, filetype="pdf") as doc:
            for page in doc:
                pix = page.get_pixmap(dpi=200, colorspace=pymupdf.csGRAY)
                img = np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.width)
                out.append(cv2.cvtColor(img, cv2.COLOR_GRAY2BGR))
        return out
    if name.endswith((".tif", ".tiff")):
        from PIL import Image, ImageSequence
        out = []
        with Image.open(io.BytesIO(data)) as im:
            for frame in ImageSequence.Iterator(im):
                out.append(cv2.cvtColor(np.array(frame.convert("RGB")), cv2.COLOR_RGB2BGR))
        return out
    arr = np.frombuffer(data, dtype=np.uint8)
    img = cv2.imdecode(arr, cv2.IMREAD_COLOR)
    if img is None:
        try:  # fall back to Pillow (handles more formats, EXIF orientation)
            from PIL import Image, ImageOps
            im = ImageOps.exif_transpose(Image.open(io.BytesIO(data))).convert("RGB")
            img = cv2.cvtColor(np.array(im), cv2.COLOR_RGB2BGR)
        except Exception as e:  # noqa: BLE001
            raise ScanError(f"Could not read image file ({e})")
    return [img]


def _detect_markers(gray: np.ndarray):
    h, w = gray.shape
    scale = min(1.0, 2200.0 / max(h, w))
    small = cv2.resize(gray, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA) if scale < 1 else gray
    params = cv2.aruco.DetectorParameters()
    params.cornerRefinementMethod = cv2.aruco.CORNER_REFINE_SUBPIX
    det = cv2.aruco.ArucoDetector(ARUCO, params)
    found = {}
    for img in (small, cv2.equalizeHist(small)):
        corners, ids, _ = det.detectMarkers(img)
        if ids is not None:
            for cs, i in zip(corners, ids.flatten()):
                if int(i) in L.MARKERS and int(i) not in found:
                    found[int(i)] = cs.reshape(4, 2) / scale
        if len(found) == 4:
            break
    return found


def warp_page(img: np.ndarray) -> np.ndarray:
    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY) if img.ndim == 3 else img
    found = _detect_markers(gray)
    if len(found) < 3:
        raise ScanError(f"Found {len(found)} of 4 corner squares. Make sure the whole page is in the photo, "
                        "flat, and well lit.")
    src, dst = [], []
    for mid, pts in found.items():
        src.extend(pts.tolist())
        dst.extend([(x * SCALE, y * SCALE) for x, y in L.marker_corners(mid)])
    Hm, _ = cv2.findHomography(np.float32(src), np.float32(dst), cv2.RANSAC, 6.0)
    if Hm is None:
        raise ScanError("Could not align the page.")
    return cv2.warpPerspective(gray, Hm, (W, H), flags=cv2.INTER_LINEAR, borderValue=255)


def read_qr(warped: np.ndarray, original: np.ndarray | None = None) -> str | None:
    det = cv2.QRCodeDetector()
    x, y = L.QR_POS
    pad = 14
    x0, y0 = int((x - pad) * SCALE), max(0, int((y - pad) * SCALE))
    x1, y1 = int((x + L.QR_SIZE + pad) * SCALE), int((y + L.QR_SIZE + pad) * SCALE)
    crop = warped[y0:y1, x0:x1]
    candidates = [crop, cv2.resize(crop, None, fx=2, fy=2, interpolation=cv2.INTER_CUBIC)]
    _, bw = cv2.threshold(crop, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
    candidates.append(bw)
    for c in candidates:
        try:
            txt, _, _ = det.detectAndDecode(c)
        except cv2.error:
            txt = ""
        if txt and txt.startswith("ATT1:"):
            return txt
    if original is not None:
        try:
            ok, texts, _, _ = det.detectAndDecodeMulti(original)
            if ok:
                for t in texts:
                    if t.startswith("ATT1:"):
                        return t
        except cv2.error:
            pass
    return None


def parse_qr(txt: str) -> tuple[str, int]:
    _, sheet_id, page = txt.split(":")
    return sheet_id, int(page)


def _darkness_map(warped: np.ndarray) -> np.ndarray:
    """Binary map (float 0/1) of 'ink', robust to shadows and uneven lighting."""
    g = cv2.GaussianBlur(warped, (3, 3), 0).astype(np.float32)
    bg = cv2.dilate(g, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (41, 41)))  # remove ink -> paper brightness
    bg = cv2.GaussianBlur(bg, (61, 61), 0)
    norm = g / np.maximum(bg, 1.0)
    return (norm < 0.62).astype(np.float32)


def _bubble_fill(dark: np.ndarray, x: float, y: float, r: float) -> float:
    cx, cy, rr = x * SCALE, y * SCALE, r * SCALE * 0.72
    x0, x1 = int(cx - rr - 1), int(cx + rr + 2)
    y0, y1 = int(cy - rr - 1), int(cy + rr + 2)
    patch = dark[y0:y1, x0:x1]
    yy, xx = np.mgrid[y0:y1, x0:x1]
    mask = (xx - cx) ** 2 + (yy - cy) ** 2 <= rr * rr
    return float(patch[mask].mean()) if mask.any() else 0.0


def decide(fills: list[float], codes: list[str], blank_means: str) -> tuple[str, bool, str]:
    """Return (code, flagged, reason). `fills` are baseline-corrected."""
    order = np.argsort(fills)[::-1]
    top, second = fills[order[0]], (fills[order[1]] if len(fills) > 1 else 0.0)
    best = codes[order[0]]
    if top < EMPTY:
        if blank_means:
            return blank_means, False, ""
        return "", True, "No bubble filled"
    if top >= FILLED and second < EMPTY:
        return best, False, ""
    if second >= FILLED or (second >= EMPTY and top - second < 0.25):
        return best, True, "More than one bubble marked"
    if top - second >= 0.18:
        return best, top < FILLED * 0.75, "Light mark" if top < FILLED * 0.75 else ""
    return best, True, "Unclear mark"


def read_page(warped: np.ndarray, tpl: dict, n_students: int, start, page_no: int) -> list[dict]:
    lay = L.sheet_layout(tpl, n_students, start)
    dark = _darkness_map(warped)
    codes = [s["code"] for s in tpl["statuses"]]
    rows = L.page_rows(lay, n_students, page_no)
    raw = []
    for idx, cy in rows:
        raw.append([[_bubble_fill(dark, x, cy, lay["radius"]) for x in g["xs"]] for g in lay["groups"]])
    # Baseline: printed outline/letter residue in an empty bubble. Use a low percentile of all bubbles.
    flat = [v for r in raw for g in r for v in g]
    baseline = float(np.percentile(flat, 20)) if flat else 0.0
    baseline = min(baseline, 0.1)
    out = []
    for (idx, cy), groups in zip(rows, raw):
        for g, fills in zip(lay["groups"], groups):
            adj = [max(0.0, f - baseline) for f in fills]
            code, flagged, reason = decide(adj, codes, tpl.get("blank_means", ""))
            out.append({"index": idx, "day": g["day"], "segment": g.get("segment", ""), "code": code, "flagged": flagged, "reason": reason,
                        "fills": [round(f, 3) for f in adj], "y": cy})
    return out


def row_crop(warped: np.ndarray, y: float, row_height: float) -> bytes:
    y0 = int((y - row_height * 0.75) * SCALE)
    y1 = int((y + row_height * 0.75) * SCALE)
    crop = warped[max(0, y0):y1, int(L.LEFT * SCALE) - 10:int(L.RIGHT * SCALE) + 10]
    ok, buf = cv2.imencode(".jpg", crop, [cv2.IMWRITE_JPEG_QUALITY, 80])
    return buf.tobytes()
