import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react';
import type { TreeNode, TreeState } from '@shared/cardinal-tree';
import { toDayKey } from '@shared/dates';
import { ru } from '@renderer/i18n/ru';
import { Button } from '@renderer/components/ui';
import { prefersReducedMotion } from '@renderer/components/Eye/driver';
import { notify } from '@renderer/store/ui';
import { shellContract } from '@shared/contracts/core';
import { api } from '@renderer/lib/api';
import { cx } from '@renderer/lib/cx';
import { errorText } from '@renderer/lib/errors';
import { formatDay } from '@renderer/lib/format';
import { habitatContract, type CardinalMapView } from './contract';
import { AreaCard, bandOf, type AreaPain } from './cardinal-card';
import { layoutTree, lookAt, placeNames, R_AREA, R_BRANCH, R_DISC, STRETCH, TREE_CX, TREE_CY, TREE_H, TREE_W, wholeView, ZOOM_MAX, type PlacedNode, type Point, type ViewBox } from './tree-layout';
import './cardinal-tree.css';

/**
 * The Cardinal's map as a tree of knowledge, after the passive tree of an action RPG: the core, the parts of REVERSE
 * round it, their branches, and on the branches what the system found, built and learned. It grows by itself
 * (agents/cardinal/tree-growth.ts); the picture only shows the records. The shape tells what a node is, the light how
 * far it came: dark, a bud, growing, in the system, bearing fruit, hollow. A light runs from the core to the parts
 * where something bears fruit. A bud can be answered here: «вырастить» or «не нужно».
 */
const habitat = api(habitatContract);
const shell = api(shellContract);

const R_NODE = 25;
const R_CORE = 50;
const CIRC = 2 * Math.PI * R_NODE;
const STATE_WORD: Record<TreeState, string> = { dark: 'не тронуто', seen: 'разведано, пусто', bud: 'почка: ждёт ответа', growing: 'растёт', taken: 'в деле', fruit: 'плодоносит', hollow: 'пустой: не работает' };
const KIND_WORD: Record<TreeNode['kind'], string> = { branch: 'ВЕТКА', card: 'ЗНАНИЕ', quest: 'КВЕСТ', rule: 'ПРАВИЛО', mechanic: 'МЕХАНИКА' };
type Focus = 'taken' | 'fruit' | 'growing' | 'bud' | 'hollow';
const inFocus = (f: Focus, s: TreeState): boolean => (f === 'taken' ? s === 'taken' || s === 'fruit' || s === 'hollow' : s === f);

const titleOf = (n: TreeNode): string => (n.kind === 'mechanic' ? (ru.settings.mechanics.items[n.id.slice(5)]?.label ?? n.id.slice(5)) : n.title);
const detailOf = (n: TreeNode): string => (n.kind === 'mechanic' ? (ru.settings.mechanics.items[n.id.slice(5)]?.about ?? '') : n.detail);

/** the owner's local day of a moment */
const dayOf = (at: string): string => formatDay(toDayKey(new Date(at)));

/** a node's shape says what it is */
function Shape({ n }: { n: TreeNode }) {
  switch (n.kind) {
    case 'branch':
      return <path className="hab-tree__shape" d="M0,-8 L8,0 L0,8 L-8,0 Z" />;
    case 'quest':
      return <path className="hab-tree__shape" d="M-3.6,-6.4 L3.6,-6.4 L7.2,0 L3.6,6.4 L-3.6,6.4 L-7.2,0 Z" />;
    case 'rule':
      return <path className="hab-tree__shape" d="M0,-7.6 L7,5 L-7,5 Z" />;
    case 'mechanic':
      return (
        <>
          <circle className="hab-tree__shape" r="7" />
          <circle className="hab-tree__rim" r="10.5" />
        </>
      );
    default:
      return <circle className="hab-tree__shape" r="5.6" />;
  }
}

