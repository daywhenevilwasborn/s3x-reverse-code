import * as THREE from 'three';

/*
 * The live map of «Мир» (30.11 evening; the fund's screen in Lelouch's video had a dark satellite map with every ship
 * and jet on it). Our own small map on three — the window's policy lets no map library start its workers, and we
 * need little: Web Mercator tiles (fetched by the main process, worldLive.ts), the ships and aircraft as glyphs that
 * keep moving along their course at their speed every frame (so the picture is alive between data), the chokepoints
 * as pulsing marks, zoom to the cursor, drag, and a smooth flight to a place.
 *
 * 30.11 night (Lelouch: «карты не функциональные»): as on the fund's screen — hover a vessel or an aircraft to see
 * who it is, click to follow it (a ring stays on it), filter by kind, the counts and the list of what is in view,
 * zoom buttons and the zoom shown; the glyphs outlined dark so they read on any ground.
 *
 * World units: x 0..1 west to east, y 0..1 north to south (Mercator); three draws (x, −y).
 */

export type MapMode = 'ships' | 'sky' | 'night';
export type TileLoader = (src: 'day' | 'night', z: number, x: number, y: number) => Promise<{ data: string; type: string } | null>;
export type Layer = 'ships' | 'planes';

export interface MapMark {
  id: string;
  lon: number;
  lat: number;
  /** −1 (fell) .. +1 (rose); 0 calm */
  tone: number;
  /** 0..1 how big */
  size: number;
}

/** One vessel or aircraft where it is now. */
export interface MapItem {
  layer: Layer;
  i: number;
  name: string;
  lon: number;
  lat: number;
  /** ships: 0 other, 1 tanker, 2 cargo, 3 passenger, 4 fishing · planes: 0 airline, 1 private */
  kind: number;
  /** knots for ships, m/s for aircraft */
  speed: number;
  course: number;
  /** seconds since the position was heard (ships) or since the snapshot (aircraft) */
  age: number;
  /** aircraft only, metres */
  alt?: number;
}

export interface InView {
  zoom: number;
  /** of the active layer: how many of each kind are in the frame (filters aside) */
  counts: number[];
  total: number;
  /** what is in the frame and shown, fastest first (at most 60) */
  items: MapItem[];
}

export interface LiveMapHandle {
  resize(w: number, h: number): void;
  setMode(m: MapMode): void;
  setShips(flat: number[], fetchedAt: number, names: string[]): void;
  setPlanes(flat: number[], at: number, calls: string[]): void;
  setMarks(marks: MapMark[], selected: string | null): void;
  /** which kinds of the layer are shown */
  setMask(layer: Layer, mask: boolean[]): void;
  flyTo(lon: number, lat: number, zoom: number): void;
  zoomBy(d: number): void;
  /** HTML labels the map moves with the picture (each frame, no React) */
  setLabels(items: { el: HTMLElement; lon: number; lat: number }[]): void;
  /** the ring that stays on the followed vessel or aircraft */
  setRing(el: HTMLElement | null): void;
  follow(it: MapItem | null): void;
  onPick(fn: (id: string) => void): void;
  onHover(fn: (it: MapItem | null, x: number, y: number) => void): void;
  onSelect(fn: (it: MapItem | null) => void): void;
  inView(): InView;
  /** every item of a layer whose name contains the text (for search) */
  find(layer: Layer, text: string): MapItem[];
  dispose(): void;
}

export const mx = (lon: number) => (lon + 180) / 360;
export const my = (lat: number) => {
  const s = Math.sin((Math.max(-85, Math.min(85, lat)) * Math.PI) / 180);
  return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI);
};
const unX = (x: number) => x * 360 - 180;
const unY = (y: number) => (Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180) / Math.PI;
const C = 40_075_016.686;
const MAX_Z = { day: 13, night: 8 } as const;

