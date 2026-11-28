import { useState } from 'react';
import { Badge, Button, Empty } from '@renderer/components/ui';
import { ru } from '@renderer/i18n/ru';
import { api } from '@renderer/lib/api';
import { errorText } from '@renderer/lib/errors';
import { formatDateTime } from '@renderer/lib/format';
import { useQuery } from '@renderer/lib/use-query';
import { notify } from '@renderer/store/ui';
import type { BacktestReport, GlobalRow, StrategyResult } from './backtest';
import { pulseContract } from './contract';

const pulse = api(pulseContract);
const t = ru.pulse.replay;

const sol = (n: number | null | undefined, d = 4): string => (n === null || n === undefined ? '—' : `${n > 0 ? '+' : ''}${n.toFixed(d)}`);
const tone = (n: number | null | undefined) => (n === null || n === undefined ? '' : n > 0 ? 'pulse__up' : n < 0 ? 'pulse__down' : '');
// the same pick as backtest.ts admitted(), kept here: the renderer takes only types from the main side
const admitted = (r: BacktestReport): StrategyResult[] => [...r.strategies, ...(r.variants ?? [])].filter((s) => s.verdict?.ok);
const share = (n: number | null) => (n === null ? '—' : `${n}%`);

function StrategyRow({ s, start }: { s: StrategyResult; start: number }) {
  const st = s.stats;
  const total = s.endEquity - start;
  return (
    <tr className={s.baseline ? 'pulse-history__base' : ''}>
      <td>
        <b>{s.name}</b> {s.baseline && <Badge>{t.baseline}</Badge>}
        {s.verdict && !s.baseline && <Badge tone={s.verdict.ok ? 'ok' : undefined}>{s.verdict.text}</Badge>}
        <div className="pulse__dim">{s.about}</div>
        {s.verdict && !s.baseline && <div className="pulse__dim">{t.check(s.verdict.trainMeanPct, s.verdict.testMeanPct)}</div>}
      </td>
      <td className="mono">
        {s.trades}
        <div className="pulse__dim">{t.ofSignals(s.signals, s.skipped)}</div>
      </td>
      <td className={`mono ${tone(st.expectancySol)}`}>{sol(st.expectancySol)}</td>
      <td className="mono">
        <span className="pulse__up">{sol(st.avgWinSol)}</span> / <span className="pulse__down">{sol(st.avgLossSol)}</span>
        <div className="pulse__dim">{st.payoff === null ? '—' : t.payoff(st.payoff, st.breakEvenWinRate)}</div>
      </td>
      <td className="mono">{st.winRate === null ? '—' : `${st.winRate}%`}</td>
      <td className="mono pulse__down">
        {sol(st.worstSol)}
        <div className="pulse__dim">{st.worstPctOfEquity === null ? '' : t.ofAccount(st.worstPctOfEquity)}</div>
      </td>
      <td className="mono">{st.maxDrawdownPct}%</td>
      <td className={`mono ${tone(total)}`}>
        {s.endEquity.toFixed(3)}
        <div className="pulse__dim">{t.flat(s.flat.meanPct)}</div>
      </td>
    </tr>
  );
}

