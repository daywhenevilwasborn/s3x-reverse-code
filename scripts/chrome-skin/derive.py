"""Cut the parts that need more than one crop from the owner's controls sheet: the tabs and the loading bar's liquid.

Tabs. The sheet draws one chrome tube split into three glass segments, the first one lit. A row of tabs can have any
number of them, so the tube is cut at the middle of its partitions into pieces that join up again side by side:
  tab-l / tab-m / tab-r           the first, a middle and the last tab (left cap + glass, glass, glass + right cap);
  tab-l-on / tab-m-on / tab-r-on  the same with the glass lit (the sheet's first segment).
The sheet has the left piece lit and the right piece dark only, so the dark first piece is the dark last one mirrored
and the lit last piece the lit first one mirrored; a lit middle piece is the dark middle piece with the lit glass's
columns put into its window.

Liquid. The sheet's filled bar holds liquid chrome that ends in a wavy front with a flare: liquid.png is that liquid
with its rounded left end, cut along the glass, the dark glass past the front made see-through, so a fill of any
length shows the front at its end (chrome-css.py stretches its middle).

Like extract.py, colour is unpremultiplied from the sheet's black and everything is saved at half size. The pieces'
geometry goes to chrome-derived.json for chrome-css.py.

Usage: python -I derive.py SHEETS_DIR OUT_ASSETS_DIR
"""
import json, os, sys
import numpy as np
from PIL import Image

SRC, OUT = sys.argv[1], sys.argv[2]
SCALE = 0.5
FLOOR = 0.035
PAD = 8

sheet = np.asarray(Image.open(os.path.join(SRC, 'sheet_controls.jpg')).convert('RGB'), np.float32) / 255


def crop(y, x, w, h):
    return sheet[max(0, y - PAD):y + h + PAD, max(0, x - PAD):x + w + PAD]


def rgba(c):
    lum = c.max(axis=2)
    alpha = np.clip((lum - FLOOR) / (1 - FLOOR), 0, 1)
    rgb = np.where(alpha[..., None] > 1e-3, np.clip((c - FLOOR * (1 - alpha[..., None])) / np.maximum(alpha[..., None], 1e-3), 0, 1), 0)
    return np.dstack([rgb, alpha])


def save(name, im):
    img = Image.fromarray((np.clip(im, 0, 1) * 255 + 0.5).astype(np.uint8), 'RGBA')
    img = img.resize((round(img.width * SCALE), round(img.height * SCALE)), Image.LANCZOS)
    img.save(os.path.join(OUT, f'{name}.png'), optimize=True)
    return img.size


geo = {}

# ---------------------------------------------------------------- tabs
T = rgba(crop(931, 1276, 1388, 177))          # 1404 x 193 with the padding
TH, TW = T.shape[:2]
DIV1, DIV2 = 512, 891                          # the partitions' middles
GLASS_Y = (57, 142)                            # the segments' glass, top and bottom
BODY = (88, 28, 1316, 164)                     # the tube without its thorns: x0 y0 x1 y1
LIT = T[:, :DIV1].copy()                       # left cap + the lit segment + half a partition
# the dark segments' glass is a light grey on the sheet: a tab's name on it would not read, so it is made the smoky
# dark glass of the app's fields (as extract.py does for them), the lit segment stays as drawn
SEGS = [(522, 882), (900, 1234)]
yy, xx = np.mgrid[0:TH, 0:TW].astype(float) + 0.5
gr = (GLASS_Y[1] - GLASS_Y[0]) / 2
smoke = np.zeros((TH, TW))
for x0, x1 in SEGS:
    cxs = np.clip(xx, x0 + gr, x1 - gr)
    sd = np.hypot(xx - cxs, yy - (GLASS_Y[0] + gr)) - (gr - 5)
    smoke = np.maximum(smoke, np.clip(0.5 - sd / 6, 0, 1))
