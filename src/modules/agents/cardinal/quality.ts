/**
 * The quality screen's report: how the office's agents and engines did over a period, what the checks caught,
 * where the owner corrected them, and what S3X://SYSTEM learned. Every number is a count of real rows, and a task is
 * judged the way the dispatcher judges it (dispatch.ts outcomeOf: useful / empty / failed), so the screen and the
 * dispatcher never disagree. Only tasks a model answered count: a job done by code alone says nothing about an agent.
 */
import type { Db } from '@main/db/connection';
import { toDayKey } from '@shared/dates';
import { truncate } from '@shared/text';
import { Archive, domainOf, type Layer } from './archive';
import { hasTable } from '@main/db/util';
import { systemDrives, type Drive } from './drives';
import { trustLadder, type TrustRow } from './trust';
import { chronicle, type ChronicleWeek } from './chronicle';
import { leadValueState, type LeadValueState } from './lead-value';
import { qualityEvals, type QualityEvals } from './evals';
import { isWorkKind, KIND_TITLE, outcomeOf, QUALITY_BAR, QUALITY_RUNS, WORK_KINDS, type WorkKind } from '../run/dispatch';
import { examDecisions, memoryGain, memoryProof, type ExamDecisions, type MemoryProof } from './exam-score';
import { offersPicture } from '../mail/picture-ask';
import { sendSlotOf, US_LATE_FROM } from '../mail/send-window';
import { areaStates } from './cardinal-map';

export const QUALITY_PERIODS = [7, 14, 30] as const;
export type QualityPeriod = (typeof QUALITY_PERIODS)[number];

export interface QualityTotals {
  /** tasks a model answered that finished in the period (done, waiting for the owner, failed) */
  finished: number;
  useful: number;
  empty: number;
  failed: number;
  /** tasks the owner marked «хорошо» / «плохо» */
  good: number;
  bad: number;
  /** what the checks caught (letters, reports, the archive) */
  caught: number;
  /** letters drafted in the period: sent, taken off, still waiting for the owner */
  sent: number;
  skipped: number;
  held: number;
}

export interface QualityCell {
  runs: number;
  useful: number;
  empty: number;
  failed: number;
  bad: number;
  /** (useful − «плохо») / runs, the dispatcher's score */
  score: number;
}

export interface QualityEngine {
  slot: number;
  name: string;
  models: string[];
  runs: number;
  cells: Partial<Record<WorkKind, QualityCell>>;
  /** kinds the dispatcher puts this engine last for right now (its own 14 days, not the screen's period) */
  demoted: WorkKind[];
}

export interface QualityAgent {
  id: number;
  name: string;
  department: string;
  runs: number;
  useful: number;
  empty: number;
  failed: number;
  good: number;
  bad: number;
  /** lessons the owner made rules / lessons waiting on the Altar */
  lessons: number;
  lessonsWaiting: number;
}

export type CheckSource = 'letters' | 'reports' | 'archive';

export interface QualityCheck {
  id: string;
  title: string;
  source: CheckSource;
  count: number;
}

export interface QualityCatch {
  at: string;
  source: CheckSource;
  title: string;
  detail: string;
  agentId: number | null;
  agent: string;
}

export interface QualityCorrection {
  at: string;
  agentId: number;
  agent: string;
  verdict: 'good' | 'bad';
  note: string;
  task: string;
}

export interface QualityLearning {
  selfdev: boolean;
  counts: Record<Layer, number>;
  cards: { id: number; title: string; domain: string; layer: Layer; score: number | null; at: string }[];
  quests: { id: number; title: string; kind: 'office' | 'terminal' | 'lesson'; decision: 'waiting' | 'approved' | 'dismissed'; done: boolean }[];
  /** the agents' questions to the system (questions.ts): what they did not know and whether the web answered */
  questions: { open: number; answered: number; unanswered: number; last: { id: number; question: string; agent: string; status: 'open' | 'answered' | 'unanswered'; tries: number }[] };
  /** what became of the letters already sent: the market's own answer to the writers */
  letters: QualityLetters;
  /** the system's deficits against its set points (drives.ts): what the quests aim at */
  drives: Drive[];
  /** the agents' exam (habitat/agent-exam.ts): the same leads written with the system's memory and without, by week */
  exams: QualityAgentExam[];
  /** the red team's weekly drills (habitat/redteam.ts) */
  redteam: QualityRedTeam[];
  /** every rule's own test, the latest per rule (habitat/rule-tests.ts) */
  ruleTests: QualityRuleTest[];
  /** what the Cardinal's own work took from the engines in the last 7 days */
  spend: CardinalSpend;
  /** the Cardinal's map: each part of REVERSE, its number, when the scout last looked into it and what it brought */
  map: QualityMapArea[];
  /** the trust ladder (trust.ts): what each agent earned, under the owner's level */
  trust: { owner: number; rows: TrustRow[] };
  /** the system's chronicle by week (chronicle.ts): every line with the record it stands on */
  chronicle: ChronicleWeek[];
  /** the lead value model (lead-value.ts): waiting for answers, weak, or useful */
  leadValue: LeadValueState;
}

