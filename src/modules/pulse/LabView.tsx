import { useDeferredValue, useState } from 'react';
import { Badge, Empty } from '@renderer/components/ui';
import { uiLocale } from '@renderer/i18n/language';
import { ru } from '@renderer/i18n/ru';
import { api } from '@renderer/lib/api';
import { cx } from '@renderer/lib/cx';
import { errorText } from '@renderer/lib/errors';
import { formatDateTime, formatTime } from '@renderer/lib/format';
import { useQuery } from '@renderer/lib/use-query';
import { pulseContract } from './contract';
import type { LabBoard, LabStatus, LabStrategyRow } from './lab';
import type { Family } from './lab-genome';

const pulse = api(pulseContract);
const t = ru.pulse.lab;

type StatusPick = LabStatus | 'all' | 'live';
const STATUSES: StatusPick[] = ['live', 'admitted', 'shadow', 'tried', 'dropped', 'all'];
const FAMILIES: (Family | 'all')[] = ['all', 'momentum', 'dip', 'mcap', 'checked', 'early', 'wave', 'seed'];

const pct = (n: number | null | undefined): string => (n === null || n === undefined ? '—' : `${n > 0 ? '+' : ''}${n}%`);
const tone = (n: number | null | undefined) => (n === null || n === undefined ? '' : n > 0 ? 'pulse__up' : n < 0 ? 'pulse__down' : '');
const badgeTone = (s: LabStatus) => (s === 'admitted' ? 'ok' : s === 'shadow' ? 'accent' : s === 'dropped' ? 'warn' : 'default');

/** How far a strategy is on the way to the demo account: trades forward and strength against the luck bar. */
function Road({ r, b }: { r: LabStrategyRow; b: LabBoard }) {
  if (r.status === 'admitted') return <span className="pulse__up">{t.onDemo}</span>;
  if (r.status !== 'shadow') return <span className="pulse__dim">{r.score !== null && r.score > -99 ? t.score(r.score) : '—'}</span>;
  const n = Math.min(1, r.fwdN / b.minFwd);
  const z = Math.max(0, Math.min(1, (r.fwdZ ?? 0) / b.bar));
  return (
    <div className="pulse-lab__road" title={t.roadTitle}>
      <span>
        <i style={{ width: `${n * 100}%` }} />
      </span>
      <em>{t.trades(r.fwdN, b.minFwd)}</em>
      <span>
        <i className={cx((r.fwdMean ?? 0) <= 0 && 'is-neg')} style={{ width: `${z * 100}%` }} />
      </span>
      <em>{t.strength(r.fwdZ, b.bar)}</em>
    </div>
  );
}

/** The curve to watch: how many strategies are in plus forward, and the best of them. */
function Curve({ runs }: { runs: LabBoard['runs'] }) {
  if (runs.length < 2) return <p className="pulse__dim">{t.curveEmpty}</p>;
  const W = 600;
  const H = 70;
  const maxPos = Math.max(1, ...runs.map((r) => r.positiveFwd));
  const maxTrades = Math.max(1, ...runs.map((r) => r.fwdTrades));
  const x = (i: number) => (i / (runs.length - 1)) * W;
  const line = (f: (r: LabBoard['runs'][number]) => number, max: number) => runs.map((r, i) => `${x(i).toFixed(1)},${(H - 4 - (f(r) / max) * (H - 10)).toFixed(1)}`).join(' ');
  const last = runs[runs.length - 1]!;
  return (
    <div className="pulse-lab__curve">
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden>
        <polyline className="pulse-lab__curve-trades" points={line((r) => r.fwdTrades, maxTrades)} />
        <polyline className="pulse-lab__curve-pos" points={line((r) => r.positiveFwd, maxPos)} />
      </svg>
      <div className="pulse-lab__curve-legend">
        <span>
          <i className="pos" /> {t.curvePos(last.positiveFwd)}
        </span>
        <span>
          <i className="trades" /> {t.curveTrades(last.fwdTrades)}
        </span>
        <span>{t.curveBest(last.bestFwd)}</span>
        <span className="pulse__dim">
          {formatDateTime(runs[0]!.at)} → {formatTime(last.at)}
        </span>
      </div>
    </div>
  );
}

