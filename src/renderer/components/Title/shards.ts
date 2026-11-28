import * as THREE from 'three';
import { PHOTO_CHROME } from './logo';

/*
 * Chrome shards around the logo (27.11, Lelouch: «хромовые осколки», then «не только треугольнички, что-то
 * разнообразное»). A small swarm of chrome pieces of different kinds — long splinters, flat broken plates, curved thorns
 * like the sigil's own, beads and drops of liquid chrome, crescent blades, rough chunks, broken bits of a ring — each on
 * its own slow tilted orbit round the logo, turning and catching the light.
 */

const COUNT = 22;

/** A curved thorn: a cone bent sideways along its length, like the spikes of the sigil. */
function thorn(): THREE.BufferGeometry {
  const g = new THREE.ConeGeometry(0.16, 1, 6, 8);
  const p = g.getAttribute('position') as THREE.BufferAttribute;
  for (let i = 0; i < p.count; i++) {
    const y = p.getY(i) + 0.5; // 0 at the base, 1 at the tip
    p.setX(i, p.getX(i) + y * y * 0.35);
  }
  g.computeVertexNormals();
  return g;
}

/** A flat broken plate: an irregular polygon with a little thickness and bevel. */
function plate(): THREE.BufferGeometry {
  const s = new THREE.Shape();
  const n = 3 + Math.floor(Math.random() * 3);
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2 + (Math.random() - 0.5) * 0.9;
    const r = 0.35 + Math.random() * 0.4;
    if (i === 0) s.moveTo(Math.cos(a) * r, Math.sin(a) * r);
    else s.lineTo(Math.cos(a) * r, Math.sin(a) * r);
  }
  const g = new THREE.ExtrudeGeometry(s, { depth: 0.05, bevelEnabled: true, bevelThickness: 0.02, bevelSize: 0.02, bevelSegments: 1 });
  g.center();
  return g;
}

/** A crescent blade: a thin moon-shaped sliver. */
function crescent(): THREE.BufferGeometry {
  const s = new THREE.Shape();
  s.absarc(0, 0, 0.5, -1.2, 1.2, false);
  s.absarc(-0.16, 0, 0.42, 1.1, -1.1, true);
  const g = new THREE.ExtrudeGeometry(s, { depth: 0.04, bevelEnabled: true, bevelThickness: 0.015, bevelSize: 0.015, bevelSegments: 2, curveSegments: 24 });
  g.center();
  return g;
}

/** A rough chunk: an icosahedron with its corners pushed about. */
function chunk(): THREE.BufferGeometry {
  const g = new THREE.IcosahedronGeometry(0.45, 0);
  const p = g.getAttribute('position') as THREE.BufferAttribute;
  for (let i = 0; i < p.count; i++) {
    const k = 0.7 + Math.random() * 0.6;
    p.setXYZ(i, p.getX(i) * k, p.getY(i) * (0.6 + Math.random() * 0.8), p.getZ(i) * k);
  }
  return g;
}

/** A drop of liquid chrome: a sphere drawn out into a point at the top. */
function drop(): THREE.BufferGeometry {
  const g = new THREE.SphereGeometry(0.35, 28, 18);
  const p = g.getAttribute('position') as THREE.BufferAttribute;
  for (let i = 0; i < p.count; i++) {
    const y = p.getY(i);
    if (y > 0) {
      const t = y / 0.35;
      const squeeze = 1 - t * t * 0.85;
      p.setXYZ(i, p.getX(i) * squeeze, y + t * t * 0.45, p.getZ(i) * squeeze);
    }
  }
  g.computeVertexNormals();
  return g;
}


export interface Shards {
  /** `centre`: the logo's place now; `size`: the logo's width in the world; `flying`: unused for now (0). */
  update(time: number, dt: number, centre: THREE.Vector3, size: number, flying: number): void;
  dispose(): void;
}

