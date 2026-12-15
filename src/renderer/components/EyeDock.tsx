import { useEffect, useRef, useState, type ReactNode } from 'react';
import { actionsContract } from '@shared/contracts/core';
import { mechanicOfKind } from '@shared/mechanics';
import { AUTONOMY_MAX } from '@shared/settings';
import type { JournalEntryDto } from '@shared/types';
import { settingsContract } from '@modules/settings/contract';
import { ru } from '../i18n/ru';
import { api } from '../lib/api';
import { cx } from '../lib/cx';
import { errorText } from '../lib/errors';
import { formatTime } from '../lib/format';
import { openCitation } from '../lib/navigate';
import { useQuery } from '../lib/use-query';
import { useApp } from '../store/app';
import { useDock } from '../store/dock';
import { converse } from '../lib/converse';
import { useLlivel, type Persona } from '../store/llivel';
import { useNav } from '../store/nav';
import { notify } from '../store/ui';
import { useSwapIn } from '../lib/swap';
import { PendingList } from './PendingList';
import { Button, Empty, Tabs, Textarea } from './ui';

const actions = api(actionsContract);
const settingsApi = api(settingsContract);
const CITE = /\[(lead|task|project|note|post|signal|template|action|client):(\d+)\]/g;

function Cited({ text }: { text: string }) {
  const parts: ReactNode[] = [];
  let last = 0;
  for (const m of text.matchAll(CITE)) {
    parts.push(text.slice(last, m.index));
    const type = m[1]!;
    const id = Number(m[2]);
    parts.push(
      <button key={`${m.index}`} type="button" className="cite" title={`${ru.records[type] ?? type} #${id}`} onClick={() => openCitation(type, id)}>
        {m[0]}
      </button>,
    );
    last = (m.index ?? 0) + m[0].length;
  }
  parts.push(text.slice(last));
  return <div className="dock__text">{parts}</div>;
}

/** The current module and selection: what the Eye is told you are looking at. */
function useContextChip(): { label: string; context: { screen: string; id?: number } } {
  const screen = useNav((s) => s.screen);
  const id = useNav((s) => s.params.id);
  const label = `${ru.dock.contexts[screen] ?? screen}${id !== undefined ? ` · #${id}` : ''}`;
  return { label, context: { screen, ...(id !== undefined ? { id } : {}) } };
}

function Autonomy() {
  const level = useApp((s) => s.settings?.reverse.autonomy ?? 0);
  const set = async (value: number) => {
    try {
      useApp.getState().setSettings(await settingsApi.update({ section: 'reverse', patch: { autonomy: value } }));
    } catch (error) {
      notify(errorText(error), 'warn');
    }
  };
  return (
    <div className="autonomy" title={`${ru.dock.autonomyLevels[level] ?? ''}\n${ru.dock.autonomyNote}`}>
      <span>{ru.dock.autonomy}</span>
      <div className="autonomy__steps" role="group" aria-label={ru.dock.autonomy}>
        {Array.from({ length: AUTONOMY_MAX + 1 }, (_, i) => (
          <button key={i} type="button" className={cx('autonomy__step', i <= level && 'is-on', i === level && 'is-current')} onClick={() => void set(i)} aria-pressed={i === level} title={ru.dock.autonomyLevels[i]}>
            {i}
          </button>
        ))}
      </div>
    </div>
  );
}

const NAME: Record<Persona, string> = { llivel: 'Лливель', eye: 'Глаз' };
const SIGIL: Record<Persona, string> = { llivel: '♠', eye: '𓂀' };

/**
 * The dialog with the presence: the SAME conversation as in the Llivel tab and by voice (one store), and a question
 * goes through the same door — to the live Claude Code session of whoever is chosen, the office model only without one.
 */
function Chat({ context: _context }: { context: { screen: string; id?: number } }) {
  const lines = useLlivel((s) => s.lines);
  const who = useLlivel((s) => s.who);
  const mode = useLlivel((s) => s.mode);
  const task = useLlivel((s) => s.task);
  const [text, setText] = useState('');
  const log = useRef<HTMLDivElement>(null);

  useEffect(() => {
    log.current?.scrollTo({ top: log.current.scrollHeight });
  }, [lines.length, mode, task]);

  const ask = () => {
    const question = text.trim();
    if (!question) return;
    setText('');
    void converse(question).catch((error: unknown) => notify(errorText(error), 'warn'));
  };

  return (
    <>
      <div className="dock__persona" role="tablist" aria-label="Кто отвечает">
        {(['llivel', 'eye'] as const).map((p) => (
          <button key={p} type="button" role="tab" aria-selected={who === p} className={cx('persona__btn mono', who === p && 'persona__btn--on')} onClick={() => useLlivel.getState().setWho(p)}>
            {SIGIL[p]} {NAME[p]}
          </button>
        ))}
      </div>
      <div className="dock__log" ref={log}>
        {lines.length === 0 && <Empty>{ru.dock.emptyChat}</Empty>}
        {lines.map((l) =>
          l.role === 'me' ? (
            <div key={l.id} className="dock__user">
              {l.text}
            </div>
          ) : (
            <div key={l.id} className={cx('dock__eye', l.who === 'eye' && 'dock__eye--eye')}>
              <span className="say__who mono">
                {SIGIL[l.who ?? 'llivel']} {NAME[l.who ?? 'llivel']}
              </span>
              <Cited text={l.text} />
            </div>
          ),
        )}
        {task && <div className="logline">{`${NAME[task.who]} работает · ${task.note}`}</div>}
        {!task && mode === 'thinking' && <div className="logline">{ru.dock.thinking}</div>}
      </div>
      <div className="dock__input">
        <Textarea
          rows={2}
          mono
          value={text}
          placeholder={who === 'eye' ? 'написать Глазу…' : 'написать Лливель…'}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              ask();
            }
          }}
        />
        <Button variant="primary" small disabled={!text.trim()} onClick={ask}>
          {ru.dock.send}
        </Button>
      </div>
    </>
  );
}

