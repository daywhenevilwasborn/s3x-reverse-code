import { useEffect, useMemo, useRef, useState } from 'react';
import { animate, motion, useMotionValue, useTransform, type AnimationPlaybackControlsWithThen } from 'framer-motion';
import readerUrl from '../../assets/title/pass-reader.webp';
import logoUrl from '../../assets/brand/s3x-logo.png';
import { TitleWindowControls } from './TitleScreen';
import { Decode } from './decode';
import './pass.css';
import { useLatest } from '../../lib/use-latest';

/*
 * The way into REVERSE after the title screen (
 * his reference: recent.design «Boarding Pass Scanner»). The reader is his picture (assets/title/pass-reader.webp,
 * Nano Banana, «chrome monolith»); its display, lamp, light and the pass are drawn here over it. The pass is the S3X
 * pass of the brand site (s3x-website components/PassCard.tsx). Dragged along the slot it is read: too fast, too slow
 * or not to the end, and the display says so and the pass goes back; read, the pass sinks into the reader and REVERSE
 * comes in. Space or Enter swipes it for you. A ritual, not a lock: anyone at the computer can swipe it.
 */

// laid out in the picture's own pixels (2752×1536): --u is one pixel of the picture at the stage's size
const SLOT_Y = 557; // the groove of the slot
const SLOT_X0 = 448;
const SLOT_X1 = 2314;
const CARD_W = 620;
const CARD_H = Math.round(CARD_W / 1.586);
const CARD_UP = 0.82; // the share of the pass above the slot
const X_MIN = SLOT_X0 + 8;
const X_MAX = SLOT_X1 - CARD_W - 8;
const LIFT = -Math.round(CARD_H * 1.05); // where the pass hangs before it drops into the slot
const SINK = Math.round(CARD_H * CARD_UP) + 24; // read: all of it inside

// the holder (one pass for now; holders of their own come with REVERSE's users)
const HOLDER = 'LELOUCH';
const DESIGNATION = 'S3X-000001';
const ISSUED = '13.12.2026';

const FAST_MS = 160;
const SLOW_MS = 2200;
const CELLS = 18;

type Phase = 'arrive' | 'idle' | 'reading' | 'error' | 'granted' | 'gone';
type Fault = 'fast' | 'slow' | 'short';
const FAULT: Record<Fault, string> = { fast: 'СЛИШКОМ БЫСТРО', slow: 'СЛИШКОМ МЕДЛЕННО', short: 'ДО КОНЦА ЩЕЛИ' };

const u = (n: number) => `calc(var(--u) * ${n})`;
const along = (v: number) => Math.max(0, Math.min(1, (v - X_MIN) / (X_MAX - X_MIN)));

/** The same number always draws the same bars (the site's lib/passBars.ts). */
function passBars(seed: string) {
  let h = 2166136261;
  for (const ch of seed) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
  const out: number[] = [];
  for (let i = 0; i < 38; i++) {
    h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
    out.push(1 + (h % 3));
  }
  return out;
}

