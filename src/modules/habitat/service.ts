import type { AppContext } from '@main/core/context';
import { nowIso } from '@main/core/clock';
import { hasTable } from '@main/db/util';
import type { ChatMessage } from '@main/system/provider';
import { DeskError } from '@shared/ipc';
import { toDayKey, ownerHour } from '@shared/dates';
import { pluralRu, truncate } from '@shared/text';
import { Archive } from '@modules/agents/archive';
import { outcomeOf } from '@modules/agents/dispatch';
import { WRITER_SLUGS } from '@modules/agents/outbox-types';
import { DEPARTMENT_INFO } from '@modules/agents/roster';
import { supersededLesson, type AgentsService } from '@modules/agents/service';
import { lastTestOf } from './rule-tests';
import {
  KEYS,
  KEY_ABOUT,
  KEY_TITLE,
  MODE_TITLE,
  type ExamRun,
  type ExamScore,
  type ExamSummary,
  type HabitatEvent,
  type HabitatKey,
  type HabitatLesson,
  type HabitatLoop,
  type HabitatMode,
  type HabitatRule,
  type HabitatState,
  type HabitatUnit,
  type KeyId,
  type KeyVerdict,
  type KeyWordView,
  type Outcome,
  type RuleStatus,
} from './contract';
import {
  agreement,
  autonomy,
  brier,
  cutForKey,
  GATE,
  lessonMessages,
  letterExamMessages,
  letterFacts,
  letterFp,
  letterSortMessages,
  LETTER_TAKEN_APART,
  pairOf,
  parseKeyWord,
  parseP,
  ruleLikeness,
  rulesContradict,
  lessonLikeness,
  taskExamMessages,
  type KeyWord,
  type LessonCase,
  type LetterCase,
  type Pair,
  type Scored,
} from './keys';

/**
 * The learning loop of S3X://SYSTEM, run by the system itself (11.12, Lelouch: «чтобы автоматически это всё делалось
 * и проверялось тобой или глазом, а не совсем мной»):
 *   a run goes wrong → the reflector drafts a lesson (agents/runner.ts, as before) → the two keys judge it blind →
 *   both «да»: the lesson goes on trial in the agent's brief; both «нет»: it is let go; split: it waits for the owner →
 *   a guard watches the agent's next runs and keeps the rule or rolls it back → the night's sleep merges near copies.
 * The keys decide alone only after an exam on real past decisions (keys.ts autonomy); until then they only sort and
 * the owner decides on the Altar as before. Nothing here sends anything outside: it changes only what the agents
 * read in their own brief, and every step can be undone from the screen.
 */
type Deps = Pick<AppContext, 'db' | 'clock' | 'events' | 'log'>;

/** One model call for one key; null when no engine answered. */
export type Ask = (key: KeyId, messages: ChatMessage[]) => Promise<{ text: string; model: string } | null>;

/** runs of the agent after the rule before the guard judges it */
export const TRIAL_RUNS = 5;
/** the guard rolls a rule back when the agent's share of useful runs fell this much below its share before the rule */
export const GUARD_DROP = 0.2;
/** or when the owner marked this many of the trial runs «плохо» */
export const GUARD_BAD = 2;
/** a trial with too few runs this long is put aside: there is nothing to judge it by */
export const IDLE_DAYS = 30;
/** a lesson whose keys did not both answer is retried this many times, then it waits for the owner */
export const MAX_TRIES = 3;
/** the exam repeats weekly, on the same questions */
export const EXAM_EVERY_DAYS = 7;
/**
 * The exam's set of questions. A new set is chosen once, when the questions themselves change; a run is scored and
 * trusted only against its own set. Set 2 (11.12 evening): letters with what the site check found, more of them, and no
 * letter batches of the writers (one mark covered two or three letters decided both ways: the question had no answer).
 */
export const EXAM_SET = 2;
/** questions per side in a set: released and taken-out letters, good and bad marks on single tasks */
export const EXAM_LETTERS = 12;
export const EXAM_TASKS = 5;
/** letters the keys order on the Altar in a day (two model calls each): a backlog goes slowly, the newest first */
export const LETTERS_PER_DAY = 12;

/** the sleep runs once a day, from this local hour on (at night when the computer is on) */
export const SLEEP_FROM_HOUR = 3;
/** near copies of a rule (shared words over all words) are merged at night */
export const MERGE_LIKENESS = 0.8;
/**
 * A new lesson this alike to an active rule of the same agent repeats it (13.12: lessons #34–36 said what #26/#29/#30
 * said in other words and endings: 0.53–0.86 by stems, while two different rules of one agent stay at 0.4 and below).
 */
export const REPEAT_LIKENESS = 0.5;
/** repeats of the mistake under a rule after which the rule is taken for one that did not work */
export const REWRITE_AFTER = 2;
const LOG_KEEP = 3000;
const DAY = 86_400_000;

/** The part of a letter above the CAN-SPAM footer, which is the same under every letter and tells a key nothing. */
const aboveFooter = (body: string): string => {
  const cut = body.search(/\n[ \t]*(?:\*\*)?Lulu,\s*madetobetouched|\n[^\n]*Przykładowa 1/i);
  return (cut >= 0 ? body.slice(0, cut) : body).trim();
};

/** The code checks' remarks only: a reviewer's own note ([правка Глаза], «снято Лливель») is the answer itself. */
const checksOf = (issues: string): string[] =>
  (issues ? issues.split('\n') : []).map((x) => x.trim()).filter((x) => x && !x.startsWith('[') && !/лливель|глаз|lelouch|снят|отпущ/i.test(x));

const pct = (v: number | null): string => (v === null ? '—' : `${Math.round(v * 100)}\u202f%`);

