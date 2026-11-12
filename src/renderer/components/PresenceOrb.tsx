import { useEffect, useRef } from 'react';
import frag from './eyeOrb.frag.glsl?raw';
import { easeForm, FORMS, formOf, type FormTarget, type OfficeMood } from '../lib/presence';
import { useLlivel, type Persona } from '../store/llivel';

const VERT = 'attribute vec2 a; void main() { gl_Position = vec4(a, 0.0, 1.0); }';

/** The light inside each one's glass: the Eye white on black, Лливель the violet of her eyes (as the Eye made them). */
const TINT: Record<Persona, { rgb: [number, number, number]; amt: number }> = {
  eye: { rgb: [1, 1, 1], amt: 0 },
  llivel: { rgb: [0.63, 0.44, 0.885], amt: 0.925 },
};

const UNIFORMS = ['uRes', 'uTime', 'uLevel', 'uSpin', 'uPull', 'uGlow', 'uDim', 'uTint', 'uTintAmt', 'uWobble', 'uBreath', 'uRipple', 'uTwist', 'uLobes', 'uStar', 'uSquash'] as const;

/**
 * The presence as the Eye's glass orb (the same material, one fragment shader), made plastic: its outline flows into a
 * form for what it does — a liquid drop asleep, breathing while it listens, rippling with the voice, a turning oval
 * while it thinks, three lobes at work, soft points when an offer waits, a wide lens while it presents. Voice, phase
 * and task are read from the store every frame without re-rendering React; the light flows to the other colour when
 * the persona changes.
 */
export function PresenceOrb({ mood = 'idle', className }: { mood?: OfficeMood; className?: string }) {
  const host = useRef<HTMLDivElement>(null);
  const moodRef = useRef(mood);
  moodRef.current = mood;

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const canvas = document.createElement('canvas');
    canvas.className = 'presenceorb__canvas';
    el.appendChild(canvas);
    const gl = canvas.getContext('webgl', { alpha: true, premultipliedAlpha: true, antialias: false });
    if (!gl) return () => canvas.remove();
    const compile = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) console.warn('presence orb shader', gl.getShaderInfoLog(s));
      return s;
    };
    const prog = gl.createProgram()!;
    gl.attachShader(prog, compile(gl.VERTEX_SHADER, VERT));
    gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, frag));
    gl.linkProgram(prog);
    gl.useProgram(prog);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, 'a');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    const u = Object.fromEntries(UNIFORMS.map((n) => [n, gl.getUniformLocation(prog, n)])) as Record<(typeof UNIFORMS)[number], WebGLUniformLocation | null>;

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

    let cur: FormTarget = { ...FORMS.sleep };
    const first = TINT[useLlivel.getState().who];
    const tint = { r: first.rgb[0], g: first.rgb[1], b: first.rgb[2], amt: first.amt };
    let level = 0;
    let t = 0;
    let last = performance.now();
    let raf = 0;
    const frame = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const s = useLlivel.getState();
      // an offer waiting for «да» is the attention; the office's queue of approvals is not hers
      const mood = moodRef.current === 'paused' ? 'paused' : s.offer ? 'attention' : 'idle';
      const form = formOf({ mode: s.mode, mine: true, phase: s.phase, mood, task: !!s.task && s.task.who === s.who });
      cur = easeForm(cur, FORMS[form], 1 - Math.exp(-dt * 2.4));
      level += (s.level - level) * (1 - Math.exp(-dt * 12));
      const tg = TINT[s.who];
      const k = 1 - Math.exp(-dt * 3);
      tint.r += (tg.rgb[0] - tint.r) * k;
      tint.g += (tg.rgb[1] - tint.g) * k;
      tint.b += (tg.rgb[2] - tint.b) * k;
      tint.amt += (tg.amt - tint.amt) * k;
      t += dt * (1 - cur.dim * 0.7);
      gl.uniform2f(u.uRes, canvas.width, canvas.height);
      gl.uniform1f(u.uTime, t);
      gl.uniform1f(u.uLevel, level);
      gl.uniform1f(u.uSpin, cur.spin);
      gl.uniform1f(u.uPull, cur.pull);
      gl.uniform1f(u.uGlow, cur.glow);
      gl.uniform1f(u.uDim, cur.dim);
      gl.uniform3f(u.uTint, tint.r, tint.g, tint.b);
      gl.uniform1f(u.uTintAmt, tint.amt);
      gl.uniform1f(u.uWobble, cur.wobble);
      gl.uniform1f(u.uBreath, cur.breath);
      gl.uniform1f(u.uRipple, cur.ripple);
      gl.uniform1f(u.uTwist, cur.twist);
      gl.uniform1f(u.uLobes, cur.lobes);
      gl.uniform1f(u.uStar, cur.star);
      gl.uniform1f(u.uSquash, cur.squash);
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

  return <div ref={host} className={className ?? 'presenceorb'} />;
}
