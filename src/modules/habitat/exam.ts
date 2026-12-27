import { nowIso } from '@main/core/clock';
import { hasTable } from '@main/db/util';
import type { ChatMessage } from '@main/system/provider';
import { toDayKey } from '@shared/dates';
import { pluralRu, truncate } from '@shared/text';
import { WRITER_SLUGS } from '@modules/agents/api';
import { ExamForms } from './exam-forms';
import { KEYS, type ExamRun, type ExamScore, type ExamSummary, type KeyId } from './contract';
import { agreement, autonomy, brier, cutForKey, GATE, letterExamMessages, letterFacts, letterFp, letterSortMessages, LETTER_TAKEN_APART, parseP, taskExamMessages, sides, type LetterCase, type Scored } from './keys';
import { EXAM_EVERY_DAYS, EXAM_SET, EXAM_LETTERS, EXAM_TASKS, LETTERS_PER_DAY, DAY } from './numbers';
import { aboveFooter, checksOf, pct, type RunRow, type ExamItemRow } from './records';
import type { Ask, HabitatService, HabitatServiceDeps } from './service';

/**
 * The keys' exam, part of the habitat service: the frozen set of questions from real past decisions, the weekly run
 * where both keys answer blind and its score; and the living exam, the pre-sort of held letters for their reviewer.
 */
export class HabitatExam {
  /** The same lessons in another form, asked after every finished exam. */
  readonly forms: ExamForms;

  constructor(
    private readonly svc: HabitatService,
    private readonly deps: HabitatServiceDeps,
    private readonly ask: Ask,
  ) {
    this.forms = new ExamForms(svc, deps, ask);
  }

  private now(): string {
    return nowIso(this.deps.clock);
  }

  private ago(days: number): string {
    return new Date(this.deps.clock.now().getTime() - days * DAY).toISOString();
  }

  private changed(): void {
    this.deps.events.emit({ type: 'data:changed', namespace: 'habitat' });
  }

  private examining = false;

  private sorting = false;


  /** How many questions the current set has in each domain. */
  examCounts(): { letter: number; task: number } {
    const rows = this.deps.db.prepare('SELECT domain, COUNT(*) AS n FROM habitat_exam_items WHERE set_no = ? GROUP BY domain').all(EXAM_SET) as { domain: 'letter' | 'task'; n: number }[];
    return { letter: rows.find((r) => r.domain === 'letter')?.n ?? 0, task: rows.find((r) => r.domain === 'task')?.n ?? 0 };
  }

