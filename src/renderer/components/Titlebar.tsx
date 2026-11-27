import { useEffect, useState } from 'react';
import { windowContract } from '@shared/contracts/core';
import { AUTONOMY_MAX } from '@shared/settings';
import { ru } from '../i18n/ru';
import { api } from '../lib/api';
import { cx } from '../lib/cx';
import { useApp } from '../store/app';
import { useEye } from '../store/eye';
import { useUi } from '../store/ui';
import { agentsContract } from '@modules/agents/contract';
import { settingsContract } from '@modules/settings/contract';
import { useNav } from '../store/nav';
import { useTitle } from '../store/title';
import { openBrowser, useBrowser } from './BrowserPanel';
import { Eye } from './Eye/Eye';
import { Button } from './ui';

const win = api(windowContract);
const agents = api(agentsContract);
const settingsApi = api(settingsContract);
const SIGNAL_FRESH_MS = 90_000;

const pad2 = (n: number): string => String(n).padStart(2, '0');

/** autonomy / provider / confirm — the instrument's spec lines (top-right). */
function SpecLines() {
  const autonomy = useApp((s) => s.settings?.reverse.autonomy ?? null);
  const provider = useApp((s) => s.provider);
  return (
    <div className="spec" aria-label="spec">
      <div>
        {ru.reverse.spec.autonomy}
        <em>{autonomy === null ? '—' : `${pad2(autonomy)} / ${pad2(AUTONOMY_MAX)}`}</em>
      </div>
      <div>
        {ru.reverse.spec.provider}
        <em className="truncate">{provider || '—'}</em>
      </div>
      <div>
        {ru.reverse.spec.confirm}
        <em>{ru.reverse.spec.outgoing}</em>
      </div>
    </div>
  );
}

