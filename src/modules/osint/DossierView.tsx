import { useState, type FormEvent } from 'react';
import { shellContract } from '@shared/contracts/core';
import { Button, ConfirmButton, Empty, Input, Tabs, Textarea } from '@renderer/components/ui';
import { ru } from '@renderer/i18n/ru';
import { api } from '@renderer/lib/api';
import { cx } from '@renderer/lib/cx';
import { errorText } from '@renderer/lib/errors';
import { formatDay } from '@renderer/lib/format';
import { useChanged } from '@renderer/lib/use-changed';
import { useNow } from '@renderer/lib/use-now';
import { useQuery } from '@renderer/lib/use-query';
import { notify } from '@renderer/store/ui';
import { osintContract, type CaseFact, type CaseFull, type CaseRow } from './contract';
import type { Target } from './MapView';
import { ago } from './words';

const osint = api(osintContract);
const shell = api(shellContract);
const t = ru.osint.dossier;

/** the facts stand in sections by the start of their key */
const SECTIONS: [string, RegExp][] = [
  ['person', /^person\./],
  ['company', /^(?:company|vat|name)\./],
  ['site', /^site\./],
  ['domain', /^(?:domain|archive|cert)\./],
  ['mail', /^(?:mail|host|dns)\./],
  ['own', /^own\./],
  ['web', /^web\./],
];

function Fact({ fact, onLook }: { fact: CaseFact; onLook: (query: string) => void }) {
  const value = /^\d{4}-\d{2}-\d{2}$/.test(fact.value) ? formatDay(fact.value) : fact.value;
  return (
    <div className="osint-fact">
      <dt>{t.facts[fact.key] ?? fact.key}</dt>
      <dd>
        <span data-no-translate={value === fact.value ? '' : undefined}>{value}</span>
        {fact.look && (
          <button type="button" className="osint-link" onClick={() => onLook(fact.look!)}>
            {t.look}
          </button>
        )}
      </dd>
      {fact.url ? (
        <button type="button" className="osint-link" onClick={() => void shell.openExternal({ url: fact.url }).catch((e: unknown) => notify(errorText(e), 'warn'))}>
          {fact.source} ↗
        </button>
      ) : (
        <em>{fact.source}</em>
      )}
    </div>
  );
}

function Note({ id, saved, person }: { id: number; saved: string; person: boolean }) {
  const [text, setText] = useState(saved);
  if (useChanged(saved)) setText(saved);
  const save = () => {
    if (text !== saved) void osint.note({ id, note: text }).catch((e: unknown) => notify(errorText(e), 'warn'));
  };
  return <Textarea rows={3} value={text} placeholder={person ? t.person.notePlaceholder : t.notePlaceholder} aria-label={t.note} onChange={(e) => setText(e.target.value)} onBlur={save} />;
}

/** The orders and ads this dossier was made for. */
function Ads({ ads }: { ads: CaseFull['ads'] }) {
  if (ads.length === 0) return null;
  return (
    <p className="osint-note">
      {t.madeFor}{' '}
      {ads.map((ad) => (
        <button key={ad.url} type="button" className="osint-link" onClick={() => void shell.openExternal({ url: ad.url }).catch((e: unknown) => notify(errorText(e), 'warn'))}>
          <span data-no-translate>{ad.title}</span> ↗
        </button>
      ))}
    </p>
  );
}

