/**
 * Every rule gets its own test, and a rule is accepted only after a regression run. Once a week, at night, the case each rule was made against (agents/lesson-cases.ts) is replayed
 * twice on one engine: with the agent's whole card, and with the same card without this rule. The agent gets what its
 * tools returned then as materials and writes its report with no tools. The code's own checks judge both answers —
 * links that nothing it read contains, figures that the pages it read do not hold — the same checks that made the lesson.
 *
 *   holds  — with the rule clean, without it the mistake comes back: the rule works;
 *   quiet  — clean both ways: the case does not bring the mistake back, the rule is not proven needed;
 *   broken — the mistake is there even with the rule: the rule does not hold, the guard will not make it proven.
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

export function verdictOf(withIssues: number, bareIssues: number): Exclude<RuleVerdict, 'no_case' | 'unanswered'> {
  if (withIssues > 0) return 'broken';
  return bareIssues > 0 ? 'holds' : 'quiet';
}

export const VERDICT_WORDS: Record<RuleVerdict, string> = {
  holds: 'держится',
  quiet: 'случай не повторился',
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
    // a rule with a case and no test yet (a new rule, or an older one whose agent just ran) is tested within a day
    const untested = rules.some(
      (r) => caseFor(this.db, r.agent_id, r.task_id) && !this.db.prepare("SELECT 1 FROM habitat_rule_tests WHERE rule_id = ? AND verdict <> 'no_case' LIMIT 1").get(r.id),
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

  /** One run: every rule on trial or proven (up to twelve), each case twice. */
  async run(): Promise<RuleTestSummary | null> {
    if (this.running || !hasTable(this.db, 'habitat_rule_test_runs')) return null;
    this.running = true;
    const before = this.lastModel();
    const moved = this.shifted(before);
    const runId = Number(this.db.prepare("INSERT INTO habitat_rule_test_runs (started_at, status) VALUES (?, 'running')").run(nowIso(this.ctx.clock)).lastInsertRowid);
    const sum: RuleTestSummary = { holds: 0, quiet: 0, broken: 0, no_case: 0, unanswered: 0 };
    const put = this.db.prepare(
      'INSERT INTO habitat_rule_tests (run_id, rule_id, case_task, verdict, with_issues, bare_issues, note, model, with_answer, bare_answer, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    try {
      for (const r of this.rules()) {
        const c = caseFor(this.db, r.agent_id, r.task_id);
        if (!c) {
          sum.no_case += 1;
          put.run(runId, r.id, null, 'no_case', null, null, 'случая ещё нет: им станет следующий запуск агента', '', '', '', nowIso(this.ctx.clock));
          continue;
        }
        const withCard = this.agents.brief(r.agent_id, undefined, this.readFile);
        const bareCard = this.agents.brief(r.agent_id, undefined, this.readFile, { omit: [r.text, r.brief ?? ''] });
        const withAns = await this.write(this.messages(withCard, c));
        const bareAns = withAns ? await this.write(this.messages(bareCard, c)) : null;
        if (!withAns || !bareAns) {
          sum.unanswered += 1;
          put.run(runId, r.id, c.taskId, 'unanswered', null, null, 'движок не ответил', withAns?.model ?? '', truncate(withAns?.text ?? '', 4000), '', nowIso(this.ctx.clock));
          continue;
        }
        const w = issuesIn(withAns.text, c, withCard);
        const b = issuesIn(bareAns.text, c, bareCard);
        let verdict = verdictOf(w.count, b.count);
        const own = c.taskId === r.task_id ? `случай задачи #${c.taskId}` : `случай: запуск #${c.taskId} (исходный не сохранился)`;
        let note = `${own}; с правилом ${w.count ? w.note : 'чисто'}, без него ${b.count ? b.note : 'чисто'}`;
        // the regression set: a rule on trial that holds on its own case is replayed on the agent's other cases; a mistake
        // there with the rule and none without it means the rule breaks something else (22.12)
        if (verdict !== 'broken' && r.status === 'trial') {
          const checked: number[] = [];
          for (const o of otherCases(this.db, r.agent_id, c.taskId, REGRESSION_CASES)) {
            const ow = await this.write(this.messages(withCard, o));
            const ob = ow ? await this.write(this.messages(bareCard, o)) : null;
            if (!ow || !ob) continue;
            const wi = issuesIn(ow.text, o, withCard);
            const bi = issuesIn(ob.text, o, bareCard);
            checked.push(o.taskId);
            if (wi.count > bi.count) {
              verdict = 'broken';
              note += `; ломает другой случай #${o.taskId}: с правилом ${wi.note}, без него ${bi.count ? bi.note : 'чисто'}`;
              w.note = `на другом случае #${o.taskId}: ${wi.note}`;
              break;
            }
          }
          if (verdict !== 'broken' && checked.length) note += `; другие случаи (${checked.map((t) => `#${t}`).join(', ')}) не сломаны`;
        }
        sum[verdict] += 1;
        put.run(runId, r.id, c.taskId, verdict, w.count, b.count, note, withAns.model, truncate(withAns.text, 4000), truncate(bareAns.text, 4000), nowIso(this.ctx.clock));
        if (verdict === 'broken')
          this.db
            .prepare('INSERT INTO habitat_log (at, kind, text, agent_id, ref) VALUES (?, ?, ?, ?, ?)')
            .run(nowIso(this.ctx.clock), 'doubt', `тест правила не пройден: «${truncate(r.text, 110)}» — ${w.note}. Пока тест не пройдёт, страж его не закрепит`, r.agent_id, `rule:${r.id}`);
      }
      const answered = sum.holds + sum.quiet + sum.broken;
      const after = this.lastModel();
      if (moved && answered && after !== before)
        this.db
          .prepare("INSERT INTO habitat_log (at, kind, text, agent_id, ref) VALUES (?, 'doubt', ?, NULL, ?)")
          .run(nowIso(this.ctx.clock), `модель сменилась (${before} → ${after}): тесты правил прогнаны заново, не дожидаясь недели — держатся ${sum.holds}, не держат ${sum.broken}`, `rule-tests:${runId}`);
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
