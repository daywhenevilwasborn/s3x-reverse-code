import * as THREE from 'three';
import { SVGLoader } from 'three/examples/jsm/loaders/SVGLoader.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import sigilSvg from '../../assets/title/logo-sigil.svg?raw';
import photoMeshUrl from '../../assets/title/logo-mesh.bin?url';

/*
 * The logo built from the logo photo (27.11, Lelouch: «точная 3д моделька как на фото лого»): the photo's outline,
 * every branch a round chrome tube (scripts/title-logo/build_logo_mesh.py). On trial: preloadPhotoLogo() before the
 * stage is made puts it in place of the extruded SVG.
 */
let photoGeometry: THREE.BufferGeometry | null = null;
/** One built logo model (scripts/title-logo/build_logo_mesh.py output). */
export async function loadPhotoGeometry(url: string): Promise<THREE.BufferGeometry> {
  // fetch, and XHR where fetch will not read the app's own files (the installed app runs from file://)
  const buf = await fetch(url)
    .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(String(r.status)))))
    .catch(
      () =>
        new Promise<ArrayBuffer>((resolve, reject) => {
          const x = new XMLHttpRequest();
          x.open('GET', url);
          x.responseType = 'arraybuffer';
          x.onload = () => (x.response ? resolve(x.response as ArrayBuffer) : reject(new Error('empty')));
          x.onerror = () => reject(new Error('logo model did not load'));
          x.send();
        }),
    );
  const head = new Uint32Array(buf, 0, 2);
  const nv = head[0]!, nt = head[1]!;
  const pos = new Float32Array(buf, 8, nv * 3);
  const idx = new Uint32Array(buf, 8 + nv * 12, nt * 3);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  g.center();
  g.computeVertexNormals();
  return g;
}
export async function preloadPhotoLogo(url: string = photoMeshUrl): Promise<void> {
  photoGeometry = await loadPhotoGeometry(url);
}
/** The photo model, if it was preloaded (the shards round the logo are cut from it). */
export function photoLogo(): THREE.BufferGeometry | null {
  return photoGeometry;
}
/** The photo logo's chrome (28.11, tuned with Lelouch); the shards cut from it wear the same. */
export const PHOTO_CHROME = { color: 0xb3b6bc, roughness: 0.12, envMapIntensity: 0.65, lightGain: 0.4 };

/*
 * The logo in the middle of the title screen: the same chrome sigil as on the S3X site (D:\s3x-website, HeroLogo3D +
 * lib/sigilGeometry + lib/sigilShatter, ported here): the SVG extruded with a bevel, cut into shards that fly in from
 * the depth and lock together, turning hard towards the cursor, and every few seconds a few shards slip out and snap
 * back. (The two chrome rings around it of the first try are gone: Lelouch, «это не нужно».)
 */

const SOURCE_WIDTH = 812;

function sigilGeometry(): THREE.BufferGeometry {
  const data = new SVGLoader().parse(sigilSvg);
  const parts: THREE.BufferGeometry[] = [];
  for (const path of data.paths) {
    // createShapes keeps the SVG fill rule (holes) the way the site does; it only warns that it is deprecated
    for (const shape of SVGLoader.createShapes(path)) {
      parts.push(
        new THREE.ExtrudeGeometry(shape, {
          depth: SOURCE_WIDTH * 0.125,
          bevelEnabled: true,
          bevelThickness: SOURCE_WIDTH * 0.0292,
          bevelSize: SOURCE_WIDTH * 0.0208,
          bevelSegments: 6,
          curveSegments: 6,
        }),
      );
    }
  }
  const merged = mergeGeometries(parts, false)!;
  for (const p of parts) p.dispose();
  merged.center();
  merged.rotateX(Math.PI);
  merged.scale(1 / SOURCE_WIDTH, 1 / SOURCE_WIDTH, 1 / SOURCE_WIDTH);
  merged.computeVertexNormals();
  return merged;
}

