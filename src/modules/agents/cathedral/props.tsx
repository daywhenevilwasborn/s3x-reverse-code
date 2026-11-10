import * as THREE from 'three';
import { CANDLES, CHOIR, PIER_X, PIER_Z, RACK_DEPTH, RACK_LEN, RACKS } from './layout';

/**
 * The furnishings that make the nave a place and not a floor: the archive racks (the «chrome archive»), chandeliers,
 * candle stands, lancet windows in the aisles, a carpet to the Staff, the choir steps, low mist.
 * Repeated things are instanced so the scene stays light. (.tsx: see world.tsx.)
 */

function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function canvasTexture(w: number, h: number, draw: (g: CanvasRenderingContext2D) => void): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  draw(c.getContext('2d')!);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

const metal = (color: number, roughness: number) => new THREE.MeshPhysicalMaterial({ color, metalness: 1, roughness, clearcoat: 0.4 });
const dark = (color: number, roughness: number) => new THREE.MeshStandardMaterial({ color, roughness, metalness: 0.1 });

/** Archive racks: dark frames with chrome edges, shelves of record cases, some lit from inside. */
export function archiveRacks(): THREE.Group {
  const g = new THREE.Group();
  const frameMat = dark(0x17131c, 0.6);
  // satin, not mirror: polished shelf edges caught the studio light at low angles and flared white
  const edge = new THREE.MeshPhysicalMaterial({ color: 0x77727e, metalness: 1, roughness: 0.42, envMapIntensity: 0.35 });
  const caseMat = new THREE.MeshPhysicalMaterial({ color: 0xffffff, metalness: 0.6, roughness: 0.25 });
  // lit cases are a second instanced set with an unlit material, so they glow (and bloom) without a light each
  const litMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
  const H = 7.2;
  const shelves = 6;
  const perShelf = 14;
  const count = RACKS.length * shelves * perShelf;
  const caseGeo = new THREE.BoxGeometry(0.62, 0.78, 1.2);
  const cases = new THREE.InstancedMesh(caseGeo, caseMat, count);
  const lit = new THREE.InstancedMesh(caseGeo, litMat, count);
  const m = new THREE.Matrix4();
  const col = new THREE.Color();
  const r = rng(5);
  let n = 0;
  let nl = 0;
  for (const [x, z] of RACKS) {
    const rack = new THREE.Group();
    rack.position.set(x, 0, z);
    const back = new THREE.Mesh(new THREE.BoxGeometry(0.2, H, RACK_LEN), frameMat);
    back.position.y = H / 2;
    back.castShadow = true;
    rack.add(back);
    for (const dz of [-RACK_LEN / 2, RACK_LEN / 2]) {
      const side = new THREE.Mesh(new THREE.BoxGeometry(RACK_DEPTH, H + 0.4, 0.22), frameMat);
      side.position.set(0, (H + 0.4) / 2, dz);
      rack.add(side);
      const rail = new THREE.Mesh(new THREE.BoxGeometry(RACK_DEPTH + 0.06, 0.06, 0.26), edge);
      rail.position.set(0, H + 0.42, dz);
      rack.add(rail);
    }
    const crown = new THREE.Mesh(new THREE.BoxGeometry(RACK_DEPTH + 0.2, 0.3, RACK_LEN + 0.4), frameMat);
    crown.position.y = H + 0.55;
    rack.add(crown);
    const crest = new THREE.Mesh(new THREE.ConeGeometry(0.5, 1.4, 4), edge);
    crest.position.y = H + 1.4;
    rack.add(crest);
    for (let s = 0; s < shelves; s++) {
      const y = 0.4 + s * (H / shelves);
      const shelf = new THREE.Mesh(new THREE.BoxGeometry(RACK_DEPTH, 0.07, RACK_LEN - 0.3), edge);
      shelf.position.y = y;
      rack.add(shelf);
      for (let k = 0; k < perShelf; k++) {
        if (r() < 0.12) continue;
        const cz = z - RACK_LEN / 2 + 0.55 + k * ((RACK_LEN - 1.1) / (perShelf - 1));
        const side = x < 0 ? 1 : -1;
        m.makeRotationY((r() - 0.5) * 0.08);
        m.setPosition(x + side * 0.25, y + 0.43, cz);
        if (r() < 0.14) {
          lit.setMatrixAt(nl, m);
          lit.setColorAt(nl, col.setHSL(r() < 0.55 ? 0.08 : 0.76, 0.75, 0.5 + r() * 0.15));
          nl++;
        } else {
          cases.setMatrixAt(n, m);
          cases.setColorAt(n, col.setHSL(0.72, 0.08, 0.16 + r() * 0.12));
          n++;
        }
      }
    }
    g.add(rack);
  }
  cases.count = n;
  lit.count = nl;
  if (cases.instanceColor) cases.instanceColor.needsUpdate = true;
  if (lit.instanceColor) lit.instanceColor.needsUpdate = true;
  g.add(cases, lit);
  return g;
}

