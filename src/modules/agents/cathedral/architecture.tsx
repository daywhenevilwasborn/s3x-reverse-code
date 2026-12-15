import * as THREE from 'three';
import type { Department } from '../contract';
import { rng, glowTexture } from './textures';

// The stonework of the cathedral: its palette and materials, the piers and pointed arches, the rose window, statues,
// the crimson trees, lamps, the armillary sphere and a department's station. Built from primitives in code.
// (.tsx for the same reason as world.tsx: it is screen code, with the DOM.)

export const C = {
  void: 0x07060b,
  stone: 0x16131c,
  stoneLight: 0x2a2530,
  violet: 0x3b1a52,
  gold: 0xc9a46a,
  warm: 0xffb26b,
  red: 0xc2585f,
  leaf: 0x8e1f33,
  chrome: 0xe8ecf1,
};

export const chrome = (roughness = 0.12, color = C.chrome): THREE.MeshPhysicalMaterial =>
  new THREE.MeshPhysicalMaterial({ color, metalness: 1, roughness, clearcoat: 0.5, clearcoatRoughness: 0.1, envMapIntensity: 1.1 });

export const stone = (color = C.stone, roughness = 0.82): THREE.MeshStandardMaterial => new THREE.MeshStandardMaterial({ color, roughness, metalness: 0.05 });


/** A clustered gothic pier: a core shaft ringed by thin colonnettes, a plinth and a capital. */
export function pier(height: number, mats: { stone: THREE.Material; trim: THREE.Material }): THREE.Group {
  const g = new THREE.Group();
  const core = new THREE.Mesh(new THREE.CylinderGeometry(1.25, 1.35, height, 16), mats.stone);
  core.position.y = height / 2;
  g.add(core);
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    const c = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.36, height, 10), mats.stone);
    c.position.set(Math.cos(a) * 1.35, height / 2, Math.sin(a) * 1.35);
    g.add(c);
  }
  const plinth = new THREE.Mesh(new THREE.CylinderGeometry(2.2, 2.5, 1.6, 8), mats.stone);
  plinth.position.y = 0.8;
  g.add(plinth);
  const band = new THREE.Mesh(new THREE.TorusGeometry(2.0, 0.08, 6, 32), mats.trim);
  band.rotation.x = Math.PI / 2;
  band.position.y = 1.65;
  g.add(band);
  const cap = new THREE.Mesh(new THREE.CylinderGeometry(2.1, 1.5, 1.2, 8), mats.stone);
  cap.position.y = height * 0.62;
  g.add(cap);
  return g;
}

/** A pointed (two-centred) arch as a band, extruded. span = clear width, rise = how far the point climbs. */
export function pointedArch(span: number, rise: number, thick: number, depth: number, mat: THREE.Material): THREE.Mesh {
  const outer = new THREE.Shape();
  const s = span / 2 + thick;
  outer.moveTo(-s, 0);
  outer.quadraticCurveTo(-s, rise * 0.9, 0, rise + thick);
  outer.quadraticCurveTo(s, rise * 0.9, s, 0);
  // back along the inner curve: the arch is one U-shaped band, no hole touching the outline
  const h = span / 2;
  outer.lineTo(h, 0);
  outer.quadraticCurveTo(h, rise * 0.9, 0, rise);
  outer.quadraticCurveTo(-h, rise * 0.9, -h, 0);
  outer.lineTo(-s, 0);
  const geo = new THREE.ExtrudeGeometry(outer, { depth, bevelEnabled: false, curveSegments: 18 });
  geo.translate(0, 0, -depth / 2);
  return new THREE.Mesh(geo, mat);
}

/** The rose window at the far end: tracery in stone over a violet-red glow that the bloom picks up. */
export function roseWindow(radius: number): THREE.Group {
  const g = new THREE.Group();
  const glass = new THREE.Mesh(
    new THREE.CircleGeometry(radius, 48),
    new THREE.MeshBasicMaterial({ map: glowTexture('rgba(255,196,232,1)', 'rgba(70,18,96,1)'), color: 0xa58ab8, fog: false }),
  );
  g.add(glass);
  const trace = stone(0x1a1620, 0.7);
  const ring = (r: number, w: number) => {
    const m = new THREE.Mesh(new THREE.TorusGeometry(r, w, 8, 64), trace);
    m.position.z = 0.2;
    g.add(m);
  };
  ring(radius, 0.55);
  ring(radius * 0.62, 0.3);
  ring(radius * 0.22, 0.28);
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * Math.PI * 2;
    const bar = new THREE.Mesh(new THREE.BoxGeometry(0.22, radius * 0.78, 0.3), trace);
    bar.position.set(Math.cos(a) * radius * 0.6, Math.sin(a) * radius * 0.6, 0.2);
    bar.rotation.z = a - Math.PI / 2;
    g.add(bar);
    const petal = new THREE.Mesh(new THREE.TorusGeometry(radius * 0.13, 0.12, 6, 20), trace);
    petal.position.set(Math.cos(a) * radius * 0.81, Math.sin(a) * radius * 0.81, 0.2);
    g.add(petal);
  }
  return g;
}