function Case({ id, busy, onLook, onAgain, onMap, onRemoved }: { id: number; busy: boolean; onLook: (query: string) => void; onAgain: (id: number) => void; onMap: (at: Target) => void; onRemoved: () => void }) {
  const now = useNow(60_000);
  const q = useQuery(() => osint.openCase({ id }), [id], ['osint']);
  const c = q.data?.id === id ? q.data : null;
  if (!c) return <Empty>{q.error ? errorText(q.error) : ru.common.loading}</Empty>;
  return (
    <article className="osint-case" key={id}>
      <header>
        <span>
          {t.kinds[c.kind]} · <span data-no-translate>{c.query}</span> · {t.checked(ago(c.checkedAt, now))}
        </span>
        <h2 data-no-translate>{c.title}</h2>
        <div className="row">
          {c.lon !== null && c.lat !== null && (
            <Button small onClick={() => onMap({ lon: c.lon!, lat: c.lat!, zoom: 16, caseId: id })}>
              {t.onMap}
            </Button>
          )}
          <Button small busy={busy} onClick={() => onAgain(id)}>
            {t.again}
          </Button>
          <ConfirmButton onConfirm={() => void osint.remove({ id }).then(onRemoved).catch((e: unknown) => notify(errorText(e), 'warn'))}>{t.remove}</ConfirmButton>
        </div>
      </header>
      <ul className="osint-flags">
        {c.flags.length === 0 && <li className="is-info">{t.flagsNone}</li>}
        {c.flags.map((f) => (
          <li key={f.key} className={`is-${f.tone}`}>
            {t.flags[f.key]?.(f.arg) ?? f.key}
          </li>
        ))}
      </ul>
      {c.silent.length > 0 && (
        <p className="osint-note">
          {t.silent} {c.silent.map((s) => t.sources[s] ?? s).join(', ')}
        </p>
      )}
      <Ads ads={c.ads} />
      <Note id={id} saved={c.note} person={c.kind === 'person'} />
      <div className="osint-case__facts">
        {SECTIONS.map(([key, re]) => {
          const facts = c.facts.filter((f) => re.test(f.key));
          return facts.length ? (
            <section key={key}>
              <h4>{t.sections[key]}</h4>
              <dl>
                {facts.map((f, i) => (
                  <Fact key={`${f.key} ${i}`} fact={f} onLook={onLook} />
                ))}
              </dl>
            </section>
          ) : null;
        })}
      </div>
    </article>
  );
}

const WHO = [
  { id: 'firm', label: t.person.firm },
  { id: 'person', label: t.person.tab },
] as const;
const worst = (c: CaseRow) => c.flags[0]?.tone ?? 'info';

export function DossierView({ cases, open, onOpen, busy, onAsk, onPerson, onInvestigate, onAgain, onMap }: { cases: CaseRow[] | undefined; open: number | null; onOpen: (id: number | null) => void; busy: boolean; onAsk: (text: string) => void; onPerson: (query: string) => void; onInvestigate: (query: string) => void; onAgain: (id: number) => void; onMap: (at: Target) => void }) {
  const [query, setQuery] = useState('');
  const [who, setWho] = useState<'firm' | 'person'>('firm');
  const person = who === 'person';
  const now = useNow(60_000);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (query.trim().length >= 2 && !busy) (person ? onPerson : onAsk)(query.trim());
  };
  return (
    <div className="osint-dossier">
      <aside>
        <Tabs tabs={WHO} value={who} onChange={setWho} />
        <form onSubmit={submit}>
          <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={person ? t.person.placeholder : t.placeholder} />
          <Button variant="primary" type="submit" busy={busy} disabled={query.trim().length < 2}>
            {t.start}
          </Button>
        </form>
        <p className="osint-note">{busy ? t.working : person ? t.person.about : t.about}</p>
        <div className="osint-list">
          {cases?.length === 0 && <p className="osint-note">{t.empty}</p>}
          {cases?.map((c) => (
            <button key={c.id} type="button" className={cx('osint-row', open === c.id && 'is-on')} onClick={() => onOpen(c.id)}>
              <i className={`is-${worst(c)}`} />
              <span>
                <b data-no-translate>{c.title}</b>
                <em>
                  <span data-no-translate>{c.query}</span> · {ago(c.checkedAt, now)}
                </em>
              </span>
            </button>
          ))}
        </div>
      </aside>
      <main>{open === null ? <Empty>{t.pick}</Empty> : <Case id={open} busy={busy} onLook={(q) => (q.startsWith('@') ? onPerson : onInvestigate)(q)} onAgain={onAgain} onMap={onMap} onRemoved={() => onOpen(null)} />}</main>
    </div>
  );
}
