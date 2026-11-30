import * as THREE from 'three';
import { COSMOS_FS } from '../CosmosField';
import { HOLE_FS } from './blackhole';
import { createLiquidLayer } from './liquid';
import { createEarthLayer } from './earth';
import { createLogoLayer, photoLogo } from './logo';
import { createShards } from './shards';
import { MOTES, motesAt, newRockFrame, ROCKS, rocksAt } from './rocks';

/*
 * The title screen as one picture (27.11, Lelouch: «как на сайте, 3D-эффект, когда курсор водишь, и выгнутый экран»).
 * Four layers are drawn into their own textures — the cosmos, the black hole (up on the left), the Earth (down on the
 * right), the chrome logo (in the middle) — and one last pass lays them over each other the way a curved glass screen
 * would show them: each layer shifts with the cursor by its own depth (the far cosmos barely, the planets more) and
 * the corners fall into the void. Nothing is bent: the first try bulged the picture like a curved screen and parted the
 * colours at the edges, and Lelouch said the hole and the planet must keep their shape. The 3D layers come out of three in linear light and are tone-mapped
 * here; the cosmos and the black hole are drawn ready for the eye. Over it all: bright starbursts and dust, a thread
 * of light from the Earth into the hole, a halo behind the logo, and a glow lifted from the bright parts.
 */

const strip = (src: string) => src.replace('#version 300 es', '');

