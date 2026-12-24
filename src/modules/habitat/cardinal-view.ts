import type { Db } from '@main/db/connection';
import { hasTable } from '@main/db/util';
import type { Mechanics } from '@shared/settings';
import { areaHistory, areaStates, CARDINAL_AREAS, CARDINAL_SCOUT_TITLE, knowledgeTree, pickArea, SCOUT_EVERY_HOURS, SCOUT_SLUG } from '@modules/agents/api';
import type { CardinalMapView } from './contract';

/**
 * The Cardinal's map as «Среда» draws it: every part of REVERSE with its number, its gap, the scout's visits and
 * finds, and the readiness by day from cardinal_area_days. Read only: the rows are written by the office's tick.
 */
const meta = (db: Db, key: string): string | null => (db.prepare('SELECT value FROM agent_meta WHERE key = ?').get(key) as { value: string } | undefined)?.value ?? null;

export function cardinalMapView(db: Db, now: Date, mechanics: Partial<Mechanics> = {}): Omit<CardinalMapView, 'pain'> {
  const states = areaStates(db, now);
  const history = areaHistory(db, now, 30);
  const days = [...new Set(history.map((h) => h.day))];
  const today = now.toISOString().slice(0, 10);
  const archive = hasTable(db, 'archive_items');
  const finds = archive ? db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(layer IN ('knowledge', 'rule')), 0) AS k FROM archive_items WHERE topic LIKE ?") : null;
  const latest = archive ? db.prepare('SELECT title, layer, created_at AS at FROM archive_items WHERE topic LIKE ? ORDER BY id DESC LIMIT 3') : null;

  const areas = CARDINAL_AREAS.map((a, i) => {
    const s = states[i]!.state;
    const like = `Кардинал · ${a.name}:%`;
    const f = finds?.get(like) as { n: number; k: number } | undefined;
    const own = new Map(history.filter((h) => h.area === a.key).map((h) => [h.day, h.deficit]));
    // today's point is the live number, so the line ends where the ring stands
    own.set(today, s.deficit);
    const line = [...new Set([...days, today])].sort().map((day) => {
      const d = own.get(day);
      return { day, readiness: d === undefined || d === null ? null : 1 - d };
    });
    return {
      key: a.key,
      name: a.name,
      short: a.short,
      why: a.why,
      now: a.now,
      grow: [...a.grow],
      value: s.value,
      target: s.target,
      deficit: s.deficit,
      scoutedAt: meta(db, `scout.area:${a.key}`),
      finds: f?.n ?? 0,
      knowledge: f?.k ?? 0,
      latest: (latest?.all(like) as { title: string; layer: string; at: string }[] | undefined) ?? [],
      history: line,
    };
  });

  const measured = areas.filter((a) => a.deficit !== null);
  const readiness = measured.length ? measured.reduce((sum, a) => sum + (1 - a.deficit!), 0) / measured.length : null;
  const byDay = new Map<string, number[]>();
  for (const a of areas) for (const h of a.history) if (h.readiness !== null) byDay.set(h.day, [...(byDay.get(h.day) ?? []), h.readiness]);
  const progress = [...byDay.entries()].sort(([x], [y]) => x.localeCompare(y)).map(([day, v]) => ({ day, readiness: v.reduce((s, x) => s + x, 0) / v.length }));

  const { next, ...scout } = scoutOf(db, now);
  return { areas, tree: { ...knowledgeTree(db, now, mechanics), next }, readiness, progress, scout };
}

function scoutOf(db: Db, now: Date): CardinalMapView['scout'] & { next: string | null } {
  const held = meta(db, 'selfdev') === '0' ? 'саморазвитие остановлено' : meta(db, 'autorun') !== '1' ? 'автозапуск офиса выключен' : null;
  const agent = hasTable(db, 'agents') ? (db.prepare('SELECT id FROM agents WHERE slug = ?').get(SCOUT_SLUG) as { id: number } | undefined) : undefined;
  const nameOf = (title: string | undefined): string | null => (title?.startsWith(CARDINAL_SCOUT_TITLE) ? title.slice(CARDINAL_SCOUT_TITLE.length).trim() : null);
  const busyTask = agent ? (db.prepare("SELECT title FROM agent_tasks WHERE agent_id = ? AND status IN ('queued', 'running') ORDER BY id DESC LIMIT 1").get(agent.id) as { title: string } | undefined) : undefined;
  const last = agent ? (db.prepare('SELECT title, created_at AS at FROM agent_tasks WHERE agent_id = ? ORDER BY id DESC LIMIT 1').get(agent.id) as { title: string; at: string } | undefined) : undefined;
  const nextAt = last ? new Date(Math.max(now.getTime(), Date.parse(last.at) + SCOUT_EVERY_HOURS * 3_600_000)).toISOString() : now.toISOString();
  const next = pickArea(
    db,
    now,
    (key) => meta(db, `scout.area:${key}`),
    (key) => Number(meta(db, `scout.turn:${key}`) ?? 0) || 0,
  );
  return {
    busy: busyTask ? (nameOf(busyTask.title) ?? 'разведка') : null,
    lastAt: last?.at ?? null,
    lastArea: nameOf(last?.title),
    nextAt: busyTask ? null : nextAt,
    nextArea: busyTask ? null : next.area.name,
    next: busyTask || held ? null : `branch:${next.area.key}:${next.direction}`,
    held,
  };
}
