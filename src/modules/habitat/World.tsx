import { memo, useEffect, useMemo, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { cx } from '@renderer/lib/cx';
import type { HabitatState, HabitatUnit } from './contract';
import { bandOf, pixelSigil } from './glyph';
import { tr, uiLocale } from '@renderer/i18n/language';

/**
 * The habitat itself: S3X://SYSTEM seen from above. The core in the middle, the departments as sectors around it,
 * each agent a unit with its own pixel sigil. A unit's distance from the core is how alive it was this week (the busy
 * ones close, the dormant ones on the rim); the arc around it is how steady its work is; a unit at work pulses and sends
 * light to the core. The two review keys orbit the core and light up while they judge. Everything drawn is a count of
 * real rows (state from the main process); nothing is decoration without a meaning, except the slow turning rings.
 */
export type Picked = number | 'core';
/** a moment of the rewound week: who worked around it, and how it ended */
export interface Moment {
  at: number;
  lit: ReadonlyMap<number, 'useful' | 'empty' | 'failed'>;
}

const W = 1000;
const H = 640;
const CX = 500;
const CY = 320;
const R_CORE = 40;
const R_IN = 92;
const R_UNIT = 236;
const R_OUT = 252;
const R_LABEL = 284;
const ACTIVE_RUNS = 28;

interface Placed {
  u: HabitatUnit;
  x: number;
  y: number;
  delay: number;
  /** its sector's edges, degrees */
  a0: number;
  a1: number;
}

/** a unit's frame is about 22 px across: frames stay this far apart, centre to centre */
const MIN_GAP = 27;

/**
 * Units of a crowded department (six agents in one twelfth of the ring) would sit on each other: a few rounds of
 * pushing every too-close pair apart, each unit kept inside its sector and the ring band. Deterministic: the same
 * office gives the same picture.
 */
function relax(placed: Placed[]): void {
  const keep = (p: Placed): void => {
    const r = Math.min(R_UNIT + 6, Math.max(R_IN + 14, Math.hypot(p.x - CX, p.y - CY)));
    const mid = (p.a0 + p.a1) / 2;
    let a = (Math.atan2(p.y - CY, p.x - CX) * 180) / Math.PI;
    while (a < mid - 180) a += 360;
    while (a > mid + 180) a -= 360;
    a = Math.min(p.a1 - 2, Math.max(p.a0 + 2, a));
    p.x = CX + r * Math.cos(rad(a));
    p.y = CY + r * Math.sin(rad(a));
  };
  for (let round = 0; round < 80; round += 1) {
    let moved = false;
    for (let i = 0; i < placed.length; i += 1) {
      for (let j = i + 1; j < placed.length; j += 1) {
        const p = placed[i]!;
        const q = placed[j]!;
        let dx = q.x - p.x;
        let dy = q.y - p.y;
        let d = Math.hypot(dx, dy);
        if (d >= MIN_GAP) continue;
        if (d < 0.01) {
          // on the same spot: part them along the ring
          dx = -(p.y - CY);
          dy = p.x - CX;
          d = Math.hypot(dx, dy) || 1;
        }
        const push = (MIN_GAP - d) / 2 + 0.2;
        p.x -= (dx / d) * push;
        p.y -= (dy / d) * push;
        q.x += (dx / d) * push;
        q.y += (dy / d) * push;
        moved = true;
      }
    }
    for (const p of placed) keep(p);
    if (!moved) break;
  }
}

interface Sector {
  id: string;
  title: string;
  a0: number;
  a1: number;
  count: number;
}

const rad = (deg: number): number => (deg * Math.PI) / 180;

function layout(units: readonly HabitatUnit[], departments: readonly { id: string; title: string }[]): { placed: Placed[]; sectors: Sector[] } {
  const known = departments.length ? departments : [{ id: 'core', title: 'Штаб' }];
  const step = 360 / known.length;
  const sectors: Sector[] = known.map((d, i) => ({ id: d.id, title: d.title, a0: -90 + i * step, a1: -90 + (i + 1) * step, count: 0 }));
  const by = new Map<string, HabitatUnit[]>();
  for (const u of units) {
    const id = sectors.some((s) => s.id === u.department) ? u.department : sectors[0]!.id;
    by.set(id, [...(by.get(id) ?? []), u]);
  }
  const placed: Placed[] = [];
  sectors.forEach((s, si) => {
    const list = (by.get(s.id) ?? []).sort((a, b) => a.id - b.id);
    s.count = list.length;
    list.forEach((u, j) => {
      const angle = s.a0 + 4 + ((step - 8) * (j + 0.5)) / list.length;
      const t = Math.min(u.runs7, ACTIVE_RUNS) / ACTIVE_RUNS;
      // neighbours in a crowded sector step in and out a little, so their sigils do not sit on each other
      const jitter = list.length > 3 ? (j % 2 ? 11 : -11) : 0;
      const r = Math.max(R_IN + 6, Math.min(R_UNIT, R_UNIT - t * (R_UNIT - R_IN - 20) + jitter));
      placed.push({ u, x: CX + r * Math.cos(rad(angle)), y: CY + r * Math.sin(rad(angle)), delay: si * 45 + j * 18, a0: s.a0, a1: s.a1 });
    });
  });
  relax(placed);
  return { placed, sectors };
}

/** A pixel sigil drawn in SVG, centred on (x, y). */
export function SigilSvg({ seed, n = 5, cell, x = 0, y = 0, className }: { seed: string; n?: number; cell: number; x?: number; y?: number; className?: string }) {
  const grid = useMemo(() => pixelSigil(seed, n), [seed, n]);
  const size = n * cell;
  return (
    <g className={className}>
      {grid.flatMap((row, r) =>
        row.map((on, c) => (on ? <rect key={`${r}.${c}`} x={x - size / 2 + c * cell} y={y - size / 2 + r * cell} width={cell - 0.45} height={cell - 0.45} /> : null)),
      )}
    </g>
  );
}

const C14 = 2 * Math.PI * 14;

const Unit = memo(function Unit({ p, selected, waiting, past, lit, onPick }: { p: Placed; selected: boolean; waiting: boolean; past: boolean; lit?: 'useful' | 'empty' | 'failed';  onPick: (id: number) => void }) {
  const { u } = p;
  const band = bandOf(u.stability);
  const key = (e: KeyboardEvent): void => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onPick(u.id);
    }
  };
  const steady = u.stability === null ? 'мало задач, чтобы судить' : `с толком ${Math.round(u.stability * 100)} % за 14 дней`;
  const name = tr(u.name);
  return (
    <g transform={`translate(${p.x.toFixed(1)} ${p.y.toFixed(1)})`}>
      <g
        className={cx('hab-unit', `hab-unit--${band}`, u.running && !past && 'is-running', past && 'is-past', lit && `is-lit is-lit--${lit}`, selected && 'is-selected', u.runs14 === 0 && 'is-dormant')}
        style={{ '--d': `${p.delay}ms` } as CSSProperties}
        role="button"
        tabIndex={0}
        aria-label={`${u.name}: ${steady}${u.running ? ', работает сейчас' : ''}`}
        aria-pressed={selected}
        onClick={() => onPick(u.id)}
        onKeyDown={key}
      >
        <title>{`${u.name} — ${steady}`}</title>
        {u.running && !past && <circle className="hab-unit__pulse" r={12} />}
        {lit && <circle className="hab-unit__glow" r={18} />}
        <circle className="hab-unit__hit" r={20} />
        <circle className="hab-unit__track" r={14} />
        {u.stability !== null && <circle className="hab-unit__arc" r={14} strokeDasharray={`${(C14 * Math.max(0.04, u.stability)).toFixed(1)} ${C14.toFixed(1)}`} transform="rotate(-90)" />}
        <path className="hab-unit__frame" d="M-7 -10 H7 L10 -7 V7 L7 10 H-7 L-10 7 V-7 Z" />
        <SigilSvg seed={u.slug} cell={2.8} className="hab-unit__sigil" />
        {waiting && <path className="hab-unit__flag" d="M14 -19 l4.5 4.5 l-4.5 4.5 l-4.5 -4.5 Z" />}
        {selected && <path className="hab-unit__brackets" d="M-19 -13 V-19 H-13 M13 -19 H19 V-13 M19 13 V19 H13 M-13 19 H-19 V13" />}
        <text className="hab-unit__name" y={30}>
          {name.length > 22 ? `${name.slice(0, 21)}…` : name}
        </text>
      </g>
    </g>
  );
});

