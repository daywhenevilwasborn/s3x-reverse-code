import { useEffect, useState } from 'react';
import { shellContract } from '@shared/contracts/core';
import { Badge, Button, Drawer, Empty, LogLine, ScreenHeader, Tabs, Toggle } from '@renderer/components/ui';
import { ru } from '@renderer/i18n/ru';
import { api } from '@renderer/lib/api';
import { errorText } from '@renderer/lib/errors';
import { formatDateTime, formatTime } from '@renderer/lib/format';
import { useQuery } from '@renderer/lib/use-query';
import { defineUi } from '@renderer/module-types';
import { notify } from '@renderer/store/ui';
import { BrainView } from './BrainView';
import { CryptoDemoView } from './CryptoDemoView';
import { PaperBuy, PaperView } from './PaperView';
import { OfficeView } from './OfficeView';
import { HistoryView } from './HistoryView';
import { DepthView } from './DepthView';
import { CryptoView } from './CryptoView';
import { WalletsView } from './WalletsView';
import { WorldView } from './WorldView';
import { LabView } from './LabView';
import { RULES, type RuleState } from './checklist';
import { pulseContract, type PulseToken } from './contract';
import type { Stage } from './sources';
import './pulse.css';

const pulse = api(pulseContract);
const shell = api(shellContract);
const t = ru.pulse;
const STAGES: Stage[] = ['new', 'final', 'migrated'];

