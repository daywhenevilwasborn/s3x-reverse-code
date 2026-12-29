import { useState } from 'react';
import { shellContract } from '@shared/contracts/core';
import { usemePayout } from '@shared/payout';
import { Badge, Button, Chip, DateInput, Empty, Field, Input, Modal, NumberInput, ScreenHeader, Select, Textarea } from '@renderer/components/ui';
import { uiLocale } from '@renderer/i18n/language';
import { ru } from '@renderer/i18n/ru';
import { api } from '@renderer/lib/api';
import { errorText } from '@renderer/lib/errors';
import { relativeDay, todayKey } from '@renderer/lib/format';
import { useQuery } from '@renderer/lib/use-query';
import { defineUi, type ScreenProps } from '@renderer/module-types';
import { notify } from '@renderer/store/ui';
import { BID_ANSWERS, BID_CURRENCIES, BID_PLATFORMS, BID_STATUSES, SILENT_AFTER_DAYS, bidsContract, type Bid, type BidAnswer, type BidCurrency, type BidPlatform, type BidStatus, type NoticesResult } from './contract';
import { useArrival, useChanged } from '@renderer/lib/use-changed';
import './bids.css';

const bids = api(bidsContract);
const shell = api(shellContract);

interface Form {
  title: string;
  platform: BidPlatform;
  client: string;
  url: string;
  price: number;
  currency: BidCurrency;
  days: number | null;
  sentOn: string;
  notes: string;
  answer: BidAnswer;
  answerWhy: string;
}

const blank = (): Form => ({ title: '', platform: 'useme', client: '', url: '', price: 0, currency: 'PLN', days: null, sentOn: todayKey(), notes: '', answer: '', answerWhy: '' });

const money = (n: number, cur: string) => `${Math.round(n).toLocaleString(uiLocale())} ${cur}`;

const tone = (s: BidStatus): 'ok' | 'warn' | 'accent' | 'default' => (s === 'won' ? 'ok' : s === 'chosen' ? 'accent' : s === 'lost' ? 'warn' : 'default');

function BidModal({ open, bid, onClose }: { open: boolean; bid: Bid | null; onClose: () => void }) {
  const [f, setF] = useState<Form>(blank());
  // opening the modal (or switching to another bid) fills the form from that bid, or blank for a new one
  if (useChanged(open ? (bid ?? 'new') : null, true) && open) {
    setF(bid ? { title: bid.title, platform: bid.platform, client: bid.client, url: bid.url, price: bid.price, currency: bid.currency, days: bid.days, sentOn: bid.sentOn, notes: bid.notes, answer: bid.answer, answerWhy: bid.answerWhy } : blank());
  }
  if (!open) return null;
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((p) => ({ ...p, [k]: v }));
  const payout = f.platform === 'useme' && f.currency === 'PLN' && f.price > 0 ? usemePayout(f.price) : null;

  const save = async () => {
    try {
      if (bid) await bids.update({ id: bid.id, patch: f });
      else await bids.create(f);
      notify(ru.common.saved, 'ok');
      onClose();
    } catch (error) {
      notify(errorText(error), 'warn');
    }
  };

  return (
    <Modal open title={bid ? ru.bids.edit : ru.bids.add} onClose={onClose} footer={<Button variant="primary" disabled={!f.title.trim()} onClick={() => void save()}>{ru.common.save}</Button>}>
      <div className="stack">
        <Field label={ru.bids.fields.title}>
          <Input value={f.title} autoFocus onChange={(e) => set('title', e.target.value)} />
        </Field>
        <div className="grid-2">
          <Field label={ru.bids.fields.platform}>
            <Select value={f.platform} options={BID_PLATFORMS.map((p) => ({ value: p, label: ru.bids.platforms[p] ?? p }))} onChange={(v) => set('platform', v)} />
          </Field>
          <Field label={ru.bids.fields.client}>
            <Input value={f.client} onChange={(e) => set('client', e.target.value)} />
          </Field>
        </div>
        <Field label={ru.bids.fields.url}>
          <Input mono placeholder="https://" value={f.url} onChange={(e) => set('url', e.target.value)} />
        </Field>
        <div className="grid-3">
          <Field label={ru.bids.fields.price}>
            <NumberInput value={f.price} onChange={(n) => set('price', n ?? 0)} />
          </Field>
          <Field label={ru.bids.fields.currency}>
            <Select value={f.currency} options={BID_CURRENCIES.map((c) => ({ value: c, label: c }))} onChange={(v) => set('currency', v)} />
          </Field>
          <Field label={ru.bids.fields.days}>
            <NumberInput value={f.days ?? 0} onChange={(n) => set('days', n && n > 0 ? n : null)} />
          </Field>
        </div>
        {payout && (
          <div className="mono dim">
            {ru.bids.payout(money(payout.commission, 'PLN'), money(payout.tax, 'PLN'), money(payout.net, 'PLN'))}
          </div>
        )}
        <Field label={ru.bids.fields.sentOn}>
          <DateInput value={f.sentOn} onChange={(v) => set('sentOn', v)} />
        </Field>
        <div className="grid-2">
          <Field label={ru.bids.fields.answer}>
            <Select value={f.answer} options={BID_ANSWERS.map((a) => ({ value: a, label: ru.bids.answers[a] ?? a }))} onChange={(v) => set('answer', v)} />
          </Field>
          <Field label={ru.bids.fields.answerWhy}>
            <Input value={f.answerWhy} onChange={(e) => set('answerWhy', e.target.value)} />
          </Field>
        </div>
        <Field label={ru.bids.fields.notes}>
          <Textarea rows={3} value={f.notes} onChange={(e) => set('notes', e.target.value)} />
        </Field>
      </div>
    </Modal>
  );
}

