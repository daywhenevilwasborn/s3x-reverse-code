import { useEffect, useState } from 'react';
import { Drawer, Empty } from '@renderer/components/ui';
import { uiLocale } from '@renderer/i18n/language';
import { ru } from '@renderer/i18n/ru';
import { api } from '@renderer/lib/api';
import { errorText } from '@renderer/lib/errors';
import { formatDateTime } from '@renderer/lib/format';
import { useChanged } from '@renderer/lib/use-changed';
import { useQuery } from '@renderer/lib/use-query';
import { pulseContract } from './contract';
import type { TradeReplay } from './depth';
import { priceText as price } from './price';

const pulse = api(pulseContract);
const t = ru.pulse.replayTrade;
const HOUR = 3_600_000;
const pct = (n: number | null): string => (n === null ? '—' : `${n > 0 ? '+' : n < 0 ? '−' : ''}${Math.abs(n).toLocaleString(uiLocale(), { maximumFractionDigits: 2 })}%`);
const iso = (ms: number): string => new Date(ms).toISOString();
const tone = (n: number | null): string => (n === null || n === 0 ? '' : n > 0 ? 'pulse__up' : 'pulse__down');

const W = 720,
  H = 300,
  RIGHT = 92;

function Chart({ r, upto }: { r: TradeReplay; upto: number }) {
  const all = r.bars;
  const marks = [r.entry, r.stop, ...(r.target === null ? [] : [r.target]), ...(r.exit === null ? [] : [r.exit])];
  const lo = Math.min(...marks, ...all.map((b) => b.l)),
    hi = Math.max(...marks, ...all.map((b) => b.h));
  const y = (p: number): number => 10 + ((hi - p) / Math.max(1e-12, hi - lo)) * (H - 20);
  const step = (W - RIGHT) / all.length;
  const xOf = (ms: number): number => Math.max(0, Math.min(W - RIGHT, ((ms - all[0]!.t) / HOUR) * step));
  const end = r.closedAt ?? all[all.length - 1]!.t + HOUR;
  const seen = all[upto]!.t + HOUR;
  const lines: { p: number; cls: string; label: string }[] = [
    { p: r.entry, cls: 'is-entry', label: t.entry },
    { p: r.stop, cls: 'is-stop', label: t.stop },
    ...(r.target === null ? [] : [{ p: r.target, cls: 'is-target', label: t.target }]),
  ];
  return (
    <svg className="pulse-trade__chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={t.chart}>
      {seen > r.openedAt && <rect className="pulse-trade__held" x={xOf(r.openedAt)} y={0} width={Math.max(0, xOf(Math.min(end, seen)) - xOf(r.openedAt))} height={H} />}
      {lines.map((l) => (
        <g key={l.cls} className={`pulse-trade__line ${l.cls}`}>
          <line x1={xOf(r.openedAt)} x2={W - RIGHT} y1={y(l.p)} y2={y(l.p)} />
          <text x={W - RIGHT + 6} y={y(l.p) + 4}>
            {l.label}
          </text>
        </g>
      ))}
      {all.slice(0, upto + 1).map((b, i) => {
        const x = (i + 0.5) * step;
        return (
          <g key={b.t} className={b.c >= b.o ? 'is-up' : 'is-down'}>
            <line x1={x} x2={x} y1={y(b.h)} y2={y(b.l)} />
            <rect x={x - step * 0.34} width={step * 0.68} y={y(Math.max(b.o, b.c))} height={Math.max(1, Math.abs(y(b.o) - y(b.c)))} />
          </g>
        );
      })}
      {seen > r.openedAt && <circle className="pulse-trade__dot" cx={xOf(r.openedAt)} cy={y(r.entry)} r={4.5} />}
      {r.exit !== null && r.closedAt !== null && seen >= r.closedAt && <circle className="pulse-trade__dot is-exit" cx={xOf(r.closedAt)} cy={y(r.exit)} r={4.5} />}
    </svg>
  );
}

