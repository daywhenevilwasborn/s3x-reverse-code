"""Cut the conversation parts and the pickers out of Lelouch's sheets of 26.11 (D:\\S3X_Branding\\reverse_ui), the
three he chose as the best:
  sheet_talk.jpg         sound-wave ornament: the side panel (the Eye's dock, the session window), her and my
                         message bubbles, the "thinking" bubble, the question card, yes/no capsules, the voice
                         strip, the level meter's bars
  sheet_pick_thorns.jpg  thorns and stars: the dropdown list (its panel, the lit row, the check)
  sheet_pick_claws.jpg   crescent claws: the calendar (panel, arrows, day cells), the time list, colour swatches

Frames are kept whole for border-image (their slices in the json); a picker panel with things drawn inside it (the
calendar's grid, the time list's rows) is emptied: its glass is rebuilt row by row from medians, so only the frame and
the glass remain and the app draws its own cells and rows on it. Inside the bodies the picture is opaque (the panels
float over the app); outside, the chrome is made denser and the JPEG haze dropped. Pictures at full sheet size
halved, so the css can scale them down freely.

Usage: python -I talk-parts.py SHEETS_DIR TALK_OUT PICK_OUT
"""
import json, os, sys
import numpy as np
from PIL import Image
from scipy import ndimage

SRC, TALK, PICK = sys.argv[1], sys.argv[2], sys.argv[3]
for d in (TALK, PICK):
    os.makedirs(d, exist_ok=True)
FLOOR = 0.035
SCALE = 0.5
_sheets = {}


def sheet(name):
    if name not in _sheets:
        _sheets[name] = np.asarray(Image.open(os.path.join(SRC, name)).convert('RGB'), np.float32) / 255.0
    return _sheets[name]


def crop(name, x, y, w, h, pad=16, keep=True):
    a = sheet(name)
    y0, x0 = max(0, y - pad), max(0, x - pad)
    c = a[y0:y + h + pad, x0:x + w + pad].copy()
    if keep:
        # only the shapes inside the box, not a neighbour caught by the pad
        lab, n = ndimage.label(ndimage.binary_dilation(c.max(axis=2) > 0.06, iterations=3))
        if n > 1:
            oy, ox = y - y0, x - x0
            inside = lab[oy:oy + h, ox:ox + w]
            sizes = np.bincount(inside.ravel(), minlength=n + 1)
            sizes[0] = 0
            c = np.where(np.isin(lab, np.nonzero(sizes > 0.02 * sizes.max())[0])[..., None], c, 0)
    return c


def body_mask(lum, share=0.09, t=0.4):
    """The body without its ornaments: the filled bright outline, opened with a disc that cuts spikes and curls. A rim
    that is darker in places (it does not close at 0.4) is tried again lower."""
    for tt in (t, 0.28, 0.18):
        m = ndimage.binary_fill_holes(lum > tt)
        r = max(6, int(min(m.shape) * share))
        o = ndimage.binary_opening(m, structure=np.hypot(*np.mgrid[-r:r + 1, -r:r + 1]) <= r)
        if o.sum() > 0.2 * o.size:
            return o
    return o


def bbox(m):
    ys, xs = np.nonzero(m)
    return int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1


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


def save(arr, out, name, scale=SCALE):
    h, w = arr.shape[:2]
    arr = resize(arr, max(1, round(w * scale)), max(1, round(h * scale)))
    Image.fromarray((np.clip(arr, 0, 1) * 255 + 0.5).astype(np.uint8), 'RGBA').save(os.path.join(out, name), optimize=True)
    return arr.shape[1], arr.shape[0]


def whole_inside(lum):
    """Everything inside a frame's outer rim (a header strip included), its thorns cut off."""
    whole = ndimage.binary_fill_holes(lum > 0.3)
    lab, n = ndimage.label(whole)
    whole = lab == np.argmax(np.bincount(lab.ravel())[1:]) + 1
    return ndimage.binary_opening(whole, structure=np.hypot(*np.mgrid[-20:21, -20:21]) <= 20)


