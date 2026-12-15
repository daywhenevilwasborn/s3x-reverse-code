import { describe, expect, it } from 'vitest';
import { eliteCells, holdBand } from './lab';
import type { Genome } from './lab-genome';

describe('the lab\'s map of elites', () => {
  it('keeps the best few per cell of family × holding style, best first', () => {
    const g = (hold: number) => ({ hold }) as Genome;
    const parents = [
      { id: 'a', family: 'f1', g: g(0) },
      { id: 'b', family: 'f1', g: g(1) },
      { id: 'c', family: 'f1', g: g(5) },
      { id: 'd', family: 'f2', g: g(2) },
    ];
    expect(eliteCells(parents, 1).map((c) => c.map((p) => p.id))).toEqual([['a'], ['c'], ['d']]);
    expect([holdBand(0), holdBand(3), holdBand(6)]).toEqual(['short', 'mid', 'long']);
  });
});
