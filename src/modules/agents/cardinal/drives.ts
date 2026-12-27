/**
 * The state of S3X://SYSTEM as deficits against set points: drives are homeostatic gaps from targets, not wishes a
 * model makes up. Code reads every number
 * from the records; a model never reports its own progress here. The quests of the headquarters aim at the biggest
 * deficits first. No drive is about the system keeping itself alive or its own «value».
 *
 *   competence  — the letters the reviewer let go out of those he decided (target 55 %, the plan's four-week goal)
 *   outcome     — the world's answer: replies to the letters sent (target 2 %)
 *   curiosity   — checked knowledge and answered questions of the week (target 3)
 *   coherence   — rules under question, rules the agents broke again, broken jobs (target 0)
 *   calibration — how often the review keys agree with the owner on the exam (target 80 %, the gate)
 *   energy      — Claude's requests of yesterday against the day's cap: a budget, not a goal
 */
import { BROKEN_SQL } from '@main/core/health';
import type { Db } from '@main/db/connection';
import { hasTable } from '@main/db/util';
import { pluralRu } from '@shared/text';
import { lettersOf } from './letters-fate';

export const DRIVE_IDS = ['competence', 'outcome', 'curiosity', 'coherence', 'calibration', 'energy'] as const;
export type DriveId = (typeof DRIVE_IDS)[number];

export interface Drive {
  id: DriveId;
  title: string;
  /** the measured value as shown («12 из 30», «0 %») */
  value: string;
  target: string;
  /** 0 = at the set point, 1 = as far from it as it goes; null = not enough records to say */
  deficit: number | null;
  /** the deficit a week ago (from the daily snapshot), when there is one */
  before: number | null;
  /** what the numbers stand on */
  note: string;
  /** what kind of quest closes it */
  quest: string;
}

const DAY = 86_400_000;
const pct = (v: number): string => `${Math.round(v * 100)}\u202f%`;
const clamp = (v: number): number => Math.max(0, Math.min(1, v));
const count = (db: Db, sql: string, ...args: unknown[]): number => (db.prepare(sql).get(...args) as { n: number } | undefined)?.n ?? 0;

export const COMPETENCE_TARGET = 0.55;
export const OUTCOME_TARGET = 0.02;
export const CURIOSITY_TARGET = 3;
export const CALIBRATION_TARGET = 0.8;

/** The last finished exam of the review keys: how often they agreed with the owner, on how many questions. */
export function keysExam(db: Db): { agree: number | null; brier: number | null; n: number; at: string | null } {
  const run = hasTable(db, 'habitat_exam_runs')
    ? (db.prepare("SELECT summary, finished_at AS at FROM habitat_exam_runs WHERE status = 'done' ORDER BY id DESC LIMIT 1").get() as { summary: string; at: string | null } | undefined)
    : undefined;
  try {
    const pair = (JSON.parse(run?.summary || '{}') as { pair?: { n?: number; agree?: number | null; brier?: number | null } }).pair;
    return { agree: typeof pair?.agree === 'number' ? pair.agree : null, brier: typeof pair?.brier === 'number' ? pair.brier : null, n: pair?.n ?? 0, at: run?.at ?? null };
  } catch {
    return { agree: null, brier: null, n: 0, at: run?.at ?? null };
  }
}

