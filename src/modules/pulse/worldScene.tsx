import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import dayUrl from '@renderer/assets/earth/earth-daymap-4k.webp';
import nightUrl from '@renderer/assets/earth/earth-nightmap-4k.webp';
import type { WorldBoard } from './world';

/**
 * The world map of «Мир» (30.11, from the fund screen Lelouch liked: a tilted map of dotted continents floating in the
 * void, satellites above it beaming down to where their data comes from). Ours, in Void Chrome: silver dots for the
 * land (read from the Earth texture of the title screen: no new files), golden city lights on the night side (the real
 * terminator, from the clock), the sea chokepoints as pings — red where traffic fell, blue where it rose — aircraft
 * as faint motes, and above it our collectors as chrome rings, each with its beams and the data running down them.
 */

export interface SatLabel {
  id: string;
  x: number;
  y: number;
  visible: boolean;
}

export interface WorldScene {
  setData(b: WorldBoard): void;
  /** every airborne aircraft of the last snapshot (flat: lon, lat, heading, m/s, altitude, private) */
  setPlanes(flat: number[], at: number): void;
  resize(w: number, h: number): void;
  pointer(x: number, y: number): void;
  /** the satellites' places on the screen, for the HTML labels */
  labels(): SatLabel[];
  dispose(): void;
}

const LAT_MIN = -58;
const LAT_MAX = 78;
const K = 0.1; // world units per degree
const at = (lon: number, lat: number, y = 0): THREE.Vector3 => new THREE.Vector3(lon * K, y, -(lat - (LAT_MIN + LAT_MAX) / 2) * K);

const loadImage = (url: string): Promise<HTMLImageElement> =>
  new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => res(img);
    img.onerror = () => rej(new Error(`image ${url}`));
    img.src = url;
  });

/** The land as dots: every STEP degrees, the day map says land or sea, the night map how bright its lights are. */
async function landDots(step: number): Promise<{ pos: Float32Array; light: Float32Array; lonlat: Float32Array }> {
  const cols = Math.round(360 / step);
  const rows = Math.round(180 / step);
  const read = async (url: string) => {
    const img = await loadImage(url);
    const c = document.createElement('canvas');
    c.width = cols;
    c.height = rows;
    const g = c.getContext('2d', { willReadFrequently: true })!;
    g.drawImage(img, 0, 0, cols, rows);
    return g.getImageData(0, 0, cols, rows).data;
  };
  const [day, night] = await Promise.all([read(dayUrl), read(nightUrl)]);
  const pos: number[] = [];
  const light: number[] = [];
  const lonlat: number[] = [];
  for (let j = 0; j < rows; j++) {
    const lat = 90 - (j + 0.5) * step;
    if (lat < LAT_MIN || lat > LAT_MAX) continue;
    for (let i = 0; i < cols; i++) {
      const k = (j * cols + i) * 4;
      const r = day[k]!, g = day[k + 1]!, b = day[k + 2]!;
      // the sea is blue and dark; ice, desert, forest and tundra are not
      const sea = (b > r * 1.18 && b >= g * 0.92) || r + g + b < 40;
      if (sea) continue;
      const lon = -180 + (i + 0.5) * step;
      const p = at(lon, lat);
      pos.push(p.x, 0, p.z);
      const n = (night[k]! + night[k + 1]! + night[k + 2]!) / 765;
      // a cell is an average: a city is a small bright part of it, so the scale is steep
      light.push(Math.min(1, Math.max(0, (n - 0.035) * 4.5)));
      lonlat.push(lon, lat);
    }
  }
  return { pos: new Float32Array(pos), light: new Float32Array(light), lonlat: new Float32Array(lonlat) };
}

/** where the sun stands overhead now: its latitude (declination) and longitude */
function subsolar(ms: number): { decl: number; lon: number } {
  const d = new Date(ms);
  const start = Date.UTC(d.getUTCFullYear(), 0, 0);
  const doy = (ms - start) / 86_400_000;
  const decl = -23.44 * Math.cos(((2 * Math.PI) / 365) * (doy + 10));
  const hours = d.getUTCHours() + d.getUTCMinutes() / 60;
  return { decl, lon: (12 - hours) * 15 };
}

