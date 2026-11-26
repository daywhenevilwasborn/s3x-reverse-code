/*
 * Live menu plates (chrome skin, Settings → «Плашки меню» → «Живые»). Prototyped in
 * Desktop/S3X_Работа/03_Сайты_и_дизайн/plates_code with Lelouch, who approved it on 26.11.
 *
 * The chrome (rim, lip, thorns) is the sheet's own metal (live-nav.png, cut by scripts/chrome-skin/live/prep.py); code
 * moves it: the thorns stretch outward through a warp field (live-nav-warp.png), a glint runs over the metal after
 * the cursor, a flare sweeps it when the plate switches on. The glass pill inside is drawn by code: a domed glass
 * tablet, and when switched on a full body of glowing liquid glass with floating sparkles pours from the centre
 * outward (and drains back into the centre when switched off).
 */
import chromeUrl from '../assets/chrome/live-nav.png';
import warpUrl from '../assets/chrome/live-nav-warp.png';
import { coverSize } from './cover-size';

/** the sheet crop the textures come from: size, glass pill box, body (rim without thorns) box */
export const PLATE_META = { W: 870, H: 300, glass: [162, 90, 708, 219], body: [92, 37, 780, 264] } as const;

const VS = `#version 300 es
  in vec2 p; out vec2 uv;
  void main() { uv = p * 0.5 + 0.5; uv.y = 1.0 - uv.y; gl_Position = vec4(p, 0.0, 1.0); }`;

