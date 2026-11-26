"""Cut the notification cards and the scrollbar out of Lelouch's second set of sheets (26.11, D:\\S3X_Branding\\reverse_ui).

Four card families, one per kind of news, each in three states that cross-fade (dark smoky glass, lit, red):
  swirl  sheet_notify_swirl.jpg  system      silver double swirls
  flame  sheet_notify_flame.jpg  tasks       molten silver tendrils (and the close cross for all of them)
  gold   sheet_notify_gold.jpg   signals     champagne glass, filigree (the outside world: orders, visits)
  blue   sheet_notify_blue.jpg   agents      blue glass, claws (Лливель and the Eye)
and the scrollbar: rail, thumb in three states (sheet_scroll.jpg), arrows (sheet_scrollbar_v1_arrows.jpg).

A card is a capsule with ornaments at both ends; the toast is much narrower than the sheet, so each state is rebuilt
as left cap + a narrow clean band of glass + right cap (border-image stretches only the band). The three states of a
family are cropped around the same body box so they lie exactly on each other.

Over the desktop the glass must not turn see-through (the text sits on it): inside the capsule the picture is opaque,
outside it the chrome is made denser and the JPEG haze is dropped.

Usage: python -I notify-parts.py SHEETS_DIR OUT_DIR [SHARED_JSON]
(SHARED_JSON: the card geometry for the main process, which sizes the toast windows by it)
"""
import json, os, sys
import numpy as np
from PIL import Image
from scipy import ndimage

SRC, OUT = sys.argv[1], sys.argv[2]
SHARED = sys.argv[3] if len(sys.argv) > 3 else None
os.makedirs(OUT, exist_ok=True)
FLOOR = 0.035  # the sheets' black is lifted a little by JPEG

# family -> sheet, boxes (y, x, w, h) of the dark, lit and red cards, the close cross, the timer tube
CARDS = {
    'swirl': ('sheet_notify_swirl.jpg', [(91, 175, 2403, 319), (443, 175, 2403, 340), (811, 175, 2403, 318)]),
    'flame': ('sheet_notify_flame.jpg', [(65, 165, 2442, 280), (352, 165, 2443, 305), (666, 165, 2443, 280)]),
    'gold': ('sheet_notify_gold.jpg', [(98, 86, 2581, 314), (430, 86, 2581, 313), (761, 87, 2580, 314)]),
    'blue': ('sheet_notify_blue.jpg', [(107, 120, 2513, 303), (462, 121, 2511, 327), (840, 120, 2513, 304)]),
}
CROSS = ('sheet_notify_flame.jpg', (1026, 1569, 209, 188))
TUBES = {  # the full timer tube of each family
    'swirl': ('sheet_notify_swirl.jpg', (1204, 1762, 810, 120)),
    'flame': ('sheet_notify_flame.jpg', (1057, 1873, 738, 157)),
    'gold': ('sheet_notify_gold.jpg', (1168, 1960, 658, 99)),
    'blue': ('sheet_notify_blue.jpg', (1264, 2058, 576, 140)),
}
SCROLL = {
    'rail': ('sheet_scroll.jpg', (96, 107, 78, 1343)),
    'thumb': ('sheet_scroll.jpg', (71, 572, 1142, 272)),
    'thumb-lit': ('sheet_scroll.jpg', (371, 573, 1141, 248)),
    'thumb-hot': ('sheet_scroll.jpg', (386, 1807, 848, 255)),
    'arrow-up': ('sheet_scrollbar_v1_arrows.jpg', (1308, 119, 118, 167)),
    'arrow-down': ('sheet_scrollbar_v1_arrows.jpg', (1307, 259, 121, 168)),
}

CARD_BODY_PX = 132   # the capsule's height in the output picture (66 css px at 2x)
TUBE_BODY_PX = 28
SCROLL_W_PX = 28     # the scrollbar's width in the output picture (14 css px at 2x)

_sheets = {}