function NodeCard({ n, area, below, onOpen, onAnswered }: { n: TreeNode; area: string; below: TreeNode[]; onOpen: (id: string) => void; onAnswered: () => void }) {
  const [busy, setBusy] = useState(false);
  const answer = async (how: 'grow' | 'drop'): Promise<void> => {
    setBusy(true);
    try {
      const r = await habitat.treeAnswer({ card: Number(n.id.slice(5)), how });
      notify(`> ${r.message}`);
      onAnswered();
    } catch (e) {
      notify(errorText(e), 'warn');
    } finally {
      setBusy(false);
    }
  };
  // the same hand on a rule as in «Кодексе» below, right where its record is read
  const rule = async (act: 'veto' | 'pin'): Promise<void> => {
    setBusy(true);
    try {
      await habitat.ruleAct({ id: Number(n.id.slice(5)), act });
      notify(act === 'veto' ? '> правило снято из брифа агента' : '> правило закреплено');
      if (act === 'veto') onAnswered();
    } catch (e) {
      notify(errorText(e), 'warn');
    } finally {
      setBusy(false);
    }
  };
  const detail = detailOf(n);
  return (
    <aside className={cx('hab-cmap__card', 'hab-tree__card', `is-${n.state}`)} key={n.id} aria-live="polite">
      <div className="hab-tree__kind mono">
        {KIND_WORD[n.kind]} · {area.toUpperCase()}
        {n.at && ` · ${dayOf(n.at).toUpperCase()}`}
      </div>
      <div className="hab-cmap__cardhead">
        <span className="hab-cmap__name">{titleOf(n)}</span>
        <span className="hab-cmap__chip">{n.dry ? 'высохла' : STATE_WORD[n.state]}</span>
      </div>
      <dl className="hab-cmap__facts">
        <div>
          <dt className="mono">ПО ЗАПИСЯМ</dt>
          <dd className="hab-tree__proof">{n.proof}</dd>
        </div>
        {detail && (
          <div>
            <dt className="mono">{n.kind === 'branch' ? 'ЗАЧЕМ ВЫРОСЛА' : 'ЧТО ЭТО ДАЁТ'}</dt>
            <dd>{detail}</dd>
          </div>
        )}
        {n.url && (
          <div>
            <dt className="mono">ОТКУДА</dt>
            <dd className="hab-tree__url mono">
              <button type="button" onClick={() => void shell.openExternal({ url: n.url })}>
                {n.url}
              </button>
            </dd>
          </div>
        )}
        {below.length > 0 && (
          <div>
            <dt className="mono">НА НЕЙ РАСТЁТ</dt>
            <dd>
              <NodeList list={below} onOpen={onOpen} />
            </dd>
          </div>
        )}
      </dl>
      {n.kind === 'card' && n.state === 'bud' && !n.proof.includes('#') && (
        <div className="hab-tree__answer">
          <Button small variant="primary" disabled={busy} onClick={() => void answer('grow')} title="Станет квестом для терминала: Лливель или Глаз внедрят">
            вырастить
          </Button>
          <Button small variant="ghost" disabled={busy} onClick={() => void answer('drop')} title="Почка отпадёт; вернуть можно в журнале решений">
            не нужно
          </Button>
        </div>
      )}
      {n.kind === 'rule' && (
        <div className="hab-tree__answer">
          <Button small variant={n.state === 'hollow' ? 'primary' : 'ghost'} disabled={busy} onClick={() => void rule('veto')} title="Правило уйдёт из брифа агента">
            снять правило
          </Button>
          {n.state === 'growing' && (
            <Button small variant="ghost" disabled={busy} onClick={() => void rule('pin')} title="Правило останется в брифе насовсем">
              закрепить
            </Button>
          )}
        </div>
      )}
    </aside>
  );
}

function NodeList({ list, onOpen }: { list: TreeNode[]; onOpen: (id: string) => void }) {
  return (
    <ul className="hab-tree__list">
      {list.map((n) => (
        <li key={n.id}>
          <button type="button" className={cx(`is-${n.state}`, n.dry && 'is-dry')} onClick={() => onOpen(n.id)} title={n.dry ? 'высохла' : STATE_WORD[n.state]}>
            <i aria-hidden="true" />
            {titleOf(n)}
            {n.grown && <span className="mono"> · выросла сама</span>}
          </button>
        </li>
      ))}
    </ul>
  );
}