def empty_glass(rgb, lum, rim):
    """The glass inside a frame without what was drawn on it (a calendar's cells and arrows, a list's rows and its lit
    row): the whole inside of the outer rim, less the rim, becomes a smooth run from top to bottom: the medians of its
    rows, fitted with a low curve that ignores rows unlike their neighbours (a lit row, a row of cell rims)."""
    inner = ndimage.binary_erosion(whole_inside(lum), iterations=rim)
    rows = np.nonzero(inner.any(axis=1))[0]
    med = np.array([np.median(rgb[y, inner[y]], axis=0) for y in rows])
    ys = (rows - rows.mean()) / max(1, rows.std())
    fit = np.zeros_like(med)
    for ch in range(3):
        keep = np.ones(len(rows), bool)
        for _ in range(4):
            c = np.polyfit(ys[keep], med[keep, ch], 4)
            res = med[:, ch] - np.polyval(c, ys)
            keep = np.abs(res) < 1.5 * max(1e-4, res[keep].std())
        fit[:, ch] = np.polyval(c, ys)
    col = np.zeros((rgb.shape[0], 3), np.float32)
    col[rows] = np.clip(fit, 0, 1)
    soft = ndimage.gaussian_filter(inner.astype(np.float32), 2.0)[..., None]
    return rgb * (1 - soft) + col[:, None, :] * soft


def frame(out, name, src, box, slices, rim=None, clean=False, share=0.09, keep=True, patch_rows=None, scale=SCALE):
    """A whole frame picture + its slices (t, r, b, l in output px) + the body box (the rim, without ornaments).
    patch_rows (sheet y from, to): rows of the straight middle replaced by a row above them (a lit row's glow on the
    rims); an emptied panel is opaque over its whole inside, header strip included."""
    c = crop(src, *box, keep=keep)
    if patch_rows:
        y0c = max(0, box[1] - 16)
        a_, b_ = patch_rows[0] - y0c, patch_rows[1] - y0c
        c[a_:b_] = c[a_ - 30:a_ - 29]
    lum = c.max(axis=2)
    body = body_mask(lum, share=share)
    if clean:
        body = whole_inside(lum)
        c = empty_glass(c, lum, rim)
    w, h = save(solid(c, body), out, name, scale)
    b = bbox(body)
    s = [round(v * scale) for v in slices]
    return {'w': w, 'h': h, 'slice': s, 'body': [round(v * scale) for v in b]}


def sprite(out, name, src, box, pad=10, keep=True, opaque_body=False, disc=None, bright=None):
    """A small part. `disc` (a share of the crop's half size) keeps only a round area: cells and round buttons lie on
    the panel's glass in the sheet, and a square of that glass must not come along."""
    c = crop(src, *box, pad=pad, keep=keep)
    body = body_mask(c.max(axis=2), share=0.2) if opaque_body else np.zeros(c.shape[:2], bool)
    rgba = solid(c, body)
    if bright is not None:
        # only the bright strokes (a check mark drawn on glass): the glass around it goes
        rgba[..., 3] *= np.clip((c.max(axis=2) - bright) / 0.25, 0, 1)
    if disc:
        h_, w_ = rgba.shape[:2]
        yy, xx = np.mgrid[0:h_, 0:w_]
        r = disc * min(h_, w_) / 2
        rgba[..., 3] *= np.clip(r - np.hypot(yy - h_ / 2, xx - w_ / 2), 0, 1)
    w, h = save(rgba, out, name)
    return {'w': w, 'h': h}


