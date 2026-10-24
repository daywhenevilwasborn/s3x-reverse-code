import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { viewOf, type Graph, type GraphView } from '@shared/graph';
import { ru } from '../../i18n/ru';
import { cx } from '../../lib/cx';
import { gazeToward } from '../Eye/attention';
import { eyeDriver } from '../Eye/driver';
import { Eye } from '../Eye/Eye';
import { onPulse, useUniverse } from '../../store/universe';
import { UniverseScene } from './scene';

/** Keeps the clusters of the root view addressable while a layer is open. */
function clusterMembers(graph: Graph): Record<string, string[]> {
  const root = viewOf(graph);
  return Object.fromEntries(root.nodes.filter((n) => n.type === 'cluster').map((n) => [n.id, n.members]));
}

export interface UniverseApi {
  view: GraphView;
  /** layer stack, root first: [] = the whole universe */
  stack: string[];
  descend(id: string): void;
  up(): void;
}

export function useUniverseView(direction: string): UniverseApi & { graph: Graph | null } {
  const graph = useUniverse((s) => s.graph);
  const [stack, setStack] = useState<string[]>([]);
  const empty: Graph = useMemo(() => ({ nodes: [], edges: [] }), []);
  const g = graph ?? empty;
  const members = useMemo(() => clusterMembers(g), [g]);
  // a layer whose entity disappeared falls back to the parent
  const valid = stack.filter((id) => g.nodes.some((n) => n.id === id) || id in members);
  const focus = valid.at(-1) ?? null;
  const view = useMemo(() => viewOf(g, { focus, direction, clusterMembers: members }), [g, focus, direction, members]);
  const descend = useCallback((id: string) => setStack((s) => (s.at(-1) === id ? s : [...s, id])), []);
  const up = useCallback(() => setStack((s) => s.slice(0, -1)), []);
  return { graph, view, stack: valid, descend, up };
}

/** Breadcrumbs: Сводка › P-01 › L-017. Clicking a crumb goes back to that layer. */
export function Breadcrumbs({ graph, stack, onTo }: { graph: Graph | null; stack: string[]; onTo: (depth: number) => void }) {
  const label = (id: string): string => graph?.nodes.find((n) => n.id === id)?.code ?? (id.startsWith('cluster:') ? ru.universe.types['cluster'] ?? id : id);
  return (
    <nav className="crumbs" aria-label="layers">
      <button type="button" className={cx('crumbs__item', stack.length === 0 && 'is-current')} onClick={() => onTo(0)}>
        {ru.universe.root}
      </button>
      {stack.map((id, i) => (
        <span key={`${id}-${i}`} className="crumbs__part">
          <span className="crumbs__sep">›</span>
          <button type="button" className={cx('crumbs__item', i === stack.length - 1 && 'is-current')} onClick={() => onTo(i + 1)}>
            {label(id)}
          </button>
        </span>
      ))}
    </nav>
  );
}

/** The right-hand INDEX: every node of the view; hover lights the node, click descends. */
export function Index({ view, hot, onHover, onPick }: { view: GraphView; hot: string | null; onHover: (id: string | null) => void; onPick: (id: string) => void }) {
  return (
    <div className="index">
      <h6>{ru.universe.index}</h6>
      <div className="index__list">
        {view.nodes.map((n) => (
          <button
            type="button"
            key={n.id}
            className={cx('index__row', hot === n.id && 'is-hot', n.anomaly && 'is-glitch', n.focus && 'is-focus')}
            onPointerEnter={() => onHover(n.id)}
            onPointerLeave={() => onHover(null)}
            onFocus={() => onHover(n.id)}
            onBlur={() => onHover(null)}
            onClick={() => onPick(n.id)}
            title={n.anomaly ?? n.label}
          >
            <i>{n.code}</i>
            <span>{n.label}</span>
          </button>
        ))}
        {view.hidden > 0 && <div className="index__more">{ru.universe.more(view.hidden)}</div>}
      </div>
    </div>
  );
}

