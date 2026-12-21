import { useEffect, useMemo, useRef, useState } from 'react';
import { appContract } from '@shared/contracts/core';
import type { SearchHit } from '@shared/types';
import { ru } from '../i18n/ru';
import { api } from '../lib/api';
import { cx } from '../lib/cx';
import { useChanged } from '../lib/use-changed';
import type { PaletteCommand } from '../module-types';
import { uiModules } from '../modules';
import { useApp } from '../store/app';
import { useNav } from '../store/nav';
import { useUi } from '../store/ui';
import { useTitle } from '../store/title';
import { tr } from '@renderer/i18n/language';

const app = api(appContract);

type Item = { kind: 'command'; command: PaletteCommand } | { kind: 'hit'; hit: SearchHit };

/** Module search answers, tagged with the query they answer. */
type Found = { q: string; hits: SearchHit[] };
const NOTHING: Found = { q: '', hits: [] };

/** Ctrl+K: go to a screen, run a command, or search across every module. */
export function CommandPalette() {
  const open = useUi((s) => s.palette);
  const setPalette = useUi((s) => s.setPalette);
  const go = useNav((s) => s.go);
  const modules = useApp((s) => s.modules);
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<Found>(NOTHING);
  const [index, setIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const commands = useMemo<PaletteCommand[]>(() => {
    const nav = uiModules.map((m) => ({ id: `go:${m.id}`, title: ru.palette.goTo(m.title), keywords: m.id, run: () => go(m.id) }));
    const global: PaletteCommand[] = [
      { id: 'quick-add', title: ru.palette.quickAdd, keywords: 'ctrl+n добавить', run: () => useUi.getState().setQuickAdd('task') },
      { id: 'pending', title: ru.palette.pending, keywords: 'confirm подтвердить', run: () => useUi.getState().setPending(true) },
      { id: 'title', title: 'Главный экран', keywords: 'title заставка загрузка space', run: () => useTitle.getState().show() },
    ];
    return [...uiModules.flatMap((m) => (modules.includes(m.id) ? (m.commands?.() ?? []) : [])), ...global, ...nav];
  }, [go, modules]);

  // every opening starts clean
  if (useChanged(open) && open) {
    setQuery('');
    setFound(NOTHING);
    setIndex(0);
  }
  useEffect(() => {
    if (open) setTimeout(() => inputRef.current?.focus(), 0);
  }, [open]);

  // modules are searched from two letters on; the last answer stays on screen until the next one comes
  const wanted = open && query.trim().length >= 2 ? query.trim() : '';
  if (useChanged(wanted) && !wanted && found.hits.length > 0) setFound(NOTHING);
  const hits = wanted ? found.hits : [];
  const searching = wanted !== '' && found.q !== wanted;
  useEffect(() => {
    if (!wanted) return;
    const t = setTimeout(() => {
      app.search({ q: wanted, limit: 12 }).then(
        (list) => setFound({ q: wanted, hits: list }),
        () => setFound({ q: wanted, hits: [] }),
      );
    }, 150);
    return () => clearTimeout(t);
  }, [wanted]);

  const filtered = useMemo(() => {
    const q = query.trim().toLocaleLowerCase('ru-RU');
    const list = q ? commands.filter((c) => `${c.title} ${tr(c.title)} ${c.keywords ?? ''}`.toLocaleLowerCase('ru-RU').includes(q)) : commands;
    return list.slice(0, 12);
  }, [commands, query]);

  const items: Item[] = [...filtered.map((command) => ({ kind: 'command' as const, command })), ...hits.map((hit) => ({ kind: 'hit' as const, hit }))];

  const queryChanged = useChanged(query);
  const hitsChanged = useChanged(hits.length);
  if (queryChanged || hitsChanged) setIndex(0);

  if (!open) return null;

  const run = (item: Item | undefined) => {
    if (!item) return;
    setPalette(false);
    if (item.kind === 'command') item.command.run();
    else go(item.hit.target.screen, { ...(item.hit.target.id !== undefined ? { id: item.hit.target.id } : {}), ...(item.hit.target.tab ? { tab: item.hit.target.tab } : {}) });
  };

  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && setPalette(false)}>
      <div className="palette" role="dialog" aria-modal="true">
        <input
          ref={inputRef}
          className="palette__input"
          placeholder={ru.palette.placeholder}
          value={query}
          spellCheck={false}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setPalette(false);
            else if (e.key === 'ArrowDown') {
              e.preventDefault();
              setIndex((i) => Math.min(items.length - 1, i + 1));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setIndex((i) => Math.max(0, i - 1));
            } else if (e.key === 'Enter') {
              e.preventDefault();
              run(items[index]);
            }
          }}
        />
        <div className="palette__list">
          {filtered.length > 0 && <div className="palette__group">{ru.palette.commands}</div>}
          {items.map((item, i) => (
            <div key={item.kind === 'command' ? item.command.id : `${item.hit.module}:${item.hit.id}`}>
              {item.kind === 'hit' && i === filtered.length && <div className="palette__group">{ru.palette.results}</div>}
              <button
                type="button"
                className={cx('palette__item', i === index && 'palette__item--active')}
                onMouseEnter={() => setIndex(i)}
                onClick={() => run(item)}
              >
                {item.kind === 'command' ? (
                  <span>{item.command.title}</span>
                ) : (
                  <>
                    <span className="palette__tag">{ru.records[item.hit.kind] ?? item.hit.kind}</span>
                    <span className="truncate">{item.hit.title}</span>
                    <span className="palette__sub truncate">{item.hit.subtitle}</span>
                  </>
                )}
              </button>
            </div>
          ))}
          {query.trim().length >= 2 && !searching && items.length === 0 && <div className="empty palette__empty">{ru.palette.nothing}</div>}
          {searching && hits.length === 0 && <div className="empty palette__empty">{ru.palette.searching}</div>}
        </div>
        <div className="palette__hint">{ru.palette.hint}</div>
      </div>
    </div>
  );
}
