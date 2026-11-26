"""Prepare the plate's chrome for plate.js from the sheet crop.

chrome.png: the sheet's chrome (rim, lip and thorns) with its alpha, the glass window cut out: the glass is drawn
by code. warp.png: for every pixel, the offset to the nearest point of the body (0 on the body), so the shader can
stretch the thorns outward (they grow) while the rim stays put.

Usage: python -I tools/prep.py ref_nav.png OUT_DIR
"""
import json, os, sys
import numpy as np
from PIL import Image
from scipy import ndimage

SRC, OUT = sys.argv[1], sys.argv[2]
GLASS = [162, 90, 708, 219]  # the glass pill on the sheet: x0, y0, x1, y1

a = np.asarray(Image.open(SRC).convert('RGB'), np.float32) / 255
H, W = a.shape[:2]
floor = 0.035
lum = a.max(2)
alpha = np.clip((lum - floor) / (1 - floor), 0, 1)
m = ndimage.binary_fill_holes(lum > 0.09)
lab, n = ndimage.label(m)
m = lab == np.argmax(np.bincount(lab.ravel())[1:]) + 1
alpha = np.where(ndimage.binary_dilation(m, iterations=2), alpha, 0)
# inside the silhouette the metal is solid: no see-through where the chrome reflects something dark
inner = ndimage.binary_erosion(m, iterations=2)
alpha = np.where(inner, 1.0, alpha)
rgb = np.where(alpha[..., None] > 1e-3, np.clip((a - floor * (1 - alpha[..., None])) / np.maximum(alpha[..., None], 1e-3), 0, 1), 0)

# cut the glass window (antialiased stadium, 1px inside the lip so the lip's inner line stays on the chrome)
yy, xx = np.mgrid[0:H, 0:W].astype(float) + 0.5
x0, y0, x1, y1 = GLASS
r = (y1 - y0) / 2
cx = np.clip(xx, x0 + r, x1 - r)
sd = np.hypot(xx - cx, yy - (y0 + r)) - r          # < 0 inside the glass
glass = np.clip(0.5 - sd, 0, 1)
alpha = alpha * (1 - glass)

Image.fromarray((np.dstack([rgb, alpha]) * 255 + 0.5).astype(np.uint8), 'RGBA').save(os.path.join(OUT, 'chrome.png'))

# body without thorns (same opening as the skin extractor), and the offset of every pixel to its nearest body point
rr = 22
body = ndimage.binary_opening(m, structure=np.hypot(*np.mgrid[-rr:rr + 1, -rr:rr + 1]) <= rr)
body = ndimage.gaussian_filter(body.astype(float), 3.0) > 0.5
_, (iy, ix) = ndimage.distance_transform_edt(~body, return_indices=True)
oy = np.clip(np.arange(H)[:, None] - iy, -127, 127)
ox = np.clip(np.arange(W)[None, :] - ix, -127, 127)
warp = np.dstack([ox + 128, oy + 128, np.zeros_like(ox)]).astype(np.uint8)
Image.fromarray(warp, 'RGB').save(os.path.join(OUT, 'warp.png'))
ys, xs = np.nonzero(body)
meta = {'W': W, 'H': H, 'glass': GLASS, 'body': [int(xs.min()), int(ys.min()), int(xs.max()), int(ys.max())]}
with open(os.path.join(OUT, 'plate_meta.js'), 'w', encoding='utf-8') as f:
    f.write('window.PLATE_META = ' + json.dumps(meta) + ';\n')
print(W, H, meta['body'])