export function createShards(scene: THREE.Scene, pieces: THREE.BufferGeometry[] | null = null): Shards {
  const model = pieces && pieces.length ? pieces : null;
  const rnd = (a: number, b: number) => a + Math.random() * (b - a);
  // the kinds, each with how big it is next to the logo and whether its facets show
  const kinds: { geo: THREE.BufferGeometry; size: [number, number]; flat: boolean }[] = [
    { geo: new THREE.ConeGeometry(0.12, 1, 4).toNonIndexed(), size: [0.05, 0.09], flat: true }, // a long splinter
    { geo: thorn(), size: [0.05, 0.08], flat: false },
    { geo: plate(), size: [0.04, 0.07], flat: true },
    { geo: crescent(), size: [0.05, 0.08], flat: false },
    { geo: chunk(), size: [0.025, 0.045], flat: true },
    { geo: new THREE.SphereGeometry(0.3, 24, 16), size: [0.015, 0.03], flat: false }, // a bead
    { geo: drop(), size: [0.03, 0.05], flat: false },
    { geo: new THREE.TorusGeometry(0.4, 0.05, 8, 32, Math.PI * rnd(0.5, 0.9)), size: [0.04, 0.07], flat: false }, // a bit of a ring
  ];
  for (const k of kinds) k.geo.computeVertexNormals();
  const smooth = new THREE.MeshPhysicalMaterial({ color: 0xa2a4ac, metalness: 1, roughness: 0.08, envMapIntensity: 0.75, clearcoat: 0.6, clearcoatRoughness: 0.1 });
  const faceted = new THREE.MeshPhysicalMaterial({ color: 0x9a9ca4, metalness: 1, roughness: 0.12, envMapIntensity: 0.7, clearcoat: 0.5, clearcoatRoughness: 0.15, flatShading: true });
  if (model) {
    // the photo logo: the shards are the pieces it breaks into, at their true size, in the logo's metal;
    // the primitive kinds stay for the extruded logo
    for (const k of kinds) k.geo.dispose();
    kinds.length = 0;
    // a little smaller than the logo's own pieces («чуть меньше, иначе странно смотрятся»)
    for (const g of model) kinds.push({ geo: g, size: [0.62, 0.74], flat: false });
    for (const m of [smooth, faceted]) {
      m.color.set(PHOTO_CHROME.color);
      m.roughness = PHOTO_CHROME.roughness;
      m.envMapIntensity = PHOTO_CHROME.envMapIntensity;
      m.clearcoat = 0;
      m.flatShading = false;
      m.side = THREE.DoubleSide;
    }
  }

  // 28.11 «меньше осколков, много летает»: the photo logo gets 12, not 22
  const shards = Array.from({ length: model ? 12 : COUNT }, (_, i) => {
    const kind = kinds[i % kinds.length]!;
    const mesh = new THREE.Mesh(kind.geo, kind.flat ? faceted : smooth);
    mesh.frustumCulled = false;
    scene.add(mesh);
    const axis = new THREE.Vector3(rnd(-0.4, 0.4), 1, rnd(-0.5, 0.5)).normalize();
    return {
      mesh,
      axis,
      radius: rnd(0.55, 1.1), // in logo widths
      speed: rnd(0.1, 0.26) * (Math.random() < 0.5 ? -1 : 1),
      phase: rnd(0, Math.PI * 2),
      bob: rnd(0, Math.PI * 2),
      scale: rnd(kind.size[0], kind.size[1]),
      spin: new THREE.Vector3(rnd(-1, 1), rnd(-1, 1), rnd(-1, 1)),
    };
  });
  const orbit = new THREE.Vector3(), ref = new THREE.Vector3(), q = new THREE.Quaternion();

  return {
    update(time, _dt, centre, size) {
      for (const s of shards) {
        ref.set(1, 0, 0);
        if (Math.abs(s.axis.x) > 0.9) ref.set(0, 0, 1);
        orbit.crossVectors(s.axis, ref).normalize();
        q.setFromAxisAngle(s.axis, s.phase + time * s.speed);
        orbit.applyQuaternion(q);
        s.mesh.position.copy(centre).addScaledVector(orbit, s.radius * size);
        s.mesh.position.y += Math.sin(time * 0.6 + s.bob) * 0.04 * size;
        if (model) {
          // a piece of the sigil keeps its face mostly to us, rocking and turning slowly, so its chrome reads as the
          // logo's own (tumbling end over end it showed its cut sides and looked like foreign chunks)
          s.mesh.rotation.set(Math.sin(time * s.spin.x * 0.5 + s.phase) * 0.55, Math.sin(time * s.spin.y * 0.5 + s.bob) * 0.7, s.phase + time * s.spin.z * 0.25);
        } else s.mesh.rotation.set(time * s.spin.x + s.phase, time * s.spin.y + s.bob, time * s.spin.z);
        s.mesh.scale.setScalar(s.scale * size);
      }
    },
    dispose() {
      for (const s of shards) scene.remove(s.mesh);
      for (const k of kinds) k.geo.dispose();
      smooth.dispose();
      faceted.dispose();
    },
  };
}
