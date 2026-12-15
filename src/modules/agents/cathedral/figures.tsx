import * as THREE from 'three';
import type { AvatarConfig } from './avatar';

/**
 * The people of the cathedral: the owner's own figure (built from his avatar settings, with a walk), Llivel and
 * the Eye (their own forms, not the agents' mannequins). Everything from primitives so it ships with the app.
 * (.tsx although it has no JSX: plain .ts in src/modules is type-checked as main-process code, without the DOM.)
 */

const phys = (color: number, metalness: number, roughness: number, extra: THREE.MeshPhysicalMaterialParameters = {}): THREE.MeshPhysicalMaterial =>
  new THREE.MeshPhysicalMaterial({ color, metalness, roughness, clearcoat: 0.6, clearcoatRoughness: 0.12, ...extra });

const FINISH: Record<AvatarConfig['finish'], () => THREE.MeshPhysicalMaterial> = {
  chrome: () => phys(0xe8ecf1, 1, 0.1),
  onyx: () => phys(0x15131a, 0.35, 0.22, { sheen: 0.4, sheenColor: new THREE.Color(0x6a5a8a) }),
  gold: () => phys(0xd9b27a, 1, 0.2),
  pearl: () => phys(0xefe9f2, 0.15, 0.25, { iridescence: 0.8, iridescenceIOR: 1.6 }),
};

/** An extruded flat sigil (spade, diamond, crown) for chests, shoulders and the air above heads. */
export function sigilMesh(kind: 'spade' | 'diamond' | 'crown', size: number, mat: THREE.Material): THREE.Mesh {
  const s = new THREE.Shape();
  if (kind === 'diamond') {
    s.moveTo(0, size);
    s.lineTo(size * 0.62, 0);
    s.lineTo(0, -size);
    s.lineTo(-size * 0.62, 0);
    s.closePath();
  } else if (kind === 'crown') {
    s.moveTo(-size, -size * 0.5);
    s.lineTo(size, -size * 0.5);
    s.lineTo(size, size * 0.35);
    s.lineTo(size * 0.5, 0);
    s.lineTo(0, size * 0.7);
    s.lineTo(-size * 0.5, 0);
    s.lineTo(-size, size * 0.35);
    s.closePath();
  } else {
    // spade: two lobes and a point, with a short stem
    s.moveTo(0, size);
    s.bezierCurveTo(size * 0.2, size * 0.55, size * 1.05, size * 0.2, size * 0.75, -size * 0.35);
    s.bezierCurveTo(size * 0.55, -size * 0.65, size * 0.15, -size * 0.55, size * 0.08, -size * 0.25);
    s.lineTo(size * 0.3, -size);
    s.lineTo(-size * 0.3, -size);
    s.lineTo(-size * 0.08, -size * 0.25);
    s.bezierCurveTo(-size * 0.15, -size * 0.55, -size * 0.55, -size * 0.65, -size * 0.75, -size * 0.35);
    s.bezierCurveTo(-size * 1.05, size * 0.2, -size * 0.2, size * 0.55, 0, size);
  }
  const geo = new THREE.ExtrudeGeometry(s, { depth: size * 0.18, bevelEnabled: true, bevelSize: size * 0.05, bevelThickness: size * 0.05, bevelSegments: 2, curveSegments: 16 });
  geo.center();
  return new THREE.Mesh(geo, mat);
}

/** A robe or gown: a lathe from the waist to the floor, flared at the hem. */
function gown(top: number, waistR: number, hemR: number, mat: THREE.Material, segments = 32): THREE.Mesh {
  const pts: THREE.Vector2[] = [];
  for (let i = 0; i <= 12; i++) {
    const t = i / 12;
    pts.push(new THREE.Vector2(waistR + (hemR - waistR) * Math.pow(t, 1.6), top * (1 - t)));
  }
  const m = new THREE.Mesh(new THREE.LatheGeometry(pts, segments), mat);
  m.castShadow = true;
  return m;
}

export interface Rig {
  root: THREE.Group;
  /** limbs swing around these pivots while walking */
  armL: THREE.Object3D;
  armR: THREE.Object3D;
  legL: THREE.Object3D;
  legR: THREE.Object3D;
  body: THREE.Object3D;
  cape: THREE.Object3D | null;
  floater: THREE.Object3D | null;
}

