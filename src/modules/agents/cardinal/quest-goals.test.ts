import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { runTool } from '@main/testing/tools';
import { chronicle } from './chronicle';
import { goalFromText, questGoalPass } from './quest-goals';

let app: TestApp | null = null;
afterEach(() => {
  app?.close();
  app = null;
});

const DRIVES = [
  { id: 'coherence', title: 'связность' },
  { id: 'outcome', title: 'отдача мира' },
] as const;

function quest(t: TestApp, title: string, why: string, who = 'terminal', status = 'proposed', at = '2026-12-13T05:00:00Z'): number {
  const db = t.ctx.db;
  const hq = (db.prepare("SELECT id FROM agents WHERE slug = 'llivel'").get() as { id: number }).id;
  const id = Number(db.prepare('INSERT INTO agent_proposals (fingerprint, agent_id, title, brief, why, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(`quest:${title}`, hq, title, '', why, status, at).lastInsertRowid);
  db.prepare('INSERT INTO archive_quests (proposal_id, who, created_at) VALUES (?, ?, ?)').run(id, who, at);
  return id;
}

const row = (t: TestApp, id: number) =>
  t.ctx.db.prepare('SELECT p.status, q.done_at AS doneAt, q.closed_by AS closedBy, q.goal, q.note FROM archive_quests q JOIN agent_proposals p ON p.id = q.proposal_id WHERE q.proposal_id = ?').get(id) as {
    status: string;
    doneAt: string | null;
    closedBy: string;
    goal: string;
    note: string;
  };

describe('a quest closes itself when its goal is reached (22.12)', () => {
  it('reads what closes an older quest from its text: a job by its name, else the deficit it aims at', () => {
    app = createTestApp({ now: '2026-12-22T10:00:00Z', modules: ['agents'] });
    app.ctx.health.ok('crux', 'трафик сайтов лидов (Google CrUX)');
    app.ctx.health.ok('bids.mail', 'письма Useme о закрытых заказах');
    const db = app.ctx.db;
    expect(goalFromText(db, 'Квест для терминала: Вернуть трафик сайтов лидов (Google CrUX)', DRIVES)).toBe('job:crux');
    expect(goalFromText(db, 'Цель: Вернуть доступ к google crux для трафика', DRIVES)).toBe('job:crux');
    expect(goalFromText(db, 'квест S3X://SYSTEM (дефицит: Связность: 2 при уставке 0. Закрыт, когда …)', DRIVES)).toBe('drive:coherence');
    expect(goalFromText(db, 'Измерить пользу навыков терминалов', DRIVES)).toBe('none');
    // a word inside another is no name: «crux» in «cruxes» does not count, nor a job id inside a host name
    expect(goalFromText(db, 'about cruxes of the matter', DRIVES)).toBe('none');
  });

  it('closes a quest whose job works again after it held a day; undo reopens it for good; a broken job waits again', () => {
    app = createTestApp({ now: '2026-12-22T10:00:00Z', modules: ['agents'] });
    const t = app;
    t.ctx.health.ok('crux', 'трафик сайтов лидов (Google CrUX)');
    const crux = quest(t, 'Квест для терминала: Вернуть трафик сайтов лидов (Google CrUX)', 'квест S3X://SYSTEM: 403 от Google');
    const skills = quest(t, 'Квест для терминала: Измерить пользу навыков', 'квест S3X://SYSTEM: нет данных', 'terminal');
    const lesson = quest(t, 'Не пиши без фразы с сайта', 'урок', 'lesson');

    // first seen reached: not closed yet, it must hold a day
    expect(questGoalPass(t.ctx, t.clock.now())).toBe(0);
    expect(row(t, crux)).toMatchObject({ status: 'proposed', doneAt: null, goal: 'job:crux' });
    expect(row(t, skills).goal).toBe('none');
    expect(row(t, lesson).goal).toBe('');
    t.clock.advanceMinutes(25 * 60);
    t.ctx.health.ok('crux', 'трафик сайтов лидов (Google CrUX)');
    expect(questGoalPass(t.ctx, t.clock.now())).toBe(1);
    expect(row(t, crux)).toMatchObject({ status: 'approved', closedBy: 'goal' });
    expect(row(t, crux).doneAt).not.toBeNull();
    expect(row(t, crux).note).toContain('«трафик сайтов лидов (Google CrUX)» снова работает');
    expect(row(t, skills)).toMatchObject({ status: 'proposed', doneAt: null });

    // the terminal tool, the chronicle and the morning see it closed by itself, not by the owner
    const shown = (runTool(t.ctx, 'archive_quests', {}) as { id: number; decision: string }[]).find((q) => q.id === crux);
    expect(shown?.decision).toBe('закрыт сам: цель достигнута');
    const line = chronicle(t.ctx.db, t.clock.now()).flatMap((w) => w.lines).find((l) => l.text.includes('Google CrUX'));
    expect(line?.text).toContain('закрыт сам: цель достигнута');

    // the journal holds it with its undo: undone, the quest is back on the Altar and is not closed by code again
    const entry = t.ctx.db.prepare("SELECT id FROM decision_journal WHERE kind = 'mech.quest.close'").get() as { id: number };
    t.ctx.actions.undo(entry.id);
    expect(row(t, crux)).toMatchObject({ status: 'proposed', doneAt: null, closedBy: '', goal: 'off' });
    t.clock.advanceMinutes(48 * 60);
    expect(questGoalPass(t.ctx, t.clock.now())).toBe(0);
    expect(row(t, crux).doneAt).toBeNull();
  });

  it('a goal that breaks again before the day is over starts the wait anew; the switch stops it all', () => {
    app = createTestApp({ now: '2026-12-22T10:00:00Z', modules: ['agents'] });
    const t = app;
    t.ctx.health.ok('crux', 'трафик сайтов лидов (Google CrUX)');
    const crux = quest(t, 'Цель: Вернуть доступ к Google CrUX', 'квест S3X://SYSTEM: 403', 'office');
    questGoalPass(t.ctx, t.clock.now());
    t.clock.advanceMinutes(12 * 60);
    t.ctx.health.fail('crux', 'трафик сайтов лидов (Google CrUX)', { error: '403' });
    questGoalPass(t.ctx, t.clock.now());
    t.clock.advanceMinutes(13 * 60);
    t.ctx.health.ok('crux', 'трафик сайтов лидов (Google CrUX)');
    expect(questGoalPass(t.ctx, t.clock.now())).toBe(0);
    t.clock.advanceMinutes(23 * 60);
    expect(questGoalPass(t.ctx, t.clock.now())).toBe(0);
    // switched off in Settings → Механики: nothing closes
    t.ctx.settings.update('reverse', { mechanics: { ...t.ctx.settings.get().reverse.mechanics, questGoals: false } } as never);
    t.clock.advanceMinutes(2 * 60);
    expect(questGoalPass(t.ctx, t.clock.now())).toBe(0);
    expect(row(t, crux).doneAt).toBeNull();
  });

  it('a terminal closes a waiting quest it found already done; anyone else needs the «да»; undo puts it back', async () => {
    app = createTestApp({ now: '2026-12-22T10:00:00Z', modules: ['agents'] });
    const t = app;
    const q = quest(t, 'Квест для терминала: Проверить песочницу', 'квест S3X://SYSTEM: push может пропасть');
    const def = t.ctx.actions.definition('archive.quest_done')!;
    expect(() => def.execute({ quest: q, note: 'x', from: '' } as never)).toThrow(/ждёт «да»/);
    const msg = def.autonomy!.run({ quest: q, note: 'push в main работает: 1d57515 ушёл 22.12', from: 'eye' } as never);
    expect(msg.message).toContain('закрыт как уже сделанный');
    expect(row(t, q)).toMatchObject({ status: 'approved', closedBy: 'terminal' });
    expect(row(t, q).note).toContain('уже сделано, закрыт без «да»: push в main работает');
    expect((runTool(t.ctx, 'archive_quests', {}) as { id: number; decision: string }[]).find((x) => x.id === q)?.decision).toBe('закрыт терминалом: уже сделано');
    def.autonomy!.undo(msg.undo);
    expect(row(t, q)).toMatchObject({ status: 'proposed', doneAt: null, closedBy: '' });
  });

  it('two waiting quests with one goal: the older is taken off for the newer; one with «да» is kept', () => {
    app = createTestApp({ now: '2026-12-22T10:00:00Z', modules: ['agents', 'leads'] });
    const t = app;
    const old = quest(t, 'Цель: Разобрать 143 письма без ответа', 'квест S3X://SYSTEM (дефицит: Отдача мира: 0 %): тишина', 'office', 'proposed', '2026-12-16T10:00:00Z');
    const kept = quest(t, 'Цель: Разобрать письма прошлой недели', 'квест S3X://SYSTEM (дефицит: Отдача мира: 0 %): тишина', 'office', 'approved', '2026-12-17T10:00:00Z');
    const fresh = quest(t, 'Цель: Разобрать 153 письма без ответа', 'квест S3X://SYSTEM (дефицит: Отдача мира: 0 %): тишина', 'office', 'proposed', '2026-12-19T21:00:00Z');
    questGoalPass(t.ctx, t.clock.now());
    expect(row(t, old)).toMatchObject({ status: 'dismissed', closedBy: 'merged', goal: 'drive:outcome' });
    expect(row(t, old).note).toBe(`заменён квестом #${fresh} с той же целью`);
    expect(row(t, kept)).toMatchObject({ status: 'approved', closedBy: '' });
    expect(row(t, fresh)).toMatchObject({ status: 'proposed', closedBy: '' });
    const entry = t.ctx.db.prepare("SELECT id FROM decision_journal WHERE kind = 'mech.quest.merge'").get() as { id: number };
    t.ctx.actions.undo(entry.id);
    expect(row(t, old)).toMatchObject({ status: 'proposed', closedBy: '', goal: 'off' });
    questGoalPass(t.ctx, t.clock.now());
    expect(row(t, old).status).toBe('proposed');
  });

  it('a terminal answers a waiting quest for the owner, with why; the undo puts it back and removes the goal not started', async () => {
    app = createTestApp({ now: '2026-12-22T10:00:00Z', modules: ['agents'] });
    const t = app;
    const office = quest(t, 'Цель: Разобрать 153 письма без ответа', 'квест S3X://SYSTEM: тишина', 'office');
    const costly = quest(t, 'Квест для терминала: Измерить пользу навыков', 'квест S3X://SYSTEM: нет данных');
    const def = t.ctx.actions.definition('archive.quest_decide')!;
    expect(() => def.execute({ quest: office, approve: true, why: 'x', from: '' } as never)).toThrow(/только терминал/);
    const yes = def.autonomy!.run({ quest: office, approve: true, why: 'разбор на бесплатных движках', from: 'eye' } as never);
    expect(yes.message).toMatch(/да \(eye за тебя\); цель Офису — задача #\d+/);
    const task = (yes.undo as { task: number }).task;
    expect(t.ctx.db.prepare('SELECT status FROM agent_tasks WHERE id = ?').get(task)).toEqual({ status: 'queued' });
    const no = def.autonomy!.run({ quest: costly, approve: false, why: 'тратит лимит Pro', from: 'eye' } as never);
    expect(no.message).toContain('нет (eye за тебя)');
    expect((t.ctx.db.prepare('SELECT status, why FROM agent_proposals WHERE id = ?').get(costly) as { status: string; why: string })).toMatchObject({ status: 'dismissed', why: expect.stringContaining('ответ терминала (eye) за тебя: нет — тратит лимит Pro') });
    def.autonomy!.undo(yes.undo);
    expect(row(t, office).status).toBe('proposed');
    expect(t.ctx.db.prepare('SELECT id FROM agent_tasks WHERE id = ?').get(task)).toBeUndefined();
  });
});
