import { useRef, useState } from 'react';
import { shellContract } from '@shared/contracts/core';
import { settingsContract } from '@modules/settings/contract';
import { Badge, Button, Empty, Field, Input, NumberInput, Panel, ScreenHeader, Select, Tabs } from '@renderer/components/ui';
import { uiLocale } from '@renderer/i18n/language';
import { ru } from '@renderer/i18n/ru';
import { api } from '@renderer/lib/api';
import { errorText } from '@renderer/lib/errors';
import { useQuery } from '@renderer/lib/use-query';
import { useSwapIn } from '@renderer/lib/swap';
import { defineUi } from '@renderer/module-types';
import { useApp } from '@renderer/store/app';
import { notify } from '@renderer/store/ui';
import { siteContract, TICKET_KINDS, type SiteCoupon, type SiteTicket } from './contract';
import Coupon, { type CouponStock } from './preview/Coupon';
import PassCard from './preview/PassCard';
import Ticket from './preview/Ticket';
import { useNow } from '@renderer/lib/use-now';

const site = api(siteContract);
const shell = api(shellContract);
const settingsApi = api(settingsContract);

const attempt = (fn: () => Promise<unknown>) => void fn().catch((e: unknown) => notify(errorText(e), 'warn'));
const STOCKS: CouponStock[] = ['thermal', 'carbon', 'kraft'];
const HOLDER = /^S3X-\d{6}$/;

const untilText = (iso: string): string => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString('en-GB').replace(/\//g, '.');
};