def sheet(name):
    if name not in _sheets:
        _sheets[name] = np.asarray(Image.open(os.path.join(SRC, name)).convert('RGB'), np.float32) / 255.0
    return _sheets[name]


def crop(name, box, pad=24):
    """The box with some room around it, keeping only the part itself: pieces of neighbours caught by the pad
    (the next row's ornaments) are blacked out."""
    y, x, w, h = box
    a = sheet(name)
    c = a[max(0, y - pad):y + h + pad, max(0, x - pad):x + w + pad].copy()
    lab, n = ndimage.label(ndimage.binary_dilation(c.max(axis=2) > 0.06, iterations=4))
    if n > 1:
        oy, ox = y - max(0, y - pad), x - max(0, x - pad)
        inside = lab[oy:oy + h, ox:ox + w]
        sizes = np.bincount(inside.ravel(), minlength=n + 1)
        sizes[0] = 0
        keep = np.nonzero(sizes > 0.02 * sizes.max())[0]
        c = np.where(np.isin(lab, keep)[..., None], c, 0)
    return c


def body_mask(lum, share=0.09, t=0.4):
    """The capsule without its ornaments: fill the bright chrome outline (a lit card's glow stays outside it), then
    open it with a disc that cuts thin spikes and curls."""
    m = ndimage.binary_fill_holes(lum > t)
    r = max(6, int(min(m.shape) * share))
    disc = np.hypot(*np.mgrid[-r:r + 1, -r:r + 1]) <= r
    return ndimage.binary_opening(m, structure=disc)


def solid(rgb, body, haze=0.0):
    """Premultiplied-over-black sheet pixels -> RGBA that looks the same over black and stays solid over a desktop:
    opaque inside the body, chrome made denser outside it, haze under `haze` dropped."""
    lum = rgb.max(axis=2)
    a = np.clip((lum - FLOOR) / (1 - FLOOR), 0, 1)
    pre = np.clip(rgb - FLOOR * (1 - a[..., None]), 0, 1)
    t = np.clip((a - 0.15) / 0.3, 0, 1)
    boost = a * (1 + 1.3 * t * t * (3 - 2 * t))
    if haze:
        boost = np.where(a < haze, 0, boost)
    w = ndimage.gaussian_filter(body.astype(np.float32), 1.0)
    A = np.clip(np.maximum(boost, w), 0, 1)
    straight = np.where(A[..., None] > 1e-3, np.clip(pre / np.maximum(A[..., None], 1e-3), 0, 1), 0)
    return np.dstack([straight, A])


def save(arr, name):
    img = Image.fromarray((np.clip(arr, 0, 1) * 255 + 0.5).astype(np.uint8), 'RGBA')
    img.save(os.path.join(OUT, name), optimize=True)
    return img


def resize(arr, w, h):
    # resize premultiplied, so the transparent edges do not darken
    pre = arr[..., :3] * arr[..., 3:4]
    out = []
    for ch in range(3):
        out.append(np.asarray(Image.fromarray(pre[..., ch].astype(np.float32), 'F').resize((w, h), Image.LANCZOS)))
    al = np.asarray(Image.fromarray(arr[..., 3].astype(np.float32), 'F').resize((w, h), Image.LANCZOS))
    al = np.clip(al, 0, 1)
    pre = np.clip(np.dstack(out), 0, 1)
    straight = np.where(al[..., None] > 1e-3, np.clip(pre / np.maximum(al[..., None], 1e-3), 0, 1), 0)
    return np.dstack([straight, al])


def bbox(m):
    ys, xs = np.nonzero(m)
    return xs.min(), ys.min(), xs.max() + 1, ys.max() + 1


def capsule(lum):
    """The card's capsule as an exact stadium. Its height is read in the middle of the card, where there are no
    ornaments (the rim is the brightest thing in a column); its ends from the glass run through the middle rows
    (median over rows, so a thin spike at the tip does not count). Swirls and curls that close loops against the rim
    made a filled mask useless here."""
    H, W = lum.shape
    y0, y1 = capsule_rows(lum)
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
    x0, x1 = int(np.median(x0s)), int(np.median(x1s))
    return stadium(H, W, x0, y0, x1, y1)