  /**
   * The frozen exam: chosen once per set from real decisions, the newest first, half «yes» and half «no» in each domain.
   * A question an older set already had moves into the new set (its answers stay with the old runs).
   */
  ensureExamItems(): { letter: number; task: number } {
    const have = this.examCounts();
    if (have.letter + have.task > 0) return have;
    const now = this.now();
    const put = (domain: 'letter' | 'task', refId: number, truth: 0 | 1): void => {
      const moved = this.deps.db.prepare('UPDATE habitat_exam_items SET set_no = ?, truth = ? WHERE domain = ? AND ref_id = ?').run(EXAM_SET, truth, domain, refId).changes;
      if (!moved) this.deps.db.prepare('INSERT INTO habitat_exam_items (domain, ref_id, truth, created_at, set_no) VALUES (?, ?, ?, ?, ?)').run(domain, refId, truth, now, EXAM_SET);
    };
    if (hasTable(this.deps.db, 'agent_outbox')) {
      // a skipped letter counts only with its reason written (an empty one may be the system's, not a judgement), and
      // not one the code checks had already taken apart: its remark («ЛОЖЬ», «не стоит письма») is the answer itself
      const pick = (status: 'sent' | 'skipped'): number[] =>
        (
          this.deps.db
            .prepare(`SELECT id, issues FROM agent_outbox WHERE status = ? AND length(body) > 80 ${status === 'skipped' ? "AND error <> ''" : ''} ORDER BY id DESC LIMIT ?`)
            .all(status, EXAM_LETTERS * 4) as { id: number; issues: string }[]
        )
          .filter((r) => !LETTER_TAKEN_APART.test(r.issues))
          .slice(0, EXAM_LETTERS)
          .map((r) => r.id);
      for (const id of pick('sent')) put('letter', id, 1);
      for (const id of pick('skipped')) put('letter', id, 0);
    }
    // the owner's marks on single pieces of work: not the letter writers' batches (their letters are asked one by one
    // above, and one mark on a batch covered letters decided both ways), and not a lesson he accepted (that row is a
    // correction the agent carries, not a mark on the work)
    const writers = WRITER_SLUGS.map(() => '?').join(', ');
    const marks = this.deps.db
      .prepare(
        `SELECT f.task_id AS id, f.verdict FROM agent_feedback f JOIN agent_tasks t ON t.id = f.task_id JOIN agents a ON a.id = t.agent_id
         WHERE f.id IN (SELECT MAX(id) FROM agent_feedback WHERE task_id IS NOT NULL GROUP BY task_id) AND length(t.result) > 40
           AND a.slug NOT IN (${writers})
           AND NOT EXISTS (SELECT 1 FROM agent_proposals p WHERE p.kind = 'lesson' AND p.task_id = f.task_id AND p.brief = f.note)
         ORDER BY f.id DESC`,
      )
      .all(...WRITER_SLUGS) as { id: number; verdict: string }[];
    for (const r of marks.filter((m) => m.verdict === 'good').slice(0, EXAM_TASKS)) put('task', r.id, 1);
    for (const r of marks.filter((m) => m.verdict === 'bad').slice(0, EXAM_TASKS)) put('task', r.id, 0);
    const got = this.examCounts();
    if (got.letter + got.task > 0) this.svc.log('exam', `экзамен ключей: новый набор вопросов №${EXAM_SET} — писем ${got.letter}, задач ${got.task}`);
    return got;
  }

  /** A letter as a key sees it: the text above the footer, the code checks' remarks, what the site check found. */
  private letterCase(l: { subject: string; body: string; issues: string; notes: string }): LetterCase {
    return { subject: l.subject, body: aboveFooter(l.body), checks: checksOf(l.issues), facts: letterFacts(l.notes) };
  }

  /** One exam question as the key sees it; null when its row is gone. */
  private examMessages(key: KeyId, item: ExamItemRow): ChatMessage[] | null {
    if (item.domain === 'letter') {
      const sql = hasTable(this.deps.db, 'leads')
        ? "SELECT o.subject, o.body, o.issues, COALESCE(l.notes, '') AS notes FROM agent_outbox o LEFT JOIN leads l ON l.id = o.lead_id WHERE o.id = ?"
        : "SELECT subject, body, issues, '' AS notes FROM agent_outbox WHERE id = ?";
      const l = this.deps.db.prepare(sql).get(item.ref_id) as
        | { subject: string; body: string; issues: string; notes: string }
        | undefined;
      if (!l) return null;
      return letterExamMessages(key, this.letterCase(l));
    }
    const t = this.deps.db.prepare('SELECT t.title, t.brief, substr(t.result, 1, 6000) AS result, a.name, a.role FROM agent_tasks t JOIN agents a ON a.id = t.agent_id WHERE t.id = ?').get(item.ref_id) as
      | { title: string; brief: string; result: string; name: string; role: string }
      | undefined;
    if (!t) return null;
    return taskExamMessages(key, { agent: t.name, role: t.role, title: t.title, brief: t.brief, result: cutForKey(t.result, 3500) });
  }

  examRunning(): boolean {
    return this.examining;
  }

