import { nodeId, neighboursOf, type Graph } from '@shared/graph';

export interface Pulse {
  /** nodes the light runs through, in order (one node = a flash) */
  path: string[];
  /** log line, system voice: `reply received · L-017 → P-01` */
  text: string;
  tone: 'plain' | 'hot' | 'glitch';
  /** node the Eye glances at */
  glance: string | null;
}

export interface ActivityEvent {
  module: string;
  kind: string;
  refId: number | null;
  params: Record<string, string | number | boolean | null>;
}

const code = (graph: Graph, id: string): string => graph.nodes.find((n) => n.id === id)?.code ?? id;

/** First neighbour, projects first: the other end of the thread a pulse travels. */
function partner(graph: Graph, id: string): string | null {
  const around = neighboursOf(graph, id);
  return around.find((n) => n.startsWith('project:')) ?? around[0] ?? null;
}

const along = (graph: Graph, from: string, text: (to: string | null) => string, tone: Pulse['tone'] = 'plain'): Pulse | null => {
  if (!graph.nodes.some((n) => n.id === from)) return null;
  const to = partner(graph, from);
  return { path: to ? [from, to] : [from], text: text(to), tone, glance: to ?? from };
};

/**
 * Maps a real event (never a timer) to a pulse: which thread lights up, what the log says, where
 * the Eye looks. Returns null for activity that is not worth a pulse.
 */
export function pulseFor(graph: Graph, e: ActivityEvent): Pulse | null {
  const ref = e.refId;
  switch (e.kind) {
    case 'signal.received': {
      if (ref === null) return null;
      const id = nodeId('signal', ref);
      return along(graph, id, (to) => (to ? `signal ${code(graph, id)} · bound to ${code(graph, to)}` : `signal received · ${code(graph, id)}`), 'hot');
    }
    case 'lead.status': {
      if (ref === null || (e.params['status'] !== 'replied' && e.params['status'] !== 'call')) return null;
      const id = nodeId('lead', ref);
      return along(graph, id, (to) => (to ? `reply received · ${code(graph, id)} → ${code(graph, to)}` : `reply received · ${code(graph, id)}`), 'hot');
    }
    case 'lead.sent':
    case 'lead.followup': {
      if (ref === null) return null;
      const id = nodeId('lead', ref);
      return along(graph, id, () => `message marked · ${code(graph, id)}`);
    }
    case 'lead.followup_due': {
      if (ref === null) return null;
      const id = nodeId('lead', ref);
      return along(graph, id, () => `follow-up due · ${code(graph, id)}`, 'hot');
    }
    case 'task.surfaced': {
      if (ref === null) return null;
      const id = nodeId('task', ref);
      return along(graph, id, (to) => (to ? `task surfaced · ${code(graph, id)} → ${code(graph, to)}` : `task surfaced · ${code(graph, id)}`));
    }
    case 'action.done': {
      const target = typeof e.params['ref'] === 'string' ? e.params['ref'] : null;
      if (target && graph.nodes.some((n) => n.id === target)) return along(graph, target, () => `action executed · ${code(graph, target)}`, 'hot');
      return { path: [], text: `action executed${ref !== null ? ` · #${ref}` : ''}`, tone: 'hot', glance: null };
    }
    default:
      return null;
  }
}