/** The logo cut into a grid of shards; each flies in as one rigid piece with its own offset, spin and delay. */
function shatter(geo: THREE.BufferGeometry): THREE.BufferGeometry {
  if (geo.index) return shatterIndexed(geo);
  const g = geo;
  const pos = g.getAttribute('position') as THREE.BufferAttribute;
  g.computeBoundingBox();
  const bb = g.boundingBox!;
  const COLS = 9, ROWS = 7;
  const cellOf = (x: number, y: number) => {
    const c = Math.min(COLS - 1, Math.floor(((x - bb.min.x) / (bb.max.x - bb.min.x)) * COLS));
    const r = Math.min(ROWS - 1, Math.floor(((y - bb.min.y) / (bb.max.y - bb.min.y)) * ROWS));
    return r * COLS + c;
  };
  const tris = pos.count / 3;
  const cellIdx = new Int32Array(tris);
  const sum = new Float32Array(COLS * ROWS * 4);
  const v = new THREE.Vector3();
  for (let t = 0; t < tris; t++) {
    let cx = 0, cy = 0, cz = 0;
    for (let k = 0; k < 3; k++) {
      v.fromBufferAttribute(pos, t * 3 + k);
      cx += v.x / 3;
      cy += v.y / 3;
      cz += v.z / 3;
    }
    const c = cellOf(cx, cy);
    cellIdx[t] = c;
    sum[c * 4] = sum[c * 4]! + cx;
    sum[c * 4 + 1] = sum[c * 4 + 1]! + cy;
    sum[c * 4 + 2] = sum[c * 4 + 2]! + cz;
    sum[c * 4 + 3] = sum[c * 4 + 3]! + 1;
  }
  const cells = Array.from({ length: COLS * ROWS }, (_, c) => {
    const n = Math.max(1, sum[c * 4 + 3]!);
    const center = new THREE.Vector3(sum[c * 4]! / n, sum[c * 4 + 1]! / n, sum[c * 4 + 2]! / n);
    const out = new THREE.Vector2(center.x, center.y).normalize();
    const r = 0.5 + Math.random() * 1.6;
    return {
      center,
      offset: new THREE.Vector3(out.x * r + (Math.random() - 0.5) * 0.6, out.y * r + (Math.random() - 0.5) * 0.6, -1.5 - Math.random() * 4.5),
      axis: new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize(),
      angle: (Math.random() - 0.5) * 4,
      delay: Math.random() * 0.9,
    };
  });
  const aCenter = new Float32Array(pos.count * 3), aOffset = new Float32Array(pos.count * 3), aAxis = new Float32Array(pos.count * 3);
  const aAngle = new Float32Array(pos.count), aDelay = new Float32Array(pos.count);
  for (let t = 0; t < tris; t++) {
    const cell = cells[cellIdx[t]!]!;
    for (let k = 0; k < 3; k++) {
      const i = t * 3 + k;
      cell.center.toArray(aCenter, i * 3);
      cell.offset.toArray(aOffset, i * 3);
      cell.axis.toArray(aAxis, i * 3);
      aAngle[i] = cell.angle;
      aDelay[i] = cell.delay;
    }
  }
  g.setAttribute('aCenter', new THREE.BufferAttribute(aCenter, 3));
  g.setAttribute('aOffset', new THREE.BufferAttribute(aOffset, 3));
  g.setAttribute('aAxis', new THREE.BufferAttribute(aAxis, 3));
  g.setAttribute('aAngle', new THREE.BufferAttribute(aAngle, 1));
  g.setAttribute('aDelay', new THREE.BufferAttribute(aDelay, 1));
  return g;
}

/**
 * The photo model is one smooth indexed skin: each triangle goes with the cell its middle lies in, and a vertex on the
 * border of two cells is doubled (same place, same normal), so the pieces come apart clean and close without a seam.
 */
