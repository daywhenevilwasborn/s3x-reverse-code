import { Empty } from '@renderer/components/ui';
import { uiLocale } from '@renderer/i18n/language';
import { ru } from '@renderer/i18n/ru';
import { api } from '@renderer/lib/api';
import { cx } from '@renderer/lib/cx';
import { errorText } from '@renderer/lib/errors';
import { useQuery } from '@renderer/lib/use-query';
import { useState } from 'react';
import { pulseContract } from './contract';
import type { CryptoBoard } from './crypto';
import { priceText } from './price';

const pulse = api(pulseContract);
const t = ru.pulse.crypto;

const num = (n: number | null | undefined, d = 1) => (n === null || n === undefined ? '—' : n.toLocaleString(uiLocale(), { maximumFractionDigits: d }));
const pct = (n: number | null | undefined) => (n === null || n === undefined ? '—' : `${n > 0 ? '+' : n < 0 ? '−' : ''}${num(Math.abs(n), 2)}%`);
const tone = (n: number | null | undefined) => (n === null || n === undefined ? '' : n > 0 ? 'pulse__up' : n < 0 ? 'pulse__down' : '');
const stat = (n: number | null, mean: number | null, z: number | null) => (n ? `${n} · ${pct(mean)} · ${num(z, 2)}` : '—');
const when = (ms: number | null) => (ms === null ? '—' : new Date(ms).toLocaleString(uiLocale(), { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }));

/**
 * Who moves together (after the constellation of companies on the fund's site): the coins on a ring, a
 * strand between two that moved together over the last 30 days, the thicker the closer. Trades on strands this thick
 * are nearly one bet. Hover a coin to see only its strands.
 */
