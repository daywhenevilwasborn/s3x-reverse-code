import { useMemo, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { prefersReducedMotion } from '@renderer/components/Eye/driver';
import { Empty } from '@renderer/components/ui';
import { api } from '@renderer/lib/api';
import { cx } from '@renderer/lib/cx';
import { errorText } from '@renderer/lib/errors';
import { formatDateTime } from '@renderer/lib/format';
import { useQuery } from '@renderer/lib/use-query';
import { habitatContract, type CardinalMapArea } from './contract';
import { PainLadder } from './PainLadder';
import { CardinalTree } from './CardinalTree';
import { AreaCard, BAND_WORD, bandOf, PAIN_RANK, PAIN_REACH, PAIN_WORD, painByArea, pct, Spark } from './cardinal-card';

/**
 * «Карта Кардинала». The
 * parts of REVERSE on one orbit around the core: each part a ring filled by its readiness (1 − its gap to the target),
 * coloured by how far it lags; the line to the part the scout is in carries a light. A click opens the part's card: why
 * it exists, how it works, where it grows, its readiness by day and what the scout brought. Under the orbit the whole
 * system's readiness by day. Every number is read from the records by code; nothing is drawn without a row behind it.
 *
 * The hall (after the operations room of Cybersyn, where a light showed where the economy hurt): a part with a trouble on
 * the pain ladder glows red, and its signal runs along the line toward the core as far as the ladder went — a short way
 * while the job retries, past the middle while the system searches the fix, into the core once the owner was told; then
 * the core itself turns red. One light, read from the open pain episodes; nothing glows without a broken job behind it.
 */
const habitat = api(habitatContract);

const W = 1000;
const H = 520;
const CX = 500;
const CY = 258;
const RX = 392;
const RY = 186;
const R_NODE = 29;
const R_CORE = 58;
const CIRC = 2 * Math.PI * R_NODE;

interface Placed {
  a: CardinalMapArea;
  x: number;
  y: number;
  i: number;
  /** the curved line from the core to the node */
  path: string;
}

function place(areas: CardinalMapArea[]): Placed[] {
  const n = areas.length;
  return areas.map((a, i) => {
    const t = ((-90 + (i * 360) / n) * Math.PI) / 180;
    const x = CX + RX * Math.cos(t);
    const y = CY + RY * Math.sin(t);
    // from the core's rim to the node's rim, bent a little so the lines read as a woven pattern, not spokes
    const len = Math.hypot(x - CX, y - CY);
    const ux = (x - CX) / len;
    const uy = (y - CY) / len;
    const sx = CX + ux * (R_CORE + 6);
    const sy = CY + uy * (R_CORE + 6);
    const ex = x - ux * (R_NODE + 8);
    const ey = y - uy * (R_NODE + 8);
    const mx = (sx + ex) / 2 - uy * 22;
    const my = (sy + ey) / 2 + ux * 22;
    return { a, x, y, i, path: `M${sx.toFixed(1)},${sy.toFixed(1)} Q${mx.toFixed(1)},${my.toFixed(1)} ${ex.toFixed(1)},${ey.toFixed(1)}` };
  });
}

type MapLook = 'tree' | 'orbit';
const LOOK_KEY = 'habitat.map.look';
function savedLook(): MapLook {
  try {
    return localStorage.getItem(LOOK_KEY) === 'orbit' ? 'orbit' : 'tree';
  } catch {
    return 'tree';
  }
}

export function CardinalMap() {
  const view = useQuery(() => habitat.cardinalMap(), [], ['habitat', 'agents']);
  const [sel, setSel] = useState<string | null>(null);
  const [look, setLook] = useState<MapLook>(savedLook);
  const choose = (l: MapLook): void => {
    setLook(l);
    try {
      localStorage.setItem(LOOK_KEY, l);
    } catch {
      // no storage: the choice lives until the window closes
    }
  };
  const still = prefersReducedMotion();
  const placed = useMemo(() => place(view.data?.areas ?? []), [view.data]);
  const hurts = useMemo(() => painByArea(view.data?.pain ?? []), [view.data]);

  if (view.error) {
    return (
      <section className="hab-cmap" aria-label="Карта Кардинала">
        <Empty>{errorText(view.error)}</Empty>
      </section>
    );
  }
  const v = view.data;
  if (!v) {
    return (
      <section className="hab-cmap" aria-label="Карта Кардинала">
        <div className="hab-boot">КАРТА КАРДИНАЛА · СЧИТАЮ…</div>
      </section>
    );
  }
  // the part shown: the owner's pick, else where it hurts, else where the scout is, else the part that lags most
  const lagging = [...v.areas].sort((x, y) => (y.deficit ?? -1) - (x.deficit ?? -1))[0];
  const painCount = v.pain.length;
  const reachedOwner = [...hurts.values()].some((h) => h.top === PAIN_RANK.owner);
  // the part that hurts most comes first: the hall shows the trouble before anything else
  const hurtFirst = [...hurts.entries()].sort(([, x], [, y]) => y.top - x.top || y.list.length - x.list.length)[0]?.[0];
  const shown = v.areas.find((a) => a.key === sel) ?? v.areas.find((a) => a.key === hurtFirst) ?? v.areas.find((a) => a.name === v.scout.busy) ?? lagging ?? v.areas[0];
  const onKey = (key: string) => (e: KeyboardEvent<SVGGElement>) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      setSel(key);
    }
  };
  const scoutLine = v.scout.held
    ? `разведчик ждёт: ${v.scout.held}`
    : v.scout.busy
      ? `разведчик сейчас: ${v.scout.busy}`
      : `следующая разведка не раньше ${v.scout.nextAt ? formatDateTime(v.scout.nextAt) : '—'}${v.scout.nextArea ? ` → ${v.scout.nextArea}` : ''} (каждые 3 ч, 08–23)`;

  return (
    <section className="hab-cmap" aria-label="Карта Кардинала">
      <header className="hab-sec__head">
        <span className="hab-sec__title">КАРТА КАРДИНАЛА</span>
        <span className="hab-sec__hint">
          {look === 'tree'
            ? 'что система нашла, взяла в дело и что из этого работает; узел появляется, гаснет и плодоносит только по записям; клик по узлу открывает его'
            : 'части REVERSE и их готовность; красным светится часть, где болит, и сигнал идёт к ядру по лестнице; клик по части открывает её'}
        </span>
        <span className="hab-tree__look mono" role="group" aria-label="Вид карты">
          <button type="button" aria-pressed={look === 'tree'} onClick={() => choose('tree')}>
            ДРЕВО
          </button>
          <button type="button" aria-pressed={look === 'orbit'} onClick={() => choose('orbit')}>
            ОРБИТА
          </button>
        </span>
      </header>
      {look === 'tree' && <CardinalTree v={v} hurts={hurts} />}
      {look === 'orbit' && (
      <div className="hab-cmap__body">
        <div className="hab-cmap__orbit">
          <svg viewBox={`0 0 ${W} ${H}`} role="group" aria-label="Части REVERSE">
            <ellipse className="hab-cmap__ring" cx={CX} cy={CY} rx={RX} ry={RY} />
            <ellipse className="hab-cmap__ring is-inner" cx={CX} cy={CY} rx={RX * 0.56} ry={RY * 0.56} />
            {placed.map((p) => {
              const isBusy = v.scout.busy === p.a.name;
              const isNext = !v.scout.busy && !v.scout.held && v.scout.nextArea === p.a.name;
              const hurt = hurts.get(p.a.key);
              return (
                <g key={`l-${p.a.key}`}>
                  <path
                    id={`hab-cmap-l-${p.a.key}`}
                    className={cx('hab-cmap__link', `is-${bandOf(p.a.deficit)}`, isBusy && 'is-busy', isNext && 'is-next', shown?.key === p.a.key && 'is-on', hurt && 'is-pain')}
                    d={p.path}
                  />
                  {hurt &&
                    (still ? (
                      <circle className="hab-cmap__pain-dot" r="3.4" style={{ offsetPath: `path('${p.path}')`, offsetDistance: `${(PAIN_REACH[hurt.top] ?? 0) * 100}%` } as CSSProperties} />
                    ) : (
                      <circle className="hab-cmap__pain-dot" r="3.4">
                        <animateMotion dur={hurt.top === PAIN_RANK.owner ? '1.6s' : '2.4s'} repeatCount="indefinite" path={p.path} keyPoints={`1;${PAIN_REACH[hurt.top] ?? 0}`} keyTimes="0;1" calcMode="linear" />
                      </circle>
                    ))}
                  {isBusy && !still && (
                    <circle className="hab-cmap__spark-dot" r="3.2">
                      <animateMotion dur="2.2s" repeatCount="indefinite" path={p.path} />
                    </circle>
                  )}
                </g>
              );
            })}
            <g className={cx('hab-cmap__core', reachedOwner && 'is-pain')} aria-hidden="true">
              <circle className="hab-cmap__corehalo" cx={CX} cy={CY} r={R_CORE + 16} />
              <circle className="hab-cmap__coreturn" cx={CX} cy={CY} r={R_CORE + 7} />
              <circle className="hab-cmap__corebody" cx={CX} cy={CY} r={R_CORE} />
              <text className="hab-cmap__coreword" x={CX} y={CY - 18} textAnchor="middle">
                ГОТОВНОСТЬ
              </text>
              <text className="hab-cmap__corevalue" x={CX} y={CY + 12} textAnchor="middle">
                {v.readiness === null ? '—' : `${pct(v.readiness)}%`}
              </text>
              <text className="hab-cmap__coreword" x={CX} y={CY + 32} textAnchor="middle">
                {painCount ? `БОЛИТ · ${painCount}` : 'S3X://SYSTEM'}
              </text>
            </g>
            {placed.map((p) => {
              const band = bandOf(p.a.deficit);
              const ready = p.a.deficit === null ? null : 1 - p.a.deficit;
              const on = shown?.key === p.a.key;
              const below = p.y >= CY - 4;
              const hurt = hurts.get(p.a.key);
              return (
                <g key={p.a.key} transform={`translate(${p.x.toFixed(1)} ${p.y.toFixed(1)})`}>
                  <g
                    className={cx('hab-cmap__node', `is-${band}`, on && 'is-on', v.scout.busy === p.a.name && 'is-busy', hurt && 'is-pain')}
                    style={{ '--i': p.i, '--len': `${((ready ?? 0) * CIRC).toFixed(1)}`, '--circ': `${CIRC.toFixed(1)}` } as CSSProperties}
                    role="button"
                    tabIndex={0}
                    aria-pressed={on}
                    aria-label={`${p.a.name}: ${p.a.value}; ${BAND_WORD[band]}${hurt ? `; болит: ${hurt.list.length}, ${PAIN_WORD[hurt.top] ?? ''}` : ''}`}
                    onClick={() => setSel(p.a.key)}
                    onKeyDown={onKey(p.a.key)}
                  >
                    <circle className="hab-cmap__hit" r={R_NODE + 14} />
                    <circle className="hab-cmap__halo" r={R_NODE + 9} />
                    <circle className="hab-cmap__body" r={R_NODE - 3} />
                    <circle className={cx('hab-cmap__track', ready === null && 'is-none')} r={R_NODE} />
                    {ready !== null && ready > 0 && <circle className="hab-cmap__arc" r={R_NODE} transform="rotate(-90)" />}
                    <text className="hab-cmap__val" y="5" textAnchor="middle">
                      {ready === null ? '—' : pct(ready)}
                    </text>
                    <text className="hab-cmap__label" y={below ? R_NODE + 22 : -R_NODE - 13} textAnchor="middle">
                      {p.a.short.toUpperCase()}
                    </text>
                    {hurt && <circle className="hab-cmap__painring" r={R_NODE + 6} />}
                    {hurt && (
                      <text className="hab-cmap__painbadge" x={-R_NODE + 2} y={-R_NODE + 6} textAnchor="end">
                        !{hurt.list.length}
                      </text>
                    )}
                    {p.a.knowledge > 0 && (
                      <text className="hab-cmap__badge" x={R_NODE - 2} y={-R_NODE + 6} textAnchor="start">
                        ✦{p.a.knowledge}
                      </text>
                    )}
                  </g>
                </g>
              );
            })}
          </svg>
          <div className="hab-cmap__legend mono" aria-hidden="true">
            <span className="is-high">В НОРМЕ</span>
            <span className="is-mid">ОТСТАЁТ</span>
            <span className="is-low">СИЛЬНО ОТСТАЁТ</span>
            <span className="is-none">НЕТ ДАННЫХ</span>
            <span className="is-know">✦ ЗНАНИЯ ОТ РАЗВЕДКИ</span>
            <span className="is-pain">БОЛИТ · СИГНАЛ ИДЁТ К ЯДРУ</span>
          </div>
        </div>
        {shown && <AreaCard a={shown} scout={v.scout} hurt={hurts.get(shown.key)} />}
      </div>
      )}
      <div className="hab-cmap__progress">
        <div className="hab-cmap__progresshead mono">
          <span>ГОТОВНОСТЬ СИСТЕМЫ ПО ДНЯМ</span>
          <span className="hab-cmap__scout">{scoutLine}</span>
        </div>
        <Spark points={v.progress} tall />
      </div>
      <PainLadder pain={v.pain} />
    </section>
  );
}
