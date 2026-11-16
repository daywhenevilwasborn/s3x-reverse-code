import { useEffect, useRef } from 'react';
import eyeFrag from './eyeOrb.frag.glsl?raw';
import { useLlivel, type Persona } from '../store/llivel';

export type EyeMood = 'idle' | 'working' | 'attention' | 'paused';

const VERT = 'attribute vec2 a; void main() { gl_Position = vec4(a, 0.0, 1.0); }';

/** Targets per state: how fast the vortex turns, which way the cloud is pulled, how bright the core is. */
const TARGET = {
  idle: { spin: 0.35, pull: 0, glow: 0.85 },
  listening: { spin: 0.55, pull: 1, glow: 1.0 },
  thinking: { spin: 2.2, pull: 0.3, glow: 1.05 },
  speaking: { spin: 0.8, pull: -1, glow: 1.1 },
  working: { spin: 1.2, pull: 0.2, glow: 0.95 },
} as const;

/** The light inside each one's orb: the Eye white on black, Лливель the violet of her eyes. */
const TINT: Record<Persona, { rgb: [number, number, number]; amt: number }> = {
  eye: { rgb: [1, 1, 1], amt: 0 },
  llivel: { rgb: [0.63, 0.44, 0.885], amt: 0.925 },
};

/**
 * A presence as a glass orb (WebGL, one fragment shader): the Eye in black and white, Лливель in violet. It listens,
 * thinks and speaks with the voice state of the store when that voice is theirs, and pulses with the loudness,
 * read every frame without re-rendering React.
 */
export function EyeOrb({ mood = 'idle', className, who = 'eye' }: { mood?: EyeMood; className?: string; who?: Persona }) {
  const host = useRef<HTMLDivElement>(null);
  const moodRef = useRef(mood);
  moodRef.current = mood;
  const whoRef = useRef(who);
  whoRef.current = who;

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const canvas = document.createElement('canvas');
    canvas.className = 'eyeorb__canvas';
    el.appendChild(canvas);
    const gl = canvas.getContext('webgl', { alpha: true, premultipliedAlpha: true, antialias: false });
    if (!gl) return () => canvas.remove();
    const compile = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) console.warn('eye orb shader', gl.getShaderInfoLog(s));
      return s;
    };
    const prog = gl.createProgram()!;
    gl.attachShader(prog, compile(gl.VERTEX_SHADER, VERT));
    gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, eyeFrag));
    gl.linkProgram(prog);
    gl.useProgram(prog);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, 'a');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    const u = (n: string) => gl.getUniformLocation(prog, n);
    const uRes = u('uRes'), uTime = u('uTime'), uLevel = u('uLevel'), uSpin = u('uSpin'), uPull = u('uPull'), uGlow = u('uGlow'), uDim = u('uDim'), uTint = u('uTint'), uTintAmt = u('uTintAmt');
    const uSwirl = u('uSwirl'), uRayPhase = u('uRayPhase'), uSparkPhase = u('uSparkPhase');

    const size = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.max(1, Math.round(el.clientWidth * dpr));
      const h = Math.max(1, Math.round(el.clientHeight * dpr));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
        gl.viewport(0, 0, w, h);
      }
    };
    const ro = new ResizeObserver(size);
    ro.observe(el);
    size();

    const cur = { spin: 0.35, pull: 0, glow: 0.85, level: 0, dim: 0 };
    let t = 0;
    // phases are integrated (speed × dt), so a change of speed does not spin the nebula at once
    let swirl = 0, rayPhase = 0, sparkPhase = 0;
    let last = performance.now();
    let raf = 0;
    const frame = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const s = useLlivel.getState();
      const mine = s.who === whoRef.current;
      const voice = mine && s.mode !== 'idle' ? s.mode : moodRef.current === 'working' || moodRef.current === 'attention' ? 'working' : 'idle';
      const tg = TARGET[voice];
      const k = 1 - Math.exp(-dt * 3);
      cur.spin += (tg.spin - cur.spin) * k;
      cur.pull += (tg.pull - cur.pull) * k;
      cur.glow += (tg.glow - cur.glow) * k;
      cur.level += ((mine ? s.level : 0) - cur.level) * (1 - Math.exp(-dt * 12));
      cur.dim += ((moodRef.current === 'paused' ? 1 : 0) - cur.dim) * k;
      const pace = dt * (1 - cur.dim * 0.7);
      t += pace;
      swirl += pace * cur.spin * 0.3;
      rayPhase += pace * (0.6 + cur.spin * 0.5);
      sparkPhase += pace * (1.4 + cur.spin);
      gl.uniform2f(uRes, canvas.width, canvas.height);
      gl.uniform1f(uTime, t);
      gl.uniform1f(uSwirl, swirl);
      gl.uniform1f(uRayPhase, rayPhase);
      gl.uniform1f(uSparkPhase, sparkPhase);
      gl.uniform1f(uLevel, cur.level);
      gl.uniform1f(uSpin, cur.spin);
      gl.uniform1f(uPull, cur.pull);
      gl.uniform1f(uGlow, cur.glow);
      gl.uniform1f(uDim, cur.dim);
      const tint = TINT[whoRef.current];
      gl.uniform3f(uTint, tint.rgb[0], tint.rgb[1], tint.rgb[2]);
      gl.uniform1f(uTintAmt, tint.amt);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      gl.getExtension('WEBGL_lose_context')?.loseContext();
      canvas.remove();
    };
  }, []);

  return <div ref={host} className={className ?? 'eyeorb'} aria-label={who === 'eye' ? 'Глаз' : 'Лливель'} />;
}
