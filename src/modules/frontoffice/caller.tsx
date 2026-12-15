import { useEffect, useMemo, useState } from 'react';
import { Button, Empty, Select, Textarea } from '@renderer/components/ui';
import { api } from '@renderer/lib/api';
import { shellContract } from '@shared/contracts/core';
import { errorText } from '@renderer/lib/errors';
import { notify } from '@renderer/store/ui';
import { openBrowser } from '@renderer/components/BrowserPanel';
import { frontofficeContract, type FoProspect, type FoStatus } from './contract';
import { demoUrl, FO_OFFERS, nicheOf } from './logic';
import { OBJECTIONS, SCRIPT } from './script';
import { useChanged } from '@renderer/lib/use-changed';

const fo = api(frontofficeContract);
const shell = api(shellContract);

/** The caller's marks, in the order a call goes; the number is the key to press. */
const MARKS: { status: FoStatus; label: string; key: string; tone?: 'ok' | 'warn' }[] = [
  { status: 'callback', label: 'No answer / call back', key: '1' },
  { status: 'interested', label: 'Interested', key: '2', tone: 'ok' },
  { status: 'demo', label: 'Demo link sent', key: '3', tone: 'ok' },
  { status: 'won', label: 'Said yes — client', key: '4', tone: 'ok' },
  { status: 'no', label: 'Not interested', key: '5', tone: 'warn' },
];
const STATUS_EN: Record<FoStatus, string> = { new: 'new', call: 'to call', callback: 'call back', interested: 'interested', demo: 'demo sent', won: 'client', no: 'not interested' };
/** who to call first: promised call-backs, then the warm ones, then the neediest new ones */
const RANK: Record<FoStatus, number> = { callback: 0, interested: 1, demo: 2, call: 3, new: 4, won: 9, no: 9 };

/** One company as a block of text to send to the caller in a messenger (until he has his own REVERSE). */
export function cardText(p: FoProspect): string {
  return [
    `${p.name} — ${nicheOf(p.niche)?.search ?? p.niche}, ${p.city}, FL`,
    `Phone: ${p.phone}`,
    `Site: ${p.website}`,
    `Offer: ${FO_OFFERS[p.offer.main].en} — ${p.offer.whyEn} (if no: ${FO_OFFERS[p.offer.backup].en})`,
    p.brief && p.briefState !== 'bad' ? `Brief: ${p.brief}` : '',
    `Opening: ${p.pitch}`,
    `Their demo: ${demoUrl(p)}`,
  ]
    .filter(Boolean)
    .join('\n');
}

/**
 * The caller's workplace: whom to call next, what to say, the demo to text, and one press to mark how it went. A mark
 * reaches the general leads list too (a refusal closes the lead there and stops the letters). The caller edits nothing
 * else: no companies, no texts.
 */
