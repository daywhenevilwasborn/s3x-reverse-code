import type { Db } from '@main/db/connection';
import { isCli } from './claude-cli';
import type { RosterEntry } from './roster';
import { NOTHING_DONE, ownWords } from '../cardinal/stall';
import { goalVerdict } from './goal-verdict';

/** One read query: the service passes its database, a read-only tool its own view. */
export type Query = (sql: string, params: unknown[]) => unknown[];

/**
 * S3X://SYSTEM's dispatcher. Every task gets a kind of work, and the kind decides which engines answer it first
 * and which model the Claude subscription engine uses. The decision is code, not a model: it costs nothing, it is the same
 * every time, and it is written into the task's log with its reason.
 *
 * Claude here is the Eye's Pro plan, and the same plan serves his terminal, so it is kept for what needs it: plans (Opus,
 * a few a day), and code and writing while the day's limit is still mostly free. Long tool loops (research, many pages) go
 * to the free cloud engines, sorting to the small fast ones. An agent's own favourite engine (set by hand) still goes
 * first, and an engine whose answers for this kind kept coming back empty or failed goes last.
 */

export const WORK_KINDS = ['plan', 'code', 'write', 'research', 'quick', 'general'] as const;
export type WorkKind = (typeof WORK_KINDS)[number];

export const KIND_TITLE: Record<WorkKind, string> = { plan: 'план', code: 'код', write: 'текст', research: 'поиск', quick: 'сортировка', general: 'общее' };

export const isWorkKind = (k: string): k is WorkKind => (WORK_KINDS as readonly string[]).includes(k);

/** Opus calls a day at most: plans only, the rest of the day's plans go to the engine's own model. */
export const OPUS_DAY_CAP = 8;

const QUICK = /сортир|разлож|классифиц|отбери|отбор|разметь|(?<![а-яё])т[еэ]ги(?![а-яё])|дубл|почисти|убери повтор/i;

/** The kind of a task: the one it was given, else what its agent and title say. */
export function kindOf(
  task: { title: string; kind?: string },
  agent: { slug: string; department: string; outbound: boolean },
  stock?: Pick<RosterEntry, 'code' | 'checks' | 'web' | 'study'>,
): WorkKind {
  if (task.kind && isWorkKind(task.kind)) return task.kind;
  const title = task.title.trim();
  if (agent.slug === 'llivel' && /^цель[:\s]/i.test(title)) return 'plan';
  if (stock?.code || stock?.checks) return 'code';
  if (QUICK.test(title)) return 'quick';
  if (stock?.web || stock?.study) return 'research';
  // oxlint-disable-next-line unicorn/prefer-string-starts-ends-with -- case-insensitive match
  if (agent.outbound || agent.department === 'content' || /^итог конвейера/i.test(title)) return 'write';
  return 'general';
}

export type EngineClass = 'cli' | 'local' | 'fast' | 'big';

const isLocalUrl = (baseUrl: string): boolean => /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])/.test(baseUrl);

/** What an engine is, from its address and model name (never from slot numbers: they differ between computers). */
export function engineClass(e: { base_url: string; model: string }): EngineClass {
  if (isCli(e.base_url)) return 'cli';
  if (isLocalUrl(e.base_url)) return 'local';
  const size = /(\d+(?:\.\d+)?)b\b/i.exec(e.model);
  if (size) return Number(size[1]) < 40 ? 'fast' : 'big';
  // whole words only: «gemini» holds «mini» and is not small
  return /(^|[^a-z])(lite|mini|nano|small|tiny)([^a-z]|$)/i.test(e.model) ? 'fast' : 'big';
}

export interface EngineLike {
  slot: number;
  name: string;
  base_url: string;
  model: string;
}

/** Groq's free minute holds 8 000 tokens: one page and the talk about it, not three. */
const tightMinute = (e: { base_url: string }): boolean => /^https?:\/\/(?:[\w-]+\.)*groq\.com(?:[:/]|$)/i.test(e.base_url);

export interface SlotQuality {
  runs: number;
  /** useful answers minus answers the owner called bad, per run (0…1) */
  score: number;
}

