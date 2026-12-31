import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Markdown } from '@renderer/components/Markdown';
import { Badge, Button, Chip, ConfirmButton, Empty, Field, Input, ScreenHeader, Tabs, Textarea, Toggle } from '@renderer/components/ui';
import { ru } from '@renderer/i18n/ru';
import { api } from '@renderer/lib/api';
import { cx } from '@renderer/lib/cx';
import { errorText } from '@renderer/lib/errors';
import { formatDateTime } from '@renderer/lib/format';
import { useForm } from '@renderer/lib/form';
import { useQuery } from '@renderer/lib/use-query';
import { defineUi, type ScreenProps } from '@renderer/module-types';
import { useNav } from '@renderer/store/nav';
import { notify } from '@renderer/store/ui';
import { notesContract } from './contract';
import { MARK_CLOSE, MARK_OPEN } from './fts';
import { VaultGraphView } from './VaultGraph';
import { MemoryGalaxyView } from './MemoryGalaxy';
import { useSwapIn } from '@renderer/lib/swap';
import { useArrival, useChanged } from '@renderer/lib/use-changed';

const notes = api(notesContract);

/** Markdown → one plain line for list previews. */
const plainPreview = (md: string): string =>
  md
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/^\s{0,3}(#{1,6}|[-*+]|\d+[.)]|>)\s+/gm, '')
    .replace(/\[( |x|X)\]\s+/g, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[*_~`]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();

/** Renders an FTS snippet, turning \u0002…\u0003 markers into highlights. */
function Snippet({ text }: { text: string }) {
  if (!text.includes(MARK_OPEN)) return <span className="snippet" data-no-translate>{plainPreview(text)}</span>;
  const parts: ReactNode[] = [];
  let rest = text;
  let key = 0;
  while (rest.length) {
    const open = rest.indexOf(MARK_OPEN);
    if (open < 0) {
      parts.push(rest);
      break;
    }
    const close = rest.indexOf(MARK_CLOSE, open);
    parts.push(rest.slice(0, open));
    parts.push(
      <mark key={key++} className="hl">
        {rest.slice(open + 1, close < 0 ? undefined : close)}
      </mark>,
    );
    rest = close < 0 ? '' : rest.slice(close + 1);
  }
  return <span className="snippet" data-no-translate>{parts}</span>;
}

interface NoteForm {
  title: string;
  body: string;
  tags: string;
  private: boolean;
  pinned: boolean;
}

const EMPTY: NoteForm = { title: '', body: '', tags: '', private: false, pinned: false };
type Mode = 'edit' | 'preview' | 'split';

function NoteEditor({ id, onSaved, onDeleted }: { id: number | 'new'; onSaved: (id: number) => void; onDeleted: () => void }) {
  const detail = useQuery(() => (typeof id === 'number' ? notes.get({ id }) : Promise.resolve(null)), [id], ['notes']);
  const form = useForm<NoteForm>(EMPTY);
  const [mode, setMode] = useState<Mode>('split');
  const note = detail.data;

  // a new note, or a fresh copy of the saved one, fills the form (from the first render on)
  if (useChanged(`${id}|${note?.updatedAt ?? ''}`, true)) {
    if (id === 'new') form.reset(EMPTY);
    else if (note && note.id === id) form.reset({ title: note.title, body: note.body, tags: note.tags.join(' '), private: note.private, pinned: note.pinned });
  }

  const v = form.values;
  const save = async () => {
    const payload = { title: v.title, body: v.body, tags: v.tags.split(/[\s,;]+/).filter(Boolean), private: v.private, pinned: v.pinned };
    try {
      if (id === 'new') onSaved((await notes.create(payload)).id);
      else {
        await notes.update({ id, patch: payload });
        form.setDirty(false);
      }
      notify(ru.common.saved, 'ok');
    } catch (error) {
      form.fail(error);
      notify(errorText(error), 'warn');
    }
  };

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && (e.key === 's' || e.key === 'ы')) {
        e.preventDefault();
        void save();
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  });
  // the text field and the preview come in from the side of their mode (lib/swap.ts)
  const modeRef = useRef<HTMLDivElement>(null);
  useSwapIn(modeRef, mode, ['edit', 'preview', 'split']);

  return (
    <div className="stack">
      <div className="row">
        <Input style={{ fontSize: 'var(--font-size-lg)' }} placeholder={ru.notes.fields.title} value={v.title} invalid={!!form.errors['title']} onChange={(e) => form.set('title', e.target.value)} />
        <Button variant="primary" onClick={() => void save()} disabled={!form.dirty && id !== 'new'} title={ru.notes.saveHint}>
          {ru.common.save}
        </Button>
        {typeof id === 'number' && (
          <ConfirmButton small={false} onConfirm={() => void notes.remove({ id }).then(onDeleted).catch((e: unknown) => notify(errorText(e), 'warn'))}>
            {ru.common.delete}
          </ConfirmButton>
        )}
      </div>
      <div className="row row--wrap">
        <Input style={{ maxWidth: 360 }} mono placeholder={ru.notes.fields.tags} value={v.tags} onChange={(e) => form.set('tags', e.target.value)} />
        <Toggle checked={v.private} onChange={(value) => form.set('private', value)} label={ru.notes.fields.private} />
        <Toggle checked={v.pinned} onChange={(value) => form.set('pinned', value)} label={ru.notes.fields.pinned} />
        <span className="grow" />
        {note && <span className="dim mono">{formatDateTime(note.updatedAt)}</span>}
      </div>
      {v.private && <div className="dim mono">&gt; {ru.notes.privateHint}</div>}
      <Tabs
        tabs={(['edit', 'preview', 'split'] as const).map((m) => ({ id: m, label: ru.notes.modes[m] ?? m }))}
        value={mode}
        onChange={setMode}
      />
      <div ref={modeRef} className={cx(mode === 'split' && 'editor-split')}>
        {mode !== 'preview' && (
          <Field error={form.errors['body']}>
            <Textarea className="editor-area" mono value={v.body} placeholder={ru.notes.fields.body} onChange={(e) => form.set('body', e.target.value)} />
          </Field>
        )}
        {mode !== 'edit' && (
          <div className="panel">
            <div className="panel__body">
              <Markdown source={v.body} />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function DeskNotes({ params }: ScreenProps) {
  const [q, setQ] = useState('');
  const [tag, setTag] = useState<string | null>(null);
  const [selected, setSelected] = useState<number | 'new' | null>(null);
  const list = useQuery(() => notes.list({ ...(q.trim() ? { q: q.trim() } : {}), ...(tag ? { tag } : {}) }), [q, tag], ['notes']);
  const tags = useQuery(() => notes.tags(), [], ['notes']);

  if (useArrival(params)) {
    if (params.id !== undefined) setSelected(params.id);
    if (params.action === 'create') setSelected('new');
  }

  return (
    <div className="memory__pane">
      <div className="screen__toolbar">
        <span className="dim mono">{list.data ? ru.notes.found(list.data.total) : ''}</span>
        <span className="grow" />
        <Button small onClick={() => setSelected('new')}>
          + {ru.notes.add}
        </Button>
      </div>
      <div className="memory__desk">
        <div className="pane-layout">
          <div className="pane-layout__list">
            <div style={{ padding: 'var(--space-3)' }} className="stack stack--tight">
              <Input placeholder={ru.notes.searchPlaceholder} value={q} onChange={(e) => setQ(e.target.value)} />
              <div className="chips">
                <Chip active={tag === null} onClick={() => setTag(null)}>
                  {ru.notes.allTags}
                </Chip>
                {(tags.data ?? []).slice(0, 24).map((t) => (
                  <Chip key={t.tag} active={tag === t.tag} count={t.count} onClick={() => setTag(tag === t.tag ? null : t.tag)}>
                    #{t.tag}
                  </Chip>
                ))}
              </div>
            </div>
            {list.data && list.data.items.length === 0 && (
              <div style={{ padding: '0 var(--space-3)' }}>
                <Empty>{q || tag ? ru.common.nothingFound : ru.notes.empty}</Empty>
              </div>
            )}
            <ul className="list">
              {(list.data?.items ?? []).map((n) => (
                <li key={n.id} className={cx('listitem', selected === n.id && 'listitem--active')} onClick={() => setSelected(n.id)}>
                  <span className="row">
                    <span className="truncate grow">{n.title}</span>
                    {n.pinned && <span className="dim mono">↑</span>}
                    {n.private && <Badge tone="warn">{ru.notes.privateBadge}</Badge>}
                  </span>
                  <Snippet text={n.snippet} />
                  {n.tags.length > 0 && <span className="dim mono" data-no-translate style={{ fontSize: 'var(--font-size-sm)' }}>{n.tags.map((t) => `#${t}`).join(' ')}</span>}
                </li>
              ))}
            </ul>
          </div>
          <div className="pane-layout__main">
            {selected === null ? <Empty>{ru.notes.select}</Empty> : <NoteEditor key={String(selected)} id={selected} onSaved={setSelected} onDeleted={() => setSelected(null)} />}
          </div>
        </div>
      </div>
    </div>
  );
}

