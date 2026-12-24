import { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { agentsContract, type AgentInfo, type BridgeInfo, type SessionId } from '../contract';
import { api } from '@renderer/lib/api';
import { level, useSessions } from '@renderer/store/sessions';
import { DEPARTMENT_INFO } from '../run/roster';
import { AVATAR_LABELS, AVATAR_OPTIONS, readAvatar, type AvatarConfig } from './avatar';
import { CathedralWorld, type CameraMode, type FigureState, type MoveKeys, type Quality } from './world';
import './cathedral.css';
import { useLatest } from '@renderer/lib/use-latest';

const agentsApi = api(agentsContract);
const QUALITY_KEY = 'reverse.cathedral.quality';
const AVATAR_KEY = 'reverse.cathedral.avatar';

const load = (key: string): string | null => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};
const save = (key: string, value: string): void => {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* private storage: the choice lasts this session */
  }
};

/** Typing in a field must never walk the figure. */
const isTyping = (t: EventTarget | null): boolean => {
  const el = t as HTMLElement | null;
  return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
};

const KEYMAP: Record<string, keyof MoveKeys> = {
  w: 'f',
  ц: 'f',
  arrowup: 'f',
  s: 'b',
  ы: 'b',
  arrowdown: 'b',
  a: 'l',
  ф: 'l',
  arrowleft: 'l',
  d: 'r',
  в: 'r',
  arrowright: 'r',
  shift: 'run',
};

/**
 * The office as a place: chrome workers at their stations inside a gothic cathedral, Llivel and the Eye at the
 * armillary, and the owner's own figure that walks (WASD, Shift to run). C ties or frees the camera, Esc goes back to
 * the overview. Same data and selection as the flat map: clicking a worker opens its panel on the right.
 */
