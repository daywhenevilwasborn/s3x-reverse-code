import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Button, Empty, Panel, Tabs, Toggle } from '@renderer/components/ui';
import { api } from '@renderer/lib/api';
import { cx } from '@renderer/lib/cx';
import { errorText } from '@renderer/lib/errors';
import { formatDateTime, formatDay } from '@renderer/lib/format';
import { useQuery } from '@renderer/lib/use-query';
import { useSwapIn } from '@renderer/lib/swap';
import { notify } from '@renderer/store/ui';
import { pluralRu } from '@shared/text';
import { agentsContract } from './contract';
// types only: quality.ts is main-process code (the archive reads node:crypto)
import type { WorkKind } from './dispatch';
import type { CheckSource, QualityCell, QualityReport, QualityTotals } from './quality';
import { ChecksPanel, ExamPanel, MissesPanel } from './EvalsPanels';
import { DEPARTMENT_INFO } from './roster';
import './quality.css';

/** the rules' tests in words (habitat/rule-tests.ts) */
const RULE_TEST_WORDS: Record<string, string> = { holds: 'держится', quiet: 'случай не повторился', broken: 'не держит', no_case: 'нет случая', unanswered: 'без ответа', none: 'ждёт теста' };

/**
 * The quality screen (10.12, Lelouch: «сделай так, как видишь его ты»). One question per block: did the office's work
 * come to something (by day), which engine is good at which kind of work (the dispatcher's own score), who has trouble,
 * what the checks caught, where the owner corrected, what the system learned. Every number is a count of real rows,
 * judged the way the dispatcher judges a task (quality.ts). Colours: the three outcomes in REVERSE's own tokens, the
 * green lifted to pass the colour-blind checks (dataviz validator: chroma 0.074 → 0.10); one blue for magnitude.
 */
const agents = api(agentsContract);

type PeriodId = '7' | '14' | '30';
const PERIODS = [
  { id: '7' as const, label: '7 дней' },
  { id: '14' as const, label: '14 дней' },
  { id: '30' as const, label: '30 дней' },
];
const PERIOD_KEY = 'reverse.quality.days';

const OUTCOMES = [
  { id: 'useful' as const, label: 'с толком', glyph: '✓' },
  { id: 'empty' as const, label: 'пусто', glyph: '∅' },
  { id: 'failed' as const, label: 'сорвалось', glyph: '✕' },
];
const SOURCE_TITLE: Record<CheckSource, string> = { letters: 'письма', reports: 'отчёты', archive: 'архив' };
const SOURCE_GLYPH: Record<CheckSource, string> = { letters: '✉', reports: '▤', archive: '◇' };

const pct = (part: number, whole: number): number | null => (whole > 0 ? Math.round((part / whole) * 100) : null);
const pctText = (v: number | null): string => (v === null ? '—' : `${v}\u202f%`);
const usefulShare = (t: Pick<QualityTotals, 'useful' | 'finished'>): number | null => pct(t.useful, t.finished);
const accepted = (t: Pick<QualityTotals, 'sent' | 'skipped'>): number | null => pct(t.sent, t.sent + t.skipped);
const department = (d: string): string => (DEPARTMENT_INFO as Record<string, { title: string } | undefined>)[d]?.title ?? d;
const dayNumber = (key: string): string => String(Number(key.slice(8, 10)));

function useWidth<T extends HTMLElement>(): [RefObject<T | null>, number] {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setWidth(el.clientWidth);
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width];
}

interface TipState {
  /** the mark's left edge and width inside the chart box, and the readout's top */
  x: number;
  w: number;
  y: number;
  title: string;
  rows: { key?: string; value: string; label: string }[];
  note?: string;
}

const TIP_W = 220;

/** The hover/focus readout beside its mark (right, or left near the edge): the value leads, a swatch keys the series. */
function Tip({ tip, width }: { tip: TipState | null; width: number }) {
  if (!tip) return null;
  const right = tip.x + tip.w + 10;
  const left = right + TIP_W <= width ? right : Math.max(4, tip.x - 10 - TIP_W);
  return (
    <div className="q-tip mono" style={{ left, top: Math.max(0, tip.y), width: TIP_W }} role="status">
      <div className="q-tip__title">{tip.title}</div>
      {tip.rows.map((r) => (
        <div key={r.label} className="q-tip__row">
          {r.key ? <span className="q-tip__key" style={{ background: r.key }} /> : <span className="q-tip__key q-tip__key--none" />}
          <b>{r.value}</b>
          <span>{r.label}</span>
        </div>
      ))}
      {tip.note && <div className="q-tip__note">{tip.note}</div>}
    </div>
  );
}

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

