import { useRef, useState, type ReactNode } from 'react';
import { Button, Empty, Panel } from '@renderer/components/ui';
import { cx } from '@renderer/lib/cx';
import { formatDay } from '@renderer/lib/format';
import { useSwapIn } from '@renderer/lib/swap';
import { pluralRu } from '@shared/text';
import type { WorkKind } from '../run/dispatch';
// types only: quality.ts is main-process code (the archive reads node:crypto)
import type { CheckSource, QualityCell, QualityReport } from '../cardinal/quality';
import { OUTCOMES, pctText, usefulShare, accepted, dayNumber, useWidth, type TipState, Tip, OUTCOME_COLOR } from './quality-parts';

// The charts of the quality screen: the numbers row, the outcomes by day, and the engine × kind of work grid.

/** The period before, said plainly: an arrow and «было N»; coloured only where the direction has a meaning. */
function Delta({ now, before, unit = '', upIsGood, untracked }: { now: number | null; before: number | null; unit?: string; upIsGood?: boolean; untracked?: string }) {
  // the period before fell (partly) before the record of engines began: a gap there is not a drop
  if (untracked) return <span className="q-delta" title="раньше программа не записывала, какой движок ответил: сравнивать не с чем">{untracked}</span>;
  if (now === null || before === null) return <span className="q-delta">было —</span>;
  const d = now - before;
  const good = d === 0 || upIsGood === undefined ? null : d > 0 === upIsGood;
  return (
    <span className={cx('q-delta', good === true && 'is-good', good === false && 'is-bad')}>
      {d > 0 ? '↑' : d < 0 ? '↓' : '='} было {before}
      {unit}
    </span>
  );
}

function Spark({ values }: { values: number[] }) {
  if (values.length < 2 || values.every((v) => v === 0)) return null;
  const w = 120;
  const h = 26;
  const max = Math.max(1, ...values);
  const pts = values.map((v, i) => [(i / (values.length - 1)) * (w - 10) + 5, h - 5 - (v / max) * (h - 10)] as const);
  const last = pts[pts.length - 1]!;
  return (
    <svg className="q-spark" width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-hidden="true">
      <polyline points={pts.map((p) => p.join(',')).join(' ')} />
      <circle cx={last[0]} cy={last[1]} r={3.5} />
    </svg>
  );
}

function Tile({ label, value, sub, delta, children }: { label: string; value: ReactNode; sub?: ReactNode; delta?: ReactNode; children?: ReactNode }) {
  return (
    <div className="q-tile">
      <span className="q-tile__label">{label}</span>
      <span className="q-tile__value">{value}</span>
      {delta}
      {sub && <span className="q-tile__sub">{sub}</span>}
      {children}
    </div>
  );
}

export function Kpis({ r }: { r: QualityReport }) {
  const t = r.totals;
  const b = r.before;
  const bySource = (s: CheckSource): number => r.checks.filter((c) => c.source === s).reduce((n, c) => n + c.count, 0);
  // the task numbers compare only where the record covers the whole period before; letters and checks always do
  const untracked = r.beforeTracked ? undefined : r.trackedFrom ? `учёт с ${formatDay(r.trackedFrom)}` : 'было —';
  return (
    <Panel title={`за ${r.days} дней · «было» — прошлые ${r.days}`} bodyClass="q-kpis">
      <Tile label="задачи" value={t.finished} delta={<Delta now={t.finished} before={b.finished} untracked={untracked} />}>
        <Spark values={r.daily.map((d) => d.useful + d.empty + d.failed)} />
      </Tile>
      <Tile
        label="с толком"
        value={pctText(usefulShare(t))}
        delta={<Delta now={usefulShare(t)} before={usefulShare(b)} unit={'\u202f%'} upIsGood untracked={untracked} />}
        sub={`пусто ${t.empty} · сорвалось ${t.failed}`}
      />
      <Tile label="поймали проверки" value={t.caught} delta={<Delta now={t.caught} before={b.caught} />} sub={`письма ${bySource('letters')} · отчёты ${bySource('reports')} · архив ${bySource('archive')}`} />
      <Tile label="твоё «плохо»" value={t.bad} delta={<Delta now={t.bad} before={b.bad} upIsGood={false} untracked={untracked} />} sub={`«хорошо» ${t.good} ${pluralRu(t.good, 'раз', 'раза', 'раз')}`} />
      <Tile
        label="письма приняты"
        value={pctText(accepted(t))}
        delta={<Delta now={accepted(t)} before={accepted(b)} unit={'\u202f%'} upIsGood />}
        sub={`отправлено ${t.sent} · снято ${t.skipped} · ждут ${t.held}`}
      />
    </Panel>
  );
}

