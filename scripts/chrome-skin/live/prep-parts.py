"""Prepare the live controls (buttons, chips, toggles) for lib/live-controls.ts from the owner's UI sheets.

For every part, like prep.py does for the menu plate:
  live-<part>.png       the sheet's chrome (rim, lip and thorns) with its alpha, the glass window cut out: the glass
                        is drawn by code;
  live-<part>-warp.png  for every pixel, the offset to the nearest point of the body (0 on the body), so the shader
                        can stretch the thorns outward while the rim stays put.
The toggle also gets live-knobs.png: its knob off (a glass bubble in a chrome ring) and on (the lit pearl with its
glow), cut from the two toggles of the sheet, side by side, the bubble at the same size in both.
live-parts.json holds each part's size, glass window and body, in the texture's pixels.

The crops are the ones scripts/chrome-skin/extract.py uses (full size here); the glass windows were measured on the
sheet from luminance profiles (the glass is the flat grey inside the lip's inner line).

Usage: python -I prep-parts.py SHEETS_DIR OUT_ASSETS_DIR
"""
import json, os, sys
import numpy as np
from PIL import Image
from scipy import ndimage

SRC, OUT = sys.argv[1], sys.argv[2]
SHEET = 'sheet_controls.jpg'
PARTS = {  # name: (crop y, x, w, h on the sheet, glass x0 y0 x1 y1 inside the padded crop)
    'btn': ((86, 107, 828, 301), [168, 88, 667, 231]),
    'btn-thin': ((457, 117, 826, 139), [146, 41, 692, 120]),
    'chip': ((947, 176, 402, 150), [78, 40, 326, 120]),
    'toggle': ((445, 1797, 394, 164), [76, 43, 329, 130]),
}
PAD = 8
FLOOR = 0.035
# the toggle's knobs: (crop, bubble centre inside the padded crop, bubble radius)
KNOB_OFF = ((445, 1797, 394, 164), (121, 88), 45)
KNOB_ON = ((431, 2219, 395, 190), (290, 101), 46)
KS = 144  # one knob sprite is KS x KS, the bubble's radius in it is KR
KR = 45

sheet = np.asarray(Image.open(os.path.join(SRC, SHEET)).convert('RGB'), np.float32) / 255


def crop(box):
    y, x, w, h = box
    return sheet[max(0, y - PAD):y + h + PAD, max(0, x - PAD):x + w + PAD]


meta = {}
for name, (box, glass_box) in PARTS.items():
    a = crop(box)
    H, W = a.shape[:2]
    lum = a.max(2)
    alpha = np.clip((lum - FLOOR) / (1 - FLOOR), 0, 1)
    m = ndimage.binary_fill_holes(lum > 0.09)
    lab, _ = ndimage.label(m)
    m = lab == np.argmax(np.bincount(lab.ravel())[1:]) + 1
    alpha = np.where(ndimage.binary_dilation(m, iterations=2), alpha, 0)
    # inside the silhouette the metal is solid: no see-through where the chrome reflects something dark
    alpha = np.where(ndimage.binary_erosion(m, iterations=2), 1.0, alpha)
    rgb = np.where(alpha[..., None] > 1e-3, np.clip((a - FLOOR * (1 - alpha[..., None])) / np.maximum(alpha[..., None], 1e-3), 0, 1), 0)
    # cut the glass window: an antialiased stadium
    yy, xx = np.mgrid[0:H, 0:W].astype(float) + 0.5
    x0, y0, x1, y1 = glass_box
    r = (y1 - y0) / 2
    cx = np.clip(xx, x0 + r, x1 - r)
    sd = np.hypot(xx - cx, yy - (y0 + r)) - r
    alpha = alpha * (1 - np.clip(0.5 - sd, 0, 1))
    Image.fromarray((np.dstack([rgb, alpha]) * 255 + 0.5).astype(np.uint8), 'RGBA').save(os.path.join(OUT, f'live-{name}.png'), optimize=True)
    # body without thorns, and the offset of every pixel to its nearest body point
    rr = max(6, round(H * 0.073))
    body = ndimage.binary_opening(m, structure=np.hypot(*np.mgrid[-rr:rr + 1, -rr:rr + 1]) <= rr)
    body = ndimage.gaussian_filter(body.astype(float), 3.0) > 0.5
    _, (iy, ix) = ndimage.distance_transform_edt(~body, return_indices=True)
    oy = np.clip(np.arange(H)[:, None] - iy, -127, 127)
    ox = np.clip(np.arange(W)[None, :] - ix, -127, 127)
    Image.fromarray(np.dstack([ox + 128, oy + 128, np.zeros_like(ox)]).astype(np.uint8), 'RGB').save(os.path.join(OUT, f'live-{name}-warp.png'), optimize=True)
    ys, xs = np.nonzero(body)
    meta[name] = {'W': W, 'H': H, 'glass': glass_box, 'body': [int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1]}
    print(f'{name:9s} {W}x{H} body {meta[name]["body"]} glass {glass_box}')


def knob(spec, lit):
    box, (cx, cy), rb = spec
    a = crop(box)
    s = KR / rb
    half = KS / 2 / s
    patch = Image.fromarray((a * 255 + 0.5).astype(np.uint8)).crop((round(cx - half), round(cy - half), round(cx + half), round(cy + half)))
    p = np.asarray(patch.resize((KS, KS), Image.LANCZOS), np.float32) / 255
    yy, xx = np.mgrid[0:KS, 0:KS].astype(float) + 0.5
    d = np.hypot(xx - KS / 2, yy - KS / 2)
    inside = np.clip((KR + 1.5 - d) / 3, 0, 1)
    if not lit:
        return np.dstack([p, inside])
    # the lit pearl glows past its edge: outside the bubble keep only the light over the dark glass, as white haze
    lum = p.max(2)
    glow = np.clip((lum - 0.3) / 0.7, 0, 1) * np.clip((KS / 2 - d) / (KS / 2 - KR), 0, 1)
    al = np.maximum(inside, glow)
    rgb = p * inside[..., None] + np.array([0.93, 0.95, 1.0]) * (1 - inside[..., None])
    return np.dstack([rgb, al])


knobs = np.hstack([knob(KNOB_OFF, False), knob(KNOB_ON, True)])
Image.fromarray((np.clip(knobs, 0, 1) * 255 + 0.5).astype(np.uint8), 'RGBA').save(os.path.join(OUT, 'live-knobs.png'), optimize=True)
meta['knobs'] = {'size': KS, 'radius': KR}

with open(os.path.join(OUT, 'live-parts.json'), 'w', encoding='utf-8') as f:
    json.dump(meta, f, indent=1)
print('knobs', knobs.shape)
