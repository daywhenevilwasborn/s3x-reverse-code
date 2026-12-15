"""Cut the chrome-and-glass UI parts out of the owner's three generated sheets (D:\\S3X_Branding\\reverse_ui).

The sheets are drawn on pure black, so each part is "unpremultiplied" from black: alpha = the brightest channel,
colour = rgb / alpha. Over a black UI that gives back exactly the sheet, and over anything else the dark glass turns
see-through, which is what glass should do. For every part it also finds the body (the frame without its thorns, by a
morphological opening that removes thin spikes) and writes the geometry to chrome-parts.json, which chrome-css.py
turns into border-image rules.

Usage: python -I extract.py SHEETS_DIR OUT_ASSETS_DIR
"""
import json, os, sys
import numpy as np
from PIL import Image
from scipy import ndimage

SRC, OUT = sys.argv[1], sys.argv[2]
SCALE = 0.5  # the sheets are 2752 px wide; half is still sharp at 2x DPI for the sizes the UI uses
os.makedirs(OUT, exist_ok=True)

# sheet -> [(name, y, x, w, h)] from the detected bounding boxes (see the commit message for how they were found)
PARTS = {
    'sheet_controls.jpg': [
        ('btn', 86, 107, 828, 301), ('btn-glow', 87, 966, 830, 300), ('btn-star', 87, 1833, 816, 300),
        ('btn-thin', 457, 117, 826, 139), ('round', 395, 1039, 263, 265), ('badge', 433, 1462, 182, 190),
        ('toggle-off', 445, 1797, 394, 164), ('toggle-on', 431, 2219, 395, 190),
        ('input', 670, 117, 1249, 221), ('search', 670, 1388, 1282, 221),
        ('chip', 947, 176, 402, 150), ('chip-on', 937, 652, 398, 162), ('tabs', 931, 1276, 1388, 177),
        ('bar', 1143, 61, 1304, 299), ('bar-full', 1142, 1396, 1299, 300),
    ],
    'sheet_nav.jpg': [
        ('nav', 104, 64, 854, 284), ('nav-hover', 104, 969, 847, 284), ('nav-active', 104, 1869, 825, 284),
        ('side', 419, 111, 237, 1034), ('plate', 445, 434, 2277, 384),
        ('slot', 851, 927, 429, 415), ('slot-on', 851, 1442, 429, 415), ('corner', 877, 2065, 584, 603),
        ('divider', 1280, 463, 1826, 121),
    ],
    'sheet_frames.jpg': [
        ('card', 195, 280, 858, 773), ('modal', 190, 1263, 1197, 815), ('window', 190, 1263, 1197, 815), ('toast', 1009, 253, 882, 273),
        ('thead', 1070, 1198, 1315, 159), ('scroll', 1347, 614, 1524, 78),
        ('corner-tl', 32, 45, 479, 480), ('corner-tr', 32, 2228, 480, 480),
        ('corner-bl', 1024, 42, 480, 480), ('corner-br', 1024, 2231, 479, 480),
    ],
}

# parts whose glass is darkened inside (rim width as a share of the body's short side)
DARK = {'input': 0.2, 'search': 0.2, 'card': 0.055, 'modal': 0.05, 'toast': 0.16, 'thead': 0.2}

# the window frame: rim thickness and where the title strip ends, in sheet pixels inside the crop
WINDOW_RIM, WINDOW_STRIP_END = 16, 160

