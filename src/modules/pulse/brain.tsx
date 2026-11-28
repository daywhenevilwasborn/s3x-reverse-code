import * as THREE from 'three';
import type { Stage } from './sources';

/*
 * The Pulse «brain» (28.11, Lelouch: «визуально обыграть сбор данных … более 3д — круто»), after the crawler video he
 * sent: the sources on the left feed their lines into one star — the collector — and from it a fan of lines runs into
 * three slowly turning clouds, one per stage of a coin's life (as Axiom splits them). Every token is a point: its size
 * is its trading, its colour is the checklist's verdict. Each new line of the collector's log sends a spark along its
 * source's line, and a spark from the star to the token it found. Drawn in the REVERSE look: void, chrome, the
 * archetype tints (frame blue for the sources, glitch violet for the unknown, pulse red for red flags).
 */

export interface BrainSource {
  id: string;
  label: string;
  /** ms since it last ran, null when never */
  ageMs: number | null;
  error: boolean;
}

export interface BrainToken {
  id: number;
  stage: Stage;
  symbol: string;
  score: number | null;
  volH1: number | null;
  mcapUsd: number | null;
  chgH1: number | null;
}

export interface BrainEvent {
  id: number;
  source: string;
  tokenId: number | null;
  kind: string;
}

export interface BrainLabel {
  key: string;
  text: string;
  sub?: string;
  x: number;
  y: number;
  kind: 'source' | 'star' | 'cluster';
  hot?: boolean;
  error?: boolean;
}

export interface Brain {
  resize(width: number, height: number, density: number): void;
  setData(sources: BrainSource[], tokens: BrainToken[]): void;
  /** new log lines since the last call: each one sends a spark */
  spark(events: BrainEvent[]): void;
  /** one frame; returns where the labels stand on the screen (css px) */
  render(seconds: number, dt: number, look: { x: number; y: number }): BrainLabel[];
  /** the token under a point of the screen (css px), within a few pixels */
  pick(x: number, y: number): { id: number; symbol: string; score: number | null; mcapUsd: number | null; chgH1: number | null } | null;
  dispose(): void;
}

const STAR = new THREE.Vector3(-1.2, 0, 0);
const CLOUD_AT: Record<Stage, THREE.Vector3> = {
  new: new THREE.Vector3(3.0, 1.75, 0.4),
  final: new THREE.Vector3(4.3, 0.05, -0.6),
  migrated: new THREE.Vector3(3.0, -1.75, 0.3),
};
const CLOUD_PIVOT = new THREE.Vector3(3.5, 0, 0);
const STAGE_LABEL: Record<Stage, string> = { new: 'НОВЫЕ ПАРЫ', final: 'ФИНИШНАЯ ПРЯМАЯ', migrated: 'ВЫШЛИ НА ПУЛ' };

// archetypes (CLAUDE.md palette): frame blue, glitch violet, pulse red, chrome
const FRAME = new THREE.Color(0x5f8fc2);
const GLITCH = new THREE.Color(0x9060cc);
const PULSE = new THREE.Color(0xc2585f);
const CHROME = new THREE.Color(0xe8ecf1);
const AMBER = new THREE.Color(0xc9a46a);
const STAGE_TINT: Record<Stage, THREE.Color> = { new: GLITCH, final: AMBER, migrated: FRAME };

const scoreColor = (s: number | null): THREE.Color => (s === null ? GLITCH.clone().multiplyScalar(0.8) : s >= 70 ? CHROME : s >= 45 ? AMBER : PULSE);

/** a stable pseudo-random number per token, so a point keeps its place in its cloud between updates */
const hash = (n: number, salt: number): number => {
  const x = Math.sin(n * 127.1 + salt * 311.7) * 43758.5453;
  return x - Math.floor(x);
};

function softDot(): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  const r = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  r.addColorStop(0, 'rgba(255,255,255,1)');
  r.addColorStop(0.25, 'rgba(255,255,255,0.85)');
  r.addColorStop(0.6, 'rgba(255,255,255,0.18)');
  r.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = r;
  g.fillRect(0, 0, 64, 64);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

