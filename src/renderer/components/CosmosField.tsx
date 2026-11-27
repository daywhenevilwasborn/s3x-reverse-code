import { useEffect, useRef } from 'react';
import { isScrolling } from '../lib/scrolling';

/*
 * The living cosmos behind every screen in the chrome skin (26.11, Lelouch, after his «space scene» sheet: «что если
 * задний фон сделать именно космосом… живой космос кодом»). Deep blue-black space, faint blue-violet nebula clouds that
 * drift very slowly, three depths of stars that twinkle, and a few four-pointed bright stars with long rays, as on the
 * sheet. Drawn by a shader on an OffscreenCanvas that is never in the page (a WebGL canvas in the transparent window
 * flashed white, see live-plate.ts) and handed to the page's canvas as an ImageBitmap. At most 15 frames a second,
 * still when REVERSE is in the background or the window is hidden, one still picture with reduced motion.
 */
const VS = `#version 300 es
  in vec2 p; out vec2 uv;
  void main() { uv = p * 0.5 + 0.5; gl_Position = vec4(p, 0.0, 1.0); }`;

export const COSMOS_FS = `#version 300 es
  precision highp float;
  in vec2 uv; out vec4 o;
  uniform vec2 res;      // device px
  uniform float time, scale;
  uniform float extras;  // 1 in REVERSE: the title screen's big starbursts (the title screen draws its own, 0 there)
  float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float noise(vec2 p) {
    vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
  }
  float fbm(vec2 p) { float a = 0.5, s = 0.0; for (int i = 0; i < 5; i++) { s += a * noise(p); p = p * 2.02 + 3.7; a *= 0.5; } return s; }
  // one depth of stars: a star in some cells of a grid, its own size, brightness and twinkle
  float stars(vec2 P, float cell, float density, float size, float seed) {
    vec2 c = floor(P / cell), f = P / cell - c;
    float h = hash(c + seed);
    if (h > density) return 0.0;
    vec2 at = vec2(hash(c + seed + 1.3), hash(c + seed + 2.9)) * 0.8 + 0.1;
    float d = length((f - at) * cell);
    float tw = 0.55 + 0.45 * sin(time * (0.6 + 2.2 * hash(c + seed + 5.1)) + h * 40.0);
    float b = 0.35 + 0.65 * hash(c + seed + 7.7);
    return exp(-d * d / (size * size)) * b * tw;
  }
  // a bright four-pointed star with long thin rays
  float spark(vec2 P, float cell, float density, float seed) {
    vec2 c = floor(P / cell), f = P / cell - c;
    float h = hash(c + seed);
    if (h > density) return 0.0;
    vec2 at = vec2(hash(c + seed + 1.1), hash(c + seed + 4.2)) * 0.6 + 0.2;
    vec2 d = (f - at) * cell;
    vec2 a = abs(d);
    float tw = 0.7 + 0.3 * sin(time * (0.4 + hash(c + seed + 3.3)) + h * 20.0);
    float core = exp(-dot(d, d) / 3.0);
    float rays = exp(-a.x * 1.4) * exp(-a.y * 0.06) + exp(-a.y * 1.4) * exp(-a.x * 0.06);
    // the rays die out inside the star's own cell, never cut into a bar by its edge (27.11)
    rays *= 1.0 - smoothstep(0.1 * cell, 0.2 * cell, max(a.x, a.y));
    return (core * 1.4 + rays * 0.55) * tw;
  }
  // the title screen's big four-pointed stars with long rays (27.11, the same cosmos in REVERSE); rays die out inside
  // their own cell so they are never cut into bars
  vec3 bigStars(vec2 P, float h0) {
    float cell = 0.2 * h0;
    vec2 c = floor(P / cell), f = P / cell - c;
    float h = hash(c + 17.0);
    if (h > 0.16) return vec3(0.0);
    vec2 at = vec2(hash(c + 3.3), hash(c + 8.1)) * 0.3 + 0.35;
    vec2 d = (f - at) * cell;
    vec2 a = abs(d);
    float size = (0.6 + 1.4 * hash(c + 5.5)) * h0 / 1080.0;
    float tw = 0.45 + 0.55 * pow(0.5 + 0.5 * sin(time * (0.5 + 1.3 * hash(c + 2.2)) + h * 50.0), 2.0);
    float keep = 1.0 - smoothstep(0.12 * cell, 0.3 * cell, max(a.x, a.y));
    float core = exp(-dot(d, d) / (2.5 * size * size));
    float rays = exp(-a.x / (0.9 * size)) * exp(-a.y / (34.0 * size)) + exp(-a.y / (0.9 * size)) * exp(-a.x / (34.0 * size));
    vec3 tint = mix(vec3(0.85, 0.9, 1.0), vec3(1.0, 0.95, 0.9), hash(c + 9.9));
    return tint * (core * 1.4 + rays * 0.6 * keep) * tw;
  }
  void main() {
    vec2 P = uv * res / scale;                       // css px
    vec2 Q = P / max(res.x, res.y) * scale;          // 0..1 of the long side
    // deep space, cool and dark, a little lighter towards the middle (26.11, Lelouch: first «не синенький», then «почти
    // чёрно-белый, хочу цветнее» — the colours of his sheet: navy night, blue-violet nebula, a breath of magenta and teal)
    vec3 col = mix(vec3(0.008, 0.009, 0.016), vec3(0.03, 0.033, 0.055), smoothstep(1.1, 0.1, length(uv - vec2(0.55, 0.5))));
    // nebula: faint silver-white clouds with a breath of violet, drifting
    vec2 np = Q * 3.2 + vec2(time * 0.004, -time * 0.002);
    float n1 = fbm(np + 1.8 * vec2(fbm(np * 0.7 + 4.0), fbm(np * 0.7 - 2.0)));
    float n2 = fbm(np * 1.7 - vec2(time * 0.003, 0.0) + 9.0);
    float cloud = smoothstep(0.45, 0.85, n1);
    float n3 = fbm(np * 0.9 + vec2(-time * 0.002, time * 0.003) - 5.0);
    col += vec3(0.08, 0.095, 0.16) * cloud * 1.15;
    col += vec3(0.15, 0.06, 0.2) * smoothstep(0.55, 0.9, n2) * cloud * 1.1;
    col += vec3(0.03, 0.1, 0.12) * smoothstep(0.6, 0.92, n3) * (0.4 + cloud);
    col += vec3(0.1, 0.1, 0.12) * pow(n1, 3.0) * 0.7;
    // stars: three depths (the far ones drift the slowest), denser where the nebula is
    vec2 drift = vec2(time * 0.6, time * 0.15);
    float s = 0.0;
    s += stars(P + drift * 0.2, 7.0, 0.16 + 0.12 * cloud, 0.55, 3.0) * 0.55;
    s += stars(P + drift * 0.45, 17.0, 0.22, 0.75, 11.0) * 0.85;
    s += stars(P + drift * 0.8, 46.0, 0.25, 1.05, 23.0);
    // stars of a few tints: most white, some blue, some warm
    vec3 tint = mix(vec3(0.8, 0.86, 1.0), vec3(1.0, 0.9, 0.82), noise(P * 0.05 + 2.0));
    col += mix(vec3(0.95), tint, 0.6) * s;
    col += vec3(0.96, 0.97, 1.0) * spark(P + drift, 330.0, 0.22, 41.0);
    col += (hash(floor(P * scale)) - 0.5) * 0.008;
    if (extras > 0.0) col += bigStars(P, res.y / scale) * extras;
    o = vec4(col, 1.0);
  }`;

