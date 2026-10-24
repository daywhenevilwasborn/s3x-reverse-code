import { describe, expect, it } from 'vitest';
import { bounds, createSim, reheat, stepSim } from './force';

const ring = (n: number) => ({
  nodes: Array.from({ length: n }, (_, i) => ({ id: `n${i}` })),
  edges: Array.from({ length: n }, (_, i) => ({ a: `n${i}`, b: `n${(i + 1) % n}` })),
});
const run = (sim: ReturnType<typeof createSim>, steps = 600) => {
  for (let i = 0; i < steps && stepSim(sim); i += 1);
};
const dist = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);

describe('force layout', () => {
  it('is deterministic for the same input and seed', () => {
    const { nodes, edges } = ring(12);
    const a = createSim(nodes, edges, 's');
    const b = createSim(nodes, edges, 's');
    run(a);
    run(b);
    expect(a.nodes.map((n) => [n.x, n.y])).toEqual(b.nodes.map((n) => [n.x, n.y]));
  });

  it('settles, keeps linked nodes near the link length and unlinked ones apart', () => {
    const { nodes, edges } = ring(10);
    const sim = createSim([...nodes, { id: 'far' }], edges, 'x', 60);
    run(sim, 1500);
    expect(stepSim(sim)).toBe(false);
    const n0 = sim.nodes[0]!;
    const n1 = sim.nodes[1]!;
    expect(dist(n0, n1)).toBeGreaterThan(20);
    expect(dist(n0, n1)).toBeLessThan(140);
    for (let i = 0; i < sim.nodes.length; i += 1) for (let j = i + 1; j < sim.nodes.length; j += 1) expect(dist(sim.nodes[i]!, sim.nodes[j]!)).toBeGreaterThan(8);
  });

  it('pinned nodes stay where they are; reheating wakes a settled layout', () => {
    const { nodes, edges } = ring(6);
    const sim = createSim(nodes, edges);
    sim.nodes[0]!.pinned = true;
    sim.nodes[0]!.x = 300;
    sim.nodes[0]!.y = 0;
    run(sim, 1500);
    expect(sim.nodes[0]!.x).toBe(300);
    expect(stepSim(sim)).toBe(false);
    reheat(sim);
    expect(stepSim(sim)).toBe(true);
  });

  it('handles empty graphs, duplicate positions and unknown edge ends', () => {
    expect(stepSim(createSim([], []))).toBe(false);
    const sim = createSim([{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 0, y: 0 }], [{ a: 'a', b: 'zzz' }]);
    expect(sim.links).toHaveLength(0);
    run(sim, 100);
    expect(dist(sim.nodes[0]!, sim.nodes[1]!)).toBeGreaterThan(1);
    expect(bounds(createSim([], [])).maxX).toBe(1);
  });
});
