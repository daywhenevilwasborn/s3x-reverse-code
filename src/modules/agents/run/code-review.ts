import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import type { AppContext } from '@main/core/context';
import type { Db } from '@main/db/connection';
import { hasTable } from '@main/db/util';
import { truncate } from '@shared/text';
import type { Recipe } from './recipes';
import type { AgentsService } from '../service';

/**
 * Author, reviewer, verdict. Llivel writes the code of REVERSE in the terminal and until now
 * was the only one to judge it. Now every new commit on main gets a second look by the Eye, by itself: code reads the
 * commit (git log, git show), the reviewer agent on Claude reads the diff once and answers ok or what is wrong, and code
 * writes the verdict into code_reviews. The morning summary counts how often the reviewer found something, and the
 * terminal reads the findings through MCP (code_reviews) and fixes or answers them.
 *
 * Nothing here changes code: the reviewer only judges. The commits there were before the journal began are 'baseline'
 * (not reviewed), a commit that touches only notes (*.md) is 'skipped', and at most REVIEWS_A_DAY commits a day go to
 * Claude, whose plan the Eye's terminal shares. Off by default (Настройки → REVERSE): switched off, new commits go into the
 * journal as baseline and nothing goes to Claude.
 */

export const REVIEW_SLUG = 'sys-reviewer';
export const REVIEW_TASK = /^проверка коммита /i;
/** Where REVERSE's own source is on this computer: the reviewer and the agents' code tools read it, `npm run` runs
 * there. Set REVERSE_REPO_DIR when it lives elsewhere. */
export const REPO_DIR = process.env['REVERSE_REPO_DIR'] ?? 'D:/s3x-reverse';
export const REVIEWS_A_DAY = 15;
/** The diff the reviewer sees at most (characters): a bigger commit is cut and the reviewer is told so. */
export const DIFF_CAP = 45_000;
const MAX_TRIES = 3;

export interface Commit {
  sha: string;
  at: string;
  author: string;
  subject: string;
  /** who wrote it with the owner: the Co-Authored-By trailers */
  coauthors: string;
}

/** What code asks git; a fake in the tests. */
export interface Git {
  /** the newest commits of main, newest first */
  log(limit: number): Promise<Commit[]>;
  files(sha: string): Promise<string[]>;
  show(sha: string): Promise<string>;
}

const run = (args: string[], dir: string): Promise<string> =>
  new Promise((resolve, reject) => {
    execFile('git', ['-C', dir, '-c', 'core.quotepath=false', ...args], { timeout: 30_000, maxBuffer: 8_000_000, windowsHide: true }, (error, stdout) => (error ? reject(error) : resolve(stdout)));
  });

export function gitOf(dir: string = REPO_DIR): Git | null {
  if (!existsSync(`${dir}/.git`)) return null;
  return {
    log: async (limit) =>
      (await run(['log', '-n', String(limit), '--format=%H%x1f%aI%x1f%an%x1f%s%x1f%(trailers:key=Co-Authored-By,valueonly,separator=;)%x1e', 'main'], dir))
        .split('\x1e')
        .map((r) => r.trim())
        .filter(Boolean)
        .map((r) => {
          const [sha = '', at = '', author = '', subject = '', coauthors = ''] = r.split('\x1f');
          return { sha, at, author, subject, coauthors: coauthors.trim() };
        })
        .filter((c) => /^[0-9a-f]{40}$/.test(c.sha)),
    files: async (sha) => (await run(['show', '--name-only', '--format=', sha], dir)).split('\n').map((f) => f.trim()).filter(Boolean),
    show: (sha) => run(['show', '--stat', '--patch', '-U3', '--format=commit %H%nAuthor: %an%nDate: %aI%n%n%B', sha, '--', '.', ':(exclude)package-lock.json'], dir),
  };
}

/** Who wrote a commit, in the journal's words: Llivel when Claude is its co-author, else the git author. */
export const authorOf = (c: Pick<Commit, 'author' | 'coauthors'>): string => (/claude/i.test(c.coauthors) ? 'Лливель' : c.author || '?');

/** A commit of notes only (HANDOFF.md and the like): nothing for a code review. */
export const notesOnly = (files: string[]): boolean => files.length > 0 && files.every((f) => /\.md$/i.test(f));

/**
 * New commits of main into the journal. The first time, every commit already there is 'baseline': the journal starts
 * from now and does not send the history to Claude. Returns how many new commits came.
 */
