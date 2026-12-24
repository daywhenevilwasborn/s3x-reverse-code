import { describe, expect, it } from 'vitest';
import type { TreeNode } from '@shared/cardinal-tree';
import { CARDINAL_AREAS } from '@modules/agents/api';
import { layoutTree, lookAt, placeNames, R_DISC, TREE_H, TREE_W, wholeView } from './tree-layout';

const keys = CARDINAL_AREAS.map((a) => a.key);
const node = (id: string, area: string, parent: string | null, kind: TreeNode['kind'] = 'card'): TreeNode => ({ id, area, parent, kind, state: 'bud', title: id, detail: '', proof: '', at: null, url: '' });
/** every part with its branches from the code, four grown ones, a full card chain and its own rays: the tree at its fullest */
const full = CARDINAL_AREAS.flatMap((a) => [
  ...Array.from({ length: a.grow.length + 4 }, (_, i) => node(`b:${a.key}:${i}`, a.key, null, 'branch')),
  ...[0, 1, 2].map((i) => node(`c:${a.key}:${i}`, a.key, `b:${a.key}:0`)),
  node(`q:${a.key}`, a.key, `c:${a.key}:0`, 'quest'),
  ...[0, 1, 2, 3, 4, 5].map((i) => node(`r:${a.key}:${i}`, a.key, null, 'rule')),
]);

describe('the tree’s layout (23.12)', () => {
  it('places every node once, inside the picture, and no two on top of each other even when the tree is full', () => {
    const l = layoutTree(keys, full);
    expect(l.nodes.map((n) => n.node.id).sort()).toEqual(full.map((n) => n.id).sort());
    expect(l.links).toHaveLength(full.length);
    for (const n of l.nodes) {
      expect(n.x).toBeGreaterThan(12);
      expect(n.x).toBeLessThan(TREE_W - 12);
      expect(n.y).toBeGreaterThan(12);
      expect(n.y).toBeLessThan(TREE_H - 12);
    }
    let nearest = Infinity;
    l.nodes.forEach((a, i) => l.nodes.slice(i + 1).forEach((b) => (nearest = Math.min(nearest, Math.hypot(a.x - b.x, a.y - b.y)))));
    expect(nearest).toBeGreaterThan(12);
  });

  it('puts a quest right after the card it stands on, further from the core', () => {
    const l = layoutTree(keys, full);
    const at = (id: string) => l.nodes.findIndex((n) => n.node.id === id);
    expect(at('q:memory')).toBe(at('c:memory:0') + 1);
    expect(l.nodes[at('q:memory')]!.t).toBe(l.nodes[at('b:memory:0')]!.t);
  });

  it('finds every part’s name a free place, in a young tree, a full one and a lopsided one', () => {
    const names = new Map(CARDINAL_AREAS.map((a) => [a.key, a.short]));
    const trees = [full.filter((n) => n.kind === 'branch'), full, ...keys.map((k) => full.filter((n) => n.area === k || n.id.endsWith(':0')))];
    for (const nodes of trees) {
      const { areas } = layoutTree(keys, nodes);
      const at = placeNames(areas, names);
      const boxes = areas.map((a) => {
        const p = at.get(a.key)!;
        const w = names.get(a.key)!.length * 9;
        const x = a.x + p.x - (p.anchor === 'middle' ? w / 2 : p.anchor === 'end' ? w : 0);
        return { x0: x, x1: x + w, y0: a.y + p.y - 11, y1: a.y + p.y + 1 };
      });
      const discs = areas.map((a) => ({ x0: a.x - R_DISC, x1: a.x + R_DISC, y0: a.y - R_DISC, y1: a.y + R_DISC }));
      const all = [...boxes, ...discs];
      boxes.forEach((b, i) => all.forEach((o, j) => i !== j && expect(b.x0 < o.x1 && o.x0 < b.x1 && b.y0 < o.y1 && o.y0 < b.y1, `${areas[i]!.key} on ${j}`).toBe(false)));
    }
  });

  it('keeps a node whose parent is gone, and the look never leaves the tree', () => {
    expect(layoutTree(keys, [node('x', 'memory', 'card:404')]).nodes).toHaveLength(1);
    const whole = { x: 10, y: 20, w: 400, h: 200 };
    expect(lookAt({ x: 0, y: 0 }, 2, whole)).toEqual({ x: 10, y: 20, w: 200, h: 100 });
    expect(lookAt({ x: 999, y: 999 }, 2, whole)).toMatchObject({ x: 210, y: 120 });
    expect(lookAt({ x: 5, y: 5 }, 0.2, whole)).toEqual(whole);
  });

  it('shows the whole tree in one proportion, a young tree larger than a grown one', () => {
    const young = layoutTree(keys, full.filter((n) => n.kind === 'branch'));
    const a = wholeView(young);
    const b = wholeView(layoutTree(keys, full));
    expect(a.w).toBeLessThan(b.w);
    for (const v of [a, b]) expect(v.w / v.h).toBeCloseTo(TREE_W / TREE_H, 5);
    for (const n of young.nodes) expect(n.x > a.x && n.x < a.x + a.w && n.y > a.y && n.y < a.y + a.h).toBe(true);
  });
});
