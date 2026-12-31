import { useState } from 'react';
import { shellContract } from '@shared/contracts/core';
import { Badge, Button, Chip, Empty, Field, Input, Modal, NumberInput, ScreenHeader, Select, Textarea, Toggle } from '@renderer/components/ui';
import { ru } from '@renderer/i18n/ru';
import { api } from '@renderer/lib/api';
import { cx } from '@renderer/lib/cx';
import { errorText } from '@renderer/lib/errors';
import { useQuery } from '@renderer/lib/use-query';
import { defineUi, type ScreenProps } from '@renderer/module-types';
import { notify } from '@renderer/store/ui';
import { FirmButton, FirmLine, FirmModal, useFirmCheck } from '@modules/osint/ui-api';
import { gigsContract, GIG_STATUSES, NO_REDDIT_KEY, type Gig, type GigStatus } from './contract';

const gigs = api(gigsContract);
const shell = api(shellContract);

const attempt = (fn: () => Promise<unknown>) => void fn().catch((e: unknown) => notify(errorText(e), 'warn'));

function ago(iso: string | null): string {
  if (!iso) return '—';
  const hours = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 3_600_000));
  if (hours < 1) return ru.gigs.justNow;
  if (hours < 48) return ru.gigs.hoursAgo(hours);
  return ru.gigs.daysAgo(Math.round(hours / 24));
}

/** The first draft of an offer for a Useme order; the owner sends it on the board himself, then records it here. */
function OfferModal({ gig, onClose }: { gig: Gig; onClose: () => void }) {
  const z = ru.gigs.offer;
  const draft = useQuery(() => gigs.draft({ id: gig.id }), [gig.id], ['gigs']);
  const [text, setText] = useState<string | null>(null);
  const [price, setPrice] = useState<number | null>(null);
  const [days, setDays] = useState<number | null>(null);
  const d = draft.data;
  const shownText = text ?? d?.text ?? '';
  const shownPrice = price ?? d?.price ?? 0;
  const shownDays = days ?? d?.days ?? 7;
  return (
    <Modal
      open
      wide
      title={`${z.title} · ${gig.title.slice(0, 70)}`}
      onClose={onClose}
      footer={
        <>
          <Button small variant="ghost" onClick={() => attempt(() => shell.openExternal({ url: gig.url }))}>
            {z.open}
          </Button>
          <Button small onClick={() => attempt(() => shell.copyText({ text: shownText }).then(() => notify(ru.common.copied, 'ok')))}>
            {z.copy}
          </Button>
          <Button
            disabled={!d || shownPrice <= 0}
            onClick={() =>
              attempt(async () => {
                await gigs.apply({ id: gig.id, price: shownPrice, days: Math.max(1, shownDays), notes: '' });
                notify(z.sentDone, 'ok');
                onClose();
              })
            }
          >
            {z.sent}
          </Button>
        </>
      }
    >
      <div className="stack">
        <div className="dim mono">&gt; {z.hint}</div>
        {d && (
          <div className="row row--wrap" style={{ gap: 8 }}>
            <Badge tone="accent">{z.kinds[d.kind] ?? d.kind}</Badge>
            <span className="mono dim">{z.month(d.sentThisMonth)}</span>
            {d.todo.length > 0 && <span className="mono warn">{z.todo(d.todo.join('; '))}</span>}
          </div>
        )}
        <div className="row row--wrap" style={{ gap: 12 }}>
          <Field label={z.price}>
            <NumberInput value={shownPrice} min={0} onChange={(v) => setPrice(v ?? 0)} />
          </Field>
          <Field label={z.days}>
            <NumberInput value={shownDays} min={1} onChange={(v) => setDays(v ?? 7)} />
          </Field>
        </div>
        <Textarea mono rows={18} value={shownText} onChange={(e) => setText(e.target.value)} />
      </div>
    </Modal>
  );
}