/** A ring chandelier hanging from the vault: chains, a chrome ring and candles whose flames the bloom catches. */
export function chandelier(radius: number, candles: number): THREE.Group {
  const g = new THREE.Group();
  const iron = metal(0x8d8a92, 0.35);
  const ring = new THREE.Mesh(new THREE.TorusGeometry(radius, 0.12, 8, 64), iron);
  ring.rotation.x = Math.PI / 2;
  g.add(ring);
  const inner = new THREE.Mesh(new THREE.TorusGeometry(radius * 0.55, 0.08, 8, 48), iron);
  inner.rotation.x = Math.PI / 2;
  inner.position.y = -0.9;
  g.add(inner);
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2;
    const chain = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 9, 4), iron);
    chain.position.set(Math.cos(a) * radius * 0.5, 4.5, Math.sin(a) * radius * 0.5);
    chain.rotation.set(Math.sin(a) * 0.1, 0, -Math.cos(a) * 0.1);
    g.add(chain);
  }
  const wax = new THREE.MeshStandardMaterial({ color: 0xe9dfcf, roughness: 0.7 });
  const flame = new THREE.MeshBasicMaterial({ color: 0xffd08a });
  const waxes = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.07, 0.07, 0.5, 6), wax, candles);
  const flames = new THREE.InstancedMesh(new THREE.SphereGeometry(0.06, 6, 5), flame, candles);
  const m = new THREE.Matrix4();
  for (let i = 0; i < candles; i++) {
    const a = (i / candles) * Math.PI * 2;
    m.makeTranslation(Math.cos(a) * radius, 0.35, Math.sin(a) * radius);
    waxes.setMatrixAt(i, m);
    m.makeScale(1, 1.6, 1).setPosition(Math.cos(a) * radius, 0.7, Math.sin(a) * radius);
    flames.setMatrixAt(i, m);
  }
  g.add(waxes, flames);
  const light = new THREE.PointLight(0xffb26b, 40, radius * 6, 2);
  light.position.y = -0.5;
  g.add(light);
  return g;
}

/** Tall candle stands round the armillary. */
export function candleStands(): THREE.Group {
  const g = new THREE.Group();
  const iron = metal(0x6f6b75, 0.3);
  const gold = metal(0xc9a46a, 0.22);
  const flame = new THREE.MeshBasicMaterial({ color: 0xffd08a });
  for (const [x, z] of CANDLES) {
    const s = new THREE.Group();
    s.position.set(x, 0, z);
    const foot = new THREE.Mesh(new THREE.ConeGeometry(0.42, 0.5, 6), iron);
    foot.position.y = 0.25;
    const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.07, 3.2, 6), iron);
    stem.position.y = 2.05;
    const cup = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.12, 0.2, 10), gold);
    cup.position.y = 3.7;
    const candle = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 0.6, 8), new THREE.MeshStandardMaterial({ color: 0xe9dfcf, roughness: 0.7 }));
    candle.position.y = 4.1;
    const f = new THREE.Mesh(new THREE.SphereGeometry(0.08, 8, 6), flame);
    f.scale.set(1, 1.7, 1);
    f.position.y = 4.52;
    s.add(foot, stem, cup, candle, f);
    g.add(s);
  }
  return g;
}

/** Tall pointed windows in the aisle walls between the piers: coloured panes that glow through the arches. */
export function lancetWindows(wallX: number): THREE.Group {
  const g = new THREE.Group();
  const r = rng(13);
  const tex = canvasTexture(128, 384, (c) => {
    c.fillStyle = '#05040a';
    c.fillRect(0, 0, 128, 384);
    const hues = ['#5a2a8a', '#8a2440', '#2a3c8a', '#b0703a', '#3a1a5a', '#6a2a6a'];
    for (let y = 8; y < 376; y += 22) {
      for (let x = 8; x < 120; x += 28) {
        c.fillStyle = hues[Math.floor(r() * hues.length)]!;
        c.globalAlpha = 0.55 + r() * 0.45;
        c.fillRect(x, y, 24, 18);
      }
    }
    c.globalAlpha = 1;
    // the pointed top: cut the corners away
    c.globalCompositeOperation = 'destination-out';
    c.beginPath();
    c.moveTo(0, 0);
    c.lineTo(0, 70);
    c.quadraticCurveTo(0, 0, 64, 0);
    c.closePath();
    c.fill();
    c.beginPath();
    c.moveTo(128, 0);
    c.lineTo(128, 70);
    c.quadraticCurveTo(128, 0, 64, 0);
    c.closePath();
    c.fill();
  });
  const mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, fog: true, color: 0xb0a0c8 });
  for (let i = 0; i < PIER_Z.length - 1; i++) {
    const z = (PIER_Z[i]! + PIER_Z[i + 1]!) / 2;
    for (const dz of [-2.2, 2.2]) {
      const w = new THREE.Mesh(new THREE.PlaneGeometry(3.4, 10.2), mat);
      w.position.set(wallX + (wallX < 0 ? 0.2 : -0.2), 16, z + dz);
      w.rotation.y = wallX < 0 ? Math.PI / 2 : -Math.PI / 2;
      g.add(w);
    }
  }
  return g;
}

