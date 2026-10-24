import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { fragmentIndex, type GraphView, type NodeKind, type ViewNode } from '@shared/graph';
import fragmentData from '../../assets/fragments.json';

/**
 * The universe scene (port of the v3 study): projects are chrome shards cut from the real sigil
 * fragments, leads are the four archetype icons, tasks small diamonds, signals small rings, threads
 * carry light pulses. Imperative on purpose: React never re-renders per frame; the wrapper pushes
 * views in and calls `tick` from the shared animation loop.
 */
interface Fragment {
  outer: number[][];
  holes: number[][][];
}
const FRAGMENTS = fragmentData as Fragment[];

const TINT: Record<string, number> = { hush: 0x6a6e78, pulse: 0xa86a70, frame: 0x6f8fb0, glitch: 0x8f72bd, plain: 0x8f9096 };

const chromeMat = (tint: number, extra: THREE.MeshPhysicalMaterialParameters = {}) =>
  new THREE.MeshPhysicalMaterial({ color: tint, metalness: 1, roughness: 0.16, clearcoat: 0.4, clearcoatRoughness: 0.2, envMapIntensity: 0.9, ...extra });

const extrude = (shape: THREE.Shape, depth = 0.06): THREE.ExtrudeGeometry => {
  const g = new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: true, bevelThickness: 0.014, bevelSize: 0.01, bevelSegments: 2, curveSegments: 40 });
  g.center();
  return g;
};

const ring = (ro: number, ri: number, a0 = 0, a1 = Math.PI * 2): THREE.Shape => {
  const s = new THREE.Shape();
  if (a1 - a0 >= Math.PI * 2 - 1e-3) {
    s.absarc(0, 0, ro, 0, Math.PI * 2, false);
    const h = new THREE.Path();
    h.absarc(0, 0, ri, 0, Math.PI * 2, true);
    s.holes.push(h);
  } else {
    s.absarc(0, 0, ro, a0, a1, false);
    s.absarc(0, 0, ri, a1, a0, true);
    s.closePath();
  }
  return s;
};

const diamond = (r: number, hole = 0): THREE.Shape => {
  const s = new THREE.Shape();
  s.moveTo(0, r);
  s.lineTo(r * 0.62, 0);
  s.lineTo(0, -r);
  s.lineTo(-r * 0.62, 0);
  s.closePath();
  if (hole) {
    const h = new THREE.Path();
    h.moveTo(0, hole);
    h.lineTo(-hole * 0.62, 0);
    h.lineTo(0, -hole);
    h.lineTo(hole * 0.62, 0);
    h.closePath();
    s.holes.push(h);
  }
  return s;
};

const square = (r: number, ri: number): THREE.Shape => {
  const s = new THREE.Shape();
  s.moveTo(-r, -r);
  s.lineTo(r, -r);
  s.lineTo(r, r);
  s.lineTo(-r, r);
  s.closePath();
  const h = new THREE.Path();
  h.moveTo(-ri, -ri);
  h.lineTo(-ri, ri);
  h.lineTo(ri, ri);
  h.lineTo(ri, -ri);
  h.closePath();
  s.holes.push(h);
  return s;
};

const ICON_GEOMETRY = new Map<string, THREE.BufferGeometry>();
const cached = (key: string, make: () => THREE.BufferGeometry): THREE.BufferGeometry => {
  let g = ICON_GEOMETRY.get(key);
  if (!g) {
    g = make();
    ICON_GEOMETRY.set(key, g);
  }
  return g;
};

