/** A live part's texture as cut from the sheet (scripts/chrome-skin/live/prep-parts.py): size, glass window, body. */
export interface PartMeta {
  readonly W: number;
  readonly H: number;
  /** the glass window, x0 y0 x1 y1 */
  readonly glass: readonly number[];
  /** the rim without its thorns, x0 y0 x1 y1 */
  readonly body: readonly number[];
}

/** Where the plate's canvas sits on its element and how the sheet is scaled into it. */
export interface PlateLayout {
  /** css px per sheet px, vertical and horizontal (they differ only when a part is squeezed) */
  readonly k: number;
  readonly kx: number;
  /** sheet px added to the middle of the part (negative: taken out of it) */
  readonly stretch: number;
  /** the canvas box relative to the element's border box, css px */
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/** the caps (rounded ends with their thorns) are never cut: this many body heights of the body stay */
const MIN_BODY = 2.4;

/**
 * How a part lies on an element of w × h css px. 'body': the rim without thorns covers the element's box (as the
 * picture skin does with border-image) and the thorns reach out past it; a wider element stretches the plain middle
 * of the rim, a narrower one loses some of it, and one narrower still is squeezed. 'whole': the whole part, thorns
 * included, is the element (the toggle, which the picture skin also draws whole).
 */
export function plateLayout(meta: PartMeta, w: number, h: number, mode: 'body' | 'whole'): PlateLayout {
  if (mode === 'whole') return { k: h / meta.H, kx: w / meta.W, stretch: 0, left: 0, top: 0, width: w, height: h };
  const bodyW = meta.body[2]! - meta.body[0]!;
  const bodyH = meta.body[3]! - meta.body[1]!;
  const k = h / bodyH;
  const minCut = -Math.max(0, bodyW - MIN_BODY * bodyH);
  let stretch = w / k - bodyW;
  let kx = k;
  if (stretch < minCut) {
    stretch = minCut;
    kx = w / (bodyW + stretch);
  }
  return {
    k,
    kx,
    stretch,
    left: -meta.body[0]! * kx,
    top: -meta.body[1]! * k,
    width: (meta.W + stretch) * kx,
    height: meta.H * k,
  };
}