const FS = `#version 300 es
  precision highp float;
  in vec2 uv; out vec4 o;
  uniform sampler2D chromeTex, warpTex;
  uniform vec2 sheet;          // sheet crop size (W, H)
  uniform float stretch;       // extra width in sheet px, added in the middle
  uniform vec4 glassBox;       // x0 y0 x1 y1 on the sheet
  uniform float time, hover, fill, grow, sweep, pxs;   // pxs: sheet px per screen px
  uniform vec2 light;
  uniform float presence;     // the whole plate fades in on hover / when on, and out again
  uniform float drain;        // 1 while the glass drains away: its front stays soft, no white streak over the label

  float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float noise(vec2 p) {
    vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
  }

  // one layer of sparkles at one depth: cs = cell size, soft = how out of focus (deep in the liquid), drift = how
  // fast it floats; four-point stars that twinkle on their own beat
  float sparkLayer(vec2 P, float cs, float density, float size, float soft, float seed, float rays_) {
    vec2 cell = floor(P / cs), f = P / cs - cell - 0.5;
    float h = hash(cell + seed);
    if (h > density) return 0.0;
    vec2 c = (vec2(hash(cell + 3.1 + seed), hash(cell + 7.7 + seed)) - 0.5) * 0.7;
    vec2 d = (f - c) * cs;
    float tw = 0.35 + 0.65 * pow(0.5 + 0.5 * sin(time * (1.0 + 2.6 * h) + h * 60.0), 3.0);
    float core = exp(-dot(d, d) / (0.7 * size + soft));
    vec2 a = abs(d);
    float rays = exp(-a.x * 2.6 / (1.0 + soft)) * exp(-a.y * 0.3 / size) + exp(-a.y * 2.6 / (1.0 + soft)) * exp(-a.x * 0.3 / size);
    return (core + 0.6 * rays * rays_) * tw / (1.0 + soft * 0.6);
  }
  // stars at three depths in the liquid: deep ones small, soft and slow, near ones crisp crosses
  float sparkles(vec2 P) {
    float acc = 0.0;
    acc += 0.45 * sparkLayer(P + vec2(time * 1.2, sin(time * 0.4) * 2.0), 8.0, 0.22, 0.35, 1.6, 31.0, 0.0);
    acc += 0.8 * sparkLayer(P + vec2(time * 2.2, sin(time * 0.6 + 1.0) * 2.5), 12.0, 0.26, 0.5, 0.3, 11.0, 0.5);
    acc += sparkLayer(P + vec2(time * 3.4, sin(time * 0.5 + 2.0) * 3.0), 28.0, 0.3, 1.0, 0.0, 0.0, 1.0);
    return acc;
  }

  void main() {
    vec2 P = uv * vec2(sheet.x + stretch, sheet.y);           // position in the stretched plate, sheet px
    float half_ = sheet.x * 0.5;
    vec2 S = vec2(P.x < half_ ? P.x : (P.x > half_ + stretch ? P.x - stretch : half_), P.y);

    // ---- the glass pill (code) ----
    float gx0 = glassBox.x, gy0 = glassBox.y, gx1 = glassBox.z + stretch, gy1 = glassBox.w;
    float gr = (gy1 - gy0) * 0.5, gcy = gy0 + gr;
    float cx = clamp(P.x, gx0 + gr, gx1 - gr);
    float sd = length(vec2(P.x - cx, P.y - gcy)) - gr;          // < 0 inside the glass
    float cov = clamp(0.5 - sd / pxs, 0.0, 1.0);
    float depth = clamp(-sd / gr, 0.0, 1.0);                     // 0 at the edge, 1 on the spine
    // a domed tablet: the normal tilts toward the edge
    vec2 toEdge = normalize(vec2(P.x - cx, P.y - gcy) + 1e-4);
    float tilt = 1.0 - sqrt(max(0.0, 1.0 - pow(1.0 - depth, 2.0)));
    vec3 n = normalize(vec3(toEdge * tilt * 0.9, 1.0));
    float y = (P.y - gy0) / (gy1 - gy0);
    // resting glass: smoky grey, darker under the upper lip, a light lower half, a bright rim along the lower edge
    vec3 g = mix(vec3(0.30, 0.31, 0.35), vec3(0.37, 0.38, 0.415), smoothstep(0.1, 0.85, y));
    g *= 1.0 - 0.45 * smoothstep(0.35, 0.0, y) * smoothstep(0.25, 0.0, depth);
    g += vec3(0.75, 0.78, 0.85) * pow(max(0.0, n.y), 2.0) * smoothstep(0.55, 0.9, y) * 0.55;  // lower rim light
    g += vec3(0.9, 0.92, 1.0) * 0.09 * exp(-pow((y - 0.16) / 0.06, 2.0)) * smoothstep(0.05, 0.3, depth); // top sheen line
    g += vec3(0.45, 0.4, 0.55) * 0.18 * pow(max(0.0, abs(n.x)), 2.0);                                 // pearl on the caps
    // under the cursor the tablet clears and catches the light where the cursor is
    float lx = gx0 + (gx1 - gx0) * light.x;
    vec3 gh = g * 1.55 + 0.08 + 0.10 * exp(-pow((P.x - lx) / (gr * 1.6), 2.0));
    g = mix(g, gh, hover);

    // ---- liquid lit glass pouring from the centre ----
    vec2 C = vec2((gx0 + gx1) * 0.5, gcy);
    vec2 E = (P - C) / vec2((gx1 - gx0) * 0.5, gr);             // the pill in units of its own half-size
    float e = length(E * vec2(1.0, 0.82));
    float ang = atan(E.y, E.x);
    float wob = 0.035 * sin(ang * 5.0 + time * 2.3) + 0.03 * (noise(vec2(ang * 3.0, time * 1.4)) - 0.5);
    float front = fill * 1.32 + wob * smoothstep(0.05, 0.45, fill) * (1.0 - smoothstep(0.9, 1.0, fill));
    float inside = smoothstep(front + 0.06, front - 0.06, e);
    // lit glass, as on the sheet, a full body of glowing liquid, not a film on the bottom: it touches the walls all
    // round (a white glow just inside the chrome, top as well as bottom), its glossy surface catches a streak of
    // light near the top, it glows from deep inside (a lens of light through the middle, slow light currents),
    // and its sparkles float at different depths
    float dist = max(0.0, -sd);
    vec3 lit = vec3(0.30, 0.31, 0.345);
    lit += vec3(0.24, 0.245, 0.26) * exp(-pow(E.x / 0.7, 2.0)) * exp(-pow(E.y / 0.62, 2.0));        // the deep glow
    float cur = noise(P * 0.012 + vec2(time * 0.22, -time * 0.09)) * 0.6 + noise(P * 0.03 - vec2(time * 0.31, 0.0)) * 0.4;
    lit += vec3(0.07, 0.075, 0.085) * smoothstep(0.45, 0.85, cur);                                      // light currents
    lit += (hash(floor(P / pxs)) - 0.5) * 0.03;
    float walls = 0.72 * exp(-pow(dist / (gr * 0.1), 2.0)) + 0.36 * exp(-dist / (gr * 0.22));
    walls *= 1.0 + 0.35 * smoothstep(0.3, 1.0, E.y) + 0.15 * smoothstep(-0.3, -1.0, E.y);
    lit += vec3(0.92, 0.95, 1.0) * walls;
    lit -= 0.06 * exp(-pow((dist - gr * 0.3) / (gr * 0.08), 2.0));                                 // the lens edge
    float streak = exp(-pow((y - 0.2) / 0.035, 2.0)) * smoothstep(0.92, 0.55, abs(E.x));
    lit += vec3(0.95, 0.97, 1.0) * 0.28 * streak;                                                   // glossy surface
    lit += vec3(0.95, 0.97, 1.0) * 0.1 * exp(-pow((y - 0.82) / 0.05, 2.0)) * smoothstep(0.9, 0.5, abs(E.x));
    lit += vec3(1.0) * sparkles(P / pxs * 0.5);
    // the pour: the glowing ring is the liquid's front, it runs from the centre out to the chrome and stays there
    float meniscus = exp(-pow((e - front) / 0.05, 2.0)) * smoothstep(0.02, 0.08, fill) * (1.0 - smoothstep(0.92, 1.0, fill));
    vec3 glassCol = mix(g, lit, inside) + vec3(0.92, 0.95, 1.0) * meniscus * mix(0.75, 0.12, drain);

    // ---- the chrome (the sheet's metal), thorns stretched outward by the warp field ----
    vec2 w = (texture(warpTex, (S + 0.5) / sheet).xy * 255.0 - 128.0);
    vec2 src = S - w * (1.0 - 1.0 / grow);
    vec4 ch = texture(chromeTex, src / sheet);
    float lum = dot(ch.rgb, vec3(0.333));
    // a glint that follows the cursor along the metal, and a flare when the plate switches on
    float gl = exp(-pow((P.x - lx) / 40.0, 2.0)) * (0.15 + 0.55 * hover);
    float fl = exp(-pow((P.x - mix(-80.0, sheet.x + stretch + 80.0, 1.0 - sweep)) / 55.0, 2.0)) * step(0.001, sweep);
    ch.rgb += vec3(1.0, 1.0, 1.02) * pow(lum, 1.6) * (gl + 0.9 * fl);

    vec3 col = ch.rgb * ch.a + glassCol * cov * (1.0 - ch.a);
    float a = ch.a + cov * (1.0 - ch.a);
    o = vec4(col, a) * presence;
  }`;

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((res, rej) => {
    const i = new Image();
    i.onload = () => res(i);
    i.onerror = rej;
    i.src = src;
  });
}
let shared: Promise<[HTMLImageElement, HTMLImageElement]> | null = null;
const textures = () => (shared ??= Promise.all([loadImage(chromeUrl), loadImage(warpUrl)]));

