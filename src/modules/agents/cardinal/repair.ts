import type { Db } from '@main/db/connection';
import { truncate } from '@shared/text';
import type { PainSignal } from './pain';

/**
 * The Repairer (mechanic «Ремонтник», 17.12): the system learns to mend itself. It is not a new
 * being: it is the Eye, run without a window on the same plan, with hands only in its own copy of the code. The ladder:
 *
 *   recipes      known troubles the jobs heal themselves (retries, fallbacks): nothing here;
 *   the system   the pain ladder looked on the web (pain.ts);
 *   the Repairer a trouble still hanging REPAIR.afterH hours later, that code can fix (no key, password, money or a site's
 *                guard needed), goes to the Eye: in a git worktree from the newest main it finds the cause and changes the
 *                code; code then checks the change itself — only allowed files, a small diff, typecheck, lint and all
 *                tests on both database engines; a second look (the reviewer, in Llivel's way of judging, another run)
 *                reads the diff; a passed repair waits for the night window and is installed — main moved meanwhile:
 *                rebased onto the newest main and checked again, the database copied at that very moment (install.mjs);
 *   the terminal every repair also goes to the Eye and Llivel in the terminal (handoff + MCP `repairs`): whoever comes first
 *                judges it again; «bad» takes an installed repair back (revert + install) and writes the lesson, which
 *                the next repairs read before they start.
 *
 * Never more than REPAIR.perDay repairs a day, one at a time; a trouble the owner must solve goes to him as before.
 */
export const REPAIR = {
  /** hours a trouble hangs before the Repairer takes it (the web search had its 3 hours first) */
  afterH: 4,
  perDay: 2,
  /** a repair bigger than this is not a repair: rejected, the trouble goes to the owner */
  maxFiles: 8,
  maxLines: 300,
  /** local hours when a passed repair may be installed (REVERSE restarts) */
  nightFrom: 3,
  nightTo: 6,
  /** a ready repair older than this is dropped: the code moved on too far */
  readyDays: 3,
  lessonsInPrompt: 8,
} as const;

export type RepairStatus =
  | 'queued'
  | 'fixing'
  | 'checking'
  | 'reviewing'
  | 'ready'
  | 'installing'
  | 'installed'
  | 'nofix'
  | 'failed'
  | 'rejected'
  | 'reverted'
  | 'cancelled';

export const REPAIR_WORD: Record<RepairStatus, string> = {
  queued: 'ждёт очереди',
  fixing: 'Глаз чинит',
  checking: 'идут проверки',
  reviewing: 'второй взгляд',
  ready: 'готов, ждёт ночи',
  installing: 'ставится',
  installed: 'установлен',
  nofix: 'не в коде — к тебе',
  failed: 'не прошёл проверки',
  rejected: 'отклонён проверкой',
  reverted: 'откачен',
  cancelled: 'отменён',
};

/** a trouble only the owner can end: a key, a password, money, a site's guard; code cannot */
export const OWNER_ONLY = /(парол|ключ|секрет|оплат|капч|captcha|cloudflare|не пускает|не пустил|войди|логин|\b40[13]\b|включи)/i;
/** an engine's or a site's allowance is used up: it comes back by itself, no code can bring it sooner */
export const OUT_OF_QUOTA = /(quota|лимит|rate.?limit|too many requests|\b429\b)/i;
/** jobs the Repairer never takes: sending mail, the mailboxes, backups (heavy — the owner at once), the engines' outages
 * and the lead stock (a measure, not a bug) */
export const NOT_FOR_REPAIR = /^(mail\.|inbox\.|autosend|backup|engine|leads\.supply)/;

/**
 * Files a repair may never touch: the protections, the release, the secrets, the mail (what leaves by itself and what
 * waits), the dependencies; and, since 23.12, the confirmations and the decision journal, «Тишина», the backups, the
 * trust ladder, the Altar, what a terminal may propose or answer, the lock before a letter, the guard against a page's commands, the autonomy settings, the
 * main process's door and port, the way to strangers' pages, the price list, and the Repairer's own rules (a repair that loosened them would pass its own check).
 */
