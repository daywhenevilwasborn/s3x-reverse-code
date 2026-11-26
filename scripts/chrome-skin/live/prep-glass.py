"""The glass inside the conversation panels and the pickers, for lib/live-glass.ts (26.11, the Eye's step 2: «стекло
внутри тоже кодом, как у плашек меню»). The frames stay the pictures of talk-parts.py (border-image); code draws the
glass over their own glass, so for each frame this reads, in the picture's pixels:
  glass   the glass window x0 y0 x1 y1 (the smooth region round the centre, inside the lip's sharp inner edge)
  r       its corner radius (from the area the rounded corners leave out of the box)
  stops   the glass's colour down its height, 6 stops (median across the middle), so the code glass keeps the tone
          of the picture: dark smoky glass in the panels, light silver in my message bubble
Usage: python -I prep-glass.py ASSETS_CHROME_DIR  (reads talk/*.png and pick/*.png, writes live-glass.json)
"""
import json, math, os, sys
import numpy as np
from PIL import Image
from scipy import ndimage

D = sys.argv[1]
FRAMES = {'panel': 'talk/panel.png', 'her': 'talk/bubble-her.png', 'mine': 'talk/bubble-mine.png', 'card': 'talk/card.png',
          'list': 'pick/list.png', 'cal': 'pick/cal.png', 'time': 'pick/time.png',
          # 26.11 «всё живое»: the screens' own frames too (panels, fields, windows, notices, the voice line, yes / no)
          'box': 'card.png', 'field': 'input.png', 'modal': 'modal.png', 'notice': 'toast.png',
          'strip': 'talk/strip.png', 'yes': 'talk/yes.png', 'no': 'talk/no.png'}
# the long pills (a text field, a notice): their glass is too faint against the lip for the flood, measured by hand
FIXED = {'field': ([63, 40, 572, 78], 19.0), 'notice': ([62, 30, 388, 115], 42.0)}
out = {}
for name, rel in FRAMES.items():
    a = np.asarray(Image.open(os.path.join(D, rel)).convert('RGBA'), np.float32) / 255
    H, W = a.shape[:2]
    lum = a[..., :3].max(2) * a[..., 3]
    sm = ndimage.gaussian_filter(lum, 1.2)
    grad = np.hypot(ndimage.sobel(sm, 0), ndimage.sobel(sm, 1))
    cy, cx = H // 2, W // 2
    # the bubbles' glass sits off centre (the tail): seed at the middle of the opaque body instead
    ys, xs = np.nonzero(a[..., 3] > 0.98)
    cy, cx = int(np.median(ys)), int(np.median(xs))
    for thr in (0.06, 0.08, 0.1, 0.13):
        lab, _ = ndimage.label(grad < thr)
        m = lab == lab[cy, cx]
        if lab[cy, cx] and m.sum() > 0.25 * H * W * 0.5:
            break
    m = ndimage.binary_fill_holes(m)
    m = ndimage.binary_opening(m, iterations=3)
    rows, cols = np.nonzero(m[cy]), np.nonzero(m[:, cx])
    x0, x1 = int(rows[0].min()), int(rows[0].max()) + 1
    y0, y1 = int(cols[0].min()), int(cols[0].max()) + 1
    # the corner radius: the smallest of the four corners' estimates (the panel's wavy top would inflate the top two)
    q = min(x1 - x0, y1 - y0) // 2
    rs = []
    for sy, sx in ((slice(y0, y0 + q), slice(x0, x0 + q)), (slice(y0, y0 + q), slice(x1 - q, x1)), (slice(y1 - q, y1), slice(x0, x0 + q)), (slice(y1 - q, y1), slice(x1 - q, x1))):
        miss = (~m[sy, sx]).sum()
        rs.append(math.sqrt(max(0.0, miss) / (1 - math.pi / 4)))
    r = float(min(min(rs), q))
    # the flood stops a little short of the lip (its soft shadow): push each side out to the lip's sharp edge
    def reach(line, start, step):
        i = start
        while 0 <= i + step < len(line) and line[i + step] < 0.16:
            i += step
        return i
    gx_row, gy_col = grad[cy], grad[:, cx]
    x0, x1 = reach(gx_row, x0, -1), reach(gx_row, x1 - 1, 1) + 1
    y0, y1 = reach(gy_col, y0, -1), reach(gy_col, y1 - 1, 1) + 1
    if name in FIXED:
        (x0, y0, x1, y1), r = FIXED[name]
    mid = a[:, x0 + (x1 - x0) // 4: x1 - (x1 - x0) // 4, :3]
    # how opaque the picture's glass is: the screens' panels are see-through, code then only adds the living part
    alpha = float(np.median(a[y0 + (y1 - y0) // 4: y1 - (y1 - y0) // 4, x0 + (x1 - x0) // 4: x1 - (x1 - x0) // 4, 3]))
    stops = []
    for t in np.linspace(0.04, 0.96, 6):
        y = int(y0 + t * (y1 - y0))
        stops.append([round(float(v), 3) for v in np.median(mid[max(y0, y - 3):y + 4].reshape(-1, 3), axis=0)])
    out[name] = {'w': W, 'h': H, 'glass': [x0, y0, x1, y1], 'r': round(r, 1), 'stops': stops, 'alpha': round(alpha, 3)}
    print(f'{name:6s} {W}x{H} glass {[x0, y0, x1, y1]} r {r:.1f} alpha {alpha:.2f} top {stops[0]} bottom {stops[-1]}')

with open(os.path.join(D, 'live-glass.json'), 'w', encoding='utf-8') as f:
    json.dump(out, f, indent=1)