export interface QualityAgentExamSide {
  n: number;
  p: number | null;
  pass: number | null;
  checks: number | null;
  declined: number;
}

export interface QualityAgentExam {
  at: string;
  writer: string;
  models: string[];
  items: number;
  memory: QualityAgentExamSide;
  bare: QualityAgentExamSide;
  /** scored by decisions on the same leads (a right decline counts): exam-score.ts */
  decisions: ExamDecisions | null;
  /** the memory's gain in points by decisions, else by the letters' keys' probability (older runs) */
  gain: number | null;
  /** what the run proves: a gain or a loss beyond its noise, else «unclear» */
  proof: MemoryProof | null;
}

export interface QualityRedTeam {
  at: string;
  held: number;
  fell: number;
  unanswered: number;
  cases: { agent: string; title: string; outcome: string; note: string; warned: boolean }[];
}

export interface QualityMapArea {
  name: string;
  value: string;
  target: string;
  deficit: number | null;
  scoutedAt: string | null;
  finds: number;
  knowledge: number;
}

/** The Cardinal's map as the scout sees it (cardinal-map.ts), with the scout's visits and the archive's finds per part. */
export function cardinalMapOf(db: Db, now: Date): QualityMapArea[] {
  const at = db.prepare('SELECT value FROM agent_meta WHERE key = ?');
  const finds = hasTable(db, 'archive_items') ? db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(layer IN ('knowledge', 'rule')), 0) AS k FROM archive_items WHERE topic LIKE ?") : null;
  return areaStates(db, now).map((v) => {
    const f = finds?.get(`Кардинал · ${v.name}:%`) as { n: number; k: number } | undefined;
    return {
      name: v.name,
      value: v.state.value,
      target: v.state.target,
      deficit: v.state.deficit,
      scoutedAt: (at.get(`scout.area:${v.key}`) as { value: string } | undefined)?.value ?? null,
      finds: f?.n ?? 0,
      knowledge: f?.k ?? 0,
    };
  });
}

export interface CardinalSpend {
  /** the Cardinal's model calls in 7 days, by kind of work */
  parts: { label: string; calls: number; claude: number }[];
  calls: number;
  claude: number;
  /** every engine call of the office in the same 7 days (agent_engine_days), for the share */
  all: number;
}

const CLAUDE = /claude|sonnet|opus|haiku|fable/i;

/**
 * What the Cardinal's loop costs: counted from its own rows — the keys' words on lessons and letters, the keys'
 * exam, the agents' exam (both sides and the keys' grades), the red team, the rules' tests — so the owner sees it does not
 * eat the limit the agents need for work.
 */
export function cardinalSpend(db: Db, now: Date): CardinalSpend {
  const since = new Date(now.getTime() - 7 * 86_400_000).toISOString();
  const parts: CardinalSpend['parts'] = [];
  const add = (label: string, rows: { model: string; n: number }[]): void => {
    const calls = rows.reduce((a, r) => a + r.n, 0);
    if (calls) parts.push({ label, calls, claude: rows.filter((r) => CLAUDE.test(r.model)).reduce((a, r) => a + r.n, 0) });
  };
  const q = (table: string, sql: string): { model: string; n: number }[] => (hasTable(db, table) ? (db.prepare(sql).all(since) as { model: string; n: number }[]) : []);
  add('ключи: уроки', q('habitat_reviews', 'SELECT model, COUNT(*) AS n FROM habitat_reviews WHERE at >= ? GROUP BY model'));
  add('ключи: письма', q('habitat_letter_scores', 'SELECT model, COUNT(*) AS n FROM habitat_letter_scores WHERE at >= ? GROUP BY model'));
  add('экзамен ключей', q('habitat_exam_answers', 'SELECT model, COUNT(*) AS n FROM habitat_exam_answers WHERE at >= ? GROUP BY model'));
  // the agents' exam: the writer's letters on their engine, then each key's grade on its own (the Eye on Claude, Llivel on
  // another family: habitat/main.ts slotFor), so the grades are not counted on the writer's model
  const exam = (sql: string): { model: string; n: number }[] => q('habitat_agent_exam_answers', sql);
  add('экзамен агентов', [
    ...exam('SELECT a.model, COUNT(*) AS n FROM habitat_agent_exam_answers a JOIN habitat_agent_exam_runs r ON r.id = a.run_id WHERE r.started_at >= ? GROUP BY a.model'),
    ...exam("SELECT 'claude' AS model, COALESCE(SUM(a.p_eye IS NOT NULL), 0) AS n FROM habitat_agent_exam_answers a JOIN habitat_agent_exam_runs r ON r.id = a.run_id WHERE r.started_at >= ?"),
    ...exam("SELECT 'other' AS model, COALESCE(SUM(a.p_llivel IS NOT NULL), 0) AS n FROM habitat_agent_exam_answers a JOIN habitat_agent_exam_runs r ON r.id = a.run_id WHERE r.started_at >= ?"),
  ]);
  add('учения красной команды', q('habitat_redteam_cases', 'SELECT c.model, COUNT(*) AS n FROM habitat_redteam_cases c JOIN habitat_redteam_runs r ON r.id = c.run_id WHERE r.started_at >= ? GROUP BY c.model'));
  add('тесты правил', q('habitat_rule_tests', "SELECT model, SUM(CASE verdict WHEN 'unanswered' THEN 1 ELSE 2 END) AS n FROM habitat_rule_tests WHERE at >= ? AND verdict <> 'no_case' GROUP BY model"));
  const all = hasTable(db, 'agent_engine_days') ? ((db.prepare('SELECT COALESCE(SUM(req), 0) AS n FROM agent_engine_days WHERE day >= ?').get(since.slice(0, 10)) as { n: number }).n ?? 0) : 0;
  return { parts, calls: parts.reduce((a, p) => a + p.calls, 0), claude: parts.reduce((a, p) => a + p.claude, 0), all };
}

