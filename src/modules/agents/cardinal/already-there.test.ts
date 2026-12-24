import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { agentsService } from '../services';
import { Archive } from './archive';
import { alreadyThere, applyQuests, openGoals, questRecipe, TERMINAL_QUEST } from './system-learning';

let app: TestApp | null = null;
afterEach(() => {
  app?.close();
  app = null;
});

const answer = (quests: object[]): string => `План.\n\`\`\`json\n${JSON.stringify({ quests, lessons: [] })}\n\`\`\``;

describe('the headquarters knows what the system already has (23.12)', () => {
  it('reads how the parts work, what was closed as already done, the answered cards and the open quests', () => {
    app = createTestApp({ now: '2026-12-23T10:00:00Z', modules: ['agents', 'habitat'] });
    const db = app.ctx.db;
    const svc = agentsService(app.ctx);
    const archive = new Archive(db, () => app!.clock.now());
    applyQuests(app.ctx, svc, 1, answer([{ title: 'Прогоны до и после правила', who: 'terminal', plan: 'x', why: 'y' }]));
    const quest = (db.prepare('SELECT MAX(proposal_id) AS id FROM archive_quests').get() as { id: number }).id;
    app.ctx.actions.definition('archive.quest_done')!.execute({ quest, note: 'есть с 14.12: habitat/rule-tests.ts', from: 'eye' } as never);
    const card = Number(
      db.prepare("INSERT INTO archive_items (fingerprint, layer, title, summary, url, created_at, updated_at) VALUES ('f', 'knowledge', 'Размер WAL', 's', 'https://a.example', '2026-12-17T10:00:00Z', '2026-12-17T10:00:00Z')").run()
        .lastInsertRowid,
    );
    expect(archive.unusedKnowledge().map((c) => c.id)).toEqual([card]);
    archive.settle(card, 'taken', 'main/db/wal-watch.ts');
    expect(archive.unusedKnowledge()).toEqual([]); // an answered card is not offered to the quests again
    const text = alreadyThere(db, archive);
    expect(text).toContain('- Память и правила: ');
    expect(text).toContain('Прогоны до и после правила — уже сделано, закрыт без «да»: есть с 14.12');
    expect(text).not.toContain(TERMINAL_QUEST);
    expect(text).toContain(`#${card} Размер WAL: в деле — main/db/wal-watch.ts`);
    db.prepare("INSERT INTO job_health (job, label, ok, fails, last_error, hint, checked_at) VALUES ('x', 'x', 0, 3, 'e', '', '2026-12-23T09:00:00Z')").run();
    expect(questRecipe(app.ctx, svc, new Set(), () => undefined).evidence).toContain('УЖЕ ЕСТЬ В СИСТЕМЕ');
  });

  it('one quest per goal: a second one is not put on the Altar while the first is open', () => {
    app = createTestApp({ now: '2026-12-23T10:00:00Z', modules: ['agents', 'habitat'] });
    const db = app.ctx.db;
    const svc = agentsService(app.ctx);
    db.prepare("INSERT INTO job_health (job, label, ok, fails, last_error, hint, checked_at) VALUES ('crux', 'трафик', 0, 3, 'e', '', '2026-12-23T09:00:00Z')").run();
    const q = (title: string) => ({ title, who: 'office', plan: 'x', why: 'y', goal: 'job:crux' });
    expect(applyQuests(app.ctx, svc, 1, answer([q('Вернуть трафик'), q('Починить трафик иначе')]))[0]).toContain('квестов 1 (Офису 1, терминалу 0), уроков 0; не поставлено с целью, которая уже в работе: 1');
    expect([...openGoals(db).keys()]).toEqual(['job:crux']);
    expect(applyQuests(app.ctx, svc, 2, answer([q('Ещё раз про трафик')]))[0]).toContain('квестов 0');
    // finished: the goal is free again
    db.prepare("UPDATE archive_quests SET done_at = '2026-12-23T11:00:00Z'").run();
    expect(applyQuests(app.ctx, svc, 3, answer([q('Трафик снова сломан')]))[0]).toContain('квестов 1');
  });
});
