/**
 * The universe: the data of the desk as a graph. Pure functions (no DOM, no DB): the main process
 * builds a `Graph` from rows, the renderer turns it into a view (capped, clustered, laid out).
 *
 * Archetypes (the four simple fragments) for leads:
 *   hush   new / queued / paused / closed        quiet, waiting
 *   pulse  sent / replied / call                 activity
 *   frame  a follow-up is scheduled              structure
 *   glitch anomaly: overdue past the threshold, a duplicate, an unknown sender, a delivery failure
 */
export const ARCHETYPE_NAMES = ['hush', 'pulse', 'frame', 'glitch'] as const;
export type ArchetypeName = (typeof ARCHETYPE_NAMES)[number];

export type NodeType = 'project' | 'lead' | 'task' | 'signal' | 'cluster';
export type NodeKind = ArchetypeName | 'task' | 'signal' | 'project' | 'cluster';

export interface GraphNode {
  id: string;
  type: Exclude<NodeType, 'cluster'>;
  ref: number;
  /** Display code: P-01, L-017, T-05, S-009 */
  code: string;
  label: string;
  kind: NodeKind;
  /** why this node is an anomaly (violet), if it is */
  anomaly: string | null;
  /** short state text for lists (status / stage / due) */
  state: string;
  /** importance for capping: higher stays visible */
  rank: number;
}

export interface GraphEdge {
  a: string;
  b: string;
}

export interface Graph {
  nodes: GraphNode[];
  edges: GraphEdge[];
}

export const OVERDUE_ANOMALY_DAYS = 3;

const pad = (n: number, width: number): string => String(n).padStart(width, '0');
export const nodeId = (type: Exclude<NodeType, 'cluster'>, ref: number): string => `${type}:${ref}`;
export const nodeCode = (type: Exclude<NodeType, 'cluster'>, ref: number): string =>
  type === 'project' ? `P-${pad(ref, 2)}` : type === 'lead' ? `L-${pad(ref, 3)}` : type === 'task' ? `T-${pad(ref, 2)}` : `S-${pad(ref, 3)}`;

/* ------------------------------------------------------------------ building */

export interface LeadRow {
  id: number;
  name: string;
  status: string;
  url: string;
  notes: string;
  nextFollowUpOn: string | null;
  followUpsSent: number;
  updatedAt: string;
}
export interface ProjectRow {
  id: number;
  title: string;
  stage: string;
  deadline: string | null;
  clientId: number | null;
  clientName: string | null;
  updatedAt: string;
}
export interface TaskRow {
  id: number;
  title: string;
  dueOn: string | null;
  priority: number;
  projectId: number | null;
  updatedAt: string;
}
export interface SignalRow {
  id: number;
  title: string;
  body: string;
  read: boolean;
  receivedAt: string;
}
export interface GraphInput {
  today: string;
  leads: LeadRow[];
  projects: ProjectRow[];
  tasks: TaskRow[];
  signals: SignalRow[];
}

const norm = (s: string): string => s.trim().toLocaleLowerCase('ru-RU');
const dayDiff = (from: string, to: string): number => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
const identity = (l: LeadRow): string => {
  const url = l.url.trim().toLowerCase().replace(/^https?:\/\/(www\.)?/, '').replace(/\/+$/, '');
  return url ? `url:${url}` : `name:${norm(l.name)}`;
};
const UNKNOWN_SENDER = /unknown|неизвестн|nieznan/i;
const DELIVERY_FAILURE = /delivery (failed|failure)|undeliver|bounce|не доставлен|ошибка доставки/i;

/** Anomaly reason for a lead, or null. */
export function leadAnomaly(lead: LeadRow, today: string, duplicates: ReadonlySet<string>): string | null {
  if (UNKNOWN_SENDER.test(lead.name)) return 'unknown sender';
  if (DELIVERY_FAILURE.test(lead.notes)) return 'delivery failure';
  if (duplicates.has(identity(lead)) && !['won', 'lost', 'paused'].includes(lead.status)) return 'duplicate';
  if (lead.status === 'sent' && lead.nextFollowUpOn && dayDiff(lead.nextFollowUpOn, today) > OVERDUE_ANOMALY_DAYS) return 'overdue';
  return null;
}