export function Cathedral({
  list,
  busy,
  selected,
  paused,
  onPick,
}: {
  list: AgentInfo[];
  busy: Set<number>;
  selected: number | null;
  paused: boolean;
  onPick: (id: number) => void;
}) {
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const world = useRef<CathedralWorld | null>(null);
  const angle = useRef<HTMLSpanElement>(null);
  const [quality, setQuality] = useState<Quality>(() => (load(QUALITY_KEY) === 'low' ? 'low' : 'high'));
  const [avatar, setAvatar] = useState<AvatarConfig>(() => readAvatar(load(AVATAR_KEY)));
  const [editing, setEditing] = useState(false);
  const [mode, setMode] = useState<CameraMode>('free');
  const [hover, setHover] = useState<{ id: number; x: number; y: number } | null>(null);
  // a click on Llivel or the Eye opens their live session as well as the panel
  const pickFigure = (id: number) => {
    onPick(id);
    const slug = list.find((a) => a.id === id)?.slug;
    if (slug === 'llivel' || slug === 'eye') useSessions.getState().show(slug);
  };
  // limits and context of both sessions, shown over our figures
  const [bridge, setBridge] = useState<BridgeInfo | null>(null);
  const [bridgeAt, setBridgeAt] = useState(0);
  useEffect(() => {
    let alive = true;
    const pull = () =>
      void agentsApi
        .bridgeInfo()
        .then((b) => {
          if (!alive) return;
          setBridge(b);
          setBridgeAt(Date.now());
        })
        .catch(() => undefined);
    pull();
    const t = setInterval(pull, 15000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);
  const staffIds = useMemo(() => {
    const out: Partial<Record<SessionId, number>> = {};
    for (const a of list) if (a.slug === 'llivel' || a.slug === 'eye') out[a.slug] = a.id;
    return out;
  }, [list]);
  const staffRef = useLatest(staffIds);
  const tagEls = useRef<Partial<Record<SessionId, HTMLDivElement | null>>>({});
  const avatarRef = useLatest(avatar);

  const figures = useMemo<FigureState[]>(
    () => list.map((a) => ({ id: a.id, slug: a.slug, name: a.name, department: a.department, busy: busy.has(a.id) || a.running > 0, waiting: a.waitingOwner > 0 })),
    [list, busy],
  );
  const figuresRef = useLatest(figures);

  // the world lives as long as the tab and the chosen quality
  useEffect(() => {
    const el = wrap.current;
    const cv = canvas.current;
    if (!el || !cv) return;
    const w = new CathedralWorld(cv, quality);
    world.current = w;
    w.setFigures(figuresRef.current);
    w.setAvatar(avatarRef.current);
    w.onModeChange(setMode);
    // dev only: the demo page drives the camera for screenshots
    if (import.meta.env.DEV) (window as unknown as { __cathedral?: CathedralWorld }).__cathedral = w;
    const size = () => w.resize(el.clientWidth, el.clientHeight);
    size();
    const ro = new ResizeObserver(size);
    ro.observe(el);
    let visible = true;
    const io = new IntersectionObserver(([e]) => {
      visible = !!e?.isIntersecting;
    });
    io.observe(el);
    let raf = 0;
    const loop = () => {
      raf = requestAnimationFrame(loop);
      if (!visible || document.hidden) return;
      w.frame();
      for (const sid of ['llivel', 'eye'] as SessionId[]) {
        const tag = tagEls.current[sid];
        const aid = staffRef.current[sid];
        if (!tag) continue;
        const p = aid != null ? w.screenOf(aid, el.clientWidth, el.clientHeight) : null;
        tag.style.display = p ? 'grid' : 'none';
        // we stand side by side: Llivel's tag leans left, the Eye's right, so they never cover each other
        if (p) tag.style.transform = `translate(${Math.round(p.x)}px, ${Math.round(p.y - 26)}px) translate(${sid === 'llivel' ? '-100%' : '0%'}, -100%)`;
      }
      if (angle.current) angle.current.textContent = `${w.azimuth().toFixed(1).padStart(5, '0')}°`;
    };
    raf = requestAnimationFrame(loop);

    // the keyboard: only while the cathedral is on screen and nobody types in a field
    const keys: MoveKeys = { f: false, b: false, l: false, r: false, run: false };
    const onKey = (down: boolean) => (e: KeyboardEvent) => {
      if (!visible || isTyping(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;
      const k = e.key.toLowerCase();
      if (down && (k === 'c' || k === 'с')) {
        w.setMode(w.cameraMode === 'follow' ? 'free' : 'follow');
        return;
      }
      if (down && k === 'escape') {
        w.setMode('free');
        return;
      }
      const slot = KEYMAP[k];
      if (!slot) return;
      if (k.startsWith('arrow')) e.preventDefault();
      keys[slot] = down;
      w.setKeys({ ...keys });
    };
    const kd = onKey(true);
    const ku = onKey(false);
    const release = () => {
      keys.f = keys.b = keys.l = keys.r = keys.run = false;
      w.setKeys({ ...keys });
    };
    window.addEventListener('keydown', kd);
    window.addEventListener('keyup', ku);
    window.addEventListener('blur', release);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      io.disconnect();
      window.removeEventListener('keydown', kd);
      window.removeEventListener('keyup', ku);
      window.removeEventListener('blur', release);
      w.dispose();
      world.current = null;
    };
  }, [quality, avatarRef, staffRef, figuresRef]);

  useEffect(() => {
    world.current?.setFigures(figures);
  }, [figures]);

  useEffect(() => {
    world.current?.setPicked(selected, true);
  }, [selected]);

  const changeAvatar = (patch: Partial<AvatarConfig>) => {
    const next = readAvatar(JSON.stringify({ ...avatar, ...patch }));
    setAvatar(next);
    save(AVATAR_KEY, JSON.stringify(next));
    world.current?.setAvatar(next);
  };

  // a click is a press and release without much travel; a drag turns the view
  const down = useRef<{ x: number; y: number } | null>(null);
  const ndc = (e: React.PointerEvent): THREE.Vector2 => {
    const r = canvas.current!.getBoundingClientRect();
    return new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  };
  const onPointerDown = (e: React.PointerEvent) => {
    down.current = { x: e.clientX, y: e.clientY };
  };
  const onPointerUp = (e: React.PointerEvent) => {
    const d = down.current;
    down.current = null;
    if (!d || Math.hypot(e.clientX - d.x, e.clientY - d.y) > 5) return;
    const id = world.current?.pick(ndc(e));
    if (id != null) pickFigure(id);
  };
  const onPointerMove = (e: React.PointerEvent) => {
    if (down.current) return;
    const id = world.current?.pick(ndc(e)) ?? null;
    if (id === null) {
      if (hover) setHover(null);
      return;
    }
    const r = canvas.current!.getBoundingClientRect();
    setHover({ id, x: e.clientX - r.left, y: e.clientY - r.top });
  };

  const hovered = hover ? list.find((a) => a.id === hover.id) : undefined;
  const working = figures.filter((f) => f.busy).length;
  const waiting = figures.filter((f) => f.waiting).length;
  const toggleQuality = () => {
    const next: Quality = quality === 'high' ? 'low' : 'high';
    save(QUALITY_KEY, next);
    setQuality(next);
  };
  const openEditor = () => {
    setEditing((v) => !v);
    if (!editing) world.current?.focusPlayer();
  };

  const choice = <K extends 'build' | 'head' | 'coat' | 'finish' | 'sigil'>(key: K) => (
    <div className="cathedral__row" key={key}>
      <span>{AVATAR_LABELS[key]}</span>
      <div className="cathedral__chips">
        {AVATAR_OPTIONS[key].map((v) => (
          <button type="button" key={v} className={avatar[key] === v ? 'is-on' : ''} onClick={() => changeAvatar({ [key]: v } as Partial<AvatarConfig>)}>
            {AVATAR_LABELS[v] ?? v}
          </button>
        ))}
      </div>
    </div>
  );

  return (
    <div className="cathedral" ref={wrap}>
      <canvas
        ref={canvas}
        tabIndex={0}
        className={hovered ? 'cathedral__canvas is-pointing' : 'cathedral__canvas'}
        onPointerDown={onPointerDown}
        onPointerUp={onPointerUp}
        onPointerMove={onPointerMove}
        onPointerLeave={() => setHover(null)}
      />
      <div className="cathedral__hud cathedral__hud--tl">
        <div className="cathedral__title">S.3.X. // REVERSE</div>
        <div className="cathedral__sub">
          {paused ? 'STATE PAUSED' : 'STATE STABLE'} · AGENTS {String(list.length).padStart(3, '0')} · WORKING {String(working).padStart(2, '0')}
          {waiting ? ` · WAITING ${String(waiting).padStart(2, '0')}` : ''}
        </div>
      </div>
      <div className="cathedral__hud cathedral__hud--tr">
        <button type="button" className={editing ? 'cathedral__btn is-on' : 'cathedral__btn'} onClick={openEditor}>
          ПЕРСОНАЖ
        </button>
        <button type="button" className={mode === 'follow' ? 'cathedral__btn is-on' : 'cathedral__btn'} onClick={() => world.current?.setMode(mode === 'follow' ? 'free' : 'follow')} title="клавиша C; Esc — обзор">
          {mode === 'follow' ? 'КАМЕРА · ЗА МНОЙ' : 'КАМЕРА · ОБЗОР'}
        </button>
      </div>
      <div className="cathedral__hud cathedral__hud--bl">
        <span className={paused ? 'cathedral__dot is-paused' : 'cathedral__dot'} /> &gt; {paused ? 'SYSTEM PAUSED' : 'SYSTEM ONLINE'}
        <span className="cathedral__keys">WASD — идти · SHIFT — бег · C — камера · ESC — обзор</span>
      </div>
      <div className="cathedral__hud cathedral__hud--br">
        <button type="button" className="cathedral__btn" onClick={toggleQuality} title="качество: отражения, тени, свечение, туман">
          {quality === 'high' ? 'Q · HIGH' : 'Q · LOW'}
        </button>
        <span ref={angle}>000.0°</span>
      </div>
      {editing && (
        <div className="cathedral__editor">
          <div className="cathedral__editor-title">ПЕРСОНАЖ</div>
          <label className="cathedral__row">
            <span>{AVATAR_LABELS.name}</span>
            <input value={avatar.name} maxLength={24} onChange={(e) => changeAvatar({ name: e.target.value })} />
          </label>
          {choice('build')}
          {choice('head')}
          {choice('coat')}
          {choice('finish')}
          <div className="cathedral__row">
            <span>{AVATAR_LABELS.accent}</span>
            <div className="cathedral__chips">
              {AVATAR_OPTIONS.accent.map((c) => (
                <button type="button" key={c} className={avatar.accent === c ? 'cathedral__swatch is-on' : 'cathedral__swatch'} style={{ background: c }} onClick={() => changeAvatar({ accent: c })} aria-label={c} />
              ))}
            </div>
          </div>
          {choice('sigil')}
          <div className="cathedral__row">
            <span>{AVATAR_LABELS.cape}</span>
            <div className="cathedral__chips">
              <button type="button" className={avatar.cape ? 'is-on' : ''} onClick={() => changeAvatar({ cape: true })}>
                есть
              </button>
              <button type="button" className={!avatar.cape ? 'is-on' : ''} onClick={() => changeAvatar({ cape: false })}>
                нет
              </button>
            </div>
          </div>
          <label className="cathedral__row">
            <span>{AVATAR_LABELS.height}</span>
            <input type="range" min={0.9} max={1.15} step={0.01} value={avatar.height} onChange={(e) => changeAvatar({ height: Number(e.target.value) })} />
          </label>
          <button type="button" className="cathedral__btn" onClick={() => setEditing(false)}>
            ГОТОВО
          </button>
        </div>
      )}
      {(['llivel', 'eye'] as SessionId[]).map((sid) => {
        const u = bridge?.usage.find((x) => x.account === sid);
        const ses = bridge?.sessions.find((x) => x.id === sid);
        // typing = wrote something within 6 s of the last look at the sessions
          const typing = !!ses?.lastOutputAt && bridgeAt - new Date(ses.lastOutputAt).getTime() < 6000;
        return (
          <div key={sid} className="cathedral__staff" ref={(n) => {
              tagEls.current[sid] = n;
            }} style={{ display: 'none' }}>
            <span className="cathedral__staff-state">{ses?.running ? (typing ? '…' : '●') : '○'}</span>
            <span className={`sdock__pct is-${level(u?.fiveHour?.pct, 70, 90)}`}>5ч {u?.fiveHour ? `${u.fiveHour.pct}%` : '—'}</span>
            <span className={`sdock__pct is-${level(u?.week?.pct, 70, 85)}`}>нед {u?.week ? `${u.week.pct}%` : '—'}</span>
            <span className={`sdock__pct is-${level(u?.context, 60, 80)}`}>ctx {u?.context != null ? `${u.context}%` : '—'}</span>
          </div>
        );
      })}
      {hovered && hover && (
        <div className="cathedral__tag" style={{ left: hover.x + 14, top: hover.y + 10 }}>
          <b>{hovered.name}</b>
          <span>{DEPARTMENT_INFO[hovered.department].title}</span>
          <span>{hovered.running ? 'в работе' : hovered.waiting ? `ждёт «да»: ${hovered.waiting}` : 'свободен'}</span>
        </div>
      )}
    </div>
  );
}
