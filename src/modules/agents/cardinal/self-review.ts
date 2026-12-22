import type { Db } from '@main/db/connection';
import { hasTable } from '@main/db/util';
import { pluralRu } from '@shared/text';
import { CARDINAL_AREAS } from './cardinal-map';

/**
 * The week's self-improvement review (22.12). The surveys of self-improving agents split the ways a system improves
 * itself into the model and the scaffolding around it: prompts and rules, memory, tools and code. REVERSE changes only
 * its scaffolding, so once a week the review says, from the records, what changed in each layer and what the
 * Cardinal's map did meanwhile: the parts that got better, the ones that got worse, by their deficits a week apart.
 * A change and a move side by side are not proof of cause; the self-exam (self-exam.ts) judges quests by slope.
 */
export interface SelfReview {
  layers: { prompts: string; memory: string; code: string; quests: string };
  better: string[];
  worse: string[];
  /** the review in a few lines, as the stream and the chronicle show it */
  lines: string[];
}

const MOVE = 0.1;

export function selfReview(db: Db, now: Date): SelfReview {
  const since = new Date(now.getTime() - 7 * 86_400_000).toISOString();
  const day = (d: Date): string => d.toISOString().slice(0, 10);
  const n = (table: string, sql: string, ...args: unknown[]): number => (hasTable(db, table) ? ((db.prepare(sql).get(...args) as { n: number } | undefined)?.n ?? 0) : 0);

  const proven = n('habitat_rules', "SELECT COUNT(*) AS n FROM habitat_rules WHERE status = 'proven' AND decided_at >= ?", since);
  const rolled = n('habitat_rules', "SELECT COUNT(*) AS n FROM habitat_rules WHERE status IN ('rolled', 'merged') AND decided_at >= ?", since);
  const trial = n('habitat_rules', 'SELECT COUNT(*) AS n FROM habitat_rules WHERE created_at >= ?', since);
  const broken = n('habitat_rule_tests', "SELECT COUNT(DISTINCT rule_id) AS n FROM habitat_rule_tests WHERE verdict = 'broken' AND at >= ?", since);
  const cases = n('agent_lesson_cases', 'SELECT COUNT(*) AS n FROM agent_lesson_cases WHERE created_at >= ?', since);
  const memory = n('agent_memory', 'SELECT COUNT(*) AS n FROM agent_memory WHERE updated_at >= ?', since);
  const skills = n('habitat_skills', 'SELECT COUNT(*) AS n FROM habitat_skills WHERE created_at >= ?', since);
  const repairs = n('repairs', "SELECT COUNT(*) AS n FROM repairs WHERE installed_at >= ?", since);
  const undone = n('decision_journal', "SELECT COUNT(*) AS n FROM decision_journal WHERE status = 'undone' AND undone_at >= ?", since);
  // the mechanics' own decisions (journal kinds mech.*): what the scaffolding did by itself
  const mech = n('decision_journal', "SELECT COUNT(*) AS n FROM decision_journal WHERE kind LIKE 'mech.%' AND at >= ?", since);
  const done = n('archive_quests', "SELECT COUNT(*) AS n FROM archive_quests WHERE done_at >= ? AND closed_by IN ('', 'terminal')", since);
  const self = n('archive_quests', "SELECT COUNT(*) AS n FROM archive_quests WHERE done_at >= ? AND closed_by IN ('goal', 'merged')", since);
  const auto = n('decision_journal', "SELECT COUNT(*) AS n FROM decision_journal WHERE kind = 'mech.questgo.start' AND status = 'done' AND at >= ?", since);
  const made = n('archive_quests', "SELECT COUNT(*) AS n FROM archive_quests WHERE who IN ('office', 'terminal') AND created_at >= ?", since);

  const join = (parts: (string | false)[]): string => parts.filter(Boolean).join(', ') || 'без перемен';
  const layers = {
    prompts: join([trial > 0 && `правил на пробу ${trial}`, proven > 0 && `закреплено ${proven}`, rolled > 0 && `снято ${rolled}`, broken > 0 && `не прошли тест ${broken}`]),
    memory: join([memory > 0 && `сведена память ${memory} ${pluralRu(memory, 'агента', 'агентов', 'агентов')}`, skills > 0 && `новых приёмов ${skills}`, cases > 0 && `случаев в наборе регрессий +${cases}`]),
    code: join([mech > 0 && `механики решили сами ${mech}`, repairs > 0 && `починок поставлено ${repairs}`, undone > 0 && `откатов в журнале ${undone}`]),
    quests: join([made > 0 && `поставлено ${made}`, done > 0 && `сделано ${done}`, self > 0 && `закрылись сами ${self}`, auto > 0 && `Офис взял сам ${auto}`]),
  };

  // the map a week apart: the newest snapshot of each part against the one nearest to seven days before it
  const better: string[] = [];
  const worse: string[] = [];
  let still = 0;
  if (hasTable(db, 'cardinal_area_days')) {
    const today = day(now);
    const weekAgo = day(new Date(now.getTime() - 7 * 86_400_000));
    for (const a of CARDINAL_AREAS) {
      const last = db.prepare('SELECT deficit FROM cardinal_area_days WHERE area = ? AND day <= ? AND deficit IS NOT NULL ORDER BY day DESC LIMIT 1').get(a.key, today) as { deficit: number } | undefined;
      const before = db.prepare('SELECT deficit FROM cardinal_area_days WHERE area = ? AND day <= ? AND deficit IS NOT NULL ORDER BY day DESC LIMIT 1').get(a.key, weekAgo) as { deficit: number } | undefined;
      if (!last || !before) continue;
      const pct = (x: number): string => `${Math.round(x * 100)} %`;
      if (last.deficit <= before.deficit - MOVE) better.push(`${a.short} (дефицит ${pct(before.deficit)} → ${pct(last.deficit)})`);
      else if (last.deficit >= before.deficit + MOVE) worse.push(`${a.short} (дефицит ${pct(before.deficit)} → ${pct(last.deficit)})`);
      else still += 1;
    }
  }
  const lines = [
    `правила и подсказки: ${layers.prompts}`,
    `память: ${layers.memory}`,
    `код и механики: ${layers.code}`,
    `квесты: ${layers.quests}`,
    `карта за неделю: ${better.length ? `лучше — ${better.join(', ')}` : 'лучше не стало нигде'}${worse.length ? `; хуже — ${worse.join(', ')}` : ''}${still ? `; без заметных перемен ${still}` : ''}`,
  ];
  return { layers, better, worse, lines };
}
