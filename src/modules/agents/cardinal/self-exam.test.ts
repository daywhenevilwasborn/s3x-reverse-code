import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { questExam } from './self-exam';

let app: TestApp | null = null;
afterEach(() => {
  app?.close();
  app = null;
});

describe('the headquarters on its own exam', () => {
  it('counts a done quest as moved when its aimed deficit went down a week later', () => {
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
    snap.run('2026-12-10', 'calibration', 0.5, '');
    snap.run('2026-12-18', 'calibration', 0.3, '');
    snap.run('2026-12-10', 'coherence', 0.4, '');
    snap.run('2026-12-18', 'coherence', 0.45, '');
    quest('квест S3X://SYSTEM (дефицит: calibration — экзамен ключей): поднять согласие', '2026-12-10T12:00:00Z');
    quest('квест S3X://SYSTEM (дефицит: coherence): меньше противоречий', '2026-12-10T12:00:00Z');
    quest('квест S3X://SYSTEM: без дефицита', '2026-12-10T12:00:00Z');
    expect(questExam(db, app.clock.now())).toEqual({ judged: 2, moved: 1 });
  });
});
