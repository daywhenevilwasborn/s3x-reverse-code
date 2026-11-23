import type { CSSProperties } from 'react';
import { ru } from '../i18n/ru';
import { cx } from '../lib/cx';
import { uiModules } from '../modules';
import { useApp } from '../store/app';
import { useNav } from '../store/nav';
import { useSyslog } from '../store/syslog';
import { Sigil } from './glyphs';

/** The last four lines of the system log, typed in (bottom-left). */
function SysLog() {
  const lines = useSyslog((s) => s.lines);
  return (
    <div className="syslog" aria-live="polite" aria-label={ru.reverse.logTitle}>
      {lines.slice(-4).map((line) => (
        <p key={line.id} className={cx('syslog__line', `syslog__line--${line.tone}`)} title={line.text} style={{ '--n': line.text.length + 2 } as CSSProperties}>
          {line.text}
        </p>
      ))}
    </div>
  );
}

/** The side menu in meaning, not in registry order: Лливель first, then work, clients, knowledge, checks, system. */
/**
 * Screens taken out of the menu on 18.11 (Lelouch): the Summary (decoration, its numbers live in «Сегодня»), Tasks (now
 * a panel in «Сегодня»), Templates (the agents write the letters) and System (the Eye and Llivel talk in the office).
 * They still open from Ctrl+K; docs/archived-screens.md says what each was and how it could come back.
 */
export const ARCHIVED_SCREENS = ['dashboard', 'tasks', 'templates', 'system'];

const GROUPS: { title: string; ids: string[] }[] = [
  { title: 'Лливель', ids: ['agents'] },
  { title: 'Работа', ids: ['dashboard', 'today', 'altar', 'market', 'tasks', 'projects'] },
  { title: 'Клиенты', ids: ['leads', 'finder', 'frontoffice', 'templates', 'bids', 'gigs'] },
  { title: 'Знания и показ', ids: ['notes', 'signals', 'content', 'works', 'site', 'portfolio'] },
  { title: 'Проверка', ids: ['quality'] },
  { title: 'Система', ids: ['system', 'telegram', 'settings'] },
];

export function SideNav() {
  const screen = useNav((s) => s.screen);
  const go = useNav((s) => s.go);
  const unread = useApp((s) => s.unread);
  const contactable = useApp((s) => s.contactable);
  const restartRequired = useApp((s) => s.restartRequired);
  const hidden = useApp((s) => s.settings?.reverse.hiddenModules ?? []);
  const shown = uiModules.filter((m) => (!hidden.includes(m.id) && !ARCHIVED_SCREENS.includes(m.id)) || m.id === screen);
  const indexOf = (id: string): number => uiModules.findIndex((m) => m.id === id);

  const badge = (id: string): string | null => {
    if (id === 'signals' && unread > 0) return String(unread);
    if (id === 'leads' && contactable > 0) return String(contactable);
    if (id === 'settings' && restartRequired) return '!';
    return null;
  };

  // modules that no group mentions still appear, at the end
  const known = new Set(GROUPS.flatMap((g) => g.ids));
  const groups = [...GROUPS, { title: 'Ещё', ids: shown.filter((m) => !known.has(m.id)).map((m) => m.id) }];

  return (
    <nav className="sidenav">
      <div className="sidenav__scroll">
        {groups.map((g) => {
          const items = g.ids.map((id) => shown.find((m) => m.id === id)).filter((m): m is NonNullable<typeof m> => !!m);
          if (items.length === 0) return null;
          return (
            <div key={g.title} className="navgroup">
              <div className="navgroup__title mono">{g.title}</div>
              <ul className="sidenav__list">
                {items.map((m) => {
                  const i = indexOf(m.id);
                  return (
                    <li key={m.id}>
                      <button
                        type="button"
                        className={cx('navitem', screen === m.id && 'navitem--active')}
                        data-accent={m.sigil}
                        onClick={() => go(m.id)}
                        title={i < 9 ? `Ctrl+${i + 1}` : undefined}
                        aria-current={screen === m.id ? 'page' : undefined}
                      >
                        <Sigil name={m.sigil} className="navitem__sigil" />
                        <span className="navitem__label">{m.title}</span>
                        {badge(m.id) && <span className="navitem__badge">{badge(m.id)}</span>}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          );
        })}
      </div>
      <SysLog />
    </nav>
  );
}