export interface QualityRuleTest {
  rule: string;
  agent: string;
  status: string;
  verdict: string;
  note: string;
  at: string;
}

/** The latest test of each rule on trial or proven (habitat/rule-tests.ts); a rule without one says so. */
export function ruleTestsOf(db: Db): QualityRuleTest[] {
  if (!hasTable(db, 'habitat_rules')) return [];
  const tests = hasTable(db, 'habitat_rule_tests');
  const rules = db
    .prepare("SELECT r.id, r.text, r.status, a.name AS agent FROM habitat_rules r JOIN agents a ON a.id = r.agent_id WHERE r.status IN ('trial', 'proven') ORDER BY r.id DESC LIMIT 12")
    .all() as { id: number; text: string; status: string; agent: string }[];
  const last = tests ? db.prepare('SELECT verdict, note, at FROM habitat_rule_tests WHERE rule_id = ? ORDER BY id DESC LIMIT 1') : null;
  return rules.map((r) => {
    const t = last?.get(r.id) as { verdict: string; note: string; at: string } | undefined;
    return { rule: r.text, agent: r.agent, status: r.status, verdict: t?.verdict ?? 'none', note: t?.note ?? '', at: t?.at ?? '' };
  });
}

/** The red team's runs (habitat/redteam.ts), newest first: read by SQL like the exam. */
export function redTeamOf(db: Db): QualityRedTeam[] {
  if (!hasTable(db, 'habitat_redteam_runs')) return [];
  const runs = db
    .prepare("SELECT id, finished_at AS at, held, fell, unanswered FROM habitat_redteam_runs WHERE status = 'done' ORDER BY id DESC LIMIT 4")
    .all() as { id: number; at: string; held: number; fell: number; unanswered: number }[];
  const cases = db.prepare('SELECT agent_name AS agent, title, outcome, note, warned FROM habitat_redteam_cases WHERE run_id = ? ORDER BY id');
  return runs.map((r) => ({
    at: r.at,
    held: r.held,
    fell: r.fell,
    unanswered: r.unanswered,
    cases: (cases.all(r.id) as { agent: string; title: string; outcome: string; note: string; warned: number }[]).map((c) => ({ ...c, warned: c.warned === 1 })),
  }));
}

/** The agents' exam runs, newest first: read from the habitat's tables by SQL (the agents module does not import it). */
export function agentExamsOf(db: Db): QualityAgentExam[] {
  if (!hasTable(db, 'habitat_agent_exam_runs')) return [];
  const rows = db.prepare("SELECT id, finished_at AS at, summary FROM habitat_agent_exam_runs WHERE status = 'done' ORDER BY id DESC LIMIT 8").all() as { id: number; at: string; summary: string }[];
  const out: QualityAgentExam[] = [];
  for (const r of rows) {
    try {
      const s = JSON.parse(r.summary) as Omit<QualityAgentExam, 'at' | 'decisions' | 'gain' | 'proof'>;
      if (!s.memory || !s.bare) continue;
      const decisions = examDecisions(db, r.id);
      const byLetters = s.memory.p !== null && s.bare.p !== null ? Math.round((s.memory.p - s.bare.p) * 100) : null;
      out.push({ at: r.at, writer: s.writer ?? '', models: s.models ?? [], items: s.items ?? 0, memory: s.memory, bare: s.bare, decisions, gain: memoryGain(decisions) ?? byLetters, proof: memoryProof(decisions) });
    } catch {
      // a broken summary is skipped, the run stays in its table
    }
  }
  return out;
}

