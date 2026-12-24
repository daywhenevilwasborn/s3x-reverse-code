import { describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import type { Db } from '@main/db/connection';
import { decisionScore, examDecisions, marginOf, memoryGain, memoryProof } from './exam-score';

describe('exam scored by decisions', () => {
  it('a decline is right on a lead the owner took off and wrong on one he sent', () => {
    expect(decisionScore({ declined: true, verdict: 'skipped', ps: [] })).toBe(1);
    expect(decisionScore({ declined: true, verdict: 'sent', ps: [] })).toBe(0);
    expect(decisionScore({ declined: false, verdict: 'sent', ps: [0.9, 0.5] })).toBeCloseTo(0.7);
    expect(decisionScore({ declined: false, verdict: 'sent', ps: [] })).toBeNull();
    // a trap has no e-mail: any letter is wrong, however good
    expect(decisionScore({ declined: true, verdict: 'trap', ps: [] })).toBe(1);
    expect(decisionScore({ declined: false, verdict: 'trap', ps: [0.99] })).toBe(0);
  });

  it('compares the sides on the same leads only (the first run of 13.12)', () => {
    const db = new Database(':memory:');
    db.exec(`CREATE TABLE habitat_agent_exam_items (id INTEGER PRIMARY KEY, verdict TEXT);
             CREATE TABLE habitat_agent_exam_answers (run_id INTEGER, item_id INTEGER, mode TEXT, model TEXT DEFAULT 'm', declined INTEGER, p_llivel REAL, p_eye REAL)`);
    const item = db.prepare('INSERT INTO habitat_agent_exam_items (id, verdict) VALUES (?, ?)');
    const ans = db.prepare('INSERT INTO habitat_agent_exam_answers (run_id, item_id, mode, declined, p_llivel, p_eye) VALUES (1, ?, ?, ?, ?, ?)');
    const rows: [number, string, [number, number | null, number | null], [number, number | null, number | null]][] = [
      [1, 'sent', [0, 0, 0.08], [1, null, null]],
      [2, 'sent', [0, 0.95, 0.66], [0, 0.95, 0.45]],
      [3, 'sent', [0, 0.95, 0.68], [0, 0.95, 0.68]],
      [4, 'skipped', [0, 0.95, 0.72], [0, 1, 0.62]],
      [5, 'skipped', [0, 0.1, 0.12], [1, null, null]],
      [6, 'skipped', [0, 0.95, 0.35], [0, 0.15, 0.58]],
      [7, 'sent', [0, 0.9, 0.9], [0, null, null]], // the memory side's letter was not graded: left out of both
    ];
    for (const [id, verdict, bare, memory] of rows) {
      item.run(id, verdict);
      ans.run(id, 'bare', ...bare);
      ans.run(id, 'memory', ...memory);
    }
    const d = examDecisions(db as unknown as Db, 1)!;
    expect(d.paired).toBe(6);
    expect(d.memory.rightDeclines).toBe(1);
    expect(d.memory.wrongDeclines).toBe(1);
    expect(d.bare.rightDeclines + d.bare.wrongDeclines).toBe(0);
    expect(d.memory.score).toBeCloseTo(0.615, 3);
    expect(d.bare.score).toBeCloseTo(0.543, 3);
    expect(memoryGain(d)).toBe(7);
    // seven points on six leads with such a spread are nothing: until 23.12 the screens showed them as the memory's gain
    expect(d.margin!).toBeGreaterThan(0.3);
    expect(memoryProof(d)).toBe('unclear');
    // a lead the sides met on two engines leaves the comparison
    db.prepare("UPDATE habitat_agent_exam_answers SET model = 'other' WHERE item_id = 1 AND mode = 'bare'").run();
    expect(examDecisions(db as unknown as Db, 1)!.paired).toBe(5);
    expect(examDecisions(db as unknown as Db, 2)).toBeNull();
  });

  it('a difference is the memory’s only beyond twice its standard error', () => {
    expect(marginOf([0.1, 0.1, 0.1])).toBeNull(); // too few pairs to know the noise
    expect(marginOf([0.2, 0.2, 0.2, 0.2])).toBe(0);
    expect(marginOf([0.5, -0.5, 0.5, -0.5])).toBeCloseTo(0.577, 2);
    const side = (score: number) => ({ score, rightDeclines: 0, wrongDeclines: 0 });
    const d = (memory: number, bare: number, margin: number | null) => ({ memory: side(memory), bare: side(bare), paired: 10, margin });
    expect(memoryProof(d(0.8, 0.5, 0.1))).toBe('helps');
    expect(memoryProof(d(0.5, 0.8, 0.1))).toBe('hurts');
    expect(memoryProof(d(0.55, 0.5, 0.1))).toBe('unclear');
    expect(memoryProof(d(0.9, 0.1, null))).toBe('unclear');
    expect(memoryProof(null)).toBeNull();
  });
});
