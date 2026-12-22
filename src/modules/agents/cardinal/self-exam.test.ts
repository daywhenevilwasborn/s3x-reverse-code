import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { questExam, slopeOf } from './self-exam';

let app: TestApp | null = null;
afterEach(() => {
  app?.close();
  app = null;
});

describe('the headquarters on its own exam', () => {
  it('counts a quest as moved when the trend of its aimed deficit turned after it, not when it fell anyway', () => {
    app = createTestApp({ now: '2026-12-30T10:00:00Z', modules: ['agents'] });
    const db = app.ctx.db;
    const agent = (db.prepare('SELECT id FROM agents LIMIT 1').get() as { id: number }).id;
    let n = 0;
    const quest = (why: string, doneAt: string) => {
      const id = Number(
        db
          .prepare("INSERT INTO agent_proposals (fingerprint, agent_id, kind, title, brief, why, status, created_at) VALUES (?, ?, 'quest', 'q', '', ?, 'approved', ?)")
          .run(`fp-${n++}`, agent, why, doneAt).lastInsertRowid,
      );
      db.prepare('INSERT INTO archive_quests (proposal_id, created_at, done_at) VALUES (?, ?, ?)').run(id, doneAt, doneAt);
    };
    const snap = db.prepare('INSERT INTO system_drives (day, drive, deficit, value) VALUES (?, ?, ?, ?)');
    const week = (drive: string, from: number, values: number[]) => values.forEach((v, i) => snap.run(`2026-12-${String(from + i * 2).padStart(2, '0')}`, drive, v, ''));
    // flat before the quest, falling after it: the quest turned the trend
    week('calibration', 4, [0.5, 0.5, 0.5]);
    week('calibration', 12, [0.45, 0.35, 0.25]);
    // falling at the same pace before and after: two points would credit the quest, the trend does not
    week('coherence', 4, [0.7, 0.6, 0.5]);
    week('coherence', 12, [0.4, 0.3, 0.2]);
    // one snapshot a week: not enough for a trend, so not judged
    snap.run('2026-12-06', 'curiosity', 0.6, '');
    snap.run('2026-12-14', 'curiosity', 0.2, '');
    quest('квест S3X://SYSTEM (дефицит: calibration — экзамен ключей): поднять согласие', '2026-12-10T12:00:00Z');
    quest('квест S3X://SYSTEM (дефицит: coherence): меньше противоречий', '2026-12-10T12:00:00Z');
    quest('квест S3X://SYSTEM (дефицит: curiosity): больше знаний', '2026-12-10T12:00:00Z');
    quest('квест S3X://SYSTEM: без дефицита', '2026-12-10T12:00:00Z');
    expect(questExam(db, app.clock.now())).toEqual({ judged: 2, moved: 1 });
  });

  it('takes a trend from three snapshots or more', () => {
    expect(slopeOf([{ day: '2026-12-01', deficit: 0.5 }, { day: '2026-12-03', deficit: 0.3 }])).toBeNull();
    expect(slopeOf([{ day: '2026-12-01', deficit: 0.5 }, { day: '2026-12-02', deficit: 0.4 }, { day: '2026-12-03', deficit: 0.3 }])).toBeCloseTo(-0.1);
  });
});
