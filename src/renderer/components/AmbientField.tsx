import { useEffect, useRef } from 'react';
import glassFrag from './glassOrb.frag.glsl?raw';

interface Orb {
  x: number;
  y: number;
  r: number;
  vx: number;
  vy: number;
  color: [number, number, number];
  seed: number;
}

const rand = (a: number, b: number): number => a + Math.random() * (b - a);

const VERT = `
attribute vec2 p;
uniform vec4 uRect; // centre x, centre y, radius x, radius y in clip space
varying vec3 vN;
void main() {
  vN = vec3(p, 0.0);
  gl_Position = vec4(uRect.xy + p * uRect.zw, 0.0, 1.0);
}`;

// the same glass shader as the 3D orb; here the surface normal is rebuilt from the disc position
const FRAG = `precision highp float;\n${glassFrag.replace('vec3 n = normalize(vN);', 'vec3 n = vec3(vN.xy, sqrt(max(0.0, 1.0 - dot(vN.xy, vN.xy))));')}`;

/**
 * The living background of the whole app: a few real glass orbs (the Apollo-style shader of Лливель's own orb)
 * drifting very slowly in the dark, low contrast, so the interface feels inhabited. One shared WebGL canvas at
 * half resolution and ~24 fps: it stops when the window is hidden and falls back to nothing without WebGL.
 */
export function AmbientField() {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const gl = canvas.getContext('webgl', { alpha: true, premultipliedAlpha: true, antialias: false });
    if (!gl) return;
    const compile = (type: number, src: string): WebGLShader | null => {
      const s = gl.createShader(type);
      if (!s) return null;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      return gl.getShaderParameter(s, gl.COMPILE_STATUS) ? s : null;
    };
    const vs = compile(gl.VERTEX_SHADER, VERT);
    const fs = compile(gl.FRAGMENT_SHADER, FRAG);
    const program = gl.createProgram();
    if (!vs || !fs || !program) return;
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return;
    gl.useProgram(program);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(program, 'p');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    const uRect = gl.getUniformLocation(program, 'uRect');
    const uTime = gl.getUniformLocation(program, 'uTime');
    const uColor = gl.getUniformLocation(program, 'uColor');
    const uPower = gl.getUniformLocation(program, 'uPower');
    const uLevel = gl.getUniformLocation(program, 'uLevel');

    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let aspect = 1;
    const resize = () => {
      const w = canvas.clientWidth || 1;
      const h = canvas.clientHeight || 1;
      canvas.width = Math.max(1, Math.round(w * 0.5));
      canvas.height = Math.max(1, Math.round(h * 0.5));
      aspect = w / h;
      gl.viewport(0, 0, canvas.width, canvas.height);
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);

    const palette: [number, number, number][] = [
      [0.18, 0.33, 1.0],
      [0.15, 0.55, 1.0],
      [0.38, 0.28, 1.0],
      [0.1, 0.45, 0.95],
    ];
    const orbs: Orb[] = palette.map((color, i) => ({
      x: rand(-0.8, 0.8),
      y: rand(-0.7, 0.7),
      r: rand(0.2, 0.34) * (i === 0 ? 1.35 : 1),
      vx: rand(-0.012, 0.012),
      vy: rand(-0.009, 0.009),
      color,
      seed: rand(0, 40),
    }));

    let raf = 0;
    let last = performance.now();
    let acc = 0;
    gl.clearColor(0, 0, 0, 0);
    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      if (document.hidden) return;
      acc += dt;
      if (acc < 1 / 24) return;
      const step = acc;
      acc = 0;
      gl.clear(gl.COLOR_BUFFER_BIT);
      for (const o of orbs) {
        if (!reduced) {
          o.x += o.vx * step;
          o.y += o.vy * step;
        }
        if (Math.abs(o.x) > 1.0) o.vx = -Math.sign(o.x) * Math.abs(o.vx);
        if (Math.abs(o.y) > 0.9) o.vy = -Math.sign(o.y) * Math.abs(o.vy);
        gl.uniform4f(uRect, o.x, o.y, o.r / aspect, o.r);
        gl.uniform1f(uTime, now / 1000 + o.seed);
        gl.uniform3f(uColor, o.color[0], o.color[1], o.color[2]);
        gl.uniform1f(uPower, 0.4);
        gl.uniform1f(uLevel, 0);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      }
    };
    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    };
  }, []);

  return <canvas ref={ref} className="ambient" aria-hidden="true" />;
}
