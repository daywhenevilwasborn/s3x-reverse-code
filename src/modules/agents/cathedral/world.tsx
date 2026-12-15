import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { Reflector } from 'three/examples/jsm/objects/Reflector.js';
import type { Department } from '../contract';
import { DEPARTMENT_INFO } from '../run/roster';
import { LOOP, STATUES, TREES, floorAt, resolveMove, stationXZ } from './layout';
import { animateRig, buildEye, buildLlivel, buildPlayer, disposeRig, type Rig } from './figures';
import { AISLE_WALL_X, archiveRacks, candleStands, carpet, chandelier, choir, lancetWindows, mist } from './props';
import type { AvatarConfig } from './avatar';
import { canvasTexture, rng, marbleTexture, labelSprite, bannerTexture, glowTexture, holoTexture } from './textures';
import { C, chrome, stone, pier, pointedArch, roseWindow, statue, crimsonTree, armillary, station } from './architecture';

/** stationXZ as a vector on the floor */
export const stationAt = (dep: Department): THREE.Vector3 => {
  const [x, z] = stationXZ(dep);
  return new THREE.Vector3(x, 0, z);
};

/**
 * «Собор»: the agents' office as a chrome archive inside a gothic cathedral (after a reference picture). Everything is built from code — no downloaded models — so it ships inside the app and stays light.
 * (.tsx although it has no JSX: in src/modules plain .ts files are type-checked as main-process code, without the DOM.)
 * The world is static; only the agents (chrome figures at their department's station) follow the data.
 */

export type Quality = 'high' | 'low';
export type CameraMode = 'free' | 'follow';

/** Keys the walker listens to. */
export type MoveKeys = { f: boolean; b: boolean; l: boolean; r: boolean; run: boolean };

export interface FigureState {
  id: number;
  slug: string;
  name: string;
  department: Department;
  busy: boolean;
  waiting: boolean;
}

// ---------- the figures ----------

/** A chrome mannequin, the workers of the archive. Height about 1.9 units. */
function figure(mat: THREE.Material): THREE.Group {
  const g = new THREE.Group();
  const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.28, 0.75, 6, 12), mat);
  body.position.y = 1.05;
  body.scale.set(1, 1, 0.75);
  body.castShadow = true;
  g.add(body);
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.2, 18, 14), mat);
  head.scale.set(0.9, 1.15, 0.95);
  head.position.y = 1.78;
  head.castShadow = true;
  head.name = 'head';
  g.add(head);
  for (const s of [-1, 1]) {
    const arm = new THREE.Mesh(new THREE.CapsuleGeometry(0.08, 0.62, 4, 8), mat);
    arm.position.set(s * 0.36, 1.12, 0);
    arm.rotation.z = s * 0.08;
    g.add(arm);
    const leg = new THREE.Mesh(new THREE.CapsuleGeometry(0.1, 0.62, 4, 8), mat);
    leg.position.set(s * 0.13, 0.42, 0);
    leg.castShadow = true;
    g.add(leg);
  }
  return g;
}

const RING_IDLE = new THREE.Color(0x99a2ad);
const RING_BUSY = new THREE.Color(C.red);
const RING_WAIT = new THREE.Color(0x9a60ff);
const RING_PICK = new THREE.Color(0xffffff);

interface Fig {
  root: THREE.Group;
  rig: (Rig & { iris?: THREE.Object3D; orbit?: THREE.Object3D }) | null;
  ring: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial>;
  beam: THREE.Mesh;
  state: FigureState;
  phase: number;
}

// ---------- the world ----------