  /** Is the exam due: none finished on the current set, or the last one a week old (and none running)? */
  examDue(): boolean {
    if (this.examining) return false;
    // nothing to examine on (no decided letters, no marks): asked again in half a day, not on every tick
    const empty = this.svc.meta('exam_empty_at');
    if (empty && empty > this.ago(0.5)) {
      const have = this.examCounts();
      if (have.letter + have.task === 0) return false;
    }
    const last = this.deps.db.prepare("SELECT started_at FROM habitat_exam_runs WHERE status = 'done' AND set_no = ? ORDER BY id DESC LIMIT 1").get(EXAM_SET) as { started_at: string } | undefined;
    if (!last) {
      // a run that found no engine waits half a day before the next try
      const failed = this.deps.db.prepare("SELECT started_at FROM habitat_exam_runs WHERE status = 'failed' AND set_no = ? ORDER BY id DESC LIMIT 1").get(EXAM_SET) as { started_at: string } | undefined;
      return !failed || failed.started_at < this.ago(0.5);
    }
    return last.started_at < this.ago(EXAM_EVERY_DAYS);
  }

  /** Both keys answer every exam question blind; the run's score decides whether they may decide alone. */
  async runExam(): Promise<ExamRun | null> {
    if (this.examining) return this.latestRun();
    const counts = this.ensureExamItems();
    if (counts.letter + counts.task === 0) {
      this.svc.setMeta('exam_empty_at', this.now());
      this.svc.log('exam', 'экзамен ключей: не на чем — нет решённых писем и твоих оценок задач');
      this.changed();
      return null;
    }
    this.examining = true;
    const items = this.deps.db.prepare('SELECT id, domain, ref_id, truth FROM habitat_exam_items WHERE set_no = ? ORDER BY domain, id').all(EXAM_SET) as ExamItemRow[];
    const runId = Number(this.deps.db.prepare("INSERT INTO habitat_exam_runs (started_at, status, total, set_no) VALUES (?, 'running', ?, ?)").run(this.now(), items.length * KEYS.length, EXAM_SET).lastInsertRowid);
    this.svc.log('exam', `экзамен ключей начат: ${items.length} ${pluralRu(items.length, 'прошлое решение', 'прошлых решения', 'прошлых решений')}, каждый ключ отвечает вслепую`);
    this.changed();
    let answered = 0;
    try {
      let step = 0;
      for (const item of items) {
        for (const key of KEYS) {
          const messages = this.examMessages(key, item);
          const answer = messages ? await this.ask(key, messages).catch(() => null) : null;
          const parsed = answer ? parseP(answer.text) : null;
          if (parsed) answered += 1;
          this.deps.db
            .prepare('INSERT OR REPLACE INTO habitat_exam_answers (run_id, item_id, key, p, reason, model, at) VALUES (?, ?, ?, ?, ?, ?, ?)')
            .run(runId, item.id, key, parsed?.p ?? null, parsed?.reason ?? '', truncate(answer?.model ?? '', 80), this.now());
          this.deps.db.prepare('UPDATE habitat_exam_runs SET done = done + 1 WHERE id = ?').run(runId);
          step += 1;
          if (step % 4 === 0) this.changed();
        }
      }
      const summary = this.scoreRun(runId);
      // a run cut short by a silent engine (a spent daily limit) is not a week's verdict: it is asked again in half a day
      const enough = Math.min(items.length, GATE.items);
      const status = answered > 0 && summary.pair.n >= enough ? 'done' : 'failed';
      this.deps.db.prepare('UPDATE habitat_exam_runs SET status = ?, finished_at = ?, summary = ? WHERE id = ?').run(status, this.now(), JSON.stringify(summary), runId);
      if (status === 'done') {
        const a = autonomy(summary, this.svc.overrides14());
        this.svc.log('exam', `экзамен ключей: пара угадала ${pct(summary.pair.agree)} из ${summary.pair.n}, Брайер ${summary.pair.brier === null ? '—' : summary.pair.brier.toFixed(2)}; ${a.on ? 'ключам можно решать самим' : `решать самим пока нельзя: ${a.why}`}`);
        this.changed();
        // a side reading: whatever happens to it, the exam above stands
        await this.forms.run(runId).catch((error: unknown) => this.deps.log.warn('habitat: the forms check failed', error));
      } else if (answered > 0)
        this.svc.log('exam', `экзамен ключей не досдан: оба ключа ответили на ${summary.pair.n} ${pluralRu(summary.pair.n, 'вопрос', 'вопроса', 'вопросов')} из ${items.length} (движок замолчал), повтор через полдня`);
      else this.svc.log('exam', 'экзамен ключей сорвался: ни один движок не ответил (повтор через полдня)');
    } catch (error) {
      this.deps.db.prepare("UPDATE habitat_exam_runs SET status = 'failed', finished_at = ? WHERE id = ?").run(this.now(), runId);
      this.deps.log.warn('habitat: the exam failed', error);
      this.svc.log('exam', `экзамен ключей сорвался: ${truncate(error instanceof Error ? error.message : String(error), 160)}`);
    } finally {
      this.examining = false;
      this.changed();
    }
    this.svc.actOnPairs();
    return this.latestRun();
  }