/** One demo trade on its hourly candles, with the rewind: what the price did before, during and after it. */
export function TradeDrawer({ id, onClose }: { id: number | null; onClose: () => void }) {
  const q = useQuery(() => (id === null ? Promise.resolve(null) : pulse.cryptoTrade({ id })), [id]);
  const r = q.data && q.data.id === id ? q.data : null;
  const [upto, setUpto] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  if (useChanged(id)) {
    setUpto(null);
    setPlaying(false);
  }
  const last = (r?.bars.length ?? 0) - 1;
  const at = upto === null ? last : Math.min(upto, last);
  useEffect(() => {
    if (!playing) return;
    const timer = window.setInterval(
      () =>
        setUpto((u) => {
          if (u === null || u >= last - 1) {
            setPlaying(false);
            return null;
          }
          return u + 1;
        }),
      90,
    );
    return () => window.clearInterval(timer);
  }, [playing, last]);
  const bar = r?.bars[at];
  const dir = r?.side === 'short' ? -1 : 1;
  const opened = !!r && !!bar && bar.t + HOUR > r.openedAt;
  const over = !!r && r.closedAt !== null && !!bar && bar.t + HOUR >= r.closedAt;
  // the move of the price itself, before fees: at the exit it is the exit's price, not the candle's
  const move = r && bar && opened ? ((over ? r.exit! : bar.c) / r.entry - 1) * 100 * dir : null;
  return (
    <Drawer
      open={id !== null}
      onClose={onClose}
      title={r ? `${r.pair.replace(/USDT$/, '')} · ${r.side === 'long' ? ru.pulse.cdemo.long : ru.pulse.cdemo.short}` : '…'}
      meta={r?.name}
    >
      {q.error && <Empty>{errorText(q.error)}</Empty>}
      {r && !r.bars.length && <Empty>{t.noBars}</Empty>}
      {r && bar && (
        <div className="pulse-trade">
          <Chart r={r} upto={at} />
          <div className="pulse-depth__time pulse-trade__time">
            <button
              type="button"
              className="pulse-depth__play"
              aria-label={playing ? ru.pulse.depth.pause : ru.pulse.depth.play}
              onClick={() => {
                // from a few hours before the entry: the signal is part of the story
                if (!playing && upto === null) setUpto(Math.max(0, r.bars.findIndex((b) => b.t + HOUR > r.openedAt) - 8));
                setPlaying(!playing);
              }}
            >
              {playing ? '❚❚' : '▶'}
            </button>
            <input type="range" min={0} max={Math.max(1, last)} value={at} aria-label={ru.pulse.depth.rewind} onChange={(e) => { setPlaying(false); setUpto(Number(e.target.value)); }} />
          </div>
          <p className="mono pulse-trade__now">
            <span>{formatDateTime(iso(bar.t))}</span>
            <span>{price(bar.c)}</span>
            <b className={tone(move)}>{!opened ? t.before : over ? t.closedAs(pct(move)) : pct(move)}</b>
          </p>
          <dl className="pulse-trade__facts">
            <div>
              <dt>{t.entry}</dt>
              <dd className="mono">{price(r.entry)}</dd>
            </div>
            <div>
              <dt>{t.exit}</dt>
              <dd className="mono">{price(r.exit)}</dd>
            </div>
            <div>
              <dt>{t.best}</dt>
              <dd className={`mono ${tone(r.best)}`}>{pct(r.best)}</dd>
            </div>
            <div>
              <dt>{t.worst}</dt>
              <dd className={`mono ${tone(r.worst)}`}>{pct(r.worst)}</dd>
            </div>
            <div>
              <dt>{t.result}</dt>
              <dd className={`mono ${tone(r.pnlPct)}`}>{r.pnlPct === null ? t.stillOpen : pct(r.pnlPct)}</dd>
            </div>
            <div>
              <dt>{t.how}</dt>
              <dd>{r.reason ?? '—'}</dd>
            </div>
          </dl>
          {r.pnlPct !== null && r.best !== null && r.best >= 1 && r.best - r.pnlPct >= 2 && <p className="pulse-trade__note">{t.left(pct(r.best), pct(r.pnlPct))}</p>}
          <p className="pulse__dim">{t.note}</p>
        </div>
      )}
    </Drawer>
  );
}