export function CosmosField() {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    const view = canvas?.getContext('bitmaprenderer');
    if (!canvas || !view) return;
    const off = new OffscreenCanvas(16, 16);
    const gl = off.getContext('webgl2', { alpha: false, antialias: false, premultipliedAlpha: false });
    if (!gl) return;
    const sh = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      return s;
    };
    const pr = gl.createProgram()!;
    gl.attachShader(pr, sh(gl.VERTEX_SHADER, VS));
    gl.attachShader(pr, sh(gl.FRAGMENT_SHADER, COSMOS_FS));
    gl.bindAttribLocation(pr, 0, 'p');
    gl.linkProgram(pr);
    if (!gl.getProgramParameter(pr, gl.LINK_STATUS)) return;
    gl.useProgram(pr);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    const uRes = gl.getUniformLocation(pr, 'res'), uTime = gl.getUniformLocation(pr, 'time'), uScale = gl.getUniformLocation(pr, 'scale');
    gl.uniform1f(gl.getUniformLocation(pr, 'extras'), 1);
    const still = () => document.documentElement.dataset.motion === 'reduced' || matchMedia('(prefers-reduced-motion: reduce)').matches;
    // scrolling has the GPU to itself: the sky holds still while anything scrolls and a moment after (lib/scrolling.ts)
    const resting = () => document.hidden || document.documentElement.dataset.focus === 'off' || isScrolling();
    let dirty = true;
    const size = () => {
      // the sky is soft: the screen's density up to 1 is plenty, and it is drawn often
      const dpr = Math.min(1, window.devicePixelRatio || 1);
      const w = Math.max(1, Math.round(canvas.clientWidth * dpr)), h = Math.max(1, Math.round(canvas.clientHeight * dpr));
      off.width = w;
      off.height = h;
      canvas.width = w;
      canvas.height = h;
      gl.viewport(0, 0, w, h);
      gl.uniform2f(uRes, w, h);
      gl.uniform1f(uScale, dpr);
      dirty = true;
    };
    size();
    const ro = new ResizeObserver(size);
    ro.observe(canvas);
    // the sky's own clock: it runs only while the sky moves, so after a pause (a scroll, REVERSE in the background) it
    // goes on from where it stood instead of jumping ahead to where it would have been (26.11, Lelouch saw the jump)
    let clock = 0;
    let prev = 0;
    let last = 0;
    let raf = 0;
    const frame = (t: number) => {
      raf = requestAnimationFrame(frame);
      const moving = !still() && !resting();
      if (moving && prev) clock += Math.min(t - prev, 100);
      prev = t;
      if (!dirty && (!moving || t - last < 66)) return;
      last = t;
      dirty = false;
      gl.uniform1f(uTime, still() ? 0 : clock / 1000);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      view.transferFromImageBitmap(off.transferToImageBitmap());
    };
    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    };
  }, []);

  return <canvas ref={ref} className="ambient ambient--cosmos" aria-hidden="true" />;
}
