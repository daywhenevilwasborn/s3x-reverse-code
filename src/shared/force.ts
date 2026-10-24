import { seeded } from './graph';

/**
 * A small deterministic force-directed layout (repulsion, springs on edges, gravity to the centre,
 * damping) for the vault graph. Pure: the canvas calls `stepSim` from its own animation loop.
 * Same input + same seed = same picture.
 */
export interface SimNode {
  id: string;
  x: number;
  y: number;
  vx: number;
  vy: number;
  /** radius, also used to keep nodes apart */
  r: number;
  pinned: boolean;
}

export interface Sim {
  nodes: SimNode[];
  index: Map<string, number>;
  links: [number, number][];
  /** cooling: 1 = hot, 0 = settled; dragging reheats it */
  alpha: number;
  /** the preferred length of a link */
  distance: number;
}

export function createSim(nodes: readonly { id: string; r?: number; x?: number; y?: number }[], edges: readonly { a: string; b: string }[], seed = 'vault', distance = 70): Sim {
  const rnd = seeded(seed);
  const list: SimNode[] = nodes.map((n, i) => {
    const angle = (i / Math.max(1, nodes.length)) * Math.PI * 2 + rnd() * 0.4;
    const radius = distance * (1 + Math.sqrt(nodes.length) * 0.35) * (0.4 + rnd() * 0.6);
    return { id: n.id, x: n.x ?? Math.cos(angle) * radius, y: n.y ?? Math.sin(angle) * radius, vx: 0, vy: 0, r: n.r ?? 5, pinned: false };
  });
  const index = new Map(list.map((n, i) => [n.id, i]));
  const links: [number, number][] = [];
  for (const e of edges) {
    const a = index.get(e.a);
    const b = index.get(e.b);
    if (a !== undefined && b !== undefined && a !== b) links.push([a, b]);
  }
  return { nodes: list, index, links, alpha: 1, distance };
}

/** One simulation step; returns false once the layout has settled (nothing moves noticeably). */
export function stepSim(sim: Sim, dt = 1): boolean {
  const { nodes, links, distance } = sim;
  const n = nodes.length;
  if (n === 0 || sim.alpha < 0.004) return false;
  const a = sim.alpha;
  // repulsion (all pairs: fine for the few hundred nodes a local graph holds)
  for (let i = 0; i < n; i += 1) {
    const p = nodes[i]!;
    for (let j = i + 1; j < n; j += 1) {
      const q = nodes[j]!;
      let dx = q.x - p.x;
      let dy = q.y - p.y;
      let d2 = dx * dx + dy * dy;
      if (d2 < 0.01) {
        dx = (i % 2 ? 1 : -1) * 0.1;
        dy = (j % 2 ? 1 : -1) * 0.1;
        d2 = dx * dx + dy * dy;
      }
      const d = Math.sqrt(d2);
      const force = ((distance * distance * 1.6) / d2) * a;
      const fx = (dx / d) * force;
      const fy = (dy / d) * force;
      p.vx -= fx;
      p.vy -= fy;
      q.vx += fx;
      q.vy += fy;
      const min = p.r + q.r + 4;
      if (d < min) {
        const push = (min - d) * 0.5;
        p.vx -= (dx / d) * push;
        p.vy -= (dy / d) * push;
        q.vx += (dx / d) * push;
        q.vy += (dy / d) * push;
      }
    }
  }
  // springs
  for (const [ia, ib] of links) {
    const p = nodes[ia]!;
    const q = nodes[ib]!;
    const dx = q.x - p.x;
    const dy = q.y - p.y;
    const d = Math.sqrt(dx * dx + dy * dy) || 0.01;
    const k = ((d - distance) / d) * 0.06 * a;
    p.vx += dx * k;
    p.vy += dy * k;
    q.vx -= dx * k;
    q.vy -= dy * k;
  }
  // gravity + integration
  for (const p of nodes) {
    p.vx -= p.x * 0.012 * a;
    p.vy -= p.y * 0.012 * a;
    p.vx *= 0.82;
    p.vy *= 0.82;
    if (p.pinned) {
      p.vx = 0;
      p.vy = 0;
    } else {
      p.x += p.vx * dt;
      p.y += p.vy * dt;
    }
  }
  sim.alpha *= 0.985;
  return true;
}

/** Reheats the layout after a drag or a change of the graph. */
export const reheat = (sim: Sim, alpha = 0.5): void => {
  sim.alpha = Math.max(sim.alpha, alpha);
};

/** Bounding box of the current positions (for fitting the view). */
export function bounds(sim: Sim): { minX: number; maxX: number; minY: number; maxY: number } {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const p of sim.nodes) {
    minX = Math.min(minX, p.x - p.r);
    maxX = Math.max(maxX, p.x + p.r);
    minY = Math.min(minY, p.y - p.r);
    maxY = Math.max(maxY, p.y + p.r);
  }
  return sim.nodes.length ? { minX, maxX, minY, maxY } : { minX: -1, maxX: 1, minY: -1, maxY: 1 };
}
