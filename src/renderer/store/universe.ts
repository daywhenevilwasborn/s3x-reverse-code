import { create } from 'zustand';
import type { Graph } from '@shared/graph';
import { dashboardContract } from '@modules/dashboard/contract';
import { api } from '../lib/api';
import type { Pulse } from '../lib/pulses';

const dashboard = api(dashboardContract);

interface UniverseState {
  graph: Graph | null;
  today: string;
  /** changes only when the graph really changed: the scene rebuilds on it, not on every refresh */
  signature: string;
  load: () => Promise<void>;
}

const signatureOf = (g: Graph): string =>
  `${g.nodes.map((n) => `${n.id}:${n.kind}:${n.label}:${n.state}:${n.anomaly ?? ''}`).join('|')}#${g.edges.map((e) => `${e.a}-${e.b}`).join('|')}`;

export const useUniverse = create<UniverseState>((set, get) => ({
  graph: null,
  today: '',
  signature: '',
  load: async () => {
    try {
      const { graph, today } = await dashboard.graph();
      const signature = signatureOf(graph);
      if (signature === get().signature) return;
      set({ graph, today, signature });
    } catch {
      // the dashboard module may be disabled: the universe stays empty
    }
  },
}));

type PulseListener = (pulse: Pulse) => void;
const listeners = new Set<PulseListener>();
/** The scene (when mounted) animates pulses; the log and the Eye react regardless. */
export const onPulse = (listener: PulseListener): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
export const emitPulse = (pulse: Pulse): void => {
  for (const listener of listeners) listener(pulse);
};
