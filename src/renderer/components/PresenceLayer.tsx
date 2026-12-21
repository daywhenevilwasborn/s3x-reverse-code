import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { cx } from '../lib/cx';
import { converse, stopAll, toggleVoice } from '../lib/converse';
import { placeOf, type Rect } from '../lib/presence';
import { useProactive } from '../lib/proactive';
import { useWake } from '../lib/wake';
import { prepareAcks } from '../lib/voice';
import { onPresenceMsg } from '../lib/channel';
import { useNav } from '../store/nav';
import { agentsContract } from '@modules/agents/contract';
import { api } from '../lib/api';
import { HintCards } from './PresenceControls';
import { useDock } from '../store/dock';
import { useLlivel, type Persona } from '../store/llivel';
import { useStage } from '../store/stage';
import '../styles/presence.css';
import { NglEyes, type NglMood } from './NglEyes';
import { PresenceOrb } from './PresenceOrb';
import { useOrb } from './LlivelOrb';
import { useRecent } from '../lib/use-now';
import { tr } from '@renderer/i18n/language';
import { truncate } from '@shared/text';

const NAME: Record<Persona, string> = { llivel: 'Лливель', eye: 'Глаз' };
const SIGIL: Record<Persona, string> = { llivel: '♠', eye: '𓂀' };
const MODE_TEXT = { listening: 'слушаю', thinking: 'думаю', speaking: 'говорю' } as const;

/** The stage of the Llivel tab, when it is on screen: the orb lives there instead of the corner. */
function anchorRect(): Rect | null {
  const el = document.querySelector<HTMLElement>('[data-presence-anchor]');
  if (!el) return null;
  const r = el.getBoundingClientRect();
  if (r.width < 40 || r.height < 40) return null;
  const s = Math.min(r.width, r.height);
  return { x: Math.round(r.left + (r.width - s) / 2), y: Math.round(r.top + (r.height - s) / 2), w: Math.round(s), h: Math.round(s) };
}

const clock = (ms: number): string => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
};

/** The task card next to the orb while it works (Rose-style): kind, title, what it does now, a segmented bar, counters. */
export function TaskCard() {
  const task = useLlivel((s) => s.task);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!task) return;
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, [task]);
  if (!task) return null;
  const elapsed = now - task.startedAt;
  // the bar moves with the steps and with time, and never claims to be finished before it is
  const fill = Math.min(0.92, 0.08 + task.steps * 0.07 + elapsed / 240_000);
  const segs = 28;
  return (
    <motion.div className="taskcard" initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 8 }} transition={{ duration: 0.3 }}>
      <div className="taskcard__head mono">
        <span>
          {task.kind === 'research' ? 'ИССЛЕДОВАНИЕ' : 'ЗАДАЧА'} // {SIGIL[task.who]} {NAME[task.who]}
        </span>
        <span>{clock(elapsed)}</span>
      </div>
      <div className="taskcard__title">{truncate(tr(task.title), 64)}</div>
      <div className="taskcard__now mono">{task.note}</div>
      <div className="taskcard__bar" aria-hidden>
        {Array.from({ length: segs }, (_, i) => (
          <i key={i} className={cx(i / segs < fill && 'on', Math.abs(i / segs - fill) < 0.05 && 'head')} />
        ))}
      </div>
      <div className="taskcard__stats mono">
        <span>шагов {task.steps}</span>
        <span>источников {task.sources}</span>
      </div>
    </motion.div>
  );
}

/** «Готово — показать?» with two buttons; the same answer works by voice («да», «покажи», «нет»). */
export function OfferCard() {
  const offer = useLlivel((s) => s.offer);
  if (!offer) return null;
  return (
    <motion.div className="offercard" initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}>
      <div className="taskcard__head mono">
        <span>ГОТОВО // {SIGIL[offer.who]} {NAME[offer.who]}</span>
      </div>
      <div className="taskcard__title">{offer.title}</div>
      <div className="offercard__ask">Показать на экране?</div>
      <div className="offercard__btns">
        <button type="button" className="offercard__yes mono" onClick={() => void converse('да')}>
          да, покажи
        </button>
        <button type="button" className="offercard__no mono" onClick={() => void converse('нет')}>
          потом
        </button>
      </div>
    </motion.div>
  );
}

/** The level meter and the line of what is said, under the big orb (bottom left, like the reference). */
function Meter() {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    let raf = 0;
    const loop = () => {
      const l = useLlivel.getState().level;
      if (ref.current) ref.current.style.transform = `scaleX(${Math.max(0.02, Math.min(1, l)).toFixed(3)})`;
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, []);
  return (
    <span className="presence__meter" aria-hidden>
      <span ref={ref} />
    </span>
  );
}

/**
 * ONE presence for the whole app: a single orb (one WebGL canvas that is never re-created) that moves between its home
 * — the corner, or the stage of the Llivel tab when that tab is open — the middle of the window when it is awake, and
 * the corner while it works or presents. The phase follows what happens: the voice wakes it, a task sends it to work,
 * a report makes it present, and with nothing going on it falls asleep after a few seconds.
 */
