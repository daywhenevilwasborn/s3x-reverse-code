"""The Office stage buttons as live parts (26.11, Lelouch through the Eye: «чтобы всё живое было»): the microphone,
stop, «запустить» and the Лливель / Eye switch, for lib/live-controls.ts, the way prep-parts.py prepares the buttons.

Source: the approved scene pictures cut by ../scene-parts.py at twice their size (SCENE_SCALE=2) — the idle picture
of each button is its chrome. For every part:
  live-<part>.png       the chrome with its alpha; inside the glass window only what is drawn ON the glass stays (the
                        microphone, the stop square, the spade and the two eyes): the glass itself is code;
  live-<part>-warp.png  offset of every pixel to the nearest body point (the thorns stretch, the rim stays);
and live-persona-knobs.png: Лливель's violet knob and the Eye's white knob, side by side, laid out like live-knobs.png
(the bubble's radius KR in a KS square), so the shader's toggle knob takes them.

The glass windows were read from luminance profiles of the 2x pictures (the glass is the flat grey inside the lip).
The microphone's window is a square: a stadium as wide as it is high is the circle (the shader needs no other shape).
'body' is the box the element covers (as in the picture skin), not the opened silhouette: the warp uses that one.

Usage: SCENE_SCALE=2 python -I ../scene-parts.py SHEETS TMP && python -I prep-scene.py TMP OUT_ASSETS_DIR
"""
import json, os, sys
import numpy as np
from PIL import Image
from scipy import ndimage

SRC, OUT = sys.argv[1], sys.argv[2]
geo = json.load(open(os.path.join(SRC, 'scene-parts.json'), encoding='utf-8'))
m = geo['mic']
c, r = m['size'] / 2, m['body'] / 2
PARTS = {  # part: (picture, glass x0 y0 x1 y1, body box)
    'mic': ('mic-off.png', [round(c - 0.83 * r)] * 2 + [round(c + 0.83 * r)] * 2, [round(c - r)] * 2 + [round(c + r)] * 2),
    'stop': ('stop-idle.png', [108, 24, 410, 156], geo['stop']['body']),
    'play': ('play-idle.png', [106, 34, 410, 166], geo['play']['body']),
    'persona': ('persona-rail.png', [118, 76, 874, 196], geo['persona']['body']),
}
KS, KR = 144, 45

meta = {}
for name, (pic, glass, body_box) in PARTS.items():
    a = np.asarray(Image.open(os.path.join(SRC, pic)).convert('RGBA'), np.float32) / 255
    H, W = a.shape[:2]
    rgb, al = a[..., :3], a[..., 3]
    yy, xx = np.mgrid[0:H, 0:W].astype(float) + 0.5
    x0, y0, x1, y1 = glass
    gr = (y1 - y0) / 2
    cx = np.clip(xx, x0 + gr, x1 - gr)
    sd = np.hypot(xx - cx, yy - (y0 + gr)) - gr
    inside = np.clip(0.5 - sd, 0, 1)
    # what is drawn on the glass: brighter than the glass around it
    lum = rgb.max(2)
    bg = ndimage.median_filter(lum, size=31)
    if name == 'persona':
        # the spade and the two eyes must read over any glass, the white lit one too (26.11, Lelouch: «глаза стерты,
        # пики не видно»): brighter silver lines with a dark halo round them
        decor = ndimage.gaussian_filter(np.clip((lum - bg - 0.03) / 0.14, 0, 1), 0.5)
        # only what lies well inside the glass: the lip's own light along the edge is not drawing
        decor *= np.clip((-sd - 12) / 6, 0, 1)
        shadow = np.clip(ndimage.gaussian_filter(ndimage.maximum_filter(decor, size=7), 2.5) * 1.1, 0, 0.85)
        lines = np.clip(rgb * 1.25 + 0.12, 0, 1)
        A = decor + shadow * (1 - decor)
        dark = np.array([0.02, 0.02, 0.035])
        drgb = np.where(A[..., None] > 1e-3, (lines * decor[..., None] + dark * (shadow * (1 - decor))[..., None]) / np.maximum(A, 1e-3)[..., None], 0)
    else:
        # the microphone, stop and start get crisp icons from the page (components/scene-buttons.tsx): their glass is
        # clear of the sheet's faint ones
        A = np.zeros_like(lum)
        drgb = rgb
    alpha = al * (1 - inside) + A * inside
    out_rgb = rgb * (1 - inside[..., None]) + drgb * inside[..., None]
    Image.fromarray((np.dstack([out_rgb, np.clip(alpha, 0, 1)]) * 255 + 0.5).astype(np.uint8), 'RGBA').save(os.path.join(OUT, f'live-{name}.png'), optimize=True)
    # the silhouette without its thorns, and every pixel's offset to it
    sil = ndimage.binary_fill_holes(al > 0.3)
    lab, _ = ndimage.label(sil)
    sil = lab == np.argmax(np.bincount(lab.ravel())[1:]) + 1
    rr = max(6, round(H * 0.073))
    body = ndimage.binary_opening(sil, structure=np.hypot(*np.mgrid[-rr:rr + 1, -rr:rr + 1]) <= rr)
    body = ndimage.gaussian_filter(body.astype(float), 3.0) > 0.5
    _, (iy, ix) = ndimage.distance_transform_edt(~body, return_indices=True)
    oy = np.clip(np.arange(H)[:, None] - iy, -127, 127)
    ox = np.clip(np.arange(W)[None, :] - ix, -127, 127)
    Image.fromarray(np.dstack([ox + 128, oy + 128, np.zeros_like(ox)]).astype(np.uint8), 'RGB').save(os.path.join(OUT, f'live-{name}-warp.png'), optimize=True)
    meta[name] = {'W': W, 'H': H, 'glass': glass, 'body': [int(v) for v in body_box]}
    print(f'{name:8s} {W}x{H} glass {glass} body {meta[name]["body"]}')


def knob(pic):
    k = Image.open(os.path.join(SRC, pic)).convert('RGBA')
    rad = k.width / 2 / 1.08  # scene-parts.py cuts a knob 1.08 radii around its centre
    n = round(k.width * KR / rad)
    k = k.resize((n, n), Image.LANCZOS)
    out = Image.new('RGBA', (KS, KS))
    out.paste(k, ((KS - n) // 2, (KS - n) // 2))
    return out, rad


kl, rad_l = knob('knob-llivel.png')
ke, rad_e = knob('knob-eye.png')
sheet = Image.new('RGBA', (KS * 2, KS))
sheet.paste(kl, (0, 0))
sheet.paste(ke, (KS, 0))
sheet.save(os.path.join(OUT, 'live-persona-knobs.png'), optimize=True)
p = geo['persona']
meta['persona']['knob'] = {'radius': round((rad_l + rad_e) / 2, 1), 'from': p['llivel'][0], 'to': p['eye'][0], 'y': round((p['llivel'][1] + p['eye'][1]) / 2)}
print('persona knob', meta['persona']['knob'])

with open(os.path.join(OUT, 'live-scene.json'), 'w', encoding='utf-8') as f:
    json.dump(meta, f, indent=1)