export interface Route {
  kind: WorkKind;
  /** every engine's slot, best first; engines not ready at call time are skipped, the order of the rest is kept */
  order: number[];
  /** the model for the Claude subscription engine (claude -p --model …) */
  cliModel: string;
  reason: string;
}

/** A slot with at least this many judged runs and a score under the bar goes after all others for this kind (the quality screen marks the same). */
export const QUALITY_RUNS = 5;
export const QUALITY_BAR = 0.4;

export function cliModelFor(kind: WorkKind, configured: string, opusLeft: boolean): string {
  if (kind === 'plan' && opusLeft) return 'opus';
  if (kind === 'quick') return 'haiku';
  return configured || 'sonnet';
}

/** Words in an engine's name that say what the owner set it up for («Mistral · Large (письма)», «… (стратегия)»). */
const NAME_HINT: Record<WorkKind, RegExp | null> = {
  plan: /стратег|план/i,
  code: /(?<![а-яё])код|\bcode/i,
  write: /письм|текст/i,
  research: /разбор|поиск|исслед|длинн/i,
  quick: /сортир/i,
  general: null,
};

/**
 * The order of engines for one task. `engines` come in the office's own order (the owner's priorities; for heavy agents
 * the local model already last), and that order stays the base: the dispatcher only moves what the kind clearly asks
 * for. Claude goes first for plans (and for code and texts while its day is young) and last for research and sorting;
 * sorting puts the small fast models and the local one first; an engine whose name says it is meant for this kind comes
 * first among the others; an engine whose answers for this kind kept failing goes last. Research reads whole pages, so
 * engines with a tight minute come after the roomy ones. The agent's own favourite, set by hand, still leads, except a
 * tight one for research while a roomy one is there.
 */
export function route(input: {
  kind: WorkKind;
  engines: readonly EngineLike[];
  favourite: number;
  cliYoung: boolean;
  opusLeft: boolean;
  quality: ReadonlyMap<number, SlotQuality>;
}): Route {
  const { kind, engines, favourite, cliYoung, opusLeft, quality } = input;
  // plans are few (Opus, capped); code and texts come every day, so they take Claude only while its day is young
  const cliFirst = kind === 'plan' || ((kind === 'code' || kind === 'write') && cliYoung);
  const cliLast = kind === 'research' || kind === 'quick';
  const hint = NAME_HINT[kind];
  const weak = (slot: number): boolean => {
    const q = quality.get(slot);
    return q !== undefined && q.runs >= QUALITY_RUNS && q.score < QUALITY_BAR;
  };
  const band = (e: EngineLike): number => {
    const cls = engineClass(e);
    if (cls === 'cli') return cliFirst ? 0 : cliLast ? 4 : 2;
    if (kind === 'quick' && (cls === 'fast' || cls === 'local')) return 1;
    if (hint && hint.test(e.name)) return 1;
    return kind === 'research' && tightMinute(e) ? 3 : 2;
  };
  // a stable sort: inside one band the office's own order stays
  const sorted = engines
    .map((e, i) => ({ e, i }))
    .sort((a, b) => Number(weak(a.e.slot)) - Number(weak(b.e.slot)) || band(a.e) - band(b.e) || a.i - b.i)
    .map((x) => x.e);
  const roomy = kind === 'research' && engines.some((e) => !tightMinute(e) && engineClass(e) === 'big');
  const fav = sorted.find((e) => e.slot === favourite && !(roomy && tightMinute(e)));
  const order = fav ? [fav, ...sorted.filter((e) => e !== fav)] : sorted;
  const cli = engines.find((e) => engineClass(e) === 'cli');
  const cliModel = cliModelFor(kind, cli?.model ?? 'sonnet', opusLeft);
  const first = order[0];
  const why: string[] = [];
  if (fav) why.push('свой движок агента первым');
  else if (kind === 'plan') why.push(opusLeft ? 'план думает Claude Opus' : `Opus на сегодня исчерпан (${OPUS_DAY_CAP}), план думает Claude ${cliModel}`);
  else if (kind === 'code') why.push(cliYoung ? 'код смотрит Claude, пока у него свободна больше половины дневного лимита' : 'у Claude ушло больше половины дневного лимита: код по обычному порядку');
  else if (kind === 'write') why.push(cliYoung ? 'текст пишет Claude, пока у него свободна больше половины дневного лимита' : 'у Claude ушло больше половины дневного лимита: текст по обычному порядку');
  else if (kind === 'research') why.push('поиск по обычному порядку, Claude последним (длинные циклы съели бы его лимит)');
  else if (kind === 'quick') why.push('сортировка на быстрых малых и локальной моделях, Claude (haiku) последним');
  else why.push('обычный порядок офиса');
  const hinted = hint ? order.filter((e) => engineClass(e) !== 'cli' && hint.test(e.name)).map((e) => e.name) : [];
  if (hinted.length) why.push(`по названию для этого: ${hinted.join(', ')}`);
  const demoted = order.filter((e) => weak(e.slot)).map((e) => e.name);
  if (demoted.length) why.push(`в конец по качеству: ${demoted.join(', ')}`);
  const firstName = first ? `${first.name}${engineClass(first) === 'cli' ? ` (${cliModel})` : ''}` : 'нет движков';
  return { kind, order: order.map((e) => e.slot), cliModel, reason: `вид «${KIND_TITLE[kind]}» → ${firstName}; ${why.join('; ')}` };
}

