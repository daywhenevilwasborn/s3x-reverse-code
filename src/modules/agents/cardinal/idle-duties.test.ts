import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { CALL_STOCK, callStock, idleDuties, IDLE_MIN } from './idle-duties';

let app: TestApp | null = null;
afterEach(() => {
  app?.close();
  app = null;
});

describe('daily work nobody takes further (22.12)', () => {
  it('a duty with ten answered results and none taken further is idle; one «хорошо» brings it back; the summary and checks never slow', () => {
    app = createTestApp({ now: '2026-12-22T09:00:00Z', modules: ['agents'] });
    const db = app.ctx.db;
    const id = (slug: string): number => (db.prepare('SELECT id FROM agents WHERE slug = ?').get(slug) as { id: number }).id;
    const put = (slug: string, title: string, n: number): number[] => {
      const ids: number[] = [];
      for (let i = 0; i < n; i += 1)
        ids.push(
          Number(
            db
              .prepare("INSERT INTO agent_tasks (agent_id, title, brief, status, result, engine_slot, created_at, updated_at) VALUES (?, ?, '', 'done', 'отчёт', 1, ?, ?)")
              .run(id(slug), title, `2026-12-${String(10 + i).padStart(2, '0')}T08:00:00Z`, `2026-12-${String(10 + i).padStart(2, '0')}T08:10:00Z`).lastInsertRowid,
          ),
        );
      return ids;
    };
    const ledger = put('ledger', 'Учёт отправок (ежедневно)', IDLE_MIN);
    put('market', 'Рынок: куда входить (ежедневно)', IDLE_MIN - 1);
    put('qa', 'Прогнать typecheck и тесты (ежедневно)', IDLE_MIN + 2);
    const duties = [
      { slug: 'ledger', title: 'Учёт отправок (ежедневно)' },
      { slug: 'market', title: 'Рынок: куда входить (ежедневно)' },
      { slug: 'qa', title: 'Прогнать typecheck и тесты (ежедневно)' },
    ];
    expect(idleDuties(db, app.clock.now(), duties).map((d) => [d.slug, d.answered])).toEqual([['ledger', IDLE_MIN]]);
    db.prepare("INSERT INTO agent_feedback (agent_id, task_id, verdict, note, created_at) VALUES (?, ?, 'good', 'полезно', ?)").run(id('ledger'), ledger[3], '2026-12-15T00:00:00Z');
    expect(idleDuties(db, app.clock.now(), duties)).toEqual([]);
  });

  it('the calling desk waits while its sheets lie untouched; a call brings it back (27.12)', () => {
    app = createTestApp({ now: '2026-12-27T09:00:00Z', modules: ['agents', 'leads', 'templates', 'frontoffice'] });
    const db = app.ctx.db;
    const add = (n: number, from = 0): void => {
      for (let i = from; i < from + n; i += 1)
        db.prepare("INSERT INTO fo_prospects (niche, city, name, website, brief_state, status, created_at, updated_at) VALUES ('hvac', 'Tampa', ?, ?, 'draft', 'new', '2026-12-10T10:00:00Z', '2026-12-26T21:00:00Z')").run(`Firm ${i}`, `firm${i}.com`);
    };
    add(CALL_STOCK - 1);
    expect(callStock(db, app.clock.now())).toBeNull();
    add(1, CALL_STOCK);
    // the prompter's own writing touches the rows every day: only a caller's mark counts
    expect(callStock(db, app.clock.now())).toBe(CALL_STOCK);
    db.prepare("UPDATE fo_prospects SET status = 'call', status_by = 'caller', updated_at = '2026-12-16T16:57:11Z' WHERE id = 1").run();
    add(1, CALL_STOCK + 1);
    expect(callStock(db, app.clock.now())).toBe(CALL_STOCK);
    db.prepare("UPDATE fo_prospects SET updated_at = '2026-12-26T18:00:00Z' WHERE id = 1").run();
    expect(callStock(db, app.clock.now())).toBeNull();
  });
});
