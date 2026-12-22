/**
 * The case a rule was made against («у каждого правила свой тест»). When a run goes wrong and a lesson is drafted,
 * the run is frozen here: what the agent was asked, what its tools returned, the pages it read and what it answered.
 * The habitat replays the case weekly with the rule and without it (habitat/rule-tests.ts). Rules born before this have
 * no frozen case: the next run of their agent becomes their case.
 */
import type { Db } from '@main/db/connection';
import { hasTable } from '@main/db/util';
import type { SourcePage } from '../run/fact-check';

export const CASE_ASK_MAX = 30_000;
export const CASE_MATERIALS_MAX = 60_000;
const PAGE_TEXT_MAX = 8_000;
const PAGES_MAX = 12;

export interface LessonCase {
  taskId: number;
  agentId: number;
  /** what went wrong (the lesson's «why»), empty for a run frozen only to give an older rule its case */
  what: string;
  ask: string;
  materials: string;
  pages: SourcePage[];
  answer: string;
  createdAt: string;
}

const cut = (s: string, max: number): string => (s.length > max ? `${s.slice(0, max)}\n…(обрезано)` : s);

export function freezeCase(db: Db, c: Omit<LessonCase, 'createdAt'>, at: string): void {
  if (!hasTable(db, 'agent_lesson_cases')) return;
  const pages = c.pages.slice(0, PAGES_MAX).map((p) => ({ n: p.n, url: p.url, text: p.text.slice(0, PAGE_TEXT_MAX) }));
  db.prepare('INSERT OR REPLACE INTO agent_lesson_cases (task_id, agent_id, what, ask, materials, pages, answer, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
    c.taskId,
    c.agentId,
    c.what,
    cut(c.ask, CASE_ASK_MAX),
    cut(c.materials, CASE_MATERIALS_MAX),
    JSON.stringify(pages),
    c.answer.slice(0, 6000),
    at,
  );
}

/** the log line of a run whose recipe did the whole work (agents/run/runner.ts) */
export const NO_MODEL_LOG = 'готово без языковой модели';

/**
 * An agent whose work code does with no model (a recipe answers all of it): a rule on its card is read by nobody, so it
 * cannot help or be tested — such a lesson is a change to the code. Judged by its last finished runs, at least two.
 */
export function modelFree(db: Db, agentId: number): boolean {
  if (!hasTable(db, 'agent_tasks')) return false;
  const runs = db.prepare("SELECT log FROM agent_tasks WHERE agent_id = ? AND status IN ('done', 'waiting') ORDER BY id DESC LIMIT 3").all(agentId) as { log: string | null }[];
  return runs.length >= 2 && runs.every((r) => (r.log ?? '').includes(NO_MODEL_LOG));
}

/** An agent with a rule on trial or proven, and no case of its own yet: its next run is frozen for the rule's test. */
export function needsCase(db: Db, agentId: number): boolean {
  if (!hasTable(db, 'agent_lesson_cases') || !hasTable(db, 'habitat_rules')) return false;
  const rule = db.prepare("SELECT 1 FROM habitat_rules WHERE agent_id = ? AND status IN ('trial', 'proven') LIMIT 1").get(agentId);
  if (!rule) return false;
  return !db.prepare('SELECT 1 FROM agent_lesson_cases WHERE agent_id = ? LIMIT 1').get(agentId);
}

interface CaseRow {
  task_id: number;
  agent_id: number;
  what: string;
  ask: string;
  materials: string;
  pages: string;
  answer: string;
  created_at: string;
}

const toCase = (r: CaseRow): LessonCase => {
  let pages: SourcePage[] = [];
  try {
    const parsed = JSON.parse(r.pages) as unknown;
    if (Array.isArray(parsed)) pages = parsed as SourcePage[];
  } catch {
    // a broken list of pages gives a case without the figures check
  }
  return { taskId: r.task_id, agentId: r.agent_id, what: r.what, ask: r.ask, materials: r.materials, pages, answer: r.answer, createdAt: r.created_at };
};

/** The rule's case: the run its lesson came from, else the agent's newest frozen run. */
/**
 * The regression set (22.12): besides the runs that went wrong, an agent keeps a few clean runs of its own, so a new
 * rule is also checked on work that was fine (a rule can fix one mistake and spoil good work). A clean run is frozen
 * when the agent has fewer than CLEAN_CASES of them or the newest is older than CLEAN_EVERY_DAYS; the oldest clean ones
 * beyond CLEAN_CASES go. The cases of mistakes are never trimmed here.
 */
export const CLEAN_CASES = 4;
export const CLEAN_EVERY_DAYS = 3;

export function wantsCleanCase(db: Db, agentId: number, now: Date): boolean {
  if (!hasTable(db, 'agent_lesson_cases')) return false;
  const r = db.prepare("SELECT COUNT(*) AS n, MAX(created_at) AS last FROM agent_lesson_cases WHERE agent_id = ? AND what = ''").get(agentId) as { n: number; last: string | null };
  return r.n < CLEAN_CASES || !r.last || r.last <= new Date(now.getTime() - CLEAN_EVERY_DAYS * 86_400_000).toISOString();
}

export function trimCleanCases(db: Db, agentId: number): number {
  if (!hasTable(db, 'agent_lesson_cases')) return 0;
  return db
    .prepare("DELETE FROM agent_lesson_cases WHERE agent_id = ? AND what = '' AND task_id NOT IN (SELECT task_id FROM agent_lesson_cases WHERE agent_id = ? AND what = '' ORDER BY created_at DESC, task_id DESC LIMIT ?)")
    .run(agentId, agentId, CLEAN_CASES).changes;
}

/** The agent's other frozen cases, newest first: the regression set a new rule is replayed on (habitat/rule-tests.ts). */
export function otherCases(db: Db, agentId: number, exceptTask: number, n: number): LessonCase[] {
  if (!hasTable(db, 'agent_lesson_cases') || n <= 0) return [];
  return (db.prepare('SELECT * FROM agent_lesson_cases WHERE agent_id = ? AND task_id <> ? ORDER BY created_at DESC, task_id DESC LIMIT ?').all(agentId, exceptTask, n) as CaseRow[]).map(toCase);
}

export function caseFor(db: Db, agentId: number, taskId: number | null): LessonCase | null {
  if (!hasTable(db, 'agent_lesson_cases')) return null;
  const own = taskId !== null ? (db.prepare('SELECT * FROM agent_lesson_cases WHERE task_id = ? AND agent_id = ?').get(taskId, agentId) as CaseRow | undefined) : undefined;
  const row = own ?? (db.prepare('SELECT * FROM agent_lesson_cases WHERE agent_id = ? ORDER BY created_at DESC, task_id DESC LIMIT 1').get(agentId) as CaseRow | undefined);
  return row ? toCase(row) : null;
}