  /** The run's numbers: each key, the pair (both answered: the mean of their probabilities) and each domain. */
  scoreRun(runId: number): ExamSummary {
    const rows = this.deps.db
      .prepare('SELECT a.item_id, a.key, a.p, a.model, i.truth, i.domain FROM habitat_exam_answers a JOIN habitat_exam_items i ON i.id = a.item_id WHERE a.run_id = ? AND a.p IS NOT NULL')
      .all(runId) as { item_id: number; key: KeyId; p: number; model: string; truth: 0 | 1; domain: 'letter' | 'task' }[];
    const score = (list: Scored[]): ExamScore => ({ n: list.length, agree: agreement(list), brier: brier(list), ...sides(list) });
    const byKey = (key: KeyId): Scored[] => rows.filter((r) => r.key === key).map((r) => ({ p: r.p, truth: r.truth }));
    const both = new Map<number, { ps: number[]; truth: 0 | 1; domain: 'letter' | 'task' }>();
    for (const r of rows) {
      const x = both.get(r.item_id) ?? { ps: [], truth: r.truth, domain: r.domain };
      x.ps.push(r.p);
      both.set(r.item_id, x);
    }
    const pairs = [...both.values()].filter((x) => x.ps.length === KEYS.length);
    const pairScored = (domain?: 'letter' | 'task'): Scored[] => pairs.filter((x) => !domain || x.domain === domain).map((x) => ({ p: x.ps.reduce((s, v) => s + v, 0) / x.ps.length, truth: x.truth }));
    const modelOf = (key: KeyId): string => {
      const counts = new Map<string, number>();
      for (const r of rows) if (r.key === key && r.model) counts.set(r.model, (counts.get(r.model) ?? 0) + 1);
      return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '';
    };
    return {
      pair: score(pairScored()),
      keys: { llivel: score(byKey('llivel')), eye: score(byKey('eye')) },
      domains: { letter: score(pairScored('letter')), task: score(pairScored('task')) },
      models: { llivel: modelOf('llivel'), eye: modelOf('eye') },
    };
  }

  toRun(r: RunRow): ExamRun {
    let summary: ExamSummary | null = null;
    try {
      summary = r.summary ? (JSON.parse(r.summary) as ExamSummary) : null;
    } catch {
      summary = null;
    }
    // a run finished before the two sides were counted: its answers are kept, the numbers are read from them again
    // (a run without them, as in the demo data, keeps what it saved)
    if (summary && r.status === 'done' && !summary.pair.yes) {
      const again = this.scoreRun(r.id);
      if (again.pair.n) summary = again;
    }
    return { id: r.id, startedAt: r.started_at, finishedAt: r.finished_at, status: r.status, total: r.total, done: r.done, summary };
  }

  latestRun(): ExamRun | null {
    const r = this.deps.db.prepare('SELECT * FROM habitat_exam_runs ORDER BY id DESC LIMIT 1').get() as RunRow | undefined;
    return r ? this.toRun(r) : null;
  }

  // ---- the letters on the Altar ----