function GlobalTable({ title, rows }: { title: string; rows: GlobalRow[] }) {
  return (
    <div>
      <h4 className="pulse__h">{title}</h4>
      <table className="pulse-paper__table">
        <thead>
          <tr>
            {t.globalCols.map((c) => (
              <th key={c}>{c}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.label}>
              <td>{r.label}</td>
              <td className="mono">{r.n}</td>
              <td className="mono pulse__up">{share(r.doubledPct)}</td>
              <td className="mono">{share(r.x5Pct)}</td>
              <td className="mono pulse__down">{share(r.diedPct)}</td>
              <td className="mono pulse__dim">
                ×{r.medianMax ?? '—'} / ×{r.medianLast ?? '—'}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The history tab: the price stories kept, every strategy replayed over them on one account, and the global picture. */
export function HistoryView() {
  const q = useQuery(() => pulse.replay(), [], ['pulse']);
  const [busy, setBusy] = useState(false);
  const d = q.data;
  if (!d) return <Empty>{ru.common.loading}</Empty>;
  const r = d.report;
  const run = async () => {
    setBusy(true);
    try {
      const rep = await pulse.replayRun();
      notify(t.ran(rep.tokens));
      q.reload();
    } catch (e) {
      notify(errorText(e), 'warn');
    } finally {
      setBusy(false);
    }
  };
  const ranked = r ? [...r.strategies].sort((a, b) => (b.stats.expectancySol ?? -1e9) - (a.stats.expectancySol ?? -1e9)) : [];
  return (
    <div className="pulse-history">
      <p className="pulse__about">{t.about}</p>
      <div className="pulse__macro">
        <span>
          {t.stories} <b>{d.coverage.tokens}</b>
        </span>
        <span>
          {t.candles} <b>{d.coverage.candles.toLocaleString('ru-RU')}</b>
        </span>
        <span>
          {t.waiting} <b>{d.coverage.waiting}</b>
        </span>
        <span>
          {t.since} <b>{d.coverage.oldest ? formatDateTime(d.coverage.oldest) : '—'}</b>
        </span>
        <span className="pulse__dim">{t.readAt(d.coverage.readAtH)}</span>
        <Button small busy={busy} onClick={() => void run()}>
          {t.run}
        </Button>
      </div>

      <h4 className="pulse__h">{t.riskTitle}</h4>
      <div className="pulse__macro pulse-history__risk">
        <span>{t.risk.position(d.risk.maxPositionPct)}</span>
        <span>{t.risk.stop(d.risk.maxStopLossPct)}</span>
        <span>{t.risk.exposure(d.risk.maxExposurePct)}</span>
        <span>{t.risk.day(d.risk.dailyStopPct)}</span>
      </div>
      <p className="pulse__dim">{t.riskWhy}</p>

      {!r || !r.tokens ? (
        <Empty>{t.empty}</Empty>
      ) : (
        <>
          <h4 className="pulse__h">
            {t.board} <span className="pulse__dim">{t.boardMeta(formatDateTime(r.at), r.tokens, r.startSol, r.solUsd)}</span>
          </h4>
          <div className="pulse-paper__wrap">
            <table className="pulse-paper__table">
              <thead>
                <tr>
                  {t.cols.map((c) => (
                    <th key={c}>{c}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {ranked.map((s) => (
                  <StrategyRow key={s.id} s={s} start={r.startSol} />
                ))}
              </tbody>
            </table>
          </div>
          <p className="pulse__dim">{t.howToRead}</p>

          <h4 className="pulse__h">{t.admittedTitle}</h4>
          <p className="pulse__about">{admitted(r).length ? t.admitted(admitted(r).map((s) => s.name).join(', ')) : t.noneAdmitted}</p>

          {!!r.variants?.length && (
            <>
              <h4 className="pulse__h">{t.variants}</h4>
              <div className="pulse-paper__wrap">
                <table className="pulse-paper__table">
                  <thead>
                    <tr>
                      {t.cols.map((c) => (
                        <th key={c}>{c}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {r.variants.slice(0, 8).map((s) => (
                      <StrategyRow key={s.id} s={s} start={r.startSol} />
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="pulse__dim">{t.variantsHint}</p>
            </>
          )}

          <h4 className="pulse__h">{t.globalTitle(r.global.n, r.global.medianCoverH, r.global.medianPeakMin)}</h4>
          {!r.global.n ? (
            <Empty>{t.globalEmpty}</Empty>
          ) : (
            <div className="pulse-office__edges">
              <GlobalTable title={t.gAll} rows={[r.global.all, ...r.global.byMigrated]} />
              <GlobalTable title={t.gScore} rows={r.global.byScore} />
              <GlobalTable title={t.gDex} rows={r.global.byDexPaid} />
              <GlobalTable title={t.gHour} rows={r.global.byHour} />
            </div>
          )}
          <p className="pulse__dim">{t.globalHint}</p>
        </>
      )}
      {d.runs.length > 1 && <p className="pulse__dim">{t.runs(d.runs.map((x) => `${formatDateTime(x.at)} · ${x.tokens}`).join('  ·  '))}</p>}
    </div>
  );
}