/** How many nodes work and how many bear fruit, by day. */
function TreeDays({ days }: { days: CardinalMapView['tree']['days'] }) {
  if (days.length === 0) return <p className="hab-tree__soon">Первая запись появится в течение часа, дальше по одной в день.</p>;
  const top = Math.max(1, ...days.map((d) => d.taken));
  const x = (i: number): number => (days.length < 2 ? 50 : 3 + (i * 94) / (days.length - 1));
  const y = (v: number): number => 31 - (v / top) * 27;
  const first = days[0]!;
  const last = days[days.length - 1]!;
  const line = (of: 'taken' | 'fruit'): string => days.map((d, i) => `${x(i)},${y(d[of])}`).join(' ');
  return (
    <div className="hab-tree__days">
      <svg viewBox="0 0 100 34" preserveAspectRatio="none" aria-hidden="true">
        <line className="hab-cmap__sparkbase" x1="0" x2="100" y1="31" y2="31" />
        {(['taken', 'fruit'] as const).map((k) =>
          days.length > 1 ? <polyline key={k} className={`is-${k}`} points={line(k)} /> : <line key={k} className={`is-${k} is-dot`} x1="50" x2="50" y1={y(last[k])} y2={y(last[k])} />,
        )}
      </svg>
      <div className="hab-cmap__sparklegend mono">
        <span>{formatDay(first.day).toUpperCase()}</span>
        <span>
          {days.length === 1 ? `ПЕРВЫЙ ДЕНЬ ДРЕВА · В ДЕЛЕ ${last.taken} · С ПЛОДОМ ${last.fruit}` : `В ДЕЛЕ ${first.taken} → ${last.taken} · С ПЛОДОМ ${first.fruit} → ${last.fruit}`}
        </span>
        <span>{formatDay(last.day).toUpperCase()}</span>
      </div>
    </div>
  );
}

const FLY_MS = 520;

