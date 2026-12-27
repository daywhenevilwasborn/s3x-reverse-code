import type { Db } from '@main/db/connection';
import { hasTable } from '@main/db/util';
import { seriesKey } from './stall';
import { fatesOf } from './taken-further';

/**
 * Work nobody takes further (22.12). The trust ladder showed it: most of the office's daily duties end in «готово» and
 * nothing downstream ever uses them (no «хорошо», nothing sent, archived or applied by code). Such a duty costs
 * engines and energy every morning for a report nobody reads. With the mechanic «Работа без получателя — раз в
 * неделю» a daily duty whose last IDLE_DAYS days hold at least IDLE_MIN answered tasks and not one taken further is
 * queued on Mondays only. The first result taken further (the owner's «хорошо» is enough) brings it back to every day by
 * itself: the judgement is made again every morning from the records. KEEP_DAILY are never slowed: the morning summary
 * is the owner's own, the checks are an alarm that is silent when all is well.
 */
export const IDLE_DAYS = 30;
export const IDLE_MIN = 10;
export const KEEP_DAILY: readonly string[] = ['llivel', 'qa'];

export interface IdleDuty {
  slug: string;
  agent: string;
  title: string;
  /** answered tasks of the series in the window */
  answered: number;
}

/**
 * The calling desk's stock (27.12): every day the hunter asked assistants for new companies and the prompter wrote sheets,
 * while 41 written sheets lay ready and nobody had called for eleven days. With at least CALL_STOCK sheets ready and no
 * mark of a caller in CALL_QUIET_DAYS days the desk's daily run waits; the first call brings it back the next morning.
 */
export const CALL_STOCK = 20;
export const CALL_QUIET_DAYS = 7;

/** Sheets ready for a caller while nobody calls; null when the desk should go on working. */
export function callStock(db: Db, now: Date): number | null {
  if (!hasTable(db, 'fo_prospects')) return null;
  const { n } = db.prepare("SELECT COUNT(*) AS n FROM fo_prospects WHERE status = 'new' AND brief_state IN ('draft', 'ok')").get() as { n: number };
  const since = new Date(now.getTime() - CALL_QUIET_DAYS * 86_400_000).toISOString();
  const called = db.prepare("SELECT 1 FROM fo_prospects WHERE status_by = 'caller' AND updated_at >= ?").get(since);
  return n >= CALL_STOCK && !called ? n : null;
}

/** The daily duties (slug, title) that went to nobody, from the records. */
export function idleDuties(db: Db, now: Date, duties: readonly { slug: string; title: string }[]): IdleDuty[] {
  if (!hasTable(db, 'agent_tasks')) return [];
  const since = new Date(now.getTime() - IDLE_DAYS * 86_400_000).toISOString();
  const out: IdleDuty[] = [];
  for (const d of duties) {
    if (KEEP_DAILY.includes(d.slug)) continue;
    const agent = db.prepare('SELECT id, name FROM agents WHERE slug = ?').get(d.slug) as { id: number; name: string } | undefined;
    if (!agent) continue;
    const key = seriesKey({ agent: d.slug, title: d.title });
    const mine = new Set(
      (db.prepare('SELECT id, title FROM agent_tasks WHERE agent_id = ? AND updated_at > ?').all(agent.id, since) as { id: number; title: string }[])
        .filter((t) => seriesKey({ agent: d.slug, title: t.title }) === key)
        .map((t) => t.id),
    );
    const fates = fatesOf(db, since, agent.id).filter((f) => mine.has(f.id));
    if (fates.length >= IDLE_MIN && !fates.some((f) => f.fate === 'taken')) out.push({ slug: d.slug, agent: agent.name, title: d.title, answered: fates.length });
  }
  return out;
}
