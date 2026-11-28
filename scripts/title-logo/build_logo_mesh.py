"""
The S3X logo as a 3D model, built from the logo photo (27.11, Lelouch: «точная 3д моделька как на фото лого»).

The photo's alpha is the exact outline (spikes, claws, holes). Every branch of the logo is a round chrome tube, so the
relief is the outline "inflated": at distance d from the edge, a branch of half-width W rises as a circle,
z = sqrt(d * (2W - d)). The back is the mirror of the front; both meet on the outline, so it is a closed solid.
The outline is cut through the grid at the alpha's 0.5 line (marching triangles), so the edge is smooth, not stepped.

Out: src/renderer/assets/title/logo-mesh.bin  (header: u32 nVerts, u32 nTris; f32 xyz * nVerts; u32 idx * 3nTris)
     x, y in units where the logo is 1 wide, centred; z the same unit.

python -I scripts/title-logo/build_logo_mesh.py <logo.png> <out.bin> [depth-map.jpg]
  with a depth map (v3, the chosen one): the depth map's relief on the photo's outline, branches rounded;
  without one (v2): the outline inflated like a balloon.
The prompts for the depth map and the turnaround sheet: D:\S3X_Branding\sigil_3d\PROMPTS.md
"""
import os
import sys
import struct
import numpy as np
from PIL import Image
from scipy import ndimage as ndi

SRC = sys.argv[1]
OUT = sys.argv[2] if len(sys.argv) > 2 else 'src/renderer/assets/title/logo-mesh.bin'
UP = 3          # upsample the alpha this many times before measuring, for a smooth outline
STEP = 2        # grid step in upsampled pixels
DEPTH = 1.6    # how round the tubes are (1 = full circle cross-section)

im = Image.open(SRC).convert('RGBA')
# OUTLINE=depth (27.11 v7, Lelouch: «форму строй по depth map — все дырочки и т.п.»): the outline, every hole, is taken
# from the depth map, not the photo; the depth map is brought to the photo's scale so every size below means the same
if os.environ.get('OUTLINE') == 'depth' and len(sys.argv) > 3:
    dimg = np.array(Image.open(sys.argv[3]).convert('L'), np.float32)
    ys_, xs_ = np.nonzero(dimg > 25)
    photo_w = np.ptp(np.nonzero(np.array(im)[..., 3] > 8)[1]) + 1
    k_ = photo_w / (np.ptp(xs_) + 1)
    dimg = np.array(Image.fromarray(dimg).resize((round(dimg.shape[1] * k_), round(dimg.shape[0] * k_)), Image.LANCZOS), np.float32)
    al = np.clip((dimg - 18) / 30 * 255, 0, 255).astype(np.uint8)
    g8 = np.clip(dimg, 0, 255).astype(np.uint8)
    im = Image.fromarray(np.dstack([g8, g8, g8, al]), 'RGBA')
a = np.array(im)[..., 3]
ys, xs = np.nonzero(a > 8)
pad = 6
y0, y1, x0, x1 = max(ys.min() - pad, 0), ys.max() + pad, max(xs.min() - pad, 0), xs.max() + pad
a = a[y0:y1 + 1, x0:x1 + 1]
big = Image.fromarray(a).resize((a.shape[1] * UP, a.shape[0] * UP), Image.BICUBIC)
f = ndi.gaussian_filter(np.array(big, np.float32) / 255.0, UP * 0.6)   # alpha 0..1, smooth
H, W = f.shape
inside = f > 0.5

