import '../osint.css';
import { useState, type FormEvent } from 'react';
import { shellContract } from '@shared/contracts/core';
import { Button, Modal, Textarea } from '@renderer/components/ui';
import { ru } from '@renderer/i18n/ru';
import { api } from '@renderer/lib/api';
import { errorText } from '@renderer/lib/errors';
import { useQuery } from '@renderer/lib/use-query';
import { useNav } from '@renderer/store/nav';
import { notify } from '@renderer/store/ui';
import { osintContract, type CaseRow, type FirmAnswer, type FirmChoice } from '../contract';

const osint = api(osintContract);
const shell = api(shellContract);
const t = ru.osint.firm;
const flagWords = ru.osint.dossier.flags;
const FLAGS_SHOWN = 3;

const openLink = (url: string) => void shell.openExternal({ url }).catch((e: unknown) => notify(errorText(e), 'warn'));

/** What the dossier says in one line: the worst first, and the way to the whole of it. */
export function FirmLine({ found, onOpen }: { found: CaseRow; onOpen?: () => void }) {
  return (
    <div className="osint-firm">
      <i className={`is-${found.flags[0]?.tone ?? 'info'}`} />
      <span>
        <b data-no-translate>{found.title}</b>
        {found.flags.slice(0, FLAGS_SHOWN).map((f) => (
          <em key={f.key}>{flagWords[f.key]?.(f.arg) ?? f.key}</em>
        ))}
        {found.flags.length === 0 && <em>{ru.osint.dossier.flagsNone}</em>}
      </span>
      <button
        type="button"
        className="osint-link"
        onClick={() => {
          onOpen?.();
          useNav.getState().go('osint', { tab: 'dossier', id: found.id });
        }}
      >
        {t.dossier}
      </button>
    </div>
  );
}

function Choice({ choice, busy, disabled, onPick }: { choice: FirmChoice; busy: boolean; disabled: boolean; onPick: () => void }) {
  // a found page may be titled anything («Help»): the address tells more; a register gives the firm's own name
  const [main, more] = choice.why === 'web' || choice.why === 'address' ? [choice.query, choice.title] : [choice.title, choice.query];
  return (
    <li>
      <span>
        <b data-no-translate>{main}</b>
        <em>
          {more !== main && <span data-no-translate>{more} · </span>}
          {t.why[choice.why]}
        </em>
      </span>
      {choice.url && (
        <button type="button" className="osint-link" onClick={() => openLink(choice.url)}>
          {t.look} ↗
        </button>
      )}
      <Button small busy={busy} disabled={disabled} onClick={onPick}>
        {t.pick}
      </Button>
    </li>
  );
}

/**
 * The window that finds out whose an ad is: takes a link or the words of the ad, and lets the owner choose when several
 * firms fit. `first` = what was already found (an order asked about from its row). Without `onFound` it shows the
 * conclusion itself.
 */