export interface PlateTarget {
  hover: number;
  on: number;
}

type UniformName = 'chromeTex' | 'warpTex' | 'sheet' | 'stretch' | 'glassBox' | 'time' | 'hover' | 'fill' | 'grow' | 'sweep' | 'pxs' | 'light' | 'presence' | 'drain';
const UNIFORMS: UniformName[] = ['chromeTex', 'warpTex', 'sheet', 'stretch', 'glassBox', 'time', 'hover', 'fill', 'grow', 'sweep', 'pxs', 'light', 'presence', 'drain'];

interface PlateState {
  el: HTMLElement;
  target: PlateTarget;
  hover: number;
  fill: number;
  grow: number;
  sweep: number;
  presence: number;
  light: number;
  lightTarget: number;
  /** the section's box relative to the canvas, measured when the menu's layout changes (not every frame) */
  rect: { x: number; y: number; w: number; h: number } | null;
}

/** what a menu section holds to drive its plate */
export interface PlateHandle {
  set(t: Partial<PlateTarget>): void;
  pointer(x01: number): void;
  detach(): void;
}

/**
 * One WebGL canvas behind the whole menu draws every plate in it. The canvas and its context live as long as the
 * menu does: in the transparent window, creating or dropping a WebGL canvas makes Windows flash a white layer for a
 * frame, which is exactly the flash seen when a plate was given its own canvas on hover and dropped after.
 */