/** The owner's figure, from the avatar settings. */
export function buildPlayer(cfg: AvatarConfig): Rig {
  const mat = FINISH[cfg.finish]();
  const accent = new THREE.Color(cfg.accent);
  const accentMat = new THREE.MeshPhysicalMaterial({ color: accent, emissive: accent, emissiveIntensity: 0.9, metalness: 0.4, roughness: 0.3 });
  const cloth = new THREE.MeshStandardMaterial({ color: cfg.finish === 'pearl' ? 0x2a2433 : 0x0d0b10, roughness: 0.85, side: THREE.DoubleSide });
  const w = cfg.build === 'slim' ? 0.86 : cfg.build === 'broad' ? 1.2 : 1;

  const root = new THREE.Group();
  const body = new THREE.Group();
  root.add(body);
  body.scale.setScalar(cfg.height);

  const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.27 * w, 0.62, 6, 14), mat);
  torso.position.y = 1.2;
  torso.scale.set(1, 1, 0.72);
  torso.castShadow = true;
  body.add(torso);
  const pelvis = new THREE.Mesh(new THREE.SphereGeometry(0.24 * w, 14, 10), mat);
  pelvis.position.y = 0.82;
  pelvis.scale.set(1, 0.6, 0.75);
  body.add(pelvis);
  // a glowing seam down the chest in the accent colour
  const seam = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.5, 0.02), accentMat);
  seam.position.set(0, 1.25, 0.2);
  body.add(seam);

  const limb = (len: number, r: number, x: number, y: number): THREE.Object3D => {
    const pivot = new THREE.Group();
    pivot.position.set(x, y, 0);
    const m = new THREE.Mesh(new THREE.CapsuleGeometry(r, len, 4, 10), mat);
    m.position.y = -len / 2 - r;
    m.castShadow = true;
    pivot.add(m);
    body.add(pivot);
    return pivot;
  };
  const armL = limb(0.6, 0.075 * w, -0.36 * w, 1.52);
  const armR = limb(0.6, 0.075 * w, 0.36 * w, 1.52);
  const legL = limb(0.66, 0.1 * w, -0.13 * w, 0.82);
  const legR = limb(0.66, 0.1 * w, 0.13 * w, 0.82);

  // the head and what covers it
  const headY = 1.86;
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.19, 20, 16), mat);
  head.scale.set(0.92, 1.12, 0.98);
  head.position.y = headY;
  body.add(head);
  if (cfg.head === 'hood') {
    // open at the front (+z is phi = π/2), so the face stays a dark hollow with the eyes in it
    const hood = new THREE.Mesh(new THREE.SphereGeometry(0.27, 20, 16, Math.PI * 0.78, Math.PI * 1.44, 0, Math.PI * 0.72), cloth);
    hood.position.set(0, headY + 0.02, -0.02);
    hood.rotation.x = -0.35;
    body.add(hood);
    const shade = new THREE.Mesh(new THREE.CircleGeometry(0.16, 20), new THREE.MeshBasicMaterial({ color: 0x000000 }));
    shade.position.set(0, headY - 0.02, 0.17);
    body.add(shade);
    const eyes = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.015, 0.01), accentMat);
    eyes.position.set(0, headY + 0.01, 0.18);
    body.add(eyes);
  } else if (cfg.head === 'helm') {
    const helm = new THREE.Mesh(new THREE.CylinderGeometry(0.21, 0.2, 0.36, 8), mat);
    helm.position.y = headY + 0.02;
    body.add(helm);
    const visor = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.035, 0.05), accentMat);
    visor.position.set(0, headY + 0.02, 0.19);
    body.add(visor);
  } else if (cfg.head === 'mask') {
    const mask = new THREE.Mesh(new THREE.SphereGeometry(0.2, 20, 14, -Math.PI / 2, Math.PI, 0, Math.PI), phys(0xe8ecf1, 1, 0.06));
    mask.position.set(0, headY, 0.03);
    mask.scale.set(0.95, 1.15, 0.75);
    body.add(mask);
    for (const x of [-0.07, 0.07]) {
      const e = new THREE.Mesh(new THREE.SphereGeometry(0.025, 8, 6), accentMat);
      e.position.set(x, headY + 0.03, 0.18);
      body.add(e);
    }
  }

  if (cfg.coat !== 'none') {
    const len = cfg.coat === 'long' ? 1.0 : 0.5;
    const coat = gown(len, 0.25 * w, (cfg.coat === 'long' ? 0.5 : 0.36) * w, cloth, 24);
    coat.position.y = 1.02 - len;
    body.add(coat);
    const collar = new THREE.Mesh(new THREE.TorusGeometry(0.2 * w, 0.045, 8, 20), cloth);
    collar.rotation.x = Math.PI / 2;
    collar.position.y = 1.6;
    body.add(collar);
  }

  let cape: THREE.Object3D | null = null;
  if (cfg.cape) {
    const pivot = new THREE.Group();
    pivot.position.set(0, 1.6, -0.2);
    const geo = new THREE.PlaneGeometry(0.75 * w, 1.45, 1, 6);
    geo.translate(0, -0.72, 0);
    const c = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: accent.clone().multiplyScalar(0.35), roughness: 0.8, side: THREE.DoubleSide }));
    c.castShadow = true;
    pivot.add(c);
    pivot.rotation.x = 0.08;
    body.add(pivot);
    cape = pivot;
  }

  let floater: THREE.Object3D | null = null;
  if (cfg.sigil !== 'none') {
    const s = sigilMesh(cfg.sigil, 0.13, phys(0xe8ecf1, 1, 0.08, { emissive: accent, emissiveIntensity: 0.25 }));
    s.position.set(0.42, 2.15, -0.1);
    s.userData.baseY = 2.15;
    body.add(s);
    floater = s;
  }

  return { root, armL, armR, legL, legR, body, cape, floater };
}

