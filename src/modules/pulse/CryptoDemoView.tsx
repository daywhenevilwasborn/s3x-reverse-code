import { useEffect, useState } from 'react';
import { Badge, Empty } from '@renderer/components/ui';
import { uiLocale } from '@renderer/i18n/language';
import { ru } from '@renderer/i18n/ru';
import { api } from '@renderer/lib/api';
import { formatDateTime } from '@renderer/lib/format';
import { useQuery } from '@renderer/lib/use-query';
import { pulseContract } from './contract';
import type { CryptoDemoPosition } from './crypto-demo';
import { priceText as price } from './price';
import { TradeDrawer } from './TradeReplay';

const pulse = api(pulseContract);
const t = ru.pulse.cdemo;

const num = (n: number | null | undefined, d = 2) => (n === null || n === undefined ? '—' : n.toLocaleString(uiLocale(), { maximumFractionDigits: d }));
const usd = (n: number | null | undefined) => (n === null || n === undefined ? '—' : `${n > 0 ? '+' : n < 0 ? '−' : ''}$${num(Math.abs(n), 2)}`);
const pct = (n: number | null | undefined) => (n === null || n === undefined ? '—' : `${n > 0 ? '+' : n < 0 ? '−' : ''}${num(Math.abs(n), 2)}%`);
const tone = (n: number | null | undefined) => (n === null || n === undefined ? '' : n > 0 ? 'pulse__up' : n < 0 ? 'pulse__down' : '');
const coin = (pair: string) => pair.replace(/USDT$/, '');