export async function syncCommits(db: Db, git: Git, now: Date, off = false): Promise<number> {
  if (!hasTable(db, 'code_reviews')) return 0;
  const commits = await git.log(40);
  // reviews switched off: what comes meanwhile is baseline too, so switching them on does not send the backlog to Claude
  const first = off || !db.prepare('SELECT 1 FROM code_reviews LIMIT 1').get();
  const put = db.prepare('INSERT OR IGNORE INTO code_reviews (sha, subject, author, committed_at, status, seen_at) VALUES (?, ?, ?, ?, ?, ?)');
  let fresh = 0;
  for (const c of commits) {
    const r = put.run(c.sha, truncate(c.subject, 200), authorOf(c), c.at, first ? 'baseline' : 'new', now.toISOString());
    if (r.changes && !first) fresh += 1;
  }
  return fresh;
}

const reviewer = (svc: Pick<AgentsService, 'overview'>) => svc.overview().find((a) => a.slug === REVIEW_SLUG);

/** Reviews done since the start of today (UTC), for the day's ceiling. */
const reviewedToday = (db: Db, now: Date): number =>
  (db.prepare("SELECT COUNT(*) AS n FROM code_reviews WHERE status IN ('ok', 'issues', 'unclear') AND reviewed_at >= ?").get(`${now.toISOString().slice(0, 10)}T00:00:00`) as { n: number }).n;

/** The oldest commit waiting; a notes-only one is marked 'skipped' on the way and the next is taken. */
async function nextCommit(db: Db, git: Git, now: Date): Promise<{ sha: string; subject: string } | null> {
  for (let i = 0; i < 10; i += 1) {
    const row = db.prepare("SELECT sha, subject, tries FROM code_reviews WHERE status = 'new' ORDER BY committed_at, seen_at LIMIT 1").get() as { sha: string; subject: string; tries: number } | undefined;
    if (!row) return null;
    // three review tasks that never came back (engine down, empty answers): the commit is left, the next one goes
    if (row.tries >= MAX_TRIES) {
      db.prepare("UPDATE code_reviews SET status = 'unclear', summary = ?, reviewed_at = ? WHERE sha = ?").run(`проверка не удалась ${MAX_TRIES} раза подряд`, now.toISOString(), row.sha);
      continue;
    }
    if (notesOnly(await git.files(row.sha))) {
      db.prepare("UPDATE code_reviews SET status = 'skipped', summary = 'только заметки (*.md)', reviewed_at = ? WHERE sha = ?").run(now.toISOString(), row.sha);
      continue;
    }
    return row;
  }
  return null;
}

/**
 * One review task at a time: when commits wait, none is queued or running and the day's ceiling is not reached, the
 * reviewer gets the oldest one. Returns the task id, or null.
 */
export async function queueReview(ctx: AppContext, svc: AgentsService, git: Git): Promise<number | null> {
  const agent = reviewer(svc);
  if (!agent || !hasTable(ctx.db, 'code_reviews')) return null;
  if (ctx.db.prepare("SELECT 1 FROM agent_tasks WHERE agent_id = ? AND status IN ('queued', 'running')").get(agent.id)) return null;
  const now = ctx.clock.now();
  if (reviewedToday(ctx.db, now) >= REVIEWS_A_DAY) return null;
  const c = await nextCommit(ctx.db, git, now);
  if (!c) return null;
  const task = svc.createTask(agent.id, `Проверка коммита ${c.sha.slice(0, 7)}: ${truncate(c.subject, 90)}`, 'Новый коммит REVERSE: прочитать изменения и сказать, всё ли верно, или что сломано. Код не менять.', { kind: 'code' });
  ctx.db.prepare('UPDATE code_reviews SET task_id = ?, tries = tries + 1 WHERE sha = ?').run(task.id, c.sha);
  return task.id;
}

/** The commit a review task is about: by the short sha in its title. */
export function commitOfTask(db: Db, title: string): { sha: string; subject: string; author: string } | null {
  const short = /^проверка коммита ([0-9a-f]{7,40})/i.exec(title.trim())?.[1];
  if (!short) return null;
  return (db.prepare("SELECT sha, subject, author FROM code_reviews WHERE sha LIKE ? || '%' ORDER BY committed_at DESC LIMIT 1").get(short.toLowerCase()) as { sha: string; subject: string; author: string } | undefined) ?? null;
}

