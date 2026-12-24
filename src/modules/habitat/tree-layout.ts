import type { TreeNode } from '@shared/cardinal-tree';

/**
 * Where everything stands on the Cardinal's tree: the core in the middle, the parts of REVERSE round it, each with its
 * own sector; in the sector a ray for every branch, and along the ray what hangs on it, a quest right after the card it
 * stands on. What grows from the part itself (rules, mechanics) has rays of its own. A sector is as wide as it has rays,
 * so the tree spreads by itself as it grows. Pure: the same nodes always stand in the same places.
 */
export const TREE_W = 1400;
export const TREE_H = 940;
export const TREE_CX = TREE_W / 2;
export const TREE_CY = TREE_H / 2;
/** the picture is wider than tall: circles become ellipses */
export const STRETCH = 1.44;
export const R_AREA = 182;
export const R_BRANCH = 272;
const STEP = 31;
const FIRST_LEAF = R_BRANCH + 33;
/** nodes of the part itself on one ray */
const LOOSE_ON_RAY = 4;
/** the empty space between two sectors, in rays */
const GAP = 0.9;
/** a part with few rays still gets room for its disc and its name */
const RAYS_MIN = 4.6;

export interface Point {
  x: number;
  y: number;
}
export interface PlacedNode extends Point {
  node: TreeNode;
  /** the angle of its ray, radians */
  t: number;
}
export interface PlacedArea extends Point {
  key: string;
  t: number;
  /** the sector's edges, radians */
  from: number;
  to: number;
}
export interface TreeLink {
  id: string;
  d: string;
  area: string;
  /** the node the line leads to: the line is lit as far as that node is */
  to: string;
}
export interface TreeLayout {
  areas: PlacedArea[];
  nodes: PlacedNode[];
  links: TreeLink[];
  /** the arc through the branches of one part */
  arcs: { area: string; d: string }[];
}

export const polar = (r: number, t: number): Point => ({ x: TREE_CX + r * STRETCH * Math.cos(t), y: TREE_CY + r * Math.sin(t) });
const n1 = (v: number): string => v.toFixed(1);

/** A line bent a little to one side, so the tree reads as grown, not as drawn with a ruler. */
function bent(a: Point, b: Point, bend: number): string {
  const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  const mx = (a.x + b.x) / 2 - ((b.y - a.y) / len) * bend;
  const my = (a.y + b.y) / 2 + ((b.x - a.x) / len) * bend;
  return `M${n1(a.x)},${n1(a.y)} Q${n1(mx)},${n1(my)} ${n1(b.x)},${n1(b.y)}`;
}

/** What hangs under a node, each followed by its own: a card, then the quest that stands on it. */
function chain(of: string, children: ReadonlyMap<string, TreeNode[]>): TreeNode[] {
  return (children.get(of) ?? []).flatMap((n) => [n, ...chain(n.id, children)]);
}

export function layoutTree(areaKeys: readonly string[], nodes: readonly TreeNode[]): TreeLayout {
  const children = new Map<string, TreeNode[]>();
  for (const n of nodes) if (n.parent) children.set(n.parent, [...(children.get(n.parent) ?? []), n]);
  const known = new Set(nodes.map((n) => n.id));

  const sectors = areaKeys.map((key) => {
    const own = nodes.filter((n) => n.area === key && (n.parent === null || !known.has(n.parent)));
    const branches = own.filter((n) => n.kind === 'branch').map((n) => ({ head: n as TreeNode | null, list: chain(n.id, children) }));
    const loose = own.filter((n) => n.kind !== 'branch').flatMap((n) => [n, ...chain(n.id, children)]);
    const looseRays: { head: TreeNode | null; list: TreeNode[] }[] = [];
    for (let i = 0; i < loose.length; i += LOOSE_ON_RAY) looseRays.push({ head: null, list: loose.slice(i, i + LOOSE_ON_RAY) });
    // what works in the part stands in the middle of its sector, the directions on both sides
    const half = Math.ceil(branches.length / 2);
    return { key, rays: [...branches.slice(0, half), ...looseRays, ...branches.slice(half)] };
  });
  const room = (rays: number): number => Math.max(RAYS_MIN, rays) + GAP;
  const total = sectors.reduce((s, x) => s + room(x.rays.length), 0);
  const unit = (2 * Math.PI) / total;

  const out: TreeLayout = { areas: [], nodes: [], links: [], arcs: [] };
  // the first part stands at the top, its sector's middle on the vertical
  let t = -Math.PI / 2 - (room(sectors[0]?.rays.length ?? 0) * unit) / 2;
  for (const s of sectors) {
    const width = room(s.rays.length) * unit;
    // fewer rays than room: they stand in the middle of it
    const spare = (room(s.rays.length) - GAP - s.rays.length) / 2;
    const mid = t + width / 2;
    const at = polar(R_AREA, mid);
    out.areas.push({ key: s.key, t: mid, from: t, to: t + width, ...at });
    const heads: number[] = [];
    s.rays.forEach((ray, i) => {
      const a = t + (GAP / 2 + spare + i + 0.5) * unit;
      let prev: Point = at;
      let r = FIRST_LEAF;
      const bend = (a - mid) * 46;
      if (ray.head) {
        const p = polar(R_BRANCH, a);
        out.nodes.push({ node: ray.head, t: a, ...p });
        out.links.push({ id: `l:${ray.head.id}`, d: bent(at, p, bend), area: s.key, to: ray.head.id });
        heads.push(a);
        prev = p;
      } else r = R_BRANCH;
      ray.list.forEach((node, k) => {
        const p = polar(r + k * STEP, a);
        out.nodes.push({ node, t: a, ...p });
        out.links.push({ id: `l:${node.id}`, d: k === 0 && !ray.head ? bent(at, p, bend) : bent(prev, p, 0), area: s.key, to: node.id });
        prev = p;
      });
    });
    if (heads.length > 1) {
      const a = polar(R_BRANCH, heads[0]!);
      const b = polar(R_BRANCH, heads[heads.length - 1]!);
      out.arcs.push({ area: s.key, d: `M${n1(a.x)},${n1(a.y)} A${n1(R_BRANCH * STRETCH)},${R_BRANCH} 0 0 1 ${n1(b.x)},${n1(b.y)}` });
    }
    t += width;
  }
  return out;
}

