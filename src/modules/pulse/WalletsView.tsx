import { useState } from 'react';
import { Button, Empty, Input } from '@renderer/components/ui';
import { uiLocale } from '@renderer/i18n/language';
import { ru } from '@renderer/i18n/ru';
import { api } from '@renderer/lib/api';
import { cx } from '@renderer/lib/cx';
import { errorText } from '@renderer/lib/errors';
import { useQuery } from '@renderer/lib/use-query';
import { pulseContract } from './contract';
import type { WalletsBoard } from './wallets';

const pulse = api(pulseContract);
const t = ru.pulse.wallets;

const num = (n: number | null | undefined, d = 1) => (n === null || n === undefined ? '—' : n.toLocaleString(uiLocale(), { maximumFractionDigits: d }));
const pct = (n: number | null | undefined) => (n === null || n === undefined ? '—' : `${n > 0 ? '+' : n < 0 ? '−' : ''}${num(Math.abs(n))}%`);
const tone = (n: number | null | undefined) => (n === null || n === undefined ? '' : n > 0 ? 'pulse__up' : n < 0 ? 'pulse__down' : '');
const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;
const when = (ms: number) => new Date(ms).toLocaleString(uiLocale(), { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

/** «Кошельки»: who is watched on Solana, what a copy of each would really get, and the traps each falls into. */
export function WalletsView() {
  const q = useQuery(() => pulse.wallets(), [], ['pulse']);
  const [board, setBoard] = useState<WalletsBoard | null>(null);
  const [addr, setAddr] = useState('');
  const [label, setLabel] = useState('');
  const [key, setKey] = useState('');
  const [err, setErr] = useState('');
  const b = board ?? q.data;
  if (!b) return <Empty>{q.error ? errorText(q.error) : ru.common.loading}</Empty>;
  const act = (p: Promise<WalletsBoard>) =>
    void p.then(
      (x) => {
        setBoard(x);
        setErr('');
      },
      (e: unknown) => setErr(errorText(e)),
    );
  return (
    <div className="pulse-crypto pulse-wallets">
      <p className="pulse__about">{t.about}</p>

      <div className="pulse-wallets__top">
        <div className="pulse-wallets__key">
          {b.helius.key ? (
            <p className="pulse__dim">{t.keyOn(b.helius.usedToday)}</p>
          ) : (
            <>
              <p className="pulse__dim">{t.keyAsk}</p>
              <div>
                <Input value={key} onChange={(e) => setKey(e.target.value)} placeholder={t.keyPlaceholder} type="password" />
                <Button small disabled={!key.trim()} onClick={() => void pulse.heliusKey({ key: key.trim() }).then(() => { setKey(''); void q.reload?.(); })}>
                  {t.keySave}
                </Button>
              </div>
            </>
          )}
        </div>
        <div className="pulse-wallets__add">
          <Input value={addr} onChange={(e) => setAddr(e.target.value)} placeholder={t.addPlaceholder} title={t.addHint} />
          <Input value={label} onChange={(e) => setLabel(e.target.value)} placeholder={t.labelPlaceholder} />
          <Button small disabled={addr.trim().length < 32} onClick={() => { act(pulse.walletAdd({ address: addr.trim(), label: label.trim() })); setAddr(''); setLabel(''); }}>
            {t.add}
          </Button>
        </div>
      </div>
      {err && <p className="pulse__down">{err}</p>}

      <h4 className="pulse__h">{t.walletsTitle}</h4>
      {!b.wallets.length ? (
        <Empty>{t.none}</Empty>
      ) : (
        <div className="pulse-wallets__list">
          {b.wallets.map((w) => {
            const c = w.card;
            return (
              <div key={w.address} className={cx('pulse-wallets__card', `is-${w.status}`)}>
                <header>
                  <i className={cx('pulse-crypto__badge', `is-${w.status === 'copy' ? 'admitted' : w.status === 'watch' ? 'shadow' : 'dropped'}`)}>{t.status[w.status as keyof typeof t.status] ?? w.status}</i>
                  <b>{w.label || short(w.address)}</b>
                  <span className="pulse__dim mono" title={w.address}>
                    {short(w.address)}
                  </span>
                  {w.source === 'found' && <em className="pulse__dim">{t.found}</em>}
                  <span className="pulse-wallets__acts">
                    <Button small variant="ghost" onClick={() => act(pulse.walletSet({ address: w.address, status: w.status === 'paused' ? 'watch' : 'paused' }))}>
                      {w.status === 'paused' ? t.resume : t.pause}
                    </Button>
                    <Button small variant="ghost" onClick={() => act(pulse.walletRemove({ address: w.address }))}>
                      {t.remove}
                    </Button>
                  </span>
                </header>
                {!c || !c.swaps ? (
                  <p className="pulse__dim">{w.syncedAt ? t.noSwaps : t.waiting}</p>
                ) : (
                  <>
                    <dl>
                      <div>
                        <dt>{t.f.realized}</dt>
                        <dd className={cx('mono', tone(c.realizedSol))}>{num(c.realizedSol, 2)} SOL</dd>
                      </div>
                      <div>
                        <dt>{t.f.win}</dt>
                        <dd className="mono">
                          {num(c.winRate)}% <span className="pulse__dim">/ {t.f.honest} {num(c.honestWin)}%</span>
                        </dd>
                      </div>
                      <div>
                        <dt>{t.f.coins}</dt>
                        <dd className="mono">
                          {c.closed} / {c.coins}
                        </dd>
                      </div>
                      <div>
                        <dt>{t.f.hold}</dt>
                        <dd className="mono">{c.medianHoldS === null ? '—' : c.medianHoldS < 120 ? `${num(c.medianHoldS, 0)} с` : `${num(c.medianHoldS / 60, 0)} мин`}</dd>
                      </div>
                      <div>
                        <dt>{t.f.copies}</dt>
                        <dd className={cx('mono', tone(c.copies.mean))}>{c.copies.n ? `${c.copies.n} · ${pct(c.copies.mean)}` : '—'}</dd>
                      </div>
                      <div>
                        <dt>{t.f.gap}</dt>
                        <dd className={cx('mono', c.copies.gap !== null && c.copies.gap > 10 ? 'pulse__down' : '')}>{c.copies.gap === null ? '—' : pct(c.copies.gap)}</dd>
                      </div>
                    </dl>
                    {c.traps.length > 0 && (
                      <ul className="pulse-wallets__traps">
                        {c.traps.map((x) => (
                          <li key={x}>{x}</li>
                        ))}
                      </ul>
                    )}
                    <p className="pulse__dim">{w.why || t.verdict[c.verdict]}</p>
                  </>
                )}
              </div>
            );
          })}
        </div>
      )}

      <h4 className="pulse__h">{t.copiesTitle}</h4>
      {!b.copies.length ? (
        <Empty>{t.noCopies}</Empty>
      ) : (
        <div className="pulse-world__list">
          {b.copies.map((x) => (
            <div key={`${x.wallet}-${x.openedAt}-${x.mint}`} title={x.reason}>
              <span>
                {x.label || short(x.wallet)} · {x.symbol ?? short(x.mint)} · {when(x.openedAt)}
              </span>
              <em className={cx('mono', x.gap > 10 ? 'pulse__down' : 'pulse__dim')}>{t.gapShort(x.gap)}</em>
              <b className={cx('mono', tone(x.ret))}>{x.ret === null ? t.open : pct(x.ret)}</b>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
