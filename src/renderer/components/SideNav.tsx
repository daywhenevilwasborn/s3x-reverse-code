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

export function SideNav() {
  const screen = useNav((s) => s.screen);
  const go = useNav((s) => s.go);
  const unread = useApp((s) => s.unread);
  const contactable = useApp((s) => s.contactable);
  const restartRequired = useApp((s) => s.restartRequired);
  const hidden = useApp((s) => s.settings?.reverse.hiddenModules ?? []);
  const shown = uiModules.filter((m) => !hidden.includes(m.id) || m.id === screen);

  const badge = (id: string): string | null => {
    if (id === 'signals' && unread > 0) return String(unread);
    if (id === 'leads' && contactable > 0) return String(contactable);
    if (id === 'settings' && restartRequired) return '!';
    return null;
  };

  return (
    <nav className="sidenav">
      <ul className="sidenav__list">
        {shown.map((m, i) => (
          <li key={m.id}>
            <button
              type="button"
              className={cx('navitem', screen === m.id && 'navitem--active')}
              data-accent={m.sigil}
              onClick={() => go(m.id)}
              title={i < 9 ? `Ctrl+${i + 1}` : undefined}
              aria-current={screen === m.id ? 'page' : undefined}
            >
              <span className="navitem__index">{String(i + 1).padStart(2, '0')}</span>
              <Sigil name={m.sigil} className="navitem__sigil" />
              <span className="navitem__label">{m.title}</span>
              {badge(m.id) && <span className="navitem__badge">{badge(m.id)}</span>}
            </button>
          </li>
        ))}
      </ul>
      <SysLog />
    </nav>
  );
}
