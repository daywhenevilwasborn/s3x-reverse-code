import { useEffect, useState } from 'react';
import { Badge, Button, ConfirmButton, Empty, Field, NumberInput, Textarea } from '@renderer/components/ui';
import { ru } from '@renderer/i18n/ru';
import { api } from '@renderer/lib/api';
import { errorText } from '@renderer/lib/errors';
import { formatDateTime } from '@renderer/lib/format';
import { useQuery } from '@renderer/lib/use-query';
import { notify } from '@renderer/store/ui';
import { pulseContract, type PulseToken } from './contract';
import type { PaperTrade } from './paper';
import { RISK, riskSize } from './risk';

const pulse = api(pulseContract);
const t = ru.pulse.paper;

const sol = (n: number | null | undefined, d = 3): string => (n === null || n === undefined ? '—' : `${n.toFixed(d)} SOL`);
const pct = (n: number | null | undefined): string => (n === null || n === undefined ? '—' : `${n > 0 ? '+' : ''}${n.toFixed(1)}%`);
const tone = (n: number | null | undefined) => (n === null || n === undefined ? '' : n > 0 ? 'pulse__up' : n < 0 ? 'pulse__down' : '');

/** The paper buy inside a token's drawer: size, take-profit, stop and — required — the reason. */
export function PaperBuy({ token, onDone }: { token: PulseToken; onDone: () => void }) {
  const acct = useQuery(() => pulse.paper(), [], ['pulse']);
  const [size, setSize] = useState<number | null>(0.2);
  const [tp, setTp] = useState<number | null>(100);
  const [sl, setSl] = useState<number | null>(40);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const buy = async () => {
    if (!size || reason.trim().length < 3) {
      notify(t.needReason, 'warn');
      return;
    }
    setBusy(true);
    try {
      const r = await pulse.paperBuy({
        tokenId: token.id,
        sizeSol: size,
        reason,
        takeProfitPct: tp,
        stopLossPct: sl,
      });
      notify(t.bought(r.symbol, r.costSol));
      setReason('');
      onDone();
    } catch (e) {
      notify(errorText(e), 'warn');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="pulse-paper__buy">
      <h4 className="pulse__h">{t.buyTitle}</h4>
      <div className="pulse-paper__buyrow">
        <Field label={t.size}>
          <NumberInput value={size} onChange={setSize} min={0.01} max={1000} step={0.1} />
        </Field>
        <Field label={t.tp}>
          <NumberInput value={tp} onChange={setTp} min={1} max={100000} step={10} />
        </Field>
        <Field label={t.sl}>
          <NumberInput value={sl} onChange={setSl} min={1} max={100} step={5} />
        </Field>
      </div>
      {acct.data && size ? <RiskLine equity={acct.data.equitySol} size={size} sl={sl} /> : null}
      <Field label={t.reason} hint={t.reasonHint}>
        <Textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder={t.reasonPlaceholder} />
      </Field>
      <Button variant="primary" small busy={busy} onClick={() => void buy()}>
        {t.buy}
      </Button>
      <div className="pulse__dim">{t.buyNote}</div>
    </div>
  );
}

/** what this size means for the account: the most the rules allow, the loss if the coin goes to zero, the loss at the stop */
function RiskLine({ equity, size, sl }: { equity: number; size: number; sl: number | null }) {
  const max = riskSize(equity, sl);
  const atStop = (size * Math.min(100, (sl ?? 100) + RISK.roundTripPct)) / 100;
  return (
    <div className="pulse__dim">
      {t.riskLine(max, size, atStop)}
      {size > max + 1e-9 && <div className="pulse__down">{t.overRisk((size / Math.max(1e-9, equity)) * 100)}</div>}
    </div>
  );
}

function Curve({ points, start }: { points: { equitySol: number }[]; start: number }) {
  if (points.length < 2) return <Empty>{t.noCurve}</Empty>;
  const vals = [start, ...points.map((p) => p.equitySol)];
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

function OpenRow({ tr, onChanged, onOpenToken }: { tr: PaperTrade; onChanged: () => void; onOpenToken: (id: number) => void }) {
  const [busy, setBusy] = useState(false);
  const run = async (f: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await f();
      onChanged();
    } catch (e) {
      notify(errorText(e), 'warn');
    } finally {
      setBusy(false);
    }
  };
  const now = tr.valueSol === null ? null : ((tr.valueSol - tr.costSol) / tr.costSol) * 100;
  return (
    <tr>
      <td>
        <button type="button" className="pulse-paper__sym" onClick={() => tr.tokenId && onOpenToken(tr.tokenId)}>
          {tr.symbol || tr.mint.slice(0, 6)}
        </button>
        <div className="pulse__dim">
          {formatDateTime(tr.openedAt)} · {tr.openedBy === 'owner' ? t.byOwner : tr.openedBy}
        </div>
      </td>
      <td className="mono">{sol(tr.costSol)}</td>
      <td className="mono">
        {sol(tr.valueSol)}
        {tr.noRoute > 0 && <div className="pulse__down">{t.noRoute(tr.noRoute)}</div>}
      </td>
      <td className={`mono ${tone(now)}`}>{pct(now)}</td>
      <td className="mono pulse__dim">
        {pct(tr.bestPct)} / {pct(tr.worstPct)}
      </td>
      <td className="mono pulse__dim">
        {tr.takeProfitPct ? `+${tr.takeProfitPct}%` : '—'} / {tr.stopLossPct ? `−${tr.stopLossPct}%` : '—'}
      </td>
      <td className="pulse-paper__why">{tr.reason}</td>
      <td className="pulse-paper__acts">
        <Button small variant="ghost" busy={busy} onClick={() => void run(() => pulse.paperMark({ id: tr.id }))}>
          {t.mark}
        </Button>
        <Button small busy={busy} onClick={() => void run(() => pulse.paperSell({ id: tr.id, reason: 'закрыта вручную' }))}>
          {t.sell}
        </Button>
      </td>
    </tr>
  );
}

export function PaperView({ onOpenToken }: { onOpenToken: (id: number) => void }) {
  const q = useQuery(() => pulse.paper(), [], ['pulse']);
  const [start, setStart] = useState<number | null>(10);
  const { reload } = q;
  useEffect(() => {
    const timer = window.setInterval(reload, 20_000);
    return () => window.clearInterval(timer);
  }, [reload]);
  const b = q.data;
  if (!b) return <Empty>{ru.common.loading}</Empty>;
  const total = b.equitySol - b.account.startSol;
  const s = b.stats;
  return (
    <div className="pulse-paper">
      <p className="pulse__about">{t.about}</p>
      <div className="pulse__macro pulse-paper__acct">
        <span>
          {t.cash} <b>{sol(b.account.cashSol)}</b>
        </span>
        <span>
          {t.equity} <b>{sol(b.equitySol)}</b>
        </span>
        <span>
          {t.total} <b className={tone(total)}>{`${total >= 0 ? '+' : ''}${total.toFixed(3)} SOL`}</b> ({pct((total / b.account.startSol) * 100)})
        </span>
        <span>
          {t.trades} <b>{s.closed}</b>
        </span>
        <span>
          {t.winRate} <b>{s.winRate === null ? '—' : `${s.winRate}%`}</b>
        </span>
        <span>
          {t.expectancy} <b className={tone(s.expectancySol)}>{s.expectancySol === null ? '—' : `${s.expectancySol > 0 ? '+' : ''}${s.expectancySol.toFixed(4)} SOL`}</b>
        </span>
        <span>
          {t.avgWinLoss}{' '}
          <b>
            {s.avgWinSol === null ? '—' : `+${s.avgWinSol.toFixed(4)}`} / {s.avgLossSol === null ? '—' : s.avgLossSol.toFixed(4)}
          </b>
          {s.breakEvenWinRate !== null && <span className="pulse__dim"> · {t.breakEven(s.breakEvenWinRate)}</span>}
        </span>
        <span>
          {t.worst}{' '}
          <b className={s.worstSol ? 'pulse__down' : ''}>
            {s.worstSol === null ? '—' : `${s.worstSol.toFixed(4)} SOL`}
            {s.worstPctOfEquity !== null && ` (${t.ofAccount(s.worstPctOfEquity)})`}
          </b>
        </span>
        <span>
          {t.pf} <b>{s.profitFactor ?? '—'}</b>
        </span>
        <span>
          {t.dd} <b>{s.maxDrawdownPct}%</b>
        </span>
        <span>
          {t.dead} <b className={s.deadCoins ? 'pulse__down' : ''}>{s.deadCoins}</b>
        </span>
        <span className="pulse__dim">{t.fees(b.account.feePct, b.account.prioritySol, b.account.haircutPct)}</span>
      </div>

      <Curve points={b.curve} start={b.account.startSol} />

      <h4 className="pulse__h">
        {t.open} <Badge>{b.open.length}</Badge>
      </h4>
      {!b.open.length ? (
        <Empty>{t.noOpen}</Empty>
      ) : (
        <div className="pulse-paper__wrap">
          <table className="pulse-paper__table">
            <thead>
              <tr>
                {t.openCols.map((c) => (
                  <th key={c}>{c}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {b.open.map((tr) => (
                <OpenRow key={tr.id} tr={tr} onChanged={q.reload} onOpenToken={onOpenToken} />
              ))}
            </tbody>
          </table>
        </div>
      )}

      <h4 className="pulse__h">{t.journal}</h4>
      {!b.closed.length ? (
        <Empty>{t.noClosed}</Empty>
      ) : (
        <div className="pulse-paper__wrap">
          <table className="pulse-paper__table">
            <thead>
              <tr>
                {t.closedCols.map((c) => (
                  <th key={c}>{c}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {b.closed.map((tr) => (
                <tr key={tr.id}>
                  <td>
                    <button type="button" className="pulse-paper__sym" onClick={() => tr.tokenId && onOpenToken(tr.tokenId)}>
                      {tr.symbol || tr.mint.slice(0, 6)}
                    </button>
                    <div className="pulse__dim">{formatDateTime(tr.closedAt)}</div>
                  </td>
                  <td className="mono">
                    {sol(tr.costSol)} → {sol(tr.exitSol)}
                  </td>
                  <td className={`mono ${tone(tr.pnlPct)}`}>{pct(tr.pnlPct)}</td>
                  <td className="pulse__dim">{tr.exitReason}</td>
                  <td className="mono pulse__dim">{tr.scoreAtEntry ?? '—'}</td>
                  <td className="pulse-paper__why">{tr.reason}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="pulse-paper__reset">
        <span className="pulse__dim">{t.resetHint}</span>
        <NumberInput value={start} onChange={setStart} min={0.1} max={100000} step={1} />
        <ConfirmButton
          onConfirm={() =>
            void pulse
              .paperReset({ startSol: start ?? 10 })
              .then(() => {
                notify(t.resetDone);
                q.reload();
              })
              .catch((e: unknown) => notify(errorText(e), 'warn'))
          }
        >
          {t.reset}
        </ConfirmButton>
      </div>
    </div>
  );
}