/** Llivel: a slender figure in an onyx gown with chrome, silver hair down the back, a chrome spade turning above. */
export function buildLlivel(): Rig {
  const chrome = phys(0xe8ecf1, 1, 0.08);
  const onyx = phys(0x0e0c12, 0.4, 0.18, { sheen: 0.6, sheenColor: new THREE.Color(0x7a5ab0) });
  const violet = new THREE.MeshBasicMaterial({ color: 0xb48cff });
  const root = new THREE.Group();
  const body = new THREE.Group();
  root.add(body);

  const dress = gown(1.25, 0.17, 0.62, onyx, 40);
  body.add(dress);
  const bodice = new THREE.Mesh(new THREE.CapsuleGeometry(0.19, 0.42, 6, 14), onyx);
  bodice.position.y = 1.5;
  bodice.scale.set(1, 1, 0.75);
  body.add(bodice);
  const belt = new THREE.Mesh(new THREE.TorusGeometry(0.18, 0.025, 8, 28), chrome);
  belt.rotation.x = Math.PI / 2;
  belt.position.y = 1.25;
  body.add(belt);
  const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.07, 0.16, 10), chrome);
  neck.position.y = 1.86;
  body.add(neck);
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.16, 24, 18), chrome);
  head.scale.set(0.88, 1.12, 0.95);
  head.position.y = 2.04;
  body.add(head);
  // a thin violet line of eyes: she watches, calmly
  const eyes = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.012, 0.01), violet);
  eyes.position.set(0, 2.06, 0.15);
  body.add(eyes);
  // hair: silver strands falling down the back
  const hairMat = phys(0xcfd5dd, 1, 0.22);
  for (let i = 0; i < 11; i++) {
    const a = -0.9 + (i / 10) * 1.8;
    const x0 = Math.sin(a) * 0.15;
    const z0 = -Math.cos(a) * 0.12;
    const curve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(x0 * 0.6, 2.2, z0 * 0.6),
      new THREE.Vector3(x0 * 1.2, 2.05, z0 * 1.4),
      new THREE.Vector3(x0 * 1.4, 1.7, z0 * 1.7 - 0.04),
      new THREE.Vector3(x0 * 1.2, 1.25 - Math.abs(a) * 0.1, z0 * 1.6 - 0.08),
    ]);
    const strand = new THREE.Mesh(new THREE.TubeGeometry(curve, 16, 0.025, 5), hairMat);
    body.add(strand);
  }
  const limb = (x: number): THREE.Object3D => {
    const pivot = new THREE.Group();
    pivot.position.set(x, 1.7, 0);
    const m = new THREE.Mesh(new THREE.CapsuleGeometry(0.05, 0.56, 4, 8), chrome);
    m.position.y = -0.33;
    pivot.add(m);
    body.add(pivot);
    return pivot;
  };
  const armL = limb(-0.24);
  const armR = limb(0.24);
  armL.rotation.z = -0.12;
  armR.rotation.z = 0.12;
  // the halo and the spade
  const halo = new THREE.Mesh(new THREE.TorusGeometry(0.3, 0.012, 6, 48), chrome);
  halo.position.set(0, 2.18, -0.16);
  body.add(halo);
  const spade = sigilMesh('spade', 0.2, phys(0xe8ecf1, 1, 0.05, { emissive: new THREE.Color(0x6a40c0), emissiveIntensity: 0.35 }));
  spade.position.set(0, 2.75, 0);
  spade.userData.baseY = 2.75;
  body.add(spade);
  const glow = new THREE.PointLight(0xa070ff, 2.5, 5, 2);
  glow.position.set(0, 2.6, 0.4);
  body.add(glow);
  return { root, armL, armR, legL: new THREE.Group(), legR: new THREE.Group(), body, cape: null, floater: spade };
}