function NotesScreen({ params }: ScreenProps) {
  // the galaxy is the face of the memory; the vault graph stays for editing the Obsidian notes
  const [tab, setTab] = useState<'galaxy' | 'graph' | 'desk'>('galaxy');
  const [vaultPath, setVaultPath] = useState<string | null>(null);
  if (useArrival(params)) {
    if (params.id !== undefined || params.action === 'create') setTab('desk');
    if (params.path) setTab('graph');
  }
  const swapRef = useRef<HTMLDivElement>(null);
  useSwapIn(swapRef, tab, ['galaxy', 'graph', 'desk']);
  return (
    <div className="screen" ref={swapRef}>
      <ScreenHeader title={ru.notes.title} />
      <div className="screen__toolbar">
        <Tabs
          tabs={(['galaxy', 'graph', 'desk'] as const).map((id) => ({ id, label: ru.vault.tabs[id] ?? id }))}
          value={tab}
          onChange={setTab}
        />
      </div>
      {tab === 'galaxy' ? (
        <MemoryGalaxyView
          onOpenVault={(path) => {
            setVaultPath(path);
            setTab('graph');
          }}
        />
      ) : tab === 'graph' ? (
        <VaultGraphView focus={vaultPath ?? params.path ?? null} />
      ) : (
        <DeskNotes params={params} />
      )}
    </div>
  );
}

export default defineUi({
  id: 'notes',
  title: ru.nav.notes,
  sigil: 'diamond',
  Screen: NotesScreen,
  commands: () => [{ id: 'notes:new', title: ru.palette.newNote, keywords: 'note заметка память', run: () => useNav.getState().go('notes', { action: 'create' }) }],
});