/** The four archetypes (and the small forms), built procedurally. */
function icon(kind: NodeKind): THREE.Group {
  const g = new THREE.Group();
  if (kind === 'hush') {
    g.add(new THREE.Mesh(cached('hush-ring', () => extrude(ring(0.5, 0.41, 0.5, Math.PI * 2 - 0.5))), chromeMat(TINT['hush']!)));
    g.add(new THREE.Mesh(new THREE.SphereGeometry(0.075, 20, 20), new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xffffff, emissiveIntensity: 0.9 })));
  } else if (kind === 'pulse') {
    g.add(new THREE.Mesh(cached('pulse-a', () => extrude(ring(0.5, 0.43))), chromeMat(TINT['pulse']!)));
    g.add(new THREE.Mesh(cached('pulse-b', () => extrude(ring(0.3, 0.25))), chromeMat(0xd6d8de)));
    g.add(new THREE.Mesh(new THREE.SphereGeometry(0.1, 24, 24), chromeMat(0xc4565e, { roughness: 0.12 })));
  } else if (kind === 'frame') {
    g.add(new THREE.Mesh(cached('frame', () => extrude(square(0.46, 0.37))), chromeMat(TINT['frame']!)));
    for (const x of [-0.09, 0.09]) {
      const bar = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.5, 0.04), chromeMat(0xcfd6e2));
      bar.position.x = x;
      g.add(bar);
    }
  } else if (kind === 'glitch') {
    const a = new THREE.Mesh(cached('glitch', () => extrude(diamond(0.5, 0.41))), chromeMat(TINT['glitch']!));
    const b = new THREE.Mesh(cached('glitch', () => extrude(diamond(0.5, 0.41))), chromeMat(0xb79be6));
    b.position.set(0.09, -0.05, -0.03);
    g.add(a, b);
  } else if (kind === 'task') {
    g.add(new THREE.Mesh(cached('task', () => extrude(diamond(0.34))), chromeMat(TINT['frame']!)));
  } else if (kind === 'signal') {
    g.add(new THREE.Mesh(cached('signal', () => extrude(ring(0.4, 0.33))), chromeMat(0x9aa0aa)));
  } else if (kind === 'cluster') {
    for (const [x, y] of [[-0.18, 0.12], [0.2, 0.16], [0, -0.2]] as const) {
      const m = new THREE.Mesh(new THREE.OctahedronGeometry(0.17), chromeMat(0xaab0ba));
      m.position.set(x, y, 0);
      g.add(m);
    }
  }
  return g;
}

const FRAGMENT_GEOMETRY = new Map<number, THREE.BufferGeometry>();
function fragment(index: number): THREE.Group {
  let geo = FRAGMENT_GEOMETRY.get(index);
  if (!geo) {
    const f = FRAGMENTS[index % FRAGMENTS.length]!;
    const shape = new THREE.Shape();
    f.outer.forEach(([x, y], k) => (k ? shape.lineTo(x!, y!) : shape.moveTo(x!, y!)));
    for (const hole of f.holes) {
      const p = new THREE.Path();
      hole.forEach(([x, y], k) => (k ? p.lineTo(x!, y!) : p.moveTo(x!, y!)));
      shape.holes.push(p);
    }
    geo = new THREE.ExtrudeGeometry(shape, { depth: 0.09, bevelEnabled: true, bevelThickness: 0.02, bevelSize: 0.01, bevelSegments: 2, curveSegments: 1 });
    geo.center();
    geo.computeBoundingBox();
    const bb = geo.boundingBox!;
    const k = 1 / Math.max(bb.max.x - bb.min.x, bb.max.y - bb.min.y);
    geo.scale(k, k, k);
    FRAGMENT_GEOMETRY.set(index, geo);
  }
  const g = new THREE.Group();
  g.add(new THREE.Mesh(geo, chromeMat(0xc8ccd6, { roughness: 0.1, clearcoat: 0.6, envMapIntensity: 1.3 })));
  return g;
}

const wireMaterial = (): THREE.ShaderMaterial =>
  new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: { uP: { value: -9 }, uDir: { value: 1 }, uBase: { value: 0.16 }, uCol: { value: new THREE.Color(0x9aa4b4) } },
    vertexShader: 'varying float vU; void main(){ vU = uv.x; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }',
    fragmentShader:
      'varying float vU; uniform float uP, uDir, uBase; uniform vec3 uCol; void main(){ float d = (uP - vU) * uDir; float tail = d > 0. ? exp(-d * 9.) * step(d, .55) : 0.; float head = exp(-d * d * 700.); float a = uBase + tail * .9 + head * 2.2; gl_FragColor = vec4(mix(vec3(.62,.66,.74), vec3(.9,.94,1.), clamp(tail + head, 0., 1.)), a); }',
  });

interface Wire {
  a: string;
  b: string;
  mat: THREE.ShaderMaterial;
  mesh: THREE.Mesh;
  t: number;
  dur: number;
  rev: boolean;
  next: (() => void) | null;
}

interface Obj {
  node: ViewNode;
  group: THREE.Group;
  base: THREE.Vector3;
  phase: number;
  hover: number;
  flash: number;
  scale: number;
  label: HTMLDivElement;
}