function shatterIndexed(src: THREE.BufferGeometry): THREE.BufferGeometry {
  const pos = src.getAttribute('position') as THREE.BufferAttribute;
  const nor = src.getAttribute('normal') as THREE.BufferAttribute;
  const index = src.index!;
  src.computeBoundingBox();
  const bb = src.boundingBox!;
  // 28.11 Lelouch: «словно квадратами отрывается»: not a grid but broken pieces. Voronoi cells round seeds spread
  // over the logo itself, their borders shaken by noise, so each piece comes off with a torn, jagged edge.
  const W = bb.max.x - bb.min.x;
  const CELLS = 84;
  const seeds: number[] = [];
  const minD2 = (W / 13) ** 2;
  for (let tries = 0; seeds.length < CELLS * 2 && tries < 20000; tries++) {
    const v = Math.floor(Math.random() * pos.count);
    const x = pos.getX(v), y = pos.getY(v);
    let ok = true;
    for (let k = 0; k < seeds.length; k += 2) if ((seeds[k]! - x) ** 2 + (seeds[k + 1]! - y) ** 2 < minD2) { ok = false; break; }
    if (ok) seeds.push(x, y);
  }
  const hash = (i: number, j: number) => { const h = Math.sin(i * 127.1 + j * 311.7) * 43758.5453; return h - Math.floor(h); };
  const vnoise = (x: number, y: number) => {
    const i = Math.floor(x), j = Math.floor(y), fx = x - i, fy = y - j;
    const u = fx * fx * (3 - 2 * fx), w = fy * fy * (3 - 2 * fy);
    const a = hash(i, j), b = hash(i + 1, j), c = hash(i, j + 1), d = hash(i + 1, j + 1);
    return a + (b - a) * u + (c - a) * w + (a - b - c + d) * u * w - 0.5;
  };
  const f1 = 18 / W, f2 = 55 / W;
  const cellOf = (x0: number, y0: number) => {
    const x = x0 + (vnoise(x0 * f1, y0 * f1) * 0.05 + vnoise(x0 * f2 + 7.3, y0 * f2) * 0.018) * W;
    const y = y0 + (vnoise(x0 * f1 + 3.1, y0 * f1 + 9.2) * 0.05 + vnoise(x0 * f2, y0 * f2 + 4.7) * 0.018) * W;
    let best = 0, bd = Infinity;
    for (let k = 0; k < seeds.length; k += 2) {
      const d = (seeds[k]! - x) ** 2 + (seeds[k + 1]! - y) ** 2;
      if (d < bd) { bd = d; best = k >> 1; }
    }
    return best;
  };
  const nTri = index.count / 3;
  const owner = new Int32Array(pos.count).fill(-1); // the cell a vertex was first used by
  const dup = new Map<number, number>(); // vertex * 256 + cell -> its double
  const outIdx = new Uint32Array(index.count);
  const extra: number[] = []; // source vertex of each double, in order
  const extraCell: number[] = [];
  const triCell = new Int32Array(nTri);
  for (let t = 0; t < nTri; t++) {
    const a = index.getX(t * 3), b = index.getX(t * 3 + 1), c = index.getX(t * 3 + 2);
    const cell = cellOf((pos.getX(a) + pos.getX(b) + pos.getX(c)) / 3, (pos.getY(a) + pos.getY(b) + pos.getY(c)) / 3);
    triCell[t] = cell;
    for (let k = 0; k < 3; k++) {
      const v = index.getX(t * 3 + k);
      if (owner[v] === -1 || owner[v] === cell) {
        owner[v] = cell;
        outIdx[t * 3 + k] = v;
      } else {
        const key = v * 256 + cell;
        let d = dup.get(key);
        if (d === undefined) {
          d = pos.count + extra.length;
          extra.push(v);
          extraCell.push(cell);
          dup.set(key, d);
        }
        outIdx[t * 3 + k] = d;
      }
    }
  }
  const n = pos.count + extra.length;
  const P = new Float32Array(n * 3), N = new Float32Array(n * 3), cellOfV = new Int32Array(n);
  P.set(pos.array as Float32Array);
  N.set(nor.array as Float32Array);
  for (let i = 0; i < pos.count; i++) cellOfV[i] = Math.max(0, owner[i]!);
  extra.forEach((v, j) => {
    const i = pos.count + j;
    P[i * 3] = pos.getX(v); P[i * 3 + 1] = pos.getY(v); P[i * 3 + 2] = pos.getZ(v);
    N[i * 3] = nor.getX(v); N[i * 3 + 1] = nor.getY(v); N[i * 3 + 2] = nor.getZ(v);
    cellOfV[i] = extraCell[j]!;
  });
  // 28.11 Lelouch: a cell can hold bits of the logo that do not touch (two claws in one cell), and they flew as one
  // piece, «связаны пустотой». Each connected part of a cell becomes a piece of its own.
  const parent = new Int32Array(n);
  for (let i = 0; i < n; i++) parent[i] = i;
  const find = (x: number): number => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]!]!;
      x = parent[x]!;
    }
    return x;
  };
  for (let k = 0; k < outIdx.length; k += 3) {
    const a = find(outIdx[k]!), b = find(outIdx[k + 1]!), c = find(outIdx[k + 2]!);
    parent[b] = a;
    parent[find(c)] = a;
  }
  const compOf = new Map<number, number>();
  for (let i = 0; i < n; i++) {
    const r = find(i);
    let c = compOf.get(r);
    if (c === undefined) compOf.set(r, (c = compOf.size));
    cellOfV[i] = c;
  }
  const PIECES = compOf.size;
  const sum = new Float32Array(PIECES * 4);
  for (let i = 0; i < n; i++) {
    const c = cellOfV[i]!;
    sum[c * 4] = sum[c * 4]! + P[i * 3]!;
    sum[c * 4 + 1] = sum[c * 4 + 1]! + P[i * 3 + 1]!;
    sum[c * 4 + 2] = sum[c * 4 + 2]! + P[i * 3 + 2]!;
    sum[c * 4 + 3] = sum[c * 4 + 3]! + 1;
  }
  const cells = Array.from({ length: PIECES }, (_, c) => {
    const m = Math.max(1, sum[c * 4 + 3]!);
    const center = new THREE.Vector3(sum[c * 4]! / m, sum[c * 4 + 1]! / m, sum[c * 4 + 2]! / m);
    const out = new THREE.Vector2(center.x, center.y).normalize();
    const r = 0.5 + Math.random() * 1.6;
    return {
      center,
      offset: new THREE.Vector3(out.x * r + (Math.random() - 0.5) * 0.6, out.y * r + (Math.random() - 0.5) * 0.6, -1.5 - Math.random() * 4.5),
      axis: new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize(),
      angle: (Math.random() - 0.5) * 4,
      delay: Math.random() * 0.9,
    };
  });
  const aCenter = new Float32Array(n * 3), aOffset = new Float32Array(n * 3), aAxis = new Float32Array(n * 3);
  const aAngle = new Float32Array(n), aDelay = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const cell = cells[cellOfV[i]!]!;
    cell.center.toArray(aCenter, i * 3);
    cell.offset.toArray(aOffset, i * 3);
    cell.axis.toArray(aAxis, i * 3);
    aAngle[i] = cell.angle;
    aDelay[i] = cell.delay;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(P, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(N, 3));
  g.setIndex(new THREE.BufferAttribute(outIdx, 1));
  g.setAttribute('aCenter', new THREE.BufferAttribute(aCenter, 3));
  g.setAttribute('aOffset', new THREE.BufferAttribute(aOffset, 3));
  g.setAttribute('aAxis', new THREE.BufferAttribute(aAxis, 3));
  g.setAttribute('aAngle', new THREE.BufferAttribute(aAngle, 1));
  g.setAttribute('aDelay', new THREE.BufferAttribute(aDelay, 1));
  return g;
}