  /**
   * The keys look at letters that wait for their reviewer (a pre-sort of the held letters): each key alone gives the chance the reviewer releases the letter as it is, and the Altar puts
   * the likeliest first. Nothing is released or skipped here; the reviewer still reads and decides. The newest first,
   * at most LETTERS_PER_DAY letters a day; a letter edited after its score is scored again; a letter the code checks
   * already took apart (a false fact, «не стоит письма») is left to its remark.
   */
  async sortLetters(limit = 2): Promise<number> {
    if (this.sorting || this.svc.mode() === 'off' || !hasTable(this.deps.db, 'agent_outbox') || !hasTable(this.deps.db, 'leads')) return 0;
    const day = toDayKey(this.deps.clock.now());
    const used = this.svc.meta('letters_day') === day ? Number(this.svc.meta('letters_used') ?? '0') || 0 : 0;
    const room = Math.min(limit, LETTERS_PER_DAY - used);
    if (room <= 0) return 0;
    this.sorting = true;
    let tried = 0;
    let scored = 0;
    try {
      const rows = this.deps.db
        .prepare("SELECT o.id, o.subject, o.body, o.issues, l.notes, l.name FROM agent_outbox o JOIN leads l ON l.id = o.lead_id WHERE o.status = 'held' ORDER BY o.id DESC LIMIT 300")
        .all() as { id: number; subject: string; body: string; issues: string; notes: string; name: string }[];
      for (const r of rows) {
        if (tried >= room) break;
        // a letter the code checks already took apart is left to its remark: a call would add nothing
        if (LETTER_TAKEN_APART.test(r.issues)) continue;
        const fp = letterFp(r.subject, r.body);
        const have = new Set((this.deps.db.prepare('SELECT key FROM habitat_letter_scores WHERE outbox_id = ? AND fp = ?').all(r.id, fp) as { key: KeyId }[]).map((x) => x.key));
        if (KEYS.every((k) => have.has(k))) continue;
        tried += 1;
        const c = this.letterCase(r);
        let both = true;
        for (const key of KEYS) {
          if (have.has(key)) continue;
          const answer = await this.ask(key, letterSortMessages(key, c)).catch((error: unknown) => {
            this.deps.log.warn(`habitat: ${key} key failed on a letter`, error);
            return null;
          });
          const parsed = answer ? parseP(answer.text) : null;
          if (!parsed || !answer) {
            both = false;
            continue;
          }
          this.deps.db
            .prepare(
              `INSERT INTO habitat_letter_scores (outbox_id, key, p, reason, model, fp, at) VALUES (?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT(outbox_id, key) DO UPDATE SET p = excluded.p, reason = excluded.reason, model = excluded.model, fp = excluded.fp, at = excluded.at`,
            )
            .run(r.id, key, parsed.p, parsed.reason, truncate(answer.model, 80), fp, this.now());
        }
        if (both) scored += 1;
      }
    } finally {
      this.sorting = false;
    }
    if (tried) {
      this.svc.setMeta('letters_day', day);
      this.svc.setMeta('letters_used', String(used + tried));
    }
    if (scored) {
      this.svc.log('letters', `ключи оценили ${scored} ${pluralRu(scored, 'письмо', 'письма', 'писем')} на Алтаре: письма там идут от вероятных к сомнительным, решаешь по-прежнему ты`);
      this.changed();
      this.deps.events.emit({ type: 'data:changed', namespace: 'altar' });
    }
    return scored;
  }

  /**
   * How the pair's order matched what the reviewer then did with the letters (released = sent or queued, skipped):
   * the living exam the sort gives for free.
   */
  letterRecord(): { scored: number; decided: number; agree: number | null } {
    if (!hasTable(this.deps.db, 'agent_outbox')) return { scored: 0, decided: 0, agree: null };
    const rows = this.deps.db
      .prepare(
        `SELECT s.outbox_id AS id, AVG(s.p) AS p, COUNT(*) AS n, o.status FROM habitat_letter_scores s JOIN agent_outbox o ON o.id = s.outbox_id
         GROUP BY s.outbox_id HAVING COUNT(*) = ?`,
      )
      .all(KEYS.length) as { id: number; p: number; n: number; status: string }[];
    const decided = rows.filter((r) => r.status === 'sent' || r.status === 'ready' || r.status === 'skipped');
    const agree = agreement(decided.map((r) => ({ p: r.p, truth: r.status === 'skipped' ? 0 : 1 })));
    return { scored: rows.length, decided: decided.length, agree };
  }
}
