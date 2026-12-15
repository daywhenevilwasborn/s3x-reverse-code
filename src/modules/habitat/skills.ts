import { z } from 'zod';
import { defineAction, type ActionKind } from '@main/core/actions';
import type { AppContext } from '@main/core/context';
import type { Db } from '@main/db/connection';
import { hasTable } from '@main/db/util';
import { truncate } from '@shared/text';
import { ruleLikeness, ruleWords } from './keys';
import { MERGE_LIKENESS } from './numbers';

/**
 * The book of an agent's working moves (the mechanic «Книга приёмов»). The habitat learned rules from mistakes; this
 * keeps what worked. A task the owner praised with a note becomes a line in the agent's book (his mark is the check
 * that it worked). The card of a new task carries the few lines that fit it, and the owner's next marks on such tasks
 * are counted on each line: helped, hurt. A line that hurts more than it helps is retired; a full book retires its
 * weakest. Lines are only added, counted and retired — never rewritten, so nothing learned is lost in a summary.
 * Adding and retiring are system changes with an undo.
 */
export const SKILLS = {
  /** a praise shorter than this says nothing to copy («отлично») */
  minNote: 20,
  /** lines added a night at most */
  perNight: 10,
  /** active lines an agent keeps at most */
  perAgent: 30,
  /** lines on one task's card */
  shown: 3,
  /** share of a line's words found in the task, to fit it */
  fit: 0.15,
  /** retired when it hurt this many times more than it helped */
  retireMargin: 2,
} as const;

export interface Skill {
  id: number;
  text: string;
  title: string;
  helpful: number;
  harmful: number;
}

/** How much of a line's words the task has (0..1). */
export function skillFit(skill: Pick<Skill, 'text' | 'title'>, task: string): number {
  const own = ruleWords(`${skill.text} ${skill.title}`);
  const t = ruleWords(task);
  if (!own.size || !t.size) return 0;
  let common = 0;
  for (const w of own) if (t.has(w)) common += 1;
  return common / own.size;
}

/**
 * The lines of an agent's book for a task's card: the ones that fit the task best and helped at least as often as they
 * hurt; without a task, the most helpful. `skip`: texts already on the card (the last praises).
 */
export function pickSkills(db: Db, agentId: number, task: string, skip: readonly string[] = []): Skill[] {
  if (!hasTable(db, 'habitat_skills')) return [];
  const lines = (db.prepare("SELECT id, text, title, helpful, harmful FROM habitat_skills WHERE agent_id = ? AND status = 'active' AND helpful >= harmful").all(agentId) as Skill[]).filter(
    (s) => !skip.includes(s.text),
  );
  const scored = lines.map((s) => ({ s, fit: task ? skillFit(s, task) : 1 })).filter((x) => x.fit >= SKILLS.fit);
  scored.sort((a, b) => b.fit - a.fit || b.s.helpful - b.s.harmful - (a.s.helpful - a.s.harmful) || b.s.id - a.s.id);
  return scored.slice(0, SKILLS.shown).map((x) => x.s);
}

/** Notes which lines a task's card carried, for the credit. */
export function noteSkillUses(db: Db, taskId: number, skills: readonly Skill[]): void {
  const ins = db.prepare('INSERT OR IGNORE INTO habitat_skill_uses (task_id, skill_id) VALUES (?, ?)');
  for (const s of skills) ins.run(taskId, s.id);
}

const payloadAdd = z.object({ agentId: z.number().int().positive(), text: z.string().min(1).max(1000), title: z.string().max(300), feedbackId: z.number().int().positive(), taskId: z.number().int().nullable() });

