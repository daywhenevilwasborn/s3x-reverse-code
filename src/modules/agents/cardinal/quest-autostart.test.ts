import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { claudeCost, questAutostartPass } from './quest-autostart';

let app: TestApp | null = null;
afterEach(() => {
  app?.close();
  app = null;
});

function quest(t: TestApp, title: string, brief: string, who = 'office', at = '2026-12-19T21:00:00Z'): number {
  const db = t.ctx.db;
  const hq = (db.prepare("SELECT id FROM agents WHERE slug = 'llivel'").get() as { id: number }).id;
  const id = Number(db.prepare("INSERT INTO agent_proposals (fingerprint, agent_id, title, brief, why, status, created_at) VALUES (?, ?, ?, ?, '', 'proposed', ?)").run(`quest:${title}`, hq, title, brief, at).lastInsertRowid);
  db.prepare('INSERT INTO archive_quests (proposal_id, who, created_at) VALUES (?, ?, ?)').run(id, who, at);
  return id;
}

// an office agent earns a step of trust: ten tasks whose work code applied with an effect
function earn(t: TestApp, slug = 'market', n = 10): void {
  const db = t.ctx.db;
  const agent = (db.prepare('SELECT id FROM agents WHERE slug = ?').get(slug) as { id: number }).id;
  for (let i = 0; i < n; i += 1)
    db.prepare("INSERT INTO agent_tasks (agent_id, title, brief, status, result, engine_slot, created_at, updated_at) VALUES (?, ?, '', 'done', ?, 1, ?, ?)").run(
      agent,
      `дело ${i}`,
      'итог\n\n**Что сделал код:**\n- в архив: 1',
      t.clock.now().toISOString(),
      t.clock.now().toISOString(),
    );
}

const status = (t: TestApp, id: number) => (t.ctx.db.prepare('SELECT status FROM agent_proposals WHERE id = ?').get(id) as { status: string }).status;

describe('the office takes a cheap quest by itself (22.12)', () => {
  it('reads the price: free engines and at most a couple of Claude requests are cheap', () => {
    expect(claudeCost('План\nЦена: 0 запросов Claude, всё на бесплатных движках')).toBe(0);
    expect(claudeCost('Цена: 0 запросов Claude на сбор и разметку (бесплатные движки), 1–2 запроса на итоговый вывод')).toBe(2);
    expect(claudeCost('Цена: 15–30 запросов Claude, 1–2 часа')).toBe(30);
    expect(claudeCost('Цена: бесплатные движки, 1–2 часа')).toBeNull();
    expect(claudeCost('Цена: одно действие Lelouch в Google Cloud')).toBeNull();
    expect(claudeCost('без цены')).toBeNull();
  });

  it('a cheap office quest that waited a day becomes a goal; one a day; never a terminal or a costly one; undone, not again', () => {
    app = createTestApp({ now: '2026-12-22T10:00:00Z', modules: ['agents'] });
    const t = app;
    const cheap = quest(t, 'Цель: Разобрать 153 письма без ответа', 'шаги\nЦена: 0 запросов Claude на сбор (бесплатные движки), 1–2 запроса на итоговый вывод');
    const second = quest(t, 'Цель: Сверить адреса', 'Цена: 0 запросов Claude', 'office', '2026-12-18T10:00:00Z');
    const fresh = quest(t, 'Цель: Новое', 'Цена: 0 запросов Claude', 'office', '2026-12-22T08:00:00Z');
    const costly = quest(t, 'Цель: Большой разбор', 'Цена: 20 запросов Claude', 'office', '2026-12-17T10:00:00Z');
    const terminal = quest(t, 'Квест для терминала: Правка', 'Цена: 0 запросов Claude', 'terminal', '2026-12-17T10:00:00Z');

    // the office has earned nothing yet: it takes nothing by itself
    expect(questAutostartPass(t.ctx, t.clock.now())).toBe(0);
    earn(t);
    expect(questAutostartPass(t.ctx, t.clock.now())).toBe(1);
    expect(status(t, cheap)).toBe('approved');
    const goal = t.ctx.db.prepare('SELECT task_id AS task FROM archive_quests WHERE proposal_id = ?').get(cheap) as { task: number };
    expect(t.ctx.db.prepare('SELECT title, status FROM agent_tasks WHERE id = ?').get(goal.task)).toEqual({ title: 'Цель: Разобрать 153 письма без ответа', status: 'queued' });
    // one a day
    expect(questAutostartPass(t.ctx, t.clock.now())).toBe(0);
    expect(status(t, second)).toBe('proposed');
    expect([status(t, fresh), status(t, costly), status(t, terminal)]).toEqual(['proposed', 'proposed', 'proposed']);

    // the owner undoes it: back on the Altar, the goal not started is gone, and for two weeks the office takes none
    const entry = t.ctx.db.prepare("SELECT id FROM decision_journal WHERE kind = 'mech.questgo.start'").get() as { id: number };
    t.ctx.actions.undo(entry.id);
    expect(status(t, cheap)).toBe('proposed');
    expect(t.ctx.db.prepare('SELECT 1 FROM agent_tasks WHERE id = ?').get(goal.task)).toBeUndefined();
    t.clock.advanceMinutes(24 * 60);
    expect(questAutostartPass(t.ctx, t.clock.now())).toBe(0);
    t.clock.advanceMinutes(14 * 24 * 60);
    expect(questAutostartPass(t.ctx, t.clock.now())).toBe(1);
    // the undone one stays the owner's; the newest cheap one that waited a day goes
    expect(status(t, cheap)).toBe('proposed');
    expect(status(t, fresh)).toBe('approved');
    expect(status(t, second)).toBe('proposed');
  });

  it('switched off in Settings → Механики, the office takes nothing by itself', () => {
    app = createTestApp({ now: '2026-12-22T10:00:00Z', modules: ['agents'] });
    const t = app;
    const cheap = quest(t, 'Цель: Разобрать письма', 'Цена: 0 запросов Claude');
    earn(t);
    t.ctx.settings.update('reverse', { mechanics: { ...t.ctx.settings.get().reverse.mechanics, questAutostart: false } } as never);
    expect(questAutostartPass(t.ctx, t.clock.now())).toBe(0);
    expect(status(t, cheap)).toBe('proposed');
  });

  it('how many a day is the office’s trust: two when half of the working agents reached «внутренние дела сам»', () => {
    app = createTestApp({ now: '2026-12-22T10:00:00Z', modules: ['agents'] });
    const t = app;
    const a = quest(t, 'Цель: Первое', 'Цена: 0 запросов Claude');
    const b = quest(t, 'Цель: Второе', 'Цена: 0 запросов Claude', 'office', '2026-12-18T10:00:00Z');
    earn(t, 'market', 30);
    expect(questAutostartPass(t.ctx, t.clock.now())).toBe(1);
    expect(questAutostartPass(t.ctx, t.clock.now())).toBe(1);
    expect([status(t, a), status(t, b)]).toEqual(['approved', 'approved']);
    expect(t.ctx.db.prepare('SELECT why FROM agent_proposals WHERE id = ?').get(a)).toMatchObject({ why: expect.stringContaining('доверие Офиса: у 1 из 1 агентов ступень «внутренние дела сам»') });
  });
});