interface RuleRow {
  id: number;
  agent_id: number;
  agent: string;
  proposal_id: number | null;
  text: string;
  why: string;
  status: RuleStatus;
  source: 'keys' | 'owner';
  trial_from: string;
  base_runs: number;
  base_useful: number;
  runs: number;
  useful: number;
  bad: number;
  decided_at: string | null;
  decided_by: string;
  note: string;
  created_at: string;
  repeats: number;
}

interface ReviewRow {
  item_id: number;
  key: KeyId;
  verdict: 'accept' | 'reject';
  p: number;
  reason: string;
  model: string;
  at: string;
}

interface LessonRow {
  proposal_id: number;
  agent_id: number;
  pair: '' | Pair;
  tries: number;
  decided_by: '' | 'keys' | 'owner';
  owner_verdict: string;
  agreed: number | null;
  owner_at: string | null;
  repeat_of: number | null;
  replaces: number | null;
}

interface RunRow {
  id: number;
  started_at: string;
  finished_at: string | null;
  status: ExamRun['status'];
  total: number;
  done: number;
  summary: string;
}

interface ExamItemRow {
  id: number;
  domain: 'letter' | 'task';
  ref_id: number;
  truth: 0 | 1;
}

export class HabitatService {
  private reviewing = false;
  private examining = false;
  private sorting = false;

  constructor(
    private readonly deps: Deps,
    private readonly agents: AgentsService,
    private readonly ask: Ask,
  ) {}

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

  private words(proposalId: number): KeyWordView[] {
    return (this.db.prepare("SELECT item_id, key, verdict, p, reason, model, at FROM habitat_reviews WHERE item = 'lesson' AND item_id = ? ORDER BY key DESC").all(proposalId) as ReviewRow[]).map(
      (r) => ({ key: r.key, verdict: r.verdict, p: r.p, reason: r.reason, model: r.model, at: r.at }),
    );
  }

