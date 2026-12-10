/**
 * The quality screen's report (10.12): how the office's agents and engines did over a period, what the checks caught,
 * where the owner corrected them, and what S3X://SYSTEM learned. Every number is a count of real rows, and a task is
 * judged the way the dispatcher judges it (dispatch.ts outcomeOf: useful / empty / failed), so the screen and the
 * dispatcher never disagree. Only tasks a model answered count: a job done by code alone says nothing about an agent.
 */
import type { Db } from '@main/db/connection';
import { toDayKey } from '@shared/dates';
import { truncate } from '@shared/text';
import { Archive, domainOf, type Layer } from './archive';
import { isWorkKind, KIND_TITLE, outcomeOf, QUALITY_BAR, QUALITY_RUNS, WORK_KINDS, type WorkKind } from './dispatch';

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

export function qualityReport(db: Db, now: Date, days: QualityPeriod, selfdev: boolean): QualityReport {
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
    learning: { selfdev, counts: archive.counts(), cards, quests },
    bar: { runs: QUALITY_RUNS, score: QUALITY_BAR },
    trackedFrom: first ? toDayKey(new Date(first)) : null,
    beforeTracked: first !== null && first < before.toISOString(),
  };
}
