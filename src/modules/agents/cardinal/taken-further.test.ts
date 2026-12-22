import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { fateOf, takenFurther } from './taken-further';

let app: TestApp | null = null;
afterEach(() => {
  app?.close();
  app = null;
});

const none = { status: 'done', result: 'отчёт', good: 0, bad: 0, sent: 0, skipped: 0, held: 0, found: 0, kept: 0, lost: 0, approved: 0, dismissed: 0, proposed: 0 };

describe('what came of the office’s work', () => {
  it('reads the owner first, then a failure, then the witnesses; a report nobody took is unseen', () => {
    expect(fateOf(none)).toBe('unseen');
    expect(fateOf({ ...none, sent: 1, skipped: 3 })).toBe('taken');
    expect(fateOf({ ...none, skipped: 2 })).toBe('dropped');
    expect(fateOf({ ...none, held: 1, skipped: 1 })).toBe('waiting');
    expect(fateOf({ ...none, found: 3, kept: 0, lost: 1 })).toBe('waiting');
    expect(fateOf({ ...none, found: 2, lost: 2 })).toBe('dropped');
    expect(fateOf({ ...none, result: '⚠ Сверка цифр с источниками' })).toBe('dropped');
    expect(fateOf({ ...none, sent: 1, bad: 1 })).toBe('dropped');
    expect(fateOf({ ...none, status: 'failed', good: 1 })).toBe('taken');
    expect(fateOf({ ...none, status: 'failed' })).toBe('dropped');
    // code took the answer and changed something; or took it and nothing changed
    expect(fateOf({ ...none, result: 'json\n\n**Что сделал код:**\n- знание: 0 · проверено: 1 · отсеяно: 2' })).toBe('taken');
    expect(fateOf({ ...none, result: 'json\n\n**Что сделал код:**\n- на Алтарь: квестов 0 (Офису 0, терминалу 0), уроков 0' })).toBe('unseen');
  });

  it('counts the model-answered tasks of the window by their fate', () => {
    app = createTestApp({ now: '2026-12-22T10:00:00Z', modules: ['agents', 'leads'] });
    const db = app.ctx.db;
    const agent = (db.prepare('SELECT id FROM agents LIMIT 1').get() as { id: number }).id;
    const now = app.clock.now().toISOString();
    const task = (result: string, slot: number | null = 1): number =>
      Number(
        db
          .prepare("INSERT INTO agent_tasks (agent_id, title, brief, status, result, created_at, updated_at, engine_slot) VALUES (?, 't', '', 'done', ?, ?, ?, ?)")
          .run(agent, result, now, now, slot).lastInsertRowid,
      );
    const lead = (): number =>
      Number(
        db
          .prepare("INSERT INTO leads (name, channel, contact, city, language, status, search_text, created_at, updated_at) VALUES ('Studio', 'email', 'a@b.test', 'Austin, TX', 'en', 'queued', '', ?, ?)")
          .run(now, now).lastInsertRowid,
      );
    const letter = db.prepare("INSERT INTO agent_outbox (region, lead_id, task_id, to_addr, subject, body, status, created_at) VALUES ('us', ?, ?, 'a@b.test', 's', 'b', ?, ?)");
    letter.run(lead(), task('письмо'), 'sent', now);
    letter.run(lead(), task('письмо'), 'skipped', now);
    task('отчёт, который никто не взял');
    task('код без модели', null);
    expect(takenFurther(db, '2026-12-01')).toEqual({ taken: 1, dropped: 1, waiting: 0, unseen: 1 });
  });
});
