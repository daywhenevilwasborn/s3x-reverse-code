import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { agentsService } from '../services';
import { foldCorrections, MEMORY_LINES, memorySleep } from './memory-sleep';

let app: TestApp | null = null;
afterEach(() => {
  app?.close();
  app = null;
});

describe('the night sorts an agent’s memory (22.12, sleep-time)', () => {
  it('folds near copies into one line with how often, keeps the newest wording, never folds opposites', () => {
    const lines = foldCorrections([
      { note: 'Не пиши «нет онлайн-записи», если на сайте есть кнопка Book', at: '2026-12-01' },
      { note: 'Не пиши «нет онлайн записи», если на сайте есть кнопка Book Now', at: '2026-12-05' },
      { note: 'Пиши «нет онлайн-записи», если на сайте есть кнопка Book', at: '2026-12-06' },
      { note: 'Открывай страницу цен перед письмом', at: '2026-12-02' },
    ]);
    expect(lines[0]).toEqual({ text: 'Не пиши «нет онлайн записи», если на сайте есть кнопка Book Now', count: 2, last: '2026-12-05' });
    expect(lines).toHaveLength(3);
  });

  it('once a night: the card carries the folded memory, the forgotten correction comes back, a new one goes word for word', () => {
    app = createTestApp({ now: '2026-12-22T01:30:00Z', modules: ['agents'] });
    const db = app.ctx.db;
    const svc = agentsService(app.ctx);
    const market = svc.overview().find((a) => a.slug === 'market')!;
    const put = db.prepare("INSERT INTO agent_feedback (agent_id, task_id, verdict, note, created_at) VALUES (?, NULL, 'bad', ?, ?)");
    // the oldest correction, then thirteen repeats of another: the twelve newest no longer show the oldest
    put.run(market.id, 'Цены бери только с открытой страницы, с валютой', '2026-12-01T00:00:00Z');
    for (let i = 0; i < 13; i += 1) put.run(market.id, `Не выдумывай ссылки на отчёты конкурентов ${i % 2 ? '' : 'совсем'}`.trim(), `2026-12-1${i % 10}T0${i % 10}:00:00Z`);
    expect(svc.brief(market.id)).not.toContain('Цены бери только с открытой страницы');

    // before the night window: nothing; in it (owner's hour, Europe/Warsaw) once
    const night = new Date('2026-12-22T02:30:00Z');
    const sum = memorySleep(app.ctx, night);
    expect(sum).toMatchObject({ agents: 1, folded: 12, back: 1 });
    expect(memorySleep(app.ctx, night)).toBeNull();
    const card = svc.brief(market.id);
    expect(card).toContain('Цены бери только с открытой страницы, с валютой');
    expect(card).toMatch(/Не выдумывай ссылки на отчёты конкурентов[^\n]*\(указывали 13 раз\)/);

    // said after the night: word for word, first
    put.run(market.id, 'Пиши короче: три строки', '2026-12-22T05:00:00Z');
    expect(svc.brief(market.id).indexOf('Пиши короче: три строки')).toBeLessThan(svc.brief(market.id).indexOf('Цены бери'));
    // switched off: the twelve newest as before
    app.ctx.settings.update('reverse', { mechanics: { ...app.ctx.settings.get().reverse.mechanics, sleepMemory: false } } as never);
    expect(svc.brief(market.id)).not.toContain('Цены бери только с открытой страницы');
    expect(MEMORY_LINES).toBeGreaterThan(12);
  });
});
