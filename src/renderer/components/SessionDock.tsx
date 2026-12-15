import { useCallback, useEffect, useRef, useState } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import '../styles/sessions.css';
import { agentsContract, type BridgeInfo, type BridgeUsage, type SessionId } from '@modules/agents/contract';
import { api } from '@renderer/lib/api';
import { errorText } from '@renderer/lib/errors';
import { useSwapIn } from '@renderer/lib/swap';
import { notify } from '@renderer/store/ui';
import { level, useSessions } from '@renderer/store/sessions';
import { useNow } from '../lib/use-now';

const agents = api(agentsContract);

const TITLES: Record<SessionId, string> = { llivel: 'Лливель', eye: 'Глаз' };
/** what «сохраниться» types into the session: the usual save point, then a fresh start is cheap */
const SAVE_PROMPT = 'Сделай точку сохранения в память: что сделано за сессию, что в работе, что дальше. Коротко.';

const resetIn = (iso: string): string => {
  const ms = new Date(iso).getTime() - Date.now();
  if (ms <= 0) return 'сброшен';
  const h = Math.floor(ms / 3_600_000);
  const d = Math.floor(h / 24);
  return d >= 1 ? `сброс ${d} д ${h % 24} ч` : `сброс ${h} ч ${Math.floor((ms % 3_600_000) / 60_000)} мин`;
};

/** «5ч 22% · неделя 6% · контекст 41%», each coloured by how tight it is. */
export function UsageLine({ usage }: { usage: BridgeUsage | undefined }) {
  if (!usage) return <span className="sdock__usage is-none">лимиты появятся после первого ответа</span>;
  const part = (label: string, pct: number | null | undefined, warn: number, danger: number, title?: string) => (
    <span className={`sdock__pct is-${level(pct, warn, danger)}`} title={title}>
      {label} {pct == null ? '—' : `${pct}%`}
    </span>
  );
  return (
    <span className="sdock__usage">
      {part('5ч', usage.fiveHour?.pct, 70, 90, usage.fiveHour ? resetIn(usage.fiveHour.resetsAt) : undefined)}
      {part('неделя', usage.week?.pct, 70, 85, usage.week ? resetIn(usage.week.resetsAt) : undefined)}
      {part('контекст', usage.context, 60, 80, 'чем полнее контекст, тем дороже каждый ответ')}
    </span>
  );
}

