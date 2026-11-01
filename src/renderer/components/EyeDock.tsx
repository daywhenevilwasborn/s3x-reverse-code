import { useEffect, useRef, useState, type ReactNode } from 'react';
import { actionsContract } from '@shared/contracts/core';
import { AUTONOMY_MAX } from '@shared/settings';
import type { JournalEntryDto } from '@shared/types';
import { settingsContract } from '@modules/settings/contract';
import { systemContract, type ChatEntry } from '@modules/system/contract';
import { ru } from '../i18n/ru';
import { api } from '../lib/api';
import { cx } from '../lib/cx';
import { errorText } from '../lib/errors';
import { formatTime } from '../lib/format';
import { openCitation } from '../lib/navigate';
import { useQuery } from '../lib/use-query';
import { useApp } from '../store/app';
import { useDock } from '../store/dock';
import { useEye } from '../store/eye';
import { useNav } from '../store/nav';
import { notify } from '../store/ui';
import { Eye } from './Eye/Eye';
import { LlivelOrb } from './LlivelOrb';
import { PendingList } from './PendingList';
import { Button, Empty, Textarea } from './ui';

const system = api(systemContract);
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

function Chat({ context }: { context: { screen: string; id?: number } }) {
  const conversation = useDock((s) => s.conversation);
  const history = useQuery(() => system.history({ conversation }), [conversation], ['system']);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const log = useRef<HTMLDivElement>(null);
  const entries: ChatEntry[] = history.data ?? [];

  useEffect(() => {
    log.current?.scrollTo({ top: log.current.scrollHeight });
  }, [entries.length, busy]);

  const ask = async () => {
    const question = text.trim();
    if (!question || busy) return;
    setBusy(true);
    setText('');
    try {
      await system.ask({ conversation, text: question, context });
    } catch (error) {
      notify(errorText(error), 'warn');
      setText(question);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="dock__log" ref={log}>
        {entries.length === 0 && !busy && <Empty>{ru.dock.emptyChat}</Empty>}
        {entries.map((entry) =>
          entry.role === 'user' ? (
            <div key={entry.id} className="dock__user">
              {entry.content}
            </div>
          ) : (
            <div key={entry.id} className="dock__eye">
              <Cited text={entry.content} />
              {entry.meta && entry.meta.proposals.length > 0 && <PendingList statuses={['pending', 'failed', 'done', 'rejected', 'executing']} ids={entry.meta.proposals} emptyText="" />}
            </div>
          ),
        )}
        {busy && <div className="logline">{ru.dock.thinking}</div>}
      </div>
      <div className="dock__input">
        <Textarea
          rows={2}
          mono
          value={text}
          placeholder={ru.dock.placeholder}
          disabled={busy}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              void ask();
            }
          }}
        />
        <Button variant="primary" small busy={busy} disabled={!text.trim()} onClick={() => void ask()}>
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
            <span className="mono dim">{ru.dock.level(e.level)}</span>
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
  const eyeState = useEye((s) => s.state);
  const chip = useContextChip();
  const voice = useApp((s) => s.settings?.assistant.voice ?? 'llivel');
  const title = voice === 'system' ? ru.dock.title : 'ЛЛИВЕЛЬ';

  if (!open) {
    return (
      <button type="button" className={cx('dockfab', unread && 'is-unread')} onClick={() => setOpen(true)} title={`${ru.dock.open} · Ctrl+J`} aria-label={ru.dock.open}>
        <LlivelOrb size={50} />
        <Eye size="header" glow={unread} />
      </button>
    );
  }
  return (
    <aside className="dock" aria-label={ru.dock.title}>
      <header className="dock__head">
        <LlivelOrb size={34} />
        <Eye size="header" title={ru.reverse.eye[eyeState]} />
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
      <div className="tabs dock__tabs" role="tablist">
        {(['chat', 'proposals', 'journal'] as const).map((id) => (
          <button key={id} type="button" role="tab" aria-selected={tab === id} className={cx('tab', tab === id && 'tab--active')} onClick={() => setTab(id)}>
            {ru.dock.tabs[id]}
            {id === 'proposals' && pending > 0 && <span className="tab__count">{pending}</span>}
          </button>
        ))}
      </div>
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