export function FirmModal({ gig, first, onFound, onClose }: { gig?: { id: number; title: string }; first?: FirmAnswer; onFound?: (found: CaseRow) => void; onClose: () => void }) {
  const [text, setText] = useState('');
  const [answer, setAnswer] = useState<FirmAnswer | null>(first ?? null);
  const [found, setFound] = useState<CaseRow | null>(null);
  /** what is being looked up: '' = nothing, the words of a choice, or the field itself */
  const [busy, setBusy] = useState('');
  const origin = { ...(gig ? { gigId: gig.id } : {}), ...(answer?.url ? { url: answer.url } : {}) };

  const run = async (what: string, job: () => Promise<CaseRow | null>) => {
    setBusy(what);
    setFound(null);
    try {
      const made = await job();
      if (made && onFound) onFound(made);
      else setFound(made);
    } catch (e) {
      notify(errorText(e), 'warn');
    } finally {
      setBusy('');
    }
  };
  const ask = (e: FormEvent) => {
    e.preventDefault();
    const words = text.trim();
    if (words.length < 2 || busy) return;
    // the words of an ad whose site was closed still belong to that ad; a new link is another ad
    const same = !/^https?:\/\/\S+$/i.test(words);
    void run('field', async () => {
      const next = await osint.askFirm({ text: words, ...(gig ? { gigId: gig.id } : {}), ...(same && answer?.closed && answer.url ? { url: answer.url } : {}) });
      setAnswer(next);
      setText('');
      return next.found;
    });
  };
  const pick = (query: string) => void run(query, () => osint.pickFirm({ query, ...origin, ...(answer?.title ? { title: answer.title } : {}) }));

  const choices = found || !answer ? [] : answer.choices;
  const firm = found || !answer || answer.found ? '' : answer.firm;
  const hint = !answer || found || answer.found ? t.about : answer.closed ? t.closed : choices.length || firm ? t.orWrite : t.nothing;
  return (
    <Modal open title={t.title} onClose={onClose}>
      <div className="osint-ask">
        {(gig?.title || answer?.title) && <h4 data-no-translate>{gig?.title ?? answer?.title}</h4>}
        {(choices.length > 0 || firm) && (
          <section>
            <p>{!firm ? t.which : choices.length ? t.named(firm) : answer?.silent ? t.searchSilent(firm) : t.onlyName(firm)}</p>
            {choices.length > 0 && answer?.silent && <p className="osint-note">{t.silentToo}</p>}
            <ul>
              {choices.map((c) => (
                <Choice key={c.query} choice={c} busy={busy === c.query} disabled={busy !== ''} onPick={() => pick(c.query)} />
              ))}
            </ul>
            {firm && !choices.some((c) => c.query === firm) && (
              <Button small variant="ghost" busy={busy === firm} disabled={busy !== ''} onClick={() => pick(firm)}>
                {choices.length ? t.byName : t.byNameOnly}
              </Button>
            )}
          </section>
        )}
        {found && <FirmLine found={found} onOpen={onClose} />}
        <form onSubmit={ask}>
          <p className="osint-note">{busy ? t.working : hint}</p>
          <Textarea autoFocus={!choices.length} rows={3} value={text} maxLength={20_000} placeholder={t.placeholder} aria-label={t.about} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && !e.shiftKey && ask(e)} />
          <Button variant="primary" type="submit" busy={busy === 'field'} disabled={busy !== '' || text.trim().length < 2}>
            {t.go}
          </Button>
        </form>
      </div>
    </Modal>
  );
}

/** For a list of orders: which can be checked, what is known of each, and the window that opens when it is not clear. */
export function useFirmCheck(gigIds: number[]) {
  const [busy, setBusy] = useState<number | null>(null);
  const [asking, setAsking] = useState<{ gig: { id: number; title: string }; first: FirmAnswer } | null>(null);
  const marks = useQuery(() => osint.firms({ gigIds }), [gigIds.join()], ['osint']);
  const byGig = new Map((marks.data ?? []).map((m) => [m.gigId, m]));
  const check = async (gig: { id: number; title: string }) => {
    setBusy(gig.id);
    try {
      const first = await osint.askFirm({ gigId: gig.id });
      if (!first.found) setAsking({ gig: { id: gig.id, title: gig.title }, first });
    } catch (e) {
      notify(errorText(e), 'warn');
    } finally {
      setBusy(null);
    }
  };
  return {
    markOf: (id: number) => byGig.get(id),
    busy,
    check: (gig: { id: number; title: string }) => void check(gig),
    window: asking && <FirmModal key={asking.gig.id} gig={asking.gig} first={asking.first} onFound={() => setAsking(null)} onClose={() => setAsking(null)} />,
  };
}

/** Beside the firm's name: the way to check it. */
export function FirmButton({ busy, disabled, onClick }: { busy: boolean; disabled: boolean; onClick: () => void }) {
  return (
    <button type="button" className="osint-link" disabled={disabled} aria-busy={busy} onClick={onClick}>
      {busy ? t.checking : t.check}
    </button>
  );
}