function niceStep(max: number): number {
  const raw = max / 3;
  const pow = 10 ** Math.floor(Math.log10(Math.max(1, raw)));
  const n = raw / pow;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * pow;
}

/** A column with a 4px rounded data end and a square foot on the baseline. */
const topPath = (x: number, y: number, w: number, h: number): string => {
  const r = Math.min(4, w / 2, h);
  return `M${x},${y + h} V${y + r} A${r},${r} 0 0 1 ${x + r},${y} H${x + w - r} A${r},${r} 0 0 1 ${x + w},${y + r} V${y + h} Z`;
};

function DailyChart({ r }: { r: QualityReport }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [tip, setTip] = useState<TipState | null>(null);
  const [hot, setHot] = useState<number | null>(null);
  const days = r.daily;
  const totals = days.map((d) => d.useful + d.empty + d.failed);
  const H = 200;
  const LEFT = 34;
  const plotW = Math.max(0, width - LEFT - 6);
  const step = niceStep(Math.max(1, ...totals));
  const top = Math.max(step, Math.ceil(Math.max(1, ...totals) / step) * step);
  const y = (v: number): number => H - (v / top) * H;
  const slot = days.length ? plotW / days.length : 0;
  const bar = Math.min(24, Math.max(3, Math.floor(slot * 0.62)));
  const every = days.length <= 7 ? 1 : days.length <= 14 ? 2 : 5;
  const ticks: number[] = [];
  for (let v = 0; v <= top; v += step) ticks.push(v);
  // the box is measured even while empty: data that comes later (the minute's refresh) must find its width
  const empty = totals.every((n) => n === 0);
  // days before the record of engines began are empty for that reason, not for lack of work
  const unrecorded = r.trackedFrom ? days.filter((d) => d.day < r.trackedFrom!).length : 0;
  const show = (i: number) => {
    const d = days[i]!;
    setHot(i);
    setTip({
      x: LEFT + i * slot + (slot - bar) / 2,
      w: bar,
      y: y(totals[i]!) - 30,
      title: `${formatDay(d.day)} · ${totals[i]} ${pluralRu(totals[i]!, 'задача', 'задачи', 'задач')}`,
      rows: OUTCOMES.map((o) => ({ key: OUTCOME_COLOR[o.id], value: String(d[o.id]), label: o.label })),
      ...(i < unrecorded ? { note: 'в этот день программа ещё не записывала, какой движок ответил' } : {}),
    });
  };
  const hide = () => {
    setHot(null);
    setTip(null);
  };
  return (
    <div className={cx('q-chart', empty && 'q-chart--empty')} ref={ref}>
      {empty ? (
        <Empty>за этот период модели не отвечали</Empty>
      ) : (
        width > 0 && (
          <svg className="q-chart__svg" width={width} height={H + 22} role="img" aria-label={`Задачи по дням за ${days.length} дней: с толком, пусто, сорвалось`}>
            {unrecorded > 0 && (
              <g className="q-unrecorded">
                <rect x={LEFT} y={0} width={unrecorded * slot} height={H} />
                {unrecorded * slot >= 96 && (
                  <text x={LEFT + 8} y={16}>
                    учёта ещё не было
                  </text>
                )}
              </g>
            )}
            {ticks.map((v) => (
              <g key={v}>
                <line className={v === 0 ? 'q-axis' : 'q-gridline'} x1={LEFT} x2={width - 4} y1={y(v)} y2={y(v)} />
                <text className="q-tick" x={LEFT - 8} y={y(v) + 4} textAnchor="end">
                  {v}
                </text>
              </g>
            ))}
            {days.map((d, i) => {
              const x = LEFT + i * slot + (slot - bar) / 2;
              let cum = 0;
              const segs = OUTCOMES.filter((o) => d[o.id] > 0);
              return (
                <g key={d.day} className={cx('q-col', hot !== null && hot !== i && 'is-dim')} style={{ animationDelay: `${Math.min(i, 30) * 14}ms` }}>
                  {segs.map((o, k) => {
                    const v = d[o.id];
                    const y0 = y(cum + v);
                    const y1 = y(cum) - (k > 0 ? 2 : 0); // the 2px surface gap between stacked parts
                    cum += v;
                    const h = Math.max(1, y1 - y0);
                    return k === segs.length - 1 ? <path key={o.id} d={topPath(x, y0, bar, h)} fill={OUTCOME_COLOR[o.id]} /> : <rect key={o.id} x={x} y={y0} width={bar} height={h} fill={OUTCOME_COLOR[o.id]} />;
                  })}
                </g>
              );
            })}
            {days.map((d, i) =>
              i % every === 0 || i === days.length - 1 ? (
                <text key={d.day} className={cx('q-tick', i === days.length - 1 && 'q-tick--now')} x={LEFT + i * slot + slot / 2} y={H + 16} textAnchor="middle">
                  {i === days.length - 1 ? 'сегодня' : dayNumber(d.day)}
                </text>
              ) : null,
            )}
            {days.map((d, i) => (
              <rect
                key={`hit-${d.day}`}
                className="q-hit"
                x={LEFT + i * slot}
                y={0}
                width={Math.max(1, slot)}
                height={H}
                tabIndex={0}
                aria-label={`${d.day}: с толком ${d.useful}, пусто ${d.empty}, сорвалось ${d.failed}`}
                onPointerEnter={() => show(i)}
                onPointerLeave={hide}
                onFocus={() => show(i)}
                onBlur={hide}
              />
            ))}
          </svg>
        )
      )}
      <Tip tip={tip} width={width} />
    </div>
  );
}

