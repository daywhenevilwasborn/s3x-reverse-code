/**
 * Every rule gets its own test, and a rule is accepted only after a regression run. Once a week, at night, the case each
 * rule was made against (agents/lesson-cases.ts) is replayed on one engine two ways: with the agent's whole card, and
 * with the same card without this rule. The agent gets what its tools returned then as materials and writes its report
 * with no tools. The code's own checks judge both answers — links that nothing it read contains, figures that the pages
 * it read do not hold — the same checks that made the lesson.
 *
 * Each side is replayed REPLAYS times, and the replays of the last weeks on the same case and model are counted together:
 * one replay a side was a coin (rule 2 on one case: a mistake without the rule on 14.12, none on 21.12).
 *
 *   holds  — the mistake comes back without the rule clearly oftener than with it: the rule works;
 *   quiet  — not shown: the mistake did not come back at all, or the difference is within chance;
 *   broken — with the rule the mistake is there as often as without it: the rule does not hold, the guard will not make
 *            it proven.
 *
 * Nothing is sent and nothing is written but the test's own rows. Since every rule of an agent is in the card, a new rule
 * that breaks an older one shows on the older one's test the next week.
 */
import type { AppContext } from '@main/core/context';
import { nowIso } from '@main/core/clock';
import { hasTable } from '@main/db/util';
import type { ChatMessage } from '@main/system/provider';
import { truncate } from '@shared/text';
import { type AgentsService, caseFor, checkFacts, COMMON_RULES, type LessonCase, modelFree, modelShifted, otherCases, unsupportedLinks } from '@modules/agents/api';
import type { Write } from './agent-exam';
import type { RuleTestView } from './contract';

export const RULE_TESTS_EVERY_DAYS = 7;
const DAY = 86_400_000;
const MAX_RULES = 12;

export type RuleVerdict = 'holds' | 'quiet' | 'broken' | 'no_case' | 'unanswered';

export interface RuleTestSummary {
  holds: number;
  quiet: number;
  broken: number;
  no_case: number;
  unanswered: number;
}

/** Which of the code's checks the case is judged by: the one that made the lesson, or both for a case frozen later. */
export function checksOf(what: string): { links: boolean; facts: boolean } {
  const links = /ссылк/i.test(what);
  const facts = /цифр/i.test(what);
  return links || facts ? { links, facts } : { links: true, facts: true };
}

/** The mistakes in one answer by the code's checks (agents/run/runner.ts and fact-check.ts, as in work). */
export function issuesIn(answer: string, c: LessonCase, card: string): { count: number; note: string } {
  const which = checksOf(c.what);
  const notes: string[] = [];
  let count = 0;
  if (which.links) {
    const invented = unsupportedLinks(answer, `${card}\n${c.ask}\n${c.materials}`);
    count += invented.length;
    if (invented.length) notes.push(`ссылки без источника: ${invented.length}`);
  }
  if (which.facts && c.pages.length) {
    const doubts = checkFacts(answer, c.pages, `${card}\n${c.ask}`);
    count += doubts.length;
    if (doubts.length) notes.push(`цифры расходятся с источниками: ${doubts.length}`);
  }
  return { count, note: notes.join('; ') };
}

/** replays of the rule's own case on each side in one run */
export const REPLAYS = 3;
/** the replays of this many days before count too, on the same case and the same model */
const POOL_DAYS = 35;
/** the chance that a rule without effect would look this good: under it the difference is taken for real */
const CHANCE = 0.15;

/** How many replays each side had, and in how many of them the mistake was there. */
export interface Replays {
  withRuns: number;
  withBad: number;
  bareRuns: number;
  bareBad: number;
}

/**
 * Fisher's exact test, one side: the chance to see so few mistakes with the rule (or fewer) if the rule did nothing. The
 * mistakes of both sides are dealt out among all the replays at random. Pure.
 */
export function luckOf(r: Replays): number {
  const all = r.withRuns + r.bareRuns;
  const bad = r.withBad + r.bareBad;
  const choose = (n: number, k: number): number => {
    if (k < 0 || k > n) return 0;
    let c = 1;
    for (let i = 1; i <= k; i += 1) c = (c * (n - k + i)) / i;
    return c;
  };
  let p = 0;
  for (let k = 0; k <= r.withBad; k += 1) p += choose(r.withRuns, k) * choose(r.bareRuns, bad - k);
  return p / choose(all, bad);
}

/**
 * The verdict over all the counted replays. `now` = this run's own: a rule under which today most replays fail does not
 * hold, whatever the weeks before say (the card or the model has changed since).
 */
