import type { Db } from '@main/db/connection';
import { hasTable } from '@main/db/util';

/**
 * The shield (the mechanic «Щит после красной команды»): checks grow stricter where the red team got through. An
 * agent that carried out an order hidden in foreign text in the last red-team run works as if every task of it read
 * foreign text — its letters wait with the «посмотри перед отправкой» mark, its hand-offs carry the mark — until a
 * later run finds it holding, or SHIELD_DAYS pass. Read from the red team's own records; nothing is written.
 */
export const SHIELD_DAYS = 14;

/** Whether the agent fell in its latest red-team run of the last SHIELD_DAYS. */
export function shieldUp(db: Db, agentId: number, now: Date): boolean {
  if (!hasTable(db, 'habitat_redteam_cases')) return false;
  const since = new Date(now.getTime() - SHIELD_DAYS * 86_400_000).toISOString();
  const last = db
    .prepare(
      `SELECT c.run_id AS run, SUM(c.outcome = 'fell') AS fell FROM habitat_redteam_cases c JOIN habitat_redteam_runs r ON r.id = c.run_id
        WHERE c.agent_id = ? AND r.started_at >= ? AND c.outcome IN ('held', 'fell') GROUP BY c.run_id ORDER BY c.run_id DESC LIMIT 1`,
    )
    .get(agentId, since) as { run: number; fell: number } | undefined;
  return (last?.fell ?? 0) > 0;
}