/** A live terminal attached to one bridge session. Reconnects by itself while it is shown. */
function SessionTerminal({ info, id }: { info: BridgeInfo; id: SessionId }) {
  const host = useRef<HTMLDivElement>(null);
  const sock = useRef<WebSocket | null>(null);
  const port = info.port;
  const token = info.token;

  useEffect(() => {
    const el = host.current;
    if (!el || !port || !token) return;
    const chrome = document.documentElement.dataset.skin === 'chrome';
    const term = new Terminal({
      fontFamily: '"Cascadia Mono", Consolas, ui-monospace, monospace',
      fontSize: 13,
      lineHeight: 1.15,
      cursorBlink: true,
      scrollback: 8000,
      allowProposedApi: false,
      // in the chrome skin the terminal is a black pane set into the glass, rounded like it (chrome.css)
      theme: { background: chrome ? '#000000' : '#07060b', foreground: '#e8ecf1', cursor: '#e8ecf1', selectionBackground: '#3b2a52', black: '#07060b', brightBlack: '#6f7782' },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(el);
    let closed = false;
    let retry: ReturnType<typeof setTimeout> | null = null;
    const send = (m: unknown) => {
      if (sock.current?.readyState === WebSocket.OPEN) sock.current.send(JSON.stringify(m));
    };
    const sizeUp = () => {
      try {
        fit.fit();
      } catch {
        /* hidden: no size yet */
      }
      send({ t: 'resize', cols: term.cols, rows: term.rows });
    };
    const connect = () => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/attach?id=${id}&token=${token}`);
      sock.current = ws;
      ws.onopen = sizeUp;
      ws.onmessage = (ev: MessageEvent<string>) => {
        const m = JSON.parse(ev.data) as { t: string; data?: string };
        if (m.t === 'buffer') {
          term.reset();
          if (m.data) term.write(m.data);
        } else if (m.t === 'out' && m.data) term.write(m.data);
      };
      ws.onclose = () => {
        if (!closed) retry = setTimeout(connect, 1500);
      };
    };
    connect();
    const input = term.onData((data) => send({ t: 'in', data }));
    const ro = new ResizeObserver(sizeUp);
    ro.observe(el);
    term.focus();
    return () => {
      closed = true;
      if (retry) clearTimeout(retry);
      ro.disconnect();
      input.dispose();
      sock.current?.close();
      sock.current = null;
      term.dispose();
    };
  }, [id, port, token]);

  return <div className="sdock__term" ref={host} />;
}

/**
 * The session window: Llivel and the Eye as their real Claude Code terminals, kept alive by the bridge outside
 * the app. Opens from anywhere (Ctrl+` or the button), and from the cathedral when you walk up to one of them.
 */
export function SessionDock() {
  const { open, active, setActive, hide, toggle } = useSessions();
  const [info, setInfo] = useState<BridgeInfo | null>(null);
  const [busy, setBusy] = useState(false);
  // the other one's terminal comes in from its tab's side (lib/swap.ts)
  const swapRef = useRef<HTMLElement>(null);
  useSwapIn(swapRef, active, ['llivel', 'eye']);

  const refresh = useCallback(() => agents.bridgeInfo().then(setInfo, (e: unknown) => notify(errorText(e), 'warn')), []);
  const now = useNow(open ? 1000 : null);

  useEffect(() => {
    if (!open) return;
    void refresh();
    const t = setInterval(() => void refresh(), 5000);
    return () => clearInterval(t);
  }, [open, refresh]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey && (e.key === '`' || e.key === 'ё' || e.code === 'Backquote')) {
        e.preventDefault();
        toggle();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [toggle]);

  const act = async (fn: () => Promise<BridgeInfo>) => {
    setBusy(true);
    try {
      setInfo(await fn());
    } catch (e) {
      notify(errorText(e), 'warn');
    } finally {
      setBusy(false);
    }
  };

  const session = info?.sessions.find((s) => s.id === active);
  const usage = info?.usage.find((u) => u.account === active);
  const saveRound = () => {
    if (!info?.port || !info.token) return;
    const ws = new WebSocket(`ws://127.0.0.1:${info.port}/attach?id=${active}&token=${info.token}`);
    ws.onopen = () => {
      ws.send(JSON.stringify({ t: 'in', data: SAVE_PROMPT }));
      setTimeout(() => {
        ws.send(JSON.stringify({ t: 'in', data: '\r' }));
        setTimeout(() => ws.close(), 300);
      }, 150);
    };
  };

  return (
    <>
      {!open && (
        <button type="button" className="sdock__fab" onClick={toggle} title="Лливель и Глаз (Ctrl+`)">
          ♠ 𓂀
        </button>
      )}
      {open && (
        <aside className="sdock" aria-label="Сессии Лливель и Глаза" ref={swapRef}>
          <header className="sdock__head">
            <div className="sdock__tabs">
              {(['llivel', 'eye'] as SessionId[]).map((id) => {
                const s = info?.sessions.find((x) => x.id === id);
                const recent = s?.lastOutputAt && now - new Date(s.lastOutputAt).getTime() < 4000;
                return (
                  <button type="button" key={id} className={active === id ? 'is-on' : ''} onClick={() => setActive(id)}>
                    <span className={`sdock__dot ${s?.running ? (recent ? 'is-busy' : 'is-live') : ''}`} />
                    {TITLES[id]}
                  </button>
                );
              })}
            </div>
            <UsageLine usage={usage} />
            <button type="button" className="sdock__x" onClick={hide} aria-label="закрыть">
              ×
            </button>
          </header>
          {!info ? (
            <div className="sdock__empty">подключаюсь к мосту…</div>
          ) : !info.installed ? (
            <div className="sdock__empty">
              Мост сессий не установлен. В папке REVERSE: <code>npm run bridge:install</code>
            </div>
          ) : !info.running ? (
            <div className="sdock__empty">
              Мост не отвечает. Нужен Node.js в PATH; журнал: <code>%APPDATA%\S3X DESK\bridge\bridge.log</code>
              <button type="button" className="sdock__btn" onClick={() => void refresh()}>
                ещё раз
              </button>
            </div>
          ) : session?.running ? (
            <SessionTerminal key={active} info={info} id={active} />
          ) : (
            <div className="sdock__empty">
              <p>{TITLES[active]} сейчас не запущен(а) в мосте.</p>
              <p className="sdock__hint">Если этот разговор открыт в обычном терминале — сначала закрой его там, иначе две копии будут писать в одну сессию.</p>
              <div className="sdock__row">
                <button type="button" className="sdock__btn is-main" disabled={busy} onClick={() => void act(() => agents.bridgeStart({ id: active, mode: 'continue' }))}>
                  продолжить последний разговор
                </button>
                <button type="button" className="sdock__btn" disabled={busy} onClick={() => void act(() => agents.bridgeStart({ id: active, mode: 'new' }))}>
                  новый разговор
                </button>
              </div>
            </div>
          )}
          {session?.running && (
            <footer className="sdock__foot">
              <button type="button" className={`sdock__btn ${level(usage?.context, 60, 80) !== 'ok' && usage?.context != null ? 'is-main' : ''}`} onClick={saveRound} title="напишет в сессию просьбу сохранить точку в память">
                сохраниться
              </button>
              <button type="button" className="sdock__btn" disabled={busy} onClick={() => void act(() => agents.bridgeStop({ id: active }))}>
                остановить
              </button>
              <span className="sdock__note">окно живёт в мосте: перезапуск REVERSE разговор не обрывает</span>
            </footer>
          )}
        </aside>
      )}
    </>
  );
}
