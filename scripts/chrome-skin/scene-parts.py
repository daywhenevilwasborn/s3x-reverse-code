"""Cut the Office stage buttons out of Lelouch's three button sheets (26.11, D:\\S3X_Branding\\reverse_ui), the parts he
chose from each:
  sheet_scene_mic.jpg       the microphone: off, hover (lit silver), listening (blue glass with rings of light)
  sheet_scene_playstop.jpg  stop (dark, red glass, pressed) and start (dark, lit, liquid light pouring in)
  sheet_scene_persona.jpg   who answers: Лливель (violet glass, knob left) / the Eye (white knob, eyes on the right)

The states of a button are cut around the same body (the round glass of the microphone, the capsule of stop/start)
so they lie exactly on each other and cross-fade. The switch is rebuilt so its knob can slide: the rail is the Eye
picture with its knob taken out (the glass between the two ends filled row by row), the violet glass is a layer of
its own, and each knob is a disc of its own.

Inside the bodies the picture is opaque (the stage behind must not show through the glass); outside, the chrome is
made denser and the JPEG haze dropped. Pictures at 2x the size they are shown at.

Usage: python -I scene-parts.py SHEETS_DIR OUT_DIR
"""
import json, os, sys
import numpy as np
from PIL import Image
from scipy import ndimage

SRC, OUT = sys.argv[1], sys.argv[2]
# SCENE_SCALE=2: the same cut at twice the size, the source of the live scene buttons (live/prep-scene.py)
SCALE = float(os.environ.get('SCENE_SCALE', '1'))
os.makedirs(OUT, exist_ok=True)
FLOOR = 0.035
_sheets = {}


def sheet(name):
    if name not in _sheets:
        _sheets[name] = np.asarray(Image.open(os.path.join(SRC, name)).convert('RGB'), np.float32) / 255.0
    return _sheets[name]


