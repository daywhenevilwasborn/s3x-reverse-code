import { z } from 'zod';
import { truncate } from '@shared/text';
import { defineAction, type ActionKind } from '@main/core/actions';
import type { AppContext } from '@main/core/context';
import type { HabitatService } from './service';

interface RuleRow {
  id: number;
  status: string;
  decided_at: string | null;
  decided_by: string;
  note: string;
  proposal_id: number | null;
  text: string;
}
interface Undo {
  rule: RuleRow;
  corrections: { agent_id: number; task_id: number | null; verdict: string; note: string; created_at: string }[];
  lesson: { owner_verdict: string; agreed: number | null; owner_at: string | null } | null;
}

/**
 * The owner's word on a rule, said in a terminal: the rule leaves the agent's brief as by his click in «Кодексе», and
 * the journal can bring all of it back: the rule's state, his own correction in the agent's memory and the lesson's
 * verdict. (Until 23.12 a rule that its own repeats had shown useless could only be taken out by the mouse.)
 */
export function ruleActions(ctx: AppContext, habitat: () => HabitatService): ActionKind[] {
  const db = ctx.db;
  const drop = (id: number, why: string): { message: string; undo: Undo } => {
    const rule = db.prepare('SELECT id, status, decided_at, decided_by, note, proposal_id, text FROM habitat_rules WHERE id = ?').get(id) as RuleRow | undefined;
    if (!rule) throw new Error(`правила #${id} нет`);
    if (rule.status === 'vetoed') throw new Error(`правило #${id} уже снято`);
    const corrections = db
      .prepare("SELECT agent_id, task_id, verdict, note, created_at FROM agent_feedback WHERE verdict = 'bad' AND note = (SELECT brief FROM agent_proposals WHERE id = ?) AND agent_id = (SELECT agent_id FROM habitat_rules WHERE id = ?)")
      .all(rule.proposal_id, id) as Undo['corrections'];
    const lesson = (db.prepare('SELECT owner_verdict, agreed, owner_at FROM habitat_lessons WHERE proposal_id = ?').get(rule.proposal_id) as Undo['lesson'] | undefined) ?? null;
    habitat().ruleAct(id, 'veto');
    db.prepare('UPDATE habitat_rules SET note = ? WHERE id = ?').run(truncate(`снято тобой: ${why}`, 300), id);
    return { message: `правило #${id} снято: ${truncate(rule.text, 80)}`, undo: { rule, corrections, lesson } };
  };
  const rephrase = (id: number, text: string): { message: string; undo: { id: number; was: string; now: string } } => {
    const rule = db.prepare("SELECT text FROM habitat_rules WHERE id = ? AND status IN ('trial', 'proven')").get(id) as { text: string } | undefined;
    if (!rule) throw new Error(`действующего правила #${id} нет`);
    if (rule.text === text) throw new Error(`правило #${id} уже в этих словах`);
    reword(id, rule.text, text);
    return { message: `правило #${id} уточнено: ${truncate(text, 80)}`, undo: { id, was: rule.text, now: text } };
  };
  /** the same rule in clearer words: the text stands in the rule, in his correction and in the lesson, and all three change together */
  const reword = (id: number, from: string, to: string): void => {
    const at = ctx.clock.now().toISOString();
    const rule = db.prepare('SELECT agent_id, proposal_id FROM habitat_rules WHERE id = ?').get(id) as { agent_id: number; proposal_id: number | null };
    db.prepare('UPDATE habitat_rules SET text = ?, updated_at = ? WHERE id = ?').run(to, at, id);
    db.prepare("UPDATE agent_feedback SET note = ? WHERE agent_id = ? AND verdict = 'bad' AND note = ?").run(to, rule.agent_id, from);
    db.prepare('UPDATE agent_proposals SET brief = ? WHERE id = ? AND brief = ?').run(to, rule.proposal_id, from);
    ctx.events.emit({ type: 'data:changed', namespace: 'habitat' });
    ctx.events.emit({ type: 'data:changed', namespace: 'agents' });
  };
  return [
    defineAction({
      kind: 'habitat.rule_text',
      module: 'habitat',
      outbound: false,
      assistant: true,
      schema: z.object({
        rule: z.number().int().positive().describe('the rule id (habitat_rules)'),
        text: z.string().trim().min(20).max(500).describe('the whole rule in its new words'),
        why: z.string().trim().min(1).max(260).describe("the owner's reason, in one line"),
      }),
      describe: (p) => ({ title: `Уточнить правило #${p.rule}`, preview: p.text }),
      execute: (p) => rephrase(p.rule, p.text).message,
      autonomy: {
        level: 2,
        run: (p) => rephrase(p.rule, p.text),
        undo: (data) => {
          const { id, was, now } = data as { id: number; was: string; now: string };
          reword(id, now, was);
          return `правило #${id} снова в прежних словах`;
        },
      },
    }),
    defineAction({
      kind: 'habitat.rule_drop',
      module: 'habitat',
      outbound: false,
      assistant: true,
      schema: z.object({
        rule: z.number().int().positive().describe('the rule id (habitat_rules)'),
        why: z.string().trim().min(1).max(260).describe("the owner's reason, in one line"),
        from: z.string().trim().max(20).describe("who passes the owner's word on: 'llivel' or 'eye'"),
      }),
      describe: (p) => ({ title: `Снять правило #${p.rule}`, preview: p.why }),
      execute: (p) => drop(p.rule, p.why).message,
      autonomy: {
        level: 2,
        run: (p) => drop(p.rule, p.why),
        undo: (data) => {
          const { rule, corrections, lesson } = data as Undo;
          db.prepare('UPDATE habitat_rules SET status = ?, decided_at = ?, decided_by = ?, note = ?, updated_at = ? WHERE id = ?').run(rule.status, rule.decided_at, rule.decided_by, rule.note, ctx.clock.now().toISOString(), rule.id);
          const back = db.prepare('INSERT INTO agent_feedback (agent_id, task_id, verdict, note, created_at) VALUES (?, ?, ?, ?, ?)');
          const there = db.prepare("SELECT 1 FROM agent_feedback WHERE agent_id = ? AND verdict = 'bad' AND note = ?");
          for (const c of corrections) if (!there.get(c.agent_id, c.note)) back.run(c.agent_id, c.task_id, c.verdict, c.note, c.created_at);
          if (lesson) db.prepare('UPDATE habitat_lessons SET owner_verdict = ?, agreed = ?, owner_at = ? WHERE proposal_id = ?').run(lesson.owner_verdict, lesson.agreed, lesson.owner_at, rule.proposal_id);
          ctx.events.emit({ type: 'data:changed', namespace: 'habitat' });
          ctx.events.emit({ type: 'data:changed', namespace: 'agents' });
          return `правило #${rule.id} снова в брифе агента`;
        },
      },
    }),
  ];
}
