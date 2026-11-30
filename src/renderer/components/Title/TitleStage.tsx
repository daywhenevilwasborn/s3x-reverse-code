import { useEffect, useRef, useState } from 'react';
import { createTitleStage, FLIGHT_S, HOLE_SCALES, type FlightTarget } from './stage';
import { photoLogo, preloadPhotoLogo } from './logo';

/*
 * The title screen's picture on one full-screen canvas: the cosmos, the black hole up on the left, the Earth down on
 * the right, the chrome logo in the middle, all behind one curved glass that answers the cursor (stage.ts). Like the
 * cosmos, three draws on an OffscreenCanvas that is never in the page and hands each frame over as an ImageBitmap (a
 * WebGL canvas in the transparent window flashes white when made or removed). Every frame the screen shows, whether the
 * cursor moves or rests and whether REVERSE has the focus or not (30.11, Lelouch: the scene froze — it used to drop to
 * 30 frames at rest and stop in the background, and the falling rocks jumped); still only when the window is hidden,
 * and one still picture with reduced motion. To hold that pace on any PC the black hole's tracing gets coarser when
 * frames come late and finer again when there is room (stage.ts, HOLE_SCALES).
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
    const resting = () => document.hidden;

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
    };
    const onLeave = () => {
      aim.x = 0;
      aim.y = 0;
    };
    window.addEventListener('pointermove', onMove);
    document.addEventListener('pointerleave', onLeave);

    let clock = 0, prev = 0, last30 = 0, raf = 0, shown = false, flyT = 0, gone = false;
    /*
     * The pace (30.11). The screen's own beat is the usual gap between animation frames (they keep coming at it even
     * when a frame is skipped). A frame that misses the beat shows twice and the rocks jump, so when frames come late
     * for over half a second the stage gives way one step: the black hole a little coarser (down to 0.6 of the screen),
     * then a steady half beat (60 on a 120 Hz screen) at the finer size again, then coarser at that beat. Every 10 calm
     * seconds it tries one step back, twice at most; a try that goes late is undone.
     */
    const gaps: number[] = [];
    let beat = 16.7, half = false, skip = false, quality = 1, mean = 0, late = 0, calm = 0, tries = 0, trying = false, sinceRender = 0;
    let frames = 0, fpsAt = 0, shownAt = 0;
    stage.setQuality(quality);
    const step = (worse: boolean) => {
      if (worse) {
        if (!half && quality < 3) quality += 1;
        else if (!half) {
          half = true;
          quality = 1;
        } else if (quality < HOLE_SCALES.length - 1) quality += 1;
      } else if (quality > 0) quality -= 1;
      stage.setQuality(quality);
      mean = (half ? 2 : 1) * beat;
      late = calm = 0;
    };
    const pace = (gap: number, now: number) => {
      if (now - shownAt < 2000) return; // REVERSE is still loading behind: frames are late for other reasons
      const budget = (half ? 2 : 1) * beat;
      mean = mean ? mean + (gap - mean) * 0.1 : gap;
      if (mean > budget * 1.25) {
        late += gap;
        calm = 0;
      } else {
        calm += gap;
        late = 0;
      }
      if (late > 600) {
        if (trying) {
          trying = false;
          tries += 1;
        }
        step(true);
      } else if (trying && calm > 3000) trying = false;
      else if (!trying && calm > 10000 && tries < 2 && quality > 0) {
        trying = true;
        step(false);
      }
      frames += 1;
      if (now - fpsAt > 1000) {
        // what the pace is, for a look from outside
        (globalThis as { __s3xTitle?: unknown }).__s3xTitle = { fps: Math.round((frames * 1000) / (now - fpsAt)), beat: +beat.toFixed(1), half, quality, scale: HOLE_SCALES[quality] };
        frames = 0;
        fpsAt = now;
      }
    };
    const frame = (t: number) => {
      raf = requestAnimationFrame(frame);
      const moving = !still() && !resting();
      const dtMs = prev ? Math.min(t - prev, 100) : 16;
      prev = t;
      if (!moving && shown && !leavingRef.current) return;
      if (dtMs < 100) {
        gaps.push(dtMs);
        if (gaps.length > 120) gaps.shift();
        if (gaps.length >= 30) beat = [...gaps].sort((x, y) => x - y)[Math.floor(gaps.length * 0.2)]!;
      }
      sinceRender += dtMs;
      if (half && !leavingRef.current && (skip = !skip)) {
        clock += dtMs;
        return;
      }
      if (shown && sinceRender < 200) pace(sinceRender, t);
      sinceRender = 0;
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
        shownAt = t;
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