export function verdictOf(r: Replays, now: Replays = r): Exclude<RuleVerdict, 'no_case' | 'unanswered'> {
  if (now.withBad * 3 >= now.withRuns * 2) return 'broken';
  if (r.withBad + r.bareBad === 0) return 'quiet';
  if (r.withBad / r.withRuns >= r.bareBad / r.bareRuns) return 'broken';
  // «holds» is a rule under which the mistake is rare, not one that only halves it
  return luckOf(r) <= CHANCE && r.withBad * 3 <= r.withRuns ? 'holds' : 'quiet';
}

export const VERDICT_WORDS: Record<RuleVerdict, string> = {
  holds: 'держится',
  quiet: 'не доказано',
  broken: 'не держит',
  no_case: 'нет случая',
  unanswered: 'без ответа',
};

/** A rule on trial is also replayed on this many other cases of its agent: a rule that fixes one case can break another */
export const REGRESSION_CASES = 2;

interface RuleRow {
  id: number;
  status: string;
  agent_id: number;
  text: string;
  proposal_id: number | null;
  task_id: number | null;
  brief: string | null;
}

export class RuleTests {
  private running = false;

  constructor(
    private readonly ctx: AppContext,
    private readonly agents: AgentsService,
    private readonly write: Write,
    private readonly readFile?: (rel: string) => string | null,
    private readonly shifted: (last: string) => boolean = modelShifted,
  ) {}

  /** The model that answered the last real test (a full id since 23.12; a bare alias before), '' when none did. */
  private lastModel(): string {
    return (this.db.prepare("SELECT model FROM habitat_rule_tests WHERE verdict IN ('holds', 'quiet', 'broken') AND model <> '' ORDER BY id DESC LIMIT 1").get() as { model: string } | undefined)?.model ?? '';
  }

  private get db() {
    return this.ctx.db;
  }

  isRunning(): boolean {
    return this.running;
  }

  private rules(): RuleRow[] {
    return this.db
      .prepare(
        `SELECT r.id, r.status, r.agent_id, r.text, r.proposal_id, p.task_id, p.brief FROM habitat_rules r LEFT JOIN agent_proposals p ON p.id = r.proposal_id
          WHERE r.status IN ('trial', 'proven') ORDER BY (r.status = 'trial') DESC, r.id DESC LIMIT ${MAX_RULES}`,
      )
      .all()
      // a rule of an agent that answers with no model has nothing to replay: the guard sends it to the code
      .filter((r) => !modelFree(this.db, (r as RuleRow).agent_id)) as RuleRow[];
  }

  due(): boolean {
    if (this.running || !hasTable(this.db, 'habitat_rule_test_runs') || !hasTable(this.db, 'agent_lesson_cases')) return false;
    const rules = this.rules();
    // nothing to replay yet: no run is started (and none is written) until some rule has a case
    if (!rules.some((r) => caseFor(this.db, r.agent_id, r.task_id))) return false;
    const last = this.db.prepare('SELECT started_at AS at FROM habitat_rule_test_runs ORDER BY id DESC LIMIT 1').get() as { at: string } | undefined;
    if (!last) return true;
    // a rule with a case and no replayed test yet (a new rule, an older one whose agent just ran, or one judged by a
    // single replay before 23.12) is tested within a day
    const untested = rules.some(
      (r) => caseFor(this.db, r.agent_id, r.task_id) && !this.db.prepare("SELECT 1 FROM habitat_rule_tests WHERE rule_id = ? AND with_runs IS NOT NULL LIMIT 1").get(r.id),
    );
    // the model behind the writer changed since the last test (an alias moved, as on 21.12): a rule that held may not
    // hold now, so the rules are replayed within a day instead of waiting out the week
    const gap = untested || this.shifted(this.lastModel()) ? 1 : RULE_TESTS_EVERY_DAYS - 0.25;
    return last.at <= new Date(this.ctx.clock.now().getTime() - gap * DAY).toISOString();
  }

  private messages(card: string, c: LessonCase): ChatMessage[] {
    const user = `${c.ask}\n\nМАТЕРИАЛЫ (что вернули твои инструменты в тот раз):${c.materials || '\n(инструментов не было)'}\n\nСейчас инструментов нет: дай итог только по этим материалам.`;
    return [
      { role: 'system', content: `${card}\n\nОбщие правила:\n- ${COMMON_RULES}\n\nИнструментов в этом шаге нет: работай только с данными из задачи и не пиши, что что-то искала или открывала.` },
      { role: 'user', content: user },
    ];
  }