const QUAD_VS = /* glsl */ `
  in vec3 position;
  out vec2 uv;
  void main() { uv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

const COSMOS_VS = /* glsl */ `
  in vec3 position;
  out vec2 uv;
  uniform vec2 pan;
  void main() { uv = position.xy * 0.5 + 0.5 + pan; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

const COMPOSE_FS = /* glsl */ `
  precision highp float;
  in vec2 uv;
  out vec4 o;
  uniform sampler2D tCosmos, tHole, tEarth, tLogo, tDust;
  uniform vec2 pointer;          // the cursor, -0.5..0.5, y up
  uniform vec4 holeRect;         // centre and size of the black hole's square, in screen uv
  uniform float aspect, reveal;
  uniform vec4 depth;            // how far each layer shifts with the cursor: cosmos, hole, earth, logo
  uniform vec2 exposure;         // the Earth's and the logo's
  uniform vec2 res;

  // three's own ACESFilmicToneMapping, so the planet and the chrome look as they did on their own canvases
  vec3 rrt(vec3 v) { return (v * (v + 0.0245786) - 0.000090537) / (v * (0.983729 * v + 0.4329510) + 0.238081); }
  vec3 aces(vec3 c) {
    c = mat3(0.59719, 0.07600, 0.02840, 0.35458, 0.90834, 0.13383, 0.04823, 0.01566, 0.83777) * c;
    c = rrt(c);
    c = mat3(1.60475, -0.10208, -0.00327, -0.53108, 1.10813, -0.07276, -0.07367, -0.00605, 1.07602) * c;
    return clamp(c, 0.0, 1.0);
  }
  vec3 toScreen(vec3 c) { return mix(c * 12.92, 1.055 * pow(max(c, 0.0), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }

  vec3 cosmosAt(vec2 u) { return texture(tCosmos, u).rgb; }
  // the black hole is drawn from the eye over the whole screen (in 3D), at a little less than full size
  vec4 holeAt(vec2 u) { return texture(tHole, u); }
  vec4 lit(sampler2D t, vec2 u, float ex) {
    vec4 c = texture(t, u);
    return vec4(toScreen(aces(c.rgb * ex)), c.a);
  }
  uniform float time;
  uniform float fly;              // how far the fly-in has gone, 0..1
  uniform vec2 pan;               // how far the sky has turned with the camera, in screens
  uniform float smear, clouds, whiteout, darkout, extras, logoFade;

  float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }

  // Bright four-pointed stars with long thin rays that twinkle, as on his sheet (27.11, «звёзды-крестики»): few,
  // big, on a coarse grid; P in screen pixels
  vec3 flares(vec2 P) {
    float cell = 0.2 * res.y;
    vec2 c = floor(P / cell), f = P / cell - c;
    float h = hash(c + 17.0);
    if (h > 0.16) return vec3(0.0);
    vec2 at = vec2(hash(c + 3.3), hash(c + 8.1)) * 0.3 + 0.35;
    vec2 d = (f - at) * cell;
    // the rays die out well inside the star's own cell, never cut by its edge (27.11, his screenshot)
    float keep = 1.0 - smoothstep(0.12 * cell, 0.3 * cell, max(abs(d.x), abs(d.y)));
    vec2 a = abs(d);
    float size = (0.6 + 1.4 * hash(c + 5.5)) * res.y / 1080.0;
    float tw = 0.45 + 0.55 * pow(0.5 + 0.5 * sin(time * (0.5 + 1.3 * hash(c + 2.2)) + h * 50.0), 2.0);
    float core = exp(-dot(d, d) / (2.5 * size * size));
    float rays = exp(-a.x / (0.9 * size)) * exp(-a.y / (34.0 * size)) + exp(-a.y / (0.9 * size)) * exp(-a.x / (34.0 * size));
    float diag = 0.25 * (exp(-abs(d.x - d.y) / (0.8 * size)) + exp(-abs(d.x + d.y) / (0.8 * size))) * exp(-length(d) / (9.0 * size));
    vec3 tint = mix(vec3(0.85, 0.9, 1.0), vec3(1.0, 0.95, 0.9), hash(c + 9.9));
    return tint * (core * 1.6 + (rays * 0.75 + diag) * keep) * tw;
  }

  // dust in front of everything: tiny specks drifting slowly, and a few large soft out-of-focus motes
  vec3 dust(vec2 P) {
    vec3 acc = vec3(0.0);
    for (int l = 0; l < 2; l++) {
      float fl = float(l);
      float cell = (0.07 + 0.05 * fl) * res.y;
      vec2 Q = P + vec2(time * (6.0 + 5.0 * fl), -time * (3.0 + 2.0 * fl)) * res.y / 1080.0;
      vec2 c = floor(Q / cell), f = Q / cell - c;
      float h = hash(c + 41.0 + fl * 7.0);
      if (h < 0.2) {
        vec2 at = vec2(hash(c + 1.7), hash(c + 6.3)) * 0.8 + 0.1 + 0.06 * vec2(sin(time * 0.3 + h * 20.0), cos(time * 0.27 + h * 13.0));
        float d = length((f - at) * cell);
        float s = (0.7 + fl * 0.6) * res.y / 1080.0;
        acc += vec3(0.8, 0.84, 0.95) * exp(-d * d / (s * s)) * (0.25 + 0.35 * hash(c + 3.0)) * (0.6 + 0.4 * sin(time * 1.1 + h * 30.0));
      }
    }
    // out-of-focus motes, very faint
    float cell = 0.45 * res.y;
    vec2 Q = P + vec2(time * 11.0, -time * 5.0) * res.y / 1080.0;
    vec2 c = floor(Q / cell), f = Q / cell - c;
    float h = hash(c + 97.0);
    if (h < 0.3) {
      vec2 at = vec2(hash(c + 2.9), hash(c + 7.4)) * 0.6 + 0.2;
      float d = length((f - at) * cell);
      float r = (0.012 + 0.02 * hash(c + 4.4)) * res.y;
      acc += vec3(0.75, 0.78, 0.92) * smoothstep(r, r * 0.55, d) * (0.025 + 0.025 * hash(c + 8.8)) * (1.0 + 0.6 * smoothstep(r * 0.75, r, d));
    }
    return acc;
  }

  vec2 bez(vec2 a, vec2 b, vec2 c, float t) { return mix(mix(a, b, t), mix(b, c, t), t); }

  // A thin stream of light from the Earth that runs across the picture and is drawn into the black hole's disk
  // (27.11, «поток от Земли к дыре»): a faint thread, gold at the Earth, violet at the hole, motes flowing along it.
  // q is the point in screen-height units, centred.
  vec3 stream(vec2 q) {
    vec2 E = vec2((0.84 - 0.5) * aspect, -0.28), H = vec2((0.2 - 0.5) * aspect, 0.24);
    vec2 dirEH = normalize(H - E);
    vec2 a = E + dirEH * 0.45;
    vec2 c = H + vec2(0.17, -0.05);
    vec2 m = 0.5 * (a + c) + vec2(-dirEH.y, dirEH.x) * 0.07;
    // the curve never strays more than 0.035 from its chord: a point far from the chord sees nothing of it
    vec2 ca = c - a, qa = q - a;
    if (length(qa - ca * clamp(dot(qa, ca) / dot(ca, ca), 0.0, 1.0)) > 0.12) return vec3(0.0);
    float best = 1e9, tb = 0.0;
    vec2 prev = a;
    for (int i = 1; i <= 28; i++) {
      float t = float(i) / 28.0;
      vec2 cur = bez(a, m, c, t);
      vec2 pa = q - prev, ba = cur - prev;
      float k = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0);
      float d = length(pa - ba * k);
      if (d < best) { best = d; tb = (float(i - 1) + k) / 28.0; }
      prev = cur;
    }
    if (best > 0.08) return vec3(0.0);
    vec3 tint = mix(vec3(1.0, 0.78, 0.5), vec3(0.66, 0.56, 1.0), smoothstep(0.1, 0.9, tb));
    float ends = smoothstep(0.0, 0.12, tb) * smoothstep(1.0, 0.85, tb);
    // the thread breathes and a slow current runs along it towards the hole
    float flow = 0.55 + 0.45 * sin(tb * 26.0 - time * 1.4) * sin(tb * 9.0 - time * 0.6);
    float thread = exp(-best * best / (0.0016 * 0.0016)) * 0.35 * flow + exp(-best / 0.018) * 0.06;
    float motes = 0.0;
    for (int k = 0; k < 18; k++) {
      float fk = float(k);
      float tk = fract(hash(vec2(fk, 1.3)) + time * (0.012 + 0.01 * hash(vec2(fk, 4.1))));
      vec2 pk = bez(a, m, c, tk);
      vec2 nk = normalize(bez(a, m, c, min(1.0, tk + 0.01)) - pk);
      pk += vec2(-nk.y, nk.x) * (hash(vec2(fk, 7.7)) - 0.5) * 0.02 * sin(time * 0.7 + fk);
      float dk = length(q - pk);
      motes += exp(-dk * dk / (0.0022 * 0.0022)) * smoothstep(0.0, 0.1, tk) * smoothstep(1.0, 0.8, tk);
    }
    return tint * (thread * ends + motes * 0.8);
  }

  // Everything around is drawn in (30.11, «чтобы она бесконечно что-то поглощала»): faint dust from half the screen on
  // spiral paths into the hole, slow and dim far out, faster, brighter and drawn into streaks near it; behind the
  // hole's layer, so its shadow swallows them. q is the point in screen-height units, centred.
  // the whole stack at one point of the screen
  vec3 stack(vec2 b) {
    vec2 q = (b - 0.5) * vec2(aspect, 1.0);
    vec3 col = cosmosAt(b + pointer * depth.x);
    vec4 h = holeAt(b + pointer * depth.y);
    // the dust drawn into the hole (its own layer, DUST_*): behind the hole, so its shadow swallows it
    if (extras > 0.0) col += texture(tDust, b + pointer * depth.y).rgb * extras;
    col = col * (1.0 - h.a) + h.rgb;
    if (extras > 0.0) col += stream(q) * extras;
    vec4 e = lit(tEarth, b + pointer * depth.z, exposure.x);
    col = col * (1.0 - e.a) + e.rgb;
    // a quiet halo behind the logo, breathing (27.11, «ореол на лого»)
    vec2 lq = (q - vec2(0.0, 0.07)) * vec2(0.85, 1.0);
    col += vec3(0.7, 0.69, 0.9) * exp(-dot(lq, lq) / (0.17 * 0.17)) * (0.07 + 0.02 * sin(time * 0.6)) * extras;
    vec4 l = lit(tLogo, b + pointer * depth.w, exposure.y) * logoFade;
    col = col * (1.0 - l.a) + l.rgb;
    return col;
  }

  // the picture is taken a hair inside its edges (so a sliding layer never shows its border)
  vec2 view(vec2 u) { return 0.5 + (u - 0.5) * 0.97; }

  float cloudNoise(vec2 p) {
    vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
  }
  float cloudFbm(vec2 p) { float a = 0.5, s = 0.0; for (int i = 0; i < 5; i++) { s += a * cloudNoise(p); p = p * 2.03 + 1.7; a *= 0.5; } return s; }

  // the clouds the eye falls through on the way into the Earth: layers rushing outwards from the middle
  vec3 throughClouds(vec3 col, vec2 q) {
    if (clouds <= 0.0) return col;
    for (int i = 0; i < 4; i++) {
      float fi = float(i);
      float s = fract(time * 0.55 + fi / 4.0);
      float scale = mix(3.2, 0.25, s);
      float n = cloudFbm(q * scale + vec2(fi * 7.1, fi * 3.3));
      float a = smoothstep(0.42, 0.78, n) * sin(s * 3.14159) * clouds;
      vec3 c = mix(vec3(0.55, 0.62, 0.75), vec3(0.95, 0.97, 1.0), smoothstep(0.5, 0.9, n));
      col = mix(col, c, clamp(a, 0.0, 1.0));
    }
    return col;
  }

  vec3 frame(vec2 u) {
    vec2 b = view(u);
    vec3 col = stack(b);
    vec2 P = (b + pan) * res;
    // stars only in open sky: never in front of the Earth or inside the hole's shadow
    float body = max(texture(tEarth, b + pointer * depth.z).a, holeAt(b + pointer * depth.y).a);
    col += flares(P) * (1.0 - body) + dust(P) * (1.0 - smear * 4.0);
    return col;
  }

  void main() {
    vec2 p = uv - 0.5;
    // no bending (27.11, Lelouch: the hole, the planet and the cosmos must keep their shape): the layers only slide
    // by their depth; the picture is taken a hair inside its edges so a sliding layer never shows its border
    vec3 col;
    if (smear <= 0.0) {
      col = frame(uv);
    } else {
      // the fly-in (27.11): speed smears everything towards the middle of the screen
      col = vec3(0.0);
      for (int i = 0; i < 9; i++) {
        float k = float(i) / 8.0;
        col += frame(mix(uv, vec2(0.5), k * smear));
      }
      col /= 9.0;
    }
    float r2 = dot(p, p);
    col = throughClouds(col, p * vec2(aspect, 1.0));
    // the corners fall into the void, deeper as the eye flies (but not in the clouds); then white, and at the end dark
    col *= 1.0 - smoothstep(0.2 - 0.1 * fly, 0.62 - 0.2 * fly, r2) * (0.5 + 0.3 * fly) * (1.0 - clouds);
    col = mix(col, vec3(0.93, 0.95, 1.0), whiteout);
    col *= 1.0 - darkout;
    col += (fract(sin(dot(uv * res, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) * 0.008;
    o = vec4(col * reveal, 1.0);
  }`;

/*
 * The dust drawn into the hole (30.11, «чтобы она бесконечно что-то поглощала»): faint motes from half the screen on
 * spiral paths into the hole, slow and dim far out, faster, brighter and drawn into streaks near it. Each is one small
 * quad round its streak (heads and tails from rocks.ts, motesAt, once a frame), drawn into its own layer that the last
 * pass lays under the hole; done per pixel over half the screen it cost more than the rest of that pass.
 */
const DUST_VS = /* glsl */ `
  #define MOTES ${MOTES}
  in vec3 position;               // x the mote, y along its quad (0 tail .. 1 head), z across (-1 .. 1)
  uniform vec4 infA[MOTES], infB[MOTES];
  uniform float aspect;
  out vec2 vq;
  flat out vec4 vP;
  flat out vec4 vQ;
  void main() {
    int k = int(position.x + 0.5);
    vP = infA[k];
    vQ = infB[k];
    if (vQ.y <= 0.0) { gl_Position = vec4(2.0, 2.0, 0.0, 1.0); return; }
    vec2 d = vP.xy - vP.zw;
    float L = length(d);
    vec2 dir = L > 1e-6 ? d / L : vec2(1.0, 0.0);
    float pad = vQ.x * 4.0;
    vq = mix(vP.zw - dir * pad, vP.xy + dir * pad, position.y) + vec2(-dir.y, dir.x) * position.z * pad;
    vec2 s = vec2((0.2 - 0.5) * aspect, 0.24) + vq;   // the hole's place, in screen heights from the centre
    gl_Position = vec4(2.0 * s.x / aspect, 2.0 * s.y, 0.0, 1.0);
  }`;

const DUST_FS = /* glsl */ `
  precision highp float;
  in vec2 vq;
  flat in vec4 vP;
  flat in vec4 vQ;
  out vec4 o;
  void main() {
    vec2 pa = vq - vP.zw, ba = vP.xy - vP.zw;
    float h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-10), 0.0, 1.0);
    vec2 dv = pa - ba * h;
    float g = exp(-dot(dv, dv) / (vQ.x * vQ.x)) * (0.35 + 0.65 * h) * vQ.y;
    o = vec4(mix(vec3(0.6, 0.55, 0.95), vec3(0.95, 0.95, 1.0), vQ.z) * g, 1.0);
  }`;

/*
 * The glow (27.11, «свечение»): the bright parts of the picture — the disk of the hole, the Earth's limb and lights,
 * the chrome's highlights, the stars — are lifted out, blurred wide at two sizes and laid back over it, so light spills
 * a little into the dark around it and the picture holds together as one frame.
 */
const BRIGHT_FS = /* glsl */ `
  precision highp float;
  in vec2 uv; out vec4 o;
  uniform sampler2D t;
  uniform vec2 texel;
  void main() {
    vec3 c = 0.25 * (texture(t, uv + texel * vec2(-0.5, -0.5)).rgb + texture(t, uv + texel * vec2(0.5, -0.5)).rgb
                   + texture(t, uv + texel * vec2(-0.5, 0.5)).rgb + texture(t, uv + texel * vec2(0.5, 0.5)).rgb);
    float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
    o = vec4(c * smoothstep(0.42, 0.95, l), 1.0);
  }`;

const BLUR_FS = /* glsl */ `
  precision highp float;
  in vec2 uv; out vec4 o;
  uniform sampler2D t;
  uniform vec2 step_;
  void main() {
    vec3 c = texture(t, uv).rgb * 0.227027;
    c += (texture(t, uv + step_ * 1.384615).rgb + texture(t, uv - step_ * 1.384615).rgb) * 0.316216;
    c += (texture(t, uv + step_ * 3.230769).rgb + texture(t, uv - step_ * 3.230769).rgb) * 0.070270;
    o = vec4(c, 1.0);
  }`;

const FINAL_FS = /* glsl */ `
  precision highp float;
  in vec2 uv; out vec4 o;
  uniform sampler2D t, glowA, glowB;
  void main() {
    vec3 c = texture(t, uv).rgb + texture(glowA, uv).rgb * 0.45 + texture(glowB, uv).rgb * 0.55;
    o = vec4(c, 1.0);
  }`;

export interface TitleStage {
  /** Size in device pixels; `density` is the screen's pixel ratio the cosmos is scaled by. */
  resize(width: number, height: number, density: number): void;
  /** One frame: `t` the stage's clock in seconds, the cursor -0.5..0.5 (y down) and its speed. */
  render(t: number, dt: number, cursor: { x: number; y: number }, flick: { x: number; y: number }): void;
  ready(): boolean;
  /** The layers slide with the cursor by their depth (on), or stand still (off). */
  setParallax(on: boolean): void;
  /** The flight of the logo, with the camera behind it: where to, and how far (0 standing .. 1 arrived, all dark). */
  setFlight(target: FlightTarget | null, f: number): void;
  /** Quality step 0 (sharpest) .. HOLE_SCALES.length - 1: how fine the black hole is traced. */
  setQuality(step: number): void;
  dispose(): void;
}

/** The liquid glass layer: off until a version that matches his sheet. */
const LIQUID_ON = false;

/** How far each layer slides with the cursor: cosmos, black hole, Earth, logo. */
const PARALLAX: [number, number, number, number] = [0.006, 0.016, 0.026, 0.012];

/** Where the eye starts, and how deep the Earth and the black hole stand in the world (the logo is at 0). */
const EYE_Z = 8;
const EARTH_Z = -14;
const HOLE_Z = -40;
/** How long the way in lasts (for now a fade to dark), seconds. */
export const FLIGHT_S = 0.9;
export type FlightTarget = 'hole' | 'earth';

const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/**
 * The black hole is traced over the whole screen at a share of its size (the tracing is the heavy part): what each
 * quality step draws it at. TitleStage moves the step down when frames come late and back up when there is room.
 */
export const HOLE_SCALES = [1, 0.85, 0.72, 0.6, 0.5];

/** The black hole's square: its centre up on the left (mirrored to the Earth), 1.25 screen heights wide. */
const HOLE = { x: 0.2, y: 0.26, size: 1.25, scale: 1 };

export function createTitleStage(canvas: OffscreenCanvas | HTMLCanvasElement): TitleStage {
  const renderer = new THREE.WebGLRenderer({ canvas, alpha: false, antialias: false, powerPreference: 'high-performance' });
  renderer.setPixelRatio(1);
  renderer.autoClear = true;

  const quadGeo = new THREE.PlaneGeometry(2, 2);
  const flat = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const quad = (material: THREE.RawShaderMaterial) => {
    const m = new THREE.Mesh(quadGeo, material);
    m.frustumCulled = false;
    return m;
  };

  const target = (w: number, h: number, hdr: boolean, msaa = 0) =>
    new THREE.WebGLRenderTarget(w, h, { type: hdr ? THREE.HalfFloatType : THREE.UnsignedByteType, depthBuffer: hdr, samples: msaa });
  const rtCosmos = target(16, 16, false);
  const rtHole = target(16, 16, false);
  const rtEarth = target(16, 16, true, 4);
  const rtLogo = target(16, 16, true, 4);
  // the picture under the liquid glass: the stage's last pass draws here, the glass is drawn over it onto the screen
  const rtBase = target(16, 16, false);
  const rtDust = target(16, 16, true);

  const cosmosMat = new THREE.RawShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: COSMOS_VS,
    fragmentShader: strip(COSMOS_FS),
    uniforms: { res: { value: new THREE.Vector2(1, 1) }, time: { value: 0 }, scale: { value: 1 }, pan: { value: new THREE.Vector2() } },
    depthTest: false,
    depthWrite: false,
  });
  const rockFrame = newRockFrame();
  const moteA = new Float32Array(MOTES * 4), moteB = new Float32Array(MOTES * 4);
  if (!HOLE_FS.includes(`const int NR = ${ROCKS};`)) throw new Error('rocks: the shader and rocks.ts disagree on how many');
  let holeScale = HOLE_SCALES[1]!, size = { w: 16, h: 16 };
  const holeMat = new THREE.RawShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: QUAD_VS,
    fragmentShader: strip(HOLE_FS),
    uniforms: {
      res: { value: new THREE.Vector2(1, 1) },
      time: { value: 0 },
      camO: { value: new THREE.Vector3() },
      camR: { value: new THREE.Vector3() },
      camU: { value: new THREE.Vector3() },
      camF: { value: new THREE.Vector3() },
      tanH: { value: 0.34 },
      aspect: { value: 1 },
      diskTime: { value: 0 },
      excite: { value: 0 },
      ringFlash: { value: 0 },
      rkP: { value: rockFrame.P },
      rkV: { value: rockFrame.V },
      rkT: { value: rockFrame.T },
      rkU: { value: rockFrame.U },
      rkB: { value: rockFrame.B },
      rkS: { value: rockFrame.S },
      flare: { value: rockFrame.F },
    },
    depthTest: false,
    depthWrite: false,
  });
  const composeMat = new THREE.RawShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: QUAD_VS,
    fragmentShader: COMPOSE_FS,
    uniforms: {
      tCosmos: { value: rtCosmos.texture },
      tHole: { value: rtHole.texture },
      tEarth: { value: rtEarth.texture },
      tLogo: { value: rtLogo.texture },
      tDust: { value: rtDust.texture },
      pointer: { value: new THREE.Vector2() },
      holeRect: { value: new THREE.Vector4() },
      aspect: { value: 1 },
      reveal: { value: 0 },
      fly: { value: 0 },
      pan: { value: new THREE.Vector2() },
      smear: { value: 0 },
      clouds: { value: 0 },
      whiteout: { value: 0 },
      darkout: { value: 0 },
      extras: { value: 1 },
      logoFade: { value: 1 },
      depth: { value: new THREE.Vector4(0, 0, 0, 0) },
      exposure: { value: new THREE.Vector2(1.05 / 0.6, 0.62 / 0.6) },
      res: { value: new THREE.Vector2(1, 1) },
      time: { value: 0 },
    },
    depthTest: false,
    depthWrite: false,
  });
  const dustGeo = new THREE.BufferGeometry();
  {
    const at = new Float32Array(MOTES * 4 * 3), index: number[] = [];
    for (let k = 0; k < MOTES; k += 1) {
      [[0, -1], [1, -1], [1, 1], [0, 1]].forEach(([y, z], j) => at.set([k, y!, z!], (k * 4 + j) * 3));
      index.push(k * 4, k * 4 + 1, k * 4 + 2, k * 4, k * 4 + 2, k * 4 + 3);
    }
    dustGeo.setAttribute('position', new THREE.BufferAttribute(at, 3));
    dustGeo.setIndex(index);
  }
  const dustMat = new THREE.RawShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: DUST_VS,
    fragmentShader: DUST_FS,
    uniforms: { infA: { value: moteA }, infB: { value: moteB }, aspect: { value: 1 } },
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthTest: false,
    depthWrite: false,
  });
  const dust = new THREE.Mesh(dustGeo, dustMat);
  dust.frustumCulled = false;
  const cosmosQuad = quad(cosmosMat), holeQuad = quad(holeMat), composeQuad = quad(composeMat);

  // One world for the fly-in (27.11): the logo in front (z 0), the Earth deeper, the black hole far behind; the
  // camera starts at z 8 as before, so the first picture is the same, and then follows the logo wherever it flies.
  const logo = createLogoLayer(renderer);
  const cam = logo.camera;
  const earth = createEarthLayer(renderer, undefined, { camera: cam, depth: EARTH_Z, eyeZ: EYE_Z });
  // chrome shards drifting round the logo
  // with the photo logo the shards are the very pieces it breaks into (28.11, Lelouch)
  const shards = createShards(logo.scene, photoLogo() ? logo.pieces(12) : null);
  const BASE_FOV = cam.fov;
  const logoWidth = () => 0.3 * 2 * EYE_Z * Math.tan(THREE.MathUtils.degToRad(BASE_FOV / 2));
  const holeCentre = new THREE.Vector3();
  const liquid = createLiquidLayer();
  liquid.setBehind(rtBase.texture);
  // the picture goes onto the screen exactly as it is (a plain copy, no colour conversion), the glass over it
  // the glow: half size (bright parts, blurred) and a quarter size (blurred wider), ping-ponged
  const rtGlowA = target(16, 16, true), rtGlowA2 = target(16, 16, true), rtGlowB = target(16, 16, true), rtGlowB2 = target(16, 16, true);
  const pass = (fs: string, uniforms: Record<string, THREE.IUniform>) =>
    new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: QUAD_VS, fragmentShader: fs, uniforms, depthTest: false, depthWrite: false });
  const brightMat = pass(BRIGHT_FS, { t: { value: rtBase.texture }, texel: { value: new THREE.Vector2() } });
  const blurMat = pass(BLUR_FS, { t: { value: null }, step_: { value: new THREE.Vector2() } });
  const copyMat = pass(FINAL_FS, { t: { value: rtBase.texture }, glowA: { value: rtGlowA.texture }, glowB: { value: rtGlowB.texture } });
  const brightQuad = quad(brightMat), blurQuad = quad(blurMat);
  const copyQuad = quad(copyMat);
  const blur = (from: THREE.WebGLRenderTarget, to: THREE.WebGLRenderTarget, dx: number, dy: number) => {
    blurMat.uniforms['t']!.value = from.texture;
    (blurMat.uniforms['step_']!.value as THREE.Vector2).set(dx / from.width, dy / from.height);
    renderer.setRenderTarget(to);
    renderer.render(blurQuad, flat);
  };

  let lastCosmos = -1, lastEarth = -1;
  let flightTarget: FlightTarget | null = null, flightF = 0, lastT = -1;
  const camHome = new THREE.Vector3(0, 0, EYE_Z);
  const v = new THREE.Vector3(), w = new THREE.Vector3();

  /*
   * The hole's own frame. Its shader was made with its eye at 28 radii, looking along its −z, the disk tilted 0.11 rad
   * towards that eye and the picture rolled −0.32 rad. That look is tied to the line from the stage's starting eye to the
   * hole's place in the world: whatever the eye does later (flies, turns), the hole is seen from there, in true 3D.
   * One radius of the hole is `holeUnit` world units, so from the start it is just as big on the screen as before.
   */
  const holeMap = { F: new THREE.Vector3(), R: new THREE.Vector3(), U: new THREE.Vector3(), fl: new THREE.Vector3(), rl: new THREE.Vector3(), ul: new THREE.Vector3() };
  let holeUnit = 1;
  const holeFrame = () => {
    holeMap.F.copy(holeCentre).sub(camHome).normalize();
    holeMap.R.crossVectors(holeMap.F, new THREE.Vector3(0, 1, 0)).normalize();
    holeMap.U.crossVectors(holeMap.R, holeMap.F);
    const incl = 0.11, roll = -0.32;
    const eye = new THREE.Vector3(0, Math.sin(incl), -Math.cos(incl));
    const fw = eye.clone().negate();
    const rt = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), fw).normalize();
    const up = new THREE.Vector3().crossVectors(fw, rt);
    const c = Math.cos(roll), sn = Math.sin(roll);
    holeMap.fl.copy(fw);
    holeMap.rl.copy(rt).multiplyScalar(c).addScaledVector(up, -sn);
    holeMap.ul.copy(rt).multiplyScalar(sn).addScaledVector(up, c);
    // the old picture's half height was a tangent of 0.4 at 28 radii; the stage's camera has its own field of view
    // (measured against the old picture: the off-centre view makes it look ~15 % bigger, so it is set that much farther)
    holeUnit = holeCentre.distanceTo(camHome) / (1.15 * (28 * 0.4) / Math.tan(THREE.MathUtils.degToRad(cam.fov / 2)));
  };
  const toHole = (vw: THREE.Vector3, out: THREE.Vector3) =>
    out.copy(holeMap.fl).multiplyScalar(vw.dot(holeMap.F)).addScaledVector(holeMap.rl, vw.dot(holeMap.R)).addScaledVector(holeMap.ul, vw.dot(holeMap.U));
  const placeHole = () => {
    const u = holeMat.uniforms;
    toHole(v.copy(cam.position).sub(holeCentre), u['camO']!.value as THREE.Vector3).divideScalar(holeUnit);
    toHole(w.set(1, 0, 0).applyQuaternion(cam.quaternion), u['camR']!.value as THREE.Vector3);
    toHole(w.set(0, 1, 0).applyQuaternion(cam.quaternion), u['camU']!.value as THREE.Vector3);
    toHole(w.set(0, 0, -1).applyQuaternion(cam.quaternion), u['camF']!.value as THREE.Vector3);
    u['tanH']!.value = Math.tan(THREE.MathUtils.degToRad(cam.fov / 2));
    u['aspect']!.value = cam.aspect;
  };

  /*
   * No flight any more (27.11, Lelouch: the fly-in made the title screen look cheaper than it is standing still; he has
   * another idea for the way in). Entering only fades the picture to dark, until that idea is built.
   */
  const fly = () => {
    composeMat.uniforms['darkout']!.value = flightTarget ? smooth(0, 1, flightF) : 0;
  };

  let shownAt = -1;

  return {
    resize(width, height, density) {
      renderer.setSize(width, height, false);
      rtCosmos.setSize(width, height);
      rtEarth.setSize(width, height);
      rtLogo.setSize(width, height);
      rtBase.setSize(width, height);
      rtDust.setSize(width, height);
      dustMat.uniforms['aspect']!.value = width / height;
      const gw = Math.max(1, Math.round(width / 2)), gh = Math.max(1, Math.round(height / 2));
      rtGlowA.setSize(gw, gh);
      rtGlowA2.setSize(gw, gh);
      rtGlowB.setSize(Math.max(1, Math.round(gw / 2)), Math.max(1, Math.round(gh / 2)));
      rtGlowB2.setSize(Math.max(1, Math.round(gw / 2)), Math.max(1, Math.round(gh / 2)));
      (brightMat.uniforms['texel']!.value as THREE.Vector2).set(1 / width, 1 / height);
      liquid.resize(width, height);
      size = { w: width, h: height };
      const hw = Math.max(1, Math.round(width * holeScale)), hh = Math.max(1, Math.round(height * holeScale));
      rtHole.setSize(hw, hh);
      cosmosMat.uniforms['res']!.value.set(width, height);
      cosmosMat.uniforms['scale']!.value = density;
      holeMat.uniforms['res']!.value.set(hw, hh);
      composeMat.uniforms['aspect']!.value = width / height;
      composeMat.uniforms['res']!.value.set(width, height);
      composeMat.uniforms['holeRect']!.value.set(HOLE.x, 1 - HOLE.y, (HOLE.size * height) / width, HOLE.size);
      {
        const half = (EYE_Z - HOLE_Z) * Math.tan(THREE.MathUtils.degToRad(cam.fov / 2));
        holeCentre.set((HOLE.x - 0.5) * 2 * half * (width / height), (0.5 - HOLE.y) * 2 * half, HOLE_Z);
      }
      earth.resize(width, height);
      logo.resize(width, height);
      holeFrame();
      lastCosmos = lastEarth = -1;
    },
    ready: () => earth.ready(),
    setFlight(target, f) {
      flightTarget = target;
      flightF = target ? Math.min(1, Math.max(0, f)) : 0;
    },
    setQuality(step) {
      const next = HOLE_SCALES[Math.min(HOLE_SCALES.length - 1, Math.max(0, Math.round(step)))]!;
      if (next === holeScale) return;
      holeScale = next;
      const hw = Math.max(1, Math.round(size.w * holeScale)), hh = Math.max(1, Math.round(size.h * holeScale));
      rtHole.setSize(hw, hh);
      holeMat.uniforms['res']!.value.set(hw, hh);
    },
    setParallax(on) {
      // 27.11, Lelouch wants to compare the scene with and without the depth effect: off by default
      composeMat.uniforms['depth']!.value.set(...(on ? PARALLAX : [0, 0, 0, 0]));
    },
    render(t, dt, cursor, flick) {
      const step = lastT < 0 ? 0 : Math.max(0, Math.min(0.1, t - lastT));
      lastT = t;
      holeMat.uniforms['diskTime']!.value = (holeMat.uniforms['diskTime']!.value as number) + step;
      fly();
      placeHole();
      shards.update(t, step, logo.home(), logoWidth(), 0);
      const flying = flightTarget !== null;
      if (flying) lastCosmos = lastEarth = -1;
      // the far layers change slowly and are redrawn less often; the cursor moves them in the last pass, every frame
      if (lastCosmos < 0 || t - lastCosmos > 1 / 15) {
        lastCosmos = t;
        cosmosMat.uniforms['time']!.value = t;
        renderer.setRenderTarget(rtCosmos);
        renderer.render(cosmosQuad, flat);
      }
      // the hole every frame: its rocks fly fast, and at half the frame rate they jumped (30.11, «фризит»)
      {
        holeMat.uniforms['time']!.value = t;
        rocksAt(t, rockFrame);
        renderer.setRenderTarget(rtHole);
        renderer.setClearColor(0x000000, 0);
        renderer.clear();
        renderer.render(holeQuad, flat);
      }
      if (lastEarth < 0 || t - lastEarth > 1 / 30) {
        lastEarth = t;
        earth.update(t);
        renderer.setRenderTarget(rtEarth);
        renderer.setClearColor(0x000000, 0);
        renderer.render(earth.scene, earth.camera);
      }
      logo.update(t, dt, flying ? { x: 0, y: 0 } : cursor, flying ? { x: 0, y: 0 } : flick);
      renderer.setRenderTarget(rtLogo);
      renderer.setClearColor(0x000000, 0);
      renderer.render(logo.scene, logo.camera);

      if (shownAt < 0 && earth.ready()) shownAt = t;
      composeMat.uniforms['reveal']!.value = shownAt < 0 ? 0 : Math.min(1, (t - shownAt) / 1.4);
      composeMat.uniforms['pointer']!.value.set(cursor.x, -cursor.y);
      composeMat.uniforms['time']!.value = t;
      motesAt(t, moteA, moteB);
      renderer.setRenderTarget(rtDust);
      renderer.setClearColor(0x000000, 0);
      renderer.clear();
      renderer.render(dust, flat);
      renderer.setRenderTarget(rtBase);
      renderer.render(composeQuad, flat);
      // the glow: bright parts at half size, blurred twice; then a quarter size from that, blurred wider
      renderer.setRenderTarget(rtGlowA2);
      renderer.render(brightQuad, flat);
      blur(rtGlowA2, rtGlowA, 1, 0);
      blur(rtGlowA, rtGlowA2, 0, 1);
      blur(rtGlowA2, rtGlowA, 1.6, 0);
      blur(rtGlowA, rtGlowA2, 0, 1.6);
      blur(rtGlowA2, rtGlowA, 0, 0);
      blur(rtGlowA, rtGlowB2, 2, 0);
      blur(rtGlowB2, rtGlowB, 0, 2);
      blur(rtGlowB, rtGlowB2, 3, 0);
      blur(rtGlowB2, rtGlowB, 0, 3);
      renderer.setRenderTarget(null);
      renderer.render(copyQuad, flat);
      // the liquid glass over the picture — PUT ASIDE 27.11 (Lelouch: not like the sheet yet; next try likely Blender,
      // scripts/title-liquid/liquid_render.py); the layer stays in code, off
      if (LIQUID_ON) {
        liquid.update(shownAt < 0 ? 0 : t - shownAt);
        renderer.autoClear = false;
        renderer.clearDepth();
        renderer.render(liquid.scene, liquid.camera);
        renderer.autoClear = true;
      }
    },
    dispose() {
      earth.dispose();
      logo.dispose();
      shards.dispose();
      liquid.dispose();
      for (const rt of [rtCosmos, rtHole, rtEarth, rtLogo, rtBase, rtDust, rtGlowA, rtGlowA2, rtGlowB, rtGlowB2]) rt.dispose();
      for (const m of [cosmosMat, holeMat, composeMat, copyMat, brightMat, blurMat, dustMat]) m.dispose();
      dustGeo.dispose();
      quadGeo.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
    },
  };
}