export interface SceneHandlers {
  onHover(id: string | null): void;
  onPick(id: string): void;
}

export class UniverseScene {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(30, 1, 0.1, 80);
  private readonly root = new THREE.Group();
  private readonly rim = new THREE.PointLight(0x9060cc, 18, 30, 1.6);
  private readonly ray = new THREE.Raycaster();
  private readonly ndc = new THREE.Vector2();
  private objs = new Map<string, Obj>();
  private wires: Wire[] = [];
  private hovered: string | null = null;
  private external: string | null = null;
  private highlight = new Set<string>();
  private anomaly: string | null = null;
  private fault = false;
  private mouse = { x: 0, y: 0, sx: 0, sy: 0 };
  private pointer: { x: number; y: number } | null = null;
  private dirtyPick = false;
  private centre = new THREE.Vector3();
  private extent = { w: 6, h: 3.5 };
  private readonly tmp = new THREE.Vector3();
  private disposed = false;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly labels: HTMLElement,
    private readonly handlers: SceneHandlers,
  ) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.95;
    this.renderer.setClearColor(0x000000, 0);
    const pm = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pm.fromScene(new RoomEnvironment(), 0.02).texture;
    this.scene.environmentIntensity = 1.25;
    pm.dispose();
    const key = new THREE.PointLight(0xffffff, 90, 40, 1.4);
    key.position.set(-5, 5, 8);
    this.rim.position.set(6, 1, -4);
    this.scene.add(key, this.rim, this.root);
    canvas.addEventListener('pointermove', this.onMove);
    canvas.addEventListener('pointerleave', this.onLeave);
    canvas.addEventListener('click', this.onClick);
  }

  private readonly onMove = (e: PointerEvent): void => {
    const r = this.canvas.getBoundingClientRect();
    this.pointer = { x: e.clientX - r.left, y: e.clientY - r.top };
    this.mouse.x = (this.pointer.x / Math.max(1, r.width)) * 2 - 1;
    this.mouse.y = (this.pointer.y / Math.max(1, r.height)) * 2 - 1;
    this.dirtyPick = true;
  };
  private readonly onLeave = (): void => {
    this.pointer = null;
    this.mouse.x = 0;
    this.mouse.y = 0;
    this.setHover(null);
  };
  private readonly onClick = (): void => {
    if (this.hovered) this.handlers.onPick(this.hovered);
  };

  resize(): void {
    const w = this.canvas.clientWidth || 1;
    const h = this.canvas.clientHeight || 1;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.fit();
  }

  /** Camera distance that shows every node, whatever the aspect and the number of rows. */
  private fit(): void {
    const t = Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));
    const byH = (this.extent.h + 0.6) / t;
    const byW = (this.extent.w + 0.8) / (t * this.camera.aspect);
    this.camera.position.z = Math.max(8, byH, byW);
    this.camera.updateProjectionMatrix();
  }

  /** Replaces the scene contents. Thread and node order is stable; positions come from the view. */
  setView(view: GraphView, highlight: ReadonlySet<string>): void {
    this.clear();
    this.highlight = new Set(highlight);
    this.fault = view.fault;
    this.anomaly = view.nodes.find((n) => n.anomaly)?.id ?? null;
    let minX = 0, maxX = 0, minY = 0, maxY = 0;
    for (const n of view.nodes) {
      const group = n.type === 'project' ? fragment(fragmentIndex(Number(n.id.split(':')[1]), FRAGMENTS.length)) : icon(n.kind);
      const scale = n.type === 'project' ? n.s * 1.25 : n.s;
      group.scale.setScalar(scale);
      group.position.set(n.x, n.y, n.z);
      const rnd = ((n.x * 7.13 + n.y * 3.7) % 1 + 1) % 1;
      group.rotation.z = (rnd - 0.5) * 0.5;
      this.root.add(group);
      const label = document.createElement('div');
      label.className = 'universe__label';
      label.textContent = n.code;
      this.labels.appendChild(label);
      this.objs.set(n.id, { node: n, group, base: group.position.clone(), phase: rnd * 6.28, hover: 0, flash: 0, scale, label });
      minX = Math.min(minX, n.x); maxX = Math.max(maxX, n.x); minY = Math.min(minY, n.y); maxY = Math.max(maxY, n.y);
    }
    this.centre.set((minX + maxX) / 2, (minY + maxY) / 2 + 0.15, 0);
    this.extent = { w: (maxX - minX) / 2 + 0.8, h: (maxY - minY) / 2 + 0.8 };
    for (const e of view.edges) {
      const A = this.objs.get(e.a)?.base;
      const B = this.objs.get(e.b)?.base;
      if (!A || !B) continue;
      const mid = A.clone().lerp(B, 0.5);
      mid.y -= 0.3 + ((Math.abs(A.x * 3 + B.y * 5) % 1) * 0.25);
      mid.z += 0.1;
      const curve = new THREE.QuadraticBezierCurve3(A.clone(), mid, B.clone());
      const mat = wireMaterial();
      const mesh = new THREE.Mesh(new THREE.TubeGeometry(curve, 56, 0.0085, 5, false), mat);
      this.root.add(mesh);
      this.wires.push({ a: e.a, b: e.b, mat, mesh, t: -1, dur: 1, rev: false, next: null });
    }
    this.fit();
    this.applyBase();
  }

  private clear(): void {
    for (const o of this.objs.values()) {
      this.root.remove(o.group);
      o.group.traverse((c) => {
        if (c instanceof THREE.Mesh) (c.material as THREE.Material).dispose();
      });
      o.label.remove();
    }
    for (const w of this.wires) {
      this.root.remove(w.mesh);
      w.mesh.geometry.dispose();
      w.mat.dispose();
    }
    this.objs.clear();
    this.wires = [];
    this.hovered = null;
  }

  private applyBase(): void {
    const id = this.hovered ?? this.external;
    for (const w of this.wires) {
      const hot = id !== null && (w.a === id || w.b === id);
      const lit = this.highlight.size > 0 && (this.highlight.has(w.a) || this.highlight.has(w.b));
      w.mat.uniforms['uBase']!.value = hot ? 0.55 : lit ? 0.4 : 0.16;
    }
  }

  /** Highlight from outside (the INDEX hover or keyboard selection). */
  setExternalHover(id: string | null): void {
    this.external = id;
    this.applyBase();
  }

  private setHover(id: string | null): void {
    if (id === this.hovered) return;
    this.hovered = id;
    this.canvas.style.cursor = id ? 'pointer' : '';
    this.applyBase();
    this.handlers.onHover(id);
  }

  /** A real event: light runs along the thread, node by node. */
  pulse(path: readonly string[], onDone?: () => void): void {
    let i = 0;
    const step = (): void => {
      if (i >= path.length - 1) {
        this.flash(path[path.length - 1] ?? '');
        onDone?.();
        return;
      }
      const a = path[i]!;
      const b = path[i + 1]!;
      const w = this.wires.find((x) => (x.a === a && x.b === b) || (x.a === b && x.b === a));
      if (!w) {
        i += 1;
        step();
        return;
      }
      w.rev = w.a !== a;
      w.t = 0;
      w.dur = 0.9;
      this.flash(a, 0.5);
      i += 1;
      w.next = step;
    };
    step();
  }

  flash(id: string, k = 1): void {
    const o = this.objs.get(id);
    if (o) o.flash = Math.max(o.flash, k);
  }

  has(id: string): boolean {
    return this.objs.has(id);
  }

  /** Screen position (px, relative to the canvas) of a node, for the Eye's gaze. */
  screenOf(id: string): { x: number; y: number } | null {
    const o = this.objs.get(id);
    if (!o) return null;
    this.tmp.copy(o.group.position).project(this.camera);
    return { x: (this.tmp.x * 0.5 + 0.5) * this.canvas.clientWidth, y: (-this.tmp.y * 0.5 + 0.5) * this.canvas.clientHeight };
  }

  private pick(): void {
    if (!this.pointer) return;
    const r = this.canvas.getBoundingClientRect();
    this.ndc.set((this.pointer.x / Math.max(1, r.width)) * 2 - 1, -(this.pointer.y / Math.max(1, r.height)) * 2 + 1);
    this.ray.setFromCamera(this.ndc, this.camera);
    const meshes: THREE.Object3D[] = [];
    for (const o of this.objs.values()) o.group.traverse((c) => c instanceof THREE.Mesh && meshes.push(c));
    const hit = this.ray.intersectObjects(meshes, false)[0];
    let id: string | null = null;
    if (hit) {
      for (const o of this.objs.values()) {
        let p: THREE.Object3D | null = hit.object;
        while (p && p !== o.group) p = p.parent;
        if (p === o.group) {
          id = o.node.id;
          break;
        }
      }
    }
    this.setHover(id);
  }

  tick(dt: number, t: number, reduced: boolean): void {
    if (this.disposed) return;
    if (this.dirtyPick) {
      this.dirtyPick = false;
      this.pick();
    }
    const k = 1 - Math.exp(-dt * 3);
    this.mouse.sx += (this.mouse.x - this.mouse.sx) * k;
    this.mouse.sy += (this.mouse.y - this.mouse.sy) * k;
    const par = reduced ? 0 : 1;
    this.camera.position.x = this.centre.x + this.mouse.sx * 0.45 * par;
    this.camera.position.y = this.centre.y + 0.1 - this.mouse.sy * 0.25 * par;
    this.camera.lookAt(this.centre.x, this.centre.y - 0.35, 0);
    this.root.rotation.y = this.mouse.sx * 0.05 * par;

    const active = this.hovered ?? this.external;
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    for (const o of this.objs.values()) {
      const id = o.node.id;
      o.hover += ((active === id ? 1 : 0) - o.hover) * (1 - Math.exp(-dt * 8));
      o.flash *= Math.exp(-dt * 2.2);
      const sway = reduced ? 0 : 1;
      o.group.position.x = o.base.x + Math.sin(t * 0.35 + o.phase) * 0.06 * sway;
      o.group.position.y = o.base.y + Math.sin(t * 0.5 + o.phase * 1.3) * 0.08 * sway;
      o.group.position.z = o.base.z + o.hover * 0.5;
      o.group.rotation.y = Math.sin(t * 0.3 + o.phase) * 0.35 * sway + this.mouse.sx * 0.25 * par;
      o.group.rotation.x = Math.sin(t * 0.27 + o.phase * 2) * 0.12 * sway;
      const lift = this.highlight.has(id) ? 0.12 : 0;
      const wobble = this.anomaly === id && !reduced ? Math.sin(t * 9) * 0.05 : 0;
      o.group.scale.setScalar(o.scale * (1 + o.hover * 0.18 + o.flash * 0.22 + lift + wobble));
      o.group.traverse((c) => {
        const m = c instanceof THREE.Mesh ? (c.material as THREE.MeshStandardMaterial) : null;
        if (m && m.emissiveIntensity !== undefined && m.emissive?.getHex() === 0xffffff) m.emissiveIntensity = 0.9 + o.flash * 2;
      });
      this.tmp.copy(o.group.position).project(this.camera);
      const visible = this.tmp.z < 1 && Math.abs(this.tmp.x) < 1.1 && Math.abs(this.tmp.y) < 1.1;
      o.label.style.display = visible ? '' : 'none';
      if (visible) {
        o.label.style.transform = `translate(${((this.tmp.x * 0.5 + 0.5) * w).toFixed(1)}px, ${((-this.tmp.y * 0.5 + 0.5) * h + 54 * o.scale + 8).toFixed(1)}px) translateX(-50%)`;
        o.label.classList.toggle('is-hot', active === id);
        o.label.classList.toggle('is-glitch', o.node.anomaly !== null);
        o.label.classList.toggle('is-focus', this.highlight.has(id));
      }
    }
    for (const wire of this.wires) {
      if (wire.t < 0) continue;
      wire.t += dt / wire.dur;
      const head = wire.rev ? 1 - wire.t : wire.t;
      wire.mat.uniforms['uP']!.value = head;
      wire.mat.uniforms['uDir']!.value = wire.rev ? -1 : 1;
      if (wire.t >= 1.5) {
        wire.t = -1;
        wire.mat.uniforms['uP']!.value = -9;
        const next = wire.next;
        wire.next = null;
        next?.();
      }
    }
    this.rim.intensity += ((this.fault ? 70 : 18) - this.rim.intensity) * (1 - Math.exp(-dt * 3));
    this.renderer.render(this.scene, this.camera);
  }

  dispose(): void {
    this.disposed = true;
    this.canvas.removeEventListener('pointermove', this.onMove);
    this.canvas.removeEventListener('pointerleave', this.onLeave);
    this.canvas.removeEventListener('click', this.onClick);
    this.clear();
    this.renderer.dispose();
  }
}
