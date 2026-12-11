import type { Db } from '@main/db/connection';

/**
 * How many leads can still get a FIRST letter (21.11: the US letters stood still 18–21.11 and nobody saw it; the base had
 * 1853 leads, 87 of them writable). One letter per lead: e-mail lead, not «do not contact», address not bad/blocked, never
 * contacted, a strong reason found on their site, and no letter of theirs sent, waiting or taken off at review.
 * Only the queue counts (11.12): a strong lead is queued the moment its site is screened, so a strong «new» one is a lead
 * a writer took out (a builder site, not worth a letter, a writer's own «no»). Counting those showed 128 on the board
 * while the writers found nothing to write.
 */
export const SUPPLY_FLOOR = 20;

export function writableFirstLetters(db: Db, language: 'en' | 'pl'): number {
  const outbox = !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'agent_outbox'").get();
  const row = db
    .prepare(
      `SELECT COUNT(*) AS n FROM leads l
       WHERE l.language = ? AND l.channel = 'email' AND l.contact <> '' AND l.do_not_contact = 0
         AND l.email_state NOT IN ('bad', 'blocked') AND l.status = 'queued' AND l.screen_state = 'strong'
         AND l.last_contact_on IS NULL
         ${outbox ? "AND NOT EXISTS (SELECT 1 FROM agent_outbox o WHERE o.lead_id = l.id AND (o.status IN ('sent', 'ready', 'held') OR (o.status = 'skipped' AND o.issues NOT LIKE '%[учебный]%')))" : ''}`,
    )
    .get(language) as { n: number } | undefined;
  return row?.n ?? 0;
}
