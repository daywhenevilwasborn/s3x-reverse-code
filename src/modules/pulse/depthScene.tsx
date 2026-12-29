import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { GRID, type Relief } from './depthGrid';

/**
 * The order book as a landscape (the orderflow terminal the owner liked: black, white light, a relief one can turn).
 * Ours: every cell is a chrome column, its height the money standing at that price at that time; cold light where
 * buyers wait, violet where sellers do; the price runs through it as a white thread, trades fall on it as beads.
 * It draws only while something moves or changes: a still map costs nothing.
 */
const WIDE = 13;
const LONG = 8.4;
const TALL = 1.9;

export interface DepthLevel {
  /** 0…1 across the prices */
  x: number;
  kind: 'entry' | 'stop' | 'target';
}
export interface DepthBead {
  x: number;
  /** 0 = in front (the shown moment), 1 = the far edge */
  z: number;
  size: number;
  buy: boolean;
}
export interface DepthScene {
  setRelief(r: Relief, still?: boolean): void;
  setLevels(l: DepthLevel[]): void;
  setBeads(b: DepthBead[]): void;
  resize(w: number, h: number): void;
  /** the cell under a point of the canvas */
  pick(x: number, y: number): { col: number; row: number } | null;
  /** a point of the floor on the canvas */
  place(x: number, z: number, y?: number): { x: number; y: number };
  onDraw(f: () => void): void;
  home(): void;
  dispose(): void;
}

const COLS_VS = `
  attribute vec2 cell;       // column, row
  attribute float tall;
  uniform vec2 count;
  uniform sampler2D path;    // the price's column in each row
  varying float vY, vTall, vRow, vSide;
  varying vec3 vN;
  void main() {
    vY = position.y;
    vTall = tall;
    vRow = (cell.y + 0.5) / count.y;
    float mid = texture2D(path, vec2(vRow, 0.5)).r;
    vSide = (cell.x + 0.5) / count.x < mid ? 0.0 : 1.0;
    vN = normal;
    vec3 p = position * vec3(${(WIDE / GRID.cols) * 0.82}, max(0.004, tall * ${TALL.toFixed(2)}), ${(LONG / GRID.rows) * 0.9});
    p.x += ((cell.x + 0.5) / count.x - 0.5) * ${WIDE.toFixed(1)};
    p.z += (0.5 - vRow) * ${LONG.toFixed(1)};
    gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
  }`;
const COLS_FS = `
  varying float vY, vTall, vRow, vSide;
  varying vec3 vN;
  void main() {
    if (vTall < 0.004) discard;
    vec3 tint = mix(vec3(0.46, 0.66, 0.92), vec3(0.70, 0.52, 0.94), vSide);
    float up = clamp(vY, 0.0, 1.0);
    // the foot sinks into the dark, the crown takes the light; tall columns turn from tinted to white
    float glow = pow(up, 1.6) * (0.1 + 0.62 * vTall * vTall);
    vec3 col = mix(tint, vec3(0.95, 0.97, 1.0), smoothstep(0.45, 1.1, vTall)) * glow;
    col += tint * 0.035;
    col *= vN.y > 0.5 ? 1.25 : (vN.x != 0.0 ? 0.62 : 1.0);
    col *= mix(1.0, 0.24, pow(vRow, 0.8));
    gl_FragColor = vec4(col, 1.0);
  }`;
const BEAD_VS = `
  attribute float size;
  attribute float buy;
  uniform float scale;
  varying float vBuy;
  void main() {
    vBuy = buy;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_PointSize = max(2.0, size * scale / -mv.z);
    gl_Position = projectionMatrix * mv;
  }`;
const BEAD_FS = `
  varying float vBuy;
  void main() {
    vec2 q = gl_PointCoord * 2.0 - 1.0;
    float r = dot(q, q);
    if (r > 1.0) discard;
    vec3 n = vec3(q.x, -q.y, sqrt(1.0 - r));
    float l = max(0.0, dot(n, normalize(vec3(-0.4, 0.75, 0.55))));
    vec3 tint = mix(vec3(0.72, 0.50, 0.96), vec3(0.62, 0.82, 1.0), vBuy);
    gl_FragColor = vec4(tint * (0.14 + 0.8 * l) + pow(l, 24.0), 1.0);
  }`;

const LEVEL_COLOR: Record<DepthLevel['kind'], number> = { entry: 0xe8ecf1, stop: 0xd05a62, target: 0x55c79a };