const LAND_VS = `
  attribute float light;
  attribute vec2 lonlat;
  uniform vec2 sun;        // declination, longitude (degrees)
  uniform float time, scale;
  varying vec3 vColor;
  varying float vA;
  void main() {
    float d2r = 0.0174533;
    float cz = sin(lonlat.y * d2r) * sin(sun.x * d2r) + cos(lonlat.y * d2r) * cos(sun.x * d2r) * cos((lonlat.x - sun.y) * d2r);
    float dayF = smoothstep(-0.12, 0.12, cz);
    vec3 silver = vec3(0.62, 0.65, 0.74);
    vec3 gold = vec3(1.0, 0.76, 0.42);
    float lights = light * (1.0 - dayF);
    vColor = mix(silver * (0.3 + 0.3 * dayF), gold * (0.95 + 0.8 * light), clamp(lights * 1.8, 0.0, 1.0));
    vA = 0.72 + 0.28 * max(dayF, lights);
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_PointSize = max(1.2, (0.042 + 0.04 * lights + 0.006 * dayF) * scale / -mv.z);
    gl_Position = projectionMatrix * mv;
  }`;
const DOT_FS = `
  varying vec3 vColor;
  varying float vA;
  void main() {
    vec2 q = gl_PointCoord - 0.5;
    float d = length(q);
    float a = (smoothstep(0.5, 0.16, d) + exp(-d * d * 14.0) * 0.18) * vA;
    gl_FragColor = vec4(vColor * a, a);
  }`;

const PING_VS = `
  attribute vec3 color;
  attribute float size;
  attribute float phase;
  uniform float time, scale;
  varying vec3 vColor;
  varying float vT;
  void main() {
    vColor = color;
    vT = fract(time * 0.35 + phase);
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_PointSize = size * scale / -mv.z;
    gl_Position = projectionMatrix * mv;
  }`;
const PING_FS = `
  varying vec3 vColor;
  varying float vT;
  void main() {
    float d = length(gl_PointCoord - 0.5) * 2.0;
    float core = smoothstep(0.22, 0.0, d);
    float ring = smoothstep(0.08, 0.0, abs(d - vT)) * (1.0 - vT);
    float halo = exp(-d * d * 7.0) * 0.35;
    float a = clamp(core + ring * 0.9 + halo, 0.0, 1.0);
    gl_FragColor = vec4(vColor * a, a);
  }`;

const AIR_VS = `
  attribute vec2 ll;       // lon, lat at the snapshot
  attribute vec2 dll;      // degrees a second (lon, lat)
  attribute float priv;
  uniform float t, scale, k, latMid;
  varying float vPriv;
  void main() {
    vec2 p = ll + dll * min(t, 1500.0);
    vec4 mv = modelViewMatrix * vec4(p.x * k, 0.2, -(p.y - latMid) * k, 1.0);
    gl_PointSize = max(1.0, (0.036 + 0.026 * priv) * scale / -mv.z);
    vPriv = priv;
    gl_Position = projectionMatrix * mv;
  }`;
const AIR_FS = `
  varying float vPriv;
  void main() {
    float d = length(gl_PointCoord - 0.5);
    float a = smoothstep(0.5, 0.1, d) * (0.32 + 0.4 * vPriv);
    vec3 c = mix(vec3(0.62, 0.76, 1.0), vec3(1.0, 0.86, 0.6), vPriv);
    gl_FragColor = vec4(c * a, a);
  }`;

const UP = new THREE.Color('#5f8fc2');
const DOWN = new THREE.Color('#c2585f');
const SILVER = new THREE.Color('#e8ecf1');

interface Sat {
  id: string;
  group: THREE.Group;
  home: THREE.Vector3;
  targets: THREE.Vector3[];
}

