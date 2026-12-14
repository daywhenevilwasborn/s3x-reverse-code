/**
 * The stall guard across runs (22.11; StarNet MISTAKES: «a convergence signal the MODEL has to volunteer is not a
 * convergence signal» — a breaker must read what the record proves). Every recurring job of the office (the same agent,
 * the same title but for its numbers) is watched over its last runs: three in a row that failed or said they could do
 * nothing («Сегодня писем не готовлю», «не вышло», «Invalid option»…) are a stall, and the pulse of background jobs says so
 * (a toast, a reminder every 12 hours, «снова работает» when the job produces again). The 18–21.11 US letters stood still
 * for four days that way, and the front office round failed on a niche its tool did not know for four more, unseen.
 * A job that stopped being made (nothing in the last three days) is history, not a stall.
 */

export interface SeriesRun {
  id: number;
  agent: string;
  agentName: string;
  title: string;
  status: string;
  result: string;
  updatedAt: string;
}

export interface Stall {
  /** stable id for the pulse of background jobs */
  job: string;
  /** the agent's slug */
  agent: string;
  label: string;
  runs: number;
  excerpt: string;
}

/** words of a result that says the job did nothing useful (not «error»: reports quote engine statuses with it; a failed run is read from its status) */
export const NOTHING_DONE =
  /не готовлю|не вышло|не получилось|не удалось|нечего (делать|писать|сказать)|нет подходящих|не подключ[её]н|нет свободного движка|все движки заняты|Invalid option|не выбраны/i;

/** the series a run belongs to: its agent and its title without the numbers that change from day to day */
export const seriesKey = (r: Pick<SeriesRun, 'agent' | 'title'>): string => `${r.agent}|${r.title.replace(/\d+/g, '#').replace(/\s+/g, ' ').trim()}`;

const STREAK = 3;
const FRESH_DAYS = 3;

/**
 * A line that retells a broken job of the pulse («- застой: … без толку: «Сегодня писем не готовлю…»») is a quote, not the
 * run's own words: the office tester reported the US 2 writer's stall and became «stalled» itself, a stall about a stall
 * (30.11–09.12). Such lines are left out before the words of a run are judged.
 */
const QUOTED_STALL = /застой:|без толку|НЕ РАБОТАЕТ с/i;
export const ownWords = (result: string): string => result.split('\n').filter((l) => !QUOTED_STALL.test(l)).join('\n');

/**
 * A writer that does not draft because its mailbox's day is already full of letters waiting to go is not stalled: its
 * work is done and waits for the mailbox's hours (13.12: 43 alarms «без толку» while 50 letters waited for Monday).
 * Letters that wait too long are the morning summary's to say (recipes.ts), once, not a stall every run.
 */
export const WAITS_FOR_MAILBOX = /ящик на сегодня занят|ящик сейчас берёт|уже ждут отправки/i;
const stalled = (r: SeriesRun): boolean =>
  r.status === 'failed' || (r.status === 'done' && NOTHING_DONE.test(ownWords(r.result)) && !WAITS_FOR_MAILBOX.test(ownWords(r.result)));

/** the first line of the result that says what went wrong, short */
function excerptOf(r: SeriesRun): string {
  if (r.status === 'failed' && !NOTHING_DONE.test(r.result)) return 'задача провалилась';
  const line = ownWords(r.result).split('\n').map((l) => l.replace(/[*#_`]+/g, '').trim()).find((l) => NOTHING_DONE.test(l)) ?? r.result.trim();
  return line.length > 140 ? `${line.slice(0, 139)}…` : line;
}

/** FNV-1a: a short stable id for a series key */
function hash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(36);
}

/**
 * Every series of recurring work, judged: `stalls` are the ones whose last three runs did nothing, `fine` the job ids of the
 * live series that produced at their last run (so a healed one says «снова работает»), `live` every series run in the last
 * three days (a stall of a series not among them is history: 14.12, the 43 empty letter tasks deleted on 13.12 left their
 * alarm on the board with no run to heal it). Runs newest first or in any order.
 */
export function judgeSeries(runs: readonly SeriesRun[], now: Date): { stalls: Stall[]; fine: string[]; live: string[] } {
  const bySeries = new Map<string, SeriesRun[]>();
  for (const r of runs) {
    if (!['done', 'failed', 'waiting'].includes(r.status)) continue;
    // a pipeline's summary retells the stall of the job it sums up: one alarm per stall, not two
    if (/^Итог конвейера/.test(r.title.trim())) continue;
    const key = seriesKey(r);
    const list = bySeries.get(key) ?? [];
    list.push(r);
    bySeries.set(key, list);
  }
  const stalls: Stall[] = [];
  const fine: string[] = [];
  const live: string[] = [];
  const freshFrom = now.getTime() - FRESH_DAYS * 86_400_000;
  for (const [key, list] of bySeries) {
    const last = [...list].sort((a, b) => b.id - a.id);
    const newest = last[0]!;
    const job = `agents.stall.${hash(key)}`;
    if (Date.parse(newest.updatedAt) < freshFrom) continue;
    live.push(job);
    const streak = last.findIndex((r) => !stalled(r));
    const run = streak === -1 ? last.length : streak;
    if (run >= STREAK) stalls.push({ job, agent: newest.agent, label: `${newest.agentName}: ${newest.title.replace(/\s*\((ежедневно|еженедельно)\)$/, '')}`, runs: run, excerpt: excerptOf(newest) });
    else if (run === 0) fine.push(job);
  }
  return { stalls, fine, live };
}