def crop(name, x0, y0, x1, y1, keep_center=True):
    """A box of the sheet; with keep_center, only the shapes touching the box's middle third stay (a neighbour's ring
    or glow caught at the edge is blacked out)."""
    a = sheet(name)
    c = a[max(0, y0):y1, max(0, x0):x1].copy()
    if keep_center:
        lab, n = ndimage.label(ndimage.binary_dilation(c.max(axis=2) > 0.06, iterations=3))
        if n > 1:
            h, w = lab.shape
            mid = lab[h // 3:2 * h // 3, w // 3:2 * w // 3]
            keep = [i for i in np.unique(mid) if i]
            c = np.where(np.isin(lab, keep)[..., None], c, 0)
    return c


def solid(rgb, body, haze=0.07):
    lum = rgb.max(axis=2)
    a = np.clip((lum - FLOOR) / (1 - FLOOR), 0, 1)
    pre = np.clip(rgb - FLOOR * (1 - a[..., None]), 0, 1)
    t = np.clip((a - 0.15) / 0.3, 0, 1)
    boost = a * (1 + 1.3 * t * t * (3 - 2 * t))
    boost = np.where(a < haze, 0, boost)
    w = ndimage.gaussian_filter(body.astype(np.float32), 1.0)
    A = np.clip(np.maximum(boost, w), 0, 1)
    straight = np.where(A[..., None] > 1e-3, np.clip(pre / np.maximum(A[..., None], 1e-3), 0, 1), 0)
    return np.dstack([straight, A])


def resize(arr, w, h):
    pre = arr[..., :3] * arr[..., 3:4]
    out = [np.asarray(Image.fromarray(pre[..., c].astype(np.float32), 'F').resize((w, h), Image.LANCZOS)) for c in range(3)]
    al = np.clip(np.asarray(Image.fromarray(arr[..., 3].astype(np.float32), 'F').resize((w, h), Image.LANCZOS)), 0, 1)
    pre = np.clip(np.dstack(out), 0, 1)
    straight = np.where(al[..., None] > 1e-3, np.clip(pre / np.maximum(al[..., None], 1e-3), 0, 1), 0)
    return np.dstack([straight, al])


def save(arr, name):
    Image.fromarray((np.clip(arr, 0, 1) * 255 + 0.5).astype(np.uint8), 'RGBA').save(os.path.join(OUT, name), optimize=True)


def stadium(H, W, x0, y0, x1, y1):
    yy, xx = np.mgrid[0:H, 0:W]
    rad, cy = (y1 - y0) / 2, (y0 + y1) / 2
    m = (np.abs(yy - cy) <= rad) & (xx >= x0 + rad) & (xx <= x1 - rad)
    m |= (xx - (x0 + rad)) ** 2 + (yy - cy) ** 2 <= rad * rad
    m |= (xx - (x1 - rad)) ** 2 + (yy - cy) ** 2 <= rad * rad
    return m


def capsule_box(lum):
    """The capsule of a stop/start/switch picture: its height read in the middle columns (the rim is the brightest
    thing there), its ends from the glass run through the middle rows (median, so thin spikes do not count)."""
    H, W = lum.shape
    tops, bots = [], []
    for x in range(int(W * 0.42), int(W * 0.58), 3):
        c = lum[:, x]
        ys = np.nonzero(c > 0.5 * c.max())[0]
        tops.append(ys.min())
        bots.append(ys.max() + 1)
    y0, y1 = int(np.median(tops)), int(np.median(bots))
    bh = y1 - y0
    x0s, x1s = [], []
    for y in range(y0 + bh // 4, y1 - bh // 4, 2):
        r = lum[y] > 0.08
        cx = W // 2
        if not r[cx]:
            continue
        run = np.nonzero(~r[:cx])[0]
        x0s.append(run.max() + 1 if len(run) else 0)
        run = np.nonzero(~r[cx:])[0]
        x1s.append(cx + run.min() if len(run) else W)
    return int(np.median(x0s)), y0, int(np.median(x1s)), y1


def disc_box(lum):
    """The round body of a microphone: the filled bright outline opened with a disc that cuts the four spikes."""
    m = ndimage.binary_fill_holes(lum > 0.4)
    lab, n = ndimage.label(m)
    h, w = m.shape
    m = lab == lab[h // 2, w // 2] if lab[h // 2, w // 2] else m
    r = max(6, int(min(m.shape) * 0.12))
    m = ndimage.binary_opening(m, structure=np.hypot(*np.mgrid[-r:r + 1, -r:r + 1]) <= r)
    ys, xs = np.nonzero(m)
    return xs.min(), ys.min(), xs.max() + 1, ys.max() + 1


geo = {}

# ---- the microphone: three states centred on the glass, cut as squares big enough for the rings of light
MIC = 'sheet_scene_mic.jpg'
mic_boxes = {'off': (290, 80, 720, 505), 'hover': (1150, 65, 1600, 520), 'on': (1850, 0, 2650, 815)}
cuts = {}
for st, (x0, y0, x1, y1) in mic_boxes.items():
    c = crop(MIC, x0, y0, x1, y1, keep_center=st != 'on')
    if st == 'on':
        # the rings are separate shapes around the button: keep them, they are the listening light
        cx, cy = (x1 - x0) // 2, (y1 - y0) // 2
        bb = disc_box(np.where(np.hypot(*np.mgrid[-cy:c.shape[0] - cy, -cx:c.shape[1] - cx]) < 210, c.max(axis=2), 0))
    else:
        bb = disc_box(c.max(axis=2))
    cuts[st] = (c, bb)
D = int(np.median([bb[2] - bb[0] for _, bb in cuts.values()]))
HALF = 2.1  # the square is HALF body diameters across (room for the rings)
OUT_D = round(88 * SCALE)  # the body's diameter in the output picture (44 css px at 2x)
size = round(OUT_D * HALF)
for st, (c, bb) in cuts.items():
    cx, cy = (bb[0] + bb[2]) / 2, (bb[1] + bb[3]) / 2
    d = (bb[2] - bb[0] + bb[3] - bb[1]) / 2
    half = d * HALF / 2
    big = np.zeros((c.shape[0] + 800, c.shape[1] + 800, 3), np.float32)
    big[400:400 + c.shape[0], 400:400 + c.shape[1]] = c
    n = int(round(2 * half))
    y0_, x0_ = int(round(400 + cy - half)), int(round(400 + cx - half))
    sq = big[y0_:y0_ + n, x0_:x0_ + n]
    yy, xx = np.mgrid[0:n, 0:n]
    body = np.hypot(yy - n / 2, xx - n / 2) < d / 2 - 1
    rgba = solid(sq, body)
    rgba[..., 3] *= np.clip(n / 2 - np.hypot(yy - n / 2, xx - n / 2), 0, 1)
    save(resize(rgba, size, size), f'mic-{st}.png')
geo['mic'] = {'size': size, 'body': OUT_D}
print('mic', geo['mic'], 'sheet diameter', D)

# ---- stop and start: three states each, cut around the dark capsule's box
PS = 'sheet_scene_playstop.jpg'
rows = {
    'stop': [('idle', (110, 480, 945, 790)), ('on', (950, 480, 1805, 790)), ('press', (1810, 482, 2645, 790))],
    'play': [('idle', (110, 830, 945, 1155)), ('hover', (950, 830, 1805, 1155)), ('pour', (1810, 800, 2645, 1185))],
}
CAP_H = round(88 * SCALE)  # the capsule's height in the output picture
for name, states in rows.items():
    raw = [(st, crop(PS, *b)) for st, b in states]
    dark = capsule_box(raw[0][1].max(axis=2))
    dw, dh = dark[2] - dark[0], dark[3] - dark[1]
    # margins around the capsule: as much as the dark picture has
    ml, mt = dark[0], dark[1]
    mr, mb = raw[0][1].shape[1] - dark[2], raw[0][1].shape[0] - dark[3]
    outs = []
    for (st, c), (_, b) in zip(raw, states):
        lum = c.max(axis=2)
        # the capsule height is read in each picture; its middle follows the picture's own middle (a lit picture's glow
        # joins the capsule to the claws, so its ends are not read directly)
        H_, W_ = lum.shape
        tops, bots = [], []
        for x in range(int(W_ * 0.42), int(W_ * 0.58), 3):
            col = lum[:, x]
            ys = np.nonzero(col > 0.5 * col.max())[0]
            tops.append(ys.min())
            bots.append(ys.max() + 1)
        y0, y1 = int(np.median(tops)), int(np.median(bots))
        k = (y1 - y0) / dh
        cx = (dark[0] + dark[2]) / 2 - raw[0][1].shape[1] / 2 + W_ / 2
        x0, x1 = cx - dw * k / 2, cx + dw * k / 2
        big = np.zeros((H_ + 600, W_ + 600, 3), np.float32)
        big[300:300 + H_, 300:300 + W_] = c
        box = big[int(300 + y0 - mt * k):int(300 + y1 + mb * k), int(300 + x0 - ml * k):int(300 + x1 + mr * k)]
        bh_, bw_ = box.shape[:2]
        body = stadium(bh_, bw_, ml * k, mt * k, ml * k + dw * k, mt * k + (y1 - y0))
        outs.append((st, box, body))
    s = CAP_H / dh
    W_out, H_out = round((ml + dw + mr) * s), round((mt + dh + mb) * s)
    for st, box, body in outs:
        save(resize(solid(box, body), W_out, H_out), f'{name}-{st}.png')
    geo[name] = {'w': W_out, 'h': H_out, 'body': [round(ml * s), round(mt * s), round((ml + dw) * s), round((mt + dh) * s)]}
    print(name, geo[name])

# ---- the switch
PE = 'sheet_scene_persona.jpg'
L = crop(PE, 100, 1190, 1350, 1475)
E = crop(PE, 1395, 1170, 2645, 1495)
bl, be = capsule_box(L.max(axis=2)), capsule_box(E.max(axis=2))
# the Eye picture is the rail; the Лливель picture is brought onto it (same capsule box)
dw, dh = be[2] - be[0], be[3] - be[1]
k = dh / (bl[3] - bl[1])
Ls = resize(np.dstack([L, np.ones(L.shape[:2])]), round(L.shape[1] * k), round(L.shape[0] * k))[..., :3]
ox, oy = round(be[0] - bl[0] * k), round(be[1] - bl[1] * k)
Lal = np.zeros_like(E)
ys0, xs0 = max(0, oy), max(0, ox)
ys1, xs1 = min(E.shape[0], oy + Ls.shape[0]), min(E.shape[1], ox + Ls.shape[1])
Lal[ys0:ys1, xs0:xs1] = Ls[ys0 - oy:ys1 - oy, xs0 - ox:xs1 - ox]


def knob(img, guess_x, cy0, r0):
    """The knob: its chrome rim is a silver ring (a violet or white glass inside, the violet glass of the rail beside
    it is not silver). The circle around guess_x whose ring is the most silver wins; radius searched near r0."""
    lum = img.max(axis=2)
    sat = img.max(axis=2) - img.min(axis=2)
    silver = ((lum > 0.62) & (sat < 0.16)).astype(np.float32)
    silver = ndimage.gaussian_filter(silver, 1.0)
    ang = np.linspace(0, 2 * np.pi, 240, endpoint=False)
    best = (-1, 0, 0, 0)
    for r in np.arange(r0 * 0.85, r0 * 1.15, 1.0):
        ca, sa = np.cos(ang) * r, np.sin(ang) * r
        for cy in np.arange(cy0 - 8, cy0 + 9, 1.0):
            ys = np.clip((cy + sa).astype(int), 0, img.shape[0] - 1)
            for cx in range(guess_x - 150, guess_x + 151, 2):
                xs = np.clip((cx + ca).astype(int), 0, img.shape[1] - 1)
                v = silver[ys, xs].mean()
                if v > best[0]:
                    best = (v, cx, cy, r)
    _, cx, cy, r = best
    # refine x to the pixel
    ca, sa = np.cos(ang) * r, np.sin(ang) * r
    ys = np.clip((cy + sa).astype(int), 0, img.shape[0] - 1)
    cx = max(range(cx - 2, cx + 3), key=lambda x: silver[ys, np.clip((x + ca).astype(int), 0, img.shape[1] - 1)].mean())
    return float(cx), float(cy), float(r)


cyb = (be[1] + be[3]) / 2
kx_e, ky_e, kr_e = knob(E, int(be[0] + 0.59 * dw), cyb, dh * 0.52)
kx_l, ky_l, kr_l = knob(Lal, int(be[0] + 0.42 * dw), cyb, dh * 0.52)
R = max(kr_e, kr_l) * 1.1  # the fit follows the middle of the chrome rim; its outer edge is a little further
print('knobs: eye', round(kx_e), round(ky_e), round(kr_e), 'llivel', round(kx_l), round(ky_l), round(kr_l))

# the rail: the Eye picture with its knob replaced, row by row, by the glass on either side of it
rail = E.copy()
# (the glass is grey left of the knob and black right of it; the knob's glare throws rays both ways, so each side is
# read where no ray reaches: the grey left of the Eye's knob, the black right of Лливель's knob before her eyes)
a0, a1 = int(kx_e - R * 1.3), int(kx_e + R * 1.27)  # right up to the first eye: the knob's rim reaches that far
left = np.median(E[:, a0 - 100:a0 - 20], axis=1)[:, None, :]
r0 = int(kx_l + R * 1.35)
right = np.median(Lal[:, r0:r0 + 40], axis=1)[:, None, :]
t = np.linspace(0, 1, a1 - a0)[None, :, None]
smooth = left * (1 - t) + right * t
FE = 24
w = np.ones(a1 - a0)
ramp = np.linspace(0, 1, FE)
w[:FE] = ramp * ramp * (3 - 2 * ramp)
# a short feather on the right: the first eye starts just after
FR = 8
rr = np.linspace(0, 1, FR)
w[-FR:] = (rr * rr * (3 - 2 * rr))[::-1]
w = w[None, :, None]
rail[:, a0:a1] = E[:, a0:a1] * (1 - w) + smooth * w
# the violet glass of Лливель: her picture's glass left of her knob, carried on under the knob and faded out
inner = stadium(E.shape[0], E.shape[1], be[0], be[1], be[2], be[3])
inner = ndimage.binary_erosion(inner, iterations=int(dh * 0.07))
fill = np.zeros((E.shape[0], E.shape[1], 4), np.float32)
f0 = int(kx_l - kr_l * 0.98)
fill[:, :f0, :3] = Lal[:, :f0]
ext = int(R * 1.1)
fill[:, f0:f0 + ext, :3] = Lal[:, f0 - 1:f0]
fade = np.ones(E.shape[1])
fade[f0:f0 + ext] = np.linspace(1, 0, ext)
fade[f0 + ext:] = 0
fill[..., 3] = ndimage.gaussian_filter(inner.astype(np.float32), 1.2) * fade[None, :]

body = stadium(E.shape[0], E.shape[1], be[0], be[1], be[2], be[3])
SW_H = round(72 * SCALE)  # the switch capsule's height in the output picture (36 css px at 2x)
s = SW_H / dh
W_out, H_out = round(E.shape[1] * s), round(E.shape[0] * s)
save(resize(solid(rail, body), W_out, H_out), 'persona-rail.png')
save(resize(fill, W_out, H_out), 'persona-fill.png')


def disc(img, cx, cy, r, name):
    n = int(np.ceil(r * 1.08))
    sq = img[int(cy - n):int(cy + n), int(cx - n):int(cx + n)]
    yy, xx = np.mgrid[0:sq.shape[0], 0:sq.shape[1]]
    d = np.hypot(yy - sq.shape[0] / 2, xx - sq.shape[1] / 2)
    al = np.clip(r - d + 0.5, 0, 1)
    out = round(sq.shape[1] * s)
    save(resize(np.dstack([sq, al]), out, out), name)
    return out


kd = disc(E, kx_e, ky_e, R, 'knob-eye.png')
disc(Lal, kx_l, ky_l, R, 'knob-llivel.png')
geo['persona'] = {
    'w': W_out, 'h': H_out,
    'body': [round(be[0] * s), round(be[1] * s), round(be[2] * s), round(be[3] * s)],
    'knob': kd,
    'llivel': [round(kx_l * s), round(ky_l * s)],
    'eye': [round(kx_e * s), round(ky_e * s)],
}
print('persona', geo['persona'])

with open(os.path.join(OUT, 'scene-parts.json'), 'w', encoding='utf-8') as f:
    json.dump(geo, f, indent=1)
