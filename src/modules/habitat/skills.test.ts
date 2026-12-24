import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { agentsService } from '@modules/agents/services';
import { SKILLS, skillFit, skillPass } from './skills';

let app: TestApp | null = null;
afterEach(() => {
  app?.close();
  app = null;
});

const PRAISE_A = 'Первое предложение — факт про их сайт с доменом и страницей, где он найден';
const PRAISE_B = 'Цены в смете разбиты по этапам: дизайн, вёрстка, запуск, с запасом по срокам';

function setup() {
  app = createTestApp({ now: '2026-12-13T07:30:00Z', modules: ['agents', 'leads', 'habitat'] });
  const db = app.ctx.db;
  const writer = agentsService(app.ctx).overview().find((x) => x.slug === 'letters')!;
  const task = (title: string) =>
    Number(
      db
        .prepare("INSERT INTO agent_tasks (agent_id, title, brief, status, result, created_at, updated_at, engine_slot, engine_model) VALUES (?, ?, '', 'done', 'r', ?, ?, 1, 'test-model')")
        .run(writer.id, title, '2026-12-12T10:00:00Z', '2026-12-12T10:00:00Z').lastInsertRowid,
    );
  const mark = (taskId: number | null, verdict: 'good' | 'bad', note: string) =>
    db.prepare('INSERT INTO agent_feedback (agent_id, task_id, verdict, note, created_at) VALUES (?, ?, ?, ?, ?)').run(writer.id, taskId, verdict, note, '2026-12-12T11:00:00Z');
  return { db, writer, task, mark, svc: agentsService(app.ctx) };
}

describe('the book of moves: praise becomes lines, lines are counted', () => {
  it('a praise with a note becomes a line; a near copy counts as one more help; a bare word is not a line', () => {
    const { db, task, mark } = setup();
    mark(task('письмо барберу'), 'good', PRAISE_A);
    mark(task('письмо салону'), 'good', `${PRAISE_A}.`);
    mark(task('ещё письмо'), 'good', 'отлично');
    expect(skillPass(app!.ctx)).toBe('книга приёмов: новых строк 1, повторов засчитано 1');
    expect(db.prepare('SELECT text, helpful, harmful, status FROM habitat_skills').all()).toEqual([{ text: PRAISE_A, helpful: 2, harmful: 0, status: 'active' }]);
    // read once
    expect(skillPass(app!.ctx)).toBe('');
  });

  it('a new task\'s card carries the lines that fit it, and the owner\'s marks on that task count on them', () => {
    const { db, writer, task, mark, svc } = setup();
    mark(task('письмо барберу'), 'good', PRAISE_A);
    mark(task('смета для клиента'), 'good', PRAISE_B);
    skillPass(app!.ctx);
    // the last praises are on the card already: a fresh agent card with older praises pushed out
    for (let i = 0; i < 4; i++) mark(null, 'good', `другая похвала номер ${i} про совсем иное дело`);
    const next = Number(
      db
        .prepare("INSERT INTO agent_tasks (agent_id, title, brief, status, result, created_at, updated_at, engine_slot, engine_model) VALUES (?, 'письмо: факт про сайт и домен', '', 'queued', '', ?, ?, 1, 'm')")
        .run(writer.id, '2026-12-13T07:00:00Z', '2026-12-13T07:00:00Z').lastInsertRowid,
    );
    const card = svc.brief(writer.id, next);
    expect(card).toContain('Приёмы из твоих удачных задач');
    expect(card).toContain(PRAISE_A);
    expect(card).not.toContain(PRAISE_B);
    // the bare card (the agents' exam) carries nothing learned
    expect(svc.brief(writer.id, next, undefined, { bare: true })).not.toContain('Приёмы из твоих');
    mark(next, 'bad', 'слишком длинно, режь');
    mark(next, 'bad', 'и снова длинно');
    expect(skillPass(app!.ctx)).toContain('оценок засчитано 2');
    expect(db.prepare('SELECT helpful, harmful, status FROM habitat_skills WHERE text = ?').get(PRAISE_A)).toEqual({ helpful: 1, harmful: 2, status: 'active' });
  });

  it('a line that hurts more than it helps is retired, and the undo of the mechanic takes everything back', () => {
    const { db, task, mark } = setup();
    mark(task('письмо барберу'), 'good', PRAISE_A);
    skillPass(app!.ctx);
    db.prepare('UPDATE habitat_skills SET harmful = ?').run(1 + SKILLS.retireMargin);
    expect(skillPass(app!.ctx)).toBe('книга приёмов: снято 1');
    expect(db.prepare('SELECT status FROM habitat_skills').get()).toEqual({ status: 'retired' });
    expect(app!.ctx.actions.undoMechanic('mech.skill.')).toEqual({ undone: 2, failed: 0 });
    expect(db.prepare('SELECT COUNT(*) AS n FROM habitat_skills').get()).toEqual({ n: 0 });
  });

  it('is off with its switch, and fits by the line\'s own words', () => {
    const { task, mark } = setup();
    app!.ctx.settings.update('reverse', { mechanics: { ...app!.ctx.settings.get().reverse.mechanics, skillBook: false } });
    mark(task('письмо барберу'), 'good', PRAISE_A);
    expect(skillPass(app!.ctx)).toBe('');
    expect(skillFit({ text: 'факт про сайт', title: '' }, 'письмо: факт про сайт и домен')).toBe(1);
    expect(skillFit({ text: 'цены по этапам', title: '' }, 'письмо барберу')).toBe(0);
  });
});