const usd = (n: number | null): string => (n === null ? '—' : n >= 1e9 ? `$${(n / 1e9).toFixed(2)}B` : n >= 1e6 ? `$${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `$${(n / 1e3).toFixed(n >= 1e4 ? 0 : 1)}k` : `$${Math.round(n)}`);
const pct = (n: number | null): string => (n === null ? '—' : `${n > 0 ? '+' : ''}${Math.abs(n) >= 100 ? Math.round(n) : n.toFixed(1)}%`);
const ageMin = (iso: string | null, now: number): number => (iso ? Math.max(0, Math.round((now - new Date(iso).getTime()) / 60_000)) : 0);
const scoreTone = (s: number | null): 'ok' | 'warn' | 'accent' | 'default' => (s === null ? 'default' : s >= 70 ? 'ok' : s >= 45 ? 'accent' : 'warn');

/** the checklist in one line of dots: green ok, amber warning, red flag, hollow unknown */
function Dots({ token }: { token: PulseToken }) {
  if (!token.checklist) return <span className="pulse__dim">{token.checkedAt ? '?' : t.notChecked}</span>;
  return (
    <span className="pulse__dots" aria-hidden="true">
      {token.checklist.map((r) => (
        <i key={r.id} className={`pulse__dot pulse__dot--${r.state}`} title={`${t.rules[r.id]}: ${r.value ?? '—'}`} />
      ))}
    </span>
  );
}

function Card({ token, now, onOpen }: { token: PulseToken; now: number; onOpen: () => void }) {
  return (
    <button type="button" className={`pulse__card${token.tracked ? ' is-tracked' : ''}`} onClick={onOpen}>
      <span className="pulse__ava">{token.image ? <img src={token.image} alt="" loading="lazy" referrerPolicy="no-referrer" /> : (token.symbol || '?').slice(0, 2)}</span>
      <span className="pulse__main">
        <span className="pulse__sym">
          {token.symbol || token.mint.slice(0, 6)}
          {token.dexPaid && <span className="pulse__paid" title="Dex paid">◆</span>}
          <span className="pulse__age">{t.age(ageMin(token.createdAt ?? token.firstSeenAt, now))}</span>
        </span>
        <span className="pulse__nums">
          <span title={t.mcap}>{usd(token.mcapUsd)}</span>
          <span title={t.vol}>V {usd(token.volH1)}</span>
          <span className={(token.chgH1 ?? 0) >= 0 ? 'pulse__up' : 'pulse__down'}>{pct(token.chgH1)}</span>
        </span>
        <Dots token={token} />
      </span>
      {token.score !== null && <Badge tone={scoreTone(token.score)}>{token.score}</Badge>}
    </button>
  );
}

const STATE_LABEL: Record<RuleState, string> = { ok: 'норма', warn: 'на грани', bad: 'красный флаг', unknown: 'нет данных' };

function TokenDrawer({ id, onClose, onChanged }: { id: number | null; onClose: () => void; onChanged: () => void }) {
  const q = useQuery(() => (id === null ? Promise.resolve(null) : pulse.token({ id })), [id]);
  const [busy, setBusy] = useState(false);
  const d = q.data;
  const run = async (f: () => Promise<unknown>, done?: string) => {
    setBusy(true);
    try {
      await f();
      if (done) notify(done);
      q.reload();
      onChanged();
    } catch (e) {
      notify(errorText(e), 'warn');
    } finally {
      setBusy(false);
    }
  };
  const tok = d?.token;
  const pts = (d?.history ?? []).filter((h) => h.mcapUsd !== null);
  const spark = (() => {
    if (pts.length < 2) return null;
    const vals = pts.map((p) => p.mcapUsd!);
    const lo = Math.min(...vals), hi = Math.max(...vals);
    const w = 320, h = 70;
    return vals.map((v, i) => `${((i / (vals.length - 1)) * w).toFixed(1)},${(h - ((v - lo) / Math.max(1e-9, hi - lo)) * (h - 6) - 3).toFixed(1)}`).join(' ');
  })();
  return (
    <Drawer
      open={id !== null}
      onClose={onClose}
      title={tok ? tok.symbol || tok.mint.slice(0, 6) : '…'}
      meta={tok ? `${tok.name ? `${tok.name} · ` : ''}${t.columns[tok.stage]} · ${tok.dex} · ${tok.mint.slice(0, 6)}…${tok.mint.slice(-4)}` : undefined}
      footer={
        tok && (
          <div className="row row--wrap">
            <Button small busy={busy} onClick={() => void run(() => pulse.check({ id: tok.id }), t.checked)}>
              {t.check}
            </Button>
            <Button small variant="ghost" busy={busy} onClick={() => void run(() => pulse.track({ id: tok.id, on: !tok.tracked }))}>
              {tok.tracked ? t.untrack : t.track}
            </Button>
            <Button small variant="ghost" onClick={() => void shell.openExternal({ url: tok.url })}>
              {t.open} ↗
            </Button>
          </div>
        )
      }
    >
      {tok && (
        <div className="pulse__detail">
          <div className="pulse__facts">
            <span>{t.mcap} {usd(tok.mcapUsd)}</span>
            <span>{t.liq} {usd(tok.liquidityUsd)}</span>
            <span>{t.vol} {usd(tok.volH1)}</span>
            <span>
              {t.flow} {tok.buysH1 ?? '—'} / {tok.sellsH1 ?? '—'}
            </span>
            <span>5м {pct(tok.chgM5)} · 1ч {pct(tok.chgH1)} · 24ч {pct(tok.chgH24)}</span>
            {tok.score !== null && (
              <span>
                {t.score} <Badge tone={scoreTone(tok.score)}>{tok.score}/100</Badge>
              </span>
            )}
          </div>

          <h4 className="pulse__h">{t.checklist}</h4>
          {!tok.checklist ? (
            <Empty>{tok.checkedAt ? `${t.notChecked} (${formatDateTime(tok.checkedAt)})` : t.notChecked}</Empty>
          ) : (
            <table className="pulse__rules" key={tok.checkedAt ?? 'x'}>
              <tbody>
                {RULES.map((def, i) => {
                  const r = tok.checklist!.find((x) => x.id === def.id);
                  const state = r?.state ?? 'unknown';
                  return (
                    // the rules light up one after another, as if read now
                    <tr key={def.id} className={`is-${state}`} style={{ animationDelay: `${i * 70}ms` }}>
                      <td>
                        <i className={`pulse__dot pulse__dot--${state}`} /> {t.rules[def.id]}
                      </td>
                      <td className="mono">{r?.value === null || r?.value === undefined ? '—' : def.id === 'dexPaid' ? (r.value ? 'да' : 'нет') : def.id === 'authority' ? (r.value ? 'включены' : 'нет') : `${r.value}%`}</td>
                      <td className="pulse__dim">{def.limit}</td>
                      <td className="pulse__dim">{state === 'unknown' && (def.id === 'snipers' || def.id === 'bundlers') ? t.unknownHint : STATE_LABEL[state]}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}

          <h4 className="pulse__h">{t.history}</h4>
          {spark ? (
            <svg className="pulse__spark" viewBox="0 0 320 70" preserveAspectRatio="none" aria-hidden="true">
              <polyline points={spark} />
            </svg>
          ) : (
            <Empty>{t.noHistory}</Empty>
          )}

          {!tok.rugged && (
            <PaperBuy
              token={tok}
              onDone={() => {
                q.reload();
                onChanged();
              }}
            />
          )}
        </div>
      )}
    </Drawer>
  );
}

function PulseScreen() {
  const q = useQuery(() => pulse.board(), [], ['pulse']);
  const [open, setOpen] = useState<number | null>(null);
  const [collecting, setCollecting] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [tab, setTab] = useState<'market' | 'depth' | 'world' | 'lab' | 'crypto' | 'wallets' | 'paper' | 'history' | 'office'>('market');
  const [showBrain, setShowBrain] = useState(() => {
    try {
      return localStorage.getItem('reverse.pulse.brain') !== '0';
    } catch {
      return true;
    }
  });
  const toggleBrain = () => {
    setShowBrain((v) => {
      try {
        localStorage.setItem('reverse.pulse.brain', v ? '0' : '1');
      } catch {
        /* the choice is a convenience only */
      }
      return !v;
    });
  };
  const b = q.data;

  // the board is live: the collector writes every minute
  const { reload } = q;
  useEffect(() => {
    const timer = window.setInterval(() => {
      setNow(Date.now());
      reload();
    }, 15_000);
    return () => window.clearInterval(timer);
  }, [reload]);

  const collect = async () => {
    setCollecting(true);
    try {
      await pulse.collect();
      notify(t.collected);
      q.reload();
    } catch (e) {
      notify(errorText(e), 'warn');
    } finally {
      setCollecting(false);
    }
  };

  const setRunning = async (on: boolean) => {
    try {
      await pulse.setRunning({ on });
      q.reload();
    } catch (e) {
      notify(errorText(e), 'warn');
    }
  };

  const m = b?.macro;
  return (
    <div className="screen pulse">
      <ScreenHeader
        title={t.title}
        meta={b ? t.meta(b.stats.tokens, b.stats.checked, b.stats.today) : undefined}
        actions={
          <div className="row">
            {b && <Toggle checked={b.running} onChange={(on) => void setRunning(on)} label={t.running} />}
            <Button small variant="ghost" onClick={toggleBrain}>
              {showBrain ? t.hideBrain : t.showBrain}
            </Button>
            <Button small busy={collecting} onClick={() => void collect()}>
              {t.collect}
            </Button>
          </div>
        }
      />
      <div className="screen__body pulse__body">
        <Tabs
          tabs={[{ id: 'market', label: t.tabs['market']! }, { id: 'depth', label: t.tabs['depth']! }, { id: 'world', label: t.tabs['world']! }, { id: 'lab', label: t.tabs['lab']! }, { id: 'crypto', label: t.tabs['crypto']! }, { id: 'wallets', label: t.tabs['wallets']! }, { id: 'paper', label: t.tabs['paper']! }, { id: 'history', label: t.tabs['history']! }, { id: 'office', label: t.tabs['office']! }] as const}
          value={tab}
          onChange={setTab}
        />
        {tab === 'paper' && (
          <>
            <h3 className="pulse__h">{ru.pulse.cdemo.title}</h3>
            <CryptoDemoView />
            <h3 className="pulse__h">{ru.pulse.cdemo.memeTitle}</h3>
            <PaperView onOpenToken={setOpen} />
          </>
        )}
        {tab === 'world' && <WorldView onOpenToken={setOpen} />}
        {tab === 'depth' && <DepthView />}
        {tab === 'crypto' && <CryptoView />}
        {tab === 'wallets' && <WalletsView />}
        {tab === 'lab' && <LabView onOpenToken={setOpen} />}
        {tab === 'history' && <HistoryView />}
        {tab === 'office' && <OfficeView />}
        {tab === 'market' && <p className="pulse__about">{t.about}</p>}
        {tab === 'market' && m && (
          <div className="pulse__macro">
            <span>
              {t.fg} <b className={(m.fearGreed ?? 50) < 40 ? 'pulse__down' : (m.fearGreed ?? 50) > 60 ? 'pulse__up' : ''}>{m.fearGreed ?? '—'}</b> {m.fgLabel}
            </span>
            <span>
              {t.market24} <b className={(m.capChg24h ?? 0) >= 0 ? 'pulse__up' : 'pulse__down'}>{pct(m.capChg24h)}</b> · {usd(m.totalCap)}
            </span>
            <span>
              {t.btcDom} <b>{m.btcDom === null ? '—' : `${m.btcDom.toFixed(1)}%`}</b>
            </span>
            <span>
              {t.sol} <b>{m.solUsd === null ? '—' : `$${m.solUsd.toFixed(2)}`}</b>
            </span>
            <span className="pulse__dim">{formatTime(m.at)}</span>
          </div>
        )}
        {b && !b.running && <div className="pulse__stopped">{t.stopped}</div>}
        {tab === 'market' && b && showBrain && <BrainView board={b} onPick={setOpen} />}

        {tab !== 'market' ? null : !b ? (
          <Empty>{ru.common.loading}</Empty>
        ) : (
          <div className="pulse__grid">
            {STAGES.map((stage) => (
              <section key={stage} className="pulse__col">
                <header className="pulse__colhead">
                  <span>{t.columns[stage]}</span>
                  <span className="pulse__dim">{t.columnHint[stage]}</span>
                </header>
                <div className="pulse__list">
                  {b.columns[stage].length ? b.columns[stage].map((tok) => <Card key={tok.id} token={tok} now={now} onOpen={() => setOpen(tok.id)} />) : <Empty>{t.empty}</Empty>}
                </div>
              </section>
            ))}
            <section className="pulse__col pulse__side">
              <header className="pulse__colhead">
                <span>{t.log}</span>
              </header>
              <div className="pulse__log">
                {b.events.map((e) => (
                  <LogLine key={e.id} time={formatTime(e.at)} tone={e.kind === 'error' ? 'warn' : e.kind === 'news' ? 'muted' : 'default'} onClick={e.tokenId ? () => setOpen(e.tokenId) : undefined}>
                    <span className={`pulse__src pulse__src--${e.kind}`}>{e.source}</span> {e.text}
                  </LogLine>
                ))}
              </div>
              <header className="pulse__colhead">
                <span>{t.news}</span>
              </header>
              <div className="pulse__news">
                {b.news.map((n) => (
                  <button key={n.id} type="button" className="pulse__newsitem" onClick={() => void shell.openExternal({ url: n.url })} title={n.summary}>
                    <span className="pulse__dim">
                      {n.source} · {formatTime(n.postedAt)}
                    </span>
                    {n.title}
                  </button>
                ))}
              </div>
            </section>
          </div>
        )}

        {b && (
          <details className="pulse__sources">
            <summary>{t.sources}</summary>
            {b.sources.map((s) => (
              <div key={s.id} className={s.lastError ? 'pulse__down' : ''}>
                {s.label} — {t.sourceLine(s.items, s.lastAt ? formatDateTime(s.lastAt) : null, s.lastError)}
              </div>
            ))}
          </details>
        )}
      </div>
      <TokenDrawer id={open} onClose={() => setOpen(null)} onChanged={q.reload} />
    </div>
  );
}

export default defineUi({ id: 'pulse', title: ru.nav.pulse, sigil: 'ring', Screen: PulseScreen });