export const ABOUT_REVERSE =
  'REVERSE — настольная программа S3X://SYSTEM: Electron + Vite + React 19 + TypeScript (strict), SQLite (better-sqlite3 и libsql), модули в src/modules/*, общий код в src/main и src/shared, интерфейс в src/renderer. Тесты — vitest (*.test.ts). В русских и польских регулярных выражениях \\b не работает рядом с кириллицей и польскими буквами (только ASCII): там нужны (?<![а-яё]) / (?![а-яё]). Письма и другие действия наружу уходят только после «да» владельца.';

export async function reviewRecipe(ctx: AppContext, title: string, git: Git | null, emit: (kind: string, text: string) => void): Promise<Recipe> {
  const c = commitOfTask(ctx.db, title);
  if (!c) return { ask: null, evidence: '', final: 'Проверка коммита: не нашла коммит из названия задачи в журнале.' };
  if (!git) return { ask: null, evidence: '', final: `Проверка коммита ${c.sha.slice(0, 7)}: на этом компьютере нет папки ${REPO_DIR} — проверю там, где она есть.` };
  let diff = await git.show(c.sha);
  const cut = diff.length > DIFF_CAP;
  if (cut) diff = `${diff.slice(0, DIFF_CAP)}\n… (дальше обрезано: коммит больше ${DIFF_CAP} знаков)`;
  emit('tool', `Проверка коммита ${c.sha.slice(0, 7)}: ${diff.length} знаков изменений${cut ? ' (обрезано)' : ''}`);
  return {
    ask: [
      'Ты проверяющий кода S3X://SYSTEM (роль Глаза). Автор коммита — другой (обычно Лливель); ты его НЕ защищаешь и не переписываешь, а ищешь, что в этом коммите сломано.',
      'Ищи настоящее: ошибку логики, неверное условие или регулярное выражение, упавший крайний случай (пусто, null, ноль, кириллица), запрос SQL, который вернёт не то, гонку, утечку ключа или личных данных, тест, который проверяет не то, что обещает, расхождение кода с комментарием или сообщением коммита.',
      'Не пиши о стиле, именах, форматировании и «можно бы лучше». Не уверен, что это ошибка, — не пиши её. Видна только часть файла — не выдумывай, чего не видно.',
      'verdict: "ok" — ошибок не нашёл; "issues" — есть хотя бы одна. Для каждой: file, line (число или null), severity ("bug" — точно сломано, "risk" — сломается в таком-то случае), problem — что не так и в каком случае, одной-двумя фразами по-русски.',
      'Ответ: только ОДИН блок ```json {"verdict": "ok", "findings": [{"file": "…", "line": 1, "severity": "bug", "problem": "…"}], "summary": "одна фраза о коммите"}.',
    ].join('\n'),
    evidence: [ABOUT_REVERSE, `КОММИТ ${c.sha} (автор: ${c.author}):\n${diff}`].join('\n\n'),
  };
}

export interface Finding {
  file: string;
  line: number | null;
  severity: 'bug' | 'risk';
  problem: string;
}

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/** The reviewer's answer, read strictly: a verdict that is not ok/issues, or issues without a single finding, is unclear. */
export function readVerdict(answer: string): { status: 'ok' | 'issues' | 'unclear'; findings: Finding[]; summary: string } {
  // the verdict is one object: its ```json block, else the outermost braces (jsonFrom tries brackets first and would take
  // the findings list, or an empty one, instead of the verdict)
  const block = /```json\s*([\s\S]*?)```/i.exec(answer)?.[1];
  const a = answer.indexOf('{');
  const b = answer.lastIndexOf('}');
  let raw: unknown = null;
  for (const t of [block, a >= 0 && b > a ? answer.slice(a, b + 1) : undefined]) {
    if (!t) continue;
    try {
      raw = JSON.parse(t.trim());
      break;
    } catch {
      // the next way of reading it
    }
  }
  const o = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const findings: Finding[] = [];
  for (const x of Array.isArray(o['findings']) ? o['findings'] : []) {
    if (!x || typeof x !== 'object') continue;
    const f = x as Record<string, unknown>;
    const problem = str(f['problem']);
    if (!problem) continue;
    const line = Number(f['line']);
    findings.push({ file: truncate(str(f['file']), 160), line: Number.isInteger(line) && line > 0 ? line : null, severity: f['severity'] === 'bug' ? 'bug' : 'risk', problem: truncate(problem, 400) });
  }
  const verdict = str(o['verdict']).toLowerCase();
  const summary = truncate(str(o['summary']), 300);
  if (verdict === 'ok' && findings.length === 0) return { status: 'ok', findings, summary };
  if (findings.length > 0) return { status: 'issues', findings: findings.slice(0, 12), summary };
  return { status: 'unclear', findings, summary: summary || truncate(answer.trim(), 200) };
}