export class CathedralWorld {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  readonly controls: OrbitControls;
  private composer: EffectComposer | null = null;
  private bloom: UnrealBloomPass | null = null;
  private reflector: Reflector | null = null;
  private figures = new Map<number, Fig>();
  private figureLayer = new THREE.Group();
  private rings: THREE.Object3D[] = [];
  private petals: THREE.Points | null = null;
  private dust: THREE.Points | null = null;
  private banners: THREE.Mesh[] = [];
  private figMat = chrome(0.1);
  private raycaster = new THREE.Raycaster();
  private glideTo: { target: THREE.Vector3; pos: THREE.Vector3; t: number } | null = null;
  private clock = new THREE.Timer();
  private picked: number | null = null;
  private disposed = false;
  private quality: Quality;
  private mists: THREE.Mesh[] = [];
  /** the front wall and portal: hidden while the overview camera stands outside the hall, looking in */
  private facade: THREE.Group | null = null;
  // The owner's own figure and how it moves
  private player: Rig | null = null;
  private playerTag: THREE.Sprite | null = null;
  private playerPos = new THREE.Vector3(0, 0, 48);
  private playerHeading = Math.PI;
  private playerSpeed = 0;
  private keys: MoveKeys = { f: false, b: false, l: false, r: false, run: false };
  private mode: CameraMode = 'free';
  private onMode: ((m: CameraMode) => void) | null = null;