export class PlateLayer {
  private gl: WebGL2RenderingContext | null = null;
  private u: Record<UniformName, WebGLUniformLocation | null> | null = null;
  private readonly plates = new Set<PlateState>();
  private readonly t0 = performance.now();
  private last = 0;
  private frame = 0;
  private disposed = false;
  private dpr = 1;
  private readonly ro: ResizeObserver;
  /** a resize waiting for the next frame (sections came or went, so the menu's height may have changed) */
  private resizeFrame = 0;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly opts: { instant: () => boolean },
  ) {
    this.ro = new ResizeObserver(() => this.resize());
    if (canvas.parentElement) this.ro.observe(canvas.parentElement);
    this.resize();
    void textures()
      .then(([chrome, warp]) => {
        if (this.disposed) return;
        this.initGL(chrome, warp);
        this.wake();
      })
      .catch(() => undefined);
  }

  attach(el: HTMLElement): PlateHandle {
    const p: PlateState = { el, target: { hover: 0, on: 0 }, hover: 0, fill: 0, grow: 1, sweep: 0, presence: 0, light: 0.5, lightTarget: 0.5, rect: null };
    this.plates.add(p);
    this.ro.observe(el);
    this.queueResize();
    return {
      set: (t) => {
        const wasOn = p.target.on;
        Object.assign(p.target, t);
        if (p.target.on && !wasOn) p.sweep = 1;
        this.wake();
      },
      pointer: (x01) => {
        p.lightTarget = Math.min(1, Math.max(0, x01));
        this.wake();
      },
      detach: () => {
        this.plates.delete(p);
        this.ro.unobserve(el);
        this.queueResize();
        this.wake();
      },
    };
  }

  dispose(): void {
    this.disposed = true;
    this.ro.disconnect();
    if (this.frame) cancelAnimationFrame(this.frame);
    if (this.resizeFrame) cancelAnimationFrame(this.resizeFrame);
  }

  /**
   * The box only reports its own size changes; sections shown or hidden change the menu's height without that, and
   * they always attach or detach a plate. Once per frame, however many come at once.
   */
  private queueResize(): void {
    if (this.resizeFrame || this.disposed) return;
    this.resizeFrame = requestAnimationFrame(() => {
      this.resizeFrame = 0;
      if (!this.disposed) this.resize();
    });
  }

  /** the canvas covers the whole scrolled menu, so plates scroll with their sections; never wider than the menu */
  private resize(): void {
    const box = this.canvas.parentElement;
    if (!box) return;
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    const { w, h } = coverSize(box, this.canvas);
    this.canvas.style.width = `${w}px`;
    this.canvas.style.height = `${h}px`;
    const W = Math.round(w * this.dpr), H = Math.round(h * this.dpr);
    if (this.canvas.width !== W || this.canvas.height !== H) {
      this.canvas.width = W;
      this.canvas.height = H;
    }
    this.measure();
    this.wake();
  }

  /**
   * Where each section lies on the canvas. Both scroll together, so this only changes with the menu's layout: it is
   * measured here (on a resize, a section coming or going) instead of every frame, where reading the page's layout
   * while anything else moved made the browser lay it out again each frame (26.11).
   */
  private measure(): void {
    const cr = this.canvas.getBoundingClientRect();
    for (const p of this.plates) {
      const r = p.el.getBoundingClientRect();
      p.rect = { x: r.left - cr.left, y: r.top - cr.top, w: r.width, h: r.height };
    }
  }

  private wake(): void {
    if (!this.frame && this.gl && !this.disposed) {
      this.last = 0;
      this.frame = requestAnimationFrame(this.loop);
    }
  }

  private initGL(chrome: HTMLImageElement, warp: HTMLImageElement): void {
    const gl = this.canvas.getContext('webgl2', { premultipliedAlpha: true, alpha: true });
    if (!gl) return;
    const sh = (type: number, src: string): WebGLShader => {
      const o = gl.createShader(type);
      if (!o) throw new Error('shader');
      gl.shaderSource(o, src);
      gl.compileShader(o);
      if (!gl.getShaderParameter(o, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(o) ?? 'shader');
      return o;
    };
    const pr = gl.createProgram();
    if (!pr) return;
    gl.attachShader(pr, sh(gl.VERTEX_SHADER, VS));
    gl.attachShader(pr, sh(gl.FRAGMENT_SHADER, FS));
    gl.linkProgram(pr);
    gl.useProgram(pr);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(pr, 'p');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    const tex = (img: HTMLImageElement, unit: number, mip: boolean) => {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      if (mip) {
        gl.generateMipmap(gl.TEXTURE_2D);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      } else {
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      }
    };
    tex(chrome, 0, true);
    tex(warp, 1, false);
    const u = Object.fromEntries(UNIFORMS.map((n) => [n, gl.getUniformLocation(pr, n)])) as Record<UniformName, WebGLUniformLocation | null>;
    gl.uniform1i(u.chromeTex, 0);
    gl.uniform1i(u.warpTex, 1);
    // plates whose thorns overlap a neighbour's are drawn over each other
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.enable(gl.SCISSOR_TEST);
    this.u = u;
    this.gl = gl;
  }

  private readonly loop = (now: number): void => {
    this.frame = 0;
    const gl = this.gl;
    const u = this.u;
    if (!gl || !u || this.disposed) return;
    // a lit plate standing still only twinkles: 30 pictures a second are enough for that, not the screen's 120
    // (every picture makes the transparent window composite again)
    const settled = [...this.plates].every((p) => {
      const t = p.target;
      const want = t.hover || t.on ? 1 : 0;
      return Math.abs(p.hover - t.hover) < 0.002 && Math.abs(p.fill - t.on) < 0.002 && Math.abs(p.presence - want) < 0.004 && Math.abs(p.light - p.lightTarget) < 0.002 && Math.abs(p.grow - (1 + 0.16 * t.hover + 0.07 * t.on)) < 0.002 && p.sweep === 0;
    });
    if (settled && this.last && now - this.last < 1000 / 30) {
      this.frame = requestAnimationFrame(this.loop);
      return;
    }
    const dt = this.last ? Math.min(0.05, (now - this.last) / 1000) : 0;
    this.last = now;
    const instant = this.opts.instant();
    const ease = (a: number, b: number, rate: number) => (instant ? b : a + (b - a) * (1 - Math.exp(-dt * rate)));
    const m = PLATE_META;
    gl.disable(gl.SCISSOR_TEST);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.SCISSOR_TEST);
    gl.uniform2f(u.sheet, m.W, m.H);
    gl.uniform4f(u.glassBox, m.glass[0], m.glass[1], m.glass[2], m.glass[3]);
    gl.uniform1f(u.time, (now - this.t0) / 1000);
    let busy = false;
    for (const p of this.plates) {
      const tg = p.target;
      p.hover = ease(p.hover, tg.hover, 9);
      // the pour runs at a steady liquid speed, eased at both ends (smoothstep below)
      p.fill = instant ? tg.on : Math.min(1, Math.max(0, p.fill + Math.sign(tg.on - p.fill) * (dt / 0.75)));
      p.grow = ease(p.grow, 1 + 0.16 * tg.hover + 0.07 * tg.on, 8);
      p.sweep = instant ? 0 : Math.max(0, p.sweep - dt / 0.9);
      // there while hovered or lit; switched off, it drains and fades out at the same time
      const want = tg.hover || tg.on ? 1 : 0;
      p.presence = ease(p.presence, want, want ? 12 : 7);
      p.light = ease(p.light, p.lightTarget, 10);
      if (want || p.presence > 0.004 || p.fill > 0.001) busy = true;
      if (p.presence < 0.004) continue;
      // lay the plate over its section: the body fits the section, the thorns reach out past it
      if (!p.rect) this.measure();
      const r = p.rect;
      if (!r || r.h <= 0) continue;
      const k = r.h / (m.body[3] - m.body[1]);
      const stretch = Math.max(0, r.w / k - (m.body[2] - m.body[0]));
      const sheetW = m.W + stretch;
      const x = (r.x - m.body[0] * k) * this.dpr;
      const y = (r.y - m.body[1] * k) * this.dpr;
      const w = sheetW * k * this.dpr;
      const h = m.H * k * this.dpr;
      const vx = Math.round(x), vy = Math.round(this.canvas.height - (y + h)), vw = Math.round(w), vh = Math.round(h);
      gl.viewport(vx, vy, vw, vh);
      gl.scissor(vx, vy, vw, vh);
      const f = p.fill;
      gl.uniform1f(u.stretch, stretch);
      gl.uniform1f(u.pxs, sheetW / Math.max(1, vw));
      gl.uniform1f(u.hover, p.hover);
      gl.uniform1f(u.fill, f * f * (3 - 2 * f));
      gl.uniform1f(u.grow, p.grow);
      gl.uniform1f(u.sweep, p.sweep);
      gl.uniform2f(u.light, p.light, 0.5);
      gl.uniform1f(u.presence, p.presence);
      gl.uniform1f(u.drain, tg.on ? 0 : 1);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
    // lit plates keep moving (sparkles, light currents); when nothing is shown the layer sleeps on a clear canvas
    if (busy) this.frame = requestAnimationFrame(this.loop);
  };
}
