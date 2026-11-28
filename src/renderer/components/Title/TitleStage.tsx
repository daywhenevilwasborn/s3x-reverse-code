import { useEffect, useRef, useState } from 'react';
import { createTitleStage, FLIGHT_S, type FlightTarget } from './stage';
import { photoLogo, preloadPhotoLogo } from './logo';

/*
 * The title screen's picture on one full-screen canvas: the cosmos, the black hole up on the left, the Earth down on
 * the right, the chrome logo in the middle, all behind one curved glass that answers the cursor (stage.ts). Like the
 * cosmos, three draws on an OffscreenCanvas that is never in the page and hands each frame over as an ImageBitmap (a
 * WebGL canvas in the transparent window flashes white when made or removed). 60 frames a second while the cursor
 * moves, 30 when it rests, still in the background and one still picture with reduced motion.
 */
export function TitleStage({ parallax = false, leaving = null, onGone }: { parallax?: boolean; leaving?: FlightTarget | null; onGone?: () => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const leavingRef = useRef(leaving);
  leavingRef.current = leaving;
  const goneRef = useRef(onGone);
  goneRef.current = onGone;
  const stageRef = useRef<ReturnType<typeof createTitleStage> | null>(null);

  // 28.11 Lelouch, «можешь ставить в reverse»: the logo built from the logo photo is the title logo now. Its model is
  // loaded first (a few MB from the app's own files); if that fails the stage stands with the extruded SVG logo.
  const [modelReady, setModelReady] = useState(() => photoLogo() !== null);
  useEffect(() => {
    if (modelReady) return;
    let alive = true;
    preloadPhotoLogo()
      .catch(() => undefined)
      .then(() => alive && setModelReady(true));
    return () => {
      alive = false;
    };
  }, [modelReady]);

  useEffect(() => {
    if (!modelReady) return;
    const canvas = ref.current;
    const view = canvas?.getContext('bitmaprenderer');
    if (!canvas || !view) return;
    const off = new OffscreenCanvas(16, 16);
    let stage: ReturnType<typeof createTitleStage>;
    try {
      stage = createTitleStage(off);
    } catch {
      return; // no WebGL: the title screen stands on its plain background
    }
    stageRef.current = stage;
    const still = () => document.documentElement.dataset.motion === 'reduced' || matchMedia('(prefers-reduced-motion: reduce)').matches;
    const resting = () => document.hidden || document.documentElement.dataset.focus === 'off';

    const size = () => {
      const density = Math.min(1.5, window.devicePixelRatio || 1);
      const w = Math.max(1, Math.round(canvas.clientWidth * density)), h = Math.max(1, Math.round(canvas.clientHeight * density));
      off.width = w;
      off.height = h;
      canvas.width = w;
      canvas.height = h;
      stage.resize(w, h, density);
    };
    size();
    const ro = new ResizeObserver(size);
    ro.observe(canvas);

    // the cursor: where it is (eased, so the glass follows it softly) and how fast it went (the logo's shake)
    const aim = { x: 0, y: 0 }, cursor = { x: 0, y: 0 }, flick = { x: 0, y: 0 };
    const last = { x: 0, y: 0, t: performance.now() };
    let movedAt = -Infinity;
    const onMove = (e: PointerEvent) => {
      const now = performance.now();
      const nx = e.clientX / window.innerWidth - 0.5, ny = e.clientY / window.innerHeight - 0.5;
      const dt = Math.max(8, now - last.t) / 1000;
      flick.x = (nx - last.x) / dt;
      flick.y = (ny - last.y) / dt;
      last.x = nx;
      last.y = ny;
      last.t = now;
      aim.x = nx;
      aim.y = ny;
      movedAt = now;
    };
    const onLeave = () => {
      aim.x = 0;
      aim.y = 0;
    };
    window.addEventListener('pointermove', onMove);
    document.addEventListener('pointerleave', onLeave);

    let clock = 0, prev = 0, last30 = 0, raf = 0, shown = false, flyT = 0, gone = false;
    const frame = (t: number) => {
      raf = requestAnimationFrame(frame);
      const moving = !still() && !resting();
      const dtMs = prev ? Math.min(t - prev, 100) : 16;
      prev = t;
      if (!moving && shown && !leavingRef.current) return;
      // full speed while the cursor moves or the glass is still settling, half speed at rest
      const settling = Math.abs(aim.x - cursor.x) + Math.abs(aim.y - cursor.y) > 0.002;
      // the fly-in: full speed, and its own clock
      if (leavingRef.current && !gone) {
        flyT += dtMs / 1000;
        const f = Math.min(1, flyT / FLIGHT_S);
        stage.setFlight(leavingRef.current, still() ? 1 : f);
        if (f >= 1 || still()) {
          gone = true;
          goneRef.current?.();
        }
      } else if (!leavingRef.current && flyT) {
        flyT = 0;
        gone = false;
        stage.setFlight(null, 0);
      }
      if (!leavingRef.current && !settling && t - movedAt > 1200 && t - last30 < 33) {
        clock += dtMs;
        return;
      }
      const dt = (t - (last30 || t - 16)) / 1000;
      last30 = t;
      clock += dtMs;
      const k = 1 - Math.exp(-dt * 7);
      cursor.x += (aim.x - cursor.x) * k;
      cursor.y += (aim.y - cursor.y) * k;
      flick.x *= 0.85;
      flick.y *= 0.85;
      stage.render(still() ? 2 : clock / 1000, Math.min(dt, 1 / 30), cursor, flick);
      view.transferFromImageBitmap(off.transferToImageBitmap());
      if (!shown && stage.ready()) {
        shown = true;
        canvas.classList.add('is-in');
      }
    };
    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      window.removeEventListener('pointermove', onMove);
      document.removeEventListener('pointerleave', onLeave);
      stage.dispose();
      stageRef.current = null;
    };
  }, [modelReady]);

  useEffect(() => {
    stageRef.current?.setParallax(parallax);
  }, [parallax, modelReady]);

  return <canvas ref={ref} className="title-stage-canvas" aria-hidden="true" />;
}