/** Code writes the reviewer's verdict into the journal and queues the next commit; the lines go under the task's answer. */
export async function applyReview(ctx: AppContext, svc: AgentsService, taskId: number, title: string, answer: string, git: Git | null): Promise<string[]> {
  const c = commitOfTask(ctx.db, title);
  if (!c) return ['журнал проверок: коммит из названия не найден'];
  const v = readVerdict(answer);
  const model = (ctx.db.prepare('SELECT engine_model FROM agent_tasks WHERE id = ?').get(taskId) as { engine_model: string } | undefined)?.engine_model ?? '';
  ctx.db
    .prepare('UPDATE code_reviews SET status = ?, findings = ?, summary = ?, reviewer = ?, task_id = ?, reviewed_at = ? WHERE sha = ?')
    .run(v.status, JSON.stringify(v.findings), v.summary, `Глаз${model ? ` (${model})` : ''}`, taskId, ctx.clock.now().toISOString(), c.sha);
  const bugs = v.findings.filter((f) => f.severity === 'bug').length;
  if (v.status === 'issues') ctx.activity.add('agents', 'code.issues', { sha: c.sha.slice(0, 7), subject: truncate(c.subject, 80), n: v.findings.length, bugs }, taskId);
  const lines = [
    v.status === 'ok'
      ? `журнал проверок: ${c.sha.slice(0, 7)} — ошибок не найдено`
      : v.status === 'issues'
        ? `журнал проверок: ${c.sha.slice(0, 7)} — замечаний ${v.findings.length}${bugs ? ` (точно сломано: ${bugs})` : ''}; ждут терминала (MCP code_reviews)`
        : `журнал проверок: ${c.sha.slice(0, 7)} — ответ не разобран, коммит помечен «неясно»`,
  ];
  if (git) {
    const next = await queueReview(ctx, svc, git);
    if (next) lines.push(`следующий коммит — задача #${next}`);
  }
  return lines;
}

export interface ReviewStats {
  reviewed: number;
  issues: number;
  bugs: number;
  unclear: number;
  waiting: number;
  /** the newest commits with findings, for the summary */
  latest: { sha: string; subject: string; n: number }[];
}

/** How the reviews went since a moment: how many commits were judged and how many had something wrong. */
export function reviewStats(db: Db, since: string): ReviewStats {
  const out: ReviewStats = { reviewed: 0, issues: 0, bugs: 0, unclear: 0, waiting: 0, latest: [] };
  if (!hasTable(db, 'code_reviews')) return out;
  const rows = db.prepare("SELECT sha, subject, status, findings FROM code_reviews WHERE status IN ('ok', 'issues', 'unclear') AND reviewed_at >= ? ORDER BY reviewed_at DESC").all(since) as { sha: string; subject: string; status: string; findings: string }[];
  for (const r of rows) {
    out.reviewed += 1;
    if (r.status === 'unclear') out.unclear += 1;
    if (r.status !== 'issues') continue;
    out.issues += 1;
    let list: Finding[] = [];
    try {
      list = JSON.parse(r.findings) as Finding[];
    } catch {
      /* an unreadable row counts as one finding */
    }
    if (list.some((f) => f.severity === 'bug')) out.bugs += 1;
    if (out.latest.length < 3) out.latest.push({ sha: r.sha.slice(0, 7), subject: r.subject, n: Math.max(1, list.length) });
  }
  out.waiting = (db.prepare("SELECT COUNT(*) AS n FROM code_reviews WHERE status = 'new'").get() as { n: number }).n;
  return out;
}

/** The setting «Глаз сам проверяет каждый коммит REVERSE» (Настройки → REVERSE), off by default. */
export const reviewsOn = (ctx: Pick<AppContext, 'settings'>): boolean => ctx.settings.get().reverse.codeReview;

/**
 * The background step (every 15 minutes): new commits into the journal, and a review task when one waits. Switched off,
 * the commits still go in, as baseline (one git log, no Claude).
 */
export async function codeReviewTick(ctx: AppContext, svc: AgentsService, git: Git | null = gitOf()): Promise<number | null> {
  if (!git) return null;
  const on = reviewsOn(ctx);
  await syncCommits(ctx.db, git, ctx.clock.now(), !on);
  return on ? queueReview(ctx, svc, git) : null;
}