/** «Не берём»: the reason is what the next orders are judged by, so it is asked for, not demanded. */
function RefuseModal({ gig, onClose }: { gig: Gig; onClose: () => void }) {
  const z = ru.gigs.verdict;
  const [why, setWhy] = useState('');
  const save = () => attempt(() => gigs.answer({ id: gig.id, answer: 'no', why: why.trim() }).then(onClose));
  return (
    <Modal open title={z.whyTitle} onClose={onClose} footer={<Button onClick={save}>{z.no}</Button>}>
      <div className="stack">
        <b>{gig.title}</b>
        <Input autoFocus value={why} maxLength={400} placeholder={z.whyPlaceholder} onChange={(e) => setWhy(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && save()} />
        <div className="dim">{z.whyHint}</div>
      </div>
    </Modal>
  );
}

/** What was thought of an order read in full, and the owner's answer. */
function VerdictLine({ gig }: { gig: Gig }) {
  const v = gig.verdict;
  if (!v) return null;
  const z = ru.gigs.verdict;
  return (
    <div className="row row--wrap" style={{ gap: 8, maxWidth: 820 }}>
      <Badge tone={v.fit ? 'ok' : 'default'}>{v.fit ? z.fits : z.misses}</Badge>
      <span style={{ flex: '1 1 260px' }}>{v.why}</span>
      {v.price !== null && v.days !== null && <span className="mono">{z.ask(v.price, v.days)}</span>}
      {v.answer && (
        <Badge tone={v.answer === 'yes' ? 'ok' : 'warn'}>
          {z.said[v.answer]}
          {v.answerWhy ? `: ${v.answerWhy}` : ''}
        </Badge>
      )}
    </div>
  );
}

function GigRow({ gig, label, firm, onStatus, onOffer, onRefuse }: { gig: Gig; label: string; firm: ReturnType<typeof useFirmCheck>; onStatus: (status: GigStatus) => void; onOffer: () => void; onRefuse: () => void }) {
  const z = ru.gigs;
  // an order that suits us and waits for his word shows only that choice, not the general buttons
  const mark = firm.markOf(gig.id);
  const asks = gig.verdict?.fit === true && !gig.verdict.answer && !gig.bid && gig.status !== 'applied';
  return (
    <div className={cx('gig', gig.status === 'skip' && 'dim')} style={{ padding: '10px 0', borderBottom: '1px solid var(--hair-color, #222)' }}>
      <div className="row row--wrap" style={{ justifyContent: 'space-between', gap: 12 }}>
        <div className="stack stack--tight" style={{ flex: 1, minWidth: 260 }}>
          <div className="row row--wrap" style={{ gap: 8 }}>
            <b>{gig.title}</b>
            {gig.company && <span className="dim">· {gig.company}</span>}
            {mark && !mark.case && <FirmButton busy={firm.busy === gig.id} disabled={firm.busy !== null} onClick={() => firm.check(gig)} />}
          </div>
          <div className="row row--wrap" style={{ gap: 8 }}>
            <Badge tone={gig.kind === 'job' ? 'default' : 'accent'}>{z.kinds[gig.kind]}</Badge>
            <Badge>{label}</Badge>
            {gig.bid && <Badge tone={gig.bid.status === 'sent' ? 'default' : gig.bid.status === 'lost' ? 'warn' : 'ok'}>{z.myBid(ru.bids.statuses[gig.bid.status] ?? gig.bid.status)}</Badge>}
            {gig.budget && <span className="mono dim">{gig.budget}</span>}
            {gig.offers !== null && (
              <span className="mono dim" title={z.offersHint}>
                {z.offers(gig.offers)}
              </span>
            )}
            <span className="mono dim">{ago(gig.postedAt ?? gig.fetchedAt)}</span>
            {gig.score > 0 && (
              <span className="mono dim" title={z.scoreHint}>
                {'●'.repeat(Math.min(gig.score, 5))}
              </span>
            )}
          </div>
          {mark?.case && <FirmLine found={mark.case} />}
          <VerdictLine gig={gig} />
          {gig.summary && (
            <div className="dim" style={{ fontSize: 12, maxWidth: 820 }}>
              {gig.summary.slice(0, 220)}
              {gig.summary.length > 220 ? '…' : ''}
            </div>
          )}
        </div>
        {/* room for the points of the last button: without it the whole screen gets a sideways scrollbar */}
        <div className="row row--wrap" style={{ gap: 6, alignItems: 'flex-start', paddingRight: 16 }}>
          <Button small onClick={() => attempt(() => shell.openExternal({ url: gig.url }))}>
            {z.open}
          </Button>
          {asks && (
            <>
              <Button small onClick={() => attempt(() => gigs.answer({ id: gig.id, answer: 'yes', why: '' }))}>
                {z.verdict.yes}
              </Button>
              <Button small variant="ghost" onClick={onRefuse}>
                {z.verdict.no}
              </Button>
            </>
          )}
          {!asks && gig.source === 'useme' && gig.status !== 'applied' && (
            <Button small onClick={onOffer}>
              {z.offer.button}
            </Button>
          )}
          {!asks && gig.status !== 'saved' && (
            <Button small variant="ghost" onClick={() => onStatus('saved')}>
              {z.save}
            </Button>
          )}
          {!asks && gig.status !== 'applied' && (
            <Button small variant="ghost" onClick={() => onStatus('applied')}>
              {z.applied}
            </Button>
          )}
          {asks ? null : gig.status !== 'skip' ? (
            <Button small variant="ghost" onClick={() => onStatus('skip')}>
              {z.skip}
            </Button>
          ) : (
            <Button small variant="ghost" onClick={() => onStatus('new')}>
              {z.restore}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

function GigsScreen({ params }: ScreenProps) {
  const z = ru.gigs;
  const [status, setStatus] = useState<GigStatus>('new');
  const [source, setSource] = useState('');
  const [q, setQ] = useState('');
  const [everything, setEverything] = useState(false);
  const [days, setDays] = useState('14');
  const [sort, setSort] = useState<'match' | 'fresh'>('match');
  const [busy, setBusy] = useState(false);
  const [offerFor, setOfferFor] = useState<Gig | null>(null);
  const [refusing, setRefusing] = useState<Gig | null>(null);
  const [judged, setJudged] = useState(params.tab === 'judged');
  const [byLink, setByLink] = useState(false);
  const verdicts = useQuery(() => gigs.verdicts(), [], ['gigs', 'bids']);
  const sources = useQuery(() => gigs.sources(), [], ['gigs']);
  const list = useQuery(
    () => gigs.list({ status, judged, ...(source ? { source } : {}), ...(q.trim() ? { q: q.trim() } : {}), everything, maxAgeDays: Number(days), sort, limit: 200 }),
    [status, judged, source, q, everything, days, sort],
    ['gigs', 'bids'],
  );
  const firm = useFirmCheck((list.data ?? []).map((g) => g.id));
  const labels = new Map((sources.data ?? []).map((s) => [s.id, s.label]));
  // a Reddit board without the app key is waiting for the owner, not broken: it gets its own line with where the key goes
  const needKey = (sources.data ?? []).filter((s) => s.lastError === NO_REDDIT_KEY);
  const broken = (sources.data ?? []).filter((s) => s.lastError && s.lastError !== NO_REDDIT_KEY);

  const refresh = async () => {
    setBusy(true);
    try {
      const r = await gigs.refresh();
      notify(z.refreshed(r.added, r.errors.length), r.errors.length ? 'warn' : 'ok');
    } catch (error) {
      notify(errorText(error), 'warn');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="screen">
      <ScreenHeader
        title={z.title}
        meta={list.data ? `${list.data.length}` : ''}
        actions={
          <>
            <Button variant="ghost" onClick={() => setByLink(true)}>
              {ru.osint.firm.byLink}
            </Button>
            <Button busy={busy} onClick={() => void refresh()}>
              {z.refresh}
            </Button>
          </>
        }
      />
      <div className="screen__toolbar" style={{ flexWrap: 'wrap', gap: 8 }}>
        {GIG_STATUSES.map((s) => (
          <Chip key={s} active={!judged && status === s} onClick={() => (setJudged(false), setStatus(s))}>
            {z.statuses[s]}
          </Chip>
        ))}
        <Chip active={judged} onClick={() => setJudged(true)}>
          {z.verdict.chip}
          {verdicts.data?.waiting ? ` ${verdicts.data.waiting}` : ''}
        </Chip>
        <Select value={source} options={[{ value: '', label: z.allSources }, ...(sources.data ?? []).map((s) => ({ value: s.id, label: `${s.label} · ${s.count}` }))]} onChange={setSource} style={{ width: 260 }} />
        <Select value={days} options={['3', '7', '14', '30', '90'].map((d) => ({ value: d, label: z.age(Number(d)) }))} onChange={setDays} style={{ width: 150 }} />
        <Select value={sort} options={[{ value: 'match' as const, label: z.sortMatch }, { value: 'fresh' as const, label: z.sortFresh }]} onChange={setSort} style={{ width: 170 }} />
        <Input style={{ width: 220 }} placeholder={z.search} value={q} onChange={(e) => setQ(e.target.value)} />
        <Toggle checked={everything} onChange={setEverything} label={z.everything} />
      </div>
      <div className="screen__body">
        <div className="dim mono" style={{ marginBottom: 8 }}>
          &gt; {judged && verdicts.data ? z.verdict.stats(verdicts.data) : z.intro}
        </div>
        {needKey.length > 0 && (
          <div className="mono" style={{ marginBottom: 8 }}>
            &gt; {z.needKey(needKey.map((s) => s.label).join(', '))}
          </div>
        )}
        {broken.length > 0 && (
          <div className="mono warn" style={{ marginBottom: 8 }}>
            &gt; {z.broken(broken.map((s) => s.label).join(', '))}
          </div>
        )}
        {list.data && list.data.length === 0 ? (
          <Empty>{judged ? z.verdict.empty : z.empty}</Empty>
        ) : (
          (list.data ?? []).map((g) => <GigRow key={g.id} gig={g} label={labels.get(g.source) ?? g.source} firm={firm} onStatus={(next) => attempt(() => gigs.setStatus({ id: g.id, status: next }))} onOffer={() => setOfferFor(g)} onRefuse={() => setRefusing(g)} />)
        )}
      </div>
      {firm.window}
      {byLink && <FirmModal onClose={() => setByLink(false)} />}
      {refusing && <RefuseModal gig={refusing} onClose={() => setRefusing(null)} />}
      {offerFor && <OfferModal gig={offerFor} onClose={() => setOfferFor(null)} />}
    </div>
  );
}

export default defineUi({ id: 'gigs', title: ru.nav.gigs, sigil: 'spade', Screen: GigsScreen });