export function leadArchetype(lead: LeadRow, today: string, anomaly: string | null): ArchetypeName {
  if (anomaly) return 'glitch';
  if (lead.status === 'sent') return lead.nextFollowUpOn && lead.nextFollowUpOn >= today && lead.followUpsSent < 9 ? 'frame' : 'pulse';
  if (lead.status === 'replied' || lead.status === 'call') return 'pulse';
  return 'hush';
}

const recency = (iso: string, now: number): number => {
  const days = Math.max(0, (now - Date.parse(iso)) / 86_400_000);
  return Number.isFinite(days) ? 1 / (1 + days / 7) : 0;
};

export function buildGraph(input: GraphInput): Graph {
  const now = Date.parse(`${input.today}T12:00:00Z`);
  const nodes: GraphNode[] = [];
  const edges: GraphEdge[] = [];
  const seen = new Set<string>();
  const edge = (a: string, b: string) => {
    if (a === b) return;
    const key = a < b ? `${a}|${b}` : `${b}|${a}`;
    if (seen.has(key)) return;
    seen.add(key);
    edges.push({ a, b });
  };

  const counts = new Map<string, number>();
  // a copy already set aside (paused, closed) is not a duplicate to worry about: only two live ones are (18.11)
  for (const l of input.leads) if (!['won', 'lost', 'paused'].includes(l.status)) counts.set(identity(l), (counts.get(identity(l)) ?? 0) + 1);
  const duplicates = new Set([...counts].filter(([, n]) => n > 1).map(([k]) => k));

  for (const p of input.projects) {
    const closed = p.stage === 'delivered' || p.stage === 'paid';
    nodes.push({ id: nodeId('project', p.id), type: 'project', ref: p.id, code: nodeCode('project', p.id), label: p.title, kind: 'project', anomaly: null, state: p.stage, rank: (closed ? 40 : 100) + recency(p.updatedAt, now) * 10 });
  }
  for (const l of input.leads) {
    const anomaly = leadAnomaly(l, input.today, duplicates);
    const kind = leadArchetype(l, input.today, anomaly);
    const closed = l.status === 'won' || l.status === 'lost';
    nodes.push({ id: nodeId('lead', l.id), type: 'lead', ref: l.id, code: nodeCode('lead', l.id), label: l.name, kind, anomaly, state: l.status, rank: (anomaly ? 70 : closed ? 10 : kind === 'hush' ? 25 : 45) + recency(l.updatedAt, now) * 20 });
  }
  for (const t of input.tasks) {
    const urgent = t.dueOn !== null && t.dueOn <= input.today;
    nodes.push({ id: nodeId('task', t.id), type: 'task', ref: t.id, code: nodeCode('task', t.id), label: t.title, kind: 'task', anomaly: null, state: t.dueOn ?? '', rank: (urgent ? 50 : 20) + (4 - t.priority) * 3 + recency(t.updatedAt, now) * 8 });
  }
  for (const s of input.signals) {
    nodes.push({ id: nodeId('signal', s.id), type: 'signal', ref: s.id, code: nodeCode('signal', s.id), label: s.title, kind: 'signal', anomaly: null, state: s.read ? 'read' : 'new', rank: (s.read ? 8 : 35) + recency(s.receivedAt, now) * 20 });
  }

  const projectsByClient = new Map<number, ProjectRow[]>();
  for (const p of input.projects) {
    if (p.clientId === null) continue;
    projectsByClient.set(p.clientId, [...(projectsByClient.get(p.clientId) ?? []), p]);
  }
  // project → project by shared client
  for (const list of projectsByClient.values()) {
    for (let i = 1; i < list.length; i += 1) edge(nodeId('project', list[i - 1]!.id), nodeId('project', list[i]!.id));
  }
  // task → project
  const projectIds = new Set(input.projects.map((p) => p.id));
  for (const t of input.tasks) if (t.projectId !== null && projectIds.has(t.projectId)) edge(nodeId('task', t.id), nodeId('project', t.projectId));
  // lead → project: the lead is the client of the project (same name)
  const clientNames = new Map<string, ProjectRow[]>();
  for (const p of input.projects) if (p.clientName) clientNames.set(norm(p.clientName), [...(clientNames.get(norm(p.clientName)) ?? []), p]);
  for (const l of input.leads) for (const p of clientNames.get(norm(l.name)) ?? []) edge(nodeId('lead', l.id), nodeId('project', p.id));
  // signal / task → lead or project, when the text names it
  const named = [
    ...input.leads.map((l) => ({ id: nodeId('lead', l.id), name: norm(l.name) })),
    ...input.projects.map((p) => ({ id: nodeId('project', p.id), name: norm(p.title) })),
  ].filter((n) => n.name.length >= 4);
  for (const s of input.signals) {
    const text = norm(`${s.title} ${s.body}`);
    const hit = named.find((n) => text.includes(n.name));
    if (hit) edge(nodeId('signal', s.id), hit.id);
  }
  for (const t of input.tasks) {
    if (t.projectId !== null) continue;
    const text = norm(t.title);
    const hit = named.find((n) => text.includes(n.name));
    if (hit) edge(nodeId('task', t.id), hit.id);
  }
  return { nodes, edges };
}