/** A violet carpet with a gold border, from the front row to the Staff. */
export function carpet(z0: number, z1: number, width: number): THREE.Mesh {
  const tex = canvasTexture(128, 512, (c) => {
    c.fillStyle = '#2a1036';
    c.fillRect(0, 0, 128, 512);
    c.strokeStyle = 'rgba(201,164,106,0.85)';
    c.lineWidth = 4;
    c.strokeRect(8, -10, 112, 532);
    c.strokeStyle = 'rgba(201,164,106,0.35)';
    c.lineWidth = 1.5;
    for (let y = 30; y < 512; y += 64) {
      c.beginPath();
      c.moveTo(64, y - 14);
      c.lineTo(78, y);
      c.lineTo(64, y + 14);
      c.lineTo(50, y);
      c.closePath();
      c.stroke();
    }
  });
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(1, Math.max(1, Math.round((z1 - z0) / 8)));
  const m = new THREE.Mesh(new THREE.PlaneGeometry(width, z1 - z0), new THREE.MeshStandardMaterial({ map: tex, roughness: 0.95 }));
  m.rotation.x = -Math.PI / 2;
  m.position.set(0, 0.03, (z0 + z1) / 2);
  m.receiveShadow = true;
  return m;
}

/** Steps up to the choir in front of the rose window, with an altar-like archive table. */
export function choir(): THREE.Group {
  const g = new THREE.Group();
  const stoneMat = dark(0x1a1620, 0.5);
  const w = CHOIR.x1 - CHOIR.x0;
  for (let i = 0; i < 3; i++) {
    const d = CHOIR.z1 - CHOIR.z0 - i * 1.4;
    const step = new THREE.Mesh(new THREE.BoxGeometry(w - i * 1.6, 0.55, d), stoneMat);
    step.position.set((CHOIR.x0 + CHOIR.x1) / 2, 0.275 + i * 0.55, CHOIR.z0 + d / 2);
    step.receiveShadow = true;
    g.add(step);
  }
  const table = new THREE.Mesh(new THREE.BoxGeometry(9, 1.3, 2.2), dark(0x221b28, 0.4));
  table.position.set(0, 1.65 + 0.65, -57);
  g.add(table);
  const book = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.18, 1), metal(0xc9a46a, 0.25));
  book.position.set(0, 3.05, -57);
  book.rotation.x = -0.2;
  g.add(book);
  return g;
}

/** Low mist: a few huge soft sheets near the floor that drift. Returns the sheets to move them. */
export function mist(): THREE.Mesh[] {
  const tex = canvasTexture(256, 256, (c) => {
    const r = rng(29);
    for (let i = 0; i < 40; i++) {
      const x = r() * 256;
      const y = r() * 256;
      const rad = 30 + r() * 70;
      const grd = c.createRadialGradient(x, y, 0, x, y, rad);
      grd.addColorStop(0, 'rgba(190,170,220,0.10)');
      grd.addColorStop(1, 'rgba(190,170,220,0)');
      c.fillStyle = grd;
      c.fillRect(0, 0, 256, 256);
    }
  });
  const out: THREE.Mesh[] = [];
  for (let i = 0; i < 4; i++) {
    const m = new THREE.Mesh(
      new THREE.PlaneGeometry(110, 110),
      new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, opacity: 0.16, blending: THREE.AdditiveBlending }),
    );
    m.rotation.x = -Math.PI / 2;
    m.position.set((i % 2 ? 1 : -1) * 8, 0.12 + i * 0.12, (i < 2 ? -1 : 1) * 10);
    out.push(m);
  }
  return out;
}

/** The outer aisle walls sit beyond the piers at this x. */
export const AISLE_WALL_X = PIER_X * 1.45;
