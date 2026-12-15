import { useEffect, useRef, useState } from 'react';
import { create } from 'zustand';
import { agentsContract, type BrowserPanelState } from '@modules/agents/contract';
import { api } from '../lib/api';
import { IS_OVERLAY, onPresenceMsg, post } from '../lib/channel';
import { cx } from '../lib/cx';
import { useDeskEvent } from '../lib/events';
import { useStage } from '../store/stage';
import '../styles/browser.css';
import { useChanged } from '../lib/use-changed';

const agents = api(agentsContract);

const CLOSED: BrowserPanelState = { open: false, url: '', title: '', loading: false, canBack: false, canForward: false };

export const useBrowser = create<{ state: BrowserPanelState; set: (s: BrowserPanelState) => void }>((set) => ({ state: CLOSED, set: (state) => set({ state }) }));

/** Opens a page in the browser inside REVERSE (from the floating window: in the main window, brought forward). */
export async function openBrowser(url: string): Promise<void> {
  if (IS_OVERLAY) {
    post({ t: 'browser', url });
    void agents.presenceShowMain();
    return;
  }
  useBrowser.getState().set(await agents.browserOpen({ url }));
}

/**
 * The browser panel: a toolbar (back, forward, reload, the address, close) and the place where the real page is laid
 * by the main process. The page is a native view above the app, so it steps aside while a report is on the screen.
 */
export function BrowserPanel() {
  const state = useBrowser((s) => s.state);
  const stageOpen = useStage((s) => s.open);
  const host = useRef<HTMLDivElement>(null);
  const [address, setAddress] = useState('');

  useDeskEvent((e) => {
    if (e.type === 'browser:state') useBrowser.getState().set(e.state);
  });
  useEffect(() => onPresenceMsg((m) => m.t === 'browser' && void openBrowser(m.url)), []);
  if (useChanged(state.url)) setAddress(state.url);

  // keep the native page exactly over the panel (the window and the layout may change at any time)
  const show = state.open && !stageOpen;
  useEffect(() => {
    if (!show) {
      void agents.browserBounds({ rect: null });
      return;
    }
    let raf = 0;
    let last = '';
    const loop = () => {
      const r = host.current?.getBoundingClientRect();
      if (r) {
        const key = `${r.left},${r.top},${r.width},${r.height}`;
        if (key !== last) {
          last = key;
          void agents.browserBounds({ rect: { x: r.left, y: r.top, w: r.width, h: r.height } });
        }
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [show]);

  if (!state.open) return null;
  const nav = (action: 'back' | 'forward' | 'reload' | 'close') => void agents.browserNav({ action }).then((s) => useBrowser.getState().set(s));
  return (
    <aside className="webpanel" aria-label="Браузер">
      <div className="webpanel__bar">
        <button type="button" disabled={!state.canBack} onClick={() => nav('back')} title="назад">
          ◂
        </button>
        <button type="button" disabled={!state.canForward} onClick={() => nav('forward')} title="вперёд">
          ▸
        </button>
        <button type="button" onClick={() => nav('reload')} title="обновить">
          {state.loading ? '·' : '↻'}
        </button>
        <input
          className="webpanel__url mono"
          value={address}
          onChange={(e) => setAddress(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && address.trim()) void openBrowser(address.trim());
          }}
          spellCheck={false}
          aria-label="адрес"
        />
        <button type="button" onClick={() => nav('close')} title="закрыть браузер">
          ✕
        </button>
      </div>
      <div className={cx('webpanel__title mono', state.loading && 'is-loading')}>{state.title || state.url}</div>
      <div className="webpanel__page" ref={host}>
        {stageOpen && <div className="webpanel__hidden mono">страница скрыта, пока открыт отчёт</div>}
      </div>
    </aside>
  );
}