export function skillActions(ctx: AppContext): ActionKind[] {
  const db = ctx.db;
  const now = () => ctx.clock.now().toISOString();
  return [
    defineAction({
      kind: 'mech.skill.add',
      module: 'habitat',
      outbound: false,
      assistant: false,
      schema: payloadAdd,
      describe: (p) => ({ title: 'Книга приёмов: новая строка', preview: truncate(p.text, 120) }),
      execute: (p) => truncate(p.text, 80),
      autonomy: {
        level: 4,
        run: (p) => {
          const id = Number(
            db
              .prepare('INSERT INTO habitat_skills (agent_id, text, title, feedback_id, task_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
              .run(p.agentId, p.text, p.title, p.feedbackId, p.taskId, now(), now()).lastInsertRowid,
          );
          return { message: `в книгу приёмов: ${truncate(p.text, 80)}`, undo: { id } };
        },
        undo: (data) => {
          const { id } = data as { id: number };
          db.prepare('DELETE FROM habitat_skills WHERE id = ?').run(id);
          return `строка #${id} убрана из книги приёмов`;
        },
      },
    }),
    defineAction({
      kind: 'mech.skill.retire',
      module: 'habitat',
      outbound: false,
      assistant: false,
      schema: z.object({ id: z.number().int().positive(), why: z.string().max(200) }),
      describe: (p) => ({ title: `Книга приёмов: строка #${p.id} снята`, preview: p.why }),
      execute: (p) => p.why,
      autonomy: {
        level: 4,
        run: (p) => {
          db.prepare("UPDATE habitat_skills SET status = 'retired', updated_at = ? WHERE id = ? AND status = 'active'").run(now(), p.id);
          return { message: `строка #${p.id} снята: ${p.why}`, undo: { id: p.id } };
        },
        undo: (data) => {
          const { id } = data as { id: number };
          db.prepare("UPDATE habitat_skills SET status = 'active', updated_at = ? WHERE id = ?").run(now(), id);
          return `строка #${id} снова в книге`;
        },
      },
    }),
  ];
}

/**
 * The night's pass over the book: the owner's new praises become lines (a near copy of a line counts as one more help
 * for it instead), his marks on the tasks whose cards carried lines are counted, the lines that hurt and the weakest
 * of a full book are retired. Off: nothing. Returns a line for the habitat's log, '' when nothing happened.
 */
export function skillPass(ctx: AppContext): string {
  if (!ctx.settings.get().reverse.mechanics.skillBook || !hasTable(ctx.db, 'habitat_skills')) return '';
  const db = ctx.db;
  const at = ctx.clock.now().toISOString();
  let added = 0;
  let twins = 0;
  let cursor = Number(ctx.state.get('habitat.skills.fb') ?? 0);
  const praises = db
    .prepare("SELECT f.id, f.agent_id AS agentId, f.task_id AS taskId, f.note, COALESCE(t.title, '') AS title FROM agent_feedback f LEFT JOIN agent_tasks t ON t.id = f.task_id WHERE f.verdict = 'good' AND f.id > ? ORDER BY f.id LIMIT 200")
    .all(cursor) as { id: number; agentId: number; taskId: number | null; note: string; title: string }[];
  for (const p of praises) {
    const text = p.note.trim();
    if (text.length >= SKILLS.minNote) {
      const lines = db.prepare("SELECT id, text FROM habitat_skills WHERE agent_id = ? AND status = 'active'").all(p.agentId) as { id: number; text: string }[];
      const twin = lines.find((l) => ruleLikeness(l.text, text) >= MERGE_LIKENESS);
      if (twin) {
        db.prepare('UPDATE habitat_skills SET helpful = helpful + 1, updated_at = ? WHERE id = ?').run(at, twin.id);
        twins++;
      } else {
        if (added >= SKILLS.perNight) break;
        if (ctx.actions.systemChange('mech.skill.add', { agentId: p.agentId, text, title: p.title, feedbackId: p.id, taskId: p.taskId })) added++;
      }
    }
    cursor = p.id;
  }
  ctx.state.set('habitat.skills.fb', String(cursor));
  // the owner's marks on tasks whose cards carried lines
  const creditFrom = Number(ctx.state.get('habitat.skills.credit') ?? 0);
  const marks = db
    .prepare('SELECT f.id, f.verdict, u.skill_id AS skillId FROM agent_feedback f JOIN habitat_skill_uses u ON u.task_id = f.task_id WHERE f.id > ? ORDER BY f.id')
    .all(creditFrom) as { id: number; verdict: string; skillId: number }[];
  let lastMark = creditFrom;
  for (const m of marks) {
    db.prepare(`UPDATE habitat_skills SET ${m.verdict === 'good' ? 'helpful = helpful + 1' : 'harmful = harmful + 1'}, updated_at = ? WHERE id = ?`).run(at, m.skillId);
    lastMark = Math.max(lastMark, m.id);
  }
  const top = (db.prepare('SELECT MAX(id) AS n FROM agent_feedback').get() as { n: number | null }).n ?? 0;
  ctx.state.set('habitat.skills.credit', String(Math.max(lastMark, top)));
  // lines that hurt, then the weakest of a full book
  let retired = 0;
  const hurt = db.prepare("SELECT id, helpful, harmful FROM habitat_skills WHERE status = 'active' AND harmful >= helpful + ?").all(SKILLS.retireMargin) as { id: number; helpful: number; harmful: number }[];
  for (const h of hurt) if (ctx.actions.systemChange('mech.skill.retire', { id: h.id, why: `мешала чаще, чем помогала (${h.harmful} против ${h.helpful})` })) retired++;
  const full = db.prepare("SELECT agent_id AS agentId, COUNT(*) AS n FROM habitat_skills WHERE status = 'active' GROUP BY agent_id HAVING n > ?").all(SKILLS.perAgent) as { agentId: number; n: number }[];
  for (const f of full) {
    const weakest = db.prepare("SELECT id FROM habitat_skills WHERE agent_id = ? AND status = 'active' ORDER BY helpful - harmful, id LIMIT ?").all(f.agentId, f.n - SKILLS.perAgent) as { id: number }[];
    for (const w of weakest) if (ctx.actions.systemChange('mech.skill.retire', { id: w.id, why: `книга полна (${SKILLS.perAgent}): самая слабая строка` })) retired++;
  }
  const parts = [added ? `новых строк ${added}` : '', twins ? `повторов засчитано ${twins}` : '', marks.length ? `оценок засчитано ${marks.length}` : '', retired ? `снято ${retired}` : ''].filter(Boolean);
  return parts.length ? `книга приёмов: ${parts.join(', ')}` : '';
}