geo = {}
for sheet, parts in PARTS.items():
    a = np.asarray(Image.open(os.path.join(SRC, sheet)).convert('RGB'), np.float32) / 255.0
    for name, y, x, w, h in parts:
        pad = 8
        y0, x0 = max(0, y - pad), max(0, x - pad)
        crop = a[y0:y + h + pad, x0:x + w + pad]
        # black floor: the sheets' "black" is a little lifted by JPEG; anything under it is background
        floor = 0.035
        lum = crop.max(axis=2)
        alpha = np.clip((lum - floor) / (1 - floor), 0, 1)
        rgb = np.where(alpha[..., None] > 1e-3, np.clip((crop - floor * (1 - alpha[..., None])) / np.maximum(alpha[..., None], 1e-3), 0, 1), 0)
        if name.startswith('corner-'):
            # a corner's square crop also catches pieces of its neighbours: keep only the ornament itself,
            # the connected shape nearest to the window corner it belongs to
            lab, n = ndimage.label(ndimage.binary_dilation(alpha > 0.04, iterations=3))
            if n > 1:
                hh, ww = alpha.shape
                cy = 0 if name[-2] == 't' else hh - 1
                cx = 0 if name[-1] == 'l' else ww - 1
                ys_, xs_ = np.nonzero(lab)
                keep = lab[ys_[np.argmin((ys_ - cy) ** 2 + (xs_ - cx) ** 2)], xs_[np.argmin((ys_ - cy) ** 2 + (xs_ - cx) ** 2)]]
                alpha = np.where(lab == keep, alpha, 0)
        if name == 'window':
            # the app's own frame: the modal frame with its inside cut out (the app shows through) except the glass
            # title strip, darkened so the title bar's text reads on it; the round knob in the strip stays
            m0 = ndimage.binary_fill_holes(alpha > 0.12)
            r0 = max(6, int(min(m0.shape) * 0.09))
            body0 = ndimage.binary_opening(m0, structure=np.hypot(*np.mgrid[-r0:r0 + 1, -r0:r0 + 1]) <= r0)
            inner = ndimage.binary_erosion(body0, iterations=WINDOW_RIM)
            rows = np.arange(alpha.shape[0])[:, None]
            below = ndimage.gaussian_filter((inner & (rows >= WINDOW_STRIP_END)).astype(np.float32), 1.5)
            strip = ndimage.gaussian_filter((inner & (rows < WINDOW_STRIP_END)).astype(np.float32), 1.5)
            alpha = alpha * (1 - below)
            rgb = rgb * (1 - 0.45 * strip[..., None])
            # the window is transparent around the frame: the sheet's faint haze outside the chrome would show as a
            # grey smudge on the desktop, so outside the body only the bright chrome (the thorns) is kept
            outside = ~ndimage.binary_dilation(body0, iterations=2)
            alpha = np.where(outside & (alpha < 0.3), 0, alpha)
            # over a desktop the chrome must be solid metal, not glass: the rim tube is opaque (its dark reflections
            # stay dark instead of turning see-through), the thorns are made denser
            tube = body0 & ~inner
            na = np.where(tube, 1.0, np.clip(alpha * 2.2, 0, 1))
            na = np.where(strip > 0.5, alpha, na)
            rgb = np.where(na[..., None] > 1e-3, np.clip(crop / np.maximum(na[..., None], 1e-3), 0, 1), 0)
            rgb = rgb * (1 - 0.45 * strip[..., None])
            alpha = na
        if name in DARK:
            # dark smoky glass inside the frame, so text on it reads; the chrome rim stays as drawn
            m0 = ndimage.binary_fill_holes(alpha > 0.12)
            r0 = max(6, int(min(m0.shape) * 0.09))
            body0 = ndimage.binary_opening(m0, structure=np.hypot(*np.mgrid[-r0:r0 + 1, -r0:r0 + 1]) <= r0)
            ys0, xs0 = np.nonzero(body0)
            rim = DARK[name] * min(ys0.max() - ys0.min(), xs0.max() - xs0.min())
            inner = ndimage.binary_erosion(body0, iterations=max(1, int(rim)))
            k = ndimage.gaussian_filter(inner.astype(np.float32), max(1.0, rim * 0.25))
            rgb = rgb * (1 - 0.8 * k[..., None])
            alpha = np.maximum(alpha, 0.78 * k)
        img = Image.fromarray((np.dstack([rgb, alpha]) * 255 + 0.5).astype(np.uint8), 'RGBA')
        img = img.resize((round(img.width * SCALE), round(img.height * SCALE)), Image.LANCZOS)
        img.save(os.path.join(OUT, f'{name}.png'), optimize=True)
        # body: open the mask with a disc big enough to cut thorns, small enough to keep the frame
        m = alpha > 0.12
        m = ndimage.binary_fill_holes(m)
        r = max(6, int(min(m.shape) * 0.09))
        disc = np.hypot(*np.mgrid[-r:r + 1, -r:r + 1]) <= r
        body = ndimage.binary_opening(m, structure=disc)
        ys, xs = np.nonzero(body) if body.any() else np.nonzero(m)
        geo[name] = {
            'w': img.width, 'h': img.height,
            'body': [round(xs.min() * SCALE), round(ys.min() * SCALE), round((xs.max() + 1) * SCALE), round((ys.max() + 1) * SCALE)],
        }
        print(f'{name:11s} {img.width:4d}x{img.height:<4d} body {geo[name]["body"]}')

# a vertical copy of the chrome rail for the scrollbars
for src_name, dst_name in (('scroll', 'scroll-v'),):
    im = Image.open(os.path.join(OUT, f'{src_name}.png')).transpose(Image.Transpose.ROTATE_90)
    im.save(os.path.join(OUT, f'{dst_name}.png'), optimize=True)
    b = geo[src_name]['body']
    geo[dst_name] = {'w': im.width, 'h': im.height, 'body': [b[1], geo[src_name]['w'] - b[2], b[3], geo[src_name]['w'] - b[0]]}

with open(os.path.join(OUT, 'chrome-parts.json'), 'w', encoding='utf-8') as f:
    json.dump(geo, f, indent=1)
