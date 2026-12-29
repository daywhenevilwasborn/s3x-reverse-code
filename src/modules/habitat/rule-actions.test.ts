import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { agentsService } from '@modules/agents/services';
import { habitatService } from './main';

let app: TestApp | null = null;
afterEach(() => {
  app?.close();
  app = null;
});

const TEXT = 'Проверяй ссылки на соответствие реальным путям и номерам строк';

/** a rule from the owner's own «да» on a lesson, with his correction in the agent's memory */
function ownRule(t: TestApp): { agent: number; rule: number } {
  const db = t.ctx.db;
  const at = t.clock.now().toISOString();
  const agent = (db.prepare("SELECT id FROM agents WHERE slug = 'hunter'").get() as { id: number }).id;
  const proposal = Number(
    db.prepare("INSERT INTO agent_proposals (fingerprint, agent_id, title, brief, why, created_at, kind, status) VALUES ('lesson:t', ?, ?, ?, 'случай', ?, 'lesson', 'approved')").run(agent, TEXT, TEXT, at).lastInsertRowid,
  );
  db.prepare("INSERT INTO agent_feedback (agent_id, verdict, note, created_at) VALUES (?, 'bad', ?, ?)").run(agent, TEXT, at);
  habitatService(t.ctx).ownerRules();
  return { agent, rule: (db.prepare('SELECT id FROM habitat_rules WHERE proposal_id = ?').get(proposal) as { id: number }).id };
}

describe('the owner’s word on a rule from a terminal (23.12)', () => {
  it('takes the rule out of the brief with his correction, and the journal brings all of it back', () => {
    const t = (app = createTestApp({ now: '2026-12-23T10:00:00Z', modules: ['agents', 'habitat'] }));
    const { agent, rule } = ownRule(t);
    const brief = (): string => agentsService(t.ctx).brief(agent);
    const row = () => t.ctx.db.prepare('SELECT status, decided_by, note FROM habitat_rules WHERE id = ?').get(rule);
    const feedback = () => t.ctx.db.prepare('SELECT agent_id, verdict, note, created_at FROM agent_feedback WHERE note = ?').all(TEXT);
    const [was, had] = [row(), feedback()];
    expect(brief()).toContain(TEXT);
    expect(had).toHaveLength(1);

    const say = (id: number) => t.ctx.actions.propose({ kind: 'habitat.rule_drop', payload: { rule: id, why: 'повторы показали: не помогает', from: 'eye' }, source: 'assistant' });
    expect(say(rule)).toMatchObject({ status: 'done' });
    expect(row()).toMatchObject({ status: 'vetoed', decided_by: 'owner', note: 'снято тобой: повторы показали: не помогает' });
    expect(brief()).not.toContain(TEXT);
    // a rule that is gone, or was never there, changes nothing
    expect(say(rule).status).toBe('pending');
    expect(say(999).status).toBe('pending');

    const entry = t.ctx.db.prepare("SELECT id FROM decision_journal WHERE kind = 'habitat.rule_drop' ORDER BY id DESC LIMIT 1").get() as { id: number };
    t.ctx.actions.undo(entry.id);
    expect(row()).toEqual(was);
    expect(feedback()).toEqual(had);
    expect(brief()).toContain(TEXT);
  });

  it('says a rule in clearer words everywhere it stands, once, and can go back (29.12)', () => {
    const t = (app = createTestApp({ now: '2026-12-29T10:00:00Z', modules: ['agents', 'habitat'] }));
    const { agent, rule } = ownRule(t);
    const brief = (): string => agentsService(t.ctx).brief(agent);
    const text = 'Проверяй пути и номера строк, а посчитанное самим помечай словом «посчитано»';
    const say = (id: number, to: string) => t.ctx.actions.propose({ kind: 'habitat.rule_text', payload: { rule: id, text: to, why: 'спорило с заданием' }, source: 'assistant' });
    expect(say(rule, text)).toMatchObject({ status: 'done' });
    expect(brief().split(text)).toHaveLength(2);
    expect(brief()).not.toContain(TEXT);
    expect(say(rule, text).status).toBe('pending');
    expect(say(999, text).status).toBe('pending');
    const entry = t.ctx.db.prepare("SELECT id FROM decision_journal WHERE kind = 'habitat.rule_text' ORDER BY id DESC LIMIT 1").get() as { id: number };
    t.ctx.actions.undo(entry.id);
    expect(brief()).toContain(TEXT);
    expect(brief()).not.toContain(text);
  });
});