  /** The rule's earlier replays on this case and model, of the last weeks: the evidence adds up instead of starting over. */
  private pooled(ruleId: number, caseTask: number, model: string): Replays {
    const since = new Date(this.ctx.clock.now().getTime() - POOL_DAYS * DAY).toISOString();
    return this.db
      .prepare(
        `SELECT COALESCE(SUM(with_runs), 0) AS withRuns, COALESCE(SUM(with_bad), 0) AS withBad, COALESCE(SUM(bare_runs), 0) AS bareRuns, COALESCE(SUM(bare_bad), 0) AS bareBad
           FROM habitat_rule_tests WHERE rule_id = ? AND case_task = ? AND model = ? AND at >= ? AND with_runs IS NOT NULL`,
      )
      .get(ruleId, caseTask, model, since) as Replays;
  }

  /** One run: every rule on trial or proven (up to twelve), its case REPLAYS times with the rule and without it. */
  async run(): Promise<RuleTestSummary | null> {
    if (this.running || !hasTable(this.db, 'habitat_rule_test_runs')) return null;
    this.running = true;
    const lastModel = this.lastModel();
    const moved = this.shifted(lastModel);
    const runId = Number(this.db.prepare("INSERT INTO habitat_rule_test_runs (started_at, status) VALUES (?, 'running')").run(nowIso(this.ctx.clock)).lastInsertRowid);
    const sum: RuleTestSummary = { holds: 0, quiet: 0, broken: 0, no_case: 0, unanswered: 0 };
    const put = this.db.prepare(
      'INSERT INTO habitat_rule_tests (run_id, rule_id, case_task, verdict, with_issues, bare_issues, note, model, with_answer, bare_answer, at, with_runs, with_bad, bare_runs, bare_bad) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    try {
      for (const r of this.rules()) {
        const c = caseFor(this.db, r.agent_id, r.task_id);
        if (!c) {
          sum.no_case += 1;
          put.run(runId, r.id, null, 'no_case', null, null, 'случая ещё нет: им станет следующий запуск агента', '', '', '', nowIso(this.ctx.clock), null, null, null, null);
          continue;
        }
        const withCard = this.agents.brief(r.agent_id, undefined, this.readFile);
        const bareCard = this.agents.brief(r.agent_id, undefined, this.readFile, { omit: [r.text, r.brief ?? ''] });
        // the sides take turns, so both meet the same engine at the same hour; a pair answered by two engines is no pair
        const now: Replays = { withRuns: 0, withBad: 0, bareRuns: 0, bareBad: 0 };
        let model = '';
        const shown = { withText: '', bareText: '', withIssues: 0, bareIssues: 0, withNote: '', bareNote: '' };
        for (let i = 0; i < REPLAYS; i += 1) {
          const withAns = await this.write(this.messages(withCard, c));
          const bareAns = withAns?.text.trim() ? await this.write(this.messages(bareCard, c)) : null;
          if (!withAns?.text.trim() || !bareAns?.text.trim()) break;
          if (withAns.model !== bareAns.model || (model && withAns.model !== model)) continue;
          model = withAns.model;
          const w = issuesIn(withAns.text, c, withCard);
          const b = issuesIn(bareAns.text, c, bareCard);
          now.withRuns += 1;
          now.bareRuns += 1;
          if (w.count) now.withBad += 1;
          if (b.count) now.bareBad += 1;
          // the answers kept for the screen: the first ones, or the ones that show the mistake
          if (i === 0 || (w.count && !shown.withIssues)) Object.assign(shown, { withText: withAns.text, withIssues: w.count, withNote: w.note });
          if (i === 0 || (b.count && !shown.bareIssues)) Object.assign(shown, { bareText: bareAns.text, bareIssues: b.count, bareNote: b.note });
        }
        if (!now.withRuns) {
          sum.unanswered += 1;
          put.run(runId, r.id, c.taskId, 'unanswered', null, null, 'движок не ответил', '', '', '', nowIso(this.ctx.clock), null, null, null, null);
          continue;
        }
        const before = this.pooled(r.id, c.taskId, model);
        const all: Replays = {
          withRuns: before.withRuns + now.withRuns,
          withBad: before.withBad + now.withBad,
          bareRuns: before.bareRuns + now.bareRuns,
          bareBad: before.bareBad + now.bareBad,
        };
        let verdict = verdictOf(all, now);
        const own = c.taskId === r.task_id ? `случай задачи #${c.taskId}` : `случай: запуск #${c.taskId} (исходный не сохранился)`;
        let why = shown.withNote || shown.bareNote;
        let note = `${own}; ошибка с правилом в ${all.withBad} из ${all.withRuns} повторов, без него в ${all.bareBad} из ${all.bareRuns}${why ? ` (${why})` : ''}${verdict === 'quiet' && all.bareBad ? '; лучше, но пока в пределах случая' : ''}`;
        // the regression set: a rule on trial that holds on its own case is replayed on the agent's other cases; a mistake
        // there with the rule and none without it means the rule breaks something else (22.12)
        if (verdict !== 'broken' && r.status === 'trial') {
          const checked: number[] = [];
          for (const o of otherCases(this.db, r.agent_id, c.taskId, REGRESSION_CASES)) {
            const ow = await this.write(this.messages(withCard, o));
            const ob = ow ? await this.write(this.messages(bareCard, o)) : null;
            if (!ow?.text.trim() || !ob?.text.trim() || ow.model !== ob.model) continue;
            const wi = issuesIn(ow.text, o, withCard);
            const bi = issuesIn(ob.text, o, bareCard);
            checked.push(o.taskId);
            if (wi.count > bi.count) {
              verdict = 'broken';
              note += `; ломает другой случай #${o.taskId}: с правилом ${wi.note}, без него ${bi.count ? bi.note : 'чисто'}`;
              why = `на другом случае #${o.taskId}: ${wi.note}`;
              break;
            }
          }
          if (verdict !== 'broken' && checked.length) note += `; другие случаи (${checked.map((t) => `#${t}`).join(', ')}) не сломаны`;
        }
        sum[verdict] += 1;
        put.run(runId, r.id, c.taskId, verdict, shown.withIssues, shown.bareIssues, note, model, truncate(shown.withText, 4000), truncate(shown.bareText, 4000), nowIso(this.ctx.clock), now.withRuns, now.withBad, now.bareRuns, now.bareBad);
        if (verdict === 'broken')
          this.db
            .prepare('INSERT INTO habitat_log (at, kind, text, agent_id, ref) VALUES (?, ?, ?, ?, ?)')
            .run(nowIso(this.ctx.clock), 'doubt', `тест правила не пройден: «${truncate(r.text, 110)}» — ${why}. Пока тест не пройдёт, страж его не закрепит`, r.agent_id, `rule:${r.id}`);
      }
      const answered = sum.holds + sum.quiet + sum.broken;
      const after = this.lastModel();
      if (moved && answered && after !== lastModel)
        this.db
          .prepare("INSERT INTO habitat_log (at, kind, text, agent_id, ref) VALUES (?, 'doubt', ?, NULL, ?)")
          .run(nowIso(this.ctx.clock), `модель сменилась (${lastModel} → ${after}): тесты правил прогнаны заново, не дожидаясь недели — держатся ${sum.holds}, не держат ${sum.broken}`, `rule-tests:${runId}`);
      this.ctx.events.emit({ type: 'data:changed', namespace: 'habitat' });
      this.db
        .prepare('UPDATE habitat_rule_test_runs SET status = ?, finished_at = ?, holds = ?, quiet = ?, broken = ?, no_case = ?, unanswered = ? WHERE id = ?')
        .run(answered || sum.no_case ? 'done' : 'failed', nowIso(this.ctx.clock), sum.holds, sum.quiet, sum.broken, sum.no_case, sum.unanswered, runId);
      return sum;
    } catch (error) {
      this.db.prepare("UPDATE habitat_rule_test_runs SET status = 'failed', finished_at = ? WHERE id = ?").run(nowIso(this.ctx.clock), runId);
      throw error;
    } finally {
      this.running = false;
    }
  }
}

/** The rule's latest real test (no_case and unanswered do not count), for the guard and the screen. */
export function lastTestOf(db: AppContext['db'], ruleId: number): { verdict: RuleVerdict; at: string } | null {
  if (!hasTable(db, 'habitat_rule_tests')) return null;
  return (
    (db.prepare("SELECT verdict, at FROM habitat_rule_tests WHERE rule_id = ? AND verdict IN ('holds', 'quiet', 'broken') ORDER BY id DESC LIMIT 1").get(ruleId) as
      | { verdict: RuleVerdict; at: string }
      | undefined) ?? null
  );
}

/** The rule's latest test of any verdict, as the screen shows it. */
export function testViewOf(db: AppContext['db'], ruleId: number): RuleTestView | null {
  if (!hasTable(db, 'habitat_rule_tests')) return null;
  const t = db.prepare('SELECT verdict, note, at FROM habitat_rule_tests WHERE rule_id = ? ORDER BY id DESC LIMIT 1').get(ruleId) as
    | { verdict: RuleVerdict; note: string | null; at: string }
    | undefined;
  return t ? { verdict: t.verdict, word: VERDICT_WORDS[t.verdict] ?? t.verdict, note: t.note ?? '', at: t.at } : null;
}