function Constellation({ pairs, links, funding }: { pairs: CryptoBoard['pairs']; links: CryptoBoard['links']; funding: CryptoBoard['funding'] }) {
  const [hot, setHot] = useState<string | null>(null);
  const names = pairs.filter((p) => p.candles > 0).map((p) => p.pair);
  if (names.length < 3) return null;
  const W = 520,
    R = 200,
    ox = W / 2,
    oy = W / 2;
  const turn = (k: number) => (k / names.length) * Math.PI * 2 - Math.PI / 2;
  const at = (k: number) => ({ x: ox + R * Math.cos(turn(k)), y: oy + R * Math.sin(turn(k)) });
  // room for the names outside the ring (with 40 coins they ran over each other and off the picture)
  const PAD = 80;
  const pos = new Map(names.map((n, k) => [n, at(k)]));
  return (
    <svg className="pulse-crypto__stars" viewBox={`${-PAD} ${-PAD} ${W + PAD * 2} ${W + PAD * 2}`} role="img" aria-label={t.linksTitle}>
      {links.map((l) => {
        const a = pos.get(l.a),
          b = pos.get(l.b);
        if (!a || !b) return null;
        const on = !hot || hot === l.a || hot === l.b;
        const k = Math.max(0, Math.min(1, (l.r - 0.5) / 0.45));
        return <path key={`${l.a}-${l.b}`} d={`M${a.x},${a.y} Q${ox},${oy} ${b.x},${b.y}`} style={{ strokeWidth: 0.4 + k * 2.6, opacity: on ? 0.12 + k * 0.75 : 0.03 }} />;
      })}
      {names.map((n, k) => {
        const p = pos.get(n)!;
        // the name stands along the ray from the centre, turned over on the left half so that it reads left to right
        const left = p.x < ox - 0.01;
        const deg = (turn(k) * 180) / Math.PI + (left ? 180 : 0);
        const f = funding[n];
        return (
          <g key={n} onMouseEnter={() => setHot(n)} onMouseLeave={() => setHot(null)} className={cx(hot === n && 'is-hot')}>
            <circle cx={p.x} cy={p.y} r={hot === n ? 7 : 5} />
            <text x={p.x + (left ? -12 : 12)} y={p.y + 4} textAnchor={left ? 'end' : 'start'} transform={`rotate(${deg.toFixed(2)} ${p.x.toFixed(2)} ${p.y.toFixed(2)})`}>
              {n.replace('USDT', '')}
              {f !== null && f !== undefined ? ` ${f > 0 ? '+' : ''}${f.toFixed(3)}%` : ''}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

/** «Крипта»: the lab of the big coins — what it learned on, what it tries, what trades forward. */
export function CryptoView() {
  const q = useQuery(() => pulse.crypto(), [], ['pulse']);
  const b = q.data;
  if (!b) return <Empty>{q.error ? errorText(q.error) : ru.common.loading}</Empty>;
  const filled = b.pairs.filter((p) => p.candles > 0).length;
  return (
    <div className="pulse-crypto">
      <p className="pulse__about">{t.about}</p>
      <div className="pulse-world__ticks pulse-crypto__ticks">
        <div>
          <span>{t.tried}</span>
          <b>{num(b.tried, 0)}</b>
        </div>
        <div>
          <span>{t.shadow}</span>
          <b>{num(b.counts.shadow, 0)}</b>
          <em>{t.open(b.open)}</em>
        </div>
        <div>
          <span>{t.admitted}</span>
          <b>{num(b.counts.admitted, 0)}</b>
        </div>
        <div>
          <span>{t.dropped}</span>
          <b>{num(b.counts.dropped, 0)}</b>
        </div>
        <div>
          <span>{t.bar}</span>
          <b>{num(b.bar, 2)}</b>
          <em>{t.barNote}</em>
        </div>
        <div>
          <span>{t.history}</span>
          <b className="pulse-world__small">{filled ? t.historyOf(filled, b.pairs.find((p) => p.from)?.from ?? null) : t.filling}</b>
        </div>
      </div>

      <h4 className="pulse__h">{t.pairsTitle}</h4>
      <div className="pulse-crypto__pairs">
        {b.pairs.map((p) => (
          <div key={p.pair}>
            <span>{p.pair.replace('USDT', '')}</span>
            <b className="mono">{p.last === null ? '—' : `$${priceText(p.last)}`}</b>
            <em className={cx('mono', tone(p.change24))}>{pct(p.change24)}</em>
          </div>
        ))}
      </div>

      <h4 className="pulse__h">{t.linksTitle}</h4>
      <Constellation pairs={b.pairs} links={b.links} funding={b.funding} />
      <p className="pulse__dim">{t.linksNote}</p>

      <h4 className="pulse__h">{t.strategiesTitle}</h4>
      {!b.strategies.length ? (
        <Empty>{filled < b.pairs.length - 2 ? t.waitHistory : t.none}</Empty>
      ) : (
        <div className="pulse-crypto__table" role="table">
          <div role="row" className="pulse-crypto__head">
            <span role="columnheader">{t.col.name}</span>
            <span role="columnheader">{t.col.is}</span>
            <span role="columnheader">{t.col.oos}</span>
            <span role="columnheader">{t.col.fwd}</span>
          </div>
          {b.strategies.map((s) => (
            <div key={s.id} role="row" title={s.why || undefined}>
              <span role="cell">
                <i className={cx('pulse-crypto__badge', `is-${s.status}`)}>{t.status[s.status as keyof typeof t.status] ?? s.status}</i> {s.name}
              </span>
              <span role="cell" className={cx('mono', tone(s.isMean))}>{stat(s.isN, s.isMean, s.isZ)}</span>
              <span role="cell" className={cx('mono', tone(s.oosMean))}>
                {stat(s.oosN, s.oosMean, s.oosZ)}
                {s.oosTwin !== null ? <small className="pulse__dim pulse-crypto__twin">{t.market} {pct(s.oosTwin)}</small> : null}
              </span>
              <span role="cell" className={cx('mono', tone(s.fwdMean))}>
                {stat(s.fwdN, s.fwdMean, s.fwdZ)}
                {s.fwdTwin !== null && s.fwdN ? <small className="pulse__dim pulse-crypto__twin">{t.market} {pct(s.fwdTwin)}</small> : null}
              </span>
            </div>
          ))}
        </div>
      )}
      <p className="pulse__dim">{t.colNote}</p>

      <h4 className="pulse__h">{t.tradesTitle}</h4>
      {!b.trades.length ? (
        <Empty>{t.noTrades}</Empty>
      ) : (
        <div className="pulse-world__list">
          {b.trades.map((x) => (
            <div key={`${x.strategy}-${x.pair}-${x.entryT}`} title={x.name}>
              <span>
                {x.pair.replace('USDT', '')} · {x.side === 'long' ? t.long : t.short} · {when(x.entryT)} → {x.exitT ? when(x.exitT) : t.stillOpen}
              </span>
              <b className={cx('mono', tone(x.ret))}>{x.ret === null ? '…' : pct(x.ret)}</b>
              <em className="pulse__dim">{x.reason ?? ''}</em>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