export function CardinalTree({ v, hurts }: { v: CardinalMapView; hurts: ReadonlyMap<string, AreaPain> }) {
  const still = prefersReducedMotion();
  const layout = useMemo(() => layoutTree(v.areas.map((a) => a.key), v.tree.nodes), [v]);
  const [sel, setSel] = useState<string | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const [focus, setFocus] = useState<Focus | null>(null);
  const whole = useMemo(() => wholeView(layout), [layout]);
  const names = useMemo(() => placeNames(layout.areas, new Map(v.areas.map((a) => [a.key, a.short]))), [layout, v]);
  // null = the whole tree, whatever size it has grown to
  const [near, setNear] = useState<ViewBox | null>(null);
  const nearRef = useRef(near);
  const box = near ?? whole;
  const svgRef = useRef<SVGSVGElement>(null);
  const flight = useRef(0);
  const drag = useRef<{ x: number; y: number; from: ViewBox; moved: boolean } | null>(null);
  const zoom = whole.w / box.w;

  const put = useCallback(
    (b: ViewBox): void => {
      nearRef.current = b.w >= whole.w - 0.5 ? null : b;
      setNear(nearRef.current);
    },
    [whole],
  );
  /** the camera moves there; at once when motion is reduced */
  const fly = useCallback(
    (to: ViewBox): void => {
      cancelAnimationFrame(flight.current);
      if (still) return put(to);
      const from = nearRef.current ?? whole;
      const t0 = performance.now();
      const step = (now: number): void => {
        const p = Math.min(1, (now - t0) / FLY_MS);
        const e = 1 - (1 - p) ** 3;
        const mix = (a: number, b: number): number => a + (b - a) * e;
        put({ x: mix(from.x, to.x), y: mix(from.y, to.y), w: mix(from.w, to.w), h: mix(from.h, to.h) });
        if (p < 1) flight.current = requestAnimationFrame(step);
      };
      flight.current = requestAnimationFrame(step);
    },
    [put, still, whole],
  );
  useEffect(() => () => cancelAnimationFrame(flight.current), []);
  const centre = (b: ViewBox): Point => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });
  const zoomBy = (k: number): void => fly(lookAt(centre(box), zoom * k, whole));

  // Ctrl + wheel zooms under the pointer; the plain wheel scrolls the page, as everywhere in the program
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const onWheel = (e: WheelEvent): void => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      const r = svg.getBoundingClientRect();
      const b = nearRef.current ?? whole;
      const at = { x: b.x + ((e.clientX - r.left) / r.width) * b.w, y: b.y + ((e.clientY - r.top) / r.height) * b.h };
      const z = Math.min(ZOOM_MAX, Math.max(1, (whole.w / b.w) * Math.exp(-e.deltaY * 0.0016)));
      const w = whole.w / z;
      const k = w / b.w;
      cancelAnimationFrame(flight.current);
      put(lookAt({ x: at.x + (b.x + b.w / 2 - at.x) * k, y: at.y + (b.y + b.h / 2 - at.y) * k }, z, whole));
    };
    svg.addEventListener('wheel', onWheel, { passive: false });
    return () => svg.removeEventListener('wheel', onWheel);
  }, [put, whole]);

  const onDown = (e: PointerEvent<SVGSVGElement>): void => {
    if (e.button === 0) drag.current = { x: e.clientX, y: e.clientY, from: box, moved: false };
  };
  const onMove = (e: PointerEvent<SVGSVGElement>): void => {
    const d = drag.current;
    if (!d || zoom <= 1.01) return;
    if (!d.moved && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 5) return;
    if (!d.moved) {
      d.moved = true;
      cancelAnimationFrame(flight.current);
      e.currentTarget.setPointerCapture(e.pointerId);
    }
    const r = e.currentTarget.getBoundingClientRect();
    const c = centre(d.from);
    put(lookAt({ x: c.x - ((e.clientX - d.x) / r.width) * d.from.w, y: c.y - ((e.clientY - d.y) / r.height) * d.from.h }, zoom, whole));
  };
  const onUp = (): void => {
    // the click that ends a drag opens nothing
    setTimeout(() => (drag.current = null), 0);
  };
  const pick = (id: string, at?: Point): void => {
    if (drag.current?.moved) return;
    setSel(id);
    if (at) fly(lookAt(at, Math.max(zoom, 1.9), whole));
  };
  const onKey = (e: KeyboardEvent, run: () => void): void => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    run();
  };

  const byId = useMemo(() => new Map(layout.nodes.map((p) => [p.node.id, p])), [layout]);
  const areaOf = (k: string): CardinalMapView['areas'][number] | undefined => v.areas.find((a) => a.key === k);
  const open = (id: string): void => {
    const p = byId.get(id);
    pick(id, p && { x: p.x, y: p.y });
  };

  // shown first: where it hurts, else where the scout is or goes next
  const hurtFirst = [...hurts.entries()].sort(([, x], [, y]) => y.top - x.top || y.list.length - x.list.length)[0]?.[0];
  const start = hurtFirst ?? v.areas.find((a) => a.name === (v.scout.busy ?? v.scout.nextArea))?.key ?? v.areas[0]?.key;
  const node = sel ? byId.get(sel)?.node : undefined;
  const area = areaOf(node?.area ?? sel ?? '') ?? areaOf(start ?? '');
  const shownArea = node ? node.area : area?.key;
  // the node already open on the card needs no second word
  const tip = hover && hover !== sel ? byId.get(hover) : undefined;
  const c = v.tree.counts;
  const FILTERS: [Focus, string, number][] = [
    ['taken', 'В ДЕЛЕ', c.taken],
    ['fruit', 'ПЛОДОНОСИТ', c.fruit],
    ['growing', 'РАСТЁТ', c.growing],
    ['bud', 'ПОЧКИ', c.buds],
    ['hollow', 'ПУСТЫЕ', c.hollow],
  ];
  const news = v.tree.nodes.filter((n): n is TreeNode & { at: string } => n.at !== null && (n.kind !== 'branch' || n.grown === true)).sort((x, y) => y.at.localeCompare(x.at)).slice(0, 6);
  const own = (key: string, branch: boolean): TreeNode[] => v.tree.nodes.filter((n) => n.area === key && n.parent === null && (n.kind === 'branch') === branch);
  const fruitful = new Set(v.tree.nodes.filter((n) => n.state === 'fruit').map((n) => n.area));

  return (
    <>
      <div className="hab-tree__stats mono" role="group" aria-label="Что показать на древе">
        {FILTERS.map(([f, word, n]) => (
          <button key={f} type="button" className={`is-${f}`} aria-pressed={focus === f} onClick={() => setFocus(focus === f ? null : f)}>
            <b>{n}</b> {word}
          </button>
        ))}
        <span title="посмотрели и не взяли, сняли или это уже было в системе: на древе не рисуется">
          <b>{c.withered}</b> ОТПАЛО
        </span>
      </div>
      <div className="hab-cmap__body hab-tree__body">
        <div className="hab-tree__stage">
          <div hidden>
            {(Object.keys(STATE_WORD) as TreeState[]).map((s) => (
              <span key={s} id={`hab-tree-${s}`}>
                {STATE_WORD[s]}
              </span>
            ))}
            <span id="hab-tree-dry">высохла</span>
          </div>
          <svg
            ref={svgRef}
            viewBox={`${box.x} ${box.y} ${box.w} ${box.h}`}
            className={cx(focus && 'has-focus', zoom > 1.01 && 'is-near')}
            role="group"
            aria-label="Древо системы"
            onPointerDown={onDown}
            onPointerMove={onMove}
            onPointerUp={onUp}
            onPointerCancel={onUp}
          >
            <defs>
              <radialGradient id="hab-tree-deep">
                <stop offset="0" stopColor="var(--holo-b)" stopOpacity="0.2" />
                <stop offset="0.45" stopColor="var(--holo-a)" stopOpacity="0.09" />
                <stop offset="1" stopColor="#000" stopOpacity="0" />
              </radialGradient>
              <radialGradient id="hab-tree-chrome" cx="0.35" cy="0.3">
                <stop offset="0" stopColor="#fff" />
                <stop offset="0.5" stopColor="#c3cad3" />
                <stop offset="1" stopColor="#5d6570" />
              </radialGradient>
              <filter id="hab-tree-glow" x="-10%" y="-10%" width="120%" height="120%">
                <feGaussianBlur stdDeviation="3.2" result="b" />
                <feMerge>
                  <feMergeNode in="b" />
                  <feMergeNode in="SourceGraphic" />
                </feMerge>
              </filter>
            </defs>
            <rect className="hab-tree__sky" width={TREE_W} height={TREE_H} />
            <ellipse cx={TREE_CX} cy={TREE_CY} rx={470 * STRETCH} ry="470" fill="url(#hab-tree-deep)" />
            {[R_AREA, R_BRANCH, R_BRANCH + 95].map((r) => (
              <ellipse key={r} className="hab-tree__orbit" cx={TREE_CX} cy={TREE_CY} rx={r * STRETCH} ry={r} />
            ))}

            {layout.areas.map((a) => {
              const hurt = hurts.get(a.key);
              const d = `M${TREE_CX},${TREE_CY} L${a.x.toFixed(1)},${a.y.toFixed(1)}`;
              const lit = fruitful.has(a.key);
              return (
                <g key={a.key} className={cx(hurt && 'is-pain')}>
                  <path className={cx('hab-tree__trunk', lit && 'is-lit')} d={d} />
                  {(lit || hurt) && !still && (
                    <circle className="hab-tree__spark" r="2.6">
                      <animateMotion dur={hurt ? '2s' : '4.6s'} begin={`${(a.t + 2).toFixed(2)}s`} repeatCount="indefinite" path={d} {...(hurt ? { keyPoints: '1;0', keyTimes: '0;1', calcMode: 'linear' as const } : {})} />
                    </circle>
                  )}
                </g>
              );
            })}
            {layout.arcs.map((a) => (
              <path key={a.area} className={cx('hab-tree__arc', shownArea === a.area && 'is-on')} d={a.d} />
            ))}
            {[false, true].map((lit) => (
              <g key={String(lit)} filter={lit ? 'url(#hab-tree-glow)' : undefined}>
                {layout.links
                  .map((l) => ({ l, s: byId.get(l.to)!.node.state }))
                  .filter(({ s }) => (s === 'taken' || s === 'fruit') === lit)
                  .map(({ l, s }) => (
                    <path key={l.id} className={cx('hab-tree__link', `is-${s}`, l.to === v.tree.next && 'is-next', focus && !inFocus(focus, s) && 'is-off')} d={l.d} />
                  ))}
              </g>
            ))}

            <g className="hab-tree__core" aria-hidden="true">
              <circle className="hab-tree__halo" cx={TREE_CX} cy={TREE_CY} r={R_CORE + 15} />
              <circle className="hab-tree__turn" cx={TREE_CX} cy={TREE_CY} r={R_CORE + 7} />
              <circle className="hab-cmap__corebody" cx={TREE_CX} cy={TREE_CY} r={R_CORE} />
              <text className="hab-cmap__coreword" x={TREE_CX} y={TREE_CY - 15} textAnchor="middle">
                ПЛОДОВ
              </text>
              <text className="hab-cmap__corevalue" x={TREE_CX} y={TREE_CY + 13} textAnchor="middle">
                {c.fruit}
              </text>
              <text className="hab-cmap__coreword" x={TREE_CX} y={TREE_CY + 31} textAnchor="middle">
                ИЗ {c.taken}
              </text>
            </g>

            {layout.nodes.map((p: PlacedNode) => {
              const n = p.node;
              return (
                <g
                  key={n.id}
                  className={cx('hab-tree__node', `is-${n.kind}`, `is-${n.state}`, n.dry && 'is-dry', n.grown && 'is-grown', sel === n.id && 'is-on', n.id === v.tree.next && 'is-next', focus && !inFocus(focus, n.state) && 'is-off')}
                  transform={`translate(${p.x.toFixed(1)} ${p.y.toFixed(1)})`}
                  role="button"
                  tabIndex={0}
                  aria-pressed={sel === n.id}
                  aria-label={titleOf(n)}
                  aria-describedby={`hab-tree-${n.dry ? 'dry' : n.state}`}
                  onClick={() => pick(n.id)}
                  onDoubleClick={() => open(n.id)}
                  onKeyDown={(e) => onKey(e, () => open(n.id))}
                  onPointerEnter={() => setHover(n.id)}
                  onPointerLeave={() => setHover((h) => (h === n.id ? null : h))}
                  onFocus={() => setHover(n.id)}
                  onBlur={() => setHover(null)}
                >
                  <circle className="hab-tree__hit" r="13" />
                  <circle className="hab-tree__sel" r="14" />
                  <Shape n={n} />
                  {n.state === 'fruit' && <path className="hab-tree__star" d="M0,-5 L1.2,-1.2 L5,0 L1.2,1.2 L0,5 L-1.2,1.2 L-5,0 L-1.2,-1.2 Z" />}
                </g>
              );
            })}

            {layout.areas.map((a, i) => {
              const m = areaOf(a.key)!;
              const ready = m.deficit === null ? null : 1 - m.deficit;
              const hurt = hurts.get(a.key);
              const name = names.get(a.key)!;
              return (
                <g
                  key={a.key}
                  transform={`translate(${a.x.toFixed(1)} ${a.y.toFixed(1)})`}
                  className={cx('hab-tree__area', `is-${bandOf(m.deficit)}`, shownArea === a.key && 'is-on', hurt && 'is-pain', v.scout.busy === m.name && 'is-busy')}
                  style={{ '--i': i, '--len': `${((ready ?? 0) * CIRC).toFixed(1)}`, '--circ': `${CIRC.toFixed(1)}` } as CSSProperties}
                  role="button"
                  tabIndex={0}
                  aria-pressed={sel === a.key}
                  aria-label={`${m.name}: ${m.value}`}
                  onClick={() => pick(a.key, polarOut(a))}
                  onKeyDown={(e) => onKey(e, () => pick(a.key, polarOut(a)))}
                >
                  <circle className="hab-tree__disc" r={R_DISC} />
                  <circle className="hab-tree__track" r={R_NODE} />
                  {ready !== null && ready > 0 && <circle className="hab-tree__ready" r={R_NODE} transform="rotate(-90)" />}
                  <text className="hab-tree__pct" y="4.6" textAnchor="middle">
                    {ready === null ? '?' : `${Math.floor(ready * 100)}%`}
                  </text>
                  <text className="hab-tree__word" x={name.x} y={name.y} textAnchor={name.anchor}>
                    {m.short.toUpperCase()}
                  </text>
                </g>
              );
            })}
          </svg>
          {tip && (
            <div
              className={cx('hab-tree__tip', `is-${tip.node.state}`, tip.y - box.y < box.h * 0.3 && 'is-under')}
              style={{ left: `${Math.min(78, Math.max(22, ((tip.x - box.x) / box.w) * 100))}%`, top: `${((tip.y - box.y) / box.h) * 100}%` }}
              role="tooltip"
            >
              <span className="mono">
                {KIND_WORD[tip.node.kind]} · {tip.node.dry ? 'высохла' : STATE_WORD[tip.node.state]}
              </span>
              {titleOf(tip.node)}
            </div>
          )}
          <div className="hab-tree__zoom mono">
            <button type="button" aria-label="Ближе" title="Ближе (Ctrl + колесо)" onClick={() => zoomBy(1.5)} disabled={zoom >= ZOOM_MAX - 0.01}>
              +
            </button>
            <button type="button" aria-label="Дальше" title="Дальше (Ctrl + колесо)" onClick={() => zoomBy(1 / 1.5)} disabled={zoom <= 1.01}>
              −
            </button>
            <button type="button" onClick={() => fly(whole)} disabled={zoom <= 1.01}>
              ЦЕЛИКОМ
            </button>
          </div>
          <div className="hab-tree__legend mono" aria-hidden="true">
            <span>
              <i>◆</i>
              ВЕТКА
            </span>
            <span>
              <i>●</i>
              ЗНАНИЕ
            </span>
            <span>
              <i>⬢</i>
              КВЕСТ
            </span>
            <span>
              <i>▲</i>
              ПРАВИЛО
            </span>
            <span>
              <i>◎</i>
              МЕХАНИКА
            </span>
          </div>
        </div>
        {node ? (
          <NodeCard n={node} area={areaOf(node.area)?.short ?? ''} below={v.tree.nodes.filter((x) => x.parent === node.id)} onOpen={open} onAnswered={() => setSel(null)} />
        ) : (
          area && <AreaCard a={area} scout={v.scout} hurt={hurts.get(area.key)} branches={<NodeList list={own(area.key, true)} onOpen={open} />} works={own(area.key, false).length > 0 && <NodeList list={own(area.key, false)} onOpen={open} />} />
        )}
      </div>
      <div className="hab-tree__grown">
        <div>
          <div className="hab-tree__head mono">ЧТО ВЫРОСЛО ПОСЛЕДНИМ</div>
          <ul className="hab-tree__news">
            {news.map((n) => (
              <li key={n.id}>
                <button type="button" className={`is-${n.state}`} onClick={() => open(n.id)}>
                  <span className="mono">{dayOf(n.at)}</span>
                  <i aria-hidden="true" />
                  <span>{titleOf(n)}</span>
                  <span className="mono">{STATE_WORD[n.state]}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
        <div>
          <div className="hab-tree__head mono">ДРЕВО ПО ДНЯМ</div>
          <TreeDays days={v.tree.days} />
        </div>
      </div>
    </>
  );
}

/** the middle of a part's sector, where the camera looks when the part is opened */
function polarOut(a: { t: number }): Point {
  const r = R_BRANCH + 10;
  return { x: TREE_CX + r * STRETCH * Math.cos(a.t), y: TREE_CY + r * Math.sin(a.t) };
}