/* ------------------------------------------------------------------ view */

export interface ViewNode {
  id: string;
  type: NodeType;
  code: string;
  label: string;
  kind: NodeKind;
  anomaly: string | null;
  state: string;
  /** cluster: how many nodes it stands for and which */
  count: number;
  members: string[];
  /** stable scene position */
  x: number;
  y: number;
  z: number;
  /** scale factor by importance (projects are the big fragments) */
  s: number;
  /** matches the current direction line */
  focus: boolean;
}

export interface GraphView {
  nodes: ViewNode[];
  edges: GraphEdge[];
  /** nodes in the whole graph / bound threads / anomaly present */
  fragments: number;
  bound: number;
  fault: boolean;
  hidden: number;
}

export const DEFAULT_CAP = 60;

/** mulberry32 over a string seed: a stable jitter, identical on every launch. */
export function seeded(seed: string): () => number {
  let h = 1779033703 ^ seed.length;
  for (let i = 0; i < seed.length; i += 1) {
    h = Math.imul(h ^ seed.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  let a = h >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const ROWS: Record<NodeType, { y: number; per: number; gap: number; z: number; s: number; dy: number }> = {
  project: { y: 0.6, per: 5, gap: 1.0, z: 0, s: 1.1, dy: 1.15 },
  lead: { y: -1.2, per: 8, gap: 0.5, z: 0.4, s: 0.62, dy: 0.8 },
  task: { y: -2.6, per: 9, gap: 0.45, z: 0.8, s: 0.5, dy: 0.6 },
  signal: { y: -3.4, per: 10, gap: 0.45, z: 0.4, s: 0.42, dy: 0.6 },
  cluster: { y: -3.4, per: 6, gap: 0.5, z: 0.5, s: 0.7, dy: 0.6 },
};
const SPAN = 9.6;

/** Rows by type, evenly spread, with seeded jitter: no layout jumps between launches. */
export function layoutRows(nodes: Omit<ViewNode, 'x' | 'y' | 'z' | 's'>[]): ViewNode[] {
  const byType = new Map<NodeType, Omit<ViewNode, 'x' | 'y' | 'z' | 's'>[]>();
  for (const n of nodes) byType.set(n.type, [...(byType.get(n.type) ?? []), n]);
  const out: ViewNode[] = [];
  let yShift = 0;
  for (const type of ['project', 'lead', 'task', 'signal', 'cluster'] as const) {
    const list = (byType.get(type) ?? []).sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }));
    const cfg = ROWS[type];
    const rowsCount = Math.max(1, Math.ceil(list.length / cfg.per));
    list.forEach((n, i) => {
      const row = Math.floor(i / cfg.per);
      const inRow = Math.min(cfg.per, list.length - row * cfg.per);
      const col = i - row * cfg.per;
      const rnd = seeded(n.id);
      const step = Math.min(SPAN / Math.max(1, inRow), cfg.gap * 2.4);
      const x = (col - (inRow - 1) / 2) * step + (row % 2 ? step * 0.25 : 0) + (rnd() - 0.5) * step * 0.22;
      const y = cfg.y + yShift - row * cfg.dy + (rnd() - 0.5) * 0.14;
      out.push({ ...n, x, y, z: cfg.z + rnd() * 0.5, s: cfg.s * (n.type === 'project' ? 0.92 + rnd() * 0.3 : 1) });
    });
    if (list.length > 0) yShift -= (rowsCount - 1) * cfg.dy;
  }
  return out;
}