/** The point on the core's halo on the way from (x, y) to the centre: where a packet of light lands. */
function coreEdge(x: number, y: number): [number, number] {
  const dx = CX - x;
  const dy = CY - y;
  const d = Math.hypot(dx, dy) || 1;
  const stop = d - (R_CORE + 12);
  return [x + (dx / d) * stop, y + (dy / d) * stop];
}

function useReducedMotion(): boolean {
  const read = (): boolean => document.documentElement.dataset['motion'] === 'reduced' || matchMedia('(prefers-reduced-motion: reduce)').matches;
  const [reduced, setReduced] = useState(read);
  useEffect(() => {
    const mq = matchMedia('(prefers-reduced-motion: reduce)');
    const update = (): void => setReduced(read());
    mq.addEventListener('change', update);
    const mo = new MutationObserver(update);
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-motion'] });
    return () => {
      mq.removeEventListener('change', update);
      mo.disconnect();
    };
  }, []);
  return reduced;
}

/** The world's own clock and phase (an HTML corner over the SVG, so its ticking never redraws the units). */
function WorldClock({ phase, at }: { phase: 'day' | 'night'; at: number | null }) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  }, []);
  const shown = at === null ? now : new Date(at);
  const hms = shown.toLocaleTimeString(uiLocale(), { hour12: false });
  const day = shown.toLocaleDateString(uiLocale(), { day: '2-digit', month: '2-digit', year: 'numeric' });
  return (
    <div className={cx('hab-world__clock', at !== null && 'is-past')} aria-hidden="true">
      <span className="hab-world__time">{hms}</span>
      <span className="hab-world__date">
        {day} · {at !== null ? 'ПЕРЕМОТКА' : phase === 'night' ? 'НОЧЬ' : 'ДЕНЬ'}
      </span>
    </div>
  );
}