# the relief (27.11 v3): from a depth map of the logo (Lelouch generated it with a turnaround sheet: the emblem is a thin
# lens, thickest in the middle, going to nothing at the spike tips; the branches rounded at their edges). The depth map
# is a new drawing, so it is laid onto the photo's outline first (an affine fit of the two silhouettes); the outline
# stays the photo's own. Where the two disagree at the edges, the nearest depth inside is taken.
import cv2
DEPTH_MAP = sys.argv[3] if len(sys.argv) > 3 else None
HALF = 0.032       # half the thickness at the highest point, in logo widths (the top view: about 6 % through)
FILLET = 2.2       # the rounding of the edge, in photo pixels
if DEPTH_MAP:
    dm = cv2.imread(DEPTH_MAP, 0).astype(np.float32)
    dmask = (dm > 25).astype(np.float32)
    amask = inside.astype(np.float32)
    # first guess: bounding box onto bounding box
    def bbox(m):
        ys_, xs_ = np.nonzero(m > 0.5); return xs_.min(), xs_.max(), ys_.min(), ys_.max()
    ax0, ax1, ay0, ay1 = bbox(amask); dx0, dx1, dy0, dy1 = bbox(dmask)
    sx = (ax1 - ax0) / (dx1 - dx0); sy = (ay1 - ay0) / (dy1 - dy0)
    M = np.array([[sx, 0, ax0 - dx0 * sx], [0, sy, ay0 - dy0 * sy]], np.float32)
    # then refine on blurred silhouettes, at a quarter size
    q = 0.25
    small_a = cv2.GaussianBlur(cv2.resize(amask, None, fx=q, fy=q), (0, 0), 3)
    warp0 = cv2.warpAffine(dmask, M, (W, H))
    small_d = cv2.GaussianBlur(cv2.resize(warp0, None, fx=q, fy=q), (0, 0), 3)
    E = np.eye(2, 3, dtype=np.float32)
    try:
        _, E = cv2.findTransformECC(small_a, small_d, E, cv2.MOTION_AFFINE, (cv2.TERM_CRITERIA_EPS | cv2.TERM_CRITERIA_COUNT, 300, 1e-6), None, 5)
    except cv2.error as e:
        print('ecc failed, bbox fit only', e)
    E3 = np.vstack([E, [0, 0, 1]]); E3[:2, 2] /= q
    M3 = np.vstack([M, [0, 0, 1]])
    # ECC maps template (alpha) coords to input (warped depth) coords: depth_px = M^-1 * E * alpha_px
    full = np.linalg.inv(M3) @ E3
    Dw = cv2.warpAffine(dm, full[:2].astype(np.float32), (W, H), flags=cv2.INTER_CUBIC | cv2.WARP_INVERSE_MAP)
    Mw = cv2.warpAffine(dmask, full[:2].astype(np.float32), (W, H), flags=cv2.INTER_LINEAR | cv2.WARP_INVERSE_MAP) > 0.5
    iou = (Mw & inside).sum() / (Mw | inside).sum()
    print('silhouette match', round(float(iou), 3))
    # inside the photo's outline but outside the depth map's: take the nearest depth that is inside both
    good = Mw & inside & (Dw > 40)
    _, (iy_, ix_) = ndi.distance_transform_edt(~good, return_indices=True)
    Dw = np.where(good, Dw, Dw[iy_, ix_])
    # the depth map gives only the big shape (a mirror shows every ripple of a jpeg), so it is smoothed hard
    Dw = cv2.GaussianBlur(Dw, (0, 0), UP * 4.0)
    dn = np.clip((Dw - 40) / (255 - 40), 0, 1)
else:
    dn = None

# across each branch a round section (the v2 balloon, laplace(phi) = -1): a narrow branch is a round tube, lower than
# its neighbours; past ROUND photo pixels of half-width the depth map alone sets the height
from scipy.sparse import coo_matrix
from scipy.sparse.linalg import spsolve
SOLVE = 2
small = ndi.zoom(f, SOLVE / UP, order=1) > 0.5
ids = -np.ones(small.shape, np.int64)
iy, ix = np.nonzero(small)
ids[iy, ix] = np.arange(len(iy))
rows, cols, vals = [np.arange(len(iy))], [np.arange(len(iy))], [np.full(len(iy), 4.0)]
for dy, dx in ((1, 0), (-1, 0), (0, 1), (0, -1)):
    ny_, nx_ = iy + dy, ix + dx
    ok = (ny_ >= 0) & (ny_ < small.shape[0]) & (nx_ >= 0) & (nx_ < small.shape[1])
    j = np.full(len(iy), -1); j[ok] = ids[ny_[ok], nx_[ok]]
    m = j >= 0
    rows.append(np.arange(len(iy))[m]); cols.append(j[m]); vals.append(np.full(m.sum(), -1.0))