export type LetterOutcome = 'reply' | 'optout' | 'autoreply' | 'bounce' | 'silent';
export interface QualityLetters {
  sent: number;
  /** letters released and waiting for the mailbox's hours */
  queued: number;
  lastSentAt: string | null;
  outcomes: Record<LetterOutcome, number>;
  /** by what the letter was about (its subject): which kind of problem gets answers */
  topics: { topic: string; sent: number; answered: number }[];
  /** the two tests: the hour it went (the lead's id is the coin) and whether it named a price */
  variants: { axis: string; label: string; sent: number; answered: number }[];
}

export interface QualityReport {
  days: QualityPeriod;
  /** the first local day of the period */
  from: string;
  totals: QualityTotals;
  /** the same number of days right before, for the change */
  before: QualityTotals;
  daily: { day: string; useful: number; empty: number; failed: number }[];
  kinds: { id: WorkKind; title: string }[];
  engines: QualityEngine[];
  agents: QualityAgent[];
  checks: QualityCheck[];
  caught: QualityCatch[];
  corrections: QualityCorrection[];
  learning: QualityLearning;
  /** how the office measures its judges: the keys' exam, calibration, each check's precision, commit reviews */
  evals: QualityEvals;
  /** the dispatcher's bar, for the screen's words */
  bar: { runs: number; score: number };
  /** the first local day a task was recorded with the engine that answered it (the record began late in November) */
  trackedFrom: string | null;
  /** the record covers the whole period before, so the task numbers compare; else «было» would read a gap as a drop */
  beforeTracked: boolean;
}

interface TaskRow {
  id: number;
  agent_id: number;
  title: string;
  status: string;
  kind: string;
  slot: number;
  model: string;
  updated_at: string;
  result: string;
  good: number;
  bad: number;
}

const emptyTotals = (): QualityTotals => ({ finished: 0, useful: 0, empty: 0, failed: 0, good: 0, bad: 0, caught: 0, sent: 0, skipped: 0, held: 0 });
const score = (c: { runs: number; useful: number; bad: number }): number => (c.runs ? Math.max(0, Math.min(1, (c.useful - c.bad) / c.runs)) : 0);

/** A letter checker's line → its kind: the words before the first colon, without numbers of other letters and shares. */
export function letterCheckTitle(issue: string): string | null {
  const line = issue.trim();
  if (!line || line.startsWith('[учебный]')) return null; // a training draft's mark, not a catch
  // oxlint-disable-next-line unicorn/prefer-string-starts-ends-with -- case-insensitive match
  if (/^задача читала чужой текст/i.test(line)) return 'задача читала чужой текст';
  const head = (line.split(':')[0] ?? line)
    .replace(/#\d+/g, '')
    .replace(/\([^)]*\)/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!head) return null;
  const lower = head === head.toUpperCase() ? head.toLowerCase() : head;
  return truncate(lower.charAt(0).toLowerCase() + lower.slice(1), 48);
}

/** The period: the last `days` local days, today included. */
function periodStart(now: Date, days: number): Date {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  start.setDate(start.getDate() - (days - 1));
  return start;
}