/** The WebGL scene: nodes, threads, pulses; the Eye on top looks where attention goes. */
export function Scene({ view, api, hot, onHot, onFail }: { view: GraphView; api: UniverseApi; hot: string | null; onHot: (id: string | null) => void; onFail: () => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const labels = useRef<HTMLDivElement>(null);
  const eyeBox = useRef<HTMLDivElement>(null);
  const scene = useRef<UniverseScene | null>(null);
  const latest = useRef({ view, api, onHot, hot });
  latest.current = { view, api, onHot, hot };
  const direction = useMemo(() => new Set(view.nodes.filter((n) => n.focus).map((n) => n.id)), [view]);

  useEffect(() => {
    const el = canvas.current;
    const layer = labels.current;
    if (!el || !layer) return;
    let s: UniverseScene;
    try {
      s = new UniverseScene(el, layer, {
        onHover: (id) => {
          latest.current.onHot(id);
        },
        onPick: (id) => latest.current.api.descend(id),
      });
    } catch {
      onFail();
      return;
    }
    scene.current = s;
    s.resize();
    s.setView(latest.current.view, new Set());
    const observer = new ResizeObserver(() => s.resize());
    observer.observe(el);
    const reduced = () => document.documentElement.dataset['motion'] === 'reduced' || matchMedia('(prefers-reduced-motion: reduce)').matches;
    const offTick = eyeDriver.onTick((dt, time) => {
      s.tick(dt, time, reduced());
      // the Eye follows the hovered or selected node
      const focusId = latest.current.hot;
      const box = eyeBox.current?.getBoundingClientRect();
      const base = el.getBoundingClientRect();
      const at = focusId ? s.screenOf(focusId) : null;
      if (focusId && at && box) {
        const eye = { x: box.left + box.width / 2 - base.left, y: box.top + box.height / 2 - base.top };
        eyeDriver.focus(gazeToward(eye, at, { x: base.width * 0.5, y: base.height * 0.62 }));
      } else eyeDriver.focus(null);
    });
    const offPulse = onPulse((pulse) => {
      const path = pulse.path.filter((id) => s.has(id));
      if (path.length > 0) s.pulse(path);
      const glance = pulse.glance ? s.screenOf(pulse.glance) : null;
      const box = eyeBox.current?.getBoundingClientRect();
      const base = el.getBoundingClientRect();
      if (glance && box) eyeDriver.glanceAt(gazeToward({ x: box.left + box.width / 2 - base.left, y: box.top + box.height / 2 - base.top }, glance, { x: base.width * 0.5, y: base.height * 0.62 }));
    });
    return () => {
      offTick();
      offPulse();
      observer.disconnect();
      eyeDriver.focus(null);
      s.dispose();
      scene.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    scene.current?.setView(view, direction);
  }, [view, direction]);

  useEffect(() => {
    scene.current?.setExternalHover(hot);
  }, [hot]);

  return (
    <div className="universe__stage">
      <canvas ref={canvas} className="universe__canvas" />
      <div ref={labels} className="universe__labels" />
      <div ref={eyeBox} className="universe__eye">
        <Eye size="hero" />
      </div>
    </div>
  );
}

/** Keyboard: arrows move between the neighbours of the current layer, Enter descends, Esc goes up. */
export function useUniverseKeys(api: UniverseApi, graph: Graph | null, hot: string | null, setHot: (id: string | null) => void, enabled: boolean): void {
  const ref = useRef({ api, graph, hot });
  ref.current = { api, graph, hot };
  useEffect(() => {
    if (!enabled) return;
    const handler = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const { api: a, hot: h } = ref.current;
      if (e.key === 'Escape' || e.key === 'Backspace') {
        if (a.stack.length > 0) {
          e.preventDefault();
          a.up();
          setHot(null);
        }
        return;
      }
      const ids = a.view.nodes.map((n) => n.id);
      if (ids.length === 0) return;
      const at = h ? ids.indexOf(h) : -1;
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
        e.preventDefault();
        setHot(ids[(at + 1) % ids.length] ?? null);
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
        e.preventDefault();
        setHot(ids[(at <= 0 ? ids.length : at) - 1] ?? null);
      } else if (e.key === 'Enter' && h) {
        e.preventDefault();
        a.descend(h);
        setHot(null);
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [enabled, setHot]);
}

