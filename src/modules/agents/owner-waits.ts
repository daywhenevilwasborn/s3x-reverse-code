// What of the office's waiting work really waits for the owner (service.ts overview, office-day.ts away report).
import type { Db } from '@main/db/connection';

/**
 * A waiting task that waits for the owner. A letters task whose every open letter is approved waits for the mailbox,
 * not for him: 44 such tasks stood as «ждёт «да» 44» on the orb and in «Пока тебя не было» (23.12) while nothing
 * needed his click. `t` is the task's alias.
 */
export const OWNER_WAITS = `t.status = 'waiting' AND NOT (
    EXISTS (SELECT 1 FROM agent_outbox o WHERE o.task_id = t.id AND o.status = 'ready')
    AND NOT EXISTS (SELECT 1 FROM agent_outbox o WHERE o.task_id = t.id AND o.status IN ('held', 'failed')))`;

/** Letters approved and waiting for a mailbox that sends by itself. */
export const SEND_QUEUE_SQL = "SELECT COUNT(*) AS n FROM agent_outbox o JOIN agent_mailboxes m ON m.id = o.mailbox WHERE o.status = 'ready' AND m.auto = 1 AND m.enabled = 1";

/**
 * Approved letters of a mailbox that does not send by itself. One switch moves them all, so it is one decision per
 * mailbox: a new password switched the autosender off and the same letters came back as «ждёт «да» 39» (24.12).
 */
export function standingLetters(db: Db): Map<string, number> {
  const rows = db
    .prepare("SELECT m.id, COUNT(*) AS n FROM agent_outbox o JOIN agent_mailboxes m ON m.id = o.mailbox WHERE o.status = 'ready' AND (m.auto = 0 OR m.enabled = 0) GROUP BY m.id")
    .all() as { id: string; n: number }[];
  return new Map(rows.map((r) => [r.id, r.n]));
}
