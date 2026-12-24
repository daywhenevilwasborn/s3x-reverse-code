import type { AppContext } from '@main/core/context';
import { nowIso } from '@main/core/clock';
import type { ChatMessage } from '@main/system/provider';
import { DeskError } from '@shared/ipc';
import { pluralRu, truncate } from '@shared/text';
import { type AgentsService, DEPARTMENT_INFO, modelFree, outcomeOf, supersededLesson } from '@modules/agents/api';
import { lastTestOf, testViewOf } from './rule-tests';
import {
  KEYS,
  MODE_TITLE,
  type ExamScore,
  type ExamSummary,
  type HabitatMode,
  type HabitatRule,
  type KeyId,
  type KeyWordView,
} from './contract';
import {
  autonomy,
  cutForKey,
  lessonMessages,
  pairOf,
  parseKeyWord,
  thirdKeyMessages,
  rulesContradict,
  lessonLikeness,
  type KeyWord,
  type LessonCase,
  type Pair,
} from './keys';
import { TRIAL_RUNS, GUARD_DROP, GUARD_BAD, MAX_TRIES, EXAM_SET, REPEAT_LIKENESS, REWRITE_AFTER, DAY } from './numbers';
import { pct, type RuleRow, type ReviewRow, type LessonRow } from './records';
import { HabitatExam } from './exam';
import { HabitatNight } from './night';
import { HabitatScreen } from './screen-state';

/**
 * The learning loop of S3X://SYSTEM, run and checked by the system itself rather than by the owner:
 *   a run goes wrong → the reflector drafts a lesson (agents/run/runner.ts, as before) → the two keys judge it blind →
 *   both «да»: the lesson goes on trial in the agent's brief; both «нет»: it is let go; split: it waits for the owner →
 *   a guard watches the agent's next runs and keeps the rule or rolls it back → the night's sleep merges near copies.
 * The keys decide alone only after an exam on real past decisions (keys.ts autonomy); until then they only sort and
 * the owner decides on the Altar as before. Nothing here sends anything outside: it changes only what the agents
 * read in their own brief, and every step can be undone from the screen.
 */
/** What the habitat needs from the app; its parts (the exam, the night, the screen) share it. */
export type HabitatServiceDeps = Pick<AppContext, 'db' | 'clock' | 'events' | 'log' | 'settings'>;

/** One model call for one key; null when no engine answered. */
export type Ask = (key: KeyId, messages: ChatMessage[]) => Promise<{ text: string; model: string } | null>;

export class HabitatService {
  /** The keys' exam and the living exam of the letter sort. */
  readonly exam: HabitatExam;
  /** The night's sleep: the guard's count, near copies merged, the stream trimmed; and the weekly «что выучено». */
  readonly night: HabitatNight;
  /** What the habitat screen shows, read in one go. */
  readonly screen: HabitatScreen;

  private reviewing = false;
  /** splits whose late third key was asked, by when: a failing third engine is not asked every pass */
  private readonly tiebreakTried = new Map<number, number>();

  constructor(
    private readonly deps: HabitatServiceDeps,
    private readonly agents: AgentsService,
    private readonly ask: Ask,
    /** the third key on an engine of a third family; null when only two families answer */
    private readonly third: ((messages: ChatMessage[]) => Promise<{ text: string; model: string } | null>) | null = null,
  ) {
    this.exam = new HabitatExam(this, deps, ask);
    this.night = new HabitatNight(this, deps);
    this.screen = new HabitatScreen(this, deps, agents);
  }

