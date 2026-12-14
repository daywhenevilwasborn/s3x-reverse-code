import { useMemo, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { prefersReducedMotion } from '@renderer/components/Eye/driver';
import { Empty } from '@renderer/components/ui';
import { api } from '@renderer/lib/api';
import { cx } from '@renderer/lib/cx';
import { errorText } from '@renderer/lib/errors';
import { formatDateTime, formatDay } from '@renderer/lib/format';
import { useQuery } from '@renderer/lib/use-query';
import { habitatContract, type CardinalMapArea, type CardinalMapView } from './contract';

/**
 * «Карта Кардинала» (14.12, Lelouch: «визуальную карту, чтобы можно было понимать, что и как, идёт ли прогресс»). The
 * parts of REVERSE on one orbit around the core: each part a ring filled by its readiness (1 − its gap to the target),
 * coloured by how far it lags; the line to the part the scout is in carries a light. A click opens the part's card: why
 * it exists, how it works, where it grows, its readiness by day and what the scout brought. Under the orbit the whole
 * system's readiness by day. Every number is read from the records by code; nothing is drawn without a row behind it.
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

type Band = 'high' | 'mid' | 'low' | 'none';
const bandOf = (d: number | null): Band => (d === null ? 'none' : d === 0 ? 'high' : d < 0.5 ? 'mid' : 'low');
const pct = (v: number): string => `${Math.round(v * 100)}`;
const BAND_WORD: Record<Band, string> = { high: 'в норме', mid: 'отстаёт', low: 'сильно отстаёт', none: 'нет данных' };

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

/** A thin readiness line over days: 0 at the bottom, the target (100 %) at the top. */
function Spark({ points, tall }: { points: { day: string; readiness: number | null }[]; tall?: boolean }) {
  const pts = points.filter((p): p is { day: string; readiness: number } => p.readiness !== null);
  const h = tall ? 34 : 26;
  if (pts.length === 0) return <div className="hab-cmap__spark is-empty mono">ИСТОРИИ ПОКА НЕТ</div>;
  const n = points.length;
  const x = (i: number): number => (n <= 1 ? 50 : 3 + (i * 94) / (n - 1));
  const y = (r: number): number => h - 3 - r * (h - 7);
  const at = points.map((p, i) => (p.readiness === null ? null : { x: x(i), y: y(p.readiness), day: p.day, r: p.readiness }));
  const drawn = at.filter((p): p is { x: number; y: number; day: string; r: number } => p !== null);
  const first = drawn[0]!;
  const last = drawn[drawn.length - 1]!;
  return (
    <div className={cx('hab-cmap__spark', tall && 'is-tall')}>
      <svg viewBox={`0 0 100 ${h}`} preserveAspectRatio="none" aria-hidden="true">
        <line className="hab-cmap__sparktarget" x1="0" x2="100" y1={y(1)} y2={y(1)} />
        <line className="hab-cmap__sparkbase" x1="0" x2="100" y1={y(0)} y2={y(0)} />
        {drawn.length > 1 && <polyline className="hab-cmap__sparkline" points={drawn.map((p) => `${p.x},${p.y}`).join(' ')} />}
        {drawn.map((p) => (
          <line key={p.day} className="hab-cmap__sparkdot" x1={p.x} x2={p.x} y1={p.y} y2={p.y} />
        ))}
      </svg>
      <div className="hab-cmap__sparklegend mono">
        <span>{formatDay(first.day).toUpperCase()}</span>
        <span>
          {drawn.length === 1
            ? `ПЕРВАЯ ТОЧКА · ${pct(last.r)} %`
            : `${pct(first.r)} % → ${pct(last.r)} % (${last.r - first.r >= 0 ? '+' : ''}${Math.round((last.r - first.r) * 100)} П.П.)`}
        </span>
        <span>{formatDay(last.day).toUpperCase()}</span>
      </div>
    </div>
  );
}

function Card({ a, scout }: { a: CardinalMapArea; scout: CardinalMapView['scout'] }) {
  const band = bandOf(a.deficit);
  const here = scout.busy === a.name;
  return (
    <aside className={cx('hab-cmap__card', `is-${band}`)} key={a.key} aria-live="polite">
      <div className="hab-cmap__cardhead">
        <span className="hab-cmap__name">{a.name}</span>
        <span className={cx('hab-cmap__chip', `is-${band}`)}>
          {a.deficit === null ? BAND_WORD.none : a.deficit === 0 ? BAND_WORD.high : `отставание ${pct(a.deficit)} %`}
        </span>
      </div>
      <div className="hab-cmap__metric">{a.value}</div>
      <div className="hab-cmap__target mono">ЦЕЛЬ: {a.target.toUpperCase()}</div>
      <Spark points={a.history} />
      <dl className="hab-cmap__facts">
        <div>
          <dt className="mono">ЗАЧЕМ</dt>
          <dd>{a.why}</dd>
        </div>
        <div>
          <dt className="mono">КАК УСТРОЕНО</dt>
          <dd>{a.now}</dd>
        </div>
        <div>
          <dt className="mono">КУДА РАСТИ</dt>
          <dd>
            <ul className="hab-cmap__grow">
              {a.grow.map((g) => (
                <li key={g}>{g}</li>
              ))}
            </ul>
          </dd>
        </div>
        <div>
          <dt className="mono">РАЗВЕДКА</dt>
          <dd>
            {here ? 'разведчик сейчас здесь' : a.scoutedAt ? `была ${formatDateTime(a.scoutedAt)}` : 'разведчик сюда ещё не ходил'}
            {a.finds > 0 && ` · находок ${a.finds}, стали знанием ${a.knowledge}`}
            {a.latest.length > 0 && (
              <ul className="hab-cmap__finds">
                {a.latest.map((f) => (
                  <li key={`${f.at}-${f.title}`} className={cx(`is-${f.layer}`)}>
                    <span className="mono">{f.layer === 'knowledge' || f.layer === 'rule' ? '✦' : f.layer === 'dropped' ? '×' : '·'}</span> {f.title}
                  </li>
                ))}
              </ul>
            )}
          </dd>
        </div>
      </dl>
    </aside>
  );
}

export function CardinalMap() {
  const view = useQuery(() => habitat.cardinalMap(), [], ['habitat', 'agents']);
  const [sel, setSel] = useState<string | null>(null);
  const still = prefersReducedMotion();
  const placed = useMemo(() => place(view.data?.areas ?? []), [view.data]);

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
  // the part shown: the owner's pick, else where the scout is, else the part that lags most
  const lagging = [...v.areas].sort((x, y) => (y.deficit ?? -1) - (x.deficit ?? -1))[0];
  const shown = v.areas.find((a) => a.key === sel) ?? v.areas.find((a) => a.name === v.scout.busy) ?? lagging ?? v.areas[0];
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
        <span className="hab-sec__hint">части REVERSE и их готовность; разведчик идёт туда, где отставание больше; клик по части открывает её</span>
      </header>
      <div className="hab-cmap__body">
        <div className="hab-cmap__orbit">
          <svg viewBox={`0 0 ${W} ${H}`} role="group" aria-label="Части REVERSE">
            <ellipse className="hab-cmap__ring" cx={CX} cy={CY} rx={RX} ry={RY} />
            <ellipse className="hab-cmap__ring is-inner" cx={CX} cy={CY} rx={RX * 0.56} ry={RY * 0.56} />
            {placed.map((p) => {
              const isBusy = v.scout.busy === p.a.name;
              const isNext = !v.scout.busy && !v.scout.held && v.scout.nextArea === p.a.name;
              return (
                <g key={`l-${p.a.key}`}>
                  <path
                    id={`hab-cmap-l-${p.a.key}`}
                    className={cx('hab-cmap__link', `is-${bandOf(p.a.deficit)}`, isBusy && 'is-busy', isNext && 'is-next', shown?.key === p.a.key && 'is-on')}
                    d={p.path}
                  />
                  {isBusy && !still && (
                    <circle className="hab-cmap__spark-dot" r="3.2">
                      <animateMotion dur="2.2s" repeatCount="indefinite" path={p.path} />
                    </circle>
                  )}
                </g>
              );
            })}
            <g className="hab-cmap__core" aria-hidden="true">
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
                S3X://SYSTEM
              </text>
            </g>
            {placed.map((p) => {
              const band = bandOf(p.a.deficit);
              const ready = p.a.deficit === null ? null : 1 - p.a.deficit;
              const on = shown?.key === p.a.key;
              const below = p.y >= CY - 4;
              return (
                <g key={p.a.key} transform={`translate(${p.x.toFixed(1)} ${p.y.toFixed(1)})`}>
                  <g
                    className={cx('hab-cmap__node', `is-${band}`, on && 'is-on', v.scout.busy === p.a.name && 'is-busy')}
                    style={{ '--i': p.i, '--len': `${((ready ?? 0) * CIRC).toFixed(1)}`, '--circ': `${CIRC.toFixed(1)}` } as CSSProperties}
                    role="button"
                    tabIndex={0}
                    aria-pressed={on}
                    aria-label={`${p.a.name}: ${p.a.value}; ${BAND_WORD[band]}`}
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
          </div>
        </div>
        {shown && <Card a={shown} scout={v.scout} />}
      </div>
      <div className="hab-cmap__progress">
        <div className="hab-cmap__progresshead mono">
          <span>ГОТОВНОСТЬ СИСТЕМЫ ПО ДНЯМ</span>
          <span className="hab-cmap__scout">{scoutLine}</span>
        </div>
        <Spark points={v.progress} tall />
      </div>
    </section>
  );
}