/** the disc of a part, and a name's letter: 14 px of the mono face with its spacing */
export const R_DISC = 31;
const LETTER = 9;
const LINE = 15;

export interface NamePlace {
  /** from the middle of the part's disc */
  x: number;
  y: number;
  anchor: 'start' | 'middle' | 'end';
}

/**
 * Where the parts' names stand: under the disc, over it or beside it on the core's side, whichever is free of the other
 * discs and names. The sectors turn as the tree grows, so a place fixed once would sooner or later lie on a neighbour.
 */
export function placeNames(areas: readonly PlacedArea[], names: ReadonlyMap<string, string>): Map<string, NamePlace> {
  type Box = [x0: number, y0: number, x1: number, y1: number];
  const hit = (a: Box, b: Box): number => Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])) * Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
  const taken: Box[] = areas.map((a) => [a.x - R_DISC, a.y - R_DISC, a.x + R_DISC, a.y + R_DISC]);
  const out = new Map<string, NamePlace>();
  for (const a of areas) {
    const w = (names.get(a.key) ?? a.key).length * LETTER;
    const under: NamePlace = { x: 0, y: R_DISC + 16, anchor: 'middle' };
    const over: NamePlace = { x: 0, y: -R_DISC - 8, anchor: 'middle' };
    const beside: NamePlace = a.x < TREE_CX ? { x: R_DISC + 7, y: 5, anchor: 'start' } : { x: -R_DISC - 7, y: 5, anchor: 'end' };
    const order = Math.sin(a.t) > 0.45 ? [over, beside, under] : [under, beside, over];
    const boxed = order.map((p) => {
      const left = a.x + p.x - (p.anchor === 'middle' ? w / 2 : p.anchor === 'end' ? w : 0);
      const box: Box = [left, a.y + p.y - LINE + 3, left + w, a.y + p.y + 3];
      return { p, box, cost: taken.reduce((s, t) => s + hit(box, t), 0) };
    });
    const best = boxed.reduce((x, y) => (y.cost < x.cost ? y : x));
    taken.push(best.box);
    out.set(a.key, best.p);
  }
  return out;
}

export interface ViewBox {
  x: number;
  y: number;
  w: number;
  h: number;
}
export const ZOOM_MAX = 4;
const MARGIN = 44;

/** The whole tree as large as it can stand in the picture: it moves back by itself as the tree grows. */
export function wholeView(l: TreeLayout): ViewBox {
  const xs = [...l.nodes, ...l.areas].map((p) => p.x);
  const ys = [...l.nodes, ...l.areas].map((p) => p.y);
  if (xs.length === 0) return { x: 0, y: 0, w: TREE_W, h: TREE_H };
  const [x0, x1, y0, y1] = [Math.min(...xs) - MARGIN, Math.max(...xs) + MARGIN, Math.min(...ys) - MARGIN, Math.max(...ys) + MARGIN];
  const w = Math.max(x1 - x0, ((y1 - y0) * TREE_W) / TREE_H);
  const h = (w * TREE_H) / TREE_W;
  return { x: (x0 + x1 - w) / 2, y: (y0 + y1 - h) / 2, w, h };
}

/** The picture at this zoom round this point, never past the edges of the whole. */
export function lookAt(c: Point, zoom: number, whole: ViewBox): ViewBox {
  const z = Math.min(ZOOM_MAX, Math.max(1, zoom));
  const w = whole.w / z;
  const h = whole.h / z;
  const within = (v: number, from: number, size: number, part: number): number => Math.min(from + size - part, Math.max(from, v - part / 2));
  return { x: within(c.x, whole.x, whole.w, w), y: within(c.y, whole.y, whole.h, h), w, h };
}
