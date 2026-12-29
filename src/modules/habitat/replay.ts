import { truncate } from '@shared/text';
import type { Db } from '@main/db/connection';
import { outcomeOf } from '@modules/agents/api';
import type { HabitatReplay } from './contract';

const DAYS = 7;

/** The last seven days as they happened: the units' finished tasks and the system's own lines, oldest first. */
export function habitatReplay(db: Db, now: Date): HabitatReplay {
  const to = now.toISOString();
  const from = new Date(now.getTime() - DAYS * 86_400_000).toISOString();
  const tasks = db
    .prepare(
      `SELECT agent_id, title, status, substr(result, 1, 2000) AS result, updated_at FROM agent_tasks
       WHERE engine_slot IS NOT NULL AND status IN ('done', 'waiting', 'failed') AND updated_at >= ? AND updated_at <= ?`,
    )
    .all(from, to) as { agent_id: number; title: string; status: string; result: string; updated_at: string }[];
  const log = db.prepare('SELECT at, text FROM habitat_log WHERE at >= ? AND at <= ?').all(from, to) as { at: string; text: string }[];
  const events: HabitatReplay['events'] = [
    ...tasks.map((t) => ({ at: t.updated_at, unit: t.agent_id, outcome: outcomeOf(t.status, t.result), text: truncate(t.title, 120) })),
    ...log.map((l) => ({ at: l.at, unit: null, outcome: null, text: truncate(l.text, 160) })),
  ];
  return { from, to, events: events.sort((a, b) => a.at.localeCompare(b.at)) };
}