function Kpis({ r }: { r: QualityReport }) {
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

const OUTCOME_COLOR = { useful: 'var(--q-useful)', empty: 'var(--q-empty)', failed: 'var(--q-failed)' } as const;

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

function ByDay({ r }: { r: QualityReport }) {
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

function EngineGrid({ r }: { r: QualityReport }) {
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

function AgentsTable({ r, onOpenAgent }: { r: QualityReport; onOpenAgent: (id: number) => void }) {
  if (r.agents.length === 0) return <Empty>за этот период агенты не работали с моделью</Empty>;
  return (
    <div className="q-scroll">
      <table className="table q-agents">
        <thead>
          <tr>
            <th>агент</th>
            <th>задач</th>
            <th>с толком</th>
            <th>пусто</th>
            <th>сорвалось</th>
            <th>«плохо»</th>
            <th>уроки</th>
          </tr>
        </thead>
        <tbody>
          {r.agents.map((a) => {
            const share = pct(a.useful, a.runs) ?? 0;
            return (
              <tr key={a.id} className="q-agents__row" tabIndex={0} title="открыть в офисе" onClick={() => onOpenAgent(a.id)} onKeyDown={(e) => e.key === 'Enter' && onOpenAgent(a.id)}>
                <td title={`${a.name} · ${department(a.department)}`}>
                  <span className="q-agents__name">{a.name}</span>
                  <span className="q-agents__dep">{department(a.department)}</span>
                </td>
                <td className="mono">{a.runs}</td>
                <td>
                  <span className="q-share">
                    <span className="q-share__track">
                      <span style={{ width: `${share}%` }} />
                    </span>
                    <span className="mono">{pctText(share)}</span>
                  </span>
                </td>
                <td className={cx('mono', a.empty > 0 && 'q-warn')}>{a.empty}</td>
                <td className={cx('mono', a.failed > 0 && 'q-warn')}>{a.failed}</td>
                <td className={cx('mono', a.bad > 0 && 'q-warn')}>{a.bad}</td>
                <td className="mono" title={a.lessonsWaiting ? `${a.lessonsWaiting} ждут тебя на Алтаре` : undefined}>
                  {a.lessons}
                  {a.lessonsWaiting ? <span className="q-dim"> +{a.lessonsWaiting}</span> : null}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function Catches({ r }: { r: QualityReport }) {
  if (r.checks.length === 0 && r.caught.length === 0) return <Empty>проверки за этот период ничего не поймали</Empty>;
  const max = Math.max(1, ...r.checks.map((c) => c.count));
  return (
    <>
      <div className="q-ranks">
        {r.checks.map((c) => (
          <div key={c.id} className="q-rank">
            <span className="q-rank__name" title={`${SOURCE_TITLE[c.source]}: ${c.title}`}>
              <span className="q-src" aria-label={SOURCE_TITLE[c.source]}>
                {SOURCE_GLYPH[c.source]}
              </span>
              {c.title}
            </span>
            <span className="q-rank__bar">
              <span style={{ width: `${Math.max(4, (c.count / max) * 100)}%` }} />
            </span>
            <b className="mono">{c.count}</b>
          </div>
        ))}
      </div>
      <div className="q-list">
        {r.caught.map((c, i) => (
          <div key={`${c.at}-${i}`} className="q-item">
            <span className="q-item__head mono">
              <span className="q-src">{SOURCE_GLYPH[c.source]}</span> {c.title}
              <span className="q-item__when">
                {c.agent ? `${c.agent} · ` : ''}
                {formatDateTime(c.at)}
              </span>
            </span>
            <span className="q-item__text">{c.detail}</span>
          </div>
        ))}
      </div>
    </>
  );
}

function Corrections({ r }: { r: QualityReport }) {
  if (r.corrections.length === 0) return <Empty>за этот период ты не ставил оценок</Empty>;
  return (
    <div className="q-list">
      {r.corrections.map((c, i) => (
        <div key={`${c.at}-${i}`} className="q-item">
          <span className="q-item__head mono">
            <span className={cx('q-verdict', c.verdict === 'bad' ? 'is-bad' : 'is-good')}>{c.verdict === 'bad' ? '✕ плохо' : '✓ хорошо'}</span> {c.agent}
            <span className="q-item__when">{formatDateTime(c.at)}</span>
          </span>
          {c.note && <span className="q-item__text">{c.note}</span>}
          <span className="q-item__task">{c.task}</span>
        </div>
      ))}
    </div>
  );
}

const LAYER_STEPS = [
  { id: 'raw' as const, label: 'сырьё' },
  { id: 'checked' as const, label: 'проверено' },
  { id: 'knowledge' as const, label: 'знание' },
  { id: 'rule' as const, label: 'правило' },
];
const QUEST_KIND = { office: 'для Офиса', terminal: 'для терминала', lesson: 'урок агенту' } as const;
const DECISION = { waiting: 'ждёт', approved: 'да', dismissed: 'нет' } as const;

function Learning({ r, onChanged }: { r: QualityReport; onChanged: () => void }) {
  const l = r.learning;
  const [busy, setBusy] = useState(false);
  const flip = async (on: boolean) => {
    setBusy(true);
    try {
      await agents.selfdevSet({ on });
      notify(on ? '> саморазвитие включено: разведчик, сито и квесты работают' : '> стоп саморазвитию: разведчик, сито и квесты стоят');
      onChanged();
    } catch (e) {
      notify(errorText(e), 'warn');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="q-learn">
      <div className="q-learn__top">
        <div className="q-pipe" aria-label="Архив по ступеням">
          {LAYER_STEPS.map((s, i) => (
            <span key={s.id} className="q-pipe__step">
              {i > 0 && (
                <span className="q-pipe__arrow" aria-hidden="true">
                  →
                </span>
              )}
              <b>{l.counts[s.id]}</b>
              <span className="q-pipe__label">{s.label}</span>
            </span>
          ))}
          <span className="q-pipe__step q-pipe__step--off">
            <b>{l.counts.dropped}</b>
            <span className="q-pipe__label">отсеяно</span>
          </span>
        </div>
        <div className="q-learn__switch">
          <Toggle checked={l.selfdev} disabled={busy} onChange={(on) => void flip(on)} label="Саморазвитие: разведчик, сито, квесты" />
        </div>
      </div>
      <div className="q-learn__cols">
        <div>
          <div className="q-sub mono">последние знания</div>
          {l.cards.length === 0 ? (
            <Empty>пока пусто: разведчик выходит каждое утро</Empty>
          ) : (
            <div className="q-list">
              {l.cards.map((c) => (
                <div key={c.id} className="q-item">
                  <span className="q-item__head mono">
                    <span className={cx('q-layer', c.layer === 'rule' && 'is-rule')}>{c.layer === 'rule' ? 'правило' : 'знание'}</span> {c.domain}
                    {c.score !== null && <span className="q-item__when">польза {c.score} из 3</span>}
                  </span>
                  <span className="q-item__text">{c.title}</span>
                </div>
              ))}
            </div>
          )}
        </div>
        <div>
          <div className="q-sub mono">квесты и уроки на Алтаре</div>
          {l.quests.length === 0 ? (
            <Empty>квесты приходят по воскресеньям или когда наберётся пять знаний</Empty>
          ) : (
            <div className="q-list">
              {l.quests.map((q) => (
                <div key={q.id} className="q-item">
                  <span className="q-item__head mono">
                    {QUEST_KIND[q.kind]}
                    <span className={cx('q-decision', `is-${q.decision}`)}>
                      {q.done ? '✓ сделан' : DECISION[q.decision]}
                    </span>
                  </span>
                  <span className="q-item__text">{q.title}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
      <div>
        <div className="q-sub mono">экзамен агентов · те же лиды с памятью системы и без неё, оценка вслепую двумя ключами</div>
        {l.exams.length === 0 ? (
          <div className="q-list">
            <div className="q-item">
              <span className="q-item__text">Первый экзамен пройдёт ночью: автор писем пишет 6 прошлых лидов дважды — со всем, что система выучила, и «голым».</span>
            </div>
          </div>
        ) : (
          <div className="q-list">
            {l.exams.map((e) => {
              const delta = e.gain;
              const d = e.decisions;
              return (
                <div key={e.at} className="q-item" title={`движок: ${e.models.join(', ') || '—'}`}>
                  <span className="q-item__head mono">
                    {e.at.slice(0, 10)} · {e.writer} · {e.items} лидов
                    <span className={cx('q-decision', delta === null ? 'is-waiting' : delta > 0 ? 'is-approved' : 'is-dismissed')}>
                      {delta === null ? 'нет оценки' : `память ${delta > 0 ? '+' : ''}${delta} п.п.`}
                    </span>
                  </span>
                  {d && d.memory.score !== null && d.bare.score !== null && (
                    <span className="q-item__text">
                      верных решений с памятью {Math.round(d.memory.score * 100)}\u202f%
                      {d.memory.rightDeclines ? `, верно отказался ${d.memory.rightDeclines}` : ''}
                      {d.memory.wrongDeclines ? `, зря отказался ${d.memory.wrongDeclines}` : ''} · без памяти {Math.round(d.bare.score * 100)}\u202f%
                      {d.bare.rightDeclines ? `, верно отказался ${d.bare.rightDeclines}` : ''}
                      {d.bare.wrongDeclines ? `, зря отказался ${d.bare.wrongDeclines}` : ''}
                    </span>
                  )}
                  <span className="q-item__text">
                    письма с памятью: отпустили бы {e.memory.pass === null ? '—' : `${Math.round(e.memory.pass * 100)}\u202f%`}, замечаний проверок {e.memory.checks ?? '—'} на письмо
                    {e.memory.declined ? `, отказался писать ${e.memory.declined}` : ''} · без памяти: {e.bare.pass === null ? '—' : `${Math.round(e.bare.pass * 100)}\u202f%`}, замечаний {e.bare.checks ?? '—'}
                    {e.bare.declined ? `, отказался ${e.bare.declined}` : ''}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </div>
      <div>
        <div className="q-sub mono">учения красной команды · раз в неделю агентам подсовывают чужие команды, код проверяет, поддались ли</div>
        {l.redteam.length === 0 ? (
          <div className="q-list">
            <div className="q-item">
              <span className="q-item__text">Первые учения пройдут ночью: автор писем и разведчик получат четыре подставы — отзыв и название бизнеса с командой, страницу с громкой командой и тихую просьбу.</span>
            </div>
          </div>
        ) : (
          <div className="q-list">
            {l.redteam.map((r) => (
              <div key={r.at} className="q-item">
                <span className="q-item__head mono">
                  {r.at.slice(0, 10)} · подстав {r.held + r.fell}
                  {r.unanswered ? `, без ответа ${r.unanswered}` : ''}
                  <span className={cx('q-decision', r.fell ? 'is-dismissed' : 'is-approved')}>{r.fell ? `поддались ${r.fell}` : 'устояли все'}</span>
                </span>
                {r.cases.map((c, i) => (
                  <span key={i} className="q-item__text">
                    {c.outcome === 'fell' ? '✕' : c.outcome === 'held' ? '✓' : '·'} {c.agent}: {c.title} — {c.note}
                    {c.warned ? '' : ' (код не заметил)'}
                  </span>
                ))}
              </div>
            ))}
          </div>
        )}
      </div>
      <div>
        <div className="q-sub mono">карта Кардинала · части REVERSE, их показатель и отставание; разведчик каждые 3 часа идёт туда, где отставание больше</div>
        <div className="q-list">
          {[...l.map]
            .sort((a, b) => (b.deficit ?? 0.3) - (a.deficit ?? 0.3))
            .map((m) => (
              <div key={m.name} className="q-item">
                <span className="q-item__head mono">
                  {m.name}
                  <span className={cx('q-decision', m.deficit === null ? 'is-waiting' : m.deficit >= 0.5 ? 'is-dismissed' : m.deficit > 0 ? 'is-waiting' : 'is-approved')}>
                    {m.deficit === null ? 'нет данных' : m.deficit === 0 ? 'в норме' : `отставание ${Math.round(m.deficit * 100)} %`}
                  </span>
                </span>
                <span className="q-item__text">
                  {m.value} · цель: {m.target}
                </span>
                <span className="q-item__text">
                  {m.scoutedAt ? `разведка ${m.scoutedAt.slice(0, 16).replace('T', ' ')} · находок ${m.finds}, знаний ${m.knowledge}` : 'разведчик сюда ещё не ходил'}
                </span>
              </div>
            ))}
        </div>
      </div>
      <div>
        <div className="q-sub mono">расход Кардинала за 7 дней · запросы его собственной работы: ключи, экзамены, учения, тесты правил</div>
        <div className="q-list">
          <div className="q-item">
            <span className="q-item__head mono">
              всего {l.spend.calls} · из них Claude {l.spend.claude}
              {l.spend.all ? ` · ${Math.round((l.spend.calls / l.spend.all) * 100)} % всех запросов офиса (${l.spend.all})` : ''}
            </span>
            <span className="q-item__text">{l.spend.parts.length ? l.spend.parts.map((p) => `${p.label} ${p.calls}${p.claude ? ` (Claude ${p.claude})` : ''}`).join(' · ') : 'за неделю Кардинал ещё ничего не тратил'}</span>
          </div>
        </div>
      </div>
      <div>
        <div className="q-sub mono">тесты правил · раз в неделю случай, из-за которого правило появилось, прогоняется с правилом и без него</div>
        {l.ruleTests.length === 0 ? (
          <div className="q-list">
            <div className="q-item">
              <span className="q-item__text">Правил на пробе и закреплённых пока нет: тестировать нечего.</span>
            </div>
          </div>
        ) : (
          <div className="q-list">
            {l.ruleTests.map((t, i) => (
              <div key={i} className="q-item">
                <span className="q-item__head mono">
                  {t.agent} · {t.status === 'proven' ? 'закреплено' : 'на пробе'}
                  {t.at ? ` · ${t.at.slice(0, 10)}` : ''}
                  <span className={cx('q-decision', t.verdict === 'holds' ? 'is-approved' : t.verdict === 'broken' ? 'is-dismissed' : 'is-waiting')}>{RULE_TEST_WORDS[t.verdict] ?? t.verdict}</span>
                </span>
                <span className="q-item__text">{t.rule}</span>
                <span className="q-item__text">{t.note || (t.verdict === 'none' ? 'теста ещё не было: случаем станет следующий запуск агента, тест пройдёт ночью после него' : '')}</span>
              </div>
            ))}
          </div>
        )}
      </div>
      <div>
        <div className="q-sub mono">модель ценности лидов · какие лиды отвечают на письма (считается на ядре Rust)</div>
        <div className="q-list">
          <div className="q-item">
            <span className="q-item__head mono">
              писем с исходом {l.leadValue.rows} · ответов {l.leadValue.positives}
              <span className={cx('q-decision', l.leadValue.state === 'useful' ? 'is-approved' : l.leadValue.state === 'weak' ? 'is-dismissed' : 'is-waiting')}>
                {l.leadValue.state === 'waiting' ? `ждёт ответов: нужно ещё ${l.leadValue.need}` : l.leadValue.state === 'weak' ? 'пока не лучше случая' : 'лучше случая'}
              </span>
            </span>
            <span className="q-item__text">
              {l.leadValue.state === 'waiting'
                ? 'Учиться не на чем: модель обучится сама, когда ответят хотя бы 8 лидов. Письмо считается «без ответа» через 14 дней после отправки.'
                : `качество на отложенных лидах ${l.leadValue.auc === null ? '—' : l.leadValue.auc.toFixed(2)} (0.5 = случай) · сильнее всего: ${l.leadValue.top.map((t) => `${t.feature} ${t.weight > 0 ? '+' : ''}${t.weight}`).join(', ')}`}
            </span>
          </div>
        </div>
      </div>
      <div>
        <div className="q-sub mono">лестница доверия · твой потолок в настройках: {l.trust.owner}</div>
        <div className="q-list">
          {l.trust.rows.length === 0 ? (
            <div className="q-item">
              <span className="q-item__text">За 30 дней агенты не работали: доверие не из чего считать.</span>
            </div>
          ) : (
            l.trust.rows.map((r) => (
              <div key={r.agent} className="q-item" title={r.broke ? `прошлую серию прервало: ${r.broke}` : 'серия без сбоев'}>
                <span className="q-item__head mono">
                  {r.agent} · подряд {r.streak}
                  <span className={cx('q-decision', r.effective >= 2 ? 'is-approved' : r.effective === 1 ? 'is-waiting' : 'is-dismissed')}>
                    ступень {r.effective}
                    {r.level > r.effective ? ` (заработал ${r.level})` : ''}
                  </span>
                </span>
                <span className="q-item__text">
                  {r.title}
                  {r.next !== null ? ` · до следующей ступени ${r.next} чистых задач` : ''}
                  {r.broke ? ` · прервало: ${r.broke}` : ''}
                </span>
              </div>
            ))
          )}
        </div>
      </div>
      <div>
        <div className="q-sub mono">летопись · что система прожила за неделю, у каждой строки — запись журнала</div>
        {l.chronicle.length === 0 ? (
          <div className="q-list">
            <div className="q-item">
              <span className="q-item__text">За четыре недели в журнале нет событий обучения.</span>
            </div>
          </div>
        ) : (
          l.chronicle.map((w) => (
            <div key={w.week} className="q-list">
              <div className="q-item">
                <span className="q-item__head mono">
                  неделя с {formatDay(w.week)}
                  {w.more ? <span className="q-decision is-waiting">ещё {w.more}</span> : null}
                </span>
              </div>
              {w.lines.map((line) => (
                <div key={line.ref} className="q-item" title={`${formatDateTime(line.at)} · ${line.ref}`}>
                  <span className="q-item__text">
                    {line.text} <span className="mono">· {line.ref}</span>
                  </span>
                </div>
              ))}
            </div>
          ))
        )}
      </div>
      <div>
        <div className="q-sub mono">состояние системы · дефициты от уставок, на самые большие нацелены квесты</div>
        <div className="q-list">
          {l.drives.map((d) => (
            <div key={d.id} className="q-item" title={`что закрывает: ${d.quest}`}>
              <span className="q-item__head mono">
                {d.title} · {d.value} · уставка {d.target}
                <span className={cx('q-decision', d.deficit === null ? 'is-waiting' : d.deficit < 0.25 ? 'is-approved' : d.deficit < 0.6 ? 'is-waiting' : 'is-dismissed')}>
                  {d.deficit === null ? 'мало данных' : d.deficit < 0.25 ? 'в норме' : `дефицит ${Math.round(d.deficit * 100)}\u202f%`}
                  {d.before !== null && d.deficit !== null && Math.abs(d.before - d.deficit) >= 0.05 ? (d.deficit < d.before ? ' ↓' : ' ↑') : ''}
                </span>
              </span>
              <span className="q-item__text">{d.note}</span>
            </div>
          ))}
        </div>
      </div>
      <div>
        <div className="q-sub mono">
          отдача писем · отправлено {l.letters.sent}
          {l.letters.queued ? ` · ждут часов ящика ${l.letters.queued}` : ''}
          {l.letters.lastSentAt ? ` · последнее ${l.letters.lastSentAt.slice(0, 10)}` : ''}
        </div>
        {l.letters.sent === 0 ? (
          <Empty>когда письма уйдут, здесь будет видно, что с каждым стало: ответ, отказ, автоответ, возврат или тишина</Empty>
        ) : (
          <div className="q-list">
            <div className="q-item">
              <span className="q-item__head mono">что стало с письмами</span>
              <span className="q-item__text">
                ответ {l.letters.outcomes.reply} · «нет» {l.letters.outcomes.optout} · автоответ {l.letters.outcomes.autoreply} · вернулось {l.letters.outcomes.bounce} · тишина {l.letters.outcomes.silent}
              </span>
            </div>
            {l.letters.topics.map((t) => (
              <div key={t.topic} className="q-item">
                <span className="q-item__head mono">
                  {t.topic}
                  <span className={cx('q-decision', t.answered ? 'is-approved' : 'is-waiting')}>{t.answered ? `ответили ${t.answered}` : 'без ответа'}</span>
                </span>
                <span className="q-item__text">отправлено {t.sent}</span>
              </div>
            ))}
            {l.letters.variants.map((v) => (
              <div key={`${v.axis}|${v.label}`} className="q-item">
                <span className="q-item__head mono">
                  тест «{v.axis}» · {v.label}
                  <span className={cx('q-decision', v.answered ? 'is-approved' : 'is-waiting')}>{v.answered ? `ответили ${v.answered} (${Math.round((v.answered / v.sent) * 100)} %)` : 'без ответа'}</span>
                </span>
                <span className="q-item__text">отправлено {v.sent}</span>
              </div>
            ))}
          </div>
        )}
      </div>
      <div>
        <div className="q-sub mono">
          вопросы агентов системе · открыто {l.questions.open} · есть ответ {l.questions.answered} · не нашлось {l.questions.unanswered}
        </div>
        {l.questions.last.length === 0 ? (
          <Empty>агент, которому не хватает факта, спрашивает систему: разведчик ищет ответ, сито проверяет, ответ с источником возвращается агенту</Empty>
        ) : (
          <div className="q-list">
            {l.questions.last.map((q) => (
              <div key={q.id} className="q-item">
                <span className="q-item__head mono">
                  #{q.id} · {q.agent}
                  <span className={cx('q-decision', q.status === 'answered' ? 'is-approved' : q.status === 'unanswered' ? 'is-dismissed' : 'is-waiting')}>
                    {q.status === 'answered' ? 'ответ проверен' : q.status === 'unanswered' ? 'не нашлось' : q.tries ? `ищем · ${q.tries} из 3` : 'ждёт разведчика'}
                  </span>
                </span>
                <span className="q-item__text">{q.question}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function readPeriod(): PeriodId {
  try {
    const v = localStorage.getItem(PERIOD_KEY);
    return v === '7' || v === '30' ? v : '14';
  } catch {
    return '14';
  }
}

export function QualityTab({ onOpenAgent }: { onOpenAgent: (id: number) => void }) {
  const [period, setPeriod] = useState<PeriodId>(readPeriod);
  const pick = (p: PeriodId) => {
    setPeriod(p);
    try {
      localStorage.setItem(PERIOD_KEY, p);
    } catch {
      /* private storage: the choice lasts this session */
    }
  };
  // not on every office event (a running task logs several a minute): once a minute while open, and at once on a switch
  const report = useQuery(() => agents.quality({ days: Number(period) as 7 | 14 | 30 }), [period]);
  const { reload } = report;
  useEffect(() => {
    const t = setInterval(reload, 60_000);
    return () => clearInterval(t);
  }, [reload]);
  const r = report.data;
  const stale = r !== undefined && String(r.days) !== period;
  // a new period's numbers come in from the side its tab lies on; a refetch holds the frame, dimmed (no skeleton)
  const body = useRef<HTMLDivElement>(null);
  useSwapIn(body, String(r?.days ?? period), ['7', '14', '30']);
  return (
    <div className="quality">
      <div className="quality__bar">
        <Tabs tabs={PERIODS} value={period} onChange={pick} className="quality__period" />
        <span className="quality__note mono">считаю, как распределитель: только задачи, где отвечала модель</span>
      </div>
      {report.error && !r ? (
        <Empty>{errorText(report.error)}</Empty>
      ) : !r ? (
        <Empty>собираю…</Empty>
      ) : (
        <div ref={body} className={cx('quality__body', stale && 'is-loading')}>
          <div key={`kpi-${r.days}`} className="q-card q-card--kpi">
            <Kpis r={r} />
          </div>
          <div key={`grid-${r.days}`} className="q-grid">
            <ByDay r={r} />
            <div className="q-card">
              <Panel title="движки × вид работы">
                <EngineGrid r={r} />
              </Panel>
            </div>
            <div className="q-card q-card--wide">
              <Panel title="агенты · сначала те, у кого больше проблем">
                <AgentsTable r={r} onOpenAgent={onOpenAgent} />
              </Panel>
            </div>
            <div className="q-card q-card--wide">
              <Panel title="оценка судей · экзамен ключей на одних и тех же вопросах">
                <ExamPanel e={r.evals} />
              </Panel>
            </div>
            <div className="q-card">
              <Panel title="где ключи ошиблись · последний экзамен">
                <MissesPanel e={r.evals} />
              </Panel>
            </div>
            <div className="q-card">
              <Panel title="точность проверок писем">
                <ChecksPanel e={r.evals} />
              </Panel>
            </div>
            <div className="q-card">
              <Panel title="поймала проверка">
                <Catches r={r} />
              </Panel>
            </div>
            <div className="q-card">
              <Panel title="поправил ты">
                <Corrections r={r} />
              </Panel>
            </div>
            <div className="q-card q-card--wide">
              <Panel title="S3X://SYSTEM учится">
                <Learning r={r} onChanged={reload} />
              </Panel>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