export interface LedgerRow {
  kind: WorkKind;
  slot: number;
  model: string;
  runs: number;
  useful: number;
  failed: number;
  empty: number;
  /** of the empty ones: honest zeros, not counted against the engine */
  zero: number;
  good: number;
  bad: number;
  sent: number;
  skipped: number;
  score: number;
}

/**
 * An honest zero: the task looked and says it found nothing (an empty list, «ответа нет», «находок нет», a goal its own
 * summary calls missed). It is shown as empty — 63 of the scout's 101 tasks stood as useful with nothing in them (27.12) —
 * but it is not held against the engine: one punished for «не нашла» learns to invent.
 */
const FOUND_NOTHING = /^[\s*_#>]*(?:ответа нет|(?:новых\s+)?находок[^.:\n]{0,80}\sнет|(?:новых\s+)?находок нет|чужой текст:)|```(?:json)?\s*\[\s*\]\s*```/i;
export const honestZero = (status: string, result: string): boolean =>
  status !== 'failed' && !NOTHING_DONE.test(ownWords(result)) && (FOUND_NOTHING.test(result) || goalVerdict(result)?.verdict === 'missed');

/** One finished task as the dispatcher judges it: failed by its status, empty by its own words, else useful (the quality screen judges the same). */
export const outcomeOf = (status: string, result: string): 'useful' | 'empty' | 'failed' =>
  status === 'failed' ? 'failed' : NOTHING_DONE.test(ownWords(result)) || honestZero(status, result) ? 'empty' : 'useful';

/** The share of an engine's judged answers that were of use; honest zeros are out of it, and with nothing judged it is 1. */
export const engineScore = (c: { runs: number; zero: number; useful: number; bad: number }): number => {
  const judged = c.runs - c.zero;
  return judged > 0 ? Math.max(0, Math.min(1, (c.useful - c.bad) / judged)) : 1;
};

/**
 * The quality ledger: for every kind, engine and model, what came of the tasks it answered since `since`. A run is useful
 * when it finished and its own words do not say it did nothing; the owner's «плохо» counts against it; letters sent or
 * skipped from it are shown, not scored (a letter is skipped for reasons that are not the engine's).
 */
export function ledger(query: Query, since: string): LedgerRow[] {
  const rows = query(
      `SELECT t.kind, t.engine_slot AS slot, t.engine_model AS model, t.status, substr(t.result, 1, 2000) AS result,
         (SELECT COUNT(*) FROM agent_feedback f WHERE f.task_id = t.id AND f.verdict = 'good') AS good,
         (SELECT COUNT(*) FROM agent_feedback f WHERE f.task_id = t.id AND f.verdict = 'bad') AS bad,
         (SELECT COUNT(*) FROM agent_outbox o WHERE o.task_id = t.id AND o.status = 'sent') AS sent,
         (SELECT COUNT(*) FROM agent_outbox o WHERE o.task_id = t.id AND o.status = 'skipped') AS skipped
       FROM agent_tasks t
       WHERE t.engine_slot IS NOT NULL AND t.updated_at >= ? AND t.status IN ('done', 'waiting', 'failed')`,
      [since],
    ) as { kind: string; slot: number; model: string; status: string; result: string; good: number; bad: number; sent: number; skipped: number }[];
  const by = new Map<string, LedgerRow>();
  for (const r of rows) {
    const kind: WorkKind = isWorkKind(r.kind) ? r.kind : 'general';
    const key = `${kind}|${r.slot}|${r.model}`;
    const row = by.get(key) ?? { kind, slot: r.slot, model: r.model, runs: 0, useful: 0, failed: 0, empty: 0, zero: 0, good: 0, bad: 0, sent: 0, skipped: 0, score: 0 };
    row.runs += 1;
    row[outcomeOf(r.status, r.result)] += 1;
    row.zero += honestZero(r.status, r.result) ? 1 : 0;
    row.good += r.good > 0 ? 1 : 0;
    row.bad += r.bad > 0 ? 1 : 0;
    row.sent += r.sent;
    row.skipped += r.skipped;
    by.set(key, row);
  }
  for (const row of by.values()) row.score = engineScore(row);
  return [...by.values()].sort((a, b) => WORK_KINDS.indexOf(a.kind) - WORK_KINDS.indexOf(b.kind) || b.score - a.score || b.runs - a.runs);
}

/** This kind's record per slot (all models of a slot together), for the dispatcher. */
export function qualityBySlot(rows: readonly LedgerRow[], kind: WorkKind): Map<number, SlotQuality> {
  const out = new Map<number, { runs: number; zero: number; useful: number; bad: number }>();
  for (const r of rows) {
    if (r.kind !== kind) continue;
    const q = out.get(r.slot) ?? { runs: 0, zero: 0, useful: 0, bad: 0 };
    q.runs += r.runs;
    q.zero += r.zero;
    q.useful += r.useful;
    q.bad += r.bad;
    out.set(r.slot, q);
  }
  return new Map([...out].map(([slot, q]) => [slot, { runs: q.runs - q.zero, score: engineScore(q) }]));
}

/** «Groq (openai/gpt-oss-120b): ответ, 1234 ток.» — the runner's line for an answer; the last one names who answered. */
const ANSWER_LINE = /^(.+?)(?: \[ключ \d+(?:\/\d+)?\])? \(([^()\n]+)\): ответ, \d+ ток\.$/gm;

/**
 * Tasks finished before the ledger existed get their engine from the log line of their last answer (once; the 14 days
 * before), so the dispatcher does not start blind.
 */
export function backfillEngines(db: Db, since: string, kindFor: (t: { title: string; slug: string; department: string; outbound: number }) => WorkKind): number {
  const engines = db.prepare('SELECT slot, name FROM agent_engines').all() as { slot: number; name: string }[];
  const byName = new Map(engines.map((e) => [e.name, e.slot]));
  const tasks = db
    .prepare(
      `SELECT t.id, t.log, t.title, a.slug, a.department, a.outbound FROM agent_tasks t JOIN agents a ON a.id = t.agent_id
       WHERE t.engine_slot IS NULL AND t.updated_at >= ? AND t.status IN ('done', 'waiting', 'failed') AND t.log LIKE '%: ответ, %'`,
    )
    .all(since) as { id: number; log: string; title: string; slug: string; department: string; outbound: number }[];
  const set = db.prepare("UPDATE agent_tasks SET engine_slot = ?, engine_model = ?, kind = CASE WHEN kind = '' THEN ? ELSE kind END WHERE id = ?");
  let n = 0;
  for (const t of tasks) {
    let last: { slot: number; model: string } | null = null;
    for (const m of t.log.matchAll(ANSWER_LINE)) {
      const slot = byName.get(m[1]!.trim());
      if (slot !== undefined) last = { slot, model: m[2]!.trim() };
    }
    if (last) {
      set.run(last.slot, last.model, kindFor(t), t.id);
      n += 1;
    }
  }
  return n;
}