export function createDepthScene(canvas: HTMLCanvasElement): DepthScene {
  const { cols, rows } = GRID;
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'low-power' });
  renderer.setPixelRatio(Math.min(1.75, window.devicePixelRatio || 1));
  renderer.setClearColor(0x000000, 1);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(33, 1, 0.1, 80);
  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.enablePan = false;
  controls.minDistance = 6;
  controls.maxDistance = 26;
  controls.maxPolarAngle = Math.PI * 0.47;
  controls.target.set(0.15, 0, 0.35);
  const home = (): void => {
    camera.position.set(-2.6, 8.4, 13.6);
    controls.update();
    wake();
  };

  // the columns
  const n = cols * rows;
  const box = new THREE.BoxGeometry(1, 1, 1);
  box.translate(0, 0.5, 0);
  const geo = new THREE.InstancedBufferGeometry();
  geo.index = box.index;
  geo.setAttribute('position', box.getAttribute('position'));
  geo.setAttribute('normal', box.getAttribute('normal'));
  const cell = new Float32Array(n * 2);
  for (let i = 0; i < n; i += 1) cell.set([i % cols, Math.floor(i / cols)], i * 2);
  geo.setAttribute('cell', new THREE.InstancedBufferAttribute(cell, 2));
  const tall = new THREE.InstancedBufferAttribute(new Float32Array(n), 1);
  tall.setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute('tall', tall);
  geo.instanceCount = n;
  const path = new THREE.DataTexture(new Float32Array(rows).fill(0.5), rows, 1, THREE.RedFormat, THREE.FloatType);
  path.needsUpdate = true;
  const mat = new THREE.ShaderMaterial({ vertexShader: COLS_VS, fragmentShader: COLS_FS, uniforms: { count: { value: new THREE.Vector2(cols, rows) }, path: { value: path } } });
  const columns = new THREE.Mesh(geo, mat);
  columns.frustumCulled = false;
  scene.add(columns);

  // the floor's frame
  const edge = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.PlaneGeometry(WIDE + 0.2, LONG + 0.2)), new THREE.LineBasicMaterial({ color: 0x3a4048 }));
  edge.rotation.x = -Math.PI / 2;
  scene.add(edge);

  // the price: a thread above the valley between the two sides
  const thread = new THREE.BufferGeometry();
  thread.setAttribute('position', new THREE.BufferAttribute(new Float32Array(rows * 2 * 3), 3));
  const threadLine = new THREE.LineSegments(thread, new THREE.LineBasicMaterial({ color: 0xffffff, depthTest: false }));
  threadLine.renderOrder = 2;
  threadLine.frustumCulled = false;
  scene.add(threadLine);

  const levels = new THREE.Group();
  scene.add(levels);
  const beadU = { scale: { value: 300 } };
  const beads = new THREE.Points(new THREE.BufferGeometry(), new THREE.ShaderMaterial({ vertexShader: BEAD_VS, fragmentShader: BEAD_FS, uniforms: beadU, depthTest: false }));
  beads.renderOrder = 3;
  beads.frustumCulled = false;
  scene.add(beads);

  const composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  composer.addPass(new UnrealBloomPass(new THREE.Vector2(256, 256), 0.3, 0.5, 0.72));
  composer.addPass(new OutputPass());

  const xOf = (x: number): number => (x - 0.5) * WIDE;
  const zOf = (z: number): number => (0.5 - z) * LONG;
  let target: Float32Array | null = null;
  let drawn: () => void = () => undefined;
  let raf = 0;
  let awakeUntil = 0;
  let last = 0;
  const wake = (ms = 900): void => {
    awakeUntil = Math.max(awakeUntil, performance.now() + ms);
    if (!raf) raf = requestAnimationFrame(frame);
  };
  const frame = (now: number): void => {
    raf = now < awakeUntil && !document.hidden ? requestAnimationFrame(frame) : 0;
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    if (target) {
      // the columns grow into the new moment instead of jumping
      const a = tall.array as Float32Array;
      const k = 1 - Math.exp(-dt * 11);
      let far = 0;
      for (let i = 0; i < a.length; i += 1) {
        const d = target[i]! - a[i]!;
        a[i]! += d * k;
        if (Math.abs(d) > far) far = Math.abs(d);
      }
      if (far < 0.004) {
        a.set(target);
        target = null;
      } else wake(80);
      tall.needsUpdate = true;
    }
    if (controls.update()) wake(80);
    composer.render();
    drawn();
  };
  const onMove = (): void => wake();
  controls.addEventListener('change', onMove);
  controls.addEventListener('start', onMove);
  const onShow = (): void => wake();
  document.addEventListener('visibilitychange', onShow);

  const ray = new THREE.Raycaster();
  const floor = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  const v = new THREE.Vector3();
  const clear = (g: THREE.Group): void => {
    for (const o of [...g.children] as THREE.Line[]) {
      g.remove(o);
      o.geometry.dispose();
      (o.material as THREE.Material).dispose();
    }
  };
  home();

  return {
    setRelief(r, still) {
      if (still) {
        (tall.array as Float32Array).set(r.height);
        tall.needsUpdate = true;
        target = null;
      } else target = r.height.slice();
      const p = path.image.data as unknown as Float32Array;
      const at = thread.getAttribute('position') as THREE.BufferAttribute;
      for (let i = 0; i < rows; i += 1) {
        const x = r.price[i]!;
        // outside the shown prices: the side is told by the nearest known row
        p[i] = Number.isNaN(x) ? (p[i - 1] ?? 0.5) : x;
        const y = r.price[i + 1];
        const ok = !Number.isNaN(x) && y !== undefined && !Number.isNaN(y);
        at.setXYZ(i * 2, ok ? xOf(x) : 0, ok ? 0.34 : -5, ok ? zOf((i + 0.5) / rows) : 0);
        at.setXYZ(i * 2 + 1, ok ? xOf(y) : 0, ok ? 0.34 : -5, ok ? zOf((i + 1.5) / rows) : 0);
      }
      at.needsUpdate = true;
      path.needsUpdate = true;
      wake();
    },
    setLevels(list) {
      clear(levels);
      for (const l of list) {
        const g = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(xOf(l.x), 0.05, LONG / 2 + 0.1), new THREE.Vector3(xOf(l.x), 0.05, -LONG / 2 - 0.1), new THREE.Vector3(xOf(l.x), TALL * 0.8, -LONG / 2 - 0.1)]);
        levels.add(new THREE.Line(g, new THREE.LineBasicMaterial({ color: LEVEL_COLOR[l.kind], transparent: true, opacity: 0.85, depthTest: false })));
      }
      wake();
    },
    setBeads(list) {
      const g = beads.geometry;
      g.setAttribute('position', new THREE.Float32BufferAttribute(list.flatMap((b) => [xOf(b.x), 0.34 + b.size / 2, zOf(b.z)]), 3));
      g.setAttribute('size', new THREE.Float32BufferAttribute(list.map((b) => b.size), 1));
      g.setAttribute('buy', new THREE.Float32BufferAttribute(list.map((b) => (b.buy ? 1 : 0)), 1));
      wake();
    },
    resize(w, h) {
      if (!w || !h) return;
      renderer.setSize(w, h, false);
      composer.setPixelRatio(renderer.getPixelRatio());
      composer.setSize(w, h);
      camera.aspect = w / h;
      // a narrow window sees the whole width of the map too
      camera.fov = Math.min(58, 33 * Math.max(1, 1.75 / camera.aspect));
      camera.updateProjectionMatrix();
      beadU.scale.value = (h * renderer.getPixelRatio()) / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)));
      wake();
    },
    pick(x, y) {
      ray.setFromCamera(new THREE.Vector2((x / canvas.clientWidth) * 2 - 1, 1 - (y / canvas.clientHeight) * 2), camera);
      if (!ray.ray.intersectPlane(floor, v)) return null;
      const col = Math.floor((v.x / WIDE + 0.5) * cols),
        row = Math.floor((0.5 - v.z / LONG) * rows);
      return col >= 0 && col < cols && row >= 0 && row < rows ? { col, row } : null;
    },
    place(x, z, y = 0) {
      v.set(xOf(x), y, zOf(z)).project(camera);
      return { x: ((v.x + 1) / 2) * canvas.clientWidth, y: ((1 - v.y) / 2) * canvas.clientHeight };
    },
    onDraw(f) {
      drawn = f;
    },
    home,
    dispose() {
      cancelAnimationFrame(raf);
      raf = 0;
      awakeUntil = -1;
      document.removeEventListener('visibilitychange', onShow);
      controls.dispose();
      clear(levels);
      box.dispose();
      geo.dispose();
      mat.dispose();
      path.dispose();
      edge.geometry.dispose();
      (edge.material as THREE.Material).dispose();
      thread.dispose();
      (threadLine.material as THREE.Material).dispose();
      beads.geometry.dispose();
      (beads.material as THREE.Material).dispose();
      composer.dispose();
      renderer.dispose();
    },
  };
}