/** A hooded statue holding a staff, the grey guardians of the reference. Kept simple: they live in the fog. */
export function statue(mat: THREE.Material): THREE.Group {
  const g = new THREE.Group();
  const robe = new THREE.Mesh(new THREE.CylinderGeometry(0.7, 1.9, 7.5, 14, 1, true), mat);
  robe.position.y = 3.75 + 3;
  g.add(robe);
  const shoulders = new THREE.Mesh(new THREE.SphereGeometry(1.0, 16, 12, 0, Math.PI * 2, 0, Math.PI / 2), mat);
  shoulders.scale.set(1.15, 0.7, 0.95);
  shoulders.position.y = 10.4;
  g.add(shoulders);
  const hood = new THREE.Mesh(new THREE.SphereGeometry(0.75, 16, 14), mat);
  hood.scale.set(0.95, 1.2, 1);
  hood.position.y = 11.3;
  g.add(hood);
  const staff = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, 9, 6), mat);
  staff.position.set(1.15, 7.5, 0.6);
  g.add(staff);
  const ped = new THREE.Mesh(new THREE.BoxGeometry(4.4, 3, 4.4), stone(0x1b1822));
  ped.position.y = 1.5;
  g.add(ped);
  return g;
}

/** A crimson tree in an octagonal planter: a twisting trunk and a crown of instanced leaves. */
export function crimsonTree(seed: number, leafMat: THREE.Material, barkMat: THREE.Material, planterMat: THREE.Material): THREE.Group {
  const r = rng(seed);
  const g = new THREE.Group();
  const planter = new THREE.Mesh(new THREE.CylinderGeometry(3.3, 3, 1.8, 8), planterMat);
  planter.position.y = 0.9;
  g.add(planter);
  const pts = [new THREE.Vector3(0, 1.6, 0)];
  for (let i = 1; i <= 5; i++) pts.push(new THREE.Vector3((r() - 0.5) * 1.6, 1.6 + i * 1.1, (r() - 0.5) * 1.6));
  const trunk = new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 24, 0.32, 8), barkMat);
  g.add(trunk);
  const top = pts[pts.length - 1]!;
  const count = 700;
  const leaves = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(0.22, 0), leafMat, count);
  const m = new THREE.Matrix4();
  const col = new THREE.Color();
  for (let i = 0; i < count; i++) {
    const blob = Math.floor(r() * 5);
    const cx = top.x + Math.cos(blob * 1.3) * 1.8;
    const cz = top.z + Math.sin(blob * 1.3) * 1.8;
    const cy = top.y - 0.4 + (blob % 2) * 0.9;
    const u = r() * Math.PI * 2;
    const v = Math.acos(2 * r() - 1);
    const rad = 1.4 * Math.cbrt(r());
    m.makeRotationFromEuler(new THREE.Euler(r() * 3, r() * 3, r() * 3));
    m.setPosition(cx + rad * Math.sin(v) * Math.cos(u), cy + rad * Math.cos(v) * 0.6, cz + rad * Math.sin(v) * Math.sin(u));
    leaves.setMatrixAt(i, m);
    leaves.setColorAt(i, col.setHSL(0.97 + r() * 0.03, 0.62, 0.22 + r() * 0.14));
  }
  g.add(leaves);
  return g;
}

/** A glass lamp on a post: an emissive core (bloom does the halo) and a cheap halo sprite. */
function lamp(halo: THREE.Texture): THREE.Group {
  const g = new THREE.Group();
  const post = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.12, 2.2, 8), chrome(0.3, 0x8d8a92));
  post.position.y = 1.1;
  g.add(post);
  const core = new THREE.Mesh(new THREE.SphereGeometry(0.16, 12, 10), new THREE.MeshBasicMaterial({ color: 0xffd7a0 }));
  core.position.y = 2.55;
  g.add(core);
  const glass = new THREE.Mesh(
    new THREE.SphereGeometry(0.42, 20, 16),
    new THREE.MeshPhysicalMaterial({ color: 0xffffff, roughness: 0.05, metalness: 0, transmission: 0, transparent: true, opacity: 0.18, clearcoat: 1 }),
  );
  glass.position.y = 2.55;
  g.add(glass);
  const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: halo, color: 0xffb26b, transparent: true, opacity: 0.55, depthWrite: false, blending: THREE.AdditiveBlending }));
  glow.scale.set(2.6, 2.6, 1);
  glow.position.y = 2.55;
  g.add(glow);
  return g;
}