export const FORBIDDEN_PATH =
  /^(bridge\/|scripts\/release\/|electron-builder\.yml|package(-lock)?\.json|AGENTS\.md|src\/main\/link-guard|src\/main\/security|src\/shared\/secrets\.ts|src\/modules\/agents\/mail\/|src\/modules\/outbox\/|src\/main\/db\/connection|.*\/migrations\/0(?:[0-2]\d|3[0-5])_|src\/main\/core\/(?:actions|secrets|silence|backup)\.ts|src\/main\/index\.ts|src\/main\/local-api|src\/main\/stranger-window|src\/main\/web\/(?:public-|open|body|within-time)|src\/shared\/fix-offers|\.npmrc|\.github\/|src\/modules\/agents\/cardinal\/(?:trust|repair)|src\/modules\/agents\/(?:owner-desk|proposals)|src\/modules\/agents\/run\/injection|src\/modules\/leads\/presend|src\/shared\/(?:settings|mechanics)\.ts)/;

/**
 * Words of the protections: a changed line (added or taken out) that names one is a change to a protection, wherever it
 * stands (the use of a check lives in files a repair may need for something else).
 */
export const PROTECTED_WORDS =
  /assertPublicUrl|openPublic|withinTime|publicOnly|publicLookup|privateAddress|literallyPrivate|cliModel|FORBIDDEN_PATH|PROTECTED_WORDS|OWNER_ONLY|NOT_FOR_REPAIR|\boutbound\b|autonomy|pending_actions|decision_journal|doNotContact|do_not_contact|TAINTED|PRACTICE_MARK|injectionIn|DEBUG_PORT|llivel-link/;

/**
 * What the diff itself says against a repair, or null. Pure. A migration that exists already is never rewritten (a base
 * that ran it keeps the old one), a test that exists only grows (taking a line out of it weakens a check: AGENTS.md
 * «a failing test is not fixed by loosening the check»), and no changed line names a protection.
 */
