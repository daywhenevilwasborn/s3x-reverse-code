import * as THREE from 'three';
import { SVGLoader } from 'three/examples/jsm/loaders/SVGLoader.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import sigilSvg from '../../assets/title/logo-sigil.svg?raw';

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
  const g = geo.index ? geo.toNonIndexed() : geo;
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
  camera: THREE.PerspectiveCamera;
  resize(width: number, height: number): void;
  /** `look` is the cursor, -0.5..0.5 across and down the screen; `flick` its speed. */
  update(seconds: number, dt: number, look: { x: number; y: number }, flick: { x: number; y: number }): void;
  dispose(): void;
}

const ENTER_S = 1.6;

export function createLogoLayer(renderer: THREE.WebGLRenderer, place: LogoPlacement = LOGO_CENTER): LogoLayer {
  const scene = new THREE.Scene();
  const pmrem = new THREE.PMREMGenerator(renderer);
  const env = pmrem.fromScene(new RoomEnvironment(), 0.02).texture;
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

  const uniforms = { uAssemble: { value: 0 }, uSpread: { value: 1 } };
  const chrome = new THREE.MeshPhysicalMaterial({ color: 0x8f9096, metalness: 1, roughness: 0.14, envMapIntensity: 0.55, clearcoat: 0.4, clearcoatRoughness: 0.2 });
  withAssembly(chrome, uniforms);
  const whole = sigilGeometry();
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
      sweep.intensity = sw >= 0 && sw <= 1 ? Math.sin(sw * Math.PI) * 26 : 0;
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
        sweep.intensity = flight.flash * 60;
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