  private get db() {
    return this.deps.db;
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

  meta(key: string): string | null {
    return (this.db.prepare('SELECT value FROM habitat_meta WHERE key = ?').get(key) as { value: string } | undefined)?.value ?? null;
  }

  setMeta(key: string, value: string): void {
    this.db.prepare('INSERT INTO habitat_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
  }

  mode(): HabitatMode {
    const m = this.meta('mode');
    return m === 'sort' || m === 'off' ? m : 'auto';
  }

  setMode(mode: HabitatMode): HabitatMode {
    if (mode === this.mode()) return mode;
    this.setMeta('mode', mode);
    this.log('mode', `режим среды: ${MODE_TITLE[mode]}`);
    this.changed();
    // a pair that waited for the right to decide may decide now
    if (mode === 'auto') this.actOnPairs();
    return mode;
  }

  log(kind: string, text: string, agentId: number | null = null, ref = ''): void {
    this.db.prepare('INSERT INTO habitat_log (at, kind, text, agent_id, ref) VALUES (?, ?, ?, ?, ?)').run(this.now(), kind, truncate(text, 400), agentId, ref);
  }

  /** An exam left «running» by a closed app is over: nobody is answering it any more. */
  recover(): void {
    this.db.prepare("UPDATE habitat_exam_runs SET status = 'failed', finished_at = ? WHERE status = 'running'").run(this.now());
  }

  // ---- the agent's record ----

  /** The agent's model runs created after `from` (and up to `to`), judged the way the dispatcher judges them. */
  private runsOf(agentId: number, from: string, to?: string): { runs: number; useful: number; bad: number } {
    const rows = this.db
      .prepare(
        `SELECT t.status, substr(t.result, 1, 2000) AS result,
           (SELECT COUNT(*) FROM agent_feedback f WHERE f.task_id = t.id AND f.verdict = 'bad') AS bad
         FROM agent_tasks t
         WHERE t.agent_id = ? AND t.engine_slot IS NOT NULL AND t.status IN ('done', 'waiting', 'failed') AND t.created_at > ?${to ? ' AND t.created_at <= ?' : ''}`,
      )
      .all(...(to ? [agentId, from, to] : [agentId, from])) as { status: string; result: string; bad: number }[];
    let useful = 0;
    let bad = 0;
    for (const r of rows) {
      if (outcomeOf(r.status, r.result) === 'useful') useful += 1;
      if (r.bad > 0) bad += 1;
    }
    return { runs: rows.length, useful, bad };
  }

  // ---- the keys on lessons ----

  words(proposalId: number): KeyWordView[] {
    return (this.db.prepare("SELECT item_id, key, verdict, p, reason, model, at FROM habitat_reviews WHERE item = 'lesson' AND item_id = ? ORDER BY key DESC").all(proposalId) as ReviewRow[]).map(
      (r) => ({ key: r.key, verdict: r.verdict, p: r.p, reason: r.reason, model: r.model, at: r.at }),
    );
  }

  /** What one key needs to judge a lesson: the agent, what it already knows, the run's steps and result, the lesson. */
  private lessonCase(p: { id: number; agent_id: number; brief: string; why: string; task_id: number | null }): LessonCase {
    const a = this.db.prepare('SELECT slug, name, department, role FROM agents WHERE id = ?').get(p.agent_id) as { slug: string; name: string; department: string; role: string } | undefined;
    // the corrections as the agent's own brief shows them: a part the owner cancelled later says so (both keys
    // turned a lesson down for «contradicting» the portfolio link rule, cancelled on)
    const own = (this.db.prepare("SELECT note FROM agent_feedback WHERE agent_id = ? AND verdict = 'bad' ORDER BY id DESC LIMIT 12").all(p.agent_id) as { note: string }[]).map((r) =>
      supersededLesson(a?.slug ?? '', r.note),
    );
    const learned = (this.db.prepare("SELECT text FROM habitat_rules WHERE agent_id = ? AND status IN ('trial', 'proven') ORDER BY id DESC LIMIT 10").all(p.agent_id) as { text: string }[]).map((r) => r.text);
    // three lessons on one theme waited for the same agent: each key saw only its own and said yes to all
    const pending = (this.db.prepare("SELECT brief FROM agent_proposals WHERE agent_id = ? AND kind = 'lesson' AND status = 'proposed' AND id <> ? ORDER BY id LIMIT 6").all(p.agent_id, p.id) as { brief: string }[]).map(
      (r) => r.brief,
    );
    let task: LessonCase['task'] = null;
    if (p.task_id !== null) {
      const t = this.db.prepare('SELECT title, substr(result, 1, 4000) AS result FROM agent_tasks WHERE id = ?').get(p.task_id) as { title: string; result: string } | undefined;
      if (t) {
        const steps = (this.db.prepare('SELECT kind, text FROM agent_events WHERE task_id = ? ORDER BY id DESC LIMIT 14').all(p.task_id) as { kind: string; text: string }[])
          .reverse()
          .map((e) => `[${e.kind}] ${truncate(e.text.replace(/\s+/g, ' '), 200)}`)
          .join('\n');
        task = { title: t.title, steps, result: cutForKey(t.result, 2000) };
      }
    }
    // the owner's word where it went against the keys: the keys learn his standard from it
    const misses = (
      this.db
        .prepare(
          `SELECT p.brief, l.owner_verdict FROM habitat_lessons l JOIN agent_proposals p ON p.id = l.proposal_id
           WHERE l.agreed = 0 ORDER BY l.owner_at DESC LIMIT 6`,
        )
        .all() as { brief: string; owner_verdict: string }[]
    ).map((m) => `«${truncate(m.brief, 160)}» — Lelouch ${m.owner_verdict === 'approved' ? 'принял' : 'отклонил'}`);
    return {
      agent: { name: a?.name ?? `агент #${p.agent_id}`, department: DEPARTMENT_INFO[a?.department as keyof typeof DEPARTMENT_INFO]?.title ?? a?.department ?? '', role: a?.role ?? '' },
      rules: [...own, ...learned],
      pending,
      task,
      why: p.why,
      lesson: p.brief,
      misses,
    };
  }

  /** The latest finished run on the current set of questions: a run on older questions decides nothing any more. */
  latestDone(): { pair: ExamScore; keys: Record<KeyId, ExamScore> } | null {
    const row = this.db.prepare("SELECT summary FROM habitat_exam_runs WHERE status = 'done' AND set_no = ? ORDER BY id DESC LIMIT 1").get(EXAM_SET) as { summary: string } | undefined;
    if (!row?.summary) return null;
    try {
      return JSON.parse(row.summary) as ExamSummary;
    } catch {
      return null;
    }
  }

  overrides14(): number {
    return (this.db.prepare('SELECT COUNT(*) AS n FROM habitat_lessons WHERE agreed = 0 AND owner_at >= ?').get(this.ago(14)) as { n: number }).n;
  }

  autonomy(): { on: boolean; why: string } {
    return autonomy(this.latestDone(), this.overrides14());
  }

  /** Lessons waiting on the Altar that the keys have not both judged yet: up to `limit` per call, one call at a time. */
  async reviewPending(limit = 2): Promise<number> {
    if (this.reviewing || this.mode() === 'off') return 0;
    this.reviewing = true;
    try {
      const rows = this.db
        .prepare(
          `SELECT p.id, p.agent_id, p.brief, p.why, p.task_id FROM agent_proposals p LEFT JOIN habitat_lessons l ON l.proposal_id = p.id
           WHERE p.kind = 'lesson' AND p.status = 'proposed' AND (l.proposal_id IS NULL OR (l.pair = '' AND l.tries < ?))
           ORDER BY p.id LIMIT ?`,
        )
        .all(MAX_TRIES, limit) as { id: number; agent_id: number; brief: string; why: string; task_id: number | null }[];
      for (const r of rows) await this.reviewOne(r);
      return rows.length + (await this.lateTiebreak());
    } finally {
      this.reviewing = false;
    }
  }

  private async reviewOne(r: { id: number; agent_id: number; brief: string; why: string; task_id: number | null }): Promise<void> {
    const seen = this.db.prepare('SELECT replaces FROM habitat_lessons WHERE proposal_id = ?').get(r.id) as { replaces: number | null } | undefined;
    if (!seen && this.repeated(r)) {
      this.changed();
      return;
    }
    const replaces = (this.db.prepare('SELECT replaces FROM habitat_lessons WHERE proposal_id = ?').get(r.id) as { replaces: number | null } | undefined)?.replaces ?? null;
    if (replaces !== null) {
      const old = this.db.prepare('SELECT text, repeats FROM habitat_rules WHERE id = ?').get(replaces) as { text: string; repeats: number } | undefined;
      if (old) r = { ...r, why: `${r.why}\nПрежнее правило «${truncate(old.text, 160)}» не сработало: агент повторил ошибку ${old.repeats} ${pluralRu(old.repeats, 'раз', 'раза', 'раз')} при нём. Этот урок заменит его — суди, сказано ли иначе и лучше.` };
    }
    const c = this.lessonCase(r);
    const got: Partial<Record<KeyId, KeyWord>> = {};
    for (const w of this.words(r.id)) got[w.key] = { verdict: w.verdict, p: w.p, reason: w.reason };
    // the keys answer one after the other and alone: neither prompt carries the other's word
    for (const key of KEYS) {
      if (got[key]) continue;
      const answer = await this.ask(key, lessonMessages(key, c)).catch((error: unknown) => {
        this.deps.log.warn(`habitat: ${key} key failed`, error);
        return null;
      });
      const word = answer ? parseKeyWord(answer.text) : null;
      if (!word || !answer) continue;
      this.db
        .prepare("INSERT OR IGNORE INTO habitat_reviews (item, item_id, key, verdict, p, reason, model, at) VALUES ('lesson', ?, ?, ?, ?, ?, ?, ?)")
        .run(r.id, key, word.verdict, word.p, word.reason, truncate(answer.model, 80), this.now());
      got[key] = word;
    }
    const pair = pairOf(got.llivel ?? null, got.eye ?? null);
    const prev = this.db.prepare('SELECT tries FROM habitat_lessons WHERE proposal_id = ?').get(r.id) as { tries: number } | undefined;
    const tries = (prev?.tries ?? 0) + 1;
    // one key kept silent three times: the pair has no word, the lesson waits for the owner as a split
    const final: Pair | '' = pair ?? (tries >= MAX_TRIES ? 'split' : '');
    const now = this.now();
    this.db
      .prepare(
        `INSERT INTO habitat_lessons (proposal_id, agent_id, pair, tries, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(proposal_id) DO UPDATE SET pair = excluded.pair, tries = excluded.tries, updated_at = excluded.updated_at`,
      )
      .run(r.id, r.agent_id, final, tries, now, now);
    const lesson = truncate(r.brief, 120);
    if (final === 'accept') this.log('keys', `оба ключа за урок «${lesson}»`, r.agent_id, `lesson:${r.id}`);
    else if (final === 'reject') this.log('keys', `оба ключа против урока «${lesson}»`, r.agent_id, `lesson:${r.id}`);
    else if (final === 'split') this.log('split', pair ? `ключи разошлись на уроке «${lesson}»: решаешь ты (Алтарь)` : `один ключ молчит на уроке «${lesson}»: решаешь ты (Алтарь)`, r.agent_id, `lesson:${r.id}`);
    this.changed();
    if (final === 'split' && pair) await this.tiebreak(r.id, c);
    if (final) this.actOnPair(r.id);
  }

  /**
   * A split that never got its third key: split before the mechanic existed (#37, #38 waited from 14.12), or the third
   * engine failed that time. One a pass gets it now; a failing one is not asked again for six hours.
   */
  private async lateTiebreak(): Promise<number> {
    if (!this.third || !this.deps.settings.get().reverse.mechanics.thirdKey) return 0;
    const t = Date.parse(this.now());
    const cutoff = t - 6 * 3_600_000;
    const rows = this.db
      .prepare(
        `SELECT p.id, p.agent_id, p.brief, p.why, p.task_id FROM habitat_lessons l JOIN agent_proposals p ON p.id = l.proposal_id
         WHERE l.pair = 'split' AND l.decided_by = '' AND p.status = 'proposed'
           AND NOT EXISTS (SELECT 1 FROM habitat_tiebreaks t WHERE t.proposal_id = l.proposal_id)
           AND (SELECT COUNT(DISTINCT r.key) FROM habitat_reviews r WHERE r.item = 'lesson' AND r.item_id = p.id) >= 2
         ORDER BY p.id`,
      )
      .all() as { id: number; agent_id: number; brief: string; why: string; task_id: number | null }[];
    const r = rows.find((x) => (this.tiebreakTried.get(x.id) ?? 0) < cutoff);
    if (!r) return 0;
    this.tiebreakTried.set(r.id, t);
    await this.tiebreak(r.id, this.lessonCase(r));
    this.actOnPair(r.id);
    return 1;
  }

  /**
   * The two keys split: a third key on an engine of a third family (the mechanic «Третий ключ») gives its word once.
   * The lesson is then decided two against one — on trial, where the guard can still roll it back — and only when the
   * keys may decide at all; without a third engine it waits for the owner as before.
   */
  private async tiebreak(proposalId: number, c: LessonCase): Promise<void> {
    if (!this.third || !this.deps.settings.get().reverse.mechanics.thirdKey) return;
    if (this.db.prepare('SELECT 1 FROM habitat_tiebreaks WHERE proposal_id = ?').get(proposalId)) return;
    const words = this.words(proposalId).map((w) => ({ verdict: w.verdict, reason: w.reason }));
    const answer = await this.third(thirdKeyMessages(c, words)).catch((error: unknown) => {
      this.deps.log.warn('habitat: the third key failed', error);
      return null;
    });
    const word = answer ? parseKeyWord(answer.text) : null;
    if (!word || !answer) return;
    this.db
      .prepare('INSERT OR IGNORE INTO habitat_tiebreaks (proposal_id, verdict, p, reason, model, at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(proposalId, word.verdict, word.p, word.reason, truncate(answer.model, 80), this.now());
    this.log('keys', `третий ключ (${truncate(answer.model, 40)}) на споре: ${word.verdict === 'accept' ? 'за' : 'против'} — ${truncate(word.reason, 160)}`, null, `lesson:${proposalId}`);
  }

  /** The side of a lesson: the pair's when it agreed, the third key's on a split, else none. */
  private sideOf(l: LessonRow): 'accept' | 'reject' | null {
    if (l.pair === 'accept' || l.pair === 'reject') return l.pair;
    if (l.pair !== 'split') return null;
    const t = this.db.prepare('SELECT verdict FROM habitat_tiebreaks WHERE proposal_id = ?').get(l.proposal_id) as { verdict: 'accept' | 'reject' } | undefined;
    return t?.verdict ?? null;
  }

  /** Every lesson the pair agreed on that still waits: decided now if the keys may decide. */
  actOnPairs(): number {
    const ids = (this.db.prepare("SELECT l.proposal_id AS id FROM habitat_lessons l JOIN agent_proposals p ON p.id = l.proposal_id WHERE l.decided_by = '' AND (l.pair IN ('accept', 'reject') OR (l.pair = 'split' AND EXISTS (SELECT 1 FROM habitat_tiebreaks t WHERE t.proposal_id = l.proposal_id))) AND p.status = 'proposed'").all() as { id: number }[]).map((r) => r.id);
    let n = 0;
    for (const id of ids) if (this.actOnPair(id)) n += 1;
    return n;
  }

  private actOnPair(proposalId: number): boolean {
    if (this.mode() !== 'auto') return false;
    const l = this.db.prepare('SELECT * FROM habitat_lessons WHERE proposal_id = ?').get(proposalId) as LessonRow | undefined;
    const side = l ? this.sideOf(l) : null;
    if (!l || l.decided_by || !side) return false;
    if (!this.autonomy().on) return false;
    const p = this.db.prepare("SELECT agent_id, brief, why FROM agent_proposals WHERE id = ? AND status = 'proposed'").get(proposalId) as { agent_id: number; brief: string; why: string } | undefined;
    if (!p) return false;
    const yes = side === 'accept';
    const replaced = l.replaces !== null ? (this.db.prepare('SELECT source FROM habitat_rules WHERE id = ?').get(l.replaces) as { source: string } | undefined) : undefined;
    // the owner's own rule is replaced only by his word: the lesson waits for him on the Altar
    if (yes && replaced?.source === 'owner') return false;
    if (!this.agents.ownerDesk.decideByKeys(proposalId, yes)) return false;
    this.db.prepare("UPDATE habitat_lessons SET decided_by = 'keys', updated_at = ? WHERE proposal_id = ?").run(this.now(), proposalId);
    if (yes) {
      const rule = this.createRule(p.agent_id, proposalId, p.brief, p.why, 'keys');
      if (l.replaces !== null) this.retire(l.replaces, rule);
      this.log('trial', `урок «${truncate(p.brief, 120)}» на пробе: ${TRIAL_RUNS} задач агента покажут, помогает ли`, p.agent_id, `rule:${rule}`);
    } else this.log('dismiss', `урок «${truncate(p.brief, 120)}» отпущен ключами (вернуть можно в «Среде»)`, p.agent_id, `lesson:${proposalId}`);
    this.changed();
    return true;
  }

  /** The owner decided a lesson the keys had looked at (on the Altar): did he say what the pair said. */
  track(): number {
    const rows = this.db
      .prepare(
        `SELECT l.proposal_id AS id, l.pair, l.agent_id, p.status, p.brief FROM habitat_lessons l JOIN agent_proposals p ON p.id = l.proposal_id
         WHERE l.decided_by = '' AND p.status IN ('approved', 'dismissed')`,
      )
      .all() as { id: number; pair: '' | Pair; agent_id: number; status: 'approved' | 'dismissed'; brief: string }[];
    for (const r of rows) {
      const agreed = r.pair === 'accept' || r.pair === 'reject' ? Number((r.pair === 'accept') === (r.status === 'approved')) : null;
      this.db.prepare("UPDATE habitat_lessons SET decided_by = 'owner', owner_verdict = ?, agreed = ?, owner_at = ?, updated_at = ? WHERE proposal_id = ?").run(r.status, agreed, this.now(), this.now(), r.id);
      const tail = agreed === 1 ? ' — как и ключи' : agreed === 0 ? ' — ключи думали иначе (это запомнится им)' : '';
      this.log('owner', `ты ${r.status === 'approved' ? 'принял' : 'отклонил'} урок «${truncate(r.brief, 110)}»${tail}`, r.agent_id, `lesson:${r.id}`);
    }
    const added = this.ownerRules();
    if (rows.length || added) this.changed();
    return rows.length;
  }

  /**
   * The lessons the owner approved go on trial too: until now only the keys' rules were measured, and the three
   * rules he approved sat in the briefs with nobody knowing whether they help. The trial counts from his «да»
   * (the correction's own time), against the 14 days before it. His rule is never taken out by the guard: it is marked
   * «под вопросом» for him to decide (ruleAct). A lesson that replaces a rule (two repeats) retires the old one.
   */
  ownerRules(): number {
    const rows = this.db
      .prepare(
        `SELECT p.id, p.agent_id, p.brief, p.why, (SELECT MIN(f.created_at) FROM agent_feedback f WHERE f.agent_id = p.agent_id AND f.note = p.brief) AS at,
           (SELECT replaces FROM habitat_lessons l WHERE l.proposal_id = p.id) AS replaces
         FROM agent_proposals p WHERE p.kind = 'lesson' AND p.status = 'approved' AND NOT EXISTS (SELECT 1 FROM habitat_rules r WHERE r.proposal_id = p.id)`,
      )
      .all() as { id: number; agent_id: number; brief: string; why: string; at: string | null; replaces: number | null }[];
    for (const p of rows) {
      const rule = this.createRule(p.agent_id, p.id, p.brief, p.why, 'owner', p.at ?? undefined);
      if (p.replaces !== null) this.retire(p.replaces, rule);
      this.log('trial', `урок, который ты принял, на пробе: «${truncate(p.brief, 110)}» — ${TRIAL_RUNS} задач агента покажут, помогает ли (снять его может только твоё слово)`, p.agent_id, `rule:${rule}`);
    }
    return rows.length;
  }

  /** The rule a new one replaced: out of the briefs, with the reason. */
  private retire(oldId: number, newId: number): void {
    const old = this.db.prepare('SELECT agent_id, text, repeats, source, proposal_id FROM habitat_rules WHERE id = ?').get(oldId) as { agent_id: number; text: string; repeats: number; source: string; proposal_id: number | null } | undefined;
    if (!old) return;
    const now = this.now();
    const note = `заменено правилом #${newId}: прежнее не сработало (ошибка повторилась ${old.repeats} ${pluralRu(old.repeats, 'раз', 'раза', 'раз')} при нём)`;
    this.db.prepare("UPDATE habitat_rules SET status = 'merged', decided_at = ?, decided_by = 'repeat', note = ?, updated_at = ? WHERE id = ? AND status IN ('trial', 'proven')").run(now, note, now, oldId);
    this.dropCorrection(old.agent_id, old.proposal_id);
    this.log('merge', `правило «${truncate(old.text, 110)}» ${note}`, old.agent_id, `rule:${oldId}`);
  }

  /** The owner's correction behind a rule leaves the agent's brief with it (a veto, a replacement). */
  private dropCorrection(agentId: number, proposalId: number | null): void {
    if (proposalId === null) return;
    this.db.prepare("DELETE FROM agent_feedback WHERE agent_id = ? AND verdict = 'bad' AND note = (SELECT brief FROM agent_proposals WHERE id = ?)").run(agentId, proposalId);
  }

  /**
   * A new lesson that repeats an active rule of its agent: the mistake came again under the rule. The first
   * repeat closes the lesson and counts against the rule (no key is asked: they would only say «already a rule»);
   * at REWRITE_AFTER the rule did not work and the new lesson goes to the keys as its replacement.
   * Returns true when the lesson was closed as a repeat.
   */
  private repeated(r: { id: number; agent_id: number; brief: string }): boolean {
    const rules = this.db.prepare("SELECT id, text, repeats, source FROM habitat_rules WHERE agent_id = ? AND status IN ('trial', 'proven')").all(r.agent_id) as { id: number; text: string; repeats: number; source: string }[];
    let best: { id: number; text: string; repeats: number; source: string } | null = null;
    let score = 0;
    for (const rule of rules) {
      // a lesson that forbids what the rule asks is not its repeat: it is the opposite, for the keys to judge
      if (rulesContradict(rule.text, r.brief)) continue;
      const like = lessonLikeness(rule.text, r.brief);
      if (like >= REPEAT_LIKENESS && like > score) {
        best = rule;
        score = like;
      }
    }
    if (!best) return false;
    const n = best.repeats + 1;
    const now = this.now();
    this.db.prepare('UPDATE habitat_rules SET repeats = ?, repeat_at = ?, updated_at = ? WHERE id = ?').run(n, now, now, best.id);
    if (n < REWRITE_AFTER) {
      this.agents.ownerDesk.decideByKeys(r.id, false);
      this.db
        .prepare(
          `INSERT INTO habitat_lessons (proposal_id, agent_id, pair, tries, decided_by, repeat_of, created_at, updated_at) VALUES (?, ?, '', 0, 'keys', ?, ?, ?)
           ON CONFLICT(proposal_id) DO UPDATE SET decided_by = 'keys', repeat_of = excluded.repeat_of, updated_at = excluded.updated_at`,
        )
        .run(r.id, r.agent_id, best.id, now, now);
      this.log('repeat', `агент повторил ошибку, хотя правило «${truncate(best.text, 100)}» действует: урок закрыт как повтор, правилу минус (${n} из ${REWRITE_AFTER})`, r.agent_id, `rule:${best.id}`);
      return true;
    }
    this.db
      .prepare(
        `INSERT INTO habitat_lessons (proposal_id, agent_id, pair, tries, replaces, created_at, updated_at) VALUES (?, ?, '', 0, ?, ?, ?)
         ON CONFLICT(proposal_id) DO UPDATE SET replaces = excluded.replaces, updated_at = excluded.updated_at`,
      )
      .run(r.id, r.agent_id, best.id, now, now);
    this.log('repeat', `правило «${truncate(best.text, 100)}» не сработало: ошибка повторилась ${n} ${pluralRu(n, 'раз', 'раза', 'раз')} при нём — новый урок идёт ключам как замена${best.source === 'owner' ? ' (правило твоё: заменить решаешь ты)' : ''}`, r.agent_id, `rule:${best.id}`);
    return false;
  }

  // ---- rules on trial ----

  private createRule(agentId: number, proposalId: number | null, text: string, why: string, source: 'keys' | 'owner', from?: string): number {
    const now = from ?? this.now();
    const base = this.runsOf(agentId, new Date(Date.parse(now) - 14 * 86_400_000).toISOString(), now);
    return Number(
      this.db
        .prepare(
          `INSERT INTO habitat_rules (agent_id, proposal_id, text, why, status, source, trial_from, base_runs, base_useful, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'trial', ?, ?, ?, ?, ?, ?)`,
        )
        .run(agentId, proposalId, truncate(text.replace(/\s+/g, ' ').trim(), 240), truncate(why, 400), source, now, base.runs, base.useful, this.now(), this.now()).lastInsertRowid,
    );
  }

  /** The guard: counts the runs after each rule; a trial with enough runs is kept or rolled back. */
  evaluateTrials(): { proven: number; rolled: number } {
    const rules = this.db.prepare("SELECT * FROM habitat_rules WHERE status IN ('trial', 'proven')").all() as RuleRow[];
    let proven = 0;
    let rolled = 0;
    for (const r of rules) {
      // an agent whose work code does with no model never reads the rule: it can neither help nor be tested
      if (modelFree(this.db, r.agent_id) && r.decided_by !== 'guard') {
        const note = 'агент работает без языковой модели: правило в его карточке никто не читает, урок — изменение кода (квест для терминала)';
        if (r.source === 'owner') {
          this.db.prepare("UPDATE habitat_rules SET decided_by = 'guard', note = ?, updated_at = ? WHERE id = ?").run(`под вопросом: ${note} — снять или оставить решаешь ты`, this.now(), r.id);
          this.log('doubt', `твоё правило «${truncate(r.text, 110)}» под вопросом: ${note}. Решение — в «Среде»`, r.agent_id, `rule:${r.id}`);
        } else {
          this.db.prepare("UPDATE habitat_rules SET status = 'rolled', decided_at = ?, decided_by = 'guard', note = ?, updated_at = ? WHERE id = ?").run(this.now(), note, this.now(), r.id);
          this.log('rolled', `страж снял правило «${truncate(r.text, 110)}»: ${note}`, r.agent_id, `rule:${r.id}`);
        }
        rolled += 1;
        continue;
      }
      const s = this.runsOf(r.agent_id, r.trial_from);
      if (s.runs !== r.runs || s.useful !== r.useful || s.bad !== r.bad) this.db.prepare('UPDATE habitat_rules SET runs = ?, useful = ?, bad = ?, updated_at = ? WHERE id = ?').run(s.runs, s.useful, s.bad, this.now(), r.id);
      // a rule the guard already put to the owner waits for him (his own rules are never taken out by the guard)
      if (r.status !== 'trial' || r.decided_by === 'guard') continue;
      const test = lastTestOf(this.db, r.id);
      if (s.runs < TRIAL_RUNS) {
        // an agent that works once a week needs over a month for its trial runs and the rule was put aside at 30 days
        // unproven. Its replays are the proof instead: the mistake comes back without the rule and not with it
        if (test?.verdict !== 'holds' || s.runs < 1 || s.bad > 0) continue;
        const note = `доказано повторами своего случая; в работе ${s.runs} ${pluralRu(s.runs, 'задача', 'задачи', 'задач')}, «плохо» нет`;
        this.db.prepare("UPDATE habitat_rules SET status = 'proven', decided_at = ?, decided_by = 'guard', note = ?, updated_at = ? WHERE id = ?").run(this.now(), note, this.now(), r.id);
        this.log('proven', `правило закреплено: «${truncate(r.text, 110)}» (${note})`, r.agent_id, `rule:${r.id}`);
        proven += 1;
        continue;
      }
      const rate = s.useful / s.runs;
      const base = r.base_runs >= 3 ? r.base_useful / r.base_runs : null;
      const worse = base !== null && rate < base - GUARD_DROP;
      if (worse || s.bad >= GUARD_BAD) {
        const note = worse ? `после правила с толком ${pct(rate)} задач, до него было ${pct(base)}` : `ты отметил «плохо» ${s.bad} из ${s.runs} задач на пробе`;
        if (r.source === 'owner') {
          this.db.prepare("UPDATE habitat_rules SET decided_by = 'guard', note = ?, updated_at = ? WHERE id = ?").run(`под вопросом: ${note} — снять или закрепить решаешь ты`, this.now(), r.id);
          this.log('doubt', `твоё правило «${truncate(r.text, 110)}» под вопросом: ${note}. Снять или закрепить — в «Среде»`, r.agent_id, `rule:${r.id}`);
          rolled += 1;
          continue;
        }
        this.db.prepare("UPDATE habitat_rules SET status = 'rolled', decided_at = ?, decided_by = 'guard', note = ?, updated_at = ? WHERE id = ?").run(this.now(), note, this.now(), r.id);
        this.log('rolled', `страж снял правило «${truncate(r.text, 110)}»: ${note}`, r.agent_id, `rule:${r.id}`);
        rolled += 1;
      } else {
        // a rule without a passed test is not made proven (rule-tests.ts): it waits on trial for its weekly test
        if (!test || test.verdict === 'broken') continue;
        const note = `проба: ${s.runs} ${pluralRu(s.runs, 'задача', 'задачи', 'задач')}, с толком ${pct(rate)}${base !== null ? `, до правила ${pct(base)}` : ''}; тест: ${test.verdict === 'holds' ? 'без правила ошибка возвращается' : 'вреда нет, польза пока не доказана'}`;
        this.db.prepare("UPDATE habitat_rules SET status = 'proven', decided_at = ?, decided_by = 'guard', note = ?, updated_at = ? WHERE id = ?").run(this.now(), note, this.now(), r.id);
        this.log('proven', `правило закреплено: «${truncate(r.text, 110)}» (${note})`, r.agent_id, `rule:${r.id}`);
        proven += 1;
      }
    }
    if (proven || rolled) this.changed();
    return { proven, rolled };
  }

  private rule(id: number): HabitatRule {
    const r = this.db.prepare('SELECT r.*, a.name AS agent FROM habitat_rules r JOIN agents a ON a.id = r.agent_id WHERE r.id = ?').get(id) as RuleRow | undefined;
    if (!r) throw new DeskError('NOT_FOUND', 'правило не найдено');
    return this.toRule(r);
  }

  toRule(r: RuleRow): HabitatRule {
    return {
      id: r.id,
      agentId: r.agent_id,
      agent: r.agent,
      proposalId: r.proposal_id,
      text: r.text,
      why: r.why,
      status: r.status,
      source: r.source,
      trialFrom: r.trial_from,
      base: { runs: r.base_runs, useful: r.base_useful },
      runs: r.runs,
      useful: r.useful,
      bad: r.bad,
      decidedAt: r.decided_at,
      decidedBy: r.decided_by,
      note: r.note,
      createdAt: r.created_at,
      repeats: r.repeats ?? 0,
      words: r.proposal_id !== null ? this.words(r.proposal_id) : [],
      test: testViewOf(this.db, r.id),
    };
  }

  /** The owner's hand on a rule: veto takes it out of the brief, pin keeps it for good, retry puts it on trial again. */
  ruleAct(id: number, act: 'veto' | 'pin' | 'retry'): HabitatRule {
    const r = this.rule(id);
    const now = this.now();
    if (act === 'veto') {
      if (r.status === 'vetoed') return r;
      this.db.prepare("UPDATE habitat_rules SET status = 'vetoed', decided_at = ?, decided_by = 'owner', note = 'снято тобой', updated_at = ? WHERE id = ?").run(now, now, id);
      if (r.source === 'owner') this.dropCorrection(r.agentId, r.proposalId);
      // a rule the keys let in and the owner took out: the keys were wrong
      if (r.source === 'keys' && r.proposalId !== null) this.db.prepare("UPDATE habitat_lessons SET owner_verdict = 'dismissed', agreed = 0, owner_at = ?, updated_at = ? WHERE proposal_id = ?").run(now, now, r.proposalId);
      this.log('veto', `ты снял правило «${truncate(r.text, 110)}»${r.source === 'keys' ? ' — ключам это урок' : ''}`, r.agentId, `rule:${id}`);
    } else if (act === 'pin') {
      if (r.status === 'proven' && r.decidedBy === 'owner') return r;
      this.db.prepare("UPDATE habitat_rules SET status = 'proven', decided_at = ?, decided_by = 'owner', note = 'закреплено тобой', updated_at = ? WHERE id = ?").run(now, now, id);
      if (r.source === 'keys' && r.proposalId !== null) this.db.prepare("UPDATE habitat_lessons SET owner_verdict = 'approved', agreed = 1, owner_at = ?, updated_at = ? WHERE proposal_id = ? AND agreed IS NULL").run(now, now, r.proposalId);
      this.log('pin', `ты закрепил правило «${truncate(r.text, 110)}»`, r.agentId, `rule:${id}`);
    } else {
      // a rule under question (the guard put it to the owner) can be tried again from zero
      if ((r.status === 'trial' && r.decidedBy !== 'guard') || r.status === 'proven') return r;
      const base = this.runsOf(r.agentId, this.ago(14), now);
      this.db
        .prepare("UPDATE habitat_rules SET status = 'trial', trial_from = ?, base_runs = ?, base_useful = ?, runs = 0, useful = 0, bad = 0, decided_at = NULL, decided_by = '', note = 'снова на пробе', updated_at = ? WHERE id = ?")
        .run(now, base.runs, base.useful, now, id);
      this.log('trial', `правило снова на пробе: «${truncate(r.text, 110)}»`, r.agentId, `rule:${id}`);
    }
    this.changed();
    this.deps.events.emit({ type: 'data:changed', namespace: 'agents' });
    return this.rule(id);
  }

  /** A lesson the keys let go: the owner wants it after all. It goes on trial, and the keys learn from the miss. */
  lessonRestore(proposalId: number): HabitatRule {
    const p = this.db.prepare("SELECT agent_id, brief, why, status, kind FROM agent_proposals WHERE id = ?").get(proposalId) as { agent_id: number; brief: string; why: string; status: string; kind: string } | undefined;
    if (!p || p.kind !== 'lesson') throw new DeskError('NOT_FOUND', 'урок не найден');
    const existing = this.db.prepare('SELECT id FROM habitat_rules WHERE proposal_id = ?').get(proposalId) as { id: number } | undefined;
    if (existing) return this.ruleAct(existing.id, 'retry');
    if (p.status === 'approved') throw new DeskError('CONFLICT', 'этот урок ты уже принял: он в правилах агента');
    const now = this.now();
    if (p.status === 'proposed') this.agents.ownerDesk.decideByKeys(proposalId, true);
    else this.db.prepare("UPDATE agent_proposals SET status = 'approved' WHERE id = ?").run(proposalId);
    const l = this.db.prepare('SELECT pair, decided_by FROM habitat_lessons WHERE proposal_id = ?').get(proposalId) as { pair: string; decided_by: string } | undefined;
    const overruled = l?.pair === 'reject' ? 0 : l?.pair === 'accept' ? 1 : null;
    this.db
      .prepare(
        `INSERT INTO habitat_lessons (proposal_id, agent_id, pair, tries, decided_by, owner_verdict, agreed, owner_at, created_at, updated_at) VALUES (?, ?, '', 0, 'owner', 'approved', NULL, ?, ?, ?)
         ON CONFLICT(proposal_id) DO UPDATE SET decided_by = CASE WHEN habitat_lessons.decided_by = '' THEN 'owner' ELSE habitat_lessons.decided_by END, owner_verdict = 'approved', agreed = ?, owner_at = excluded.owner_at, updated_at = excluded.updated_at`,
      )
      .run(proposalId, p.agent_id, now, now, now, overruled);
    const id = this.createRule(p.agent_id, proposalId, p.brief, p.why, 'owner');
    this.log('restore', `ты вернул урок «${truncate(p.brief, 110)}»: он на пробе${overruled === 0 ? ' — ключи были против, им это урок' : ''}`, p.agent_id, `rule:${id}`);
    this.changed();
    this.deps.events.emit({ type: 'data:changed', namespace: 'agents' });
    return this.rule(id);
  }
}