export function systemDrives(db: Db, now: Date): Drive[] {
  const iso = (days: number): string => new Date(now.getTime() - days * DAY).toISOString();
  const out: Omit<Drive, 'before'>[] = [];

  if (hasTable(db, 'agent_outbox')) {
    const rows = db.prepare("SELECT status, COUNT(*) AS n FROM agent_outbox WHERE created_at >= ? AND status IN ('sent', 'ready', 'skipped') GROUP BY status").all(iso(30)) as { status: string; n: number }[];
    const yes = rows.filter((r) => r.status !== 'skipped').reduce((a, r) => a + r.n, 0);
    const no = rows.find((r) => r.status === 'skipped')?.n ?? 0;
    const decided = yes + no;
    const rate = decided ? yes / decided : 0;
    out.push({
      id: 'competence',
      title: 'компетентность',
      value: decided ? `${pct(rate)} (${yes} из ${decided})` : '—',
      target: `≥ ${pct(COMPETENCE_TARGET)}`,
      deficit: decided >= 5 ? clamp((COMPETENCE_TARGET - rate) / COMPETENCE_TARGET) : null,
      note: decided ? `письма за 30 дней: пропущено к отправке ${yes}, снято ${no}` : 'за 30 дней писем не решали',
      quest: 'разобрать, за что снимают письма, и поправить автора',
    });
  }

  if (hasTable(db, 'agent_outbox') && hasTable(db, 'leads')) {
    const l = lettersOf(db);
    const answered = l.outcomes.reply;
    const rate = l.sent ? answered / l.sent : 0;
    out.push({
      id: 'outcome',
      title: 'отдача мира',
      value: l.sent ? `${pct(rate)} (${answered} из ${l.sent})` : '—',
      target: `≥ ${pct(OUTCOME_TARGET)}`,
      deficit: l.sent >= 30 ? clamp(1 - rate / OUTCOME_TARGET) : null,
      note: l.sent ? `ответили ${answered}, «нет» ${l.outcomes.optout}, автоответ ${l.outcomes.autoreply}, вернулось ${l.outcomes.bounce}, тишина ${l.outcomes.silent}` : 'писем ещё не отправляли',
      quest: 'выяснить, почему не отвечают: предложение, тема, первые строки, адресаты',
    });
  }

  if (hasTable(db, 'archive_items')) {
    const known = count(db, "SELECT COUNT(*) AS n FROM archive_items WHERE layer IN ('knowledge', 'checked', 'rule') AND created_at >= ?", iso(7));
    const answered = hasTable(db, 'system_questions') ? count(db, "SELECT COUNT(*) AS n FROM system_questions WHERE status = 'answered' AND updated_at >= ?", iso(7)) : 0;
    const n = known + answered;
    out.push({
      id: 'curiosity',
      title: 'любопытство',
      value: String(n),
      target: `≥ ${CURIOSITY_TARGET} за неделю`,
      deficit: clamp(1 - n / CURIOSITY_TARGET),
      note: `за 7 дней проверенных находок ${known}, отвечено вопросов агентов ${answered}`,
      quest: 'дать разведчику темы, которых системе не хватает',
    });
  }

  {
    const doubt = hasTable(db, 'habitat_rules') ? count(db, "SELECT COUNT(*) AS n FROM habitat_rules WHERE status = 'trial' AND decided_by = 'guard'") : 0;
    const repeats = hasTable(db, 'habitat_rules') ? count(db, "SELECT COUNT(*) AS n FROM habitat_rules WHERE status IN ('trial', 'proven') AND repeats > 0 AND repeat_at >= ?", iso(14)) : 0;
    const broken = count(db, `SELECT COUNT(*) AS n FROM job_health WHERE ${BROKEN_SQL}`);
    const n = doubt + repeats + broken;
    out.push({
      id: 'coherence',
      title: 'связность',
      value: String(n),
      target: '0',
      deficit: clamp(n / 3),
      note: `правил под вопросом ${doubt}, правил, при которых ошибка повторилась за 14 дней, ${repeats}, сломанных задач ${broken}`,
      quest: 'починить сломанное и разобрать правила, которые не держатся',
    });
  }

  if (hasTable(db, 'habitat_exam_runs')) {
    const { agree, brier, n, at } = keysExam(db);
    out.push({
      id: 'calibration',
      title: 'честность проверки',
      value: agree === null ? '—' : pct(agree),
      target: `≥ ${pct(CALIBRATION_TARGET)}`,
      deficit: agree === null ? null : clamp((CALIBRATION_TARGET - agree) / CALIBRATION_TARGET),
      note: agree === null ? 'экзамена ключей ещё не было' : `экзамен ключей ${at?.slice(0, 10) ?? ''}: совпали с тобой на ${n} ${pluralRu(n, 'вопросе', 'вопросах', 'вопросах')}${brier !== null ? `, Брайер ${brier.toFixed(2)}` : ''}`,
      quest: 'показать ключам, где они ошиблись, и пересобрать вопросы экзамена',
    });
  }

  {
    const day = iso(1).slice(0, 10);
    const engines = hasTable(db, 'agent_engines')
      ? (db.prepare("SELECT slot, req_cap AS cap FROM agent_engines WHERE enabled = 1 AND (name LIKE 'Claude%' OR model IN ('sonnet', 'opus', 'haiku'))").all() as { slot: number; cap: number }[])
      : [];
    const cap = engines.reduce((a, e) => a + (e.cap || 0), 0);
    const used = engines.reduce((a, e) => a + count(db, 'SELECT req AS n FROM agent_engine_days WHERE day = ? AND slot = ?', day, e.slot), 0);
    out.push({
      id: 'energy',
      title: 'энергия',
      value: cap ? `${used} из ${cap}` : String(used),
      target: 'запас ≥ 20 %',
      deficit: cap ? clamp((used / cap - 0.8) / 0.2) : null,
      note: `запросов Claude вчера ${used}${cap ? ` при потолке ${cap}` : ''}: это бюджет, не цель — при нехватке квесты дешевле`,
      quest: 'перенести работу на бесплатные движки',
    });
  }

  // a week ago, from the daily snapshot
  const past = new Map<string, number | null>();
  if (hasTable(db, 'system_drives'))
    for (const r of db.prepare('SELECT drive, deficit FROM system_drives WHERE day = ?').all(iso(7).slice(0, 10)) as { drive: string; deficit: number | null }[]) past.set(r.drive, r.deficit);
  return out.map((d) => ({ ...d, before: past.get(d.id) ?? null }));
}

/** The day's snapshot, once a day: the trend the screen and the quests compare with. */
export function snapshotDrives(db: Db, now: Date, drives: readonly Drive[]): void {
  if (!hasTable(db, 'system_drives')) return;
  const day = now.toISOString().slice(0, 10);
  const put = db.prepare('INSERT OR IGNORE INTO system_drives (day, drive, deficit, value) VALUES (?, ?, ?, ?)');
  for (const d of drives) put.run(day, d.id, d.deficit, d.value);
}

/** The deficits a quest should aim at: the biggest first, energy left out (it is a budget). */
export function questDeficits(drives: readonly Drive[], limit = 3): Drive[] {
  return drives
    .filter((d) => d.id !== 'energy' && d.deficit !== null && d.deficit >= 0.25)
    .sort((a, b) => (b.deficit ?? 0) - (a.deficit ?? 0))
    .slice(0, limit);
}

export function drivesText(drives: readonly Drive[]): string {
  return drives
    .map((d) => `- ${d.title}: ${d.value} (уставка ${d.target}; дефицит ${d.deficit === null ? 'мало данных' : pct(d.deficit)}${d.before !== null && d.deficit !== null ? `, неделю назад ${pct(d.before)}` : ''}) — ${d.note}`)
    .join('\n');
}
