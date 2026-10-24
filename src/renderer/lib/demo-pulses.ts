import { emitPulse, useUniverse } from '../store/universe';
import { syslog } from '../store/syslog';

/**
 * Demo mode for screenshots only: open the page with `?demo=pulses` and a pulse runs along a
 * random thread every few seconds. Every line is marked `demo ·`. Without the flag nothing here
 * runs: the Summary reacts to real events only.
 */
export function startDemoPulses(): () => void {
  if (typeof location === 'undefined' || new URLSearchParams(location.search).get('demo') !== 'pulses') return () => undefined;
  const timer = setInterval(() => {
    const graph = useUniverse.getState().graph;
    if (!graph || graph.edges.length === 0) return;
    const e = graph.edges[Math.floor(Math.random() * graph.edges.length)]!;
    const code = (id: string) => graph.nodes.find((n) => n.id === id)?.code ?? id;
    const text = `demo · thread ${code(e.a)} → ${code(e.b)}`;
    syslog(text, 'hot');
    emitPulse({ path: [e.a, e.b], text, tone: 'hot', glance: e.b });
  }, 6000);
  return () => clearInterval(timer);
}