/** Frameless title bar: the Eye and the readout, the status line, spec lines, window controls. */
export function Titlebar() {
  const pending = useApp((s) => s.pending);
  const contactable = useApp((s) => s.contactable);
  const lastSignalAt = useApp((s) => s.lastSignalAt);
  const maximized = useApp((s) => s.maximized);
  const eyeState = useEye((s) => s.state);
  const setPending = useUi((s) => s.setPending);
  const setPalette = useUi((s) => s.setPalette);
  const canBack = useNav((s) => s.history.length > 0);
  const back = useNav((s) => s.back);
  const home = useNav((s) => s.home);
  const browserOpen = useBrowser((s) => s.state.open);
  const silence = useApp((s) => s.settings?.app.silence === true);
  // «Тишина» (main/core/silence.ts): one click holds everything the app does by itself; it stays on after a restart
  const toggleSilence = () => {
    void settingsApi
      .update({ section: 'app', patch: { silence: !silence } })
      .then((s) => useApp.getState().setSettings(s))
      .catch(() => undefined);
  };
  const toggleBrowser = () => {
    if (browserOpen) void agents.browserNav({ action: 'close' }).then((st) => useBrowser.getState().set(st));
    else void openBrowser(useBrowser.getState().state.url || 'https://duckduckgo.com/');
  };
  const [, tick] = useState(0);

  const fresh = Date.now() - lastSignalAt < SIGNAL_FRESH_MS;
  useEffect(() => {
    if (!fresh) return;
    const t = setTimeout(() => tick((n) => n + 1), SIGNAL_FRESH_MS);
    return () => clearTimeout(t);
  }, [fresh, lastSignalAt]);

  useEffect(() => {
    void win.state().then((s) => useApp.getState().setMaximized(s.maximized)).catch(() => undefined);
  }, []);

  const status = silence
    ? ru.shell.statusSilence
    : fresh
    ? ru.shell.statusSignal
    : pending > 0
      ? ru.shell.statusPending(pending)
      : contactable > 0
        ? ru.shell.statusLeads(contactable)
        : ru.shell.statusNothing;

  return (
    <header className="titlebar" onDoubleClick={() => void win.toggleMaximize()}>
      <div className="titlebar__brand">
        <Eye size="header" title={ru.reverse.eye[eyeState]} />
        {/* the mark takes you home, like the logo of a site */}
        <button type="button" className="readout readout--home" title="На главную" onClick={home} onDoubleClick={(e) => e.stopPropagation()}>
          <b>{ru.app.readout}</b>
          <em>{ru.reverse.layer}</em>
        </button>
      </div>
      <div className={cx('titlebar__status', fresh && 'titlebar__status--signal', silence && 'titlebar__status--silence')}>
        <span className="truncate">{status}</span>
      </div>
      <div className="titlebar__nav" onDoubleClick={(e) => e.stopPropagation()}>
        <button type="button" className="navbtn" title="Главный экран" aria-label="Главный экран" onClick={() => useTitle.getState().show()}>
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <circle cx="8" cy="8" r="3.1" />
            <ellipse cx="8" cy="8" rx="6.6" ry="2.3" transform="rotate(-18 8 8)" />
          </svg>
        </button>
        <button type="button" className="navbtn" disabled={!canBack} title="Назад (Alt+←)" aria-label="Назад" onClick={back}>
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="M10 3L5 8l5 5" />
          </svg>
        </button>
        <button type="button" className={cx('navbtn', browserOpen && 'navbtn--on')} title={browserOpen ? 'Закрыть браузер' : 'Браузер'} aria-label="Браузер" onClick={toggleBrowser}>
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <circle cx="8" cy="8" r="6.2" />
            <path d="M1.8 8h12.4M8 1.8c1.8 1.7 2.7 3.8 2.7 6.2S9.8 12.5 8 14.2M8 1.8C6.2 3.5 5.3 5.6 5.3 8s.9 4.5 2.7 6.2" />
          </svg>
        </button>
        <button
          type="button"
          className={cx('navbtn', silence && 'navbtn--silence')}
          title={silence ? ru.shell.silenceOff : ru.shell.silenceOn}
          aria-label={ru.shell.silence}
          aria-pressed={silence}
          onClick={toggleSilence}
        >
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <circle cx="8" cy="8" r="6.2" />
            <path d="M6.5 5.6v4.8M9.5 5.6v4.8" />
          </svg>
        </button>
      </div>
      <SpecLines />
      <div className="titlebar__tools" onDoubleClick={(e) => e.stopPropagation()}>
        {pending > 0 && (
          <Button small variant="primary" onClick={() => setPending(true)}>
            {ru.shell.pendingButton(pending)}
          </Button>
        )}
        <Button small variant="ghost" onClick={() => setPalette(true)} title={ru.shell.shortcuts}>
          {ru.shell.paletteButton}
        </Button>
      </div>
      <div className="titlebar__window" onDoubleClick={(e) => e.stopPropagation()}>
        <button type="button" className="winbtn" title={ru.shell.minimize} aria-label={ru.shell.minimize} onClick={() => void win.minimize()}>
          <svg viewBox="0 0 10 10" aria-hidden="true">
            <path d="M1 5.5h8" />
          </svg>
        </button>
        <button
          type="button"
          className="winbtn"
          title={maximized ? ru.shell.restore : ru.shell.maximize}
          aria-label={maximized ? ru.shell.restore : ru.shell.maximize}
          onClick={() => void win.toggleMaximize().then((m) => useApp.getState().setMaximized(m))}
        >
          <svg viewBox="0 0 10 10" aria-hidden="true">
            {maximized ? <path d="M1.5 3.5h5v5h-5zM3.5 3.5v-2h5v5h-2" /> : <path d="M1.5 1.5h7v7h-7z" />}
          </svg>
        </button>
        <button type="button" className="winbtn winbtn--close" title={ru.shell.closeWindow} aria-label={ru.shell.closeWindow} onClick={() => void win.close()}>
          <svg viewBox="0 0 10 10" aria-hidden="true">
            <path d="M1.5 1.5l7 7M8.5 1.5l-7 7" />
          </svg>
        </button>
      </div>
    </header>
  );
}