const POINT_VS = /* glsl */ `
  attribute float aSize;
  attribute vec3 aColor;
  varying vec3 vColor;
  uniform float uScale;
  void main() {
    vColor = aColor;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_PointSize = aSize * uScale / -mv.z;
    gl_Position = projectionMatrix * mv;
  }
`;
const POINT_FS = /* glsl */ `
  uniform sampler2D uDot;
  uniform float uAlpha;
  varying vec3 vColor;
  void main() {
    vec4 d = texture2D(uDot, gl_PointCoord);
    gl_FragColor = vec4(vColor * d.rgb, d.a * uAlpha);
  }
`;

/** a quadratic curve a → b bowing through `bend`, as `n` segments appended to `out` (xyz pairs) */
function curve(out: number[], a: THREE.Vector3, b: THREE.Vector3, bend: THREE.Vector3, n: number): void {
  let px = a.x, py = a.y, pz = a.z;
  for (let i = 1; i <= n; i++) {
    const t = i / n, u = 1 - t;
    const x = u * u * a.x + 2 * u * t * bend.x + t * t * b.x;
    const y = u * u * a.y + 2 * u * t * bend.y + t * t * b.y;
    const z = u * u * a.z + 2 * u * t * bend.z + t * t * b.z;
    out.push(px, py, pz, x, y, z);
    px = x;
    py = y;
    pz = z;
  }
}
const along = (a: THREE.Vector3, b: THREE.Vector3, bend: THREE.Vector3, t: number, out: THREE.Vector3): THREE.Vector3 => {
  const u = 1 - t;
  return out.set(u * u * a.x + 2 * u * t * bend.x + t * t * b.x, u * u * a.y + 2 * u * t * bend.y + t * t * b.y, u * u * a.z + 2 * u * t * bend.z + t * t * b.z);
};

const MAX_TOKENS = 360;
const MAX_SPARKS = 160;