/** Local layout for a layer: the entity in the middle, its neighbours on an ellipse around it. */
export function layoutLayer(center: Omit<ViewNode, 'x' | 'y' | 'z' | 's'>, around: Omit<ViewNode, 'x' | 'y' | 'z' | 's'>[]): ViewNode[] {
  const order: NodeType[] = ['project', 'lead', 'task', 'signal', 'cluster'];
  const sorted = [...around].sort((a, b) => order.indexOf(a.type) - order.indexOf(b.type) || a.id.localeCompare(b.id, 'en', { numeric: true }));
  const out: ViewNode[] = [{ ...center, x: 0, y: -0.2, z: 0.6, s: center.type === 'project' ? 1.5 : 1.3 }];
  sorted.forEach((n, i) => {
    const ang = -Math.PI / 2 + (i / Math.max(1, sorted.length)) * Math.PI * 2 + 0.2;
    const rnd = seeded(n.id);
    const ring = 1 + Math.floor(i / 14) * 0.45;
    out.push({ ...n, x: Math.cos(ang) * 4.1 * ring + (rnd() - 0.5) * 0.2, y: -0.2 + Math.sin(ang) * 2.15 * ring, z: rnd() * 0.5, s: ROWS[n.type].s * 1.1 });
  });
  return out;
}

const bare = (n: GraphNode, count = 1, members: string[] = []): Omit<ViewNode, 'x' | 'y' | 'z' | 's'> => ({
  id: n.id,
  type: n.type,
  code: n.code,
  label: n.label,
  kind: n.kind,
  anomaly: n.anomaly,
  state: n.state,
  count,
  members,
  focus: false,
});

/** Words of the direction line that identify a project ("imauto · stage 1" → imauto, stage). */
export function directionMatches(graph: Graph, direction: string): Set<string> {
  const words = norm(direction).match(/[\p{L}\p{N}]+/gu)?.filter((w) => w.length >= 3) ?? [];
  const out = new Set<string>();
  if (words.length === 0) return out;
  for (const n of graph.nodes) {
    if (n.type !== 'project') continue;
    const label = norm(n.label);
    if (words.some((w) => label.includes(w))) out.add(n.id);
  }
  return out;
}

export function neighboursOf(graph: Graph, id: string): string[] {
  const out: string[] = [];
  for (const e of graph.edges) {
    if (e.a === id) out.push(e.b);
    else if (e.b === id) out.push(e.a);
  }
  return out;
}

/**
 * The scene: the whole universe (capped, the rest clustered) or, with `focus`, the layer of one
 * entity with its neighbours. A cluster as `focus` shows the nodes it stands for.
 */