T[..., :3] *= (1 - 0.62 * smoke[..., None])
DARK_R = T[:, DIV2:]                           # half a partition + a dark segment + the right cap
DARK_M = T[:, DIV1:DIV2]                       # half a partition + the dark middle segment + half a partition
# the lit middle piece: the dark middle's half partitions, between them the lit segment's right end mirrored, its
# straight middle stretched and its right end
end = T[:, DIV1 - 60:DIV1 - 10]                # the lit glass's rounded right end (50 px), before the partition
mid_src = T[:, 260:440]
inner_w = (DIV2 - DIV1) - 10 - 9 - 2 * end.shape[1]
mid = np.asarray(Image.fromarray((mid_src * 255).astype(np.uint8), 'RGBA').resize((inner_w, TH), Image.LANCZOS), np.float32) / 255
LIT_M = np.hstack([DARK_M[:, :10], end[:, ::-1], mid, end, DARK_M[:, -9:]])
pieces = {
    'tab-l': DARK_R[:, ::-1], 'tab-m': DARK_M, 'tab-r': DARK_R,
    'tab-l-on': LIT, 'tab-m-on': LIT_M, 'tab-r-on': LIT[:, ::-1],
}
# how much of each piece stays fixed at its ends (the caps with the glass's rounded ends, the half partitions with
# theirs) and how far its thorns reach past the tube, in full-size px
CAP = 230 - BODY[0]          # from the tube's end to where the glass runs straight
SEAM = 60                    # half a partition and the glass's rounded end
for name, im in pieces.items():
    w, h = save(name, im)
    first = name.startswith('tab-l')
    last = name.startswith('tab-r')
    out_l = BODY[0] if first else 0
    out_r = BODY[0] if last else 0
    geo[name] = {
        'w': w, 'h': h,
        # the tube's box inside the picture (what lands on the tab's own box)
        'body': [round(out_l * SCALE), round(BODY[1] * SCALE), round((im.shape[1] - out_r) * SCALE), round(BODY[3] * SCALE)],
        # the fixed ends, measured from the picture's edges
        'fix': [round(((out_l + CAP) if first else SEAM) * SCALE), round(((out_r + CAP) if last else SEAM) * SCALE)],
    }
    print(f'{name:9s} {w}x{h} {geo[name]}')

# the lit glass alone, for the light that glides from tab to tab (Tabs in ui.tsx): the first segment's glass inside its
# stadium, a little of its glow kept round it
GLASS_LIT = (165, GLASS_Y[0], 500, GLASS_Y[1])
gx0, gy0, gx1, gy1 = GLASS_LIT
GM = 6
G = T[gy0 - GM:gy1 + GM, gx0 - GM:gx1 + GM, :3]
gh, gw = G.shape[:2]
yy2, xx2 = np.mgrid[0:gh, 0:gw].astype(float) + 0.5
grr = (gy1 - gy0) / 2
cx2 = np.clip(xx2, GM + grr, gw - GM - grr)
sd2 = np.hypot(xx2 - cx2, yy2 - (GM + grr)) - grr
ga = np.clip(0.5 - sd2, 0, 1)
ga = np.maximum(ga, 0.45 * np.exp(-np.maximum(sd2, 0) / 2.5) * (sd2 > 0))
w, h = save('tab-glass-on', np.dstack([G, ga]))
geo['tab-glass-on'] = {'w': w, 'h': h, 'margin': round(GM * SCALE, 1), 'fix': round((grr + GM) * SCALE)}
# where the glass sits in a tab, in full-size px of the pieces: from a first tab's left edge (the tube's end), from a
# middle tab's edges (half a partition), from a last tab's right edge; and from the tube's top and bottom
geo['tab-glass-at'] = {'first': GLASS_LIT[0] - BODY[0], 'seam_l': 10, 'seam_r': 9, 'last': BODY[2] - 1234,
                       'top': GLASS_Y[0] - BODY[1], 'bottom': BODY[3] - GLASS_Y[1], 'body_h': BODY[3] - BODY[1]}
print('tab-glass-on', geo['tab-glass-on'], geo['tab-glass-at'])

# ---------------------------------------------------------------- the bar's liquid
B = crop(1142, 1396, 1299, 300)                # 1315 x 316
GY0, GY1 = 97, 224                             # the glass, top and bottom
LX0, FRONT0, FRONT1 = 208, 690, 905            # the liquid's left end, where its front starts and ends
L = B[GY0:GY1, LX0:FRONT1].copy()
lum = L.max(axis=2)
# past the front only the liquid and its light stay; the dark glass there goes see-through (the bar's own glass is
# under it)
xs = np.arange(L.shape[1])[None, :]
f0 = FRONT0 - LX0
ramp = np.clip((xs - (f0 - 40)) / 80, 0, 1)
ramp = ramp * ramp * (3 - 2 * ramp)
# the glass's own top and bottom lines past the front are not liquid: they fade out
rows = np.arange(L.shape[0])[:, None] / L.shape[0]
edge = np.clip(np.minimum(rows, 1 - rows) / 0.12, 0, 1)
a = (1 - ramp) + ramp * np.clip((lum - 0.42) / 0.3, 0, 1) * edge
# the rounded left end: the glass's own curve
r = (GY1 - GY0) / 2
yy = np.arange(L.shape[0])[:, None] + 0.5
d = np.hypot(np.maximum(0, r - (xs + 0.5)), yy - r) - r
a = a * np.clip(0.5 - d, 0, 1)
w, h = save('liquid', np.dstack([L, a]))
geo['liquid'] = {'w': w, 'h': h, 'fix': [round(r * SCALE), round((FRONT1 - FRONT0) * SCALE)]}
print('liquid', geo['liquid'])

with open(os.path.join(OUT, 'chrome-derived.json'), 'w', encoding='utf-8') as f:
    json.dump(geo, f, indent=1)