A = coo_matrix((np.concatenate(vals), (np.concatenate(rows), np.concatenate(cols))), shape=(len(iy), len(iy))).tocsc()
phi = np.zeros(small.shape); phi[iy, ix] = spsolve(A, np.ones(len(iy)))
tube = np.sqrt(2 * np.maximum(phi, 0)) / SOLVE          # in photo pixels
tube = ndi.zoom(tube, (H / tube.shape[0], W / tube.shape[1]), order=3)
ROUND = 7.0
t = np.clip(tube / ROUND, 0, 1)
rim = np.sqrt(np.maximum(t * (2 - t), 0))
if dn is not None:
    # v3's volume (the one Lelouch liked) with the photo's own pattern pressed into the front (27.11 v5: v3 was «текучая,
    # нет узора спереди»; v4's rims and hollows came out flat). The photo's thin dark strokes are the grooves between its
    # tubes: a black-hat (closing minus the image) finds dark lines thinner than GROOVE_W, not the wide dark middle.
    z = HALF * W * (0.25 + 0.75 * dn) * rim
    if os.environ.get('PROFILE', 'v6') == 'v6':
        # v6 (27.11, Lelouch: «как пирамида уходит по краям… объём создают края и впадины, а не выдавлено»): the depth is
        # made at the edges. From every edge and hole the surface climbs as a straight slope (a pyramid's face, SLOPE up per
        # pixel across) to a sharp spine along the middle of each narrow branch; on the wide parts the slopes run out onto
        # the depth map's surface (a smooth minimum, so the meeting is a soft crease, not a step).
        SLOPE = float(os.environ.get('SLOPE', '0.9'))
        de = ndi.distance_transform_edt(inside).astype(np.float32)
        de = ndi.gaussian_filter(de, UP * 0.45)                        # the spine crisp but not jagged
        roof = SLOPE * de
        top = HALF * W * (0.3 + 0.7 * dn)
        kb = 0.12 * top + 2.0                                          # blend width of the smooth minimum
        hmin = np.clip(0.5 + 0.5 * (top - roof) / kb, 0, 1)
        z = top * (1 - hmin) + roof * hmin - kb * hmin * (1 - hmin)
        z = np.maximum(z, 0)
        # the photo's dark middle (the V from the top spike down to the bottom tip, the pockets, the dark bands under the
        # wing tubes) is the TOP face of the emblem, level, and everything else comes down from it smoothly to the edges
        # (27.11, Lelouch: «не впадины, а наоборот поверхность что сверху, а остальное плавно переходит»). The fall is a
        # membrane: laplace(u) = 0 with u = 1 on the top face and 0 on the outline; the spikes far from it keep their spine.
        ph = np.array(im)[y0:y1 + 1, x0:x1 + 1].astype(np.float32)
        lumc = np.where(ph[..., 3] > 128, ph[..., :3].mean(-1), 255).astype(np.float32)
        lumc = cv2.GaussianBlur(lumc, (0, 0), 2.5)
        core = ((lumc < 115) & (ph[..., 3] > 200)).astype(np.uint8)
        n_, lab_, st_, _ = cv2.connectedComponentsWithStats(core)
        keep = np.zeros_like(core)
        for i in range(1, n_):
            if st_[i, 4] > 150: keep[lab_ == i] = 1
        # membrane at SOLVE scale
        insS = small
        topS = (cv2.resize(keep.astype(np.float32), (insS.shape[1], insS.shape[0]), interpolation=cv2.INTER_LINEAR) > 0.5) & insS
        free = insS & ~topS
        fy, fx = np.nonzero(free)
        fid = -np.ones(insS.shape, np.int64); fid[fy, fx] = np.arange(len(fy))
        r_, c_, v_ = [np.arange(len(fy))], [np.arange(len(fy))], [np.full(len(fy), 4.0)]
        rhs = np.zeros(len(fy))
        for dy, dx in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            ny_, nx_ = np.clip(fy + dy, 0, insS.shape[0] - 1), np.clip(fx + dx, 0, insS.shape[1] - 1)
            j = fid[ny_, nx_]
            m = j >= 0
            r_.append(np.arange(len(fy))[m]); c_.append(j[m]); v_.append(np.full(m.sum(), -1.0))
            rhs += topS[ny_, nx_].astype(float)                   # neighbours on the top face hold u = 1
        Am = coo_matrix((np.concatenate(v_), (np.concatenate(r_), np.concatenate(c_))), shape=(len(fy), len(fy))).tocsc()
        uS = topS.astype(np.float64); uS[fy, fx] = spsolve(Am, rhs)
        u = cv2.resize(uS.astype(np.float32), (W, H), interpolation=cv2.INTER_CUBIC)
        u = np.clip(cv2.GaussianBlur(u, (0, 0), UP * 1.2), 0, 1)
        top0 = float(np.percentile(top[inside], 90))
        zm = top0 * np.sqrt(u) * np.clip(de / (1.5 * UP), 0, 1) ** 0.5     # sqrt: a soft shoulder, not a cone
        # the spikes: their own spine, lower than the top face
        zr = np.minimum(roof, 0.45 * top0)
        kb2 = 0.08 * top0 + 1.0
        hmx = np.clip(0.5 + 0.5 * (zm - zr) / kb2, 0, 1)
        z = zr * (1 - hmx) + zm * hmx + kb2 * hmx * (1 - hmx)              # smooth maximum
    lum0 = np.array(Image.fromarray(np.array(im)[y0:y1 + 1, x0:x1 + 1, :3]).convert('L'), np.float32)
    lum = cv2.resize(lum0, (W, H), interpolation=cv2.INTER_CUBIC)
    GROOVE_W = 7 * UP
    kern = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (GROOVE_W, GROOVE_W))
    bh = cv2.morphologyEx(lum, cv2.MORPH_BLACKHAT, kern)
    g = np.clip((bh - 35.0) / 80.0, 0, 1)          # only the clear dark lines, not every glint
    g = cv2.GaussianBlur(g, (0, 0), UP * 1.6)
    g *= np.clip(ndi.distance_transform_edt(inside) / (2.5 * UP), 0, 1)   # not at the very edge
    GROOVE_D = float(os.environ.get('GROOVE_D', '0'))   # 0 = v3 as Lelouch liked it; 0.32 = v5 (rejected 27.11)
    z = z * (1 - GROOVE_D * g)