export function PassGate({ onDone }: { onDone: () => void }) {
  const stage = useRef<HTMLDivElement>(null);
  const x = useMotionValue(X_MIN);
  const y = useMotionValue(LIFT);
  const reduced = useMemo(() => matchMedia('(prefers-reduced-motion: reduce)').matches, []);
  // with reduced motion the pass is already in its slot
  const [phase, setPhase] = useState<Phase>(reduced ? 'idle' : 'arrive');
  const [fault, setFault] = useState<Fault | null>(null);
  const [read, setRead] = useState(0);
  const phaseRef = useLatest(phase);
  const drag = useRef<{ id: number; grab: number; scale: number; t0: number | null } | null>(null);
  const anim = useRef<AnimationPlaybackControlsWithThen | null>(null);
  const timers = useRef<number[]>([]);
  const transform = useTransform([x, y], ([a, b]) => `translate(${u(a as number)}, ${u(b as number)})`);
  const foil = useTransform(x, [X_MIN, X_MAX], ['100%', '0%']);
  const bars = useMemo(() => passBars(DESIGNATION), []);
  const later = (ms: number, fn: () => void) => void timers.current.push(window.setTimeout(fn, ms));

  useEffect(() => {
    // out of the dark of the hole: the reader first, then the pass drops into its slot
    if (reduced) y.set(0);
    else
      later(650, () => {
        anim.current = animate(y, 0, { duration: 0.95, ease: [0.2, 0.8, 0.2, 1] });
        void anim.current.then(() => phaseRef.current === 'arrive' && setPhase('idle'));
      });
    const all = timers.current;
    return () => {
      all.forEach((t) => window.clearTimeout(t));
      anim.current?.stop();
    };
    // reduced, y and phaseRef never change: this runs once, when the gate appears
  }, [reduced, y, phaseRef]);

  const fail = (f: Fault) => {
    drag.current = null;
    setFault(f);
    setPhase('error');
    anim.current?.stop();
    anim.current = animate(x, X_MIN, reduced ? { duration: 0 } : { type: 'spring', stiffness: 240, damping: 24 });
    later(1700, () => {
      if (phaseRef.current !== 'error') return;
      setFault(null);
      setRead(0);
      setPhase('idle');
    });
  };

  const grant = () => {
    drag.current = null;
    setRead(1);
    setPhase('granted');
    later(reduced ? 150 : 950, () => {
      anim.current = animate(y, SINK, { duration: reduced ? 0 : 0.65, ease: [0.55, 0, 0.75, 0.3] });
    });
    later(reduced ? 500 : 2200, () => setPhase('gone'));
    later(reduced ? 700 : 3000, onDone);
  };

  // Space or Enter: the pass is swiped for you, at the speed it likes
  const auto = () => {
    anim.current?.stop();
    setFault(null);
    setPhase('reading');
    anim.current = animate(x, X_MAX, {
      duration: reduced ? 0 : 0.8 * (1 - along(x.get())) + 0.05,
      ease: [0.45, 0, 0.3, 1],
      onUpdate: (v) => setRead(along(v)),
    });
    void anim.current.then(() => phaseRef.current === 'reading' && grant());
  };
  const autoRef = useLatest(auto);

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.code !== 'Space' && e.code !== 'Enter' && e.code !== 'NumpadEnter') return;
      e.preventDefault();
      if ((phaseRef.current === 'idle' || phaseRef.current === 'error') && !drag.current) autoRef.current();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [phaseRef, autoRef]);

  const down = (e: React.PointerEvent) => {
    if (e.button !== 0 || (phase !== 'idle' && phase !== 'error')) return;
    const box = stage.current?.getBoundingClientRect();
    if (!box) return;
    anim.current?.stop();
    setFault(null);
    setPhase('idle');
    const scale = box.width / 2752;
    drag.current = { id: e.pointerId, grab: e.clientX / scale - x.get(), scale, t0: null };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };
  const move = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    const nx = Math.max(X_MIN, Math.min(X_MAX, e.clientX / d.scale - d.grab));
    x.set(nx);
    const p = along(nx);
    setRead(p);
    if (d.t0 === null && p > 0.04) {
      d.t0 = performance.now();
      setPhase('reading');
    }
    if (d.t0 !== null && p >= 0.985) {
      const ms = performance.now() - d.t0;
      if (ms < FAST_MS) fail('fast');
      else if (ms > SLOW_MS) fail('slow');
      else grant();
    }
  };
  const up = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    if (d.t0 !== null) return fail('short');
    drag.current = null;
    setRead(0);
    anim.current = animate(x, X_MIN, { duration: 0.3, ease: 'easeOut' });
  };

  const done = phase === 'granted' || phase === 'gone';
  const word = done ? 'ДОСТУП ОТКРЫТ' : phase === 'error' ? 'ОШИБКА' : phase === 'reading' ? 'ЧТЕНИЕ' : phase === 'idle' ? 'ГОТОВ' : '';
  const lit = Math.round(read * CELLS);

  return (
    <div className={`title-screen pass-gate is-${phase}`} onContextMenu={(e) => e.preventDefault()}>
      <TitleWindowControls />
      <div className="title-corner">
        <Decode text="S3X://PASS" delay={300} ms={600} />
      </div>
      <div ref={stage} className="pass-stage">
        <div className="pass-rig">
          <img className="pass-reader" src={readerUrl} alt="" draggable={false} />
          <div className="pass-sheen" style={{ left: u(236), top: u(462), width: u(2290), height: u(540) }} aria-hidden="true" />
          <div className="pass-lamp" style={{ left: u(2242 - 110), top: u(845 - 110), width: u(220), height: u(220) }} aria-hidden="true" />
          <div className="pass-display" style={{ left: u(486), top: u(756), width: u(1660), height: u(180) }} aria-live="polite">
            <p key={word} className="pass-display__word">
              {word}
              {phase === 'idle' && <i className="pass-display__cursor" />}
            </p>
            <p className="pass-display__sub">
              {phase === 'reading' ? (
                <span className="pass-display__cells" aria-label={`прочитано ${Math.round(read * 100)}%`}>
                  {Array.from({ length: CELLS }, (_, i) => (
                    <i key={i} className={i < lit ? 'is-on' : ''} />
                  ))}
                </span>
              ) : phase === 'error' && fault ? (
                FAULT[fault]
              ) : done ? (
                `${DESIGNATION} · ${HOLDER}`
              ) : phase === 'idle' ? (
                'ПРОВЕДИ ПРОПУСК'
              ) : (
                ''
              )}
            </p>
          </div>
          {/* the slot: what of the pass is below its line is inside the reader */}
          <div className="pass-slot" style={{ height: u(SLOT_Y) }}>
            <motion.div
              className="pass-card"
              role="button"
              tabIndex={0}
              aria-label="Пропуск S.3.X.: проведи по щели или нажми пробел"
              style={{ transform, left: 0, top: u(SLOT_Y - Math.round(CARD_H * CARD_UP)), width: u(CARD_W), height: u(CARD_H) }}
              onPointerDown={down}
              onPointerMove={move}
              onPointerUp={up}
              onPointerCancel={up}
            >
              <div className="pass-card__face">
                <div className="pass-card__grain" />
                <motion.div
                  className="pass-card__foil"
                  style={{ backgroundPositionX: foil, WebkitMaskImage: `url(${logoUrl})`, maskImage: `url(${logoUrl})` }}
                />
                <img className="pass-card__logo" src={logoUrl} alt="" draggable={false} />
                <p className="pass-card__head">
                  <i />
                  S.3.X. · PASS
                </p>
                <div className="pass-card__num">
                  <p className="pass-card__k">DESIGNATION</p>
                  <p className="pass-card__v">{DESIGNATION}</p>
                </div>
                <div className="pass-card__holder">
                  <p className="pass-card__k">HOLDER</p>
                  <p className="pass-card__h">{HOLDER}</p>
                </div>
                <div className="pass-card__foot">
                  <div>
                    <p>ISSUED {ISSUED}</p>
                    <p>SACRUM EXO XIRATH</p>
                  </div>
                  <svg viewBox={`0 0 ${bars.reduce((a, b) => a + b + 1, 0)} 10`} preserveAspectRatio="none" aria-hidden="true">
                    {bars.map((w, i) => (
                      <rect key={i} x={bars.slice(0, i).reduce((a, b) => a + b + 1, 0)} y="0" width={w} height="10" />
                    ))}
                  </svg>
                </div>
                <div className="pass-card__glare" />
              </div>
            </motion.div>
          </div>
          <div
            className="pass-slotlight"
            style={{ left: u(SLOT_X0 + 20), top: u(SLOT_Y - 6), width: u(SLOT_X1 - SLOT_X0 - 40), height: u(14) }}
            aria-hidden="true"
          />
        </div>
        <p className="pass-hint">
          <span>проведи пропуск по щели, чтобы войти</span>
          <span className="pass-hint__key">пробел — провести автоматически</span>
        </p>
      </div>
    </div>
  );
}