export function createWorldScene(canvas: HTMLCanvasElement): WorldScene {
  // 30.11 night (Lelouch: «обзор всё ещё не достаточно качественный»): its own deep space behind it and a glow over
  // the bright parts (bloom), as on the fund's screen — the lights, the satellites, the beams and the spots shine
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(1.5, window.devicePixelRatio || 1));
  renderer.setClearColor(0x020308, 1);
  // the shaders here are written for the screen as is: no colour conversion on the way out
  renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
  const scene = new THREE.Scene();
  {
    // the deep space: a faint violet-blue haze, darker towards the edges, with slow clouds in it
    const sky = new THREE.Mesh(
      new THREE.SphereGeometry(180, 48, 24),
      new THREE.ShaderMaterial({
        side: THREE.BackSide,
        depthWrite: false,
        vertexShader: `varying vec3 vP; void main() { vP = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
        fragmentShader: `
          varying vec3 vP;
          float h(vec3 p) { return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453); }
          float n3(vec3 p) { vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
            return mix(mix(mix(h(i), h(i + vec3(1,0,0)), f.x), mix(h(i + vec3(0,1,0)), h(i + vec3(1,1,0)), f.x), f.y),
                       mix(mix(h(i + vec3(0,0,1)), h(i + vec3(1,0,1)), f.x), mix(h(i + vec3(0,1,1)), h(i + vec3(1,1,1)), f.x), f.y), f.z); }
          float fbm(vec3 p) { float a = 0.5, s = 0.0; for (int i = 0; i < 5; i++) { s += a * n3(p); p *= 2.03; a *= 0.5; } return s; }
          void main() {
            float c = fbm(vP * 2.4 + 3.1);
            float d = fbm(vP * 5.0 + 9.7);
            vec3 base = vec3(0.008, 0.01, 0.022);
            vec3 neb = mix(vec3(0.05, 0.035, 0.12), vec3(0.03, 0.06, 0.12), d) * pow(smoothstep(0.45, 0.95, c), 1.6) * 0.9;
            gl_FragColor = vec4(base + neb, 1.0);
          }`,
      }),
    );
    sky.renderOrder = -10;
    scene.add(sky);
  }
  const camera = new THREE.PerspectiveCamera(34, 2, 0.1, 400);
  const look = new THREE.Vector3(0, 1.6, -0.6);
  let ptr = { x: 0, y: 0 };
  let scale = 600;

  const additive = (vs: string, fs: string, uniforms: Record<string, THREE.IUniform>) =>
    new THREE.ShaderMaterial({ vertexShader: vs, fragmentShader: fs, uniforms, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });

  // the void: stars all round
  {
    const n = 1400;
    const p = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const u = Math.random() * 2 - 1;
      const a = Math.random() * Math.PI * 2;
      const r = 90 + Math.random() * 60;
      p.set([Math.sqrt(1 - u * u) * Math.cos(a) * r, u * r * 0.7, Math.sqrt(1 - u * u) * Math.sin(a) * r], i * 3);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(p, 3));
    scene.add(new THREE.Points(g, new THREE.PointsMaterial({ color: 0x9aa3b5, size: 0.35, sizeAttenuation: true, transparent: true, opacity: 0.55, depthWrite: false })));
  }

  // the land
  const landU = { sun: { value: new THREE.Vector2() }, time: { value: 0 }, scale: { value: scale } };
  const landMat = additive(LAND_VS, DOT_FS, landU);
  let land: THREE.Points | null = null;
  let disposed = false;
  void landDots(0.8).then((d) => {
    if (disposed) return;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(d.pos, 3));
    g.setAttribute('light', new THREE.BufferAttribute(d.light, 1));
    g.setAttribute('lonlat', new THREE.BufferAttribute(d.lonlat, 2));
    land = new THREE.Points(g, landMat);
    scene.add(land);
  });

  // a faint grid of meridians and parallels under it, so the map has a floor
  {
    const pts: number[] = [];
    for (let lon = -180; lon <= 180; lon += 30) pts.push(...at(lon, LAT_MIN, -0.02).toArray(), ...at(lon, LAT_MAX, -0.02).toArray());
    for (let lat = -45; lat <= 75; lat += 30) pts.push(...at(-180, lat, -0.02).toArray(), ...at(180, lat, -0.02).toArray());
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    scene.add(new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0x3a3f4a, transparent: true, opacity: 0.35, depthWrite: false })));
  }

  // pings (chokepoints, sky regions) and aircraft: rebuilt with the data
  const pingU = { time: { value: 0 }, scale: { value: scale } };
  const pingMat = additive(PING_VS, PING_FS, pingU);
  let pings: THREE.Points | null = null;
  let planes: THREE.Points | null = null;
  const planeMat = new THREE.PointsMaterial({ color: 0xbfd3ff, size: 0.07, sizeAttenuation: true, transparent: true, opacity: 0.7, depthWrite: false, blending: THREE.AdditiveBlending });

  // the satellites: our collectors, chrome rings with a bright core
  const chrome = new THREE.MeshBasicMaterial({ color: 0xd9dee8, transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false });
  const coreMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
  const bodyMat = new THREE.MeshBasicMaterial({ color: 0xc9d0dc });
  const wingMat = new THREE.MeshBasicMaterial({ color: 0x2a2450 });
  const glowMat = new THREE.PointsMaterial({ color: 0xdfe6ff, size: 0.9, sizeAttenuation: true, transparent: true, opacity: 0.55, depthWrite: false, blending: THREE.AdditiveBlending, map: (() => {
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const x = c.getContext('2d')!;
    const gr = x.createRadialGradient(32, 32, 0, 32, 32, 32);
    gr.addColorStop(0, 'rgba(255,255,255,1)');
    gr.addColorStop(0.25, 'rgba(200,210,255,0.45)');
    gr.addColorStop(1, 'rgba(0,0,0,0)');
    x.fillStyle = gr;
    x.fillRect(0, 0, 64, 64);
    return new THREE.CanvasTexture(c);
  })() });
  const sats: Sat[] = [];
  const satDefs: { id: string; lon: number; lat: number; h: number }[] = [
    { id: 'ships', lon: 62, lat: 8, h: 4.2 },
    { id: 'sky', lon: -38, lat: 40, h: 4.4 },
    { id: 'bets', lon: -88, lat: 28, h: 3.8 },
    { id: 'attention', lon: 22, lat: 50, h: 4.0 },
    { id: 'memes', lon: -120, lat: 5, h: 3.6 },
  ];
  for (const d of satDefs) {
    const g = new THREE.Group();
    const home = at(d.lon, d.lat, d.h);
    g.position.copy(home);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.62, 0.008, 6, 72), chrome);
    ring.rotation.x = Math.PI / 2.3;
    // the craft itself: a chrome body, two dark-violet solar wings with silver edges, a dish, a bright core
    const craft = new THREE.Group();
    const body = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.16, 0.16), bodyMat);
    const wingL = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.012, 0.17), wingMat);
    wingL.position.x = -0.36;
    const wingR = wingL.clone();
    wingR.position.x = 0.36;
    const edgeL = new THREE.Mesh(new THREE.BoxGeometry(0.47, 0.016, 0.012), chrome);
    edgeL.position.set(-0.36, 0, 0.09);
    const edgeR = edgeL.clone();
    edgeR.position.x = 0.36;
    const dish = new THREE.Mesh(new THREE.ConeGeometry(0.08, 0.06, 18, 1, true), chrome);
    dish.position.y = -0.12;
    dish.rotation.x = Math.PI;
    const core = new THREE.Mesh(new THREE.SphereGeometry(0.045, 14, 10), coreMat);
    core.position.y = -0.16;
    craft.add(body, wingL, wingR, edgeL, edgeR, dish, core);
    const glow = new THREE.Points(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute([0, -0.16, 0], 3)), glowMat);
    g.add(ring, craft, glow);
    scene.add(g);
    sats.push({ id: d.id, group: g, home, targets: [] });
  }
  // the beams and the data running down them
  let beams: THREE.LineSegments | null = null;
  let spots: THREE.Points | null = null;
  const beamMat = new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.4, blending: THREE.AdditiveBlending, depthWrite: false });
  const flowN = 6;
  let flow: THREE.Points | null = null;
  const flowMat = new THREE.PointsMaterial({ color: 0xe8ecf1, size: 0.07, sizeAttenuation: true, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false });

  const drop = (o: THREE.Object3D | null) => {
    if (!o) return;
    scene.remove(o);
    (o as THREE.Points).geometry?.dispose();
  };

  function setData(b: WorldBoard): void {
    // pings: chokepoints by their traffic change, sky regions as blue-white
    const pos: number[] = [];
    const col: number[] = [];
    const size: number[] = [];
    const phase: number[] = [];
    const shipTargets: { p: THREE.Vector3; w: number }[] = [];
    for (const s of b.ships) {
      if (s.n === null) continue;
      const p = at(s.lon, s.lat, 0.05);
      const c = s.pct === null ? SILVER.clone().multiplyScalar(0.6) : s.pct < 0 ? DOWN.clone().lerp(SILVER, Math.max(0, 1 - Math.abs(s.pct) / 40)) : UP.clone().lerp(SILVER, Math.max(0, 1 - s.pct / 40));
      pos.push(p.x, p.y, p.z);
      col.push(c.r, c.g, c.b);
      size.push(0.45 + Math.min(0.9, Math.sqrt(s.n) / 14));
      phase.push(Math.random());
      shipTargets.push({ p, w: Math.abs(s.pct ?? 0) });
    }
    const skyTargets = b.sky.regions.map((r) => at(r.lon, r.lat, 0.05));
    drop(pings);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    g.setAttribute('size', new THREE.Float32BufferAttribute(size, 1));
    g.setAttribute('phase', new THREE.Float32BufferAttribute(phase, 1));
    pings = new THREE.Points(g, pingMat);
    scene.add(pings);

    drop(planes);
    if (b.sky.dots.length && !air) {
      const pg = new THREE.BufferGeometry();
      pg.setAttribute('position', new THREE.Float32BufferAttribute(b.sky.dots.flatMap(([lon, lat]) => (lat < LAT_MIN || lat > LAT_MAX ? [] : at(lon, lat, 0.18).toArray())), 3));
      planes = new THREE.Points(pg, planeMat);
      scene.add(planes);
    }

    // what each satellite looks at
    const strongest = shipTargets.sort((x, y) => y.w - x.w).slice(0, 6).map((x) => x.p);
    const target = (lon: number, lat: number) => at(lon, lat, 0.05);
    for (const s of sats) {
      s.targets =
        s.id === 'ships'
          ? strongest
          : s.id === 'sky'
            ? skyTargets
            : s.id === 'bets'
              ? [target(-74, 40.7), target(-0.1, 51.5)]
              : s.id === 'attention'
                ? [target(-122.4, 37.8), target(2.3, 48.9), target(77.2, 28.6)]
                : [target(-122.4, 37.8), target(-74, 40.7), target(103.8, 1.35)];
    }
    drop(beams);
    const bp: number[] = [];
    const bc: number[] = [];
    for (const s of sats)
      for (const t of s.targets) {
        bp.push(...s.home.toArray(), ...t.toArray());
        bc.push(0.22, 0.23, 0.3, 0.8, 0.82, 0.95);
      }
    const bg = new THREE.BufferGeometry();
    bg.setAttribute('position', new THREE.Float32BufferAttribute(bp, 3));
    bg.setAttribute('color', new THREE.Float32BufferAttribute(bc, 3));
    beams = new THREE.LineSegments(bg, beamMat);
    scene.add(beams);
    drop(spots);
    const sp = sats.flatMap((st) => st.targets.flatMap((tg) => tg.toArray()));
    const sg = new THREE.BufferGeometry();
    sg.setAttribute('position', new THREE.Float32BufferAttribute(sp, 3));
    sg.setAttribute('color', new THREE.Float32BufferAttribute(sp.map((_, i) => [0.9, 0.92, 1.0][i % 3]!), 3));
    sg.setAttribute('size', new THREE.Float32BufferAttribute(sp.filter((_, i) => i % 3 === 0).map(() => 0.9), 1));
    sg.setAttribute('phase', new THREE.Float32BufferAttribute(sp.filter((_, i) => i % 3 === 0).map(() => Math.random()), 1));
    spots = new THREE.Points(sg, pingMat);
    scene.add(spots);
    drop(flow);
    const fg = new THREE.BufferGeometry();
    fg.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array((bp.length / 6) * flowN * 3), 3));
    flow = new THREE.Points(fg, flowMat);
    scene.add(flow);
  }

  // live aircraft
  const airU = { t: { value: 0 }, scale: { value: scale }, k: { value: K }, latMid: { value: (LAT_MIN + LAT_MAX) / 2 } };
  const airMat = additive(AIR_VS, AIR_FS, airU);
  let air: THREE.Points | null = null;
  let airAt = 0;
  function setPlanes(flat: number[], at0: number): void {
    const n = Math.floor(flat.length / 6);
    const ll = new Float32Array(n * 2), dll = new Float32Array(n * 2), pv = new Float32Array(n);
    let m = 0;
    for (let i = 0; i < n; i++) {
      const lon = flat[i * 6]!, lat = flat[i * 6 + 1]!;
      if (lat < LAT_MIN || lat > LAT_MAX) continue;
      const h = (flat[i * 6 + 2]! * Math.PI) / 180, v = flat[i * 6 + 3]!;
      ll.set([lon, lat], m * 2);
      dll.set([(v * Math.sin(h)) / (111_320 * Math.max(0.2, Math.cos((lat * Math.PI) / 180))), (v * Math.cos(h)) / 111_320], m * 2);
      pv[m] = flat[i * 6 + 5]!;
      m += 1;
    }
    drop(planes);
    planes = null;
    drop(air);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(m * 3), 3));
    g.setAttribute('ll', new THREE.BufferAttribute(ll.subarray(0, m * 2), 2));
    g.setAttribute('dll', new THREE.BufferAttribute(dll.subarray(0, m * 2), 2));
    g.setAttribute('priv', new THREE.BufferAttribute(pv.subarray(0, m), 1));
    air = new THREE.Points(g, airMat);
    air.frustumCulled = false;
    scene.add(air);
    airAt = at0;
  }

  // the glow: bright parts lifted, blurred and laid back over the picture
  const composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  const bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.6, 0.5, 0.5);
  composer.addPass(bloom);
  composer.addPass(new OutputPass());

  let raf = 0;
  let last = 0;
  const t0 = performance.now();
  const frame = (now: number) => {
    raf = requestAnimationFrame(frame);
    if (document.hidden || now - last < 1000 / 62) return;
    last = now;
    const t = (now - t0) / 1000;
    const sun = subsolar(Date.now());
    landU.sun.value.set(sun.decl, sun.lon);
    landU.time.value = t;
    pingU.time.value = t;
    airU.t.value = airAt ? (Date.now() - airAt) / 1000 : 0;
    // the eye drifts slowly and leans a little towards the pointer
    camera.position.set(Math.sin(t * 0.045) * 1.8 + ptr.x * 1.4, 15.5 - ptr.y * 1.0, 15.2 + Math.cos(t * 0.04) * 0.6);
    camera.lookAt(look);
    sats.forEach((s, i) => {
      s.group.position.y = s.home.y + Math.sin(t * 0.6 + i * 1.7) * 0.12;
      s.group.children[0]!.rotation.z = t * (0.3 + i * 0.05);
      s.group.children[1]!.rotation.y = Math.sin(t * 0.25 + i) * 0.5 + i;
    });
    if (flow && beams) {
      const bp = beams.geometry.getAttribute('position') as THREE.BufferAttribute;
      const fp = flow.geometry.getAttribute('position') as THREE.BufferAttribute;
      const segs = bp.count / 2;
      for (let k = 0; k < segs; k++) {
        for (let j = 0; j < flowN; j++) {
          const f = (t * 0.22 + j / flowN + k * 0.137) % 1;
          const i0 = k * 2;
          fp.setXYZ(
            k * flowN + j,
            bp.getX(i0) + (bp.getX(i0 + 1) - bp.getX(i0)) * f,
            bp.getY(i0) + (bp.getY(i0 + 1) - bp.getY(i0)) * f,
            bp.getZ(i0) + (bp.getZ(i0 + 1) - bp.getZ(i0)) * f,
          );
        }
      }
      fp.needsUpdate = true;
    }
    composer.render();
  };
  raf = requestAnimationFrame(frame);

  const v = new THREE.Vector3();
  return {
    setData,
    setPlanes,
    resize(w, h) {
      renderer.setSize(w, h, false);
      composer.setSize(w, h);
      camera.aspect = w / Math.max(1, h);
      camera.updateProjectionMatrix();
      // pixels per world unit at distance 1: sizes in the shaders are in world units
      scale = (h * renderer.getPixelRatio()) / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)));
      landU.scale.value = scale;
      pingU.scale.value = scale;
      airU.scale.value = scale;
    },
    pointer(x, y) {
      ptr = { x, y };
    },
    labels() {
      const el = renderer.domElement;
      return sats.map((s) => {
        v.copy(s.group.position).add(new THREE.Vector3(0, 0.8, 0)).project(camera);
        return { id: s.id, x: ((v.x + 1) / 2) * el.clientWidth, y: ((1 - v.y) / 2) * el.clientHeight, visible: v.z < 1 };
      });
    },
    dispose() {
      disposed = true;
      cancelAnimationFrame(raf);
      scene.traverse((o) => {
        const m = o as THREE.Mesh;
        m.geometry?.dispose();
        const mat = m.material as THREE.Material | THREE.Material[] | undefined;
        if (Array.isArray(mat)) mat.forEach((x) => x.dispose());
        else mat?.dispose();
      });
      composer.dispose();
      renderer.dispose();
    },
  };
}