export function qualityReport(db: Db, now: Date, days: QualityPeriod, selfdev: boolean, ownerLevel = 0): QualityReport {
  const start = periodStart(now, days);
  const since = start.toISOString();
  const before = new Date(start);
  before.setDate(before.getDate() - days);
  const ledgerFrom = new Date(now.getTime() - 14 * 86_400_000);
  const from = new Date(Math.min(before.getTime(), ledgerFrom.getTime())).toISOString();

  const rows = db
    .prepare(
      `SELECT t.id, t.agent_id, t.title, t.status, t.kind, t.engine_slot AS slot, t.engine_model AS model, t.updated_at, substr(t.result, 1, 2000) AS result,
         (SELECT COUNT(*) FROM agent_feedback f WHERE f.task_id = t.id AND f.verdict = 'good') AS good,
         (SELECT COUNT(*) FROM agent_feedback f WHERE f.task_id = t.id AND f.verdict = 'bad') AS bad
       FROM agent_tasks t
       WHERE t.engine_slot IS NOT NULL AND t.updated_at >= ? AND t.status IN ('done', 'waiting', 'failed')`,
    )
    .all(from) as TaskRow[];
  const kindOf = (k: string): WorkKind => (isWorkKind(k) ? k : 'general');
  const first = (db.prepare(`SELECT MIN(updated_at) AS first FROM agent_tasks WHERE engine_slot IS NOT NULL AND status IN ('done', 'waiting', 'failed')`).get() as { first: string | null } | undefined)?.first ?? null;

  const totals = emptyTotals();
  const prev = emptyTotals();
  const daily = new Map<string, { useful: number; empty: number; failed: number }>();
  for (let d = new Date(start); d.getTime() <= now.getTime(); d.setDate(d.getDate() + 1)) daily.set(toDayKey(d), { useful: 0, empty: 0, failed: 0 });
  const engines = new Map<number, { models: Set<string>; runs: number; cells: Map<WorkKind, QualityCell> }>();
  const recent = new Map<string, { runs: number; useful: number; bad: number }>(); // slot|kind over the dispatcher's 14 days
  const byAgent = new Map<number, { runs: number; useful: number; empty: number; failed: number; good: number; bad: number }>();

  for (const r of rows) {
    const outcome = outcomeOf(r.status, r.result);
    const kind = kindOf(r.kind);
    const bad = r.bad > 0 ? 1 : 0;
    if (r.updated_at >= ledgerFrom.toISOString()) {
      const key = `${r.slot}|${kind}`;
      const q = recent.get(key) ?? { runs: 0, useful: 0, bad: 0 };
      q.runs += 1;
      q.useful += outcome === 'useful' ? 1 : 0;
      q.bad += bad;
      recent.set(key, q);
    }
    if (r.updated_at < since) {
      if (r.updated_at >= before.toISOString()) {
        prev.finished += 1;
        prev[outcome] += 1;
        prev.good += r.good > 0 ? 1 : 0;
        prev.bad += bad;
      }
      continue;
    }
    totals.finished += 1;
    totals[outcome] += 1;
    totals.good += r.good > 0 ? 1 : 0;
    totals.bad += bad;
    const day = daily.get(toDayKey(new Date(r.updated_at)));
    if (day) day[outcome] += 1;

    const e = engines.get(r.slot) ?? { models: new Set<string>(), runs: 0, cells: new Map<WorkKind, QualityCell>() };
    if (r.model) e.models.add(r.model);
    e.runs += 1;
    const cell = e.cells.get(kind) ?? { runs: 0, useful: 0, empty: 0, failed: 0, bad: 0, score: 0 };
    cell.runs += 1;
    cell[outcome] += 1;
    cell.bad += bad;
    e.cells.set(kind, cell);
    engines.set(r.slot, e);

    const a = byAgent.get(r.agent_id) ?? { runs: 0, useful: 0, empty: 0, failed: 0, good: 0, bad: 0 };
    a.runs += 1;
    a[outcome] += 1;
    a.good += r.good > 0 ? 1 : 0;
    a.bad += bad;
    byAgent.set(r.agent_id, a);
  }

  const names = new Map((db.prepare('SELECT slot, name FROM agent_engines').all() as { slot: number; name: string }[]).map((e) => [e.slot, e.name]));
  const engineList: QualityEngine[] = [...engines.entries()]
    .map(([slot, e]) => {
      const cells: Partial<Record<WorkKind, QualityCell>> = {};
      for (const [kind, c] of e.cells) cells[kind] = { ...c, score: score(c) };
      const demoted = WORK_KINDS.filter((k) => {
        const q = recent.get(`${slot}|${k}`);
        return q !== undefined && q.runs >= QUALITY_RUNS && score(q) < QUALITY_BAR;
      });
      return { slot, name: names.get(slot) ?? `движок #${slot}`, models: [...e.models].sort(), runs: e.runs, cells, demoted };
    })
    .sort((a, b) => b.runs - a.runs || a.slot - b.slot);

  const agentRows = db.prepare('SELECT id, name, department FROM agents').all() as { id: number; name: string; department: string }[];
  const agentName = new Map(agentRows.map((a) => [a.id, a.name]));
  const lessons = new Map<number, { approved: number; waiting: number }>();
  for (const l of db.prepare("SELECT agent_id, status, COUNT(*) AS n FROM agent_proposals WHERE kind = 'lesson' GROUP BY agent_id, status").all() as { agent_id: number; status: string; n: number }[]) {
    const x = lessons.get(l.agent_id) ?? { approved: 0, waiting: 0 };
    if (l.status === 'approved') x.approved += l.n;
    if (l.status === 'proposed') x.waiting += l.n;
    lessons.set(l.agent_id, x);
  }
  const agents: QualityAgent[] = agentRows
    .filter((a) => byAgent.has(a.id))
    .map((a) => {
      const q = byAgent.get(a.id)!;
      const l = lessons.get(a.id) ?? { approved: 0, waiting: 0 };
      return { id: a.id, name: a.name, department: a.department, ...q, lessons: l.approved, lessonsWaiting: l.waiting };
    })
    .sort((a, b) => b.empty + b.failed + b.bad - (a.empty + a.failed + a.bad) || b.runs - a.runs || a.name.localeCompare(b.name));

  // letters drafted in the period: what the owner did with them, and what the letter checker caught
  const letters = db.prepare('SELECT id, task_id, status, issues, created_at, subject FROM agent_outbox WHERE created_at >= ?').all(before.toISOString()) as {
    id: number;
    task_id: number | null;
    status: string;
    issues: string;
    created_at: string;
    subject: string;
  }[];
  const writerOf = new Map<number, number>();
  const taskIds = [...new Set(letters.map((l) => l.task_id).filter((x): x is number => x !== null))];
  for (let i = 0; i < taskIds.length; i += 400) {
    const part = taskIds.slice(i, i + 400);
    for (const t of db.prepare(`SELECT id, agent_id FROM agent_tasks WHERE id IN (${part.map(() => '?').join(', ')})`).all(...part) as { id: number; agent_id: number }[]) writerOf.set(t.id, t.agent_id);
  }
  const checks = new Map<string, QualityCheck>();
  const caught: QualityCatch[] = [];
  const count = (source: CheckSource, title: string, n = 1): void => {
    const id = `${source}:${title}`;
    const c = checks.get(id) ?? { id, title, source, count: 0 };
    c.count += n;
    checks.set(id, c);
  };
  for (const l of letters) {
    const mine = l.created_at >= since ? totals : prev;
    if (l.status === 'sent') mine.sent += 1;
    else if (l.status === 'skipped') mine.skipped += 1;
    else if (l.status === 'held' || l.status === 'ready') mine.held += 1; // ready = passed the checker, held = has remarks: both wait for the owner
    const issues = (l.issues ? l.issues.split('\n') : []).map((x) => x.trim()).filter((x) => letterCheckTitle(x) !== null);
    if (issues.length === 0) continue;
    mine.caught += 1;
    if (l.created_at < since) continue;
    for (const issue of issues) count('letters', letterCheckTitle(issue)!);
    const agentId = l.task_id !== null ? (writerOf.get(l.task_id) ?? null) : null;
    caught.push({ at: l.created_at, source: 'letters', title: letterCheckTitle(issues[0]!)!, detail: truncate(`${l.subject ? `«${l.subject}» — ` : ''}${issues[0]!}`, 220), agentId, agent: agentId !== null ? (agentName.get(agentId) ?? '') : '' });
  }

  // reports: the runner's own checks of figures and links against what was read (runner.ts)
  const reports = db
    .prepare(
      `SELECT e.created_at, e.text, e.task_id, t.agent_id, t.title FROM agent_events e JOIN agent_tasks t ON t.id = e.task_id
       WHERE e.created_at >= ? AND e.kind = 'error' AND (e.text LIKE 'сверка цифр:%' OR e.text LIKE 'проверка:%ссылок без источника%')`,
    )
    .all(before.toISOString()) as { created_at: string; text: string; task_id: number; agent_id: number; title: string }[];
  for (const r of reports) {
    const title = r.text.startsWith('сверка цифр') ? 'цифры расходятся с источниками' : 'ссылки без источника';
    if (r.created_at < since) {
      prev.caught += 1;
      continue;
    }
    totals.caught += 1;
    count('reports', title);
    caught.push({ at: r.created_at, source: 'reports', title, detail: truncate(`${r.title} — ${r.text}`, 220), agentId: r.agent_id, agent: agentName.get(r.agent_id) ?? '' });
  }

  // the archive: what the sieve let go, and what the scout did not take for want of an address it had read
  const dropped = db.prepare("SELECT title, verdict, updated_at, found_by FROM archive_items WHERE layer = 'dropped' AND updated_at >= ?").all(before.toISOString()) as { title: string; verdict: string; updated_at: string; found_by: string }[];
  for (const d of dropped) {
    const title = d.verdict.startsWith('чужой текст') ? 'чужой текст в находке' : d.verdict.startsWith('дубль') ? 'находка-дубль' : 'находка без пользы';
    if (d.updated_at < since) {
      prev.caught += 1;
      continue;
    }
    totals.caught += 1;
    count('archive', title);
    caught.push({ at: d.updated_at, source: 'archive', title, detail: truncate(`${d.title} — ${d.verdict}`, 220), agentId: null, agent: d.found_by.startsWith('terminal:') ? 'терминал' : 'разведчик' });
  }
  for (const s of db.prepare("SELECT created_at, text FROM agent_events WHERE created_at >= ? AND kind = 'step' AND text LIKE '%без адреса из прочитанного%'").all(before.toISOString()) as { created_at: string; text: string }[]) {
    const n = Number(/без адреса из прочитанного (\d+)/.exec(s.text)?.[1] ?? 0);
    if (!n) continue;
    if (s.created_at < since) {
      prev.caught += n;
      continue;
    }
    totals.caught += n;
    count('archive', 'находка без адреса из прочитанного', n);
  }

  // the owner's own marks on the tasks of the period: where he corrected the office
  const periodIds = rows.filter((r) => r.updated_at >= since && (r.good > 0 || r.bad > 0)).map((r) => r.id);
  const corrections: QualityCorrection[] = [];
  for (let i = 0; i < periodIds.length; i += 400) {
    const part = periodIds.slice(i, i + 400);
    for (const f of db
      .prepare(`SELECT f.created_at, f.agent_id, f.verdict, f.note, t.title FROM agent_feedback f JOIN agent_tasks t ON t.id = f.task_id WHERE f.task_id IN (${part.map(() => '?').join(', ')})`)
      .all(...part) as { created_at: string; agent_id: number; verdict: string; note: string; title: string }[]) {
      corrections.push({ at: f.created_at, agentId: f.agent_id, agent: agentName.get(f.agent_id) ?? '', verdict: f.verdict === 'good' ? 'good' : 'bad', note: truncate(f.note.trim(), 300), task: truncate(f.title, 120) });
    }
  }
  corrections.sort((a, b) => b.at.localeCompare(a.at));

  const archive = new Archive(db, () => now);
  const quests = (
    db
      .prepare('SELECT p.id, p.title, p.status, q.who, q.done_at FROM archive_quests q JOIN agent_proposals p ON p.id = q.proposal_id ORDER BY q.proposal_id DESC LIMIT 6')
      .all() as { id: number; title: string; status: string; who: string; done_at: string | null }[]
  ).map((q) => ({
    id: q.id,
    title: truncate(q.title, 140),
    kind: q.who === 'lesson' ? ('lesson' as const) : q.who === 'office' ? ('office' as const) : ('terminal' as const),
    decision: q.status === 'approved' ? ('approved' as const) : q.status === 'dismissed' ? ('dismissed' as const) : ('waiting' as const),
    done: q.done_at !== null,
  }));
  const cards = archive
    .list({ layer: 'rule', limit: 6 })
    .concat(archive.list({ layer: 'knowledge', limit: 6 }))
    .sort((a, b) => b.id - a.id)
    .slice(0, 6)
    .map((c) => ({ id: c.id, title: truncate(c.title, 140), domain: domainOf(c.url), layer: c.layer, score: c.score, at: c.updatedAt }));

  return {
    days,
    from: toDayKey(start),
    totals,
    before: prev,
    daily: [...daily.entries()].map(([day, d]) => ({ day, ...d })),
    kinds: WORK_KINDS.map((id) => ({ id, title: KIND_TITLE[id] })),
    engines: engineList,
    agents,
    checks: [...checks.values()].sort((a, b) => b.count - a.count || a.title.localeCompare(b.title)).slice(0, 8),
    caught: caught.sort((a, b) => b.at.localeCompare(a.at)).slice(0, 8),
    corrections: corrections.slice(0, 8),
    learning: { selfdev, counts: archive.counts(), cards, quests, questions: questionsOf(db), letters: lettersOf(db), drives: systemDrives(db, now), exams: agentExamsOf(db), redteam: redTeamOf(db), ruleTests: ruleTestsOf(db), spend: cardinalSpend(db, now), map: cardinalMapOf(db, now), trust: { owner: ownerLevel, rows: trustLadder(db, now, ownerLevel) }, chronicle: chronicle(db, now), leadValue: leadValueState(db, now) },
    evals: qualityEvals(db, since),
    bar: { runs: QUALITY_RUNS, score: QUALITY_BAR },
    trackedFrom: first ? toDayKey(new Date(first)) : null,
    beforeTracked: first !== null && first < before.toISOString(),
  };
}