const USEME_NOTICES = 'https://useme.com/pl/notifications/nots/jobs-offers/';
const USEME_CLOSED = 'https://useme.com/pl/dashboard/offers/closed/';

/** Useme lets in only a person's browser: the owner opens his notifications there and pastes the page here. */
function NoticesModal({ onClose }: { onClose: () => void }) {
  const [result, setResult] = useState<NoticesResult | null>(null);
  const [busy, setBusy] = useState(false);
  const t = ru.bids.notices;
  const said = (e: unknown) => notify(errorText(e), 'warn');
  const read = (pasted: string) => {
    if (!pasted.trim()) return;
    setBusy(true);
    bids.closeByNotices({ pasted }).then(setResult).catch(said).finally(() => setBusy(false));
  };
  const undo = (r: NoticesResult) =>
    void bids
      .reopen({ undo: r.undo })
      .then((n) => {
        setResult(null);
        notify(ru.bids.reopened(n));
      })
      .catch(said);
  return (
    <Modal open title={t.title} onClose={onClose}>
      <div className="stack">
        <p className="muted" style={{ margin: 0 }}>{t.why}</p>
        <div className="row row--wrap" style={{ gap: 8 }}>
          <Button variant="primary" onClick={() => void shell.openExternal({ url: USEME_NOTICES }).catch(said)}>{t.open} ↗</Button>
          <Button onClick={() => void shell.openExternal({ url: USEME_CLOSED }).catch(said)}>{t.openList} ↗</Button>
        </div>
        <p className="muted" style={{ margin: 0 }}>{t.how}</p>
        <Textarea
          rows={2}
          value=""
          readOnly={busy}
          autoFocus
          placeholder={t.paste}
          onChange={() => undefined}
          onPaste={(e) => {
            e.preventDefault();
            // copied HTML keeps the exact day of every notice, plain text only «2 dni temu»
            read(e.clipboardData.getData('text/html') || e.clipboardData.getData('text/plain'));
          }}
        />
        {result && (
          <div className="stack">
            <div className="mono">{result.notices ? ru.bids.noticesSaid(result) : t.none}</div>
            {result.closed.map((c) => (
              <div key={c.id} className="dim">{c.title}</div>
            ))}
            {result.unknown.length > 0 && (
              <div>
                <div className="warn">{t.unknown}</div>
                {result.unknown.map((title, i) => (
                  <div key={i} className="dim">{title}</div>
                ))}
              </div>
            )}
            {result.undo.length > 0 && (
              <div>
                <Button small variant="ghost" onClick={() => undo(result)}>{t.undo}</Button>
              </div>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}

function BidsScreen({ params }: ScreenProps) {
  const [filter, setFilter] = useState<BidStatus[]>([]);
  const [editing, setEditing] = useState<Bid | null>(null);
  const [adding, setAdding] = useState(false);
  const list = useQuery(() => bids.list(filter.length ? { statuses: filter } : {}), [filter.join()], ['bids']);
  const summary = useQuery(() => bids.summary(), [], ['bids']);
  const items = list.data ?? [];
  const [checking, setChecking] = useState(false);
  const [pasting, setPasting] = useState(false);
  const checkClosed = () => {
    setChecking(true);
    bids
      .checkClosed()
      .then((r) => {
        if (r.walled) setPasting(true);
        else notify(ru.bids.closedResult(r), r.suspicious || r.stopped ? 'warn' : r.closed.length ? 'ok' : undefined);
      })
      .catch((e: unknown) => notify(errorText(e), 'warn'))
      .finally(() => setChecking(false));
  };

  // a bid asked for by navigation opens once the list is there (and only once, not on every reload)
  const [wantedId, setWantedId] = useState<number | null>(null);
  if (useArrival(params)) {
    if (params.action === 'create') setAdding(true);
    setWantedId(params.id ?? null);
  }
  if (wantedId !== null && list.data) {
    setEditing(list.data.find((b) => b.id === wantedId) ?? null);
    setWantedId(null);
  }

  const setStatus = (bid: Bid, status: BidStatus) => void bids.update({ id: bid.id, patch: { status } }).catch((e: unknown) => notify(errorText(e), 'warn'));
  // the client wrote back: the earliest sign the offer worked (counted in Исходы); a second press takes the mark away
  const setReplied = (bid: Bid) => void bids.update({ id: bid.id, patch: { repliedOn: bid.repliedOn ? null : todayKey() } }).catch((e: unknown) => notify(errorText(e), 'warn'));
  const remove = (bid: Bid) => void bids.remove({ id: bid.id }).then(() => notify(ru.common.deleted)).catch((e: unknown) => notify(errorText(e), 'warn'));

  return (
    <div className="screen">
      <ScreenHeader
        title={ru.bids.title}
        meta={summary.data ? ru.bids.meta(summary.data.waiting, summary.data.silent, Math.round(summary.data.waitingNet), Math.round(summary.data.wonNet)) : undefined}
        actions={
          <div className="row" style={{ gap: 8 }}>
            <Button busy={checking} onClick={checkClosed}>
              {ru.bids.checkClosed}
            </Button>
            <Button variant="primary" onClick={() => setAdding(true)}>
              + {ru.bids.add}
            </Button>
          </div>
        }
      />
      <div className="screen__toolbar">
        <div className="chips">
          {BID_STATUSES.map((s) => (
            <Chip key={s} active={filter.includes(s)} onClick={() => setFilter((v) => (v.includes(s) ? v.filter((x) => x !== s) : [...v, s]))}>
              {ru.bids.statuses[s]}
            </Chip>
          ))}
        </div>
      </div>
      <div className="screen__body screen__body--flush">
        {list.data && items.length === 0 ? (
          <div style={{ padding: 'var(--space-4) var(--space-5)' }}>
            <Empty>{ru.bids.empty}</Empty>
          </div>
        ) : (
          <table className="table bids">
            <thead>
              <tr>
                <th>{ru.bids.columns.title}</th>
                <th>{ru.bids.columns.platform}</th>
                <th>{ru.bids.columns.price}</th>
                <th>{ru.bids.columns.net}</th>
                <th>{ru.bids.columns.sent}</th>
                <th>{ru.bids.columns.status}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {items.map((b) => {
                const silent = b.status === 'sent' && (b.waitingDays ?? 0) >= SILENT_AFTER_DAYS;
                return (
                  <tr key={b.id} onClick={() => setEditing(b)}>
                    <td>
                      <b>{b.title}</b>
                      {b.client && <span className="dim"> · {b.client}</span>}
                      {b.answer && <div className="muted">{ru.bids.answers[b.answer]}{b.answerWhy ? `: ${b.answerWhy}` : ''}</div>}
                    </td>
                    <td className="muted">{ru.bids.platforms[b.platform]}</td>
                    <td className="mono">{money(b.price, b.currency)}</td>
                    <td className="mono dim">{b.netEstimate !== null ? `≈ ${money(b.netEstimate, 'PLN')}` : '—'}</td>
                    <td className={silent ? 'mono warn' : 'mono dim'}>
                      {relativeDay(b.sentOn)}
                      {silent ? ` · ${ru.bids.silent}` : ''}
                    </td>
                    <td onClick={(e) => e.stopPropagation()}>
                      <div className="row row--wrap" style={{ gap: 6 }}>
                        <Badge tone={tone(b.status)}>{ru.bids.statuses[b.status]}</Badge>
                        {b.status !== 'withdrawn' && (
                          <Button small variant={b.repliedOn ? 'primary' : 'ghost'} title={ru.bids.repliedHint} onClick={() => setReplied(b)}>
                            {ru.bids.replied}
                          </Button>
                        )}
                        {b.status === 'sent' && <Button small variant="ghost" onClick={() => setStatus(b, 'chosen')}>{ru.bids.statuses.chosen}</Button>}
                        {(b.status === 'sent' || b.status === 'chosen') && <Button small variant="ghost" onClick={() => setStatus(b, 'lost')}>{ru.bids.statuses.lost}</Button>}
                        {b.status === 'chosen' && <Button small variant="ghost" onClick={() => setStatus(b, 'won')}>{ru.bids.statuses.won}</Button>}
                        {b.status === 'lost' && <Button small variant="ghost" onClick={() => setStatus(b, 'sent')}>{ru.bids.statuses.sent}</Button>}
                      </div>
                    </td>
                    <td onClick={(e) => e.stopPropagation()}>
                      <div className="row" style={{ gap: 6 }}>
                        {b.url && <Button small onClick={() => void shell.openExternal({ url: b.url }).catch((e: unknown) => notify(errorText(e), 'warn'))}>↗</Button>}
                        <Button small variant="ghost" onClick={() => remove(b)}>×</Button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
      {pasting && <NoticesModal onClose={() => setPasting(false)} />}
      <BidModal open={adding || editing !== null} bid={editing} onClose={() => { setAdding(false); setEditing(null); }} />
    </div>
  );
}

export default defineUi({ id: 'bids', title: ru.nav.bids, sigil: 'diamond', Screen: BidsScreen });