def capsule_rows(lum):
    """Top and bottom of the capsule, read in the middle of the card where only the rim and the glass are."""
    W = lum.shape[1]
    tops, bots = [], []
    for x in range(int(W * 0.4), int(W * 0.6), 4):
        c = lum[:, x]
        ys = np.nonzero(c > 0.5 * c.max())[0]
        tops.append(ys.min())
        bots.append(ys.max() + 1)
    return int(np.median(tops)), int(np.median(bots))


def stadium(H, W, x0, y0, x1, y1):
    yy, xx = np.mgrid[0:H, 0:W]
    rad, cy = (y1 - y0) / 2, (y0 + y1) / 2
    m = (np.abs(yy - cy) <= rad) & (xx >= x0 + rad) & (xx <= x1 - rad)
    m |= (xx - (x0 + rad)) ** 2 + (yy - cy) ** 2 <= rad * rad
    m |= (xx - (x1 - rad)) ** 2 + (yy - cy) ** 2 <= rad * rad
    return m


geo = {'cards': {}, 'tubes': {}, 'scroll': {}}

# ---- cards: three states on one body box, rebuilt as cap + band + cap
for fam, (src, boxes) in CARDS.items():
    raw = [crop(src, b, pad=40) for b in boxes]
    # the dark card's capsule is found directly; in a lit or red card the glow joins the capsule to the knots of the
    # ornaments at its tips, so there only the height is read and the length follows the dark one (the cards are
    # drawn at the same place and differ only a little in size)
    dark = capsule(raw[0].max(axis=2))
    dx0, dy0, dx1, dy1 = bbox(dark)
    dcx = (dx0 + dx1) / 2 - (40 + boxes[0][2] / 2)
    bodies = [dark]
    for r, b in zip(raw[1:], boxes[1:]):
        y0, y1 = capsule_rows(r.max(axis=2))
        k = (y1 - y0) / (dy1 - dy0)
        cx = 40 + b[2] / 2 + dcx * k
        half = (dx1 - dx0) / 2 * k
        bodies.append(stadium(r.shape[0], r.shape[1], int(round(cx - half)), y0, int(round(cx + half)), y1))
    bbs = [bbox(b) for b in bodies]
    # ornaments reach this far around the body in every state
    ml = max(bb[0] for bb in bbs)
    mt = max(bb[1] for bb in bbs)
    mr = max(r.shape[1] - bb[2] for r, bb in zip(raw, bbs))
    mb = max(r.shape[0] - bb[3] for r, bb in zip(raw, bbs))
    bw = round(np.median([bb[2] - bb[0] for bb in bbs]))
    bh = round(np.median([bb[3] - bb[1] for bb in bbs]))
    states = []
    for r, body, bb in zip(raw, bodies, bbs):
        # every state cut around its own body with the same margins, then scaled so the bodies coincide
        x0, y0, x1, y1 = bb
        sx, sy = bw / (x1 - x0), bh / (y1 - y0)
        canvas_w, canvas_h = bw + ml + mr, bh + mt + mb
        pad_l, pad_t = round(ml / sx), round(mt / sy)
        pad_r, pad_b = round(mr / sx), round(mb / sy)
        big = np.zeros((r.shape[0] + 2 * 200, r.shape[1] + 2 * 200, 3), np.float32)
        big[200:200 + r.shape[0], 200:200 + r.shape[1]] = r
        bigb = np.zeros(big.shape[:2], bool)
        bigb[200:200 + r.shape[0], 200:200 + r.shape[1]] = body
        c = big[200 + y0 - pad_t:200 + y1 + pad_b, 200 + x0 - pad_l:200 + x1 + pad_r]
        cb = bigb[200 + y0 - pad_t:200 + y1 + pad_b, 200 + x0 - pad_l:200 + x1 + pad_r]
        rgba = solid(c, cb, haze=0.0 if len(states) == 1 else 0.07)
        rgba = resize(rgba, canvas_w, canvas_h)
        cbm = np.asarray(Image.fromarray(cb.astype(np.uint8) * 255).resize((canvas_w, canvas_h), Image.NEAREST)) > 127
        states.append((rgba, cbm))
    W, H = states[0][0].shape[1], states[0][0].shape[0]
    body = states[0][1]
    bx0, by0, bx1, by1 = bbox(body)
    # where the ornaments stop: columns with chrome above or below the body band
    orn = np.zeros(W, bool)
    for rgba, b in states[:1]:
        outside = (rgba[..., 3] > 0.25) & ~ndimage.binary_dilation(b, iterations=4)
        band = np.zeros_like(outside)
        band[:by0 + 2] = True
        band[by1 - 2:] = True
        orn |= (outside & band).any(axis=0)
    cols = np.nonzero(orn)[0]
    left_end = int(max(cols[cols < W // 2].max() + 10, bx0 + 1.1 * (by1 - by0)))
    right_start = int(cols[cols > W // 2].min() - 10)
    # the band is not cut from the card: any strip of the glass differs from the caps' ends (a dark streak, the
    # molten card's light left half), and stretched it showed as a step. It is made as a smooth run, row by row, from
    # the left cap's last column to the right cap's first, so it meets both without a seam.
    BAND = 24
    scale = CARD_BODY_PX / (by1 - by0)
    bh_ = by1 - by0
    prof = states[0][0][(by0 + by1) // 2 - 2:(by0 + by1) // 2 + 3, :, :3].max(axis=2).mean(axis=0)
    xs_ = np.arange(W)
    # along the middle row the socket's ring is the last bright crossing within ~1.45 capsule heights of the tip
    lab_, n_ = ndimage.label((prof > 0.35) & (xs_ >= bx0 - 5))
    ends = [sl[0].stop for sl in ndimage.find_objects(lab_) if sl[0].start < bx0 + 1.45 * bh_]
    slot = int(ends[-1]) if ends else int(bx0 + bh_)
    out_names = []
    for (rgba, _), st in zip(states, ('dark', 'lit', 'red')):
        t_ = ((np.arange(BAND) + 0.5) / BAND)[None, :, None]
        band = rgba[:, left_end - 1:left_end] * (1 - t_) + rgba[:, right_start:right_start + 1] * t_
        piece = np.concatenate([rgba[:, :left_end], band, rgba[:, right_start:]], axis=1)
        ow, oh = round(piece.shape[1] * scale), round(piece.shape[0] * scale)
        save(resize(piece, ow, oh), f'card-{fam}-{st}.png')
        out_names.append(f'card-{fam}-{st}.png')
    geo['cards'][fam] = {
        'w': ow, 'h': oh,
        # slices in output pixels: the left cap, the right cap, and where the capsule lies
        'left': round(left_end * scale), 'right': round((W - right_start) * scale),
        'body': [round(bx0 * scale), round(by0 * scale), round((bx1 - right_start + left_end + BAND) * scale), round(by1 * scale)],
        'slot': round(slot * scale),
    }
    print(f'card {fam:6s} {ow}x{oh} left {geo["cards"][fam]["left"]} right {geo["cards"][fam]["right"]} body {geo["cards"][fam]["body"]} slot {geo["cards"][fam]["slot"]}')

# ---- the close cross
c = crop(*CROSS, pad=16)
b = body_mask(c.max(axis=2), share=0.2)
rgba = solid(c, b, haze=0.07)
s = 64 / (bbox(b)[3] - bbox(b)[1])
img = save(resize(rgba, round(rgba.shape[1] * s), round(rgba.shape[0] * s)), 'cross.png')
bb = bbox(b)
geo['cross'] = {'w': img.width, 'h': img.height, 'body': [round(v * s) for v in bb]}
print('cross', geo['cross'])

# ---- timer tubes: full, and empty (the same chrome with the glass inside darkened)
for fam, (src, box) in TUBES.items():
    c = crop(src, box, pad=16)
    lum = c.max(axis=2)
    # the swirl box holds both tubes of its sheet; keep the upper one
    lab, n = ndimage.label(ndimage.binary_dilation(lum > 0.1, iterations=3))
    if n > 1:
        sizes = ndimage.sum(np.ones_like(lum), lab, range(1, n + 1))
        tops = [np.nonzero(lab == i)[0].min() for i in range(1, n + 1)]
        big = [i + 1 for i in range(n) if sizes[i] > 0.2 * sizes.max()]
        keep = min(big, key=lambda i: tops[i - 1])
        y0_, y1_ = np.nonzero(lab == keep)[0].min(), np.nonzero(lab == keep)[0].max() + 1
        c = c[max(0, y0_ - 8):y1_ + 8]
        lum = c.max(axis=2)
    b = body_mask(lum, share=0.12)
    x0, y0, x1, y1 = bbox(b)
    th = y1 - y0
    inner = ndimage.binary_erosion(b, iterations=max(2, int(th * 0.22)))
    k = ndimage.gaussian_filter(inner.astype(np.float32), max(1.0, th * 0.06))
    full = solid(c, b, haze=0.06)
    empty = full.copy()
    empty[..., :3] = full[..., :3] * (1 - 0.88 * k[..., None]) + np.array([0.03, 0.035, 0.045]) * 0.88 * k[..., None]
    # cap + band + cap again
    ws = c.shape[1]
    cap = int(th * 1.6)
    left_end, right_start = x0 + cap, x1 - cap
    mid = (left_end + right_start) // 2
    s = TUBE_BODY_PX / th
    for arr, st in ((full, 'full'), (empty, 'empty')):
        piece = np.concatenate([arr[:, :left_end], arr[:, mid - 6:mid + 6], arr[:, right_start:]], axis=1)
        img = save(resize(piece, round(piece.shape[1] * s), round(piece.shape[0] * s)), f'tube-{fam}-{st}.png')
    geo['tubes'][fam] = {'w': img.width, 'h': img.height, 'left': round(left_end * s), 'right': round((ws - right_start) * s),
                         'body': [round(x0 * s), round(y0 * s), round((x1 - right_start + left_end + 12) * s), round(y1 * s)]}
    print('tube', fam, geo['tubes'][fam])

# ---- scrollbar. Chromium draws a border-image on scrollbar parts as one stretched picture (no slicing), so every
# part is saved in pieces (the two ends and a strip of the middle) for background layers. Thumbs: the ends with the
# crescent claws, the middle stretched. The rail: the hooks at its ends, the plain rail between the beads stretched
# (the beads, a few pixels at this size, are left out).
for name in ('thumb', 'thumb-lit', 'thumb-hot'):
    c = crop(*SCROLL[name], pad=16)
    b = body_mask(c.max(axis=2))
    rgba = solid(c, b, haze=0.07)
    x0, y0, x1, y1 = bbox(b)
    bh = y1 - y0
    cap = int(bh * 1.25)
    left_end, right_start = x0 + cap, x1 - cap
    mid = (left_end + right_start) // 2
    piece = np.concatenate([rgba[:, :left_end], rgba[:, mid - 8:mid + 8], rgba[:, right_start:]], axis=1)
    # every thumb is scaled so the whole picture (ornaments included) is the scrollbar's width
    s = SCROLL_W_PX / piece.shape[0]
    flat = resize(piece, round(piece.shape[1] * s), SCROLL_W_PX)
    W_ = flat.shape[1]
    L_, R_ = round(left_end * s), round((left_end + 16) * s)
    save(flat[:, :L_], f'scroll-{name}-left.png')
    save(flat[:, L_:max(R_, L_ + 1)], f'scroll-{name}-hmid.png')
    save(flat[:, R_:], f'scroll-{name}-right.png')
    # upright: a quarter turn to the left, so the right end is on top
    up = np.rot90(flat, k=1).copy()
    save(up[:W_ - R_], f'scroll-{name}-top.png')
    save(up[W_ - max(R_, L_ + 1):W_ - L_], f'scroll-{name}-vmid.png')
    save(up[W_ - L_:], f'scroll-{name}-bottom.png')
    geo['scroll'][name] = {'w': SCROLL_W_PX, 'start': W_ - R_, 'end': L_}
    print('scroll', name, geo['scroll'][name])

c = crop(*SCROLL['rail'], pad=12)
b = body_mask(c.max(axis=2), share=0.25)
rgba = solid(c, b, haze=0.07)
s = SCROLL_W_PX / rgba.shape[1]
rail = resize(rgba, SCROLL_W_PX, round(rgba.shape[0] * s))
col = rail[:, SCROLL_W_PX // 2 - 2:SCROLL_W_PX // 2 + 3, :3].max(axis=2).max(axis=1)
peaks = [y for y in range(3, len(col) - 3) if col[y] == col[y - 3:y + 4].max() and col[y] > np.percentile(col, 80)]
peaks = [y for i, y in enumerate(peaks) if i == 0 or y - peaks[i - 1] > 10]
inner = [y for y in peaks if 30 < y < len(col) - 30]
# where the hooks end: the darkest row between the hook and the first (last) bead; the middle: plain rail between beads
top_end = 10 + int(np.argmin(col[10:inner[0] - 3]))
bottom_start = inner[-1] + 3 + int(np.argmin(col[inner[-1] + 3:len(col) - 10]))
plain = inner[0] + 4 + int(np.argmin(col[inner[0] + 4:inner[1] - 4]))
save(rail[:top_end], 'scroll-rail-top.png')
save(rail[plain:plain + 1], 'scroll-rail-vmid.png')
save(rail[bottom_start:], 'scroll-rail-bottom.png')
flat = np.rot90(rail, k=-1).copy()  # a quarter turn to the right: the top end is on the right
H_ = rail.shape[0]
save(flat[:, :H_ - bottom_start], 'scroll-rail-left.png')
save(flat[:, H_ - plain - 1:H_ - plain], 'scroll-rail-hmid.png')
save(flat[:, H_ - top_end:], 'scroll-rail-right.png')
geo['scroll']['rail'] = {'w': SCROLL_W_PX, 'start': top_end, 'end': H_ - bottom_start}
print('rail', geo['scroll']['rail'])

for name in ('arrow-up', 'arrow-down'):
    c = crop(*SCROLL[name], pad=10)
    rgba = solid(c, np.zeros(c.shape[:2], bool), haze=0.07)
    s = SCROLL_W_PX / rgba.shape[1]
    arrow = resize(rgba, SCROLL_W_PX, round(rgba.shape[0] * s))
    img = save(arrow, f'scroll-{name}.png')
    # the horizontal scrollbar's arrows are the same ones turned
    # (a quarter turn to the left: up becomes left, down becomes right)
    save(np.rot90(arrow, k=1).copy(), 'scroll-arrow-left.png' if name == 'arrow-up' else 'scroll-arrow-right.png')
    geo['scroll'][name] = {'w': img.width, 'h': img.height}
    print(name, geo['scroll'][name])

with open(os.path.join(OUT, 'notify-parts.json'), 'w', encoding='utf-8') as f:
    json.dump(geo, f, indent=1)
if SHARED:
    with open(SHARED, 'w', encoding='utf-8', newline='\n') as f:
        json.dump({'bodyPx': CARD_BODY_PX, 'cards': geo['cards'], 'cross': geo['cross'], 'tubes': geo['tubes']}, f, indent=1)
        f.write('\n')