/** The crypto demo account: the admitted crypto strategies on perpetuals at live prices, long and short (crypto-demo.ts). */
export function CryptoDemoView() {
  const q = useQuery(() => pulse.cryptoDemo(), [], ['pulse']);
  const [trade, setTrade] = useState<number | null>(null);
  const { reload } = q;
  useEffect(() => {
    const timer = window.setInterval(reload, 20_000);
    return () => window.clearInterval(timer);
  }, [reload]);
  const b = q.data;
  if (!b) return <Empty>{ru.common.loading}</Empty>;
  const total = b.equityUsd - b.startUsd;
  return (
    <div className="pulse-paper">
      <p className="pulse__about">{t.about}</p>
      <div className="pulse__macro pulse-paper__acct">
        <span>
          {t.equity} <b>${num(b.equityUsd)}</b>
        </span>
        <span>
          {t.total} <b className={tone(total)}>{usd(total)}</b> ({pct((total / b.startUsd) * 100)})
        </span>
        <span>
          {t.openPnl} <b className={tone(b.openPnlUsd)}>{usd(b.openPnlUsd)}</b>
        </span>
        <span>
          {t.trades} <b>{b.closedN}</b>
        </span>
        <span>
          {t.winRate} <b>{b.winRate === null ? '—' : `${b.winRate}%`}</b>
        </span>
        <span>
          {t.expectancy} <b className={tone(b.expectancyUsd)}>{usd(b.expectancyUsd)}</b>
        </span>
        <span>
          {t.fees} <b>{usd(-b.feesUsd)}</b>
        </span>
        <span>
          {t.funding} <b className={tone(b.fundingUsd)}>{usd(b.fundingUsd)}</b>
        </span>
        <span>
          {t.dd} <b>{b.maxDrawdownPct}%</b>
        </span>
        {b.btcPct !== null && (
          <span title={t.btcHint}>
            {t.btc} <b>{pct(b.btcPct)}</b>
          </span>
        )}
        <span className="pulse__dim">{t.rules(b.rules.share * 100, b.rules.maxOpen, b.rules.feePct, b.rules.slipPct)}</span>
      </div>

      <Curve points={b.curve} start={b.startUsd} />

      <h4 className="pulse__h">
        {t.openTitle} <Badge>{b.open.length}</Badge>
      </h4>
      {b.oneWay && <p className="pulse__dim">{t.oneWay(b.oneWay.n, b.oneWay.of, b.oneWay.side === 'long' ? t.long : t.short)}</p>}
      {!b.open.length ? (
        <Empty>{t.waiting(b.admitted)}</Empty>
      ) : (
        <div className="pulse-paper__wrap">
          <table className="pulse-paper__table">
            <thead>
              <tr>
                {t.openCols.map((c, i) => (
                  <th key={i}>{c}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {b.open.map((p) => (
                <tr key={p.id}>
                  <td>
                    <button type="button" className="pulse-trade__open" title={t.openTrade} onClick={() => setTrade(p.id)}>
                      {coin(p.pair)} <i aria-hidden="true">▸</i>
                    </button>
                    <div className="pulse__dim">{formatDateTime(new Date(p.openedAt).toISOString())}</div>
                  </td>
                  <td>
                    <Side p={p} />
                  </td>
                  <td className="mono">
                    {price(p.entry)}
                    <div className="pulse__dim">${num(p.sizeUsd, 0)}</div>
                  </td>
                  <td className="mono">{price(p.last)}</td>
                  <td className={`mono ${tone(p.pnlUsd)}`}>
                    {usd(p.pnlUsd)}
                    <div>{pct(p.pnlPct)}</div>
                  </td>
                  <td className="mono pulse__dim">
                    {price(p.stop)} / {price(p.target)}
                  </td>
                  <td className="mono pulse__dim">{p.holdUntil ? formatDateTime(new Date(p.holdUntil).toISOString()) : '—'}</td>
                  <td className="pulse-paper__why">{p.name}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <h4 className="pulse__h">{t.closedTitle}</h4>
      {!b.closed.length ? (
        <Empty>{t.noClosed}</Empty>
      ) : (
        <div className="pulse-paper__wrap">
          <table className="pulse-paper__table">
            <thead>
              <tr>
                {t.closedCols.map((c, i) => (
                  <th key={i}>{c}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {b.closed.map((p) => (
                <tr key={p.id}>
                  <td>
                    <button type="button" className="pulse-trade__open" title={t.openTrade} onClick={() => setTrade(p.id)}>
                      {coin(p.pair)} <i aria-hidden="true">▸</i>
                    </button>
                    <div className="pulse__dim">{p.closedAt ? formatDateTime(new Date(p.closedAt).toISOString()) : ''}</div>
                  </td>
                  <td>
                    <Side p={p} />
                  </td>
                  <td className="mono">
                    {price(p.entry)} → {price(p.exit)}
                  </td>
                  <td className={`mono ${tone(p.pnlUsd)}`}>
                    {usd(p.pnlUsd)}
                    <div>{pct(p.pnlPct)}</div>
                  </td>
                  <td>
                    {p.reason}
                    <div className="pulse__dim">{t.costs(usd(-p.feeUsd), usd(p.fundingUsd))}</div>
                  </td>
                  <td className="pulse-paper__why">{p.name}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {b.byStrategy.length > 0 && (
        <>
          <h4 className="pulse__h">{t.byStrategy}</h4>
          <div className="pulse-paper__wrap">
            <table className="pulse-paper__table">
              <tbody>
                {b.byStrategy.map((s) => (
                  <tr key={s.name}>
                    <td className="pulse-paper__why">{s.name}</td>
                    <td className="mono">{s.n}</td>
                    <td className={`mono ${tone(s.sumUsd)}`}>{usd(s.sumUsd)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      <TradeDrawer id={trade} onClose={() => setTrade(null)} />
    </div>
  );
}

function Side({ p }: { p: CryptoDemoPosition }) {
  return <b>{p.side === 'long' ? t.long : t.short}</b>;
}

function Curve({ points, start }: { points: { equityUsd: number }[]; start: number }) {
  if (points.length < 2) return <Empty>{t.noCurve}</Empty>;
  const vals = [start, ...points.map((p) => p.equityUsd)];
  const lo = Math.min(...vals),
    hi = Math.max(...vals);
  const w = 600,
    h = 90;
  const xy = vals.map((v, i) => `${((i / (vals.length - 1)) * w).toFixed(1)},${(h - ((v - lo) / Math.max(1e-9, hi - lo)) * (h - 8) - 4).toFixed(1)}`).join(' ');
  const base = h - ((start - lo) / Math.max(1e-9, hi - lo)) * (h - 8) - 4;
  return (
    <svg className="pulse-paper__curve" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" aria-hidden="true">
      <line x1="0" x2={w} y1={base} y2={base} className="pulse-paper__base" />
      <polyline points={xy} />
    </svg>
  );
}
