import { describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import type { Db } from '@main/db/connection';
import { decisionScore, examDecisions, memoryGain } from './exam-score';

describe('exam scored by decisions', () => {
  it('a decline is right on a lead the owner took off and wrong on one he sent', () => {
    expect(decisionScore({ declined: true, verdict: 'skipped', ps: [] })).toBe(1);
    expect(decisionScore({ declined: true, verdict: 'sent', ps: [] })).toBe(0);
    expect(decisionScore({ declined: false, verdict: 'sent', ps: [0.9, 0.5] })).toBeCloseTo(0.7);
    expect(decisionScore({ declined: false, verdict: 'sent', ps: [] })).toBeNull();
  });

  it('compares the sides on the same leads only (the first run of 13.12)', () => {
    const db = new Database(':memory:');
    db.exec(`CREATE TABLE habitat_agent_exam_items (id INTEGER PRIMARY KEY, verdict TEXT);
             CREATE TABLE habitat_agent_exam_answers (run_id INTEGER, item_id INTEGER, mode TEXT, declined INTEGER, p_llivel REAL, p_eye REAL)`);
    const item = db.prepare('INSERT INTO habitat_agent_exam_items (id, verdict) VALUES (?, ?)');
    const ans = db.prepare('INSERT INTO habitat_agent_exam_answers VALUES (1, ?, ?, ?, ?, ?)');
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
    expect(examDecisions(db as unknown as Db, 2)).toBeNull();
  });
});