function dayTime(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString(uiLocale(), { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
}

/** One pinned holder: the pass card as on the site, and what the profile says. */
function HolderCard({ designation, siteUrl, onRemove }: { designation: string; siteUrl: string; onRemove: () => void }) {
  const z = ru.site;
  const profile = useQuery(() => site.profile({ designation }), [designation, siteUrl], ['site']);
  const p = profile.data;
  return (
    <div className="stack" style={{ width: 360 }}>
      {profile.error ? (
        <div className="stack">
          <div className="mono">{designation}</div>
          <div className="err mono">{errorText(profile.error)}</div>
        </div>
      ) : !p ? (
        <Empty>{ru.common.loading}</Empty>
      ) : (
        <>
          <PassCard designation={p.designation} nickname={p.nickname} issued={untilText(p.createdAt)} signature={p.signature} qrUrl={`${siteUrl}/u/${p.designation}`} />
          <div className="row" style={{ gap: 12, alignItems: 'flex-start' }}>
            {p.avatarData ? <img src={p.avatarData} alt="" width={56} height={56} style={{ borderRadius: 9999, objectFit: 'cover' }} /> : null}
            <div className="stack stack--tight">
              <div>
                <b>{p.nickname}</b> <span className="dim mono">{p.designation}</span>
              </div>
              {p.bio && <div className="dim">{p.bio}</div>}
              <div className="row row--wrap">
                {p.reserved && <Badge tone="warn">{z.reserved}</Badge>}
                {p.passPublic && <Badge>{z.passPublic}</Badge>}
                {p.fragments.map((f) => (
                  <Badge key={`${f.type}:${f.value}`} title={f.type}>
                    {f.value}
                  </Badge>
                ))}
              </div>
            </div>
          </div>
        </>
      )}
      <div>
        <Button small variant="ghost" onClick={onRemove}>
          {z.unpin}
        </Button>
      </div>
    </div>
  );
}

function CardsTab({ siteUrl, up, hasSecret }: { siteUrl: string; up: boolean; hasSecret: boolean }) {
  const z = ru.site;
  const holders = useApp((s) => s.settings?.reverse.siteHolders ?? []);
  const [draft, setDraft] = useState('');
  const save = (next: string[]) =>
    attempt(async () => {
      await settingsApi.update({ section: 'reverse', patch: { siteHolders: next } });
      await useApp.getState().reloadSettings();
    });
  const add = () => {
    const v = draft.trim().toUpperCase();
    if (!HOLDER.test(v) || holders.includes(v)) return;
    save([...holders, v]);
    setDraft('');
  };
  if (!up) return <Empty>{z.needUp}</Empty>;
  if (!hasSecret) return <Empty>{z.noSecret}</Empty>;
  return (
    <div className="stack">
      <div className="row">
        <Input mono style={{ width: 150 }} placeholder={z.holder} value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} />
        <Button small disabled={!HOLDER.test(draft.trim().toUpperCase())} onClick={add}>
          {z.pin}
        </Button>
        <span className="dim mono">{z.cardHint}</span>
      </div>
      <div className="row row--wrap" style={{ gap: 36, alignItems: 'flex-start' }}>
        {holders.map((h) => (
          <HolderCard key={h} designation={h} siteUrl={siteUrl} onRemove={() => save(holders.filter((x) => x !== h))} />
        ))}
      </div>
      {holders.length === 0 && <Empty>{z.noHolders}</Empty>}
    </div>
  );
}

const ticketDate = (iso: string): string => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString('en-GB').replace(/\//g, '.');
};

function TicketsTab({ up, hasSecret }: { up: boolean; hasSecret: boolean }) {
  const now = useNow(60_000);
  const z = ru.site;
  const [holder, setHolder] = useState('');
  const [collection, setCollection] = useState('collection-01');
  const [entry, setEntry] = useState('');
  const [kind, setKind] = useState<(typeof TICKET_KINDS)[number]>('ORDER TICKET');
  const issued = useQuery(() => (up && hasSecret ? site.tickets({}) : Promise.resolve({ tickets: [] as SiteTicket[] })), [up, hasSecret], ['site', 'actions']);

  const ready = HOLDER.test(holder.trim().toUpperCase()) && collection.trim().length > 0 && entry.trim().length > 0;
  const queue = (p: { designation: string; collection: string; entry: string; kind: (typeof TICKET_KINDS)[number] }) =>
    attempt(async () => {
      await site.proposeTicket(p);
      notify(z.queued, 'ok');
    });
  const state = (t: SiteTicket): string =>
    [t.giftPending ? z.stateGift : '', t.tornAt ? z.stateTorn : '', t.confirmedAt ? z.stateConfirmed : t.deliveredAt ? z.stateDelivered : ''].filter(Boolean).join(' · ') || '—';

  return (
    <div className="row row--wrap" style={{ gap: 36, alignItems: 'flex-start' }}>
      <div className="stack" style={{ width: 340 }}>
        <Panel title={z.newTicket}>
          <div className="stack">
            <Field label={z.holderLabel}>
              <Input mono placeholder={z.holder} value={holder} onChange={(e) => setHolder(e.target.value)} />
            </Field>
            <Field label={z.ticketKind}>
              <Select value={kind} options={TICKET_KINDS.map((k) => ({ value: k, label: k }))} onChange={setKind} />
            </Field>
            <Field label={z.collection}>
              <Input mono value={collection} onChange={(e) => setCollection(e.target.value)} />
            </Field>
            <Field label={z.entry}>
              <Input value={entry} maxLength={120} placeholder="Collection 01 · Drop" onChange={(e) => setEntry(e.target.value)} />
            </Field>
            <div className="dim mono">&gt; {z.ticketCodeNote}</div>
            <div>
              <Button variant="primary" disabled={!ready || !up || !hasSecret} onClick={() => queue({ designation: holder, collection, entry, kind })}>
                {z.queue}
              </Button>
            </div>
          </div>
        </Panel>
      </div>
      <div className="stack" style={{ alignItems: 'center' }}>
        <div className="caps dim">{z.ticketPreview}</div>
        <Ticket kind={kind} number="T-000000" holder={holder.trim().toUpperCase() || 'S3X-000000'} entry={entry || 'Collection 01 · Drop'} date={ticketDate(new Date(now).toISOString())} code="XXXX-XXXX" width={280} />
      </div>
      <div className="stack" style={{ flex: 1, minWidth: 260 }}>
        <div className="caps dim">{z.issuedTickets}</div>
        {!up ? (
          <Empty>{z.needUp}</Empty>
        ) : issued.data && issued.data.tickets.length === 0 ? (
          <Empty>{z.noTickets}</Empty>
        ) : (
          <div className="row row--wrap" style={{ gap: 28, alignItems: 'flex-start' }}>
            {(issued.data?.tickets ?? []).map((t) => (
              <div key={t.number} className="stack stack--tight" style={{ width: 220 }}>
                <Ticket kind={t.kind} number={t.number} holder={t.holder ?? t.purchaser} entry={t.entry} date={ticketDate(t.createdAt)} code={t.code} torn={!!t.tornAt} confirmed={!!t.confirmedAt} width={220} />
                <span className="dim mono">
                  {t.holder ?? '—'}
                  {t.nickname ? ` · ${t.nickname}` : ''} · {t.collection}
                </span>
                <span className="dim mono">{state(t)}</span>
                <div>
                  <Button small variant="ghost" title={z.reissueHint} disabled={!t.holder} onClick={() => t.holder && queue({ designation: t.holder, collection: t.collection, entry: t.entry, kind: TICKET_KINDS.find((k) => k === t.kind) ?? 'ORDER TICKET' })}>
                    {z.reissue}
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function CouponsTab({ up, hasSecret }: { up: boolean; hasSecret: boolean }) {
  const now = useNow(60_000);
  const z = ru.site;
  const [holder, setHolder] = useState('');
  const [stock, setStock] = useState<CouponStock>('thermal');
  const [title, setTitle] = useState('');
  const [detail, setDetail] = useState('');
  const [days, setDays] = useState<number | null>(90);
  const issued = useQuery(() => (up && hasSecret ? site.coupons({}) : Promise.resolve({ coupons: [] as SiteCoupon[] })), [up, hasSecret], ['site', 'actions']);

  const until = new Date(now + (days ?? 90) * 86_400_000).toISOString();
  const ready = HOLDER.test(holder.trim().toUpperCase()) && title.trim().length > 0;
  const queue = () =>
    attempt(async () => {
      await site.proposeCoupon({ designation: holder, title, ...(detail.trim() ? { detail } : {}), stock, ...(days ? { days } : {}) });
      notify(z.queued, 'ok');
    });

  return (
    <div className="row row--wrap" style={{ gap: 36, alignItems: 'flex-start' }}>
      <div className="stack" style={{ width: 340 }}>
        <Panel title={z.newCoupon}>
          <div className="stack">
            <Field label={z.holderLabel}>
              <Input mono placeholder={z.holder} value={holder} onChange={(e) => setHolder(e.target.value)} />
            </Field>
            <Field label={z.paper}>
              <Select value={stock} options={STOCKS.map((s) => ({ value: s, label: z.stocks[s] ?? s }))} onChange={setStock} />
            </Field>
            <Field label={z.couponTitle}>
              <Input value={title} maxLength={80} placeholder="-15% ON THE NEXT ORDER" onChange={(e) => setTitle(e.target.value)} />
            </Field>
            <Field label={z.detail}>
              <Input value={detail} maxLength={200} onChange={(e) => setDetail(e.target.value)} />
            </Field>
            <Field label={z.days}>
              <NumberInput value={days} onChange={setDays} />
            </Field>
            <div className="dim mono">&gt; {z.codeNote}</div>
            <div>
              <Button variant="primary" disabled={!ready || !up || !hasSecret} onClick={queue}>
                {z.queue}
              </Button>
            </div>
          </div>
        </Panel>
      </div>
      <div className="stack" style={{ alignItems: 'center' }}>
        <div className="caps dim">{z.preview}</div>
        <Coupon stock={stock} title={title || '-15% ON THE NEXT ORDER'} {...(detail.trim() ? { detail } : {})} code="XXXX-XXXX" until={untilText(until)} number="C-000000" />
      </div>
      <div className="stack" style={{ flex: 1, minWidth: 260 }}>
        <div className="caps dim">{z.issued}</div>
        {!up ? (
          <Empty>{z.needUp}</Empty>
        ) : issued.data && issued.data.coupons.length === 0 ? (
          <Empty>{z.noCoupons}</Empty>
        ) : (
          <div className="row row--wrap" style={{ gap: 28, alignItems: 'flex-start' }}>
            {(issued.data?.coupons ?? []).map((c) => (
              <div key={c.number} className="stack stack--tight" style={{ alignItems: 'center' }}>
                <Coupon stock={c.stock} title={c.title} {...(c.detail ? { detail: c.detail } : {})} code={c.code} until={untilText(c.validUntil)} number={c.number} used={!!c.usedAt || new Date(c.validUntil).getTime() < now} />
                <span className="dim mono">
                  {c.holder} · {c.nickname}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function Actions() {
  const z = ru.site;
  const [holder, setHolder] = useState('');
  const [collection, setCollection] = useState('collection-01');
  const [entry, setEntry] = useState('');
  const [number, setNumber] = useState<number | null>(null);
  const queued = () => notify(z.queued, 'ok');
  return (
    <Panel title={z.actions}>
      <div className="stack">
        <div className="dim mono">&gt; {z.actionsIntro}</div>
        <Field label={z.ticket}>
          <div className="row row--wrap">
            <Input mono style={{ width: 130 }} placeholder={z.holder} value={holder} onChange={(e) => setHolder(e.target.value)} />
            <Input mono style={{ width: 170 }} placeholder={z.collection} value={collection} onChange={(e) => setCollection(e.target.value)} />
            <Input style={{ width: 220 }} placeholder={z.entry} value={entry} onChange={(e) => setEntry(e.target.value)} />
            <Button small disabled={!holder || !collection || !entry} onClick={() => attempt(async () => { await site.proposeTicket({ designation: holder, collection, entry }); queued(); })}>
              {z.queue}
            </Button>
          </div>
        </Field>
        <Field label={z.deliver}>
          <div className="row row--wrap">
            <NumberInput value={number} onChange={setNumber} />
            <span className="dim mono">{z.number}</span>
            <Button small disabled={!number} onClick={() => attempt(async () => { await site.proposeDeliver({ number: number ?? 1 }); queued(); })}>
              {z.queue}
            </Button>
          </div>
        </Field>
      </div>
    </Panel>
  );
}

type Tab = 'site' | 'cards' | 'tickets' | 'coupons';

function SiteScreen() {
  const z = ru.site;
  const status = useQuery(() => site.status(), [], ['site', 'settings']);
  const [tab, setTab] = useState<Tab>('site');
  const [hours, setHours] = useState<number | null>(72);
  const [busy, setBusy] = useState(false);
  const s = status.data;
  const users = useQuery(
    () => (s?.up && s.hasSecret ? site.newUsers({ sinceHours: hours ?? 72 }) : Promise.resolve({ users: [] })),
    [s?.up, s?.hasSecret, hours],
    ['site'],
  );

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
      status.reload();
    } catch (error) {
      notify(errorText(error), 'warn');
    } finally {
      setBusy(false);
    }
  };

  // the tab's content comes in from the side its tab lies on (lib/swap.ts)
  const swapRef = useRef<HTMLDivElement>(null);
  useSwapIn(swapRef, tab, ['site', 'cards', 'tickets', 'coupons']);
  return (
    <div className="screen" ref={swapRef}>
      <ScreenHeader title={z.title} actions={<Button small variant="ghost" onClick={() => { status.reload(); users.reload(); }}>{z.refresh}</Button>} />
      <div className="screen__toolbar">
        <Tabs
          tabs={[
            { id: 'site' as Tab, label: z.tabs.site },
            { id: 'cards' as Tab, label: z.tabs.cards },
            { id: 'tickets' as Tab, label: z.tabs.tickets },
            { id: 'coupons' as Tab, label: z.tabs.coupons },
          ]}
          value={tab}
          onChange={setTab}
        />
      </div>
      <div key={tab} className="screen__body">
        {tab === 'cards' && <CardsTab siteUrl={s?.url ?? ''} up={!!s?.up} hasSecret={!!s?.hasSecret} />}
        {tab === 'tickets' && <TicketsTab up={!!s?.up} hasSecret={!!s?.hasSecret} />}
        {tab === 'coupons' && <CouponsTab up={!!s?.up} hasSecret={!!s?.hasSecret} />}
        {tab === 'site' && (
          <div className="stack">
            <Panel title={z.status}>
              <div className="stack">
                <div className="row row--wrap">
                  <Badge tone={s?.up ? 'ok' : 'warn'}>{s?.up ? z.up : z.down}</Badge>
                  {s?.running && <Badge>{z.startedHere}</Badge>}
                  <span className="mono dim">{s?.url}</span>
                </div>
                <div className="row row--wrap">
                  {!s?.up && (
                    <Button variant="primary" busy={busy} disabled={!s?.canStart} onClick={() => void run(() => site.start())}>
                      {z.start}
                    </Button>
                  )}
                  {s?.running && (
                    <Button busy={busy} onClick={() => void run(() => site.stop())}>
                      {z.stop}
                    </Button>
                  )}
                  {s?.up && s.url && <Button onClick={() => attempt(() => shell.openExternal({ url: s.url }))}>{z.open}</Button>}
                  <Button variant="ghost" onClick={() => attempt(async () => { await site.chooseDir(); status.reload(); })}>
                    {z.chooseDir}
                  </Button>
                </div>
                {s && !s.canStart && <div className="dim mono">{z.noDir}</div>}
                {s && !s.hasSecret && <div className="dim mono">{z.noSecret}</div>}
              </div>
            </Panel>

            <Panel
              title={z.users}
              actions={
                <span className="row">
                  <span className="dim mono" style={{ whiteSpace: 'nowrap' }}>{z.hours}</span>
                  <NumberInput value={hours} onChange={setHours} />
                </span>
              }
            >
              {!s?.up ? (
                <Empty>{z.needUp}</Empty>
              ) : !s.hasSecret ? (
                <Empty>{z.noSecret}</Empty>
              ) : users.data && users.data.users.length === 0 ? (
                <Empty>{z.noUsers}</Empty>
              ) : (
                <div className="stack stack--tight">
                  {(users.data?.users ?? []).map((u) => (
                    <div key={u.designation} className="row" style={{ justifyContent: 'space-between' }}>
                      <span>
                        <span className="mono">{u.designation}</span> · {u.nickname}
                      </span>
                      <span className="dim mono">{dayTime(u.createdAt)}</span>
                    </div>
                  ))}
                </div>
              )}
            </Panel>

            {s?.up && s.hasSecret && <Actions />}
          </div>
        )}
      </div>
    </div>
  );
}

export default defineUi({ id: 'site', title: ru.nav.site, sigil: 'diamond', Screen: SiteScreen });