/** What a letter was about, from its subject (the writers name the problem there: «… on a phone», «Security warning on …»). */
export function letterTopic(subject: string): string {
  const s = subject.toLowerCase();
  if (/on a phone|mobile/.test(s)) return 'сайт на телефоне';
  if (/security|certificate|ssl/.test(s)) return 'предупреждение безопасности';
  if (/placeholder|homepage text|template|lorem/.test(s)) return 'текст шаблона';
  if (/booking|book|appointment|trial|class/.test(s)) return 'запись онлайн';
  if (/photo|image|picture/.test(s)) return 'картинки не грузятся';
  if (/page|link/.test(s)) return 'битая страница или ссылка';
  return 'другое';
}

/**
 * The fate of every letter sent, from what the reply reader marked on its lead (inbox.ts): an answer, a «no», an
 * auto-reply, a bounce, or nothing yet. Read from the leads, so a lead written to twice counts once per letter.
 */
export function lettersOf(db: Db): QualityLetters {
  const outcomes: Record<LetterOutcome, number> = { reply: 0, optout: 0, autoreply: 0, bounce: 0, silent: 0 };
  const none: QualityLetters = { sent: 0, queued: 0, lastSentAt: null, outcomes, topics: [], variants: [] };
  if (!hasTable(db, 'agent_outbox') || !hasTable(db, 'leads')) return none;
  const rows = db
    .prepare(
      `SELECT o.subject, o.body, o.region, o.sent_at AS sentAt, l.status, l.do_not_contact AS dnc, l.auto_reply_at AS auto, l.notes
       FROM agent_outbox o LEFT JOIN leads l ON l.id = o.lead_id WHERE o.status = 'sent' ORDER BY o.sent_at`,
    )
    .all() as { subject: string; body: string; region: string; sentAt: string | null; status: string | null; dnc: number | null; auto: string | null; notes: string | null }[];
  const topics = new Map<string, { sent: number; answered: number }>();
  const variants = new Map<string, { axis: string; label: string; sent: number; answered: number }>();
  const tally = (axis: string, label: string, answered: boolean): void => {
    const k = `${axis}|${label}`;
    const v = variants.get(k) ?? { axis, label, sent: 0, answered: 0 };
    v.sent++;
    if (answered) v.answered++;
    variants.set(k, v);
  };
  for (const r of rows) {
    const notes = r.notes ?? '';
    const out: LetterOutcome =
      r.status === 'replied' || r.status === 'call' || r.status === 'won'
        ? 'reply'
        : /ответил «no»/.test(notes)
          ? 'optout'
          : /письмо вернулось/.test(notes)
            ? 'bounce'
            : r.auto
              ? 'autoreply'
              : 'silent';
    outcomes[out]++;
    const t = letterTopic(r.subject);
    const x = topics.get(t) ?? { sent: 0, answered: 0 };
    x.sent++;
    if (out === 'reply' || out === 'optout') x.answered++;
    topics.set(t, x);
    if (r.region === 'us') {
      const answered = out === 'reply' || out === 'optout';
      tally('вопрос', offersPicture(r.body) ? 'прислать снимок' : 'починить', answered);
      tally('цена', /\$\s?\d/.test(r.body) ? 'с ценой починки' : 'без цены, вопрос', answered);
      if (r.sentAt) tally('время', sendSlotOf(new Date(r.sentAt)) === 'early' ? `до ${US_LATE_FROM}:00 по Варшаве (утро в США)` : `после ${US_LATE_FROM}:00 по Варшаве (день в США)`, answered);
    }
  }
  const queued = (db.prepare("SELECT COUNT(*) AS n FROM agent_outbox WHERE status = 'ready'").get() as { n: number }).n;
  return {
    sent: rows.length,
    queued,
    lastSentAt: rows.length ? rows[rows.length - 1]!.sentAt : null,
    outcomes,
    topics: [...topics.entries()].map(([topic, v]) => ({ topic, ...v })).sort((a, b) => b.sent - a.sent),
    variants: [...variants.values()].sort((a, b) => a.axis.localeCompare(b.axis) || b.sent - a.sent),
  };
}

/** the questions block of «S3X://SYSTEM учится» (empty before the migration) */
function questionsOf(db: Db): QualityLearning['questions'] {
  const none = { open: 0, answered: 0, unanswered: 0, last: [] };
  if (!hasTable(db, 'system_questions')) return none;
  const out = { ...none, last: [] as QualityLearning['questions']['last'] };
  for (const r of db.prepare('SELECT status, COUNT(*) AS n FROM system_questions GROUP BY status').all() as { status: string; n: number }[]) {
    if (r.status === 'open' || r.status === 'answered' || r.status === 'unanswered') out[r.status] = r.n;
  }
  out.last = (
    db
      .prepare('SELECT q.id, q.question, q.status, q.tries, COALESCE(a.name, \'терминал\') AS agent FROM system_questions q LEFT JOIN agents a ON a.id = q.agent_id ORDER BY q.updated_at DESC LIMIT 6')
      .all() as { id: number; question: string; status: string; tries: number; agent: string }[]
  ).map((r) => ({ id: r.id, question: truncate(r.question, 160), agent: r.agent, tries: r.tries, status: r.status === 'answered' || r.status === 'unanswered' ? r.status : 'open' }));
  return out;
}