const pct = (v: number | null): string => (v === null ? '—' : `${Math.round(v * 100)}\u202f%`);

export function World({ state, selected, onPick, moment = null }: { state: HabitatState; selected: Picked; onPick: (p: Picked) => void; moment?: Moment | null }) {
  const reduced = useReducedMotion();
  const { placed, sectors } = useMemo(() => layout(state.units, state.departments), [state.units, state.departments]);
  const waiting = useMemo(() => new Set(state.lessons.filter((l) => l.status === 'waiting').map((l) => l.agentId)), [state.lessons]);
  const working = placed.filter((p) => p.u.running);
  const alive = state.units.filter((u) => u.runs7 > 0).length;
  const sel = typeof selected === 'number' ? placed.find((p) => p.u.id === selected) : undefined;
  // the keys glow while they judge: an exam running, or a lesson they looked at in the last ten minutes
  const lastKeyEvent = state.events.find((e) => e.kind === 'keys' || e.kind === 'split' || e.kind === 'trial' || e.kind === 'dismiss');
  const keysHot = state.exam.latest?.status === 'running' || (lastKeyEvent !== undefined && Date.parse(state.now) - Date.parse(lastKeyEvent.at) < 10 * 60_000);
  const trials = state.rules.filter((r) => r.status === 'trial').length;
  const proven = state.rules.filter((r) => r.status === 'proven').length;
  const useful = state.loop.tasks ? state.loop.useful / state.loop.tasks : null;
  const examPair = state.exam.latest?.summary?.pair.agree ?? null;
  const hudL: [string, string][] = [
    ['ЕДИНИЦ', String(state.units.length)],
    ['В РАБОТЕ', String(working.length)],
    ['ЖИВЫ ЗА 7 ДН', String(alive)],
    ['УРОКОВ ЖДЁТ', String(waiting.size)],
  ];
  const hudR: [string, string][] = [
    ['ЗАДАЧ ЗА 7 ДН', String(state.loop.tasks)],
    ['С ТОЛКОМ', pct(useful)],
    ['ЭКЗАМЕН КЛЮЧЕЙ', pct(examPair)],
    ['НА ПРОБЕ', String(trials)],
    ['ЗАКРЕПЛЕНО', String(proven)],
  ];
  return (
    <div className={cx('hab-world', reduced && 'is-still')}>
      <WorldClock phase={state.phase} at={moment?.at ?? null} />
      <svg className="hab-world__svg" viewBox={`0 0 ${W} ${H}`} role="group" aria-label="Среда S3X://SYSTEM: отделы и агенты">
        <defs>
          <linearGradient id="hab-chrome" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#f4f7fa" />
            <stop offset="0.46" stopColor="#b8c2ce" />
            <stop offset="0.54" stopColor="#6c7784" />
            <stop offset="1" stopColor="#b8c2ce" />
          </linearGradient>
          <radialGradient id="hab-core-fill" cx="0.5" cy="0.42" r="0.6">
            <stop offset="0" stopColor="#1d1830" />
            <stop offset="0.7" stopColor="#07070c" />
            <stop offset="1" stopColor="#000" />
          </radialGradient>
          <radialGradient id="hab-halo" cx="0.5" cy="0.5" r="0.5">
            <stop offset="0" stopColor="#9060cc" stopOpacity="0.22" />
            <stop offset="0.55" stopColor="#5f8fc2" stopOpacity="0.07" />
            <stop offset="1" stopColor="#000" stopOpacity="0" />
          </radialGradient>
        </defs>

        <g className="hab-radar">
          <circle className="hab-halo" cx={CX} cy={CY} r={R_OUT + 40} fill="url(#hab-halo)" />
          <g transform={`translate(${CX} ${CY})`} className="hab-rings">
            <circle className="hab-ring hab-ring--frame" r={R_OUT} />
            <circle className="hab-ring hab-ring--ticks" r={R_OUT + 9} />
            <g className="hab-spin">
              <circle className="hab-ring hab-ring--spin" r={R_OUT + 22} />
            </g>
            <circle className="hab-ring hab-ring--band" r={R_IN + 60} />
            <circle className="hab-ring hab-ring--band" r={R_IN + 120} />
            <g className="hab-spin hab-spin--rev">
              <circle className="hab-ring hab-ring--inner" r={R_IN - 16} />
            </g>
            {sectors.map((s) => (
              <line key={s.id} className="hab-sector" x1={(R_IN - 8) * Math.cos(rad(s.a0))} y1={(R_IN - 8) * Math.sin(rad(s.a0))} x2={R_OUT * Math.cos(rad(s.a0))} y2={R_OUT * Math.sin(rad(s.a0))} />
            ))}
          </g>
          {sectors.map((s) => {
            const mid = (s.a0 + s.a1) / 2;
            const x = CX + R_LABEL * Math.cos(rad(mid));
            const y = CY + R_LABEL * Math.sin(rad(mid));
            const c = Math.cos(rad(mid));
            return (
              <text key={s.id} className="hab-sector__label" x={x} y={y} textAnchor={c > 0.25 ? 'start' : c < -0.25 ? 'end' : 'middle'} dominantBaseline="middle">
                {s.title.toUpperCase()}
                <tspan className="hab-sector__count"> · {s.count}</tspan>
              </text>
            );
          })}
        </g>

        {sel && <line className="hab-trace hab-trace--selected" x1={sel.x} y1={sel.y} x2={coreEdge(sel.x, sel.y)[0]} y2={coreEdge(sel.x, sel.y)[1]} />}
        {moment &&
          placed
            .filter((p) => moment.lit.has(p.u.id))
            .map((p) => {
              const [ex, ey] = coreEdge(p.x, p.y);
              return <line key={`m${p.u.id}`} className={`hab-trace hab-trace--${moment.lit.get(p.u.id)}`} x1={p.x} y1={p.y} x2={ex} y2={ey} />;
            })}
        {(moment ? [] : working).map((p) => {
          const [ex, ey] = coreEdge(p.x, p.y);
          return (
            <g key={`w${p.u.id}`} className="hab-flow">
              <line className="hab-trace" x1={p.x} y1={p.y} x2={ex} y2={ey} />
              {!reduced && (
                <circle className="hab-packet" r={2.4}>
                  <animateMotion dur="2.4s" repeatCount="indefinite" path={`M${p.x.toFixed(1)},${p.y.toFixed(1)} L${ex.toFixed(1)},${ey.toFixed(1)}`} />
                </circle>
              )}
            </g>
          );
        })}

        <g
          className={cx('hab-core', selected === 'core' && 'is-selected')}
          transform={`translate(${CX} ${CY})`}
          role="button"
          tabIndex={0}
          aria-label="Ядро S3X://SYSTEM: сводка всей среды"
          aria-pressed={selected === 'core'}
          onClick={() => onPick('core')}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              onPick('core');
            }
          }}
        >
          <g className="hab-spin hab-spin--rev">
            <circle className="hab-core__dash" r={R_CORE + 8} />
          </g>
          <circle className="hab-core__body" r={R_CORE} fill="url(#hab-core-fill)" stroke="url(#hab-chrome)" />
          <text className="hab-core__t1" y={-3}>
            S3X://
          </text>
          <text className="hab-core__t2" y={10}>
            SYSTEM
          </text>
          <g className={cx('hab-keys', keysHot && 'is-hot')}>
            {[0, 180].map((deg) => (
              <g key={deg} transform={`rotate(${deg}) translate(${R_CORE + 18} 0)`}>
                <path className="hab-keys__node" d="M0 -5.5 L5.5 0 L0 5.5 L-5.5 0 Z" />
              </g>
            ))}
          </g>
        </g>

        <g className="hab-units">
          {placed.map((p) => (
            <Unit key={p.u.id} p={p} selected={selected === p.u.id} waiting={waiting.has(p.u.id)} past={moment !== null} lit={moment?.lit.get(p.u.id)} onPick={onPick} />
          ))}
        </g>

        <g className="hab-hud" aria-hidden="true">
          <text className="hab-hud__title" x={26} y={40}>
            S3X://SYSTEM
          </text>
          <text className="hab-hud__sub" x={26} y={58}>
            СРЕДА ОБИТАНИЯ
          </text>
          <line className="hab-hud__rule" x1={26} y1={72} x2={176} y2={72} />
          {hudL.map(([k, v], i) => (
            <g key={k}>
              <text className="hab-hud__key" x={26} y={94 + i * 20}>
                {k}
              </text>
              <text className="hab-hud__val" x={176} y={94 + i * 20} textAnchor="end">
                {v}
              </text>
            </g>
          ))}
          <text className="hab-hud__sub" x={974} y={96} textAnchor="end">
            ЦИКЛ · {state.mode === 'auto' ? (state.autonomy.on ? 'КЛЮЧИ РЕШАЮТ' : 'КЛЮЧИ УЧАТСЯ') : state.mode === 'sort' ? 'КЛЮЧИ СОРТИРУЮТ' : 'ВЫКЛЮЧЕН'}
          </text>
          <line className="hab-hud__rule" x1={824} y1={108} x2={974} y2={108} />
          {hudR.map(([k, v], i) => (
            <g key={k}>
              <text className="hab-hud__key" x={824} y={130 + i * 20}>
                {k}
              </text>
              <text className="hab-hud__val" x={974} y={130 + i * 20} textAnchor="end">
                {v}
              </text>
            </g>
          ))}
          <g transform="translate(26 540)" className="hab-legend">
            <text className="hab-hud__sub" y={0}>
              УСТОЙЧИВОСТЬ · 14 ДН
            </text>
            {(
              [
                ['high', '≥ 70 % с толком'],
                ['mid', '40–69 %'],
                ['low', 'меньше 40 %'],
                ['none', 'мало задач'],
              ] as const
            ).map(([band, label], i) => (
              <g key={band} transform={`translate(0 ${18 + i * 16})`}>
                <circle className={`hab-legend__dot hab-legend__dot--${band}`} cx={5} cy={-4} r={4} />
                <text className="hab-hud__key" x={16} y={0}>
                  {label}
                </text>
              </g>
            ))}
          </g>
          <g transform="translate(974 572)" className="hab-legend">
            <text className="hab-hud__key" y={0} textAnchor="end">
              ближе к ядру — больше работы за неделю
            </text>
            <text className="hab-hud__key" y={16} textAnchor="end">
              пульс и луч — работает сейчас
            </text>
            <text className="hab-hud__key" y={32} textAnchor="end">
              ◆ у единицы — урок ждёт решения
            </text>
            <text className="hab-hud__key" y={48} textAnchor="end">
              ◆ ◆ у ядра — два ключа проверки
            </text>
          </g>
        </g>
      </svg>
    </div>
  );
}
