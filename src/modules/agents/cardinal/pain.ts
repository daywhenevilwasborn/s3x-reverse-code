import type { JobHealthRow } from '@main/core/health';
import type { Db } from '@main/db/connection';
import { truncate } from '@shared/text';
import { Questions } from './questions';

/**
 * The pain ladder (mechanic «Сигнал боли», after the algedonic signal of a cybernetic management system: a trouble that
 * a level did not fix in its time is passed one level up). A trouble is a background job in the pulse of jobs that stays
 * broken (core/health.ts: a broken job, a stalled routine of the office, a key that stopped working). The ladder:
 *
 *   the job      retries by itself; nothing more for the first hours (network blips heal);
 *   the system   after ASK_AFTER_H: a question to the system — how to fix exactly this error. The scout looks on the web,
 *                the sieve checks the find against a first-hand source (cardinal/questions.ts, its own daily cap). An error
 *                the web cannot know (`painSearch`) skips this level;
 *   headquarters sees the trouble with its age and the found fix in the signals of its quests (system-learning.ts);
 *   the owner    after OWNER_AFTER_H, or at once for a heavy trouble (backups, sending mail, reading replies): ONE card
 *                with how long it hangs, what the levels below found and what is needed from him; again only after
 *                OWNER_AGAIN_H if it still hangs. The pulse's own toasts stay as they were.
 *
 * Each step is a reversible system change (core/actions.ts `systemChange`, kinds `mech.pain.*`): undone, it is not taken
 * again in the same episode. An episode ends when the job works again; nothing here grows without end (one row per episode,
 * episodes older than KEEP_DAYS are forgotten).
 */
export const PAIN = {
  askAfterH: 3,
  ownerAfterH: 24,
  ownerAgainH: 72,
  keepDays: 60,
  /** at most this many owner cards in one pass: switching the ladder on over old troubles must not flood him */
  ownerPerPass: 2,
} as const;

/** troubles that go to the owner at once: losing data, mail going out wrong, replies not read */
export const HEAVY_JOB = /^(backup|autosend|mail\.|inbox\.)/;

export type PainLevel = 'job' | 'system' | 'owner';

export interface PainSignal {
  id: number;
  job: string;
  label: string;
  heavy: boolean;
  since: string;
  /** hours the trouble hangs */
  hours: number;
  level: PainLevel;
  questionId: number | null;
  /** the fix the system found and checked, when it did */
  fix: { title: string; summary: string; url: string } | null;
  ownerAt: string | null;
  error: string;
  hint: string;
}

interface Row {
  id: number;
  job: string;
  label: string;
  heavy: number;
  since: string;
  question_id: number | null;
  asked_at: string | null;
  ask_undone: number;
  owner_at: string | null;
  owner_undone: number;
  resolved_at: string | null;
}

const hoursBetween = (from: string, now: Date): number => Math.max(0, (now.getTime() - Date.parse(from)) / 3_600_000);

/** The next step of an open episode, or null when it waits. Pure. */
export function painStep(row: Pick<Row, 'heavy' | 'since' | 'asked_at' | 'ask_undone' | 'owner_at' | 'owner_undone'>, now: Date, searchable = true): 'ask' | 'owner' | null {
  const hours = hoursBetween(row.since, now);
  const askDue = searchable && !row.asked_at && !row.ask_undone && hours >= PAIN.askAfterH;
  const ownerDue =
    !row.owner_undone && hours >= (row.heavy ? 0 : PAIN.ownerAfterH) && (!row.owner_at || hoursBetween(row.owner_at, now) >= PAIN.ownerAgainH);
  // a heavy trouble reaches the owner first; any other is searched first, so his card already says what was found
  if (row.heavy) return ownerDue ? 'owner' : askDue ? 'ask' : null;
  return askDue ? 'ask' : ownerDue ? 'owner' : null;
}

/** The level a trouble stands at, for the screen. Pure. */
export function painLevel(row: Pick<Row, 'owner_at' | 'owner_undone' | 'asked_at' | 'ask_undone'>): PainLevel {
  if (row.owner_at && !row.owner_undone) return 'owner';
  if (row.asked_at && !row.ask_undone) return 'system';
  return 'job';
}