# ---------------------------------------------------------------- talk (sound waves)
T = 'sheet_talk.jpg'
talk = {}
# the panel and the card are shown big: kept at the sheet's full size
talk['panel'] = frame(TALK, 'panel.png', T, (86, 81, 570, 1365), (260, 150, 170, 150), scale=1.0)
talk['her'] = frame(TALK, 'bubble-her.png', T, (705, 148, 760, 317), (90, 90, 120, 120))
talk['mine'] = frame(TALK, 'bubble-mine.png', T, (1528, 148, 761, 317), (90, 120, 120, 90))
talk['think'] = sprite(TALK, 'think.png', T, (2355, 197, 289, 207))
talk['card'] = frame(TALK, 'card.png', T, (753, 589, 493, 599), (150, 90, 90, 90), scale=1.0)
for name, box in (('yes', (1346, 673, 612, 195)), ('yes-lit', (2013, 643, 661, 255)), ('no', (1346, 947, 612, 193)), ('no-press', (2037, 946, 615, 195))):
    talk[name] = frame(TALK, f'{name}.png', T, box, (0, 150, 0, 150))
talk['strip'] = frame(TALK, 'strip.png', T, (743, 1280, 1392, 166), (0, 120, 0, 190))
talk['bar-on'] = sprite(TALK, 'bar-on.png', T, (2228, 1244, 64, 206), pad=8, keep=False)
talk['bar'] = sprite(TALK, 'bar.png', T, (2444, 1257, 56, 182), pad=8)
with open(os.path.join(TALK, 'talk-parts.json'), 'w', encoding='utf-8') as f:
    json.dump(talk, f, indent=1)
for k, v in talk.items():
    print('talk', k, v)

# ---------------------------------------------------------------- pickers
P1, P2 = 'sheet_pick_thorns.jpg', 'sheet_pick_claws.jpg'
pick = {}
# the dropdown list: the empty thorned panel, the lit row of the list beside it, its check
pick['list'] = frame(PICK, 'list.png', P1, (1003, 54, 770, 883), (170, 170, 170, 170))
pick['row-lit'] = sprite(PICK, 'row-lit.png', P1, (160, 440, 712, 120), pad=0, keep=False)
pick['check'] = sprite(PICK, 'check.png', P1, (172, 668, 82, 80), pad=6, keep=False, bright=0.38)
# the calendar: its panel emptied (the header line stays in the css), the arrows, the day cells
pick['cal'] = frame(PICK, 'cal.png', P2, (933, 157, 999, 1024), (190, 190, 190, 190), rim=26, clean=True)
pick['prev'] = sprite(PICK, 'prev.png', P2, (1043, 230, 109, 107), pad=8, keep=False, disc=0.98)
pick['next'] = sprite(PICK, 'next.png', P2, (1712, 230, 105, 107), pad=8, keep=False, disc=0.98)
pick['cell'] = sprite(PICK, 'cell.png', P2, (1154, 884, 96, 97), pad=8, keep=False, disc=0.9)
pick['cell-dim'] = sprite(PICK, 'cell-dim.png', P2, (1041, 416, 96, 97), pad=8, keep=False, disc=0.9)
pick['cell-today'] = sprite(PICK, 'cell-today.png', P2, (1590, 634, 128, 129), pad=6, keep=False, disc=1.0)
pick['cell-on'] = sprite(PICK, 'cell-on.png', P2, (1700, 626, 136, 140), pad=6, keep=False, disc=1.0)
# the time list: its panel emptied, its lit row; the colour swatch rings
pick['time'] = frame(PICK, 'time.png', P2, (2026, 158, 412, 1247), (170, 150, 170, 150), rim=24, clean=True, patch_rows=(640, 790))
pick['time-lit'] = sprite(PICK, 'time-lit.png', P2, (2075, 645, 320, 140), pad=0, keep=False)
pick['swatch'] = sprite(PICK, 'swatch.png', P2, (2458, 497, 174, 177), pad=8)
pick['swatch-on'] = sprite(PICK, 'swatch-on.png', P2, (2430, 681, 227, 230), pad=8)
with open(os.path.join(PICK, 'pick-parts.json'), 'w', encoding='utf-8') as f:
    json.dump(pick, f, indent=1)
for k, v in pick.items():
    print('pick', k, v)