/** The lab tab: the endless search, its learning trades, and the ladder to the demo account — with search over everything tried. */
export function LabView({ onOpenToken }: { onOpenToken: (id: number) => void }) {
  const [q, setQ] = useState('');
  const [status, setStatus] = useState<StatusPick>('live');
  const [family, setFamily] = useState<Family | 'all'>('all');
  const dq = useDeferredValue(q);
  const board = useQuery(() => pulse.lab({ q: dq, status, family }), [dq, status, family], ['pulse']);
  const b = board.data;
  return (
    <div className="pulse-lab">
      <p className="pulse__about">{t.about}</p>

      <div className="pulse-lab__ladder">
        <div>
          <b>{b ? b.tried.toLocaleString(uiLocale()) : '—'}</b>
          <span>{t.step.tried}</span>
          <em>{b ? t.perHour(b.triedHour) : ''}</em>
        </div>
        <div>
          <b>{b ? b.counts.shadow : '—'}</b>
          <span>{t.step.shadow}</span>
          <em>{b ? t.learning(b.openTrades, b.tradesToday) : ''}</em>
        </div>
        <div className={cx(b && b.counts.admitted > 0 && 'is-on')}>
          <b>{b ? b.counts.admitted : '—'}</b>
          <span>{t.step.admitted}</span>
          <em>{b ? t.rule(b.minFwd, b.bar) : ''}</em>
        </div>
      </div>

      {b && <Curve runs={b.runs} />}

      <details className="pulse-lab__guide">
        <summary>{t.guideTitle}</summary>
        {t.guide.map(([h, p]) => (
          <p key={h}>
            <b>{h}</b> {p}
          </p>
        ))}
      </details>

      <div className="pulse-lab__filters">
        <input className="pulse-lab__search" type="search" value={q} placeholder={t.searchPlaceholder} onChange={(e) => setQ(e.target.value)} aria-label={t.searchPlaceholder} />
        <div className="segmented" role="tablist">
          {STATUSES.map((s) => (
            <button key={s} type="button" role="tab" aria-selected={status === s} className={cx('segmented__item', status === s && 'is-on')} onClick={() => setStatus(s)}>
              {t.status[s]}
              {b && s !== 'all' && s !== 'live' ? <span className="pulse__dim"> {b.counts[s]}</span> : null}
            </button>
          ))}
        </div>
        <select className="pulse-lab__family" value={family} onChange={(e) => setFamily(e.target.value as Family | 'all')} aria-label={t.familyLabel}>
          {FAMILIES.map((f) => (
            <option key={f} value={f}>
              {t.family[f]}
            </option>
          ))}
        </select>
      </div>

      {!b ? (
        <Empty>{board.error ? errorText(board.error) : ru.common.loading}</Empty>
      ) : !b.rows.length ? (
        <Empty>{b.tried ? t.nothingFound : t.empty}</Empty>
      ) : (
        <div className="pulse-paper__wrap">
          <table className="pulse-paper__table pulse-lab__table">
            <thead>
              <tr>
                {t.cols.map((c) => (
                  <th key={c}>{c}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {b.rows.map((r) => (
                <tr key={r.id} className={cx(r.status === 'dropped' && 'pulse-lab__dropped')}>
                  <td>
                    <b>{r.name}</b> <Badge tone={badgeTone(r.status)}>{t.one[r.status]}</Badge>
                    <div className="pulse__dim">{r.about}</div>
                    {r.statusWhy && <div className="pulse__dim pulse-lab__why">{r.statusWhy}</div>}
                  </td>
                  <td className="mono">
                    <span className={tone(r.trainMean)}>{pct(r.trainMean)}</span>
                    <div className="pulse__dim">{t.ofTrades(r.trainN)}</div>
                  </td>
                  <td className="mono">
                    <span className={tone(r.validMean)}>{pct(r.validMean)}</span>
                    <div className="pulse__dim">{t.ofTrades(r.validN)}</div>
                  </td>
                  <td className="mono">
                    <span className={tone(r.fwdMean)}>{pct(r.fwdMean)}</span>
                    <div className="pulse__dim">
                      {t.ofTrades(r.fwdN)}
                      {r.open ? ` · ${t.open(r.open)}` : ''}
                    </div>
                  </td>
                  <td className="mono">
                    {r.demoN ? <span className={tone(r.demoSol)}>{r.demoSol > 0 ? '+' : ''}{r.demoSol.toFixed(3)}</span> : <span className="pulse__dim">—</span>}
                    <div className="pulse__dim">{r.demoN ? t.ofTrades(r.demoN) : r.status === 'admitted' ? t.demoWaiting : ''}</div>
                  </td>
                  <td>
                    <Road r={r} b={b} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="pulse__dim">{t.colsHint}</p>

      <h4 className="pulse__h">{t.tradesTitle}</h4>
      {!b?.trades.length ? (
        <Empty>{t.noTrades}</Empty>
      ) : (
        <div className="pulse-lab__feed">
          {b.trades.map((x) => (
            <button key={x.id} type="button" className="pulse-lab__trade" onClick={() => onOpenToken(x.tokenId)} title={x.name}>
              <span className="mono pulse__dim">{formatTime(x.closedAt ?? x.openedAt)}</span>
              <b>{x.symbol || `#${x.tokenId}`}</b>
              <span className="pulse-lab__trade-name">{x.name}</span>
              {x.status === 'open' ? (
                <span className={cx('mono', tone(x.lastPct))}>
                  {t.openNow(pct(x.lastPct), pct(x.bestPct))}
                </span>
              ) : (
                <span className={cx('mono', tone(x.pnlPct))}>
                  {pct(x.pnlPct)} <span className="pulse__dim">{x.exitReason}</span>
                </span>
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