export function viewOf(graph: Graph, options: { cap?: number; focus?: string | null; direction?: string; clusterMembers?: Record<string, string[]> } = {}): GraphView {
  const cap = options.cap ?? DEFAULT_CAP;
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const focusSet = directionMatches(graph, options.direction ?? '');
  const fault = graph.nodes.some((n) => n.anomaly);
  const base = { fragments: graph.nodes.length, bound: graph.edges.length, fault };
  const mark = (nodes: ViewNode[]): ViewNode[] => nodes.map((n) => ({ ...n, focus: focusSet.has(n.id) }));

  const focus = options.focus ?? null;
  if (focus) {
    const members = options.clusterMembers?.[focus];
    if (members) {
      const list = members.map((id) => byId.get(id)).filter((n): n is GraphNode => !!n).sort((a, b) => b.rank - a.rank).slice(0, 48);
      const nodes = mark(layoutRows(list.map((n) => bare(n))));
      const ids = new Set(nodes.map((n) => n.id));
      return { nodes, edges: graph.edges.filter((e) => ids.has(e.a) && ids.has(e.b)), ...base, hidden: Math.max(0, members.length - list.length) };
    }
    const center = byId.get(focus);
    if (center) {
      const around = neighboursOf(graph, focus).map((id) => byId.get(id)).filter((n): n is GraphNode => !!n).sort((a, b) => b.rank - a.rank);
      const shown = around.slice(0, 40);
      const nodes = mark(layoutLayer(bare(center), shown.map((n) => bare(n))));
      const ids = new Set(nodes.map((n) => n.id));
      return { nodes, edges: graph.edges.filter((e) => ids.has(e.a) && ids.has(e.b)), ...base, hidden: Math.max(0, around.length - shown.length) };
    }
  }

  const ranked = [...graph.nodes].sort((a, b) => b.rank - a.rank || a.id.localeCompare(b.id, 'en', { numeric: true }));
  const keep = ranked.slice(0, cap);
  const keepIds = new Set(keep.map((n) => n.id));
  const rest = ranked.slice(cap);
  const clusters = new Map<string, GraphNode[]>();
  for (const n of rest) clusters.set(n.type, [...(clusters.get(n.type) ?? []), n]);
  const clusterNodes: Omit<ViewNode, 'x' | 'y' | 'z' | 's'>[] = [];
  const clusterOf = new Map<string, string>();
  for (const [type, members] of clusters) {
    const id = `cluster:${type}`;
    for (const m of members) clusterOf.set(m.id, id);
    clusterNodes.push({ id, type: 'cluster', code: `+${members.length}`, label: type, kind: 'cluster', anomaly: members.some((m) => m.anomaly) ? 'anomaly inside' : null, state: type, count: members.length, members: members.map((m) => m.id), focus: false });
  }
  const nodes = mark(layoutRows([...keep.map((n) => bare(n)), ...clusterNodes]));
  const seen = new Set<string>();
  const edges: GraphEdge[] = [];
  for (const e of graph.edges) {
    const a = keepIds.has(e.a) ? e.a : clusterOf.get(e.a);
    const b = keepIds.has(e.b) ? e.b : clusterOf.get(e.b);
    if (!a || !b || a === b) continue;
    const key = a < b ? `${a}|${b}` : `${b}|${a}`;
    if (seen.has(key)) continue;
    seen.add(key);
    edges.push({ a, b });
  }
  return { nodes, edges, ...base, hidden: rest.length };
}

/** Shortest path between two nodes along the edges (the thread a pulse travels), or null. */
export function pathBetween(edges: readonly GraphEdge[], from: string, to: string): string[] | null {
  if (from === to) return [from];
  const adj = new Map<string, string[]>();
  for (const e of edges) {
    adj.set(e.a, [...(adj.get(e.a) ?? []), e.b]);
    adj.set(e.b, [...(adj.get(e.b) ?? []), e.a]);
  }
  const prev = new Map<string, string>([[from, from]]);
  const queue = [from];
  while (queue.length) {
    const cur = queue.shift()!;
    for (const next of adj.get(cur) ?? []) {
      if (prev.has(next)) continue;
      prev.set(next, cur);
      if (next === to) {
        const path = [to];
        let p = to;
        while (p !== from) {
          p = prev.get(p)!;
          path.unshift(p);
        }
        return path;
      }
      queue.push(next);
    }
  }
  return null;
}

/** Stable fragment (0…count-1) for an id: the same project always gets the same shard. */
export function fragmentIndex(ref: number, count: number): number {
  return Math.floor(seeded(`frag:${ref}`)() * count);
}
