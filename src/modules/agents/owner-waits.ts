// What of the office's waiting work really waits for the owner (service.ts overview, office-day.ts away report).

/**
 * A waiting task that waits for the owner. A letters task whose every open letter is approved and sits in the queue of
 * a mailbox that sends by itself waits for the autosender, not for him: 44 such tasks stood as «ждёт «да» 44» on the
 * orb and in «Пока тебя не было» (23.12) while nothing needed his click. `t` is the task's alias.
 */
export const OWNER_WAITS = `t.status = 'waiting' AND NOT (
    EXISTS (SELECT 1 FROM agent_outbox o WHERE o.task_id = t.id AND o.status = 'ready')
    AND NOT EXISTS (SELECT 1 FROM agent_outbox o LEFT JOIN agent_mailboxes m ON m.id = o.mailbox
      WHERE o.task_id = t.id AND (o.status IN ('held', 'failed') OR (o.status = 'ready' AND (COALESCE(m.auto, 0) = 0 OR COALESCE(m.enabled, 0) = 0)))))`;

/** Letters approved and waiting for a mailbox that sends by itself. */
export const SEND_QUEUE_SQL = "SELECT COUNT(*) AS n FROM agent_outbox o JOIN agent_mailboxes m ON m.id = o.mailbox WHERE o.status = 'ready' AND m.auto = 1 AND m.enabled = 1";
