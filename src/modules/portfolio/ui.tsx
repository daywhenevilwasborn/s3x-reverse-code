import { useState } from 'react';
import { Badge, Button, ConfirmButton, Empty, Input, Panel, ScreenHeader } from '@renderer/components/ui';
import { ru } from '@renderer/i18n/ru';
import { api } from '@renderer/lib/api';
import { cx } from '@renderer/lib/cx';
import { errorText } from '@renderer/lib/errors';
import { formatDateTime } from '@renderer/lib/format';
import { useQuery } from '@renderer/lib/use-query';
import { defineUi, type ScreenProps } from '@renderer/module-types';
import { useNav } from '@renderer/store/nav';
import { notify } from '@renderer/store/ui';
import { portfolioContract, type PortfolioCount, type PortfolioVisit } from './contract';
import './portfolio.css';

const portfolio = api(portfolioContract);
const t = ru.portfolio;

const secText = (s: number): string => (s <= 0 ? '—' : s < 60 ? `${s} с` : `${Math.floor(s / 60)} мин ${s % 60 ? `${s % 60} с` : ''}`.trim());

function Counts({ title, items, empty }: { title: string; items: PortfolioCount[]; empty?: string }) {
  const max = Math.max(1, ...items.map((i) => i.count));
  return (
    <Panel title={title}>
      {items.length === 0 ? (
        <span className="dim">{empty ?? t.none}</span>
      ) : (
        <ul className="pf-counts">
          {items.map((i) => (
            <li key={i.label}>
              <span className="pf-counts__label truncate" title={i.label}>
                {i.label}
              </span>
              <span className="pf-counts__bar">
                <span style={{ width: `${(i.count / max) * 100}%` }} />
              </span>
              <span className="mono">{i.count}</span>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

function VisitRow({ v, open, onOpen, onMine }: { v: PortfolioVisit; open: boolean; onOpen: () => void; onMine: () => void }) {
  const place = [v.city, v.country].filter(Boolean).join(', ');
  const dev = v.device === 'mobile' ? 'телефон' : v.device === 'tablet' ? 'планшет' : v.device ? 'компьютер' : '';
  return (
    <li className={cx('pf-visit', v.matchName && 'pf-visit--match', open && 'pf-visit--open')} onClick={onOpen}>
      <div className="row">
        <span className="mono dim">{formatDateTime(v.at)}</span>
        {v.matchName && <Badge tone="accent">{t.matched(v.matchName)}</Badge>}
        {v.src && <Badge tone="ok">{t.srcBadge(v.src)}</Badge>}
        <span className="truncate grow">{[place, v.org].filter(Boolean).join(' · ') || t.unknownPlace}</span>
        <span className="mono dim">{secText(v.sec)}</span>
      </div>
      {open && (
        <div className="pf-visit__more mono">
          <div>{t.detail.from}: {v.ref || t.direct}</div>
          <div>{t.detail.device}: {[dev, v.os, v.browser].filter(Boolean).join(' · ') || '—'}</div>
          <div>{t.detail.read}: {secText(v.sec)}, {t.detail.scrolled(v.scroll)}</div>
          <div>{t.detail.sections}: {v.seen.length ? v.seen.map((s) => t.sections[s] ?? s).join(', ') : '—'}</div>
          <div>{t.detail.opened}: {v.clicks.length ? v.clicks.join(', ') : '—'}</div>
          <div>{t.detail.lang}: {v.lang || '—'}</div>
          <div className="row" style={{ marginTop: 6 }}>
            <Button
              small
              variant="ghost"
              onClick={(e) => {
                e.stopPropagation();
                onMine();
              }}
            >
              {t.mine.button}
            </Button>
          </div>
        </div>
      )}
    </li>
  );
}

function Watch({ items, onChange }: { items: { id: number; name: string; note: string; visits: number; lastAt: string }[]; onChange: () => void }) {
  const [name, setName] = useState('');
  const [note, setNote] = useState('');
  const add = async () => {
    try {
      await portfolio.watchAdd({ name, note });
      setName('');
      setNote('');
      onChange();
    } catch (e) {
      notify(errorText(e), 'warn');
    }
  };
  return (
    <Panel title={t.watch.title}>
      <p className="dim">{t.watch.hint}</p>
      <div className="row row--wrap">
        <Input style={{ maxWidth: 220 }} placeholder={t.watch.name} value={name} onChange={(e) => setName(e.target.value)} />
        <Input style={{ maxWidth: 260 }} placeholder={t.watch.note} value={note} onChange={(e) => setNote(e.target.value)} />
        <Button small disabled={name.trim().length < 2} onClick={() => void add()}>
          + {ru.common.add}
        </Button>
      </div>
      {items.length > 0 && (
        <ul className="pf-watch">
          {items.map((w) => (
            <li key={w.id} className="row">
              <span className="grow truncate">
                <b>{w.name}</b>
                {w.note && <span className="dim"> · {w.note}</span>}
              </span>
              <span className={cx('mono', w.visits ? 'pf-hot' : 'dim')}>{w.visits ? t.watch.seen(w.visits, formatDateTime(w.lastAt)) : t.watch.notYet}</span>
              <ConfirmButton onConfirm={() => void portfolio.watchRemove({ id: w.id }).then(onChange)}>{ru.common.delete}</ConfirmButton>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

function PortfolioScreen({ params }: ScreenProps) {
  const q = useQuery(() => portfolio.board(), [], ['portfolio']);
  const [open, setOpen] = useState<number | null>(params.id ?? null);
  const [busy, setBusy] = useState(false);
  const b = q.data;
  const sync = async () => {
    setBusy(true);
    try {
      const s = await portfolio.sync();
      if (s.lastError) notify(s.lastError, 'warn');
      q.reload();
    } finally {
      setBusy(false);
    }
  };
  const maxDay = Math.max(1, ...(b?.days ?? []).map((d) => d.views));
  return (
    <div className="screen pf">
      <ScreenHeader
        title={ru.nav.portfolio}
        meta={b ? t.meta(b.totals.today.views, b.totals.week.views, b.totals.all) : undefined}
        actions={
          <>
            <Button small variant="ghost" onClick={() => window.open(b?.url ?? '', '_blank')}>
              {t.openSite}
            </Button>
            <Button small busy={busy} disabled={!b?.sync.configured} onClick={() => void sync()}>
              {t.refresh}
            </Button>
          </>
        }
      />
      <div className="screen__body stack">
        {b && !b.sync.configured && (
          <Panel title={t.setup.title}>
            <p>{t.setup.text}</p>
            <ol className="pf-steps">
              {t.setup.steps.map((s) => (
                <li key={s} className="mono">
                  {s}
                </li>
              ))}
            </ol>
            <Button small onClick={() => useNav.getState().go('settings', { tab: 'secrets' })}>
              {t.setup.toSecrets}
            </Button>
          </Panel>
        )}
        {b?.sync.lastError && <div className="pf-error mono">&gt; {b.sync.lastError}</div>}
        {b && (
          <>
            <div className="pf-tiles">
              <div className="pf-tile">
                <span className="dim">{t.tiles.today}</span>
                <b>{b.totals.today.views}</b>
                <small className="dim">{t.tiles.visitors(b.totals.today.visitors)}</small>
              </div>
              <div className="pf-tile">
                <span className="dim">{t.tiles.week}</span>
                <b>{b.totals.week.views}</b>
                <small className="dim">{t.tiles.visitors(b.totals.week.visitors)}</small>
              </div>
              <div className="pf-tile">
                <span className="dim">{t.tiles.month}</span>
                <b>{b.totals.month.views}</b>
                <small className="dim">{t.tiles.visitors(b.totals.month.visitors)}</small>
              </div>
              <div className="pf-tile">
                <span className="dim">{t.tiles.time}</span>
                <b>{secText(b.totals.medianSec)}</b>
                <small className="dim">{t.tiles.timeHint}</small>
              </div>
              <div className="pf-tile">
                <span className="dim">{t.tiles.contact}</span>
                <b>{b.totals.contactPct}%</b>
                <small className="dim">{t.tiles.contactHint}</small>
              </div>
            </div>
            <Panel title={t.chart}>
              <div className="pf-chart" role="img" aria-label={t.chart}>
                {b.days.map((d) => (
                  <span key={d.day} className="pf-chart__col" title={`${d.day}: ${d.views} · ${t.tiles.visitors(d.visitors)}`}>
                    <span className="pf-chart__bar" style={{ height: `${(d.views / maxDay) * 100}%` }} />
                  </span>
                ))}
              </div>
              <div className="row dim mono pf-chart__axis">
                <span>{b.days[0]?.day.slice(5)}</span>
                <span className="grow" />
                <span>{b.days[b.days.length - 1]?.day.slice(5)}</span>
              </div>
            </Panel>
            <Watch items={b.watch} onChange={q.reload} />
            <div className="pf-grid">
              <Counts title={t.lists.refs} items={b.refs} />
              <Counts title={t.lists.srcs} items={b.srcs} empty={t.lists.srcsEmpty} />
              <Counts title={t.lists.places} items={b.places} />
              <Counts title={t.lists.orgs} items={b.orgs} />
              <Counts title={t.lists.devices} items={b.devices} />
              <Counts title={t.lists.clicks} items={b.clicks} />
            </div>
            <Panel title={t.recent}>
              {b.recent.length === 0 ? (
                <Empty>{b.sync.configured ? t.emptyYet : t.emptySetup}</Empty>
              ) : (
                <ul className="pf-visits">
                  {b.recent.map((v) => (
                    <VisitRow
                      key={v.id}
                      v={v}
                      open={open === v.id}
                      onOpen={() => setOpen(open === v.id ? null : v.id)}
                      onMine={() =>
                        void portfolio
                          .markMine({ id: v.id, mine: true })
                          .then((r) => {
                            notify(t.mine.done(r.changed), 'ok');
                            q.reload();
                          })
                          .catch((e: unknown) => notify(errorText(e), 'warn'))
                      }
                    />
                  ))}
                </ul>
              )}
              <p className="dim pf-foot">
                {b.sync.lastAt ? t.lastSync(formatDateTime(b.sync.lastAt)) : ''} {t.privacy}
              </p>
              <p className="dim pf-foot">
                {t.mine.hint}
                {b.mine > 0 && (
                  <>
                    {' '}
                    {t.mine.hidden(b.mine)}{' '}
                    <button className="link" type="button" onClick={() => void portfolio.unmarkAll().then(q.reload)}>
                      {t.mine.undo}
                    </button>
                  </>
                )}
              </p>
            </Panel>
          </>
        )}
      </div>
    </div>
  );
}

export default defineUi({ id: 'portfolio', title: ru.nav.portfolio, sigil: 'diamond', Screen: PortfolioScreen });
