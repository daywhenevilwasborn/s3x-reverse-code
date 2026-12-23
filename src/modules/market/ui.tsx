import { useState } from 'react';
import { Badge, Button, Chip, Empty, ScreenHeader, Tabs, Textarea } from '@renderer/components/ui';
import { ru } from '@renderer/i18n/ru';
import { api } from '@renderer/lib/api';
import { errorText } from '@renderer/lib/errors';
import { formatDateTime } from '@renderer/lib/format';
import { useQuery } from '@renderer/lib/use-query';
import { defineUi } from '@renderer/module-types';
import { useNav } from '@renderer/store/nav';
import { notify } from '@renderer/store/ui';
import { marketContract, type MarketRow } from './contract';
import type { Verdict } from './score';
import { VenturesView } from './VenturesView';
import './market.css';

const market = api(marketContract);
const t = ru.market;
const TONE: Record<Verdict, 'ok' | 'accent' | 'default'> = { go: 'ok', watch: 'accent', skip: 'default' };

const fmt = (n: number | null | undefined): string => (n === null || n === undefined ? '—' : n >= 10_000 ? `${Math.round(n / 1000)}k` : String(Math.round(n)));

/** "keyword | niche | product" per line; niche and product are optional. */
export function parseLines(text: string): { keyword: string; niche: string; product: string }[] {
  return text
    .split('\n')
    .map((l) => l.split('|').map((x) => x.trim()))
    .filter((p) => (p[0] ?? '').length >= 2)
    .map((p) => ({ keyword: (p[0] ?? '').toLowerCase(), niche: (p[1] ?? '').toLowerCase(), product: (p[2] ?? '').toLowerCase() }));
}

function Row({ r, onChange }: { r: MarketRow; onChange: () => void }) {
  const [busy, setBusy] = useState(false);
  const run = async (f: () => Promise<unknown>, done?: string) => {
    setBusy(true);
    try {
      await f();
      if (done) notify(done);
      onChange();
    } catch (e) {
      notify(errorText(e), 'warn');
    } finally {
      setBusy(false);
    }
  };
  return (
    <tr className={r.active ? '' : 'market__off'}>
      <td>
        <div className="market__kw">{r.keyword}</div>
        <div className="dim market__sub">
          {[r.niche, r.product, t.sources[r.source] ?? r.source].filter(Boolean).join(' · ')}
          {r.note && <span title={r.note}> · ✎</span>}
        </div>
      </td>
      <td>{r.verdict ? <Badge tone={TONE[r.verdict]}>{t.verdicts[r.verdict]}</Badge> : <span className="dim">{t.notMeasured}</span>}</td>
      <td className="mono">
        {r.score ?? '—'}
        {r.trend !== null && r.trend !== 0 && <span className={r.trend > 0 ? 'market__up' : 'market__down'}> {r.trend > 0 ? `+${r.trend}` : r.trend}</span>}
      </td>
      <td className="mono">
        {r.youngWinners || '—'}
        {r.youngWinners > 0 && <div className="dim market__sub">{fmt(r.youngSalesYr)}/год</div>}
      </td>
      <td className="mono">{r.giants || '—'}</td>
      <td className="mono">{fmt(r.results)}</td>
      <td className="mono">{r.medianUsd === null ? '—' : `$${r.medianUsd}`}</td>
      <td className="market__shops">
        {r.topShops.slice(0, 3).map((s) => (
          <div key={s.name} className="dim">
            {s.name} <span className="mono">{fmt(s.sales)}{s.since ? ` / ${s.since}` : ''}</span>
          </div>
        ))}
      </td>
      <td className="dim market__sub">
        {r.measurements}× {r.via ? `· ${t.via[r.via] ?? r.via}` : ''}
        <br />
        {r.lastCheckedAt ? formatDateTime(r.lastCheckedAt) : ''}
      </td>
      <td className="market__acts">
        <Button small busy={busy} onClick={() => void run(() => market.scan({ id: r.id }), t.measured)}>
          {t.measureNow}
        </Button>
        <Button small variant="ghost" busy={busy} onClick={() => void run(() => market.setActive({ id: r.id, active: !r.active }))}>
          {r.active ? t.pause : t.resume}
        </Button>
        <Button small variant="ghost" busy={busy} onClick={() => void run(() => market.remove({ id: r.id }))}>
          ✕
        </Button>
      </td>
    </tr>
  );
}

function MarketScreen() {
  const q = useQuery(() => market.board(), [], ['market']);
  const [filter, setFilter] = useState<Verdict | 'all'>('all');
  const [lines, setLines] = useState('');
  const [adding, setAdding] = useState(false);
  const [tab, setTab] = useState<'ventures' | 'etsy'>('ventures');
  const b = q.data;

  const add = async () => {
    const items = parseLines(lines);
    if (!items.length) return;
    setAdding(true);
    try {
      const r = await market.add({ items: items.slice(0, 50) });
      notify(t.added(r.added));
      setLines('');
      q.reload();
    } catch (e) {
      notify(errorText(e), 'warn');
    } finally {
      setAdding(false);
    }
  };

  const rows = (b?.rows ?? []).filter((r) => filter === 'all' || r.verdict === filter);
  const s = b?.status;
  return (
    <div className="screen market">
      <ScreenHeader title={t.title} meta={s ? t.meta(s.watching, s.measuredToday) : undefined} />
      <div className="screen__body">
        <Tabs
          tabs={[
            { id: 'ventures', label: 'направления' },
            { id: 'etsy', label: 'Etsy' },
          ]}
          value={tab}
          onChange={setTab}
        />
        {tab === 'ventures' ? (
          <VenturesView />
        ) : (
          <>
        {s && !s.hasKey && (
          <div className="market__key">
            {t.noKey}{' '}
            <Button small onClick={() => useNav.getState().go('settings', {} as never)}>
              {t.toSettings}
            </Button>
          </div>
        )}
        {s?.lastError && <div className="market__err">{t.lastError(s.lastError)}</div>}
        {s?.hasKey && <div className="dim market__sub">{t.watchLine(s.everyMin, s.lastScanAt ? formatDateTime(s.lastScanAt) : null)}</div>}
        <p className="dim market__about">{t.about}</p>

        <div className="row row--wrap market__filters">
          <Chip active={filter === 'all'} onClick={() => setFilter('all')} count={b?.rows.length ?? 0}>
            {t.all}
          </Chip>
          {(['go', 'watch', 'skip'] as const).map((v) => (
            <Chip key={v} active={filter === v} onClick={() => setFilter(v)} count={b?.counts[v] ?? 0}>
              {t.verdicts[v]}
            </Chip>
          ))}
        </div>

        {!b ? (
          <Empty>{ru.common.loading}</Empty>
        ) : !rows.length ? (
          <Empty>{t.empty}</Empty>
        ) : (
          <div className="market__wrap">
            <table className="market__table">
              <thead>
                <tr>
                  {t.cols.map((c) => (
                    <th key={c}>{c}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <Row key={r.id} r={r} onChange={q.reload} />
                ))}
              </tbody>
            </table>
          </div>
        )}

        <div className="market__add">
          <div className="dim">{t.addHint}</div>
          <Textarea rows={3} mono placeholder={t.addPlaceholder} value={lines} onChange={(e) => setLines(e.target.value)} />
          <Button variant="primary" busy={adding} onClick={() => void add()}>
            {t.add}
          </Button>
        </div>
          </>
        )}
      </div>
    </div>
  );
}

export default defineUi({ id: 'market', title: ru.nav.market, sigil: 'diamond', Screen: MarketScreen });