function Legend() {
  return (
    <div className="q-legend mono">
      {OUTCOMES.map((o) => (
        <span key={o.id}>
          <i style={{ background: OUTCOME_COLOR[o.id] }} />
          {o.glyph} {o.label}
        </span>
      ))}
    </div>
  );
}

function DailyTable({ r }: { r: QualityReport }) {
  return (
    <table className="table q-daytable">
      <thead>
        <tr>
          <th>день</th>
          <th>с толком</th>
          <th>пусто</th>
          <th>сорвалось</th>
          <th>всего</th>
        </tr>
      </thead>
      <tbody>
        {[...r.daily].reverse().map((d) => (
          <tr key={d.day}>
            <td className="mono">{formatDay(d.day)}</td>
            <td className="mono">{d.useful}</td>
            <td className="mono">{d.empty}</td>
            <td className="mono">{d.failed}</td>
            <td className="mono">{d.useful + d.empty + d.failed}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function ByDay({ r }: { r: QualityReport }) {
  const [view, setView] = useState<'chart' | 'table'>('chart');
  const body = useRef<HTMLDivElement>(null);
  useSwapIn(body, view, ['chart', 'table']);
  return (
    <div className="q-card q-card--days">
      <Panel
        title="по дням"
        actions={
          <Button small onClick={() => setView(view === 'chart' ? 'table' : 'chart')}>
            {view === 'chart' ? 'таблица' : 'график'}
          </Button>
        }
      >
        <div ref={body}>
          {view === 'chart' ? (
            <div key="chart">
              <DailyChart r={r} />
              {r.daily.some((d) => d.useful + d.empty + d.failed > 0) && <Legend />}
            </div>
          ) : (
            <div key="table" className="q-scroll">
              <DailyTable r={r} />
            </div>
          )}
        </div>
      </Panel>
    </div>
  );
}

const heatStep = (c: QualityCell, bar: QualityReport['bar']): string => (c.runs < bar.runs ? 'q-heat--few' : `q-heat--${Math.min(4, Math.floor(c.score * 5))}`);

export function EngineGrid({ r }: { r: QualityReport }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [tip, setTip] = useState<TipState | null>(null);
  const show = (e: QualityReport['engines'][number], kind: WorkKind, title: string, c: QualityCell, el: HTMLElement) => {
    const box = ref.current?.getBoundingClientRect();
    const at = el.getBoundingClientRect();
    const demoted = e.demoted.includes(kind);
    setTip({
      x: at.left - (box?.left ?? 0),
      w: at.width,
      y: at.top - (box?.top ?? 0) - 10,
      title: `${e.name} · ${title}: ${c.runs} ${pluralRu(c.runs, 'задача', 'задачи', 'задач')}`,
      rows: [
        { key: 'var(--q-useful)', value: String(c.useful), label: 'с толком' },
        { key: 'var(--q-empty)', value: String(c.empty), label: 'пусто' },
        { key: 'var(--q-failed)', value: String(c.failed), label: 'сорвалось' },
        { value: String(c.bad), label: 'твоё «плохо»' },
      ],
      note:
        c.runs < r.bar.runs
          ? `мало задач: распределитель судит от ${r.bar.runs}`
          : `оценка распределителя ${pctText(Math.round(c.score * 100))}${demoted ? ' · сейчас ставит этот движок в конец для такой работы' : ''}`,
    });
  };
  return (
    // the box is measured even while empty (see DailyChart)
    <div className="q-heatwrap" ref={ref}>
      {r.engines.length === 0 ? (
        <Empty>за этот период модели не отвечали</Empty>
      ) : (
        <>
          <div className="q-scroll">
            <table className="q-heat">
              <thead>
                <tr>
                  <th className="q-heat__corner">движок</th>
                  {r.kinds.map((k) => (
                    <th key={k.id}>{k.title}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {r.engines.map((e) => (
                  <tr key={e.slot}>
                    <th scope="row" className="q-heat__engine" title={`${e.name}\n${e.models.join(', ')}`}>
                      <span className="q-heat__name">{e.name}</span>
                      <span className="q-heat__runs mono">{e.runs}</span>
                    </th>
                    {r.kinds.map((k) => {
                      const c = e.cells[k.id];
                      if (!c) {
                        return (
                          <td key={k.id}>
                            <span className="q-cell q-cell--none">·</span>
                          </td>
                        );
                      }
                      const demoted = e.demoted.includes(k.id);
                      return (
                        <td key={k.id}>
                          <span
                            className={cx('q-cell', heatStep(c, r.bar), demoted && 'is-demoted')}
                            tabIndex={0}
                            aria-label={`${e.name}, ${k.title}: ${c.runs} задач, с толком ${c.useful}, оценка ${Math.round(c.score * 100)} процентов${demoted ? ', ставится в конец' : ''}`}
                            onPointerEnter={(ev) => show(e, k.id, k.title, c, ev.currentTarget)}
                            onPointerLeave={() => setTip(null)}
                            onFocus={(ev) => show(e, k.id, k.title, c, ev.currentTarget)}
                            onBlur={() => setTip(null)}
                          >
                            <b>{Math.round(c.score * 100)}</b>
                            <small>{c.runs}</small>
                            {demoted && <i aria-hidden="true">↓</i>}
                          </span>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="q-scale mono">
            <span>
              <span className="q-scale__ramp" aria-hidden="true">
                {[0, 1, 2, 3, 4].map((i) => (
                  <i key={i} className={`q-heat--${i}`} />
                ))}
              </span>
              крупно — оценка, 0 → 100 %
            </span>
            <span>мелко — сколько задач</span>
            <span>
              <i className="q-scale__few" aria-hidden="true" />
              меньше {r.bar.runs} задач — рано судить
            </span>
            <span>↓ распределитель ставит в конец</span>
          </div>
        </>
      )}
      <Tip tip={tip} width={width} />
    </div>
  );
}