/** The armillary sphere in the centre: the Staff (Llivel, the Eye) work inside it. Rings turn slowly. */
export function armillary(): { group: THREE.Group; rings: THREE.Object3D[] } {
  const g = new THREE.Group();
  const base = new THREE.Group();
  const tiers: Array<[number, number, number]> = [
    [7.5, 0.5, 0],
    [5.6, 0.5, 0.5],
    [3.6, 0.6, 1.0],
  ];
  for (const [r, h, y] of tiers) {
    const d = new THREE.Mesh(new THREE.CylinderGeometry(r, r + 0.15, h, 64), stone(0x15121a, 0.35));
    d.position.y = y + h / 2;
    base.add(d);
    const rim = new THREE.Mesh(new THREE.TorusGeometry(r + 0.05, 0.06, 6, 96), chrome(0.2, C.gold));
    rim.rotation.x = Math.PI / 2;
    rim.position.y = y + h;
    base.add(rim);
  }
  g.add(base);
  const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.18, 6.4, 10), chrome(0.18, C.gold));
  shaft.position.y = 1.6 + 3.2;
  g.add(shaft);
  const rings: THREE.Object3D[] = [];
  const hub = new THREE.Group();
  hub.position.y = 5.6;
  const ringMat = chrome(0.14, 0xd8c39a);
  const specs: Array<[number, number, THREE.Euler]> = [
    [3.2, 0.09, new THREE.Euler(Math.PI / 2, 0, 0)],
    [3.0, 0.07, new THREE.Euler(0.4, 0, 0.9)],
    [2.7, 0.07, new THREE.Euler(-0.5, 0.6, 0)],
    [2.35, 0.06, new THREE.Euler(0, 0, Math.PI / 2)],
  ];
  for (const [r, w, e] of specs) {
    const holder = new THREE.Group();
    const ring = new THREE.Mesh(new THREE.TorusGeometry(r, w, 8, 128), ringMat);
    ring.rotation.copy(e);
    holder.add(ring);
    hub.add(holder);
    rings.push(holder);
  }
  const heart = new THREE.Mesh(new THREE.SphereGeometry(0.42, 24, 18), new THREE.MeshBasicMaterial({ color: 0xffe2b8 }));
  hub.add(heart);
  const heartLight = new THREE.PointLight(0xffc98a, 60, 26, 2);
  hub.add(heartLight);
  g.add(hub);
  return { group: g, rings };
}

/** A station: a raised octagonal dais with a chrome rim, a reading desk, lamps and (for some) a hologram panel. */
export function station(dep: Department, halo: THREE.Texture, holoTex: THREE.Texture): THREE.Group {
  const g = new THREE.Group();
  const dais = new THREE.Mesh(new THREE.CylinderGeometry(5.2, 5.5, 0.5, 8), stone(0x141118, 0.4));
  dais.position.y = 0.25;
  dais.receiveShadow = true;
  g.add(dais);
  const rim = new THREE.Mesh(new THREE.TorusGeometry(5.25, 0.05, 6, 8), chrome(0.2, C.gold));
  rim.rotation.x = Math.PI / 2;
  rim.rotation.z = Math.PI / 8;
  rim.position.y = 0.5;
  g.add(rim);
  const desk = new THREE.Mesh(new THREE.BoxGeometry(5.2, 1.1, 1.3), stone(0x1c1720, 0.5));
  desk.position.set(0, 1.05, -2.6);
  desk.castShadow = true;
  g.add(desk);
  const top = new THREE.Mesh(new THREE.BoxGeometry(5.4, 0.08, 1.5), chrome(0.25, 0x4a4450));
  top.position.set(0, 1.64, -2.6);
  g.add(top);
  for (const x of [-3.6, 3.6]) {
    const l = lamp(halo);
    l.position.set(x, 0.5, -2.6);
    g.add(l);
  }
  const light = new THREE.PointLight(C.warm, 34, 16, 2);
  light.position.set(0, 3.2, -1.6);
  g.add(light);
  if (dep === 'build' || dep === 'analytics' || dep === 'research' || dep === 'guard') {
    const holo = new THREE.Mesh(
      new THREE.PlaneGeometry(3.4, 2.1),
      new THREE.MeshBasicMaterial({ map: holoTex, transparent: true, opacity: 0.55, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }),
    );
    holo.position.set(0, 3.0, -2.5);
    holo.rotation.x = -0.12;
    g.add(holo);
  }
  return g;
}