else:
    # no depth map: the balloon alone (27.11 v2, kept on Lelouch's word): every branch round, the middle swelling
    zb = tube * UP
    REF = 6 * UP
    z = np.where(zb > REF, REF * (np.maximum(zb, REF) / REF) ** 0.72, zb) * DEPTH
z = cv2.GaussianBlur(z.astype(np.float32), (0, 0), UP * 0.7)
z[~inside] = 0
if os.environ.get('OUTLINE') == 'depth':
    MATCAP_ON = False
else:
    MATCAP_ON = True
# the material from the photo itself (27.11, Lelouch: «как на фото по цвету»): the model is the photo's own outline, so
# every pixel of the photo has a known surface direction here; the photo's colour, gathered by direction, is a matcap:
# a surface turned that way looks as it does in the photo. Written next to the mesh as <out>-matcap.png.
if MATCAP_ON:
    MATCAP = 256
    rgb = np.array(im)[y0:y1 + 1, x0:x1 + 1, :3].astype(np.float32)
    alpha0 = np.array(im)[y0:y1 + 1, x0:x1 + 1, 3]
    gy_, gx_ = np.gradient(z)                            # z in upsampled pixels per pixel
    nz = 1.0 / np.sqrt(gx_ ** 2 + gy_ ** 2 + 1)
    nxm, nym = -gx_ * nz, gy_ * nz                        # image y goes down, normal y up
    small_n = lambda a: a[UP // 2::UP, UP // 2::UP][:alpha0.shape[0], :alpha0.shape[1]]
    NX, NY = small_n(nxm), small_n(nym)
    ok = (alpha0 > 230) & small_n(inside)
    ok &= ndi.binary_erosion(alpha0 > 230, iterations=1)  # not the antialiased rim
    u = np.clip(((NX[ok] * 0.5 + 0.5) * (MATCAP - 1)).round().astype(int), 0, MATCAP - 1)
    v = np.clip(((0.5 - NY[ok] * 0.5) * (MATCAP - 1)).round().astype(int), 0, MATCAP - 1)
    acc = np.zeros((MATCAP, MATCAP, 3)); cnt = np.zeros((MATCAP, MATCAP))
    np.add.at(acc, (v, u), rgb[ok]); np.add.at(cnt, (v, u), 1)
    # spread the known directions over the empty ones (normalised blur, then the nearest for what is still empty)
    accb = np.stack([ndi.gaussian_filter(acc[..., c], 3.5) for c in range(3)], -1)
    cntb = ndi.gaussian_filter(cnt, 3.5)
    mc = accb / np.maximum(cntb, 1e-6)[..., None]
    known = cntb > 0.02
    _, (iy2, ix2) = ndi.distance_transform_edt(~known, return_indices=True)
    mc = mc[iy2, ix2]
    yy, xx = np.mgrid[0:MATCAP, 0:MATCAP]
    disc = ((xx - (MATCAP - 1) / 2) ** 2 + (yy - (MATCAP - 1) / 2) ** 2) <= ((MATCAP - 1) / 2) ** 2
    # averaging softens it; the photo's own contrast back: its darkest and brightest chrome as black and white
    lum = mc[disc].mean(-1)
    lo, hi = np.percentile(lum, 3), np.percentile(lum, 99.5)
    mc = np.clip((mc - lo) / (hi - lo), 0, 1) ** 1.25 * 255
    mc[~disc] = 0
    Image.fromarray(np.clip(mc, 0, 255).astype(np.uint8)).save(OUT.rsplit('.', 1)[0] + '-matcap.png')
    print('matcap bins with photo data', int((cnt > 0).sum()), 'of', int(disc.sum()))

# signed field for the cut: >0 inside
sf = f - 0.5

gy = np.arange(0, H, STEP)
gx = np.arange(0, W, STEP)
GY, GX = np.meshgrid(gy, gx, indexing='ij')
S = sf[GY, GX]
Z = z[GY, GX]
ny, nx = S.shape

scale = 1.0 / W
cx, cy = W / 2, H / 2

verts = []          # (x, y, z) front; back gets -z for interior verts
vid_front = -np.ones((ny, nx), np.int64)
vid_back = -np.ones((ny, nx), np.int64)
edge_vid = {}       # shared rim verts (z = 0), keyed by grid edge


def P(iy, ix):
    return (gx[ix] - cx) * scale, -(gy[iy] - cy) * scale


# the shield's bow (27.11 v7, from the turntable video): the middle stands forward, the wings and their spikes sweep
# back; front and back are laid on this bent mid surface, so the sigil is curved as a whole, not a flat plate
BOW = float(os.environ.get('BOW', '0.10'))          # how far back the wing tips sit, in logo widths
MID = -BOW * ((GX - cx) / (W / 2)) ** 2 * W * scale
MID -= MID.max()
for iy in range(ny):
    for ix in range(nx):
        if S[iy, ix] > 0:
            x, y = P(iy, ix)
            zz = Z[iy, ix] * scale
            vid_front[iy, ix] = len(verts); verts.append((x, y, MID[iy, ix] + zz))
            vid_back[iy, ix] = len(verts); verts.append((x, y, MID[iy, ix] - zz))


def rim(p, q):
    key = (p, q) if p < q else (q, p)
    v = edge_vid.get(key)
    if v is None:
        (ay, ax), (by, bx) = p, q
        sa, sb = S[ay, ax], S[by, bx]
        t = sa / (sa - sb)
        xa, ya = P(ay, ax); xb, yb = P(by, bx)
        v = len(verts); verts.append((xa + (xb - xa) * t, ya + (yb - ya) * t, float(MID[ay, ax] + (MID[by, bx] - MID[ay, ax]) * t)))
        edge_vid[key] = v
    return v


tris = []


def tri(pts):
    """pts: 3 grid points (iy, ix), counter-clockwise on screen. Emits the inside part, front and back."""
    ins = [S[p] > 0 for p in pts]
    n = sum(ins)
    if n == 0:
        return
    if n == 3:
        poly = [('g', p) for p in pts]
    else:
        poly = []
        for i in range(3):
            p, q = pts[i], pts[(i + 1) % 3]
            if ins[i]:
                poly.append(('g', p))
            if ins[i] != ins[(i + 1) % 3]:
                poly.append(('r', rim(p, q)))
    def ids(side):
        out = []
        for kind, v in poly:
            if kind == 'r':
                out.append(v)
            else:
                out.append(int((vid_front if side == 0 else vid_back)[v]))
        return out
    fr = ids(0); bk = ids(1)
    for k in range(1, len(fr) - 1):
        tris.append((fr[0], fr[k], fr[k + 1]))
        tris.append((bk[0], bk[k + 1], bk[k]))


for iy in range(ny - 1):
    for ix in range(nx - 1):
        a_, b_, c_, d_ = (iy, ix), (iy, ix + 1), (iy + 1, ix + 1), (iy + 1, ix)
        # screen y goes down with iy, world y up: (a, d, c) is counter-clockwise in world
        tri((a_, d_, c_))
        tri((a_, c_, b_))

V = np.array(verts, np.float32)
T = np.array(tris, np.uint32)
with open(OUT, 'wb') as fh:
    fh.write(struct.pack('<II', len(V), len(T)))
    fh.write(V.tobytes()); fh.write(T.tobytes())
print('verts', len(V), 'tris', len(T), 'size', round((8 + V.nbytes + T.nbytes) / 1e6, 2), 'MB',
      'aspect', round(H / W, 3), 'zmax', round(float(V[:, 2].max()), 4))