/** The Eye: a tall robed watcher whose head is a chrome sphere with one blue iris; three rings orbit it. */
export function buildEye(): Rig & { iris: THREE.Object3D; orbit: THREE.Object3D } {
  const chrome = phys(0xe8ecf1, 1, 0.07);
  const robeMat = phys(0x101318, 0.3, 0.5, { sheen: 0.5, sheenColor: new THREE.Color(0x4a6a90) });
  const blue = new THREE.MeshBasicMaterial({ color: 0x7fb2ff });
  const root = new THREE.Group();
  const body = new THREE.Group();
  root.add(body);
  const robe = gown(1.7, 0.2, 0.58, robeMat, 36);
  body.add(robe);
  const chest = new THREE.Mesh(new THREE.CapsuleGeometry(0.24, 0.4, 6, 14), robeMat);
  chest.position.y = 1.9;
  chest.scale.set(1.1, 1, 0.8);
  body.add(chest);
  const mantle = new THREE.Mesh(new THREE.ConeGeometry(0.5, 0.45, 24, 1, true), robeMat);
  mantle.position.y = 2.05;
  body.add(mantle);
  const head = new THREE.Group();
  head.position.y = 2.62;
  body.add(head);
  const ball = new THREE.Mesh(new THREE.SphereGeometry(0.3, 32, 24), chrome);
  head.add(ball);
  const iris = new THREE.Group();
  const ring = new THREE.Mesh(new THREE.RingGeometry(0.07, 0.13, 32), blue);
  ring.position.z = 0.301;
  const pupil = new THREE.Mesh(new THREE.CircleGeometry(0.06, 24), new THREE.MeshBasicMaterial({ color: 0x02040a }));
  pupil.position.z = 0.302;
  iris.add(ring, pupil);
  head.add(iris);
  const orbit = new THREE.Group();
  for (let i = 0; i < 3; i++) {
    const r = new THREE.Mesh(new THREE.TorusGeometry(0.45 + i * 0.08, 0.008, 6, 64), i === 1 ? blue : chrome);
    r.rotation.set(Math.PI / 2 + i * 0.5, i * 0.7, 0);
    orbit.add(r);
  }
  head.add(orbit);
  const glow = new THREE.PointLight(0x7fb2ff, 2.5, 5, 2);
  glow.position.set(0, 2.6, 0.6);
  body.add(glow);
  return { root, armL: new THREE.Group(), armR: new THREE.Group(), legL: new THREE.Group(), legR: new THREE.Group(), body, cape: null, floater: null, iris, orbit };
}

/** One step of the walk: swing limbs and the cape by speed (0 = standing still, breathing only). */
export function animateRig(rig: Rig, t: number, speed: number): void {
  const swing = Math.sin(t * (6 + speed * 3)) * Math.min(1, speed) * 0.7;
  rig.armL.rotation.x = swing;
  rig.armR.rotation.x = -swing;
  rig.legL.rotation.x = -swing;
  rig.legR.rotation.x = swing;
  rig.body.position.y = Math.abs(Math.sin(t * (6 + speed * 3))) * 0.05 * Math.min(1, speed) + Math.sin(t * 1.6) * 0.008;
  if (rig.cape) rig.cape.rotation.x = 0.08 + Math.min(1, speed) * 0.45 + Math.sin(t * 5) * 0.03 * Math.min(1, speed);
  if (rig.floater) {
    rig.floater.rotation.y = t * 0.9;
    const base = (rig.floater.userData.baseY as number | undefined) ?? 2.15;
    rig.floater.position.y += (base + Math.sin(t * 1.4) * 0.05 - rig.floater.position.y) * 0.1;
  }
}

/** Frees what a rig owns. */
export function disposeRig(root: THREE.Object3D): void {
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    m.geometry?.dispose();
    const mats = Array.isArray(m.material) ? m.material : m.material ? [m.material] : [];
    for (const mat of mats) mat.dispose();
  });
}