  /** What one key needs to judge a lesson: the agent, what it already knows, the run's steps and result, the lesson. */
  private lessonCase(p: { id: number; agent_id: number; brief: string; why: string; task_id: number | null }): LessonCase {
    const a = this.db.prepare('SELECT slug, name, department, role FROM agents WHERE id = ?').get(p.agent_id) as { slug: string; name: string; department: string; role: string } | undefined;
    // the corrections as the agent's own brief shows them: a part the owner cancelled later says so (11.12: both keys
    // turned a lesson down for «contradicting» the portfolio link rule of 16.11, cancelled on 01.12)
    const own = (this.db.prepare("SELECT note FROM agent_feedback WHERE agent_id = ? AND verdict = 'bad' ORDER BY id DESC LIMIT 12").all(p.agent_id) as { note: string }[]).map((r) =>
      supersededLesson(a?.slug ?? '', r.note),
    );
    const learned = (this.db.prepare("SELECT text FROM habitat_rules WHERE agent_id = ? AND status IN ('trial', 'proven') ORDER BY id DESC LIMIT 10").all(p.agent_id) as { text: string }[]).map((r) => r.text);
    // three lessons on one theme waited for the same agent on 11.12: each key saw only its own and said yes to all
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
  private latestDone(): { pair: ExamScore; keys: Record<KeyId, ExamScore> } | null {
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
      return rows.length;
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
    if (final) this.actOnPair(r.id);
  }

  /** Every lesson the pair agreed on that still waits: decided now if the keys may decide. */
  actOnPairs(): number {
    const ids = (this.db.prepare("SELECT l.proposal_id AS id FROM habitat_lessons l JOIN agent_proposals p ON p.id = l.proposal_id WHERE l.decided_by = '' AND l.pair IN ('accept', 'reject') AND p.status = 'proposed'").all() as { id: number }[]).map((r) => r.id);
    let n = 0;
    for (const id of ids) if (this.actOnPair(id)) n += 1;
    return n;
  }

  private actOnPair(proposalId: number): boolean {
    if (this.mode() !== 'auto') return false;
    const l = this.db.prepare('SELECT * FROM habitat_lessons WHERE proposal_id = ?').get(proposalId) as LessonRow | undefined;
    if (!l || l.decided_by || (l.pair !== 'accept' && l.pair !== 'reject')) return false;
    if (!this.autonomy().on) return false;
    const p = this.db.prepare("SELECT agent_id, brief, why FROM agent_proposals WHERE id = ? AND status = 'proposed'").get(proposalId) as { agent_id: number; brief: string; why: string } | undefined;
    if (!p) return false;
    const yes = l.pair === 'accept';
    const replaced = l.replaces !== null ? (this.db.prepare('SELECT source FROM habitat_rules WHERE id = ?').get(l.replaces) as { source: string } | undefined) : undefined;
    // the owner's own rule is replaced only by his word: the lesson waits for him on the Altar
    if (yes && replaced?.source === 'owner') return false;
    if (!this.agents.decideByKeys(proposalId, yes)) return false;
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
   * The lessons the owner approved go on trial too (13.12): until now only the keys' rules were measured, and the three
   * rules he approved on 11.12 sat in the briefs with nobody knowing whether they help. The trial counts from his «да»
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
   * A new lesson that repeats an active rule of its agent (13.12): the mistake came again under the rule. The first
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
      this.agents.decideByKeys(r.id, false);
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
      const s = this.runsOf(r.agent_id, r.trial_from);
      if (s.runs !== r.runs || s.useful !== r.useful || s.bad !== r.bad) this.db.prepare('UPDATE habitat_rules SET runs = ?, useful = ?, bad = ?, updated_at = ? WHERE id = ?').run(s.runs, s.useful, s.bad, this.now(), r.id);
      // a rule the guard already put to the owner waits for him (his own rules are never taken out by the guard)
      if (r.status !== 'trial' || s.runs < TRIAL_RUNS || r.decided_by === 'guard') continue;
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
        // a rule without a passed test is not made proven (rule-tests.ts, 14.12): it waits on trial for its weekly test
        const test = lastTestOf(this.db, r.id);
        if (!test || test.verdict === 'broken') continue;
        const note = `проба: ${s.runs} ${pluralRu(s.runs, 'задача', 'задачи', 'задач')}, с толком ${pct(rate)}${base !== null ? `, до правила ${pct(base)}` : ''}; тест: ${test.verdict === 'holds' ? 'без правила ошибка возвращается' : 'случай чист'}`;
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

  private toRule(r: RuleRow): HabitatRule {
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
    if (p.status === 'proposed') this.agents.decideByKeys(proposalId, true);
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

  // ---- the exam ----

  /** How many questions the current set has in each domain. */
  private examCounts(): { letter: number; task: number } {
    const rows = this.db.prepare('SELECT domain, COUNT(*) AS n FROM habitat_exam_items WHERE set_no = ? GROUP BY domain').all(EXAM_SET) as { domain: 'letter' | 'task'; n: number }[];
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
      const moved = this.db.prepare('UPDATE habitat_exam_items SET set_no = ?, truth = ? WHERE domain = ? AND ref_id = ?').run(EXAM_SET, truth, domain, refId).changes;
      if (!moved) this.db.prepare('INSERT INTO habitat_exam_items (domain, ref_id, truth, created_at, set_no) VALUES (?, ?, ?, ?, ?)').run(domain, refId, truth, now, EXAM_SET);
    };
    if (hasTable(this.db, 'agent_outbox')) {
      // a skipped letter counts only with its reason written (an empty one may be the system's, not a judgement), and
      // not one the code checks had already taken apart: its remark («ЛОЖЬ», «не стоит письма») is the answer itself
      const pick = (status: 'sent' | 'skipped'): number[] =>
        (
          this.db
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
    const marks = this.db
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
    if (got.letter + got.task > 0) this.log('exam', `экзамен ключей: новый набор вопросов №${EXAM_SET} — писем ${got.letter}, задач ${got.task}`);
    return got;
  }

  /** A letter as a key sees it: the text above the footer, the code checks' remarks, what the site check found. */
  private letterCase(l: { subject: string; body: string; issues: string; notes: string }): LetterCase {
    return { subject: l.subject, body: aboveFooter(l.body), checks: checksOf(l.issues), facts: letterFacts(l.notes) };
  }

  /** One exam question as the key sees it; null when its row is gone. */
  private examMessages(key: KeyId, item: ExamItemRow): ChatMessage[] | null {
    if (item.domain === 'letter') {
      const sql = hasTable(this.db, 'leads')
        ? "SELECT o.subject, o.body, o.issues, COALESCE(l.notes, '') AS notes FROM agent_outbox o LEFT JOIN leads l ON l.id = o.lead_id WHERE o.id = ?"
        : "SELECT subject, body, issues, '' AS notes FROM agent_outbox WHERE id = ?";
      const l = this.db.prepare(sql).get(item.ref_id) as
        | { subject: string; body: string; issues: string; notes: string }
        | undefined;
      if (!l) return null;
      return letterExamMessages(key, this.letterCase(l));
    }
    const t = this.db.prepare('SELECT t.title, t.brief, substr(t.result, 1, 6000) AS result, a.name, a.role FROM agent_tasks t JOIN agents a ON a.id = t.agent_id WHERE t.id = ?').get(item.ref_id) as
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
    const empty = this.meta('exam_empty_at');
    if (empty && empty > this.ago(0.5)) {
      const have = this.examCounts();
      if (have.letter + have.task === 0) return false;
    }
    const last = this.db.prepare("SELECT started_at FROM habitat_exam_runs WHERE status = 'done' AND set_no = ? ORDER BY id DESC LIMIT 1").get(EXAM_SET) as { started_at: string } | undefined;
    if (!last) {
      // a run that found no engine waits half a day before the next try
      const failed = this.db.prepare("SELECT started_at FROM habitat_exam_runs WHERE status = 'failed' AND set_no = ? ORDER BY id DESC LIMIT 1").get(EXAM_SET) as { started_at: string } | undefined;
      return !failed || failed.started_at < this.ago(0.5);
    }
    return last.started_at < this.ago(EXAM_EVERY_DAYS);
  }

  /** Both keys answer every exam question blind; the run's score decides whether they may decide alone. */
  async runExam(): Promise<ExamRun | null> {
    if (this.examining) return this.latestRun();
    const counts = this.ensureExamItems();
    if (counts.letter + counts.task === 0) {
      this.setMeta('exam_empty_at', this.now());
      this.log('exam', 'экзамен ключей: не на чем — нет решённых писем и твоих оценок задач');
      this.changed();
      return null;
    }
    this.examining = true;
    const items = this.db.prepare('SELECT id, domain, ref_id, truth FROM habitat_exam_items WHERE set_no = ? ORDER BY domain, id').all(EXAM_SET) as ExamItemRow[];
    const runId = Number(this.db.prepare("INSERT INTO habitat_exam_runs (started_at, status, total, set_no) VALUES (?, 'running', ?, ?)").run(this.now(), items.length * KEYS.length, EXAM_SET).lastInsertRowid);
    this.log('exam', `экзамен ключей начат: ${items.length} ${pluralRu(items.length, 'прошлое решение', 'прошлых решения', 'прошлых решений')}, каждый ключ отвечает вслепую`);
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
          this.db
            .prepare('INSERT OR REPLACE INTO habitat_exam_answers (run_id, item_id, key, p, reason, model, at) VALUES (?, ?, ?, ?, ?, ?, ?)')
            .run(runId, item.id, key, parsed?.p ?? null, parsed?.reason ?? '', truncate(answer?.model ?? '', 80), this.now());
          this.db.prepare('UPDATE habitat_exam_runs SET done = done + 1 WHERE id = ?').run(runId);
          step += 1;
          if (step % 4 === 0) this.changed();
        }
      }
      const summary = this.scoreRun(runId);
      // a run cut short by a silent engine (a spent daily limit) is not a week's verdict: it is asked again in half a day
      const enough = Math.min(items.length, GATE.items);
      const status = answered > 0 && summary.pair.n >= enough ? 'done' : 'failed';
      this.db.prepare('UPDATE habitat_exam_runs SET status = ?, finished_at = ?, summary = ? WHERE id = ?').run(status, this.now(), JSON.stringify(summary), runId);
      if (status === 'done') {
        const a = autonomy(summary, this.overrides14());
        this.log('exam', `экзамен ключей: пара угадала ${pct(summary.pair.agree)} из ${summary.pair.n}, Брайер ${summary.pair.brier === null ? '—' : summary.pair.brier.toFixed(2)}; ${a.on ? 'ключам можно решать самим' : `решать самим пока нельзя: ${a.why}`}`);
      } else if (answered > 0)
        this.log('exam', `экзамен ключей не досдан: оба ключа ответили на ${summary.pair.n} ${pluralRu(summary.pair.n, 'вопрос', 'вопроса', 'вопросов')} из ${items.length} (движок замолчал), повтор через полдня`);
      else this.log('exam', 'экзамен ключей сорвался: ни один движок не ответил (повтор через полдня)');
    } catch (error) {
      this.db.prepare("UPDATE habitat_exam_runs SET status = 'failed', finished_at = ? WHERE id = ?").run(this.now(), runId);
      this.deps.log.warn('habitat: the exam failed', error);
      this.log('exam', `экзамен ключей сорвался: ${truncate(error instanceof Error ? error.message : String(error), 160)}`);
    } finally {
      this.examining = false;
      this.changed();
    }
    this.actOnPairs();
    return this.latestRun();
  }

  /** The run's numbers: each key, the pair (both answered: the mean of their probabilities) and each domain. */
  scoreRun(runId: number): ExamSummary {
    const rows = this.db
      .prepare('SELECT a.item_id, a.key, a.p, a.model, i.truth, i.domain FROM habitat_exam_answers a JOIN habitat_exam_items i ON i.id = a.item_id WHERE a.run_id = ? AND a.p IS NOT NULL')
      .all(runId) as { item_id: number; key: KeyId; p: number; model: string; truth: 0 | 1; domain: 'letter' | 'task' }[];
    const score = (list: Scored[]): ExamScore => ({ n: list.length, agree: agreement(list), brier: brier(list) });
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

  private toRun(r: RunRow): ExamRun {
    let summary: ExamSummary | null = null;
    try {
      summary = r.summary ? (JSON.parse(r.summary) as ExamSummary) : null;
    } catch {
      summary = null;
    }
    return { id: r.id, startedAt: r.started_at, finishedAt: r.finished_at, status: r.status, total: r.total, done: r.done, summary };
  }

  latestRun(): ExamRun | null {
    const r = this.db.prepare('SELECT * FROM habitat_exam_runs ORDER BY id DESC LIMIT 1').get() as RunRow | undefined;
    return r ? this.toRun(r) : null;
  }

  // ---- the letters on the Altar ----

  /**
   * The keys look at letters that wait for their reviewer (11.12, the plan's first step after the exam: «предсортировка
   * задержанных писем»): each key alone gives the chance the reviewer releases the letter as it is, and the Altar puts
   * the likeliest first. Nothing is released or skipped here; the reviewer still reads and decides. The newest first,
   * at most LETTERS_PER_DAY letters a day; a letter edited after its score is scored again; a letter the code checks
   * already took apart (a false fact, «не стоит письма») is left to its remark.
   */
  async sortLetters(limit = 2): Promise<number> {
    if (this.sorting || this.mode() === 'off' || !hasTable(this.db, 'agent_outbox') || !hasTable(this.db, 'leads')) return 0;
    const day = toDayKey(this.deps.clock.now());
    const used = this.meta('letters_day') === day ? Number(this.meta('letters_used') ?? '0') || 0 : 0;
    const room = Math.min(limit, LETTERS_PER_DAY - used);
    if (room <= 0) return 0;
    this.sorting = true;
    let tried = 0;
    let scored = 0;
    try {
      const rows = this.db
        .prepare("SELECT o.id, o.subject, o.body, o.issues, l.notes, l.name FROM agent_outbox o JOIN leads l ON l.id = o.lead_id WHERE o.status = 'held' ORDER BY o.id DESC LIMIT 300")
        .all() as { id: number; subject: string; body: string; issues: string; notes: string; name: string }[];
      for (const r of rows) {
        if (tried >= room) break;
        // a letter the code checks already took apart is left to its remark: a call would add nothing
        if (LETTER_TAKEN_APART.test(r.issues)) continue;
        const fp = letterFp(r.subject, r.body);
        const have = new Set((this.db.prepare('SELECT key FROM habitat_letter_scores WHERE outbox_id = ? AND fp = ?').all(r.id, fp) as { key: KeyId }[]).map((x) => x.key));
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
          this.db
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
      this.setMeta('letters_day', day);
      this.setMeta('letters_used', String(used + tried));
    }
    if (scored) {
      this.log('letters', `ключи оценили ${scored} ${pluralRu(scored, 'письмо', 'письма', 'писем')} на Алтаре: письма там идут от вероятных к сомнительным, решаешь по-прежнему ты`);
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
    if (!hasTable(this.db, 'agent_outbox')) return { scored: 0, decided: 0, agree: null };
    const rows = this.db
      .prepare(
        `SELECT s.outbox_id AS id, AVG(s.p) AS p, COUNT(*) AS n, o.status FROM habitat_letter_scores s JOIN agent_outbox o ON o.id = s.outbox_id
         GROUP BY s.outbox_id HAVING COUNT(*) = ?`,
      )
      .all(KEYS.length) as { id: number; p: number; n: number; status: string }[];
    const decided = rows.filter((r) => r.status === 'sent' || r.status === 'ready' || r.status === 'skipped');
    const agree = agreement(decided.map((r) => ({ p: r.p, truth: r.status === 'skipped' ? 0 : 1 })));
    return { scored: rows.length, decided: decided.length, agree };
  }

  // ---- the sleep ----

  sleepDue(now: Date): boolean {
    return ownerHour(now) >= SLEEP_FROM_HOUR && this.meta('sleep_day') !== toDayKey(now);
  }

  /**
   * The night's consolidation (code only, no model): the guard's count, near copies merged (with each other and with
   * what the owner already taught the agent), trials with nothing to judge them by put aside, the stream trimmed.
   */
  sleep(): string[] {
    const lines: string[] = [];
    const t = this.evaluateTrials();
    if (t.proven) lines.push(`закреплено правил: ${t.proven}`);
    if (t.rolled) lines.push(`страж снял правил: ${t.rolled}`);
    const now = this.now();
    const active = this.db
      .prepare("SELECT r.id, r.agent_id, r.text, coalesce((SELECT brief FROM agent_proposals p WHERE p.id = r.proposal_id), '') AS own FROM habitat_rules r WHERE r.status IN ('trial', 'proven') ORDER BY r.id")
      .all() as { id: number; agent_id: number; text: string; own: string }[];
    const kept = new Map<number, { id: number; text: string }[]>();
    let merged = 0;
    for (const r of active) {
      const mine = kept.get(r.agent_id) ?? [];
      // the owner's corrections, but not the rule's own one (an approved lesson is on trial as itself, 13.12)
      const owner = (this.db.prepare("SELECT note FROM agent_feedback WHERE agent_id = ? AND verdict = 'bad' ORDER BY id DESC LIMIT 30").all(r.agent_id) as { note: string }[])
        .map((f) => f.note)
        .filter((n) => n !== r.own);
      // «do X» and «do not X» share their words: they are not copies (13.12)
      const twin = mine.find((k) => ruleLikeness(k.text, r.text) >= MERGE_LIKENESS && !rulesContradict(k.text, r.text));
      const taught = owner.find((n) => ruleLikeness(n, r.text) >= MERGE_LIKENESS);
      if (twin || taught) {
        const note = twin ? `склеено с правилом #${twin.id}` : 'это уже есть в твоих правилах агента';
        this.db.prepare("UPDATE habitat_rules SET status = 'merged', decided_at = ?, decided_by = 'sleep', note = ?, updated_at = ? WHERE id = ?").run(now, note, now, r.id);
        merged += 1;
        continue;
      }
      mine.push({ id: r.id, text: r.text });
      kept.set(r.agent_id, mine);
    }
    if (merged) lines.push(`склеено повторов: ${merged}`);
    // rules of one agent that pull apart: found by words, put to the owner, nothing is changed
    const pulls: string[] = [];
    for (const list of kept.values())
      for (let i = 0; i < list.length; i += 1)
        for (let j = i + 1; j < list.length; j += 1) if (rulesContradict(list[i]!.text, list[j]!.text)) pulls.push(`#${list[i]!.id} «${truncate(list[i]!.text, 70)}» и #${list[j]!.id} «${truncate(list[j]!.text, 70)}»`);
    if (pulls.length) {
      lines.push(`правила тянут в разные стороны (решаешь ты): ${pulls.slice(0, 3).join('; ')}`);
      this.log('doubt', `сон нашёл правила, которые противоречат друг другу: ${pulls.slice(0, 3).join('; ')}`);
    }
    // a rule the agent keeps breaking: one repeat this week is a warning before the second one rewrites it
    const broken = this.db.prepare("SELECT id, text, repeats FROM habitat_rules WHERE status IN ('trial', 'proven') AND repeats > 0 AND repeat_at >= ?").all(this.ago(7)) as { id: number; text: string; repeats: number }[];
    if (broken.length) lines.push(`ошибка повторилась при действующем правиле: ${broken.slice(0, 3).map((b) => `#${b.id} «${truncate(b.text, 70)}» (${b.repeats})`).join('; ')}`);
    const idle = this.db
      .prepare("UPDATE habitat_rules SET status = 'idle', decided_at = ?, decided_by = 'sleep', note = ?, updated_at = ? WHERE status = 'trial' AND trial_from < ? AND runs < ?")
      .run(now, `за ${IDLE_DAYS} дней меньше ${TRIAL_RUNS} задач: не на чем проверить`, now, this.ago(IDLE_DAYS), TRIAL_RUNS).changes;
    if (idle) lines.push(`отложено проб без задач: ${idle}`);
    const cut = this.db.prepare('SELECT id FROM habitat_log ORDER BY id DESC LIMIT 1 OFFSET ?').get(LOG_KEEP) as { id: number } | undefined;
    if (cut) this.db.prepare('DELETE FROM habitat_log WHERE id <= ?').run(cut.id);
    if (lines.length === 0) lines.push('спокойная ночь: закреплять, склеивать и снимать нечего');
    const week = this.weekDue() ? this.weekLearned() : null;
    if (week) {
      lines.push(`за неделю: ${week}`);
      this.setMeta('week_at', now);
      this.log('week', `что система выучила за неделю: ${week}`);
    }
    // the living exam the Altar gives for free: how the keys' order of the letters matched what the reviewer did
    const letters = this.letterRecord();
    if (letters.decided) lines.push(`письма на Алтаре: ключи угадали ${pct(letters.agree)} из ${letters.decided} ${pluralRu(letters.decided, 'решённого письма', 'решённых писем', 'решённых писем')}`);
    this.setMeta('sleep_day', toDayKey(this.deps.clock.now()));
    this.setMeta('sleep_at', now);
    this.setMeta('sleep_lines', JSON.stringify(lines));
    this.log('sleep', `сон: ${lines.join('; ')}`);
    this.changed();
    this.deps.events.emit({ type: 'data:changed', namespace: 'agents' });
    return lines;
  }

  /** The weekly «что выучено» is due a week after the last one (the first one at once). */
  private weekDue(): boolean {
    const at = this.meta('week_at');
    return !at || Date.parse(this.now()) - Date.parse(at) >= 7 * 86_400_000 - 3_600_000;
  }

  /**
   * What S3X://SYSTEM learned in the last seven days, from the records (13.12): the lessons and what became of them, the
   * rules on trial and their verdicts, the repeats, the archive's finds, the questions the agents asked, the exam.
   * One line of numbers; an empty week says so.
   */
  weekLearned(): string {
    const since = this.ago(7);
    const n = (sql: string, ...args: unknown[]): number => (this.db.prepare(sql).get(...args) as { n: number } | undefined)?.n ?? 0;
    const parts: string[] = [];
    const lessons = n("SELECT COUNT(*) AS n FROM agent_proposals WHERE kind = 'lesson' AND created_at >= ?", since);
    if (lessons) {
      const approved = n("SELECT COUNT(*) AS n FROM agent_proposals WHERE kind = 'lesson' AND created_at >= ? AND status = 'approved'", since);
      const repeats = n('SELECT COUNT(*) AS n FROM habitat_lessons WHERE repeat_of IS NOT NULL AND updated_at >= ?', since);
      parts.push(`уроков ${lessons}, принято ${approved}${repeats ? `, повторов уже действующих правил ${repeats}` : ''}`);
    }
    const trials = n('SELECT COUNT(*) AS n FROM habitat_rules WHERE created_at >= ?', since);
    const verdicts = this.db.prepare("SELECT status, decided_by AS by, COUNT(*) AS n FROM habitat_rules WHERE decided_at >= ? GROUP BY status, decided_by").all(since) as { status: string; by: string; n: number }[];
    const v = (status: string, by?: string): number => verdicts.filter((x) => x.status === status && (by === undefined || x.by === by)).reduce((a, x) => a + x.n, 0);
    const doubt = n("SELECT COUNT(*) AS n FROM habitat_rules WHERE status = 'trial' AND decided_by = 'guard' AND updated_at >= ?", since);
    if (trials || verdicts.length || doubt)
      parts.push(
        [`новых правил на пробе ${trials}`, v('proven') ? `закреплено ${v('proven')}` : '', v('rolled') ? `снято стражем ${v('rolled')}` : '', v('merged', 'repeat') ? `переписано после повторов ${v('merged', 'repeat')}` : '', doubt ? `под вопросом ${doubt}` : '']
          .filter(Boolean)
          .join(', '),
      );
    if (hasTable(this.db, 'archive_items')) {
      const finds = this.db.prepare('SELECT layer, COUNT(*) AS n FROM archive_items WHERE created_at >= ? GROUP BY layer').all(since) as { layer: string; n: number }[];
      const all = finds.reduce((a, f) => a + f.n, 0);
      const known = finds.filter((f) => f.layer === 'knowledge' || f.layer === 'rule').reduce((a, f) => a + f.n, 0);
      parts.push(all ? `архив: находок ${all}, из них проверено в знание ${known}` : 'архив: новых находок нет');
    }
    if (hasTable(this.db, 'system_questions')) {
      const asked = n('SELECT COUNT(*) AS n FROM system_questions WHERE created_at >= ?', since);
      const answered = n("SELECT COUNT(*) AS n FROM system_questions WHERE status = 'answered' AND updated_at >= ?", since);
      if (asked || answered) parts.push(`вопросов агентов системе ${asked}, отвечено с источником ${answered}`);
    }
    const exam = this.db.prepare("SELECT * FROM habitat_exam_runs WHERE status = 'done' AND finished_at >= ? ORDER BY id DESC LIMIT 1").get(since) as RunRow | undefined;
    const pair = exam ? this.toRun(exam).summary?.pair : null;
    if (pair && pair.agree !== null) parts.push(`экзамен ключей: ${pct(pair.agree)} на ${pair.n} вопросах (порог ${pct(GATE.pair)})`);
    return parts.length ? parts.join('; ') : 'неделя без уроков, правил и находок: учиться было не на чем';
  }

  // ---- the screen ----

  state(resting: string | null): HabitatState {
    const now = this.deps.clock.now();
    const since14 = this.ago(14);
    const since7 = this.ago(7);
    const agents = this.db.prepare('SELECT id, slug, name, department, role FROM agents ORDER BY sort, id').all() as { id: number; slug: string; name: string; department: string; role: string }[];
    const tasks = this.db
      .prepare(
        `SELECT t.agent_id, t.status, substr(t.result, 1, 2000) AS result, t.updated_at, t.engine_model AS model,
           (SELECT COUNT(*) FROM agent_feedback f WHERE f.task_id = t.id AND f.verdict = 'bad') AS bad
         FROM agent_tasks t WHERE t.engine_slot IS NOT NULL AND t.status IN ('done', 'waiting', 'failed') AND t.updated_at >= ? ORDER BY t.updated_at`,
      )
      .all(this.ago(30)) as { agent_id: number; status: string; result: string; updated_at: string; model: string | null; bad: number }[];
    const running = new Map((this.db.prepare("SELECT agent_id, title FROM agent_tasks WHERE status = 'running' ORDER BY id").all() as { agent_id: number; title: string }[]).map((r) => [r.agent_id, r.title]));
    const ruleCounts = new Map<number, { proven: number; trial: number }>();
    for (const r of this.db.prepare("SELECT agent_id, status, COUNT(*) AS n FROM habitat_rules WHERE status IN ('trial', 'proven') GROUP BY agent_id, status").all() as { agent_id: number; status: string; n: number }[]) {
      const x = ruleCounts.get(r.agent_id) ?? { proven: 0, trial: 0 };
      if (r.status === 'proven') x.proven += r.n;
      else x.trial += r.n;
      ruleCounts.set(r.agent_id, x);
    }
    const ownerRules = new Map((this.db.prepare("SELECT agent_id, COUNT(*) AS n FROM agent_feedback WHERE verdict = 'bad' GROUP BY agent_id").all() as { agent_id: number; n: number }[]).map((r) => [r.agent_id, r.n]));
    const lastLessons = new Map<number, { text: string; at: string; state: string }>();
    for (const l of this.db.prepare("SELECT agent_id, brief, created_at, status FROM agent_proposals WHERE kind = 'lesson' ORDER BY id").all() as { agent_id: number; brief: string; created_at: string; status: string }[])
      lastLessons.set(l.agent_id, { text: truncate(l.brief, 200), at: l.created_at, state: l.status === 'proposed' ? 'ждёт' : l.status === 'approved' ? 'принят' : 'отпущен' });

    const loop: HabitatLoop = { tasks: 0, useful: 0, empty: 0, failed: 0, lessons: 0, reviewed: 0, accepted: 0, rejected: 0, split: 0, trials: 0, proven: 0, rolled: 0, vetoed: 0, owner: 0 };
    const per = new Map<number, { strip: Outcome[]; runs7: number; runs14: number; useful14: number; empty14: number; failed14: number; bad14: number; lastAt: string | null; model: string | null }>();
    for (const t of tasks) {
      const o = outcomeOf(t.status, t.result);
      const u = per.get(t.agent_id) ?? { strip: [], runs7: 0, runs14: 0, useful14: 0, empty14: 0, failed14: 0, bad14: 0, lastAt: null, model: null };
      u.strip.push(o === 'useful' ? 'u' : o === 'empty' ? 'e' : 'f');
      if (u.strip.length > 14) u.strip.shift();
      u.lastAt = t.updated_at;
      if (t.model) u.model = t.model;
      if (t.updated_at >= since14) {
        u.runs14 += 1;
        if (o === 'useful') u.useful14 += 1;
        else if (o === 'empty') u.empty14 += 1;
        else u.failed14 += 1;
        if (t.bad > 0) u.bad14 += 1;
      }
      if (t.updated_at >= since7) {
        u.runs7 += 1;
        loop.tasks += 1;
        loop[o] += 1;
      }
      per.set(t.agent_id, u);
    }
    const units: HabitatUnit[] = agents.map((a) => {
      const u = per.get(a.id);
      const rc = ruleCounts.get(a.id) ?? { proven: 0, trial: 0 };
      return {
        id: a.id,
        slug: a.slug,
        name: a.name,
        department: a.department,
        role: truncate(a.role, 240),
        running: running.has(a.id),
        current: running.get(a.id) ?? null,
        runs7: u?.runs7 ?? 0,
        runs14: u?.runs14 ?? 0,
        useful14: u?.useful14 ?? 0,
        empty14: u?.empty14 ?? 0,
        failed14: u?.failed14 ?? 0,
        bad14: u?.bad14 ?? 0,
        stability: u && u.runs14 >= 3 ? u.useful14 / u.runs14 : null,
        strip: u?.strip ?? [],
        rules: { proven: rc.proven, trial: rc.trial, owner: ownerRules.get(a.id) ?? 0 },
        lastLesson: lastLessons.get(a.id) ?? null,
        lastAt: u?.lastAt ?? null,
        model: u?.model ?? null,
      };
    });

    loop.lessons = (this.db.prepare("SELECT COUNT(*) AS n FROM agent_proposals WHERE kind = 'lesson' AND created_at >= ?").get(since7) as { n: number }).n;
    for (const r of this.db.prepare("SELECT pair, COUNT(*) AS n FROM habitat_lessons WHERE created_at >= ? AND pair <> '' GROUP BY pair").all(since7) as { pair: Pair; n: number }[]) {
      loop.reviewed += r.n;
      if (r.pair === 'accept') loop.accepted += r.n;
      else if (r.pair === 'reject') loop.rejected += r.n;
      else loop.split += r.n;
    }
    loop.trials = (this.db.prepare('SELECT COUNT(*) AS n FROM habitat_rules WHERE created_at >= ?').get(since7) as { n: number }).n;
    for (const r of this.db.prepare('SELECT status, COUNT(*) AS n FROM habitat_rules WHERE decided_at >= ? GROUP BY status').all(since7) as { status: RuleStatus; n: number }[]) {
      if (r.status === 'proven') loop.proven += r.n;
      else if (r.status === 'rolled') loop.rolled += r.n;
      else if (r.status === 'vetoed') loop.vetoed += r.n;
    }
    loop.owner = (this.db.prepare("SELECT COUNT(*) AS n FROM habitat_lessons WHERE owner_at >= ?").get(since7) as { n: number }).n;

    const ruleRows = this.db
      .prepare(
        `SELECT r.*, a.name AS agent FROM habitat_rules r JOIN agents a ON a.id = r.agent_id
         WHERE r.status IN ('trial', 'proven') OR r.updated_at >= ? ORDER BY (r.status = 'trial') DESC, (r.status = 'proven') DESC, r.id DESC LIMIT 80`,
      )
      .all(this.ago(30)) as RuleRow[];
    const lessons: HabitatLesson[] = (
      this.db
        .prepare(
          `SELECT p.id, p.agent_id, a.name, p.brief, p.why, p.status, p.created_at, l.pair, l.decided_by, l.agreed FROM agent_proposals p
           JOIN agents a ON a.id = p.agent_id LEFT JOIN habitat_lessons l ON l.proposal_id = p.id
           WHERE p.kind = 'lesson' AND (p.status = 'proposed' OR p.created_at >= ?) ORDER BY (p.status = 'proposed') DESC, p.id DESC LIMIT 40`,
        )
        .all(since14) as { id: number; agent_id: number; name: string; brief: string; why: string; status: string; created_at: string; pair: Pair | '' | null; decided_by: string | null; agreed: number | null }[]
    ).map((p) => ({
      proposalId: p.id,
      agentId: p.agent_id,
      agent: p.name,
      text: p.brief,
      why: truncate(p.why, 300),
      status: p.status === 'proposed' ? 'waiting' : p.status === 'approved' ? 'approved' : 'dismissed',
      pair: p.pair ?? '',
      decidedBy: p.decided_by === 'keys' || p.decided_by === 'owner' ? p.decided_by : '',
      agreed: p.agreed === null ? null : p.agreed === 1,
      words: this.words(p.id),
      createdAt: p.created_at,
    }));

    const exam = this.latestDone();
    const keys: HabitatKey[] = KEYS.map((k) => {
      const v = this.db.prepare("SELECT COUNT(*) AS n, SUM(verdict = 'accept') AS yes FROM habitat_reviews WHERE key = ?").get(k) as { n: number; yes: number | null };
      const vs = this.db
        .prepare("SELECT SUM((r.verdict = 'accept') = (l.owner_verdict = 'approved')) AS same, COUNT(*) AS n FROM habitat_reviews r JOIN habitat_lessons l ON l.proposal_id = r.item_id WHERE r.key = ? AND r.item = 'lesson' AND l.owner_verdict <> ''")
        .get(k) as { same: number | null; n: number };
      const lastModel =
        (this.db.prepare("SELECT model, at FROM habitat_reviews WHERE key = ? AND model <> '' ORDER BY at DESC LIMIT 1").get(k) as { model: string; at: string } | undefined) ??
        (this.db.prepare("SELECT model, at FROM habitat_exam_answers WHERE key = ? AND model <> '' ORDER BY at DESC LIMIT 1").get(k) as { model: string; at: string } | undefined);
      return {
        id: k,
        title: KEY_TITLE[k],
        about: KEY_ABOUT[k],
        model: lastModel?.model ?? null,
        reviewed: v.n,
        accepts: v.yes ?? 0,
        rejects: v.n - (v.yes ?? 0),
        withOwner: vs.same ?? 0,
        againstOwner: vs.n - (vs.same ?? 0),
        exam: exam ? exam.keys[k] : null,
        recent: (
          this.db
            .prepare(
              "SELECT r.verdict, r.p, r.reason, r.at, COALESCE(p.title, '') AS title FROM habitat_reviews r LEFT JOIN agent_proposals p ON p.id = r.item_id WHERE r.key = ? AND r.item = 'lesson' ORDER BY r.at DESC, r.id DESC LIMIT 3",
            )
            .all(k) as { verdict: KeyVerdict; p: number | null; reason: string; at: string; title: string }[]
        ).map((r) => ({ ...r, title: r.title || 'урок без названия' })),
      };
    });
    const history = (this.db.prepare("SELECT started_at, summary FROM habitat_exam_runs WHERE status = 'done' ORDER BY id DESC LIMIT 10").all() as { started_at: string; summary: string }[])
      .reverse()
      .map((r) => {
        try {
          const s = JSON.parse(r.summary) as ExamSummary;
          return { at: r.started_at, n: s.pair.n, pair: s.pair.agree, brier: s.pair.brier };
        } catch {
          return { at: r.started_at, n: 0, pair: null, brier: null };
        }
      });
    const events: HabitatEvent[] = (this.db.prepare('SELECT id, at, kind, text, agent_id FROM habitat_log ORDER BY id DESC LIMIT 40').all() as { id: number; at: string; kind: string; text: string; agent_id: number | null }[]).map((e) => ({
      id: e.id,
      at: e.at,
      kind: e.kind,
      text: e.text,
      agentId: e.agent_id,
    }));
    let lines: string[] = [];
    try {
      lines = JSON.parse(this.meta('sleep_lines') ?? '[]') as string[];
    } catch {
      lines = [];
    }
    const archive = hasTable(this.db, 'archive_items') ? new Archive(this.db, () => now).counts() : { raw: 0, checked: 0, knowledge: 0, rule: 0, dropped: 0 };
    const hour = ownerHour(now);
    return {
      now: now.toISOString(),
      mode: this.mode(),
      autonomy: this.autonomy(),
      phase: hour < 6 ? 'night' : 'day',
      sleep: { lastAt: this.meta('sleep_at'), lines },
      keys,
      overrides14: this.overrides14(),
      exam: {
        latest: this.latestRun(),
        history,
        items: this.examCounts(),
        gate: { ...GATE },
      },
      loop,
      units,
      departments: Object.entries(DEPARTMENT_INFO).map(([id, d]) => ({ id, title: d.title })),
      rules: ruleRows.map((r) => this.toRule(r)),
      lessons,
      events,
      archive,
      selfdev: this.agents.meta('selfdev') !== '0',
      resting,
    };
  }
}
