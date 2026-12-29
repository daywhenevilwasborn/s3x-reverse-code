import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { habitatReplay } from './replay';
import { BINS, LIT_MS, momentOf, sleepRows, weekBins } from './rewind-view';

let app: TestApp | undefined;
afterEach(() => {
  app?.close();
  app = undefined;
});

describe('the rewound week', () => {
  it('holds the finished tasks and the system’s own lines of seven days, in order', () => {
    app = createTestApp();
    const db = app.ctx.db;
    const now = app.ctx.clock.now();
    const ago = (h: number) => new Date(now.getTime() - h * 3_600_000).toISOString();
    const agent = (db.prepare('SELECT id FROM agents ORDER BY id LIMIT 1').get() as { id: number }).id;
    const task = (status: string, result: string, h: number, slot: string | null = 'claude') =>
      db.prepare("INSERT INTO agent_tasks (agent_id, title, brief, status, result, created_at, updated_at, engine_slot) VALUES (?, 'задача', '', ?, ?, ?, ?, ?)").run(agent, status, result, ago(h), ago(h), slot);
    task('done', 'Нашёл три страницы с ценами, вот они: '.repeat(5), 5);
    task('failed', '', 30);
    task('queued', '', 2);
    task('done', 'старая', 24 * 8);
    task('done', 'без модели', 3, null);
    db.prepare("INSERT INTO habitat_log (at, kind, text) VALUES (?, 'sleep', 'сон')").run(ago(10));
    const r = habitatReplay(db, now);
    expect(r.events.map((e) => [e.unit, e.outcome])).toEqual([[agent, 'failed'], [null, null], [agent, 'useful']]);
    const bins = weekBins(r);
    expect(bins).toHaveLength(BINS);
    expect(bins.reduce((a, b) => a + b.useful + b.failed, 0)).toBe(2);
    expect(bins.filter((b) => b.system)).toHaveLength(1);
    const end = Date.parse(ago(5));
    expect(momentOf(r.events, end).lit.get(agent)).toBe('useful');
    expect(momentOf(r.events, end - 1).lit.size).toBe(0);
    expect(momentOf(r.events, end - 1).last!.text).toBe('сон');
    expect(momentOf(r.events, end + LIT_MS + 1).lit.size).toBe(0);
  });

  it('reads the night’s long line as rows', () => {
    expect(sleepRows(['спокойная ночь: закреплять нечего', 'за неделю: уроков 3, принято 1; вопросов агентов 4, отвечено 0; карта за неделю: лучше — Память; хуже — Оценка; без заметных перемен 6'])).toEqual([
      { name: 'спокойная ночь', text: 'закреплять нечего' },
      { name: 'за неделю', text: 'уроков 3, принято 1' },
      { name: null, text: 'вопросов агентов 4, отвечено 0' },
      { name: 'карта за неделю', text: 'лучше — Память; хуже — Оценка; без заметных перемен 6' },
    ]);
    expect(sleepRows([])).toEqual([]);
  });
});