/** uAssemble 0 → 1.5: each shard lands within 0.5 of it after its own delay; uSpread: how far a loose shard sits. */
function withAssembly(mat: THREE.Material, uniforms: { uAssemble: { value: number }; uSpread: { value: number } }) {
  mat.customProgramCacheKey = () => 'title-assembly';
  mat.onBeforeCompile = (shader) => {
    shader.uniforms['uAssemble'] = uniforms.uAssemble;
    shader.uniforms['uSpread'] = uniforms.uSpread;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uAssemble;
        uniform float uSpread;
        attribute vec3 aCenter;
        attribute vec3 aOffset;
        attribute vec3 aAxis;
        attribute float aAngle;
        attribute float aDelay;
        vec3 stxRot(vec3 v, vec3 a, float ang) { float c = cos(ang), s = sin(ang); return v * c + cross(a, v) * s + a * dot(a, v) * (1.0 - c); }`,
      )
      .replace(
        '#include <beginnormal_vertex>',
        `#include <beginnormal_vertex>
        float stxK = clamp((uAssemble - aDelay) / 0.5, 0.0, 1.0);
        stxK = stxK * stxK * stxK;
        objectNormal = stxRot(objectNormal, aAxis, aAngle * (1.0 - stxK));`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        transformed = aCenter + stxRot(transformed - aCenter, aAxis, aAngle * (1.0 - stxK)) + aOffset * uSpread * (1.0 - stxK);`,
      );
  };
  return mat;
}

/**
 * A photo studio for the chrome (27.11, the photo model): black all round, a big softbox above, two tall strips at the
 * sides, a low one below. Chrome is only what it mirrors, so this is what gives it the photo's hard white and deep black.
 */