export function createBrain(canvas: OffscreenCanvas | HTMLCanvasElement): Brain {
  const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, premultipliedAlpha: true });
  renderer.setClearColor(0x000000, 0);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(36, 2, 0.1, 100);
  camera.position.set(0.9, 0, 11.5);
  const dot = softDot();
  let cssW = 1, cssH = 1, density = 1;

  const pointMat = (alpha: number) =>
    new THREE.ShaderMaterial({
      vertexShader: POINT_VS,
      fragmentShader: POINT_FS,
      uniforms: { uDot: { value: dot }, uScale: { value: 300 }, uAlpha: { value: alpha } },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });

  // ── the star: a hot core, a halo and slow rays ──
  const star = new THREE.Group();
  star.position.copy(STAR);
  const core = new THREE.Sprite(new THREE.SpriteMaterial({ map: dot, color: 0xffffff, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }));
  core.scale.setScalar(0.55);
  const halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: dot, color: 0x9fb6dd, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: 0.45 }));
  halo.scale.setScalar(2.1);
  const rays = new THREE.LineSegments(
    new THREE.BufferGeometry().setAttribute(
      'position',
      new THREE.Float32BufferAttribute(
        Array.from({ length: 12 }, (_, i) => {
          const a = (i / 12) * Math.PI * 2;
          const r = i % 2 ? 0.55 : 1.0;
          return [0, 0, 0, Math.cos(a) * r, Math.sin(a) * r, 0];
        }).flat(),
        3,
      ),
    ),
    new THREE.LineBasicMaterial({ color: 0xdfe7f5, transparent: true, opacity: 0.35, blending: THREE.AdditiveBlending, depthWrite: false }),
  );
  star.add(halo, core, rays);
  scene.add(star);

  // ── the sources: tags on the left, their lines into the star ──
  let sources: BrainSource[] = [];
  const srcAt = (i: number, n: number) => new THREE.Vector3(-6.3, n <= 1 ? 0 : 2.6 - (i / (n - 1)) * 5.2, 0);
  const srcBend = (p: THREE.Vector3) => new THREE.Vector3((p.x + STAR.x) / 2 + 0.4, p.y * 0.35, 0.3);
  const srcLines = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false }));
  scene.add(srcLines);

  // ── the clouds: a group that turns slowly; the points and the fan of lines from the star ──
  const clouds = new THREE.Group();
  clouds.position.copy(CLOUD_PIVOT);
  scene.add(clouds);
  const tokGeo = new THREE.BufferGeometry();
  tokGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(MAX_TOKENS * 3), 3));
  tokGeo.setAttribute('aColor', new THREE.BufferAttribute(new Float32Array(MAX_TOKENS * 3), 3));
  tokGeo.setAttribute('aSize', new THREE.BufferAttribute(new Float32Array(MAX_TOKENS), 1));
  tokGeo.setDrawRange(0, 0);
  const tokPoints = new THREE.Points(tokGeo, pointMat(1));
  tokPoints.frustumCulled = false;
  clouds.add(tokPoints);
  // a faint shell per cloud, so an empty stage still has a place
  const shells = (Object.keys(CLOUD_AT) as Stage[]).map((stage) => {
    const s = new THREE.LineSegments(new THREE.WireframeGeometry(new THREE.IcosahedronGeometry(0.95, 1)), new THREE.LineBasicMaterial({ color: STAGE_TINT[stage], transparent: true, opacity: 0.09, blending: THREE.AdditiveBlending, depthWrite: false }));
    s.position.copy(CLOUD_AT[stage]).sub(CLOUD_PIVOT);
    clouds.add(s);
    return s;
  });
  const fan = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.28, blending: THREE.AdditiveBlending, depthWrite: false }));
  scene.add(fan);

  let tokens: BrainToken[] = [];
  const local: THREE.Vector3[] = []; // each token's place inside the turning group
  const world: THREE.Vector3[] = [];
  const tmp = new THREE.Vector3();

  function placeTokens(): void {
    const pos = tokGeo.getAttribute('position') as THREE.BufferAttribute;
    const col = tokGeo.getAttribute('aColor') as THREE.BufferAttribute;
    const size = tokGeo.getAttribute('aSize') as THREE.BufferAttribute;
    local.length = 0;
    tokens.slice(0, MAX_TOKENS).forEach((t, i) => {
      // a point on a fuzzy ball around its stage: the busier the coin, the nearer the middle
      const u = hash(t.id, 1), v = hash(t.id, 2), w = hash(t.id, 3);
      const theta = u * Math.PI * 2, phi = Math.acos(2 * v - 1);
      const busy = Math.min(1, Math.log10(1 + (t.volH1 ?? 0)) / 6);
      const r = 0.25 + 0.75 * Math.cbrt(w) * (1 - busy * 0.55);
      const p = new THREE.Vector3(Math.sin(phi) * Math.cos(theta) * r, Math.cos(phi) * r * 0.85, Math.sin(phi) * Math.sin(theta) * r).add(CLOUD_AT[t.stage]).sub(CLOUD_PIVOT);
      local.push(p);
      pos.setXYZ(i, p.x, p.y, p.z);
      const c = scoreColor(t.score);
      col.setXYZ(i, c.r, c.g, c.b);
      size.setX(i, 0.05 + busy * 0.16);
    });
    tokGeo.setDrawRange(0, Math.min(tokens.length, MAX_TOKENS));
    pos.needsUpdate = col.needsUpdate = size.needsUpdate = true;
  }

  // ── sparks: points running along a line ──
  interface Spark {
    a: THREE.Vector3;
    b: THREE.Vector3 | (() => THREE.Vector3);
    bend: THREE.Vector3;
    t: number;
    speed: number;
    color: THREE.Color;
    then?: Spark;
  }
  let sparks: Spark[] = [];
  const sparkGeo = new THREE.BufferGeometry();
  sparkGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(MAX_SPARKS * 3), 3));
  sparkGeo.setAttribute('aColor', new THREE.BufferAttribute(new Float32Array(MAX_SPARKS * 3), 3));
  sparkGeo.setAttribute('aSize', new THREE.BufferAttribute(new Float32Array(MAX_SPARKS).fill(0.16), 1));
  const sparkPoints = new THREE.Points(sparkGeo, pointMat(1));
  sparkPoints.frustumCulled = false;
  scene.add(sparkPoints);
  const flare = { t: 0 };

  function rebuildSourceLines(): void {
    const p: number[] = [], c: number[] = [];
    sources.forEach((s, i) => {
      const a = srcAt(i, sources.length);
      const before = p.length;
      curve(p, a, STAR, srcBend(a), 24);
      const fresh = s.ageMs !== null && s.ageMs < 90_000;
      const tint = s.error ? PULSE : FRAME;
      const k = s.error ? 0.75 : fresh ? 0.9 : 0.35;
      for (let j = before; j < p.length; j += 3) c.push(tint.r * k, tint.g * k, tint.b * k);
    });
    srcLines.geometry.dispose();
    srcLines.geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(p, 3)).setAttribute('color', new THREE.Float32BufferAttribute(c, 3));
  }

  const fanBend = (b: THREE.Vector3) => tmp.set((STAR.x + b.x) / 2, b.y * 0.55, (b.z + STAR.z) / 2 + 0.2).clone();

  function rebuildFan(): void {
    const p: number[] = [], c: number[] = [];
    world.forEach((w, i) => {
      const before = p.length;
      curve(p, STAR, w, fanBend(w), 10);
      const t = tokens[i]!;
      const tint = STAGE_TINT[t.stage];
      const k = 0.35 + Math.min(1, Math.log10(1 + (t.volH1 ?? 0)) / 6) * 0.65;
      for (let j = before; j < p.length; j += 3) {
        // brighter towards the token, as the video's fan
        const f = (j - before) / Math.max(3, p.length - before);
        c.push(tint.r * k * (0.3 + f), tint.g * k * (0.3 + f), tint.b * k * (0.3 + f));
      }
    });
    fan.geometry.dispose();
    fan.geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(p, 3)).setAttribute('color', new THREE.Float32BufferAttribute(c, 3));
  }

  let fanAt = -1;
  const project = (v: THREE.Vector3): { x: number; y: number; z: number } => {
    tmp.copy(v).project(camera);
    return { x: (tmp.x * 0.5 + 0.5) * cssW, y: (-tmp.y * 0.5 + 0.5) * cssH, z: tmp.z };
  };

  return {
    resize(width, height, dens) {
      cssW = width;
      cssH = height;
      density = dens;
      renderer.setPixelRatio(1);
      renderer.setSize(Math.max(1, Math.round(width * dens)), Math.max(1, Math.round(height * dens)), false);
      camera.aspect = width / Math.max(1, height);
      // a narrow panel steps back so the whole picture stays in
      camera.position.z = camera.aspect < 2.1 ? 11.5 * (2.1 / camera.aspect) ** 0.85 : 11.5;
      camera.updateProjectionMatrix();
      const scale = height * dens * 1.6;
      for (const m of [tokPoints.material, sparkPoints.material] as THREE.ShaderMaterial[]) m.uniforms['uScale']!.value = scale;
    },

    setData(nextSources, nextTokens) {
      sources = nextSources;
      tokens = nextTokens.slice(0, MAX_TOKENS);
      rebuildSourceLines();
      placeTokens();
      fanAt = -1;
    },

    spark(events) {
      for (const e of events) {
        if (sparks.length >= MAX_SPARKS - 2) break;
        const i = Math.max(0, sources.findIndex((s) => e.source === s.id || e.source.startsWith(s.id.split('-')[0]!)));
        const a = srcAt(i, Math.max(1, sources.length));
        const color = e.kind === 'error' ? PULSE : e.kind === 'check' ? CHROME : e.kind === 'news' ? GLITCH : FRAME;
        const s: Spark = { a, b: STAR, bend: srcBend(a), t: -Math.random() * 0.6, speed: 0.55 + Math.random() * 0.25, color };
        const ti = e.tokenId === null ? -1 : tokens.findIndex((t) => t.id === e.tokenId);
        if (ti >= 0) s.then = { a: STAR, b: () => world[ti] ?? STAR, bend: new THREE.Vector3(), t: 0, speed: 0.8, color: STAGE_TINT[tokens[ti]!.stage] };
        sparks.push(s);
      }
    },

    render(seconds, dt, look) {
      // the clouds turn slowly and lean towards the cursor; the camera drifts a little
      clouds.rotation.y = seconds * 0.06 + look.x * 0.25;
      clouds.rotation.x = Math.sin(seconds * 0.11) * 0.08 + look.y * 0.12;
      camera.position.x = 0.9 + look.x * 0.5;
      camera.position.y = -look.y * 0.35;
      camera.lookAt(1.0, 0, 0);
      clouds.updateMatrixWorld(true);
      world.length = 0;
      for (const p of local) world.push(p.clone().applyMatrix4(clouds.matrixWorld));
      // the fan follows the turning clouds; rebuilt a few times a second, not every frame
      if (seconds - fanAt > 0.12) {
        rebuildFan();
        fanAt = seconds;
      }
      for (const s of shells) s.rotation.y = -seconds * 0.04;

      // the star breathes, and flares when a spark arrives
      flare.t = Math.max(0, flare.t - dt * 2.5);
      const breath = 1 + Math.sin(seconds * 2.1) * 0.06 + flare.t * 0.5;
      core.scale.setScalar(0.55 * breath);
      halo.scale.setScalar(2.1 * (1 + flare.t * 0.35));
      rays.rotation.z = seconds * 0.15;
      (rays.material as THREE.LineBasicMaterial).opacity = 0.25 + flare.t * 0.4;

      // sparks
      const pos = sparkGeo.getAttribute('position') as THREE.BufferAttribute;
      const col = sparkGeo.getAttribute('aColor') as THREE.BufferAttribute;
      const next: Spark[] = [];
      for (const s of sparks) {
        s.t += dt * s.speed;
        if (s.t >= 1) {
          if (s.b === STAR) flare.t = Math.min(1, flare.t + 0.35);
          if (s.then) {
            const b = typeof s.then.b === 'function' ? s.then.b() : s.then.b;
            s.then.bend = fanBend(b);
            next.push(s.then);
          }
          continue;
        }
        next.push(s);
      }
      sparks = next.slice(0, MAX_SPARKS);
      let n = 0;
      for (const s of sparks) {
        if (s.t < 0) continue;
        const b = typeof s.b === 'function' ? s.b() : s.b;
        along(s.a, b, s.bend, s.t, tmp);
        pos.setXYZ(n, tmp.x, tmp.y, tmp.z);
        col.setXYZ(n, s.color.r, s.color.g, s.color.b);
        n++;
      }
      sparkGeo.setDrawRange(0, n);
      pos.needsUpdate = col.needsUpdate = true;

      renderer.render(scene, camera);

      // where the labels stand
      const labels: BrainLabel[] = [];
      sources.forEach((s, i) => {
        const p = project(srcAt(i, sources.length));
        labels.push({ key: `s:${s.id}`, text: s.label, x: p.x, y: p.y, kind: 'source', hot: s.ageMs !== null && s.ageMs < 90_000, error: s.error });
      });
      const sp = project(STAR);
      labels.push({ key: 'star', text: 'СБОРЩИК', x: sp.x, y: sp.y, kind: 'star' });
      (Object.keys(CLOUD_AT) as Stage[]).forEach((stage) => {
        const c = project(tmp.copy(CLOUD_AT[stage]).sub(CLOUD_PIVOT).applyMatrix4(clouds.matrixWorld).clone());
        const count = tokens.filter((t) => t.stage === stage).length;
        labels.push({ key: `c:${stage}`, text: STAGE_LABEL[stage], sub: String(count), x: c.x, y: c.y, kind: 'cluster' });
      });
      return labels;
    },

    pick(x, y) {
      let best: { i: number; d: number } | null = null;
      world.forEach((w, i) => {
        const p = project(w);
        if (p.z > 1) return;
        const d = Math.hypot(p.x - x, p.y - y);
        if (d < 12 && (!best || d < best.d)) best = { i, d };
      });
      if (!best) return null;
      const t = tokens[(best as { i: number }).i]!;
      return { id: t.id, symbol: t.symbol, score: t.score, mcapUsd: t.mcapUsd, chgH1: t.chgH1 };
    },

    dispose() {
      scene.traverse((o) => {
        const m = o as THREE.Mesh;
        m.geometry?.dispose();
        const mat = m.material as THREE.Material | THREE.Material[] | undefined;
        if (Array.isArray(mat)) mat.forEach((x) => x.dispose());
        else mat?.dispose();
      });
      dot.dispose();
      renderer.dispose();
      void density;
    },
  };
}