export function diffProblem(diff: string): string | null {
  for (const part of diff.split(/^(?=diff --git )/m)) {
    const path = /^diff --git a\/(\S+) b\//.exec(part)?.[1];
    if (!path) continue;
    const at = part.indexOf('\n@@');
    const head = at < 0 ? part : part.slice(0, at);
    const body = at < 0 ? '' : part.slice(at);
    const isNew = /^new file mode/m.test(head);
    if (!isNew && /\/migrations\//.test(path)) return `изменена готовая миграция: ${path}`;
    const changed = body.split('\n').filter((l) => /^[+-]/.test(l) && !/^(\+\+\+|---) /.test(l));
    if (!isNew && /\.test\.tsx?$/.test(path) && changed.some((l) => l.startsWith('-') && l.slice(1).trim()))
      return `из теста убраны строки: ${path} (ослаблять проверку нельзя)`;
    const word = changed.map((l) => PROTECTED_WORDS.exec(l)?.[0]).find(Boolean);
    if (word) return `правка трогает защиту «${word}» в ${path}`;
  }
  return null;
}

/** Can the Repairer take this trouble? Pure. */
export function repairable(s: Pick<PainSignal, 'job' | 'error' | 'hint' | 'level' | 'hours' | 'heavy'>): boolean {
  if (s.heavy || NOT_FOR_REPAIR.test(s.job)) return false;
  if (s.level !== 'system' || s.hours < REPAIR.afterH) return false;
  const said = `${s.error} ${s.hint}`;
  return !OWNER_ONLY.test(said) && !OUT_OF_QUOTA.test(said);
}

/** A change the Repairer may install: allowed files only and small. Returns why not, or null. Pure. */
export function changeProblem(files: readonly string[], lines: number, diff = ''): string | null {
  if (!files.length) return 'ничего не изменено';
  const bad = files.filter((f) => FORBIDDEN_PATH.test(f.replace(/\\/g, '/')));
  if (bad.length) return `тронуты запретные файлы: ${bad.slice(0, 3).join(', ')}`;
  if (files.length > REPAIR.maxFiles) return `слишком много файлов: ${files.length} (предел ${REPAIR.maxFiles})`;
  if (lines > REPAIR.maxLines) return `слишком большая правка: ${lines} строк (предел ${REPAIR.maxLines})`;
  return diffProblem(diff);
}

/** Inside the night window? Local hours. Pure. */
export const nightWindow = (now: Date): boolean => now.getHours() >= REPAIR.nightFrom && now.getHours() < REPAIR.nightTo;

export interface FixAnswer {
  fixed: boolean;
  cause: string;
  summary: string;
  /** what only the owner can do, when the cause is not in the code */
  owner: string;
}

/** The last JSON object of the Eye's answer. Pure; a broken answer is «not fixed». */
export function parseFix(text: string): FixAnswer {
  const m = [...text.matchAll(/\{[^{}]*"fixed"[^{}]*\}/g)].pop();
  try {
    const o = JSON.parse(m?.[0] ?? '') as Partial<FixAnswer>;
    return { fixed: o.fixed === true, cause: truncate(String(o.cause ?? ''), 400), summary: truncate(String(o.summary ?? ''), 600), owner: truncate(String(o.owner ?? ''), 300) };
  } catch {
    return { fixed: false, cause: '', summary: truncate(text.trim(), 300), owner: '' };
  }
}

/** The reviewer's verdict: the last {"verdict": …} of its answer; anything else counts as «bad». Pure. */
export function parseReview(text: string): { verdict: 'ok' | 'bad'; note: string } {
  const m = [...text.matchAll(/\{[^{}]*"verdict"[^{}]*\}/g)].pop();
  try {
    const o = JSON.parse(m?.[0] ?? '') as { verdict?: string; note?: string };
    return { verdict: o.verdict === 'ok' ? 'ok' : 'bad', note: truncate(String(o.note ?? ''), 600) };
  } catch {
    return { verdict: 'bad', note: `ответ без вердикта: ${truncate(text.trim(), 200)}` };
  }
}

/** The task the Eye gets. Pure. */
export function fixPrompt(r: Pick<RepairRow, 'id' | 'label' | 'error'>, s: { hint: string; hours: number; found: string }, lessons: readonly string[]): string {
  return [
    `Ты — Ремонтник REVERSE: Глаз, запущенный без окна. Ремонт #${r.id}. Рабочая папка — отдельная копия кода (git worktree на свежем main), основную копию не трогай.`,
    '',
    `Беда: ${r.label}`,
    `Ошибка: ${r.error || '—'}`,
    s.hint ? `Подсказка работы: ${s.hint}` : '',
    `Висит: ${s.hours} ч. ${s.found ? `Поиск в сети нашёл: ${s.found}` : 'Поиск в сети проверенного ответа не нашёл.'}`,
    '',
    'Что делать:',
    '1. Прочитай AGENTS.md (правила и защиты) и найди код этой работы (поиск по её названию или id).',
    '2. Найди причину. Если она не в коде — нужен ключ, пароль, оплата, внешний сайт не пускает или сломан — ничего не меняй, так и ответь.',
    '3. Если в коде — исправь минимально, в стиле соседнего кода, и добавь или поправь тест, который ловит эту беду.',
    '4. Запусти npm run typecheck и npx vitest run <папка модуля>. Красное — чини или откатывай свою правку.',
    '',
    `Нельзя: трогать почту (src/modules/agents/mail/), пароли, ключи и секреты, bridge/, scripts/release/, electron-builder.yml, package.json, AGENTS.md, link-guard и защиты, подтверждения и журнал решений (core/actions), «Тишину», бэкапы, лестницу доверия, Алтарь (owner-desk), замок перед письмом (leads/presend), настройки автономии (shared/settings, shared/mechanics), src/main/index.ts и файлы самого Ремонтника; менять уже существующую миграцию (новую добавить можно); убирать строки из существующих тестов (только добавлять); больше ${REPAIR.maxFiles} файлов и ${REPAIR.maxLines} строк; коммитить, пушить, устанавливать — это сделает код после проверок. Правку, задевшую защиту, код отклонит сам.`,
    lessons.length ? `\nУроки прошлых ремонтов (их учли Глаз и Лливель):\n${lessons.map((l) => `- ${l}`).join('\n')}` : '',
    '',
    'Последней строкой ответа — только JSON: {"fixed": true|false, "cause": "причина одной фразой", "summary": "что изменено", "owner": "что нужно от владельца, если причина не в коде"}',
  ]
    .filter((l) => l !== '')
    .join('\n');
}

/** The second look's task: the diff, judged in Llivel's way. Pure. */
export function reviewPrompt(r: Pick<RepairRow, 'id' | 'label' | 'error' | 'cause' | 'summary'>, diff: string): string {
  return [
    `Ты — второй взгляд на ремонт #${r.id} в REVERSE, судишь как Лливель: спокойно, по существу, без снисхождения. Ремонт сделал Глаз без окна; проверки (типы, линтер, все тесты на двух движках) уже прошли.`,
    `Беда: ${r.label} — ${r.error}`,
    `Причина по словам Глаза: ${r.cause}`,
    `Что изменено: ${r.summary}`,
    '',
    'Проверь: правка устраняет именно эту причину, а не прячет ошибку (глушит исключение, убирает проверку, ослабляет тест)? Не ломает соседнее? Не трогает отправку, ключи и защиты? Тест действительно ловит беду?',
    'Сомневаешься — bad: лучше беда повисит до утра, чем плохая правка встанет ночью.',
    '',
    '```diff',
    truncate(diff, 40_000),
    '```',
    '',
    'Последней строкой — только JSON: {"verdict": "ok"|"bad", "note": "коротко почему"}',
  ].join('\n');
}

export interface RepairRow {
  id: number;
  pain_id: number | null;
  job: string;
  label: string;
  error: string;
  status: RepairStatus;
  branch: string | null;
  base_sha: string | null;
  commit_sha: string | null;
  cause: string;
  summary: string;
  files: string;
  checks: string;
  review_verdict: string | null;
  review_note: string;
  eye_verdict: string | null;
  eye_by: string | null;
  eye_note: string;
  eye_at: string | null;
  created_at: string;
  updated_at: string;
  installed_at: string | null;
}

/** The repairs' records. */
export class Repairs {
  constructor(
    private readonly db: Db,
    private readonly now: () => Date,
  ) {}

  get(id: number): RepairRow | undefined {
    return this.db.prepare('SELECT * FROM repairs WHERE id = ?').get(id) as RepairRow | undefined;
  }

  list(limit = 30): RepairRow[] {
    return this.db.prepare('SELECT * FROM repairs ORDER BY id DESC LIMIT ?').all(limit) as RepairRow[];
  }

  byStatus(...statuses: RepairStatus[]): RepairRow[] {
    return this.db.prepare(`SELECT * FROM repairs WHERE status IN (${statuses.map(() => '?').join(',')}) ORDER BY id`).all(...statuses) as RepairRow[];
  }

  /** repairs started today (local day), for the daily cap */
  today(): number {
    const d = this.now();
    const start = new Date(d.getFullYear(), d.getMonth(), d.getDate()).toISOString();
    return (this.db.prepare("SELECT COUNT(*) AS n FROM repairs WHERE created_at >= ? AND status <> 'cancelled'").get(start) as { n: number }).n;
  }

  hasFor(painId: number): boolean {
    return !!this.db.prepare('SELECT 1 FROM repairs WHERE pain_id = ?').get(painId);
  }

  queue(s: Pick<PainSignal, 'id' | 'job' | 'label' | 'error'>): number {
    const at = this.now().toISOString();
    return Number(
      this.db
        .prepare("INSERT INTO repairs (pain_id, job, label, error, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'queued', ?, ?)")
        .run(s.id, s.job, s.label, truncate(s.error, 400), at, at).lastInsertRowid,
    );
  }

  set(id: number, fields: Partial<Omit<RepairRow, 'id'>>): void {
    const keys = Object.keys(fields);
    if (!keys.length) return;
    this.db
      .prepare(`UPDATE repairs SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`)
      .run(...keys.map((k) => (fields as Record<string, unknown>)[k] ?? null), this.now().toISOString(), id);
  }

  lesson(repairId: number, lesson: string, by: string): void {
    this.db.prepare('INSERT INTO repair_lessons (repair_id, lesson, by, at) VALUES (?, ?, ?, ?)').run(repairId, truncate(lesson, 400), truncate(by, 40), this.now().toISOString());
    // nothing grows without end: the newest 200 lessons stay
    this.db.prepare('DELETE FROM repair_lessons WHERE id NOT IN (SELECT id FROM repair_lessons ORDER BY id DESC LIMIT 200)').run();
  }

  lessons(limit: number = REPAIR.lessonsInPrompt): string[] {
    return (this.db.prepare('SELECT lesson FROM repair_lessons ORDER BY id DESC LIMIT ?').all(limit) as { lesson: string }[]).map((r) => r.lesson);
  }
}