  constructor(canvas: HTMLCanvasElement, quality: Quality) {
    this.quality = quality;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, quality === 'high' ? 1.75 : 1));
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.22;
    this.renderer.shadowMap.enabled = quality === 'high';
    this.renderer.shadowMap.type = THREE.PCFShadowMap;

    this.scene.background = new THREE.Color(C.void);
    this.scene.fog = new THREE.FogExp2(0x0b0812, 0.0105);
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environmentIntensity = 0.42;
    pmrem.dispose();

    this.camera = new THREE.PerspectiveCamera(42, 1, 0.5, 400);
    this.camera.position.set(-5, 36, 84);
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.target.set(0, 5, 6);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.minDistance = 14;
    this.controls.maxDistance = 105;
    this.controls.minPolarAngle = 0.35;
    this.controls.maxPolarAngle = 1.32;
    this.controls.screenSpacePanning = false;
    this.controls.update();

    this.build();
    this.scene.add(this.figureLayer);
    this.setupPost();
  }

  private build(): void {
    const s = this.scene;
    const pierMats = { stone: stone(0x1d1924, 0.78), trim: chrome(0.25, C.gold) };
    const halo = glowTexture('rgba(255,255,255,1)', 'rgba(255,255,255,0)');

    s.add(new THREE.HemisphereLight(0x8a7cb0, 0x120c18, 1.1));
    const moon = new THREE.DirectionalLight(0xaab4ff, 1.1);
    moon.position.set(-40, 70, -30);
    moon.castShadow = this.quality === 'high';
    moon.shadow.mapSize.set(2048, 2048);
    const sc = moon.shadow.camera;
    sc.left = -60;
    sc.right = 60;
    sc.top = 60;
    sc.bottom = -60;
    sc.near = 10;
    sc.far = 200;
    moon.shadow.bias = -0.0005;
    s.add(moon);
    const rim = new THREE.DirectionalLight(0xa58cd8, 0.22);
    rim.position.set(40, 30, -60);
    s.add(rim);

    // the floor: a mirror under polished dark marble — the wet-stone reflections of the reference
    if (this.quality === 'high') {
      this.reflector = new Reflector(new THREE.PlaneGeometry(260, 260), {
        textureWidth: Math.floor(window.innerWidth * 0.6),
        textureHeight: Math.floor(window.innerHeight * 0.6),
        color: 0x555555,
      });
      this.reflector.rotation.x = -Math.PI / 2;
      this.reflector.position.y = -0.02;
      s.add(this.reflector);
    }
    const floor = new THREE.Mesh(
      new THREE.PlaneGeometry(260, 260),
      // the studio environment is for chrome; on the floor it turns into a white sheen at low angles, so it is damped
      new THREE.MeshStandardMaterial({ map: marbleTexture(), roughness: 0.62, metalness: 0, envMapIntensity: 0.08, transparent: this.quality === 'high', opacity: 0.8 }),
    );
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    s.add(floor);

    // gold inlay: rings round the armillary and a path from it to every station
    const inlay = new THREE.MeshBasicMaterial({ color: 0x8a6d43 });
    for (const r of [10, 12.5]) {
      const ring = new THREE.Mesh(new THREE.RingGeometry(r, r + 0.12, 128), inlay);
      ring.rotation.x = -Math.PI / 2;
      ring.position.y = 0.02;
      s.add(ring);
    }
    const deps: Department[] = [...LOOP, 'guard', 'mail-us', 'mail-pl', 'frontoffice', 'pulse'];
    for (const d of deps) {
      const to = stationAt(d);
      const len = to.length() - 12.5 - 5.5;
      if (len <= 0) continue;
      const dir = to.clone().normalize();
      const mid = dir.clone().multiplyScalar(12.5 + len / 2);
      for (const off of [-1.1, 1.1]) {
        const strip = new THREE.Mesh(new THREE.PlaneGeometry(0.1, len), inlay);
        strip.rotation.x = -Math.PI / 2;
        strip.rotation.z = -Math.atan2(dir.x, dir.z) + Math.PI;
        const side = new THREE.Vector3(dir.z, 0, -dir.x).multiplyScalar(off);
        strip.position.set(mid.x + side.x, 0.02, mid.z + side.z);
        s.add(strip);
      }
    }

    // the nave: two rows of piers, arches between them, and the far wall with the rose window
    const rowX = 44;
    const zs = [-48, -32, -16, 0, 16, 32, 48];
    const archMat = stone(0x1a1620, 0.75);
    for (const x of [-rowX, rowX]) {
      zs.forEach((z, i) => {
        const p = pier(34, pierMats);
        p.position.set(x, 0, z);
        p.traverse((o) => {
          if ((o as THREE.Mesh).isMesh) o.castShadow = o.receiveShadow = this.quality === 'high';
        });
        s.add(p);
        const next = zs[i + 1];
        if (next !== undefined) {
          const arch = pointedArch(13.2, 11, 1.1, 2.6, archMat);
          arch.position.set(x, 21, (z + next) / 2);
          arch.rotation.y = Math.PI / 2;
          s.add(arch);
          const upper = pointedArch(13.2, 8, 0.7, 1.6, archMat);
          upper.position.set(x, 33, (z + next) / 2);
          upper.rotation.y = Math.PI / 2;
          s.add(upper);
        }
      });
      // the aisle wall beyond the arches, so the dark has a shape
      const wall = new THREE.Mesh(new THREE.PlaneGeometry(110, 70), stone(0x0e0c12, 0.95));
      wall.position.set(x * 1.45, 35, 0);
      wall.rotation.y = x < 0 ? Math.PI / 2 : -Math.PI / 2;
      s.add(wall);
    }
    // cross arches over the nave, ribs of the vault
    for (const z of zs) {
      const rib = pointedArch(rowX * 2 - 2.6, 22, 0.8, 1.4, archMat);
      rib.position.set(0, 34, z);
      s.add(rib);
    }
    const end = new THREE.Mesh(new THREE.PlaneGeometry(rowX * 2 + 20, 90), stone(0x0f0d14, 0.95));
    end.position.set(0, 45, -60);
    s.add(end);
    // the front wall with the great portal: the way in, so the hall is closed on every side
    const front = new THREE.Mesh(new THREE.PlaneGeometry(rowX * 2 + 20, 90), stone(0x0f0d14, 0.95));
    front.position.set(0, 45, 62);
    front.rotation.y = Math.PI;
    const facade = new THREE.Group();
    this.facade = facade;
    facade.add(front);
    const portal = pointedArch(12, 16, 1.6, 3, archMat);
    portal.position.set(0, 0, 61);
    facade.add(portal);
    const doors = new THREE.Mesh(new THREE.PlaneGeometry(12, 13), new THREE.MeshStandardMaterial({ color: 0x1a1218, roughness: 0.6, metalness: 0.3 }));
    doors.position.set(0, 6.5, 60.9);
    doors.rotation.y = Math.PI;
    facade.add(doors);
    const seamDoor = new THREE.Mesh(new THREE.BoxGeometry(0.08, 13, 0.1), chrome(0.2, C.gold));
    seamDoor.position.set(0, 6.5, 60.8);
    facade.add(seamDoor);
    const fanlight = roseWindow(3.2);
    fanlight.position.set(0, 17.5, 61.4);
    fanlight.rotation.y = Math.PI;
    facade.add(fanlight);
    s.add(facade);
    const rose = roseWindow(12);
    rose.position.set(0, 27, -59.4);
    s.add(rose);
    const roseLight = new THREE.SpotLight(0xd27cff, 160, 140, 0.4, 0.9, 1.6);
    roseLight.position.set(0, 27, -56);
    roseLight.target.position.set(0, 0, 0);
    s.add(roseLight, roseLight.target);

    // light shafts falling from the clerestory, additive and faint
    const shaftTex = canvasTexture(64, 512, (g) => {
      const grd = g.createLinearGradient(0, 0, 0, 512);
      grd.addColorStop(0, 'rgba(255,240,230,0.9)');
      grd.addColorStop(1, 'rgba(255,240,230,0)');
      g.fillStyle = grd;
      g.fillRect(0, 0, 64, 512);
      const side = g.createLinearGradient(0, 0, 64, 0);
      side.addColorStop(0, 'rgba(0,0,0,1)');
      side.addColorStop(0.5, 'rgba(0,0,0,0)');
      side.addColorStop(1, 'rgba(0,0,0,1)');
      g.globalCompositeOperation = 'destination-out';
      g.fillStyle = side;
      g.fillRect(0, 0, 64, 512);
    });
    const shaftMat = new THREE.MeshBasicMaterial({ map: shaftTex, transparent: true, opacity: 0.09, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: false });
    for (const [x, z] of [
      [-30, -36],
      [-30, -6],
      [30, -26],
      [30, 12],
    ] as const) {
      const shaft = new THREE.Mesh(new THREE.PlaneGeometry(7, 70), shaftMat);
      shaft.position.set(x * 0.7, 30, z);
      shaft.rotation.set(0, Math.sign(x) * 0.6, Math.sign(x) * 0.42);
      s.add(shaft);
    }

    // banners on the piers nearest the centre
    const sigils: Array<'spade' | 'diamond' | 'lily'> = ['lily', 'diamond', 'spade', 'diamond'];
    [
      [-rowX + 2.2, -16],
      [rowX - 2.2, -16],
      [-rowX + 2.2, 16],
      [rowX - 2.2, 16],
    ].forEach(([x, z], i) => {
      const b = new THREE.Mesh(
        new THREE.PlaneGeometry(4.2, 12.6, 1, 8),
        new THREE.MeshStandardMaterial({ map: bannerTexture(sigils[i]!), roughness: 0.92, side: THREE.DoubleSide, transparent: true, alphaTest: 0.5 }),
      );
      b.position.set(x!, 15, z!);
      b.rotation.y = x! < 0 ? Math.PI / 2 : -Math.PI / 2;
      s.add(b);
      this.banners.push(b);
    });

    // guardians flanking the far stations
    const bronze = new THREE.MeshStandardMaterial({ color: 0x3a3836, roughness: 0.55, metalness: 0.6 });
    for (const [x, z] of STATUES) {
      const st = statue(bronze);
      st.position.set(x, 0, z);
      st.rotation.y = x < 0 ? 0.35 : -0.35;
      s.add(st);
    }

    // crimson trees in the corners of the floor
    const leafMat = new THREE.MeshStandardMaterial({ roughness: 0.6, color: 0xffffff });
    const bark = new THREE.MeshStandardMaterial({ color: 0x2a1c1c, roughness: 0.9 });
    const planter = stone(0x1a1620, 0.45);
    for (const [k, [x, z]] of TREES.entries()) {
      const sd = 3 + k * 8;
      const t = crimsonTree(sd, leafMat, bark, planter);
      t.position.set(x, 0, z);
      s.add(t);
    }

    // the furnishings: the archive itself, light from above, the way to the Staff
    s.add(archiveRacks());
    for (const [x, y, z, r, n] of [
      [0, 24, 0, 5, 18],
      [0, 22, -30, 3.6, 12],
      [0, 22, 26, 3.6, 12],
    ] as const) {
      const c = chandelier(r, n);
      c.position.set(x, y, z);
      s.add(c);
    }
    s.add(candleStands());
    s.add(lancetWindows(-AISLE_WALL_X), lancetWindows(AISLE_WALL_X));
    s.add(carpet(13, 32.4, 3.4));
    s.add(choir());
    if (this.quality === 'high') {
      this.mists = mist();
      s.add(...this.mists);
    }

    // the great chrome rings hovering on the right, as in the reference
    const bigRing = new THREE.Group();
    const r1 = new THREE.Mesh(new THREE.TorusGeometry(11, 0.45, 16, 160), chrome(0.08));
    const r2 = new THREE.Mesh(new THREE.TorusGeometry(10.2, 0.16, 10, 160), chrome(0.18, C.gold));
    bigRing.add(r1, r2);
    bigRing.position.set(30, 14, -24);
    bigRing.rotation.set(0.5, -0.7, 0.15);
    s.add(bigRing);
    this.rings.push(bigRing);

    // the armillary in the centre
    const arm = armillary();
    s.add(arm.group);
    this.rings.push(...arm.rings);

    // the stations
    const holo = holoTexture();
    for (const d of [...LOOP, 'guard', 'mail-us', 'mail-pl', 'frontoffice', 'pulse'] as Department[]) {
      const st = station(d, halo, holo);
      const p = stationAt(d);
      st.position.copy(p);
      st.lookAt(0, 0, 0);
      st.rotateY(Math.PI);
      s.add(st);
      const label = labelSprite(DEPARTMENT_INFO[d].title);
      label.position.copy(p).add(new THREE.Vector3(0, 5.6, 0));
      s.add(label);
    }

    // drifting petals and dust: the air is never still
    this.petals = this.particles(500, 0xb8303f, 0.32, 1);
    this.dust = this.particles(900, 0xdcd4ff, 0.09, 2);
  }

  private particles(n: number, color: number, size: number, seed: number): THREE.Points {
    const r = rng(seed);
    const pos = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      pos[i * 3] = (r() - 0.5) * 84;
      pos[i * 3 + 1] = r() * 40;
      pos[i * 3 + 2] = (r() - 0.5) * 100;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    const p = new THREE.Points(
      geo,
      new THREE.PointsMaterial({ color, size, sizeAttenuation: true, transparent: true, opacity: seed === 1 ? 0.85 : 0.35, depthWrite: false, map: glowTexture('rgba(255,255,255,1)', 'rgba(255,255,255,0)') }),
    );
    this.scene.add(p);
    return p;
  }

  private setupPost(): void {
    if (this.quality !== 'high') return;
    this.composer = new EffectComposer(this.renderer);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    // only real light sources bloom (flames, lit cases, the rose): a high threshold keeps chrome highlights from flaring
    this.bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.42, 0.5, 0.93);
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());
  }

  resize(w: number, h: number): void {
    this.camera.aspect = w / Math.max(1, h);
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
    this.composer?.setSize(w, h);
  }

  /** Puts the agents at their stations: rebuilt only when who-is-where changes, states update in place. */
  setFigures(list: FigureState[]): void {
    const seen = new Set<number>();
    const byDep = new Map<Department, FigureState[]>();
    for (const f of list) byDep.set(f.department, [...(byDep.get(f.department) ?? []), f]);
    for (const [dep, members] of byDep) {
      const center = stationAt(dep);
      const facing = Math.atan2(-center.x, -center.z);
      const perRow = dep === 'core' ? members.length : 4;
      members.forEach((st, i) => {
        seen.add(st.id);
        let fig = this.figures.get(st.id);
        if (!fig || fig.state.department !== st.department) {
          if (fig) this.figureLayer.remove(fig.root);
          fig = this.makeFigure(st);
          this.figures.set(st.id, fig);
          this.figureLayer.add(fig.root);
        }
        fig.state = st;
        if (dep === 'core') {
          // the Staff stands round the armillary on its first tier: Llivel and the Eye in front, facing the hall
          const rest = members.filter((m) => m.slug !== 'llivel' && m.slug !== 'eye');
          const a =
            st.slug === 'llivel'
              ? Math.PI / 2 + 0.42
              : st.slug === 'eye'
                ? Math.PI / 2 - 0.42
                : -Math.PI / 2 + ((rest.indexOf(st) + 0.5) / Math.max(1, rest.length) - 0.5) * Math.PI * 1.2;
          fig.root.position.set(Math.cos(a) * 6.6, 0.5, Math.sin(a) * 6.6);
          fig.root.rotation.y = st.slug === 'llivel' || st.slug === 'eye' ? 0 : Math.atan2(Math.cos(a), Math.sin(a));
        } else {
          const row = Math.floor(i / perRow);
          const inRow = Math.min(perRow, members.length - row * perRow);
          const col = i % perRow;
          const local = new THREE.Vector3((col - (inRow - 1) / 2) * 1.6, 0.5, -0.4 + row * 1.7);
          local.applyAxisAngle(new THREE.Vector3(0, 1, 0), facing);
          fig.root.position.copy(center).add(local);
          fig.root.rotation.y = facing + Math.PI;
        }
      });
    }
    for (const [id, fig] of this.figures) {
      if (!seen.has(id)) {
        this.figureLayer.remove(fig.root);
        this.figures.delete(id);
      }
    }
  }

  private makeFigure(st: FigureState): Fig {
    const root = new THREE.Group();
    const rig = st.slug === 'llivel' ? buildLlivel() : st.slug === 'eye' ? buildEye() : null;
    const body = rig ? rig.root : figure(this.figMat);
    // Llivel and the Eye stand a head taller than the workers
    if (rig) body.scale.setScalar(1.15);
    root.add(body);
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.5, 0.62, 40), new THREE.MeshBasicMaterial({ color: RING_IDLE, transparent: true, opacity: 0.5, depthWrite: false }));
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.03;
    root.add(ring);
    const beam = new THREE.Mesh(
      new THREE.CylinderGeometry(0.04, 0.09, 5, 6, 1, true),
      new THREE.MeshBasicMaterial({ color: RING_BUSY, transparent: true, opacity: 0.35, blending: THREE.AdditiveBlending, depthWrite: false }),
    );
    beam.position.y = 4.4;
    beam.visible = false;
    root.add(beam);
    root.traverse((o) => {
      o.userData.agentId = st.id;
    });
    return { root, rig, ring, beam, state: st, phase: Math.random() * Math.PI * 2 };
  }

  setPicked(id: number | null, glide: boolean): void {
    this.picked = id;
    if (!glide || id === null) return;
    const fig = this.figures.get(id);
    if (!fig) return;
    const target = fig.root.position.clone().setY(1.4);
    const offset = this.camera.position.clone().sub(this.controls.target).normalize().multiplyScalar(22);
    this.glideTo = { target, pos: target.clone().add(offset), t: 0 };
  }

  /** The agent under the pointer, if any (normalised device coordinates). */
  pick(ndc: THREE.Vector2): number | null {
    this.raycaster.setFromCamera(ndc, this.camera);
    const hit = this.raycaster.intersectObjects(this.figureLayer.children, true)[0];
    const id = hit?.object.userData.agentId as number | undefined;
    return id ?? null;
  }

  /** Screen position of an agent's head, for the name tag. */
  screenOf(id: number, w: number, h: number): { x: number; y: number } | null {
    const fig = this.figures.get(id);
    if (!fig) return null;
    const p = fig.root.position.clone().setY(2.4).project(this.camera);
    if (p.z > 1) return null;
    return { x: ((p.x + 1) / 2) * w, y: ((1 - p.y) / 2) * h };
  }

  /** Azimuth of the camera in degrees, for the corner readout. */
  azimuth(): number {
    const a = (this.controls.getAzimuthalAngle() * 180) / Math.PI;
    return (a + 360) % 360;
  }

  /** Builds (or rebuilds) the owner's figure from his avatar settings, keeping where it stands. */
  setAvatar(cfg: AvatarConfig): void {
    if (this.player) {
      this.scene.remove(this.player.root);
      disposeRig(this.player.root);
    }
    if (this.playerTag) {
      this.scene.remove(this.playerTag);
      this.playerTag.material.map?.dispose();
      this.playerTag.material.dispose();
    }
    this.player = buildPlayer(cfg);
    this.player.root.position.copy(this.playerPos);
    this.player.root.rotation.y = this.playerHeading;
    this.scene.add(this.player.root);
    this.playerTag = labelSprite(cfg.name);
    this.playerTag.scale.set(2.6, 0.49, 1);
    this.scene.add(this.playerTag);
  }

  setKeys(k: MoveKeys): void {
    this.keys = k;
  }

  /** follow = the camera is tied to the owner's figure; free = the overview, his figure stays where it is. */
  setMode(m: CameraMode): void {
    if (m === this.mode) return;
    this.mode = m;
    if (m === 'follow') {
      const back = new THREE.Vector3(Math.sin(this.playerHeading), 0, Math.cos(this.playerHeading)).multiplyScalar(-9);
      const target = this.playerPos.clone().setY(this.playerPos.y + 1.7);
      this.glideTo = { target, pos: target.clone().add(back).setY(target.y + 4.5), t: 0 };
      this.controls.minDistance = 3;
    } else {
      this.controls.minDistance = 14;
      this.glideTo = { target: new THREE.Vector3(0, 5, 6), pos: new THREE.Vector3(-5, 36, 84), t: 0 };
    }
    this.onMode?.(m);
  }

  get cameraMode(): CameraMode {
    return this.mode;
  }

  onModeChange(cb: (m: CameraMode) => void): void {
    this.onMode = cb;
  }

  /** A close look at the owner's figure from the front, for the avatar editor. */
  focusPlayer(): void {
    const front = new THREE.Vector3(Math.sin(this.playerHeading), 0, Math.cos(this.playerHeading)).multiplyScalar(5.5);
    const target = this.playerPos.clone().setY(this.playerPos.y + 1.3);
    this.mode = 'follow';
    this.controls.minDistance = 3;
    this.glideTo = { target, pos: target.clone().add(front).setY(target.y + 0.9), t: 0 };
    this.onMode?.('follow');
  }

  /** WASD relative to where the camera looks; Shift runs. When tied, the camera moves with the figure. */
  private walk(dt: number, t: number): void {
    if (!this.player) return;
    const k = this.keys;
    const fwd = new THREE.Vector3();
    this.camera.getWorldDirection(fwd);
    fwd.y = 0;
    fwd.normalize();
    const right = new THREE.Vector3(-fwd.z, 0, fwd.x);
    const dir = new THREE.Vector3();
    if (k.f) dir.add(fwd);
    if (k.b) dir.sub(fwd);
    if (k.r) dir.add(right);
    if (k.l) dir.sub(right);
    const moving = dir.lengthSq() > 0;
    const want = moving ? (k.run ? 11 : 5.5) : 0;
    this.playerSpeed += (want - this.playerSpeed) * Math.min(1, dt * 8);
    const before = this.playerPos.clone();
    if (moving) {
      if (this.mode !== 'follow') this.setMode('follow');
      dir.normalize();
      const targetHeading = Math.atan2(dir.x, dir.z);
      let dh = targetHeading - this.playerHeading;
      dh = Math.atan2(Math.sin(dh), Math.cos(dh));
      this.playerHeading += dh * Math.min(1, dt * 10);
    }
    if (this.playerSpeed > 0.01) {
      const step = new THREE.Vector3(Math.sin(this.playerHeading), 0, Math.cos(this.playerHeading)).multiplyScalar(this.playerSpeed * dt);
      const [x, z] = resolveMove(this.playerPos.x + step.x, this.playerPos.z + step.z);
      this.playerPos.x = x;
      this.playerPos.z = z;
    }
    const floor = floorAt(this.playerPos.x, this.playerPos.z);
    this.playerPos.y += (floor - this.playerPos.y) * Math.min(1, dt * 14);
    this.player.root.position.copy(this.playerPos);
    this.player.root.rotation.y = this.playerHeading;
    animateRig(this.player, t, this.playerSpeed / 5.5);
    if (this.playerTag) this.playerTag.position.set(this.playerPos.x, this.playerPos.y + 2.75, this.playerPos.z);
    if (this.mode === 'follow') {
      const delta = this.playerPos.clone().sub(before);
      this.camera.position.add(delta);
      this.controls.target.add(delta);
      if (this.glideTo) {
        this.glideTo.target.add(delta);
        this.glideTo.pos.add(delta);
      }
    }
  }

  frame(): void {
    if (this.disposed) return;
    this.clock.update();
    const dt = Math.min(this.clock.getDelta(), 0.05);
    const t = this.clock.getElapsed();
    this.rings.forEach((r, i) => {
      if (i === 0) r.rotation.z += dt * 0.03;
      else r.rotation.y += dt * (0.1 + i * 0.04) * (i % 2 ? 1 : -1);
    });
    this.banners.forEach((b, i) => {
      b.rotation.x = Math.sin(t * 0.6 + i) * 0.025;
    });
    if (this.petals) {
      const a = this.petals.geometry.getAttribute('position') as THREE.BufferAttribute;
      for (let i = 0; i < a.count; i++) {
        let y = a.getY(i) - dt * (0.6 + (i % 7) * 0.08);
        if (y < 0) y = 40;
        a.setY(i, y);
        a.setX(i, a.getX(i) + Math.sin(t * 0.7 + i) * dt * 0.4);
      }
      a.needsUpdate = true;
    }
    if (this.dust) this.dust.rotation.y += dt * 0.004;
    this.mists.forEach((m, i) => {
      m.position.x += Math.sin(t * 0.05 + i) * dt * 0.6;
      m.rotation.z += dt * 0.004 * (i % 2 ? 1 : -1);
    });
    this.walk(dt, t);
    for (const fig of this.figures.values()) {
      const { busy, waiting } = fig.state;
      const picked = this.picked === fig.state.id;
      const color = picked ? RING_PICK : busy ? RING_BUSY : waiting ? RING_WAIT : RING_IDLE;
      fig.ring.material.color.copy(color);
      fig.ring.material.opacity = picked ? 0.95 : busy ? 0.6 + Math.sin(t * 4 + fig.phase) * 0.3 : waiting ? 0.75 : 0.32;
      fig.beam.visible = busy || waiting;
      (fig.beam.material as THREE.MeshBasicMaterial).color.copy(busy ? RING_BUSY : RING_WAIT);
      if (fig.rig) {
        animateRig(fig.rig, t + fig.phase, 0);
        if (fig.rig.orbit) fig.rig.orbit.rotation.y = t * (busy ? 1.4 : 0.4);
        if (fig.rig.iris) {
          // the Eye looks at the owner's figure when he walks, at the viewer otherwise
          const head = fig.rig.iris.parent!;
          const look = this.mode === 'follow' ? this.playerPos.clone().setY(this.playerPos.y + 1.8) : this.camera.position;
          head.lookAt(look);
        }
        continue;
      }
      const body = fig.root.children[0]!;
      body.position.y = busy ? Math.abs(Math.sin(t * 2.2 + fig.phase)) * 0.08 : 0;
      const head = body.getObjectByName('head');
      if (head) head.rotation.y = busy ? Math.sin(t * 1.3 + fig.phase) * 0.5 : Math.sin(t * 0.3 + fig.phase) * 0.15;
    }
    if (this.glideTo) {
      const g = this.glideTo;
      g.t = Math.min(1, g.t + dt * 1.6);
      const k = 1 - Math.pow(1 - g.t, 3);
      this.controls.target.lerp(g.target, k * 0.25);
      this.camera.position.lerp(g.pos, k * 0.25);
      if (g.t >= 1) this.glideTo = null;
    }
    this.controls.update();
    if (this.facade) this.facade.visible = this.camera.position.z < 60.5;
    if (this.composer) this.composer.render();
    else this.renderer.render(this.scene, this.camera);
  }

  dispose(): void {
    this.disposed = true;
    this.onMode = null;
    this.controls.dispose();
    this.scene.traverse((o) => {
      const m = o as THREE.Mesh;
      m.geometry?.dispose();
      const mats = Array.isArray(m.material) ? m.material : m.material ? [m.material] : [];
      for (const mat of mats) {
        for (const v of Object.values(mat)) if (v instanceof THREE.Texture) v.dispose();
        mat.dispose();
      }
    });
    this.reflector?.dispose();
    this.composer?.dispose();
    this.scene.environment?.dispose();
    this.renderer.dispose();
  }
}