export function CallerDesk({ prospects, onChange }: { prospects: FoProspect[]; onChange: () => void }) {
  const [city, setCity] = useState('all');
  const [picked, setPicked] = useState<number | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [showDone, setShowDone] = useState(false);

  const cities = useMemo(() => ['all', ...new Set(prospects.map((p) => p.city))], [prospects]);
  const queue = useMemo(
    () =>
      prospects
        .filter((p) => !p.flag && p.phone && (city === 'all' || p.city === city) && (showDone || RANK[p.status] < 9))
        .sort((a, b) => RANK[a.status] - RANK[b.status] || b.need - a.need || a.id - b.id),
    [prospects, city, showDone],
  );
  const current = queue.find((p) => p.id === picked) ?? queue[0] ?? null;
  // the note field follows the prospect on screen
  const prospectChanged = useChanged(current?.id, true);
  const noteChanged = useChanged(current?.note, true);
  if (prospectChanged || noteChanged) setNote(current?.note ?? '');

  const mark = async (status: FoStatus) => {
    if (!current) return;
    setBusy(true);
    try {
      await fo.setStatus({ id: current.id, status, note: note.trim(), by: 'caller' });
      const next = queue[queue.indexOf(current) + 1];
      notify(`${current.name}: ${STATUS_EN[status]}`);
      setPicked(next?.id ?? null);
      onChange();
    } catch (e) {
      notify(errorText(e), 'warn');
    } finally {
      setBusy(false);
    }
  };

  // keys: ↑ ↓ move through the queue, 1–5 mark the call (not while typing a note)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) return;
      if (!current) return;
      const i = queue.indexOf(current);
      if (e.key === 'ArrowDown' && queue[i + 1]) {
        e.preventDefault();
        setPicked(queue[i + 1]!.id);
      } else if (e.key === 'ArrowUp' && queue[i - 1]) {
        e.preventDefault();
        setPicked(queue[i - 1]!.id);
      } else {
        const m = MARKS.find((x) => x.key === e.key);
        if (m && !busy) {
          e.preventDefault();
          void mark(m.status);
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const copy = (text: string, what: string) => void shell.copyText({ text }).then(() => notify(`copied: ${what}`), (e: unknown) => notify(errorText(e), 'warn'));

  return (
    <div className="desk">
      <aside className="desk__queue">
        <div className="desk__qhead">
          <Select value={city} options={cities.map((c) => ({ value: c, label: c === 'all' ? 'All cities' : c }))} onChange={setCity} />
          <label className="desk__done">
            <input type="checkbox" checked={showDone} onChange={(e) => setShowDone(e.target.checked)} /> closed too
          </label>
        </div>
        <div className="dim desk__count">{queue.length} to call · ↑↓ move · 1–5 mark</div>
        <ol className="desk__list">
          {queue.map((p) => (
            <li key={p.id}>
              <button type="button" className={`desk__item${current?.id === p.id ? ' is-on' : ''}`} onClick={() => setPicked(p.id)}>
                <span className="desk__iname">{p.name}</span>
                <span className="desk__imeta">
                  {nicheOf(p.niche)?.search ?? p.niche} · {p.city}
                  <span className={`desk__st desk__st--${p.status}`}>{STATUS_EN[p.status]}</span>
                </span>
              </button>
            </li>
          ))}
        </ol>
      </aside>

      {!current ? (
        <Empty>Nothing to call right now. New companies come from the front office round.</Empty>
      ) : (
        <section className="desk__card">
          <header className="desk__top">
            <div>
              <h2 className="desk__name">{current.name}</h2>
              <div className="dim">
                {nicheOf(current.niche)?.search ?? current.niche} · {current.city}, FL · need {current.need}/10 ·{' '}
                <a href={current.website} onClick={(e) => (e.preventDefault(), void openBrowser(current.website))}>
                  {current.website.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '')}
                </a>
              </div>
            </div>
            <div className="desk__phone">
              <a href={`tel:${current.phone.replace(/[^\d+]/g, '')}`}>{current.phone}</a>
              <Button small variant="ghost" onClick={() => copy(current.phone, 'phone')}>
                copy
              </Button>
            </div>
          </header>

          {current.brief && current.briefState !== 'bad' && (
            <div className={`desk__brief${current.briefState === 'draft' ? ' is-draft' : ''}`}>
              <div className="desk__label">Brief {current.briefState === 'draft' ? '· not checked yet' : ''}</div>
              <p>{current.brief}</p>
            </div>
          )}

          <div className="desk__offer">
            <div className="desk__label">Offer</div>
            <p>
              <b>{FO_OFFERS[current.offer.main].en}</b> · {FO_OFFERS[current.offer.main].price}
              <span className="dim"> — because {current.offer.whyEn}</span>
            </p>
            <p className="dim">If no: {FO_OFFERS[current.offer.backup].en} ({FO_OFFERS[current.offer.backup].price})</p>
          </div>

          <div className="desk__block">
            <div className="desk__label">Opening line</div>
            <p className="desk__pitch">{current.pitch}</p>
            {current.competitors.length > 0 && <p className="dim">AI recommends instead: {current.competitors.slice(0, 4).join(', ')}</p>}
          </div>

          <div className="desk__block desk__demo">
            <div className="desk__label">Their demo (text it after the call)</div>
            <code className="desk__url">{demoUrl(current)}</code>
            <div className="row">
              <Button small onClick={() => copy(demoUrl(current), 'demo link')}>
                copy link
              </Button>
              <Button small variant="ghost" onClick={() => void openBrowser(demoUrl(current))}>
                open
              </Button>
              <Button small variant="ghost" onClick={() => copy(cardText(current), 'card')}>
                copy whole card
              </Button>
            </div>
          </div>

          <div className="desk__marks">
            {MARKS.map((m) => (
              <Button key={m.status} variant={current.status === m.status ? 'primary' : 'default'} busy={busy} onClick={() => void mark(m.status)} title={`key ${m.key}`}>
                <span className="mono dim">{m.key}</span> {m.label}
              </Button>
            ))}
          </div>
          <Textarea rows={2} placeholder="Note (what they said, when to call back) — saved with the mark" value={note} onChange={(e) => setNote(e.target.value)} />
          {current.statusBy && current.status !== 'new' && <div className="dim desk__by">last mark: {STATUS_EN[current.status]} · by {current.statusBy === 'caller' ? 'the caller' : current.statusBy === 'leads' ? 'the leads list' : current.statusBy}</div>}

          <details className="desk__script" open>
            <summary>Call script</summary>
            {SCRIPT.map((s) => (
              <p key={s.step}>
                <b>{s.step}</b> {s.say}
              </p>
            ))}
          </details>
          <details className="desk__script">
            <summary>Objections</summary>
            {OBJECTIONS.map((o) => (
              <p key={o.q}>
                <b>{o.q}</b> → {o.a}
              </p>
            ))}
            <p className="dim">Business lines only, 9am–6pm, dial by hand. Never record a call (Florida needs everyone&apos;s consent). Never promise &quot;#1 in ChatGPT&quot;.</p>
          </details>
        </section>
      )}
    </div>
  );
}