const TILE_VS = /* glsl */ `
  varying vec2 vUv;
  void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
const TILE_FS = /* glsl */ `
  uniform sampler2D map;
  uniform float night, fade;
  varying vec2 vUv;
  void main() {
    vec3 c = texture2D(map, vUv).rgb;
    if (night < 0.5) {
      // the fund's look: the satellite picture dark, cool and a little drained, the sea deep blue-green
      float l = dot(c, vec3(0.299, 0.587, 0.114));
      vec3 g = mix(vec3(l), c, 0.7);
      g = pow(g, vec3(1.08)) * 0.8 * vec3(0.84, 0.98, 1.06);
      c = g;
    } else {
      // the night: the lights gold on a deep blue Earth
      float l = dot(c, vec3(0.3, 0.5, 0.2));
      c = vec3(0.01, 0.018, 0.045) + c * vec3(0.05, 0.08, 0.17) + vec3(1.0, 0.7, 0.36) * pow(smoothstep(0.06, 0.95, l), 1.45) * 1.15 + vec3(1.0, 0.94, 0.82) * pow(smoothstep(0.62, 1.0, l), 2.0) * 0.35;
    }
    gl_FragColor = vec4(c, fade);
  }`;

// a glyph per point: aircraft (an arrow), vessels (a hull when moving, a dot at rest); it keeps moving by its velocity
const GLYPH_VS = /* glsl */ `
  attribute vec2 p0;
  attribute vec2 vel;
  attribute vec3 info;      // heading (rad), colour code, seconds already old when fetched
  uniform float t, px, maxT;
  uniform float mask[5];
  varying float vAng, vCode, vFade, vMoving;
  void main() {
    int code = int(info.y + 0.5);
    float on = 1.0;
    for (int k = 0; k < 5; k++) if (k == code) on = mask[k];
    if (on < 0.5) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 0.0; return; }
    float age = info.z + t;
    vec2 p = p0 + vel * min(age, maxT);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(p.x, -p.y, 0.0, 1.0);
    vMoving = step(1e-12, dot(vel, vel));
    gl_PointSize = px * (vMoving > 0.5 ? 1.0 : 0.62);
    vAng = info.x;
    vCode = info.y;
    vFade = 1.0 - smoothstep(maxT * 0.8, maxT * 1.3, age);
  }`;
const GLYPH_FS = /* glsl */ `
  uniform float kind;       // 0 aircraft, 1 vessels
  uniform float alpha;      // the layer fading in or out
  varying float vAng, vCode, vFade, vMoving;
  vec3 colour(float code) {
    if (kind < 0.5) return code > 0.5 ? vec3(1.0, 0.86, 0.6) : vec3(0.62, 0.78, 1.0);
    if (code < 0.5) return vec3(0.66, 0.7, 0.76);         // other
    if (code < 1.5) return vec3(1.0, 0.64, 0.3);          // tanker
    if (code < 2.5) return vec3(0.4, 0.74, 1.0);          // cargo
    if (code < 3.5) return vec3(0.76, 0.62, 1.0);         // passenger
    return vec3(0.45, 0.88, 0.72);                        // fishing
  }
  float shape(vec2 g) {
    if (vMoving < 0.5) return smoothstep(0.62, 0.42, length(g));
    if (kind < 0.5) {
      // an aircraft: a body, swept wings, a small tail
      float body = smoothstep(0.17, 0.07, abs(g.x)) * step(-0.8, g.y) * step(g.y, 0.9);
      float wings = smoothstep(0.13, 0.01, abs(g.y + abs(g.x) * 0.55 - 0.05)) * step(abs(g.x), 0.8);
      float tail = smoothstep(0.11, 0.0, abs(g.y + 0.72 + abs(g.x) * 0.3)) * step(abs(g.x), 0.32);
      return max(body, max(wings, tail));
    }
    // a hull: long, pointed at the bow
    float w = 0.34 * (1.0 - smoothstep(0.2, 0.95, g.y));
    return smoothstep(w + 0.08, w - 0.04, abs(g.x)) * step(-0.85, g.y) * step(g.y, 0.95);
  }
  void main() {
    vec2 q = gl_PointCoord * 2.0 - 1.0;
    q.y = -q.y;
    float c = cos(vAng), s = sin(vAng);
    vec2 g = vec2(c * q.x - s * q.y, s * q.x + c * q.y);
    float a = shape(g);
    // a dark outline: the same shape a little bigger, under it
    float o = shape(g * 0.8);
    float k = max(a, o * 0.75);
    if (k < 0.02) discard;
    gl_FragColor = vec4(mix(vec3(0.02, 0.03, 0.05), colour(vCode), a / max(k, 1e-3)), k * vFade * alpha);
  }`;

const MARK_VS = /* glsl */ `
  attribute vec2 p0;
  attribute vec3 info;      // tone, size, selected
  uniform float time, dpr;
  varying vec3 vInfo;
  varying float vPulse;
  void main() {
    gl_Position = projectionMatrix * modelViewMatrix * vec4(p0.x, -p0.y, 0.0, 1.0);
    gl_PointSize = (18.0 + 30.0 * info.y + 14.0 * info.z) * dpr;
    vInfo = info;
    vPulse = fract(time * 0.45 + p0.x * 13.0);
  }`;
const MARK_FS = /* glsl */ `
  uniform float alpha;
  varying vec3 vInfo;
  varying float vPulse;
  void main() {
    vec2 q = gl_PointCoord * 2.0 - 1.0;
    float r = length(q);
    vec3 col = vInfo.x < -0.15 ? vec3(1.0, 0.36, 0.38) : vInfo.x > 0.15 ? vec3(0.4, 0.68, 1.0) : vec3(0.85, 0.88, 0.95);
    float core = smoothstep(0.2, 0.1, r);
    float ring = smoothstep(0.06, 0.0, abs(r - (0.25 + 0.7 * vPulse))) * (1.0 - vPulse);
    float sel = vInfo.z * smoothstep(0.07, 0.0, abs(r - 0.42));
    float a = max(core, max(ring * 0.9, sel));
    if (a < 0.02) discard;
    gl_FragColor = vec4(col, a * alpha);
  }`;

interface LayerData {
  p0: Float32Array;
  vel: Float32Array;
  code: Float32Array;
  age: Float32Array;
  speed: Float32Array;
  course: Float32Array;
  alt: Float32Array | null;
  names: string[];
  n: number;
}
const emptyLayer = (): LayerData => ({ p0: new Float32Array(0), vel: new Float32Array(0), code: new Float32Array(0), age: new Float32Array(0), speed: new Float32Array(0), course: new Float32Array(0), alt: null, names: [], n: 0 });

export function createLiveMap(canvas: HTMLCanvasElement, loader: TileLoader): LiveMapHandle {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, powerPreference: 'high-performance' });
  renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
  renderer.setClearColor(0x020306, 1);
  const dpr = Math.min(1.5, window.devicePixelRatio || 1);
  renderer.setPixelRatio(dpr);
  const scene = new THREE.Scene();
  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, -10, 10);
  let W = 300,
    H = 200;

  // the view: centre in world units and zoom (256·2^zoom CSS pixels per world)
  const view = { cx: mx(20), cy: my(30), z: 2.2 };
  const aim = { ...view };
  let flight: { from: typeof view; to: typeof view; t0: number; dur: number; bump: number } | null = null;
  const ppu = () => 256 * 2 ** view.z;
  const clampView = (v: typeof view) => {
    v.z = Math.max(1.4, Math.min(14.5, v.z));
    const halfW = W / 2 / (256 * 2 ** v.z),
      halfH = H / 2 / (256 * 2 ** v.z);
    v.cx = halfW >= 0.5 ? 0.5 : Math.max(halfW, Math.min(1 - halfW, v.cx));
    v.cy = halfH >= 0.5 ? 0.5 : Math.max(halfH, Math.min(1 - halfH, v.cy));
  };

  // ── tiles ──
  let mode: MapMode = 'ships';
  let nightMix = 0,
    nightAim = 0;
  interface Tile {
    mesh: THREE.Mesh | null;
    state: 'wait' | 'ok' | 'none';
    z: number;
    used: number;
  }
  const tiles = new Map<string, Tile>();
  const queue: { src: 'day' | 'night'; z: number; x: number; y: number; key: string; d: number }[] = [];
  let inflight = 0;
  const tileGeo = new THREE.PlaneGeometry(1, 1);
  const tileMats = new Set<THREE.ShaderMaterial>();
  const pump = () => {
    queue.sort((a, b) => a.d - b.d);
    while (inflight < 6 && queue.length) {
      const job = queue.shift()!;
      const tile = tiles.get(job.key);
      if (!tile || tile.state !== 'wait') continue;
      inflight += 1;
      void loader(job.src, job.z, job.x, job.y)
        .then(async (got) => {
          if (!got) return void (tile.state = 'none');
          const bytes = Uint8Array.from(atob(got.data), (ch) => ch.charCodeAt(0));
          const bmp = await createImageBitmap(new Blob([bytes], { type: got.type }), { imageOrientation: 'flipY' });
          const tex = new THREE.Texture(bmp);
          tex.colorSpace = THREE.NoColorSpace;
          tex.minFilter = THREE.LinearFilter;
          tex.generateMipmaps = false;
          tex.needsUpdate = true;
          const mat = new THREE.ShaderMaterial({ uniforms: { map: { value: tex }, night: { value: job.src === 'night' ? 1 : 0 }, fade: { value: 1 } }, vertexShader: TILE_VS, fragmentShader: TILE_FS, transparent: true, depthTest: false, depthWrite: false });
          tileMats.add(mat);
          const n = 2 ** job.z;
          const mesh = new THREE.Mesh(tileGeo, mat);
          mesh.scale.set(1 / n, 1 / n, 1);
          mesh.position.set((job.x + 0.5) / n, -(job.y + 0.5) / n, 0);
          mesh.renderOrder = job.z + (job.src === 'night' ? 20 : 0);
          mesh.visible = false;
          scene.add(mesh);
          tile.mesh = mesh;
          tile.state = 'ok';
        })
        .catch(() => void (tile.state = 'none'))
        .finally(() => {
          inflight -= 1;
          pump();
        });
    }
  };
  const want = (src: 'day' | 'night', show: Set<THREE.Mesh>, fade: number) => {
    // a step sharper than the screen asks (the fund's map looked crisp)
    const z = Math.max(1, Math.min(MAX_Z[src], Math.round(view.z + 0.6)));
    const n = 2 ** z;
    const halfW = W / 2 / ppu(),
      halfH = H / 2 / ppu();
    const x0 = Math.max(0, Math.floor((view.cx - halfW) * n)),
      x1 = Math.min(n - 1, Math.floor((view.cx + halfW) * n));
    const y0 = Math.max(0, Math.floor((view.cy - halfH) * n)),
      y1 = Math.min(n - 1, Math.floor((view.cy + halfH) * n));
    const now = performance.now();
    for (let x = x0; x <= x1; x += 1)
      for (let y = y0; y <= y1; y += 1) {
        const key = `${src}/${z}/${x}/${y}`;
        let t = tiles.get(key);
        if (!t) {
          t = { mesh: null, state: 'wait', z, used: now };
          tiles.set(key, t);
          queue.push({ src, z, x, y, key, d: Math.hypot((x + 0.5) / n - view.cx, (y + 0.5) / n - view.cy) });
        }
        t.used = now;
        if (t.state === 'ok' && t.mesh) {
          show.add(t.mesh);
          (t.mesh.material as THREE.ShaderMaterial).uniforms['fade']!.value = fade;
          continue;
        }
        // not here yet: the nearest coarser tile that is stands in
        for (let k = 1; k <= z; k += 1) {
          const a = tiles.get(`${src}/${z - k}/${x >> k}/${y >> k}`);
          if (a?.state === 'ok' && a.mesh) {
            a.used = now;
            show.add(a.mesh);
            (a.mesh.material as THREE.ShaderMaterial).uniforms['fade']!.value = fade;
            break;
          }
        }
      }
    // the whole world at zoom 1 is always asked for, so there is always something under the eye
    for (let x = 0; x < 2; x += 1)
      for (let y = 0; y < 2; y += 1)
        if (!tiles.has(`${src}/1/${x}/${y}`)) {
          tiles.set(`${src}/1/${x}/${y}`, { mesh: null, state: 'wait', z: 1, used: now });
          queue.push({ src, z: 1, x, y, key: `${src}/1/${x}/${y}`, d: -1 });
        }
  };
  const prune = () => {
    if (tiles.size < 420) return;
    const old = [...tiles.entries()]
      .filter(([, t]) => t.z > 1 && t.state !== 'wait')
      .sort((a, b) => a[1].used - b[1].used)
      .slice(0, tiles.size - 320);
    for (const [key, t] of old) {
      if (t.mesh) {
        scene.remove(t.mesh);
        const m = t.mesh.material as THREE.ShaderMaterial;
        (m.uniforms['map']!.value as THREE.Texture).dispose();
        m.dispose();
        tileMats.delete(m);
      }
      tiles.delete(key);
    }
  };

  // ── glyphs ──
  const glyphs = (kind: 0 | 1, maxT: number) => {
    const geo = new THREE.BufferGeometry();
    const mat = new THREE.ShaderMaterial({
      uniforms: { t: { value: 0 }, px: { value: 6 }, maxT: { value: maxT }, kind: { value: kind }, alpha: { value: 0 }, mask: { value: [1, 1, 1, 1, 1] } },
      vertexShader: GLYPH_VS,
      fragmentShader: GLYPH_FS,
      transparent: true,
      depthTest: false,
      depthWrite: false,
    });
    const pts = new THREE.Points(geo, mat);
    pts.frustumCulled = false;
    pts.renderOrder = 100 + kind;
    scene.add(pts);
    return { geo, mat, pts, at: 0, maxT, data: emptyLayer(), mask: [true, true, true, true, true] };
  };
  const planes = glyphs(0, 25 * 60);
  const ships = glyphs(1, 20 * 60);
  const fill = (g: ReturnType<typeof glyphs>, flat: number[], stride: number, names: string[], read: (i: number) => { lon: number; lat: number; hdg: number; v: number; code: number; age: number; speed: number; alt?: number }) => {
    const n = Math.floor(flat.length / stride);
    const d: LayerData = { p0: new Float32Array(n * 2), vel: new Float32Array(n * 2), code: new Float32Array(n), age: new Float32Array(n), speed: new Float32Array(n), course: new Float32Array(n), alt: g === planes ? new Float32Array(n) : null, names, n };
    const info = new Float32Array(n * 3);
    for (let i = 0; i < n; i += 1) {
      const r = read(i * stride);
      const k = Math.cos((r.lat * Math.PI) / 180) * C || 1;
      const h = (r.hdg * Math.PI) / 180;
      d.p0.set([mx(r.lon), my(r.lat)], i * 2);
      d.vel.set([(r.v * Math.sin(h)) / k, (-r.v * Math.cos(h)) / k], i * 2);
      d.code[i] = r.code;
      d.age[i] = r.age;
      d.speed[i] = r.speed;
      d.course[i] = r.hdg;
      if (d.alt && r.alt !== undefined) d.alt[i] = r.alt;
      info.set([h, r.code, r.age], i * 3);
    }
    g.data = d;
    g.geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
    g.geo.setAttribute('p0', new THREE.BufferAttribute(d.p0, 2));
    g.geo.setAttribute('vel', new THREE.BufferAttribute(d.vel, 2));
    g.geo.setAttribute('info', new THREE.BufferAttribute(info, 3));
    // the glyphs move in the shader: the sphere holds the whole world, so nothing is ever culled or left unsorted
    g.geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0.5, -0.5, 0), 2);
  };
  /** where item i of the layer is now, in world units */
  const posOf = (g: ReturnType<typeof glyphs>, i: number, out: { x: number; y: number }) => {
    const t = g.at ? (Date.now() - g.at) / 1000 : 0;
    const a = Math.min(g.data.age[i]! + t, g.maxT);
    out.x = g.data.p0[i * 2]! + g.data.vel[i * 2]! * a;
    out.y = g.data.p0[i * 2 + 1]! + g.data.vel[i * 2 + 1]! * a;
    return out;
  };
  const itemOf = (layer: Layer, i: number): MapItem => {
    const g = layer === 'ships' ? ships : planes;
    const p = posOf(g, i, { x: 0, y: 0 });
    const t = g.at ? (Date.now() - g.at) / 1000 : 0;
    return {
      layer,
      i,
      name: g.data.names[i] || (layer === 'planes' ? 'без позывного' : 'без названия'),
      lon: unX(p.x),
      lat: unY(p.y),
      kind: g.data.code[i]!,
      speed: g.data.speed[i]!,
      course: g.data.course[i]!,
      age: Math.round(g.data.age[i]! + t),
      ...(g.data.alt ? { alt: g.data.alt[i]! } : {}),
    };
  };
  const activeLayer = (): ReturnType<typeof glyphs> | null => (mode === 'ships' ? ships : mode === 'sky' ? planes : null);

  // ── chokepoints ──
  const markGeo = new THREE.BufferGeometry();
  const markMat = new THREE.ShaderMaterial({ uniforms: { time: { value: 0 }, dpr: { value: dpr }, alpha: { value: 0 } }, vertexShader: MARK_VS, fragmentShader: MARK_FS, transparent: true, depthTest: false, depthWrite: false });
  const markPts = new THREE.Points(markGeo, markMat);
  markPts.frustumCulled = false;
  markGeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0.5, -0.5, 0), 2);
  markPts.renderOrder = 200;
  scene.add(markPts);
  let marks: MapMark[] = [];
  let pick: ((id: string) => void) | null = null;
  let hover: ((it: MapItem | null, x: number, y: number) => void) | null = null;
  let select: ((it: MapItem | null) => void) | null = null;
  let labels: { el: HTMLElement; x: number; y: number }[] = [];
  let ring: HTMLElement | null = null;
  let followed: { layer: Layer; i: number; name: string } | null = null;

  // ── the eye: wheel to the cursor, drag, a flight ──
  const toWorld = (sx: number, sy: number) => ({ x: view.cx + (sx - W / 2) / ppu(), y: view.cy + (sy - H / 2) / ppu() });
  const toScreen = (x: number, y: number) => ({ sx: (x - view.cx) * ppu() + W / 2, sy: (y - view.cy) * ppu() + H / 2 });
  let anchor: { sx: number; sy: number; x: number; y: number } | null = null;
  const onWheel = (e: WheelEvent) => {
    e.preventDefault();
    flight = null;
    const r = canvas.getBoundingClientRect();
    const sx = e.clientX - r.left,
      sy = e.clientY - r.top;
    anchor = { sx, sy, ...toWorld(sx, sy) };
    aim.z = Math.max(1.4, Math.min(14.5, aim.z - e.deltaY * 0.0022));
  };
  let drag: { x: number; y: number; moved: number } | null = null;
  let glide = { x: 0, y: 0 };
  let pointer: { sx: number; sy: number } | null = null;
  /** the nearest shown glyph of the active layer within reach of a screen point */
  const nearest = (sx: number, sy: number, reach: number): MapItem | null => {
    const g = activeLayer();
    if (!g || !g.data.n) return null;
    const p = { x: 0, y: 0 };
    let best = -1,
      bd = reach * reach;
    for (let i = 0; i < g.data.n; i++) {
      if (!g.mask[g.data.code[i]!]) continue;
      posOf(g, i, p);
      const dx = (p.x - view.cx) * ppu() + W / 2 - sx,
        dy = (p.y - view.cy) * ppu() + H / 2 - sy;
      const d = dx * dx + dy * dy;
      if (d < bd) {
        bd = d;
        best = i;
      }
    }
    return best < 0 ? null : itemOf(g === ships ? 'ships' : 'planes', best);
  };
  const onDown = (e: PointerEvent) => {
    drag = { x: e.clientX, y: e.clientY, moved: 0 };
    flight = null;
    glide = { x: 0, y: 0 };
    canvas.setPointerCapture(e.pointerId);
  };
  const onMove = (e: PointerEvent) => {
    const r = canvas.getBoundingClientRect();
    pointer = { sx: e.clientX - r.left, sy: e.clientY - r.top };
    if (!drag) return;
    const dx = e.clientX - drag.x,
      dy = e.clientY - drag.y;
    drag.x = e.clientX;
    drag.y = e.clientY;
    drag.moved += Math.abs(dx) + Math.abs(dy);
    view.cx -= dx / ppu();
    view.cy -= dy / ppu();
    aim.cx = view.cx;
    aim.cy = view.cy;
    glide = { x: dx, y: dy };
    anchor = null;
  };
  const onLeave = () => {
    pointer = null;
    hover?.(null, 0, 0);
  };
  const onUp = (e: PointerEvent) => {
    if (drag && drag.moved < 4) {
      const r = canvas.getBoundingClientRect();
      const sx = e.clientX - r.left,
        sy = e.clientY - r.top;
      // a click: a vessel or an aircraft first, then a chokepoint
      const it = nearest(sx, sy, 12);
      if (it) {
        followed = { layer: it.layer, i: it.i, name: it.name };
        select?.(it);
      } else {
        let best: { id: string; d: number } | null = null;
        for (const m of marks) {
          const s = toScreen(mx(m.lon), my(m.lat));
          const d = Math.hypot(s.sx - sx, s.sy - sy);
          if (d < 22 && (!best || d < best.d)) best = { id: m.id, d };
        }
        if (best && mode === 'ships') pick?.(best.id);
      }
    }
    drag = null;
  };
  canvas.addEventListener('wheel', onWheel, { passive: false });
  canvas.addEventListener('pointerdown', onDown);
  canvas.addEventListener('pointermove', onMove);
  canvas.addEventListener('pointerup', onUp);
  canvas.addEventListener('pointercancel', onUp);
  canvas.addEventListener('pointerleave', onLeave);

  let raf = 0,
    last = performance.now(),
    lastHover = 0;
  const frame = (now: number) => {
    raf = requestAnimationFrame(frame);
    if (document.hidden) return;
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    if (flight) {
      const f = Math.min(1, (now - flight.t0) / flight.dur);
      const e = f < 0.5 ? 4 * f * f * f : 1 - (-2 * f + 2) ** 3 / 2;
      view.cx = flight.from.cx + (flight.to.cx - flight.from.cx) * e;
      view.cy = flight.from.cy + (flight.to.cy - flight.from.cy) * e;
      view.z = flight.from.z + (flight.to.z - flight.from.z) * e - flight.bump * Math.sin(Math.PI * e);
      if (f >= 1) {
        flight = null;
        Object.assign(aim, view);
      }
    } else {
      if (!drag && Math.abs(glide.x) + Math.abs(glide.y) > 0.05) {
        view.cx -= glide.x / ppu();
        view.cy -= glide.y / ppu();
        glide.x *= 0.9;
        glide.y *= 0.9;
      }
      const k = 1 - Math.exp(-dt * 10);
      view.z += (aim.z - view.z) * k;
      if (anchor) {
        view.cx = anchor.x - (anchor.sx - W / 2) / ppu();
        view.cy = anchor.y - (anchor.sy - H / 2) / ppu();
        if (Math.abs(aim.z - view.z) < 0.002) anchor = null;
      }
      aim.cx = view.cx;
      aim.cy = view.cy;
    }
    clampView(view);
    const halfW = W / 2 / ppu(),
      halfH = H / 2 / ppu();
    cam.left = view.cx - halfW;
    cam.right = view.cx + halfW;
    cam.top = -view.cy + halfH;
    cam.bottom = -view.cy - halfH;
    cam.updateProjectionMatrix();

    // the picture: day under, night over it, crossfading
    nightMix += (nightAim - nightMix) * (1 - Math.exp(-dt * 5));
    const show = new Set<THREE.Mesh>();
    if (nightMix < 0.999) want('day', show, 1);
    if (nightMix > 0.001) want('night', show, nightMix);
    pump();
    for (const t of tiles.values()) if (t.mesh) t.mesh.visible = show.has(t.mesh);
    prune();

    const glyphPx = Math.max(6, Math.min(18, 4.5 + (view.z - 1.5) * 1.9)) * dpr;
    planes.mat.uniforms['t']!.value = planes.at ? (Date.now() - planes.at) / 1000 : 0;
    planes.mat.uniforms['px']!.value = glyphPx;
    ships.mat.uniforms['t']!.value = ships.at ? (Date.now() - ships.at) / 1000 : 0;
    ships.mat.uniforms['px']!.value = glyphPx * 0.9;
    // a layer fades in or out when the mode changes (never a jump)
    const target = (on: boolean, o: THREE.Points) => {
      const u = (o.material as THREE.ShaderMaterial).uniforms['alpha']!;
      u.value += ((on ? 1 : 0) - (u.value as number)) * (1 - Math.exp(-dt * 6));
      o.visible = (u.value as number) > 0.01;
    };
    target(mode === 'sky', planes.pts);
    target(mode === 'ships', ships.pts);
    target(mode === 'ships', markPts);
    markMat.uniforms['time']!.value = now / 1000;
    renderer.render(scene, cam);

    for (const l of labels) {
      const s = toScreen(l.x, l.y);
      const on = s.sx > -40 && s.sx < W + 40 && s.sy > -20 && s.sy < H + 20;
      l.el.style.transform = `translate(${s.sx.toFixed(1)}px, ${s.sy.toFixed(1)}px)`;
      l.el.style.opacity = on ? '' : '0';
    }
    // the ring stays on the followed one (its index may move when new data come: found again by name)
    if (ring) {
      const g = followed ? (followed.layer === 'ships' ? ships : planes) : null;
      if (g && followed && g.data.names[followed.i] !== followed.name) {
        const j = g.data.names.indexOf(followed.name);
        followed = j >= 0 ? { ...followed, i: j } : null;
      }
      if (g && followed && g === activeLayer()) {
        const p = posOf(g, followed.i, { x: 0, y: 0 });
        const s = toScreen(p.x, p.y);
        ring.style.transform = `translate(${s.sx.toFixed(1)}px, ${s.sy.toFixed(1)}px)`;
        ring.style.opacity = '1';
      } else ring.style.opacity = '0';
    }
    // hovering: at most every 60 ms, never while dragging
    if (hover && pointer && !drag && now - lastHover > 60) {
      lastHover = now;
      hover(nearest(pointer.sx, pointer.sy, 10), pointer.sx, pointer.sy);
    }
  };
  raf = requestAnimationFrame(frame);

  return {
    resize(w, h) {
      W = Math.max(10, w);
      H = Math.max(10, h);
      renderer.setSize(W, H, false);
      clampView(view);
    },
    setMode(m) {
      mode = m;
      nightAim = m === 'night' ? 1 : 0;
    },
    setShips(flat, fetchedAt, names) {
      fill(ships, flat, 6, names, (i) => ({ lon: flat[i]!, lat: flat[i + 1]!, v: flat[i + 2]! * 0.5144, speed: flat[i + 2]!, hdg: flat[i + 3]!, code: flat[i + 4]!, age: flat[i + 5]! }));
      ships.at = fetchedAt;
    },
    setPlanes(flat, at, calls) {
      fill(planes, flat, 6, calls, (i) => ({ lon: flat[i]!, lat: flat[i + 1]!, hdg: flat[i + 2]!, v: flat[i + 3]!, speed: flat[i + 3]!, alt: flat[i + 4]!, code: flat[i + 5]!, age: 0 }));
      planes.at = at;
    },
    setMarks(list, selected) {
      marks = list;
      const p0 = new Float32Array(list.length * 2),
        info = new Float32Array(list.length * 3);
      list.forEach((m, i) => {
        p0.set([mx(m.lon), my(m.lat)], i * 2);
        info.set([m.tone, m.size, m.id === selected ? 1 : 0], i * 3);
      });
      markGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(list.length * 3), 3));
      markGeo.setAttribute('p0', new THREE.BufferAttribute(p0, 2));
      markGeo.setAttribute('info', new THREE.BufferAttribute(info, 3));
    },
    setMask(layer, mask) {
      const g = layer === 'ships' ? ships : planes;
      g.mask = mask;
      g.mat.uniforms['mask']!.value = [0, 1, 2, 3, 4].map((k) => (mask[k] === false ? 0 : 1));
    },
    flyTo(lon, lat, zoom) {
      const to = { cx: mx(lon), cy: my(lat), z: zoom };
      clampView(to);
      const dist = (Math.hypot(to.cx - view.cx, to.cy - view.cy) * 256 * 2 ** Math.min(view.z, to.z)) / Math.max(W, H);
      flight = { from: { ...view }, to, t0: performance.now(), dur: 1500 + Math.min(900, dist * 300), bump: Math.min(2.5, Math.max(0, Math.log2(1 + dist) * 1.1)) };
      anchor = null;
      glide = { x: 0, y: 0 };
    },
    zoomBy(d) {
      flight = null;
      anchor = { sx: W / 2, sy: H / 2, x: view.cx, y: view.cy };
      aim.z = Math.max(1.4, Math.min(14.5, aim.z + d));
    },
    setLabels(items) {
      labels = items.map((it) => ({ el: it.el, x: mx(it.lon), y: my(it.lat) }));
    },
    setRing(el) {
      ring = el;
    },
    follow(it) {
      followed = it ? { layer: it.layer, i: it.i, name: it.name } : null;
    },
    onPick(fn) {
      pick = fn;
    },
    onHover(fn) {
      hover = fn;
    },
    onSelect(fn) {
      select = fn;
    },
    inView() {
      const g = activeLayer();
      const counts = [0, 0, 0, 0, 0];
      const items: MapItem[] = [];
      let total = 0;
      if (g) {
        const halfW = W / 2 / ppu(),
          halfH = H / 2 / ppu();
        const p = { x: 0, y: 0 };
        const inside: number[] = [];
        for (let i = 0; i < g.data.n; i++) {
          posOf(g, i, p);
          if (Math.abs(p.x - view.cx) > halfW || Math.abs(p.y - view.cy) > halfH) continue;
          const c = g.data.code[i]!;
          counts[c] = (counts[c] ?? 0) + 1;
          total++;
          if (g.mask[c]) inside.push(i);
        }
        inside.sort((a, b) => g.data.speed[b]! - g.data.speed[a]!);
        for (const i of inside.slice(0, 60)) items.push(itemOf(g === ships ? 'ships' : 'planes', i));
      }
      return { zoom: Math.round(view.z * 10) / 10, counts, total, items };
    },
    find(layer, text) {
      const g = layer === 'ships' ? ships : planes;
      const q = text.trim().toUpperCase();
      if (!q) return [];
      const out: MapItem[] = [];
      for (let i = 0; i < g.data.n && out.length < 12; i++) if ((g.data.names[i] ?? '').toUpperCase().includes(q)) out.push(itemOf(layer, i));
      return out;
    },
    dispose() {
      cancelAnimationFrame(raf);
      canvas.removeEventListener('wheel', onWheel);
      canvas.removeEventListener('pointerdown', onDown);
      canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointerup', onUp);
      canvas.removeEventListener('pointercancel', onUp);
      canvas.removeEventListener('pointerleave', onLeave);
      for (const t of tiles.values()) if (t.mesh) ((t.mesh.material as THREE.ShaderMaterial).uniforms['map']!.value as THREE.Texture).dispose();
      for (const m of tileMats) m.dispose();
      tileGeo.dispose();
      for (const g of [planes, ships]) {
        g.geo.dispose();
        g.mat.dispose();
      }
      markGeo.dispose();
      markMat.dispose();
      renderer.dispose();
    },
  };
}
