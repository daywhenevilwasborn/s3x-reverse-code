import { useEffect, useEffectEvent, useRef, useState } from 'react';
import * as THREE from 'three';
import { cx } from '../../lib/cx';
import { EYE_FRAME_URLS } from './assets';
import type { Gaze } from './attention';
import { eyeDriver, localMachine, prefersReducedMotion } from './driver';
import { EYE_FRAMES, fadeRate, stepWeights, weightsOf, type EyeFrame, type EyeMachine, type EyeState, type FrameWeights } from './eye-machine';
import { createEyeMesh, webglAvailable } from './eye-mesh';
import { useLatest } from '../../lib/use-latest';

export type EyeSize = 'hero' | 'header' | 'toast';

export interface EyeProps {
  /** Shows its own state instead of the app's Eye (e.g. a sleeping mini eye in an empty state). */
  state?: EyeState;
  /** Where to look (normalised, see attention.ts); `null` = wander. Omit to leave the gaze alone. */
  gaze?: Gaze | null;
  size?: EyeSize;
  /** soft glow (e.g. unread messages in the collapsed dock) */
  glow?: boolean;
  className?: string;
  title?: string;
}

/**
 * The pair of chrome eyes. `hero` renders in WebGL (2.5D relief, glint, strong turns) and falls back
 * to the DOM version when WebGL is missing or motion is reduced; `header` and `toast` are the light
 * DOM versions (cross-fading frames, a slight tilt).
 */
export function Eye({ state, gaze, size = 'header', glow = false, className, title }: EyeProps) {
  const [gl, setGl] = useState(() => size === 'hero' && webglAvailable() && !prefersReducedMotion());
  const followsGaze = gaze !== undefined;
  const gx = gaze?.x;
  const gy = gaze?.y;

  useEffect(() => {
    if (!followsGaze) return;
    eyeDriver.focus(gx === undefined || gy === undefined ? null : { x: gx, y: gy });
    return () => eyeDriver.focus(null);
  }, [followsGaze, gx, gy]);

  const classes = cx('eye', `eye--${size}`, glow && 'eye--glow', className);
  return gl ? <EyeGL state={state} glow={glow} className={classes} title={title} onFail={() => setGl(false)} /> : <EyeDom state={state} size={size} className={classes} title={title} />;
}

/** Follows the app's Eye, or a private machine when `state` is given. */
function useFrames(state: EyeState | undefined, apply: (frame: EyeFrame, ms: number) => void): void {
  const applyRef = useLatest(apply);
  const machine = useRef<EyeMachine | null>(null);
  const local = useRef(state !== undefined);
  // the private machine starts from the first state; later states reach it through the effect below
  const initial = useRef(state);

  useEffect(() => {
    const onFrame = (frame: EyeFrame, ms: number) => applyRef.current(frame, ms);
    if (local.current) {
      machine.current = localMachine(initial.current ?? 'idle', onFrame);
      onFrame(machine.current.frame, 0);
      return () => machine.current?.stop();
    }
    onFrame(eyeDriver.frame, 0);
    return eyeDriver.onFrame(onFrame);
  }, [applyRef]);

  useEffect(() => {
    if (state !== undefined) machine.current?.set(state);
  }, [state]);
}

function EyeDom({ state, size, className, title }: { state: EyeState | undefined; size: EyeSize; className: string; title: string | undefined }) {
  const root = useRef<HTMLSpanElement>(null);
  const tilt = useRef<HTMLSpanElement>(null);

  useFrames(state, (frame, ms) => {
    const el = root.current;
    if (!el) return;
    for (const img of el.querySelectorAll<HTMLImageElement>('img[data-frame]')) {
      img.style.transitionDuration = `${ms}ms`;
      img.style.opacity = img.dataset['frame'] === frame ? '1' : '0';
    }
  });

  useEffect(() => {
    root.current?.style.setProperty('--eye-mask', `url("${EYE_FRAME_URLS.open}")`);
  }, []);

  useEffect(() => {
    if (size === 'toast' || prefersReducedMotion()) return;
    const strength = size === 'hero' ? 1 : 0.4;
    return eyeDriver.onTick(() => {
      const el = tilt.current;
      if (!el) return;
      el.style.transform = `perspective(${size === 'hero' ? 900 : 160}px) rotateY(${(eyeDriver.pose.yaw * strength).toFixed(4)}rad) rotateX(${(-eyeDriver.pose.pitch * strength).toFixed(4)}rad)`;
    });
  }, [size]);

  return (
    <span ref={root} className={className} title={title} role={title ? 'img' : undefined} aria-label={title} aria-hidden={title ? undefined : true}>
      <span ref={tilt} className="eye__tilt">
        {EYE_FRAMES.map((frame) => (
          <img key={frame} data-frame={frame} className="eye__frame" src={EYE_FRAME_URLS[frame]} alt="" draggable={false} />
        ))}
        <span className="eye__glint" />
      </span>
    </span>
  );
}

function EyeGL({ state, glow, className, title, onFail }: { state: EyeState | undefined; glow: boolean; className: string; title: string | undefined; onFail: () => void }) {
  const fail = useEffectEvent(onFail);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const target = useRef<{ weights: FrameWeights; rate: number }>({ weights: weightsOf('closed'), rate: 20 });
  const glowRef = useLatest(glow);

  useFrames(state, (frame, ms) => {
    target.current = { weights: weightsOf(frame), rate: fadeRate(ms) };
  });

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
    } catch {
      fail();
      return;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setClearColor(0x000000, 0);
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(22, 1, 0.1, 50);
    const eye = createEyeMesh();
    scene.add(eye.group);
    let weights = target.current.weights;
    let glowLevel = 0;

    const fit = () => {
      const w = canvas.clientWidth || 1;
      const h = canvas.clientHeight || 1;
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      // the plane fills ~84% of the width (or the height, whichever is tighter)
      const halfFov = THREE.MathUtils.degToRad(camera.fov / 2);
      const byWidth = eye.width / 0.84 / (2 * Math.tan(halfFov) * camera.aspect);
      const byHeight = eye.height / 0.8 / (2 * Math.tan(halfFov));
      camera.position.set(0, 0, Math.max(byWidth, byHeight) + 0.4);
      camera.lookAt(0, 0, 0);
      camera.updateProjectionMatrix();
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(canvas);
    const lost = (event: Event) => {
      event.preventDefault();
      fail();
    };
    canvas.addEventListener('webglcontextlost', lost);

    const off = eyeDriver.onTick((dt, time) => {
      weights = stepWeights(weights, target.current.weights, target.current.rate, dt);
      glowLevel += ((glowRef.current ? 1 : 0) - glowLevel) * (1 - Math.exp(-dt * 3));
      eye.update(time, weights, eyeDriver.pose, glowLevel);
      renderer.render(scene, camera);
    });

    return () => {
      off();
      observer.disconnect();
      canvas.removeEventListener('webglcontextlost', lost);
      eye.dispose();
      renderer.dispose();
    };
  }, [glowRef]);

  return (
    <span className={className} title={title} role={title ? 'img' : undefined} aria-label={title} aria-hidden={title ? undefined : true}>
      <canvas ref={canvasRef} className="eye__canvas" />
    </span>
  );
}