function Journal() {
  const journal = useQuery(() => actions.journal({ limit: 100 }), [], ['actions']);
  const undo = async (entry: JournalEntryDto) => {
    try {
      await actions.undo({ id: entry.id });
    } catch (error) {
      notify(errorText(error), 'warn');
    }
  };
  const items = journal.data ?? [];
  if (journal.data && items.length === 0) return <div className="dock__scroll"><Empty>{ru.dock.emptyJournal}</Empty></div>;
  return (
    <div className="dock__scroll">
      {items.map((e) => (
        <div key={e.id} className={cx('journal', e.status !== 'done' && 'is-undone')}>
          <div className="journal__head">
            <span className="mono dim">{formatTime(e.at)}</span>
            <span className="mono dim">{mechanicOfKind(e.kind) ? ru.dock.bySystem : ru.dock.level(e.level)}</span>
            <span className="grow" />
            {e.status === 'done' ? (
              <Button small variant="ghost" onClick={() => void undo(e)}>
                {ru.dock.undo}
              </Button>
            ) : (
              <span className="mono dim">{ru.dock.undone}</span>
            )}
          </div>
          <div className="journal__title">{e.title}</div>
          {e.message && <div className="mono dim">&gt; {e.message}</div>}
        </div>
      ))}
    </div>
  );
}

/**
 * The Eye's dock (Ctrl+J), available in every module: what you are looking at, the conversation,
 * pending proposals as ConfirmedAction cards (accept / reject) and the journal of what the Eye did
 * on its own, each with Undo. Collapsed it is the small Eye in the corner and glows when
 * something new waits.
 */
export function EyeDock() {
  const open = useDock((s) => s.open);
  const tab = useDock((s) => s.tab);
  const unread = useDock((s) => s.unread);
  const setOpen = useDock((s) => s.setOpen);
  const setTab = useDock((s) => s.setTab);
  const pending = useApp((s) => s.pending);
  const chip = useContextChip();
  const who = useLlivel((s) => s.who);
  const title = who === 'eye' ? 'ГЛАЗ' : 'ЛЛИВЕЛЬ';
  // the shared tab bar (its light flows) and the tab's content coming in from its side (lib/swap.ts)
  const swapRef = useRef<HTMLElement>(null);
  useSwapIn(swapRef, tab, ['chat', 'proposals', 'journal']);

  // closed, the dock is the presence orb itself (PresenceLayer): one orb, not a second copy here
  if (!open) return unread ? <span className="dock__unread mono" aria-hidden>●</span> : null;
  return (
    <aside className="dock" aria-label={ru.dock.title} ref={swapRef}>
      <header className="dock__head">
        <span className="dock__sigil">{SIGIL[who]}</span>
        <span className="dock__title">{title}</span>
        <span className="grow" />
        <Button small variant="ghost" onClick={() => useDock.getState().newConversation()} title={ru.dock.newChat}>
          +
        </Button>
        <Button small variant="ghost" onClick={() => setOpen(false)} title={`${ru.dock.close} · Ctrl+J`}>
          ✕
        </Button>
      </header>
      <div className="dock__bar">
        <span className="chip chip--static" title={ru.dock.contextLabel}>
          {chip.label}
        </span>
        <Autonomy />
      </div>
      <Tabs
        className="dock__tabs"
        tabs={(['chat', 'proposals', 'journal'] as const).map((id) => ({ id, label: ru.dock.tabs[id] ?? id, ...(id === 'proposals' && pending > 0 ? { count: pending } : {}) }))}
        value={tab}
        onChange={setTab}
      />
      {tab === 'chat' && <Chat context={chip.context} />}
      {tab === 'proposals' && (
        <div className="dock__scroll">
          <PendingList emptyText={ru.dock.emptyProposals} />
        </div>
      )}
      {tab === 'journal' && <Journal />}
    </aside>
  );
}