function studioScene(): THREE.Scene {
  const s = new THREE.Scene();
  // a pale grey room (the photo was shot on white), lit hard from above and the sides, with dark bands for the black
  s.background = new THREE.Color(0.32, 0.33, 0.35);
  const box = (w: number, h: number, power: number, x: number, y: number, z: number, look = new THREE.Vector3()) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: new THREE.Color(1, 1, 1).multiplyScalar(power), side: THREE.DoubleSide }));
    m.position.set(x, y, z);
    m.lookAt(look);
    s.add(m);
  };
  box(10, 3, 3.4, 0, 6, 1.5);           // overhead softbox
  box(1.2, 10, 4.2, -5.5, 0.5, 2.5);    // left strip
  box(1.2, 10, 3.6, 5.5, 0.5, 2.5);     // right strip
  box(12, 5, 1.25, 0, 1.5, 7);          // the wall behind the camera: the fronts mirror this, silver
  box(12, 1.6, 0.0, 0, -1.2, 6.9);      // a black band low across it: the dark that runs through the chrome
  box(10, 2.5, 0.02, 0, -5, 2);         // black floor
  box(2.2, 2.2, 6, 3, 3, 5.5);          // a small hot light, the bright glints
  return s;
}

/** The break-up pieces of a shattered logo, picked at random from the mid-sized ones, centred, in logo widths. */
function breakPieces(geo: THREE.BufferGeometry, width: number, count: number): THREE.BufferGeometry[] {
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  const cen = geo.getAttribute('aCenter') as THREE.BufferAttribute;
  const idx = geo.index;
  const tri = (k: number) => (idx ? idx.getX(k) : k);
  const nIdx = idx ? idx.count : pos.count;
  const groups = new Map<string, number[]>();
  for (let k = 0; k < nIdx; k += 3) {
    const v = tri(k);
    const key = `${cen.getX(v).toFixed(5)},${cen.getY(v).toFixed(5)},${cen.getZ(v).toFixed(5)}`;
    let g = groups.get(key);
    if (!g) groups.set(key, (g = []));
    g.push(k);
  }
  // the real pieces (split parts leave many crumbs: keep the biggest ~80), then their smaller half, not the slabs
  // («громоздкие»), shuffled
  const all = [...groups.values()].sort((a, b) => b.length - a.length).slice(0, 80);
  const mid = all.slice(Math.floor(all.length * 0.08), Math.floor(all.length * 0.45)).sort(() => Math.random() - 0.5);
  return mid.slice(0, count).map((tris) => {
    const remap = new Map<number, number>();
    const P: number[] = [], I: number[] = [];
    for (const k of tris) {
      for (let j = 0; j < 3; j++) {
        const v = tri(k + j);
        let n = remap.get(v);
        if (n === undefined) {
          n = P.length / 3;
          remap.set(v, n);
          P.push(pos.getX(v), pos.getY(v), pos.getZ(v));
        }
        I.push(n);
      }
    }
    // 28.11 Lelouch: «есть передняя и задняя часть, а боковой нету»: close the break. The open edges of the piece
    // chain into loops (front cut, rim, back cut); each loop is capped with a fan from its middle, on its own
    // vertices so the break face is lit as a face of its own, not smoothed into the skin.
    const skinCount = I.length;
    const open = new Map<number, number>(); // from -> to, edges used once
    const seen = new Map<string, number>();
    for (let k = 0; k < skinCount; k += 3) {
      for (let j = 0; j < 3; j++) {
        const a = I[k + j]!, b = I[k + ((j + 1) % 3)]!;
        const back = `${b},${a}`;
        if (seen.has(back)) seen.delete(back);
        else seen.set(`${a},${b}`, 1);
      }
    }
    for (const e of seen.keys()) {
      const [a, b] = e.split(',').map(Number) as [number, number];
      open.set(a, b);
    }
    const used = new Set<number>();
    for (const start of open.keys()) {
      if (used.has(start)) continue;
      const loop: number[] = [];
      let v: number | undefined = start;
      while (v !== undefined && !used.has(v) && loop.length < 100000) {
        used.add(v);
        loop.push(v);
        v = open.get(v);
      }
      if (loop.length < 3) continue;
      let cx = 0, cy = 0, cz = 0;
      for (const q of loop) { cx += P[q * 3]!; cy += P[q * 3 + 1]!; cz += P[q * 3 + 2]!; }
      const base = P.length / 3;
      P.push(cx / loop.length, cy / loop.length, cz / loop.length);
      for (const q of loop) P.push(P[q * 3]!, P[q * 3 + 1]!, P[q * 3 + 2]!);
      for (let j = 0; j < loop.length; j++) {
        const a = base + 1 + j, b = base + 1 + ((j + 1) % loop.length);
        I.push(b, a, base); // the skin runs a -> b along this edge, so the cap runs the other way
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
    g.setIndex(I);
    g.center();
    g.scale(1 / width, 1 / width, 1 / width);
    g.computeVertexNormals();
    return g;
  });
}

export interface LogoPlacement {
  /** Centre across the screen, 0..1. */
  x: number;
  /** Centre down the screen, 0..1. */
  y: number;
  /** Width of the sigil as a share of the screen height. */
  width: number;
}

export const LOGO_CENTER: LogoPlacement = { x: 0.5, y: 0.43, width: 0.3 };

export interface LogoLayer {
  /** Where the logo stands on the title screen (its home in the world). */
  home(): THREE.Vector3;
  /**
   * The fly-in takes the logo over: where it is now, how far it has turned about its own axis, how much of it is
   * left (1 = all, 0 = swallowed). null gives it back to the title screen (cursor, bob, break-ups).
   */
  fly(state: { pos: THREE.Vector3; spin: number; size: number; bank: number; flash: number; toward: THREE.Vector3; kind: 'hole' | 'earth'; near: number } | null): void;
  /** The six spike tips (top, bottom, two on each wing) where they are in the world now. */
  tips(out: THREE.Vector3[]): void;
  scene: THREE.Scene;
  /** The logo's metal and its answer to the lamps, for the tuning sliders in the demo (?tune). */
  material: THREE.MeshPhysicalMaterial;
  setLightGain(k: number): void;
  /** `count` of the very pieces the logo breaks into, each centred, in logo widths (the shards round it). */
  pieces(count: number): THREE.BufferGeometry[];
  camera: THREE.PerspectiveCamera;
  resize(width: number, height: number): void;
  /** `look` is the cursor, -0.5..0.5 across and down the screen; `flick` its speed. */
  update(seconds: number, dt: number, look: { x: number; y: number }, flick: { x: number; y: number }): void;
  dispose(): void;
}

const ENTER_S = 1.6;

export function createLogoLayer(renderer: THREE.WebGLRenderer, place: LogoPlacement = LOGO_CENTER, model: THREE.BufferGeometry | null = photoGeometry): LogoLayer {
  const scene = new THREE.Scene();
  const pmrem = new THREE.PMREMGenerator(renderer);
  const env = pmrem.fromScene(model ? studioScene() : new RoomEnvironment(), model ? 0.03 : 0.02).texture;
  pmrem.dispose();
  scene.environment = env;
  const camera = new THREE.PerspectiveCamera(38, 1, 0.1, 100);
  camera.position.set(0, 0, 8);
  // the site's lights: a white key from the upper right, a cool rim behind, a grey fill from the lower left
  const key = new THREE.PointLight(0xffffff, 16, 24, 2);
  key.position.set(4.6, 4.6, 4);
  const rim = new THREE.PointLight(0xcfd6de, 9, 24, 2);
  rim.position.set(2, 1, -3);
  const fill = new THREE.PointLight(0x99a2ad, 6, 22, 2);
  fill.position.set(-3.4, -1.5, 3.4);
  // a breath of violet from the black hole's side, a breath of gold from the Earth's
  const voidLight = new THREE.PointLight(0x9060cc, 5, 20, 2);
  voidLight.position.set(-5, 3, 1);
  const earthLight = new THREE.PointLight(0xffc27a, 2.5, 20, 2);
  earthLight.position.set(5, -3.5, 1.5);
  // a light that sweeps across the chrome now and then (27.11, «блик на лого»), as on the site
  const sweep = new THREE.PointLight(0xf2f4ff, 0, 7, 2);
  scene.add(key, rim, fill, voidLight, earthLight, sweep);
  // 28.11 Lelouch: «меньше света реакции у лого»: the photo chrome answers the lamps and the sweep more quietly
  let lightGain = model ? PHOTO_CHROME.lightGain : 1;
  const lamps = [key, rim, fill, voidLight, earthLight];
  const lampBase = lamps.map((l) => l.intensity);
  const setLightGain = (k: number) => {
    lightGain = k;
    lamps.forEach((l, i) => (l.intensity = lampBase[i]! * k));
  };
  setLightGain(lightGain);

  const uniforms = { uAssemble: { value: 0 }, uSpread: { value: 1 } };
  const chrome = new THREE.MeshPhysicalMaterial({ color: 0x8f9096, metalness: 1, roughness: 0.14, envMapIntensity: 0.55, clearcoat: 0.4, clearcoatRoughness: 0.2 });
  if (model) {
    // the photo's chrome: a near-white mirror, sharp, all its look from the studio around it
    // 28.11 Lelouch: «сильно отражает» — then rougher was «матовый», a two-tone room «ещё хуже».
    // Back to this first look, only the mirror a little dimmer: same studio, same sharpness, less of the room in it.
    // «всё равно пересвечено» → color b3b6bc; «чуть-чуть матовей» → roughness 0.12 (0.2 was too matte);
    // «отражение студии тоже меньше» → env 0.65, the same sharpness
    chrome.color.set(PHOTO_CHROME.color);
    chrome.roughness = PHOTO_CHROME.roughness;
    chrome.envMapIntensity = PHOTO_CHROME.envMapIntensity;
    // a piece breaking off shows its inside as metal, not a hole into the void
    chrome.side = THREE.DoubleSide;
    chrome.clearcoat = 0;
  }
  withAssembly(chrome, uniforms);
  const whole = model ? model.clone() : sigilGeometry();
  // the six spike tips (27.11, the trails start there): the points of the sigil furthest out in six directions
  const tipLocal: THREE.Vector3[] = (() => {
    const pos = whole.getAttribute('position') as THREE.BufferAttribute;
    const dirs: [number, number][] = [[0, 1], [0, -1], [-1, 0.35], [-1, -0.3], [1, 0.35], [1, -0.3]];
    return dirs.map(([dx, dy]) => {
      let best = -Infinity;
      const at = new THREE.Vector3();
      for (let i = 0; i < pos.count; i++) {
        const d = pos.getX(i) * dx + pos.getY(i) * dy;
        if (d > best) {
          best = d;
          at.set(pos.getX(i), pos.getY(i), 0);
        }
      }
      return at;
    });
  })();
  const geo = shatter(whole);
  geo.computeBoundingBox();
  const geoWidth = geo.boundingBox!.getSize(new THREE.Vector3()).x;
  const logo = new THREE.Mesh(geo, chrome);
  logo.frustumCulled = false;

  const holder = new THREE.Group();
  holder.add(logo);
  scene.add(holder);
  let scale = 1;
  const homePos = new THREE.Vector3();
  let flight: { pos: THREE.Vector3; spin: number; size: number; bank: number; flash: number; toward: THREE.Vector3; kind: 'hole' | 'earth'; near: number } | null = null;
  const voidHome = new THREE.Vector3(-5, 3, 1), earthHome = new THREE.Vector3(5, -3.5, 1.5);

  const resize = (width: number, height: number) => {
    camera.aspect = width / Math.max(1, height);
    camera.updateProjectionMatrix();
    const half = camera.position.z * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
    homePos.set((place.x - 0.5) * 2 * half * camera.aspect, -(place.y - 0.5) * 2 * half, 0);
    if (!flight) holder.position.copy(homePos);
    scale = (place.width * 2 * half) / geoWidth;
    holder.scale.setScalar(scale);
  };

  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const look = { yaw: 0, pitch: 0, vy: 0, vp: 0 };
  const shake = { a: 0, b: 0, va: 0, vb: 0 };
  let breakAt = ENTER_S + 4 + Math.random() * 4;
  let breakDepth = 0;
  let jolt = 0;

  return {
    home: () => homePos.clone(),
    tips(out) {
      logo.updateMatrixWorld(true);
      tipLocal.forEach((p, i) => {
        if (out[i]) out[i]!.copy(p).applyMatrix4(logo.matrixWorld);
      });
    },
    fly(state) {
      flight = state;
      if (!state) {
        voidLight.position.copy(voidHome);
        voidLight.intensity = 5;
        voidLight.distance = 20;
        earthLight.position.copy(earthHome);
        earthLight.intensity = 2.5;
        earthLight.distance = 20;
        holder.position.copy(homePos);
        holder.rotation.set(0, 0, 0);
        holder.scale.setScalar(scale);
      }
    },
    scene,
    camera,
    material: chrome,
    setLightGain,
    pieces: (count) => breakPieces(geo, geoWidth, count),
    resize,
    update(t, dt, cursor, flick) {
      // the fly-in, then now and then a short break-up: out fast, a hold, the snap back
      let asm = reduced ? 1.5 : Math.min(1.5, (t / ENTER_S) * 1.5);
      uniforms.uSpread.value = 1;
      if (asm >= 1.5 && !reduced) {
        const since = t - breakAt;
        if (since >= 0) {
          if (breakDepth === 0) breakDepth = 0.25 + Math.random() * 0.45;
          const OUT = 0.14, HOLD = 0.12, BACK = 0.32;
          let depth: number;
          if (since < OUT) depth = since / OUT;
          else if (since < OUT + HOLD) depth = 1;
          else if (since < OUT + HOLD + BACK) depth = 1 - (since - OUT - HOLD) / BACK;
          else {
            depth = 0;
            breakDepth = 0;
            jolt = 1;
            breakAt = t + 4 + Math.random() * 5;
          }
          asm = 1.5 - breakDepth * depth;
          uniforms.uSpread.value = 0.28;
        }
      }
      uniforms.uAssemble.value = asm;
      jolt = Math.max(0, jolt - dt * 6);
      // turns hard towards the cursor on a spring, shakes on a sharp flick (the site's behaviour, a little calmer)
      look.vy += ((cursor.x * 0.75 - look.yaw) * 60 - look.vy * 11) * dt;
      look.vp += ((cursor.y * 0.4 - look.pitch) * 60 - look.vp * 11) * dt;
      look.yaw += look.vy * dt;
      look.pitch += look.vp * dt;
      shake.va += (flick.x * 0.9 - shake.a * 140 - shake.va * 7) * dt;
      shake.vb += (flick.y * 0.9 - shake.b * 140 - shake.vb * 7) * dt;
      shake.a += shake.va * dt;
      shake.b += shake.vb * dt;
      // the sweep: every 9 s a light crosses the logo from left to right in 1.6 s, close in front of it
      const sw = ((t - ENTER_S) % 9) / 1.6;
      sweep.intensity = sw >= 0 && sw <= 1 ? Math.sin(sw * Math.PI) * 26 * lightGain : 0;
      sweep.position.set(holder.position.x + (sw * 2 - 1) * 2.4 * scale, holder.position.y + 0.4 * scale, 1.2);
      logo.position.set((Math.random() - 0.5) * 0.05 * jolt, Math.sin(t * 1.1) * 0.03, 0);
      logo.rotation.set(look.pitch + shake.b * 0.6, look.yaw + Math.sin(t * 0.4) * 0.04, -shake.a * 0.5 - look.yaw * 0.12);
      if (flight) {
        // in flight: whole, no cursor, no break-ups; it turns slowly about its own (upright) axis, leaning a little
        uniforms.uAssemble.value = 1.5;
        uniforms.uSpread.value = 1;
        logo.position.set(0, 0, 0);
        logo.rotation.set(0, 0, 0);
        holder.position.copy(flight.pos);
        holder.rotation.set(0.18 * Math.sin(flight.spin * 0.7), flight.spin, -0.12 * Math.sin(flight.spin) + flight.bank);
        holder.scale.setScalar(scale * Math.max(0.0001, flight.size));
        // the launch: a flash across the chrome, close in front
        sweep.intensity = flight.flash * 60 * lightGain;
        sweep.position.set(flight.pos.x + (flight.flash - 0.5) * 2 * scale, flight.pos.y + 0.3 * scale, flight.pos.z + 1.2);
        // the target shines in the chrome, stronger as it nears (27.11, «отражения на хроме»): the hole's violet, the
        // Earth's gold; the light sits between the logo and the target
        const into = flight.kind === 'hole' ? voidLight : earthLight;
        const other = flight.kind === 'hole' ? earthLight : voidLight;
        const toT = new THREE.Vector3().subVectors(flight.toward, flight.pos).normalize();
        into.position.copy(flight.pos).addScaledVector(toT, 2.2 * scale).add(new THREE.Vector3(0, 0.6 * scale, 0.8 * scale));
        into.intensity = (flight.kind === 'hole' ? 5 : 2.5) + flight.near * 40;
        into.distance = 12 * scale + 6;
        other.intensity *= 0.9;
      }
    },
    dispose() {
      geo.dispose();
      chrome.dispose();
      env.dispose();
    },
  };
}