export function PresenceLayer() {
  const mode = useLlivel((s) => s.mode);
  const who = useLlivel((s) => s.who);
  const phase = useLlivel((s) => s.phase);
  const task = useLlivel((s) => s.task);
  const offer = useLlivel((s) => s.offer);
  const hud = useLlivel((s) => s.hud);
  const wake = useLlivel((s) => s.wake);
  const stageOpen = useStage((s) => s.open);
  const office = useOrb();
  const overlay = useLlivel((s) => s.overlay);
  // floating over the screen, the presence lives in its own window: this one only shows what it asks for
  useProactive(!overlay);
  useWake(!overlay);
  // the short «слышу» sounds are made once at start, so they play with no delay later
  useEffect(() => {
    const t = setTimeout(prepareAcks, 4000);
    return () => clearTimeout(t);
  }, []);
  // the floating window asks this one to show a report or a section
  useEffect(
    () =>
      onPresenceMsg((msg) => {
        if (msg.t === 'stage') {
          const st = useStage.getState();
          if (!st.open || msg.report) st.show(msg.report);
          if (msg.tidy !== undefined) st.setTidy(msg.tidy);
          if (msg.history) st.setHistory(true);
        } else if (msg.t === 'nav') useNav.getState().go(msg.module);
      }),
    [],
  );
  // «поверх всего» survives a restart: the floating window comes back if it was on
  useEffect(() => {
    if (useLlivel.getState().overlay) void api(agentsContract).presenceOverlay({ on: true }).catch(() => useLlivel.getState().setOverlay(false));
  }, []);
  const [view, setView] = useState({ w: window.innerWidth, h: window.innerHeight });
  const [anchor, setAnchor] = useState<Rect | null>(null);

  // the phase, decided in one place
  useEffect(() => {
    const set = useLlivel.getState().setPhase;
    if (stageOpen) return set('presenting');
    if (mode !== 'idle' || offer) return set('awake');
    if (task) return set('working');
    if (phase === 'sleep') return;
    const t = setTimeout(() => set('sleep'), phase === 'awake' ? 5000 : 1500);
    return () => clearTimeout(t);
  }, [mode, task, offer, stageOpen, phase]);

  // follow the window and the anchor (the tab can open, close or resize at any time). Looked at ten times a second and
  // at once on a scroll or a resize: every frame, the measuring made the browser lay the page out again whenever
  // anything on it moved (about 5% of the time on an idle «Офис агентов»)
  useEffect(() => {
    let raf = 0;
    let last = '';
    const check = () => {
      raf = 0;
      const a = anchorRect();
      const key = a ? `${a.x},${a.y},${a.w}` : '-';
      if (key !== last) {
        last = key;
        setAnchor(a);
      }
    };
    const soon = () => {
      if (!raf) raf = requestAnimationFrame(check);
    };
    const onResize = () => {
      setView({ w: window.innerWidth, h: window.innerHeight });
      soon();
    };
    window.addEventListener('resize', onResize);
    window.addEventListener('scroll', soon, { capture: true, passive: true });
    const timer = window.setInterval(soon, 100);
    soon();
    return () => {
      cancelAnimationFrame(raf);
      window.clearInterval(timer);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('scroll', soon, { capture: true });
    };
  }, []);

  const place = placeOf(phase, view, anchor);
  // on the Eye's own stage his living eyes take the orb's place (the orb fades out behind them)
  const eyesOn = who === 'eye' && !!anchor && phase !== 'presenting';
  const eyesMood: NglMood =
    office.state === 'attention' ? 'alert' : mode !== 'idle' ? 'idle' : office.state === 'paused' ? 'sleep' : task || office.state === 'working' ? 'work' : phase === 'sleep' ? 'sleep' : 'idle';
  const awakeHere = phase === 'awake' && !anchor;
  const small = place.w < 120;
  const label = mode !== 'idle' ? MODE_TEXT[mode] : task ? 'работаю' : phase === 'presenting' ? 'показываю' : phase === 'sleep' ? 'сплю' : 'здесь';
  const hudFresh = useRecent(hud?.at, 30_000);
  const line = hud && hudFresh ? hud.text : '';

  // floating over the screen: the orb, its cards and the voice are in that window (one presence, never two)
  if (overlay) return null;

  return (
    <>
      <AnimatePresence>
        {awakeHere && <motion.div key="veil" className="presence__veil" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.4 }} onClick={() => void stopAll()} />}
      </AnimatePresence>
      <motion.div
        className={cx('presence', small && 'presence--small', `presence--${phase}`, eyesOn && 'presence--eyes')}
        initial={false}
        animate={{ left: place.x, top: place.y, width: place.w, height: place.h }}
        transition={{ type: 'spring', stiffness: 120, damping: 22, mass: 0.9 }}
      >
        <button
          type="button"
          className="presence__hit"
          title={`${NAME[who]} · ${label} · клик: диалог, двойной клик: говорить (Ctrl+Пробел)`}
          aria-label={`${NAME[who]}: ${label}`}
          onClick={() => useDock.getState().setOpen(!useDock.getState().open)}
          onDoubleClick={() => void toggleVoice()}
        />
        <PresenceOrb mood={office.state} className="presence__orb" />
        {eyesOn && <NglEyes mood={eyesMood} className="presence__eyes" />}
        {small && (
          <span className="presence__tag mono">
            {SIGIL[who]} {label}
          </span>
        )}
      </motion.div>

      {awakeHere && (
        <div className="presence__hud">
          <div className="presence__who mono">
            {(['llivel', 'eye'] as const).map((p) => (
              <button key={p} type="button" className={cx(p === who && 'on')} onClick={() => useLlivel.getState().setWho(p)}>
                {SIGIL[p]} {NAME[p]}
              </button>
            ))}
          </div>
          <div className="presence__sub">{line}</div>
          <div className="presence__bottom mono">
            <Meter />
            <span>{label}</span>
            <span className="dim">Esc · стоп</span>
          </div>
        </div>
      )}

      <div className={cx('presence__cards', anchor && 'presence__cards--stage')}>
        <HintCards />
        <AnimatePresence>
          {task && <TaskCard key="task" />}
          {offer && !task && <OfferCard key="offer" />}
        </AnimatePresence>
      </div>
      {wake && <span className="presence__ear mono" title="слушаю своё имя (выключить: «не слушай» или кнопка уха)">● имя</span>}
    </>
  );
}