/** a span of dates in an error («2026-11-24…2026-12-16:») made the same trouble a new question every day */
const DATES = /\d{4}-\d{2}-\d{2}(?:\s*…\s*\d{4}-\d{2}-\d{2})?:?\s*/g;

/** The question the system is asked about a trouble: the error itself, so a web search finds people who fixed it. */
export const painQuestion = (label: string, error: string): string => truncate(`Как починить: ${label} — ${error.replace(DATES, '')}`, 300);

/**
 * What to type into a web search for a trouble: the names and the error in their own language, without our Russian label
 * for the job. Null when the web cannot know: an error of our own words («Command failed», a stock of leads, a site that
 * keeps programs out). Nine of the system's ten questions went out as they stood and brought an editor of Half-Life maps
 * and a marketplace's rules, three paid searches each (27.12). Pure.
 */
export function painSearch(question: string): string | null {
  const q = question.replace(/^как починить:\s*/i, '');
  // a routine of the office that stalled quotes its own report, not a service's error
  if (q.startsWith('застой')) return null;
  const cut = q.lastIndexOf(' — ');
  const label = cut < 0 ? '' : q.slice(0, cut);
  const latin = (t: string): string[] => t.replace(/https?:\/\/\S+/g, ' ').match(/[A-Za-z][A-Za-z0-9.'/-]*[A-Za-z0-9]|\b[45]\d\d\b/g) ?? [];
  const error = latin(cut < 0 ? q : q.slice(cut + 3));
  if (error.filter((w) => /[a-z]{2}/i.test(w)).length < 4) return null;
  const seen = new Set<string>();
  return [...latin(label), ...error].filter((w) => !seen.has(w.toLowerCase()) && !!seen.add(w.toLowerCase())).join(' ').slice(0, 200);
}

export class PainLadder {
  private readonly questions: Questions;

  constructor(
    private readonly db: Db,
    private readonly now: () => Date,
  ) {
    this.questions = new Questions(db, now);
  }

  private row(id: number): Row | undefined {
    return this.db.prepare('SELECT * FROM pain_signals WHERE id = ?').get(id) as Row | undefined;
  }

  /**
   * Matches the open episodes with the jobs broken now: a new broken job opens an episode, a job that works again closes
   * its own. Returns the steps due, for the caller to take as reversible system changes.
   */
  sync(broken: readonly JobHealthRow[]): { id: number; step: 'ask' | 'owner' }[] {
    const now = this.now();
    const iso = now.toISOString();
    // a job that went to «shut on the other side» and came back is the same trouble: its episode opens again
    const insert = this.db.prepare('INSERT INTO pain_signals (job, label, heavy, since) VALUES (?, ?, ?, ?) ON CONFLICT (job, since) DO UPDATE SET resolved_at = NULL');
    for (const b of broken) insert.run(b.job, b.label, HEAVY_JOB.test(b.job) ? 1 : 0, b.failingSince ?? b.checkedAt);
    const errors = new Map(broken.map((b) => [b.job, b.lastError]));
    const live = new Set(broken.map((b) => `${b.job}|${b.failingSince ?? b.checkedAt}`));
    const open = this.db.prepare('SELECT * FROM pain_signals WHERE resolved_at IS NULL').all() as Row[];
    const due: { id: number; step: 'ask' | 'owner' }[] = [];
    for (const r of open) {
      if (!live.has(`${r.job}|${r.since}`)) {
        this.db.prepare('UPDATE pain_signals SET resolved_at = ? WHERE id = ?').run(iso, r.id);
        continue;
      }
      const step = painStep(r, now, painSearch(painQuestion(r.label, errors.get(r.job) ?? '')) !== null);
      if (step) due.push({ id: r.id, step });
    }
    this.db.prepare('DELETE FROM pain_signals WHERE resolved_at IS NOT NULL AND resolved_at < ?').run(new Date(now.getTime() - PAIN.keepDays * 86_400_000).toISOString());
    return due;
  }

  /** the system step: ask how to fix the error; the scout and the sieve take it from there */
  ask(id: number, error: string, hint: string): { message: string; undo: { id: number; questionId: number | null; fresh: boolean } } {
    const r = this.row(id);
    if (!r) throw new Error(`pain signal #${id} not found`);
    const hours = Math.round(hoursBetween(r.since, this.now()));
    const q = this.questions.ask(painQuestion(r.label, error), `висит ${hours} ч${hint ? `; подсказка: ${hint}` : ''}`, {});
    this.db.prepare('UPDATE pain_signals SET question_id = ?, asked_at = ? WHERE id = ?').run(q.id, this.now().toISOString(), id);
    return { message: `система ищет починку: ${r.label} (вопрос #${q.id})`, undo: { id, questionId: q.id, fresh: q.fresh } };
  }

  undoAsk(data: { id: number; questionId: number | null; fresh: boolean }): string {
    // a question this step created and nobody took yet goes away; one that was there before stays as it was
    if (data.fresh && data.questionId !== null) {
      this.db.prepare("UPDATE system_questions SET status = 'unanswered', note = 'отменено: откат сигнала боли', updated_at = ? WHERE id = ? AND status = 'open'").run(
        this.now().toISOString(),
        data.questionId,
      );
    }
    this.db.prepare('UPDATE pain_signals SET question_id = NULL, ask_undone = 1 WHERE id = ?').run(data.id);
    return `сигнал #${data.id}: поиск починки отменён`;
  }

  /** the owner step: marks the card shown; the caller shows it (the text is `ownerCard`) */
  owner(id: number): { message: string; undo: { id: number; was: string | null } } {
    const r = this.row(id);
    if (!r) throw new Error(`pain signal #${id} not found`);
    this.db.prepare('UPDATE pain_signals SET owner_at = ? WHERE id = ?').run(this.now().toISOString(), id);
    return { message: `к владельцу: ${r.label}`, undo: { id, was: r.owner_at } };
  }

  undoOwner(data: { id: number; was: string | null }): string {
    this.db.prepare('UPDATE pain_signals SET owner_at = ?, owner_undone = 1 WHERE id = ?').run(data.was, data.id);
    return `сигнал #${data.id}: карточка владельцу снята`;
  }

  /** the open troubles with their level, oldest first */
  list(broken: readonly JobHealthRow[]): PainSignal[] {
    const now = this.now();
    const byJob = new Map(broken.map((b) => [b.job, b]));
    const rows = this.db.prepare('SELECT * FROM pain_signals WHERE resolved_at IS NULL ORDER BY since').all() as Row[];
    return rows.map((r) => {
      const health = byJob.get(r.job);
      return {
        id: r.id,
        job: r.job,
        label: r.label,
        heavy: r.heavy === 1,
        since: r.since,
        hours: Math.round(hoursBetween(r.since, now)),
        level: painLevel(r),
        questionId: r.question_id,
        fix: r.question_id === null ? null : this.fixOf(r.question_id),
        ownerAt: r.owner_undone ? null : r.owner_at,
        error: health?.lastError ?? '',
        hint: health?.hint ?? '',
      };
    });
  }

  /** the checked find that answered the question, if any */
  private fixOf(questionId: number): PainSignal['fix'] {
    const r = this.db
      .prepare(
        `SELECT i.title, i.summary, i.url FROM system_questions q JOIN archive_items i ON i.id = q.answer_item_id
          WHERE q.id = ? AND q.status = 'answered'`,
      )
      .get(questionId) as { title: string; summary: string; url: string } | undefined;
    return r ?? null;
  }
}

/** The owner's one card about a trouble: how long, what the levels below found, what is needed from him. Pure. */
export function ownerCard(s: Pick<PainSignal, 'label' | 'hours' | 'heavy' | 'error' | 'hint' | 'fix' | 'questionId'>): { title: string; body: string } {
  const found = s.fix ? `система нашла: ${truncate(s.fix.title, 80)}${s.fix.url ? ` (${s.fix.url})` : ''}` : s.questionId !== null ? 'система ищет починку, проверенного ответа пока нет' : '';
  const need = s.hint ? `нужно: ${s.hint}` : '';
  return {
    title: `${s.heavy ? 'Срочно' : `Висит ${s.hours} ч`}: ${s.label}`,
    body: truncate([s.error, found, need].filter(Boolean).join(' · '), 240),
  };
}
