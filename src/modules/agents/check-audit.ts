/**
 * Who checks the checks (11.12, plan 04 §3.1 «у любого изменения есть автор и проверяющий» — and the checker is checked
 * too). For each kind of remark the letter checks write: the letters a reviewer released over it (it was wrong that time)
 * and the letters a reviewer took off with it (it was right). A check the reviewers overrule more often than they agree
 * with is named in the morning summary. «ЛОЖЬ: сайт не открывается» on letters about a broken image stood for a week
 * because nobody counted; code counts now, no model.
 */
import type { Db } from '@main/db/connection';
import { hasTable } from '@main/db/util';

export interface CheckRecord {
  kind: string;
  /** letters released over this remark */
  overruled: number;
  /** letters a reviewer took off with this remark on them */
  upheld: number;
  /** the newest letter released over it, to look at */
  example: number | null;
}

/** The remark lines a check wrote: not a reviewer's own note («[правка Глаза]», «снято Лливель», «возвращено …»). */
export const checkLines = (issues: string): string[] =>
  (issues ? issues.split('\n') : []).map((x) => x.trim()).filter((x) => x && !x.startsWith('[') && !/лливель|глаз|lelouch|снят|отпущ|возвращ/i.test(x));

/** The head of a remark: what it says, without quotes, numbers or the details after a colon, a bracket or a dash. */
const headOf = (text: string): string =>
  text
    .replace(/«[^»]*»|"[^"]*"/g, '«…»')
    .replace(/\d+(?:[.,]\d+)?/g, 'N')
    .split(/[:(—]/)[0]!
    .trim()
    .slice(0, 70);

/** One name for one kind of remark: without the sentence it quotes, the numbers and the words of a particular site. */
export function remarkKind(line: string): string {
  const bare = line.replace(/\s+—\s+«[\s\S]*$/, '').trim();
  const lie = /^ЛОЖЬ: письмо говорит(?: «([^»]+)»|,? что ([^,]+))/.exec(bare);
  if (lie) return `ЛОЖЬ: ${(lie[1] ?? lie[2] ?? '').trim()}`;
  const last = /^перед отправкой:\s*в письме «([^»]+)»/.exec(bare);
  if (last) return `перед отправкой: «${last[1]}» не подтвердилось`;
  // the last look has several reasons of its own («цифры в письме устарели», «сайт сейчас не открывается»…): each its kind
  const pre = /^перед отправкой:\s*(.+)$/.exec(bare);
  if (pre) return `перед отправкой: ${headOf(pre[1]!)}`;
  return headOf(bare);
}

/** a reviewer's reason for a letter taken off; an empty one is the owner's own «skip» (the system writes its reasons) */
const REVIEWED = /^(?:снято|Глаз|Lelouch|\[правка)(?=[\s:,.(\]]|$)/i;

/**
 * Whether a person took the letter off (not the system for a reason of its own: the lead asked not to be written to, a
 * bad address…). A letter the last look held keeps «[перепроверка] …» as its error when a reviewer takes it off: still
 * a reviewer's no.
 */
export const reviewerTookOff = (error: string): boolean => {
  const e = error.trim();
  return e === '' || REVIEWED.test(e) || e.startsWith('[перепроверка]');
};

/** Per kind of remark, letters overruled and upheld since `since` (letters made since then), most overruled first. */
export function checkAudit(db: Db, since: string): CheckRecord[] {
  if (!hasTable(db, 'agent_outbox')) return [];
  const hasOverridden = (db.prepare("SELECT 1 FROM pragma_table_info('agent_outbox') WHERE name = 'overridden'").get() as unknown) !== undefined;
  if (!hasOverridden) return [];
  const rows = db
    .prepare(
      `SELECT id, status, issues, error, overridden FROM agent_outbox
       WHERE created_at >= ? AND issues NOT LIKE '%[учебный]%' AND ((status = 'skipped' AND issues <> '') OR overridden <> '')
       ORDER BY id`,
    )
    .all(since) as { id: number; status: string; issues: string; error: string; overridden: string }[];
  const by = new Map<string, CheckRecord>();
  const at = (kind: string): CheckRecord => {
    let c = by.get(kind);
    if (!c) by.set(kind, (c = { kind, overruled: 0, upheld: 0, example: null }));
    return c;
  };
  for (const r of rows) {
    for (const kind of new Set(checkLines(r.overridden).map(remarkKind))) {
      const c = at(kind);
      c.overruled += 1;
      c.example = r.id;
    }
    // taken off by a reviewer, with the remark on it: the check was right
    if (r.status === 'skipped' && reviewerTookOff(r.error))
      for (const kind of new Set(checkLines(r.issues).map(remarkKind))) at(kind).upheld += 1;
  }
  return [...by.values()].filter((c) => c.kind).sort((a, b) => b.overruled - a.overruled || b.upheld - a.upheld);
}

/** Checks the reviewers overrule at least three times and no less often than they agree with them. */
export const doubtfulChecks = (list: CheckRecord[]): CheckRecord[] => list.filter((c) => c.overruled >= 3 && c.overruled >= c.upheld);
