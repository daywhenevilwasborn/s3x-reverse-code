import { useEffect, useRef, useState } from 'react';
import { PlateLayer, type PlateHandle } from '../../lib/live-plate';
import { TitleStage } from './TitleStage';
import type { FlightTarget } from './stage';
import { BootLog, SigilReadout } from './BootLog';
import { Decode } from './decode';
import { windowContract } from '@shared/contracts/core';
import { api } from '../../lib/api';
import { useApp } from '../../store/app';

const win = api(windowContract);

/*
 * The title screen of REVERSE (27.11, Lelouch: «главный экран как уровень в играх»; his sheet
 * Downloads/Revise_space_scene_with_chrome…jpg). Over the living stage (the cosmos, the black hole, the Earth, the
 * chrome logo): the words of the sheet — «A different side of the same void · S3X://SYSTEM» above, «REVERSE ·
 * Connecting to the system» under the logo, «S3X» in the corner — and the loading bar: one of REVERSE's own live
 * plates (lib/live-plate.ts: the chrome of his sheet, liquid glass with sparkles pouring from the centre), its pour
 * driven by the progress. When it is full the bar says «Press any key»; any key or a click fades the words and flies
 * the eye into the black hole (TitleStage `leaving`), and `onEnter` is called once the eye is inside (all dark).
 */
export function TitleScreen({ progress, onEnter }: { progress: number; onEnter?: (target: FlightTarget) => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const plate = useRef<PlateHandle | null>(null);
  const [leaving, setLeaving] = useState<FlightTarget | null>(null);
  const ready = progress >= 1;

  // the bar's plate: its own small layer, made once
  useEffect(() => {
    if (!canvas.current || !bar.current) return;
    const layer = new PlateLayer(canvas.current, { instant: () => matchMedia('(prefers-reduced-motion: reduce)').matches });
    plate.current = layer.attach(bar.current);
    return () => {
      plate.current?.detach();
      plate.current = null;
      layer.dispose();
    };
  }, []);

  useEffect(() => {
    // a breath of glass from the very start, so the bar is never an empty frame; full = lit
    plate.current?.set({ on: Math.max(0.04, Math.min(1, progress)), hover: 0 });
  }, [progress]);

  useEffect(() => {
    if (!ready || leaving) return;
    // the way in (27.11, Lelouch): only space, Enter, the left or the right mouse button — not any key; always into
    // REVERSE (the Earth leads nowhere else from inside the app)
    const key = (e: KeyboardEvent) => {
      if (e.code !== 'Space' && e.code !== 'Enter' && e.code !== 'NumpadEnter') return;
      e.preventDefault();
      setLeaving('hole');
    };
    const click = (e: PointerEvent) => {
      if (e.button !== 0 && e.button !== 2) return;
      // not the window's buttons, not the strip the window is moved by
      if ((e.target as Element | null)?.closest?.('.title-winbtns, .title-drag, button')) return;
      setLeaving('hole');
    };
    window.addEventListener('keydown', key);
    window.addEventListener('pointerdown', click);
    return () => {
      window.removeEventListener('keydown', key);
      window.removeEventListener('pointerdown', click);
    };
  }, [ready, leaving]);

  return (
    <div
      className={`title-screen${ready ? ' is-ready' : ''}${leaving ? ' is-leaving' : ''}`}
      onContextMenu={(e) => e.preventDefault()}
      // sizes come from the whole screen, not the window (27.11): the words and the bar keep their size in a small window
      style={{ '--sw': `${screen.width}px`, '--sh': `${screen.height}px` } as React.CSSProperties}
    >
      <TitleWindowControls />
      <div className="title-corner">
        <Decode text="S3X" delay={200} ms={500} />
      </div>
      <SigilReadout progress={progress} />
      {/* the picture is laid out at the size of the whole screen and the window shows its middle: a small window crops
          it, never shrinks it (27.11, Lelouch) */}
      <div className="title-frame" style={{ width: screen.width, height: screen.height }}>
        <TitleStage leaving={leaving} onGone={() => leaving && onEnter?.(leaving)} />
      </div>
      {/* under the logo, as on the S3X site's loader: the name in its «S3X://SYSTEM» voice, then the log (01.12) */}
      <div className="title-name">
        <div className="title-word">REVERSE</div>
        <BootLog progress={progress} />
      </div>
      <div className="title-motto">
        <span className="title-motto__line">a different side of the same void</span>
        <span className="title-motto__sys">S3X://SYSTEM</span>
      </div>
      <div className="title-spade" aria-hidden="true">
        <span>♠</span>
      </div>
      <div className="title-loader">
        <div className="title-bar-box">
          <canvas ref={canvas} className="title-bar-canvas" aria-hidden="true" />
          <div
            ref={bar}
            className="title-bar"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(Math.min(1, progress) * 100)}
          />
        </div>
        <div className="title-loading">
          {ready ? (
            <span className="title-loading__press">
              <i>[</i>
              <Decode key="press" text="press space" ms={420} />
              <i>]</i>
            </span>
          ) : (
            <>
              <span>loading</span>
              <span className="title-loading__pct">{String(Math.round(Math.min(1, progress) * 100)).padStart(3, '0')}%</span>
              <i className="title-loading__cursor" aria-hidden="true" />
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/** The window's own controls while a full-window screen of the start covers it: the strip it is moved by, and
 *  minimize, maximize, close (the title screen, the pass gate). */
export function TitleWindowControls() {
  return (
    <>
      {/* the window can still be moved by its top edge while the title screen covers it */}
      <div className="title-drag" />
      <div className="title-winbtns" onPointerDown={(e) => e.stopPropagation()}>
        <button type="button" title="Свернуть" aria-label="Свернуть" onClick={() => void win.minimize()}>
          <svg viewBox="0 0 10 10" aria-hidden="true">
            <path d="M1 5.5h8" />
          </svg>
        </button>
        <button
          type="button"
          title="Развернуть"
          aria-label="Развернуть"
          onClick={() => void win.toggleMaximize().then((m) => useApp.getState().setMaximized(m))}
        >
          <svg viewBox="0 0 10 10" aria-hidden="true">
            <path d="M1.5 1.5h7v7h-7z" />
          </svg>
        </button>
        <button type="button" className="is-close" title="Закрыть" aria-label="Закрыть" onClick={() => void win.close()}>
          <svg viewBox="0 0 10 10" aria-hidden="true">
            <path d="M1.5 1.5l7 7M8.5 1.5l-7 7" />
          </svg>
        </button>
      </div>
    </>
  );
}
