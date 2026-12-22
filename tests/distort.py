import sys, cv2, numpy as np
D = sys.argv[1]; img = cv2.imread(D + 'clean.png'); h, w = img.shape[:2]
rng = np.random.default_rng(1)
def place(img, W, H, dst, bg=(90, 110, 130), shade=True, blur=1.2, noise=6, q=80):
    M = cv2.getPerspectiveTransform(np.float32([[0,0],[w,0],[w,h],[0,h]]), np.float32(dst))
    out = np.full((H, W, 3), bg, np.uint8)
    warped = cv2.warpPerspective(img, M, (W, H), borderValue=bg)
    mask = cv2.warpPerspective(np.full((h, w), 255, np.uint8), M, (W, H))
    out[mask > 0] = warped[mask > 0]
    if shade:
        g = np.linspace(0.75, 1.05, W)[None, :, None] * np.linspace(1.0, 0.85, H)[:, None, None]
        out = np.clip(out * g, 0, 255).astype(np.uint8)
    if blur: out = cv2.GaussianBlur(out, (0, 0), blur)
    out = np.clip(out + rng.normal(0, noise, out.shape), 0, 255).astype(np.uint8)
    return out
cv2.imwrite(D + 'a_scanner.jpg', cv2.resize(img, (int(w * 150 / 200), int(h * 150 / 200))), [cv2.IMWRITE_JPEG_QUALITY, 85])
cv2.imwrite(D + 'b_phone.jpg', place(img, 1500, 2000, [[180,150],[1350,220],[1420,1850],[90,1790]]), [cv2.IMWRITE_JPEG_QUALITY, 80])
cv2.imwrite(D + 'c_upside.jpg', place(img, 1500, 2000, [[1380,1880],[150,1820],[200,140],[1320,190]]), [cv2.IMWRITE_JPEG_QUALITY, 80])
cv2.imwrite(D + 'd_sideways.jpg', place(img, 2000, 1500, [[1880,120],[1900,1400],[160,1380],[120,140]], bg=(40,40,40)), [cv2.IMWRITE_JPEG_QUALITY, 75])
cv2.imwrite(D + 'e_small.jpg', place(img, 1100, 1450, [[120,90],[990,130],[1010,1380],[80,1340]], blur=1.6, noise=9), [cv2.IMWRITE_JPEG_QUALITY, 70])
