import type { Db } from '@main/db/connection';
import { hasTable } from '@main/db/util';
import type { CardinalArea } from './cardinal-map';

/**
 * The branches of the Cardinal's tree: the directions a part of REVERSE can grow in. The first ones come with the code
 * (CARDINAL_AREAS.grow), the rest grow out of knowledge cards (tree-growth.ts). Each counts the scout's visits, so the
 * least visited one is looked into next, and one that never gave anything dries up.
 */
type AreaGrow = Pick<CardinalArea, 'key' | 'name' | 'grow'>;

export interface Branch {
  text: string;
  /** what to search for (English); '' = the part's own queries */
  query: string;
  why: string;
  card: number | null;
  grown: boolean;
  dry: boolean;
  visits: number;
  at: string | null;
}

interface Row {
  text: string;
  query: string;
  why: string;
  card: number | null;
  grown: number;
  state: string;
  visits: number;
  changed_at: string;
}

const HAS = (db: Db): boolean => hasTable(db, 'cardinal_branches');

/** The part's branches: those of the code first, then the grown ones in the order they grew. */
export function branchesOf(db: Db, area: AreaGrow): Branch[] {
  const rows = HAS(db) ? (db.prepare('SELECT text, query, why, card, grown, state, visits, changed_at FROM cardinal_branches WHERE area = ? ORDER BY id').all(area.key) as Row[]) : [];
  const by = new Map(rows.map((r) => [r.text, r]));
  const make = (text: string, r: Row | undefined): Branch => ({
    text,
    query: r?.query ?? '',
    why: r?.why ?? '',
    card: r?.card ?? null,
    grown: r?.grown === 1,
    dry: r?.state === 'dry',
    visits: r?.visits ?? 0,
    at: r?.changed_at ?? null,
  });
  // a direction taken out of the code leaves its row behind; it is no branch any more
  return [...area.grow.map((t) => make(t, by.get(t))), ...rows.filter((r) => r.grown === 1 && !area.grow.includes(r.text)).map((r) => make(r.text, r))];
}

/**
 * Every direction of the code gets its row. The first time, with the visits it already had: until 23.12 the scout went
 * round a part's directions by turns, and only the part's own turn was written down (agent_meta `scout.turn:<key>`).
 */
export function ensureBranches(db: Db, areas: readonly AreaGrow[], now: Date): void {
  if (!HAS(db)) return;
  const at = now.toISOString();
  const first = !db.prepare('SELECT 1 FROM cardinal_branches LIMIT 1').get();
  const turnOf = db.prepare('SELECT value FROM agent_meta WHERE key = ?');
  const put = db.prepare('INSERT OR IGNORE INTO cardinal_branches (area, text, visits, created_at, changed_at) VALUES (?, ?, ?, ?, ?)');
  for (const a of areas) {
    const turns = first ? Number((turnOf.get(`scout.turn:${a.key}`) as { value: string } | undefined)?.value ?? 0) || 0 : 0;
    a.grow.forEach((text, i) => put.run(a.key, text, Math.floor(turns / a.grow.length) + (i < turns % a.grow.length ? 1 : 0), at, at));
  }
}

/** The scout went into this branch. */
export function noteVisit(db: Db, area: string, text: string): void {
  if (HAS(db)) db.prepare('UPDATE cardinal_branches SET visits = visits + 1 WHERE area = ? AND text = ?').run(area, text);
}

/** The topic a find of the scout carries: which part and which branch it was looking into. */
export const topicOf = (area: Pick<AreaGrow, 'name'>, direction: string): string => `Кардинал · ${area.name}: ${direction}`;

/** Back from a topic to its part and branch. Topics were cut to 80 letters until 23.12, so the start of a branch is enough. */
export function placeOfTopic<A extends AreaGrow>(db: Db, areas: readonly A[], topic: string): { area: A; branch: string | null } | null {
  const m = /^Кардинал · ([^:]+):\s*([\s\S]*)$/.exec(topic.trim());
  const area = m ? areas.find((a) => a.name === m[1]!.trim()) : undefined;
  if (!m || !area) return null;
  const said = m[2]!.replace(/(?:…|\.{3})$/, '').trim();
  const branch = said ? branchesOf(db, area).find((b) => b.text.startsWith(said) || said.startsWith(b.text)) : undefined;
  return { area, branch: branch?.text ?? null };
}

/** Knowledge cards nobody has answered yet, with the part and the branch they were found on. */
export function openCards(db: Db, areas: readonly AreaGrow[]): { id: number; area: string; branch: string | null }[] {
  if (!hasTable(db, 'archive_items')) return [];
  // a card a decided quest stands on has its answer: the quest's own
  const rows = db
    .prepare("SELECT i.id, i.topic FROM archive_items i LEFT JOIN agent_proposals p ON p.id = i.proposal_id WHERE i.layer = 'knowledge' AND i.settled = '' AND (p.id IS NULL OR p.status = 'proposed') ORDER BY i.id")
    .all() as { id: number; topic: string }[];
  return rows.flatMap((r) => {
    const at = placeOfTopic(db, areas, r.topic);
    return at ? [{ id: r.id, area: at.area.key, branch: at.branch }] : [];
  });
}

/** so many unanswered cards on one branch, and the scout looks elsewhere in the part first */
export const BRANCH_FULL = 3;
/** so many in one part, and the other parts go first: answering is what it needs, not more finds */
export const AREA_FULL = 6;

/** The branch the scout takes in this part: a live one with room for finds, the least visited, by turns among equals. */
export function pickBranch(branches: readonly Branch[], waiting: ReadonlyMap<string, number>, turn: number): Branch {
  const live = branches.filter((b) => !b.dry);
  const pool = live.length ? live : [...branches];
  const n = pool.length;
  return pool
    .map((b, i) => ({ b, full: Number((waiting.get(b.text) ?? 0) >= BRANCH_FULL), order: (i - (turn % n) + n) % n }))
    .sort((x, y) => x.full - y.full || x.b.visits - y.b.visits || x.order - y.order)[0]!.b;
}
