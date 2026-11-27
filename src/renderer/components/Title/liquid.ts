import * as THREE from 'three';

/*
 * The liquid glass of the title screen (27.11, Lelouch: «жидкое стекло, текучий, по всей сцене, как на референсе»;
 * after tentacles of its own: «повтори с фото, потом поиграемся с узором»; after a flat height-map glass that read as
 * grey plastic: «тебе нужно сделать наполнение кнопок в REVERSE в 3D»).
 *
 * The streams follow his sheet (Downloads/Revise_space_scene_with_chrome…jpg), mirrored like the rest of the scene
 * (there the Earth is on the left, here on the right): the thick twisted stream that comes down from the top and runs
 * onto the Earth, its thinner strands, the hook at the edge with its drip, the ribbon along the top, the long stream
 * that ends in a heavy drop, the stream down the edge with the big bubble, the small bubbles. Points are in percent of
 * the screen (x across, y down) with a radius in percent of its height; Catmull-Rom makes them smooth curves.
 *
 * Each stream is a 3D tube of changing thickness with round ends, each bubble a sphere, all of the live plates' lit
 * glass (see GLASS_FS). Alive: the glass pours in from the roots when the screen opens; the points sway, each a
 * little on its own and in depth, so the streams twist; swellings run down every stream; light currents and sparkles
 * flow with it; the bubbles bob.
 */

type Pt = [x: number, y: number, r: number];

// mirrored from the sheet: x here = 100 - x there
const STREAMS: Pt[][] = [
  // the thick twisted stream from the top, running down onto the Earth
  [[70, -2, 1.3], [74, 4, 1.8], [79, 7, 2.4], [82, 11, 2.8], [81, 16, 2.3], [82, 22, 1.7], [84, 30, 1.6], [87, 37, 1.5], [90, 43, 1.3], [92, 48, 0.9]],
  // its second root at the top
  [[84, -2, 1.1], [82, 4, 1.5], [80, 9, 2.0]],
  // a thin strand beside it
  [[79, 16, 0.9], [77, 24, 0.8], [77, 31, 0.7], [79, 38, 0.6], [81, 43, 0.4]],
  // the hook at the edge with its drip
  [[102, 23, 1.6], [98, 25, 1.5], [96, 27, 1.3], [95, 30, 1.1], [95, 34, 0.8], [95.3, 36.5, 1.1]],
  [[101, 27, 0.8], [98.5, 32, 0.6], [98, 38, 0.4]],
  // the ribbon along the top, kept above the black hole's shadow
  [[23, 14, 1.0], [18, 12, 1.5], [13, 13, 2.1], [9, 14, 1.8], [5, 16, 1.6], [-2, 18, 1.4]],
  // a thin arc from the top
  [[29, -2, 0.6], [24, 5, 0.6], [20, 9, 0.7]],
  // the long stream down the left that ends in a heavy drop (moved a little left: the shadow of the hole stays clear)
  [[8, -2, 1.0], [9, 8, 1.2], [10, 16, 1.4], [11, 24, 1.3], [12, 30, 1.1], [14, 36, 1.0], [16, 43, 0.9], [18.5, 49, 0.8], [20.5, 54, 2.0], [21.2, 56.5, 3.0]],
  // the stream down the edge
  [[-2, 44, 1.4], [3, 50, 1.8], [5, 56, 2.0], [7, 62, 1.8], [9, 68, 1.6], [10, 74, 1.6], [9, 80, 1.8], [7, 86, 2.0], [5, 92, 2.2], [3, 102, 2.4]],
  // the curl up at the edge
  [[-1, 48, 1.2], [2, 40, 1.0], [-1, 34, 0.8]],
];

// bubbles: [x, y, r]
const BUBBLES: Pt[] = [
  [8, 78, 4.2],
  [73, 16, 1.4],
  [76, 27, 1.1],
  [32, 6, 1.4],
  [25, 23, 1.0],
  [5, 32, 1.3],
  [7.5, 35.5, 0.6],
  [18, 78, 1.0],
];

const SUB = 6; // curve samples between two points of the sheet
const RADIAL = 28;
/** The sheet's streams are thick: its radii, read off a grid, came out about half of what the eye sees. */
const THICK = 1.8;
/** Rings of the round cap at each end. */
const CAP = 6;
/** How long the glass takes to pour into the streams when the screen opens, seconds. */
const POUR_S = 2.4;

/** Catmull-Rom through the points (the ends repeated), SUB samples per span. */
function curve(pts: Pt[]): Pt[] {
  const out: Pt[] = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)]!, p1 = pts[i]!, p2 = pts[i + 1]!, p3 = pts[Math.min(pts.length - 1, i + 2)]!;
    for (let k = 0; k < SUB; k++) {
      const t = k / SUB, t2 = t * t, t3 = t2 * t;
      const cr = (a: number, b: number, c: number, d: number) => 0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
      out.push([cr(p0[0], p1[0], p2[0], p3[0]), cr(p0[1], p1[1], p2[1], p3[1]), Math.max(0.15, cr(p0[2], p1[2], p2[2], p3[2]))]);
    }
  }
  out.push(pts[pts.length - 1]!);
  return out;
}

/*
 * Clear liquid glass, as on his sheet (27.11, «более прозрачным, посмотри на референс»; the milky lit glass of the
 * plates carried onto the tubes read as opaque grey). The picture behind shows through it, bent by the surface (a
 * lens: little in the middle, strongly towards the sides) with its colours parting slightly; towards the silhouette
 * the glass turns into a mirror (Fresnel) of a dark studio with a few narrow bright strips of light, which gives the
 * chrome-white streaks along the edges; a thin dark line just inside the edge and a bright one on it, sharp highlights
 * from two lights. While it pours in, a faint glowing front runs ahead. Colours are written for the eye, like the
 * picture behind (no colour-space conversion).
 */
const GLASS_VS = /* glsl */ `
  attribute vec2 aSurf;          // x: along the stream 0..1 (0 = root), y: around it 0..1
  varying vec2 vSurf;
  varying vec3 vN;
  varying vec3 vV;
  varying vec3 vNv;              // the normal as the eye sees it, for the bend
  void main() {
    vSurf = aSurf;
    vec4 w = modelMatrix * vec4(position, 1.0);
    vN = normalize(mat3(modelMatrix) * normal);
    vNv = normalize(normalMatrix * normal);
    vV = normalize(cameraPosition - w.xyz);
    gl_Position = projectionMatrix * viewMatrix * w;
  }`;

const GLASS_FS = /* glsl */ `
  uniform float time, fill;
  uniform sampler2D tBase;       // the picture behind the glass
  uniform vec2 screen;           // its size in pixels
  varying vec2 vSurf;
  varying vec3 vN;
  varying vec3 vV;
  varying vec3 vNv;

  // the studio the glass mirrors: dark, with a wide softbox above, two tall strips at the sides, a low thin one,
  // a breath of the hole's violet on the left and the Earth's gold on the right
  vec3 studio(vec3 r) {
    vec3 c = vec3(0.05, 0.055, 0.075) + vec3(0.18, 0.19, 0.22) * smoothstep(-0.6, 0.6, r.y);
    c += vec3(1.0) * smoothstep(0.55, 0.85, r.y) * smoothstep(0.95, 0.3, abs(r.x)) * 2.2;
    c += vec3(0.95, 0.97, 1.0) * exp(-pow((r.x + 0.62) * 9.0, 2.0)) * smoothstep(-0.5, 0.5, r.y) * 1.4;
    c += vec3(0.95, 0.97, 1.0) * exp(-pow((r.x - 0.7) * 11.0, 2.0)) * smoothstep(-0.3, 0.6, r.y) * 1.0;
    c += vec3(0.9, 0.92, 1.0) * exp(-pow((r.y + 0.35) * 12.0, 2.0)) * 0.5;
    c += vec3(0.55, 0.38, 0.85) * smoothstep(0.1, -0.9, r.x) * 0.1 + vec3(1.0, 0.78, 0.5) * smoothstep(0.1, 0.9, r.x) * smoothstep(0.0, -0.8, r.y) * 0.08;
    return c;
  }

  void main() {
    float front = fill * 1.08;
    if (vSurf.x > front) discard;
    vec3 N = normalize(vN), V = normalize(vV), Nv = normalize(vNv);
    float facing = clamp(dot(N, V), 0.0, 1.0);
    float edge = 1.0 - facing;

    // what lies behind, bent by the lens of the stream, the colours parting a little towards the sides
    vec2 suv = gl_FragCoord.xy / screen;
    vec2 bend = -Nv.xy * (0.012 + 0.05 * pow(edge, 1.5));
    vec3 under = vec3(texture2D(tBase, suv + bend * 1.06).r, texture2D(tBase, suv + bend).g, texture2D(tBase, suv + bend * 0.94).b);
    // clear glass, a touch cooler, a little brighter in its body (it gathers light), darker towards the sides
    under *= vec3(0.96, 0.98, 1.03) * (1.0 + 0.12 * facing);
    under *= 1.0 - 0.3 * smoothstep(0.6, 0.95, edge);

    // a mirror towards the silhouette
    vec3 R = reflect(-V, N);
    float fres = 0.05 + 0.95 * pow(edge, 2.6);
    vec3 col = mix(under, studio(R), clamp(fres * 1.15 + 0.06, 0.0, 1.0));
    // sharp highlights from two lights
    vec3 l1 = normalize(vec3(-0.5, 0.7, 0.6)), l2 = normalize(vec3(0.65, 0.3, 0.7));
    vec3 H1 = normalize(l1 + V), H2 = normalize(l2 + V);
    col += vec3(1.0) * (pow(max(dot(N, H1), 0.0), 260.0) * 2.2 + pow(max(dot(N, H2), 0.0), 140.0) * 0.9);
    // the outline: a bright hairline on the edge, a dark one just inside
    col += vec3(0.9, 0.93, 1.0) * smoothstep(0.86, 0.99, edge) * 0.9;
    col *= 1.0 - 0.35 * exp(-pow((edge - 0.8) / 0.06, 2.0));
    // the pour's faint glowing front
    float meniscus = exp(-pow((vSurf.x - front) / 0.02, 2.0)) * (1.0 - smoothstep(0.95, 1.0, fill));
    col += vec3(0.92, 0.95, 1.0) * meniscus * 0.5;
    gl_FragColor = vec4(col, 1.0);
  }`;

type GlassUniforms = { time: { value: number }; fill: { value: number }; tBase: { value: THREE.Texture | null }; screen: { value: THREE.Vector2 } };

function glassMaterial(uniforms: GlassUniforms) {
  return new THREE.ShaderMaterial({ uniforms, vertexShader: GLASS_VS, fragmentShader: GLASS_FS, side: THREE.DoubleSide });
}

/** One stream: a tube whose rings are moved every frame (positions and normals rewritten in place). */
class Stream {
  readonly mesh: THREE.Mesh;
  private readonly base: Pt[];
  private readonly rings: number;
  private readonly pos: THREE.BufferAttribute;
  private readonly nrm: THREE.BufferAttribute;
  private readonly centres: THREE.Vector3[];
  private readonly radii: number[];

  constructor(points: Pt[], material: THREE.Material, private readonly seed: number) {
    this.base = curve(points);
    const n = this.base.length;
    this.rings = n + 2 * CAP;
    const verts = this.rings * (RADIAL + 1);
    const geo = new THREE.BufferGeometry();
    this.pos = new THREE.BufferAttribute(new Float32Array(verts * 3), 3);
    this.nrm = new THREE.BufferAttribute(new Float32Array(verts * 3), 3);
    this.pos.setUsage(THREE.DynamicDrawUsage);
    this.nrm.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('position', this.pos);
    geo.setAttribute('normal', this.nrm);
    // where each vertex is on the surface: along the stream (caps at the very ends) and around it
    const surf = new Float32Array(verts * 2);
    for (let k = 0; k < this.rings; k++) {
      const along = k < CAP ? 0 : k >= CAP + n ? 1 : (k - CAP) / (n - 1);
      for (let j = 0; j <= RADIAL; j++) {
        const o = (k * (RADIAL + 1) + j) * 2;
        surf[o] = along;
        surf[o + 1] = j / RADIAL;
      }
    }
    geo.setAttribute('aSurf', new THREE.BufferAttribute(surf, 2));
    const idx: number[] = [];
    for (let i = 0; i < this.rings - 1; i++) {
      for (let j = 0; j < RADIAL; j++) {
        const a = i * (RADIAL + 1) + j, b = (i + 1) * (RADIAL + 1) + j;
        idx.push(a, b, a + 1, b, b + 1, a + 1);
      }
    }
    geo.setIndex(idx);
    this.mesh = new THREE.Mesh(geo, material);
    this.mesh.frustumCulled = false;
    this.centres = this.base.map(() => new THREE.Vector3());
    this.radii = this.base.map(() => 0);
  }

  /** `toWorld` maps the sheet's percent to the scene; `unit` is one percent of the screen height in the scene. */
  update(t: number, toWorld: (x: number, y: number, out: THREE.Vector3) => THREE.Vector3, unit: number) {
    const n = this.base.length, si = this.seed;
    for (let i = 0; i < n; i++) {
      const [x, y, r] = this.base[i]!;
      const s = i / (n - 1);
      const sway = 0.25 + 0.75 * s;
      const dx = sway * (0.55 * Math.sin(t * 0.42 + i * 0.12 + si * 1.9) + 0.3 * Math.sin(t * 0.23 + i * 0.05 + si));
      const dy = sway * 0.45 * Math.cos(t * 0.37 + i * 0.1 + si * 2.7);
      toWorld(x + dx, y + dy, this.centres[i]!);
      // depth: the streams weave a little towards and away from the eye, which makes them twist
      this.centres[i]!.z = unit * (1.6 * Math.sin(i * 0.11 + t * 0.3 + si * 1.3) + 0.8 * Math.sin(i * 0.27 - t * 0.21 + si));
      const swell = 1 + 0.16 * Math.sin(i * 0.2 - t * 1.5 + si * 1.3) + 0.06 * Math.sin(i * 0.45 - t * 2.3);
      this.radii[i] = r * THICK * swell * unit;
    }
    // frames carried along the curve (parallel transport), so the rings never flip
    const T = new THREE.Vector3(), N = new THREE.Vector3(), B = new THREE.Vector3(), prevT = new THREE.Vector3();
    const axis = new THREE.Vector3(), centre = new THREE.Vector3();
    const pos = this.pos.array as Float32Array, nrm = this.nrm.array as Float32Array;
    const ring = (k: number, c: THREE.Vector3, radius: number, along: number) => {
      for (let j = 0; j <= RADIAL; j++) {
        const a = (j / RADIAL) * Math.PI * 2;
        const ca = Math.cos(a), sa = Math.sin(a);
        // on a cap the surface leans along the stream: its normal mixes the ring's direction and the tangent
        const rx = N.x * ca + B.x * sa, ry = N.y * ca + B.y * sa, rz = N.z * ca + B.z * sa;
        const nx = rx * (1 - Math.abs(along)) + T.x * along, ny = ry * (1 - Math.abs(along)) + T.y * along, nz = rz * (1 - Math.abs(along)) + T.z * along;
        const l = Math.hypot(nx, ny, nz) || 1;
        const o = (k * (RADIAL + 1) + j) * 3;
        nrm[o] = nx / l;
        nrm[o + 1] = ny / l;
        nrm[o + 2] = nz / l;
        pos[o] = c.x + rx * radius;
        pos[o + 1] = c.y + ry * radius;
        pos[o + 2] = c.z + rz * radius;
      }
    };
    const tangent = (i: number, out: THREE.Vector3) => out.subVectors(this.centres[Math.min(n - 1, i + 1)]!, this.centres[Math.max(0, i - 1)]!).normalize();
    tangent(0, T);
    N.set(0, 0, 1).cross(T);
    if (N.lengthSq() < 1e-6) N.set(1, 0, 0);
    N.normalize();
    B.crossVectors(T, N);
    const cap = (end: boolean) => {
      // a round end, like half a drop
      const i = end ? n - 1 : 0;
      const c = this.centres[i]!, r = this.radii[i]!;
      for (let k = 0; k < CAP; k++) {
        const f = end ? (k + 1) / CAP : 1 - k / CAP;
        const ang = f * Math.PI * 0.5;
        centre.copy(c).addScaledVector(T, (end ? 1 : -1) * Math.sin(ang) * r);
        ring(end ? CAP + n + k : k, centre, Math.max(1e-4, Math.cos(ang) * r), (end ? 1 : -1) * Math.sin(ang));
      }
    };
    cap(false);
    for (let i = 0; i < n; i++) {
      prevT.copy(T);
      tangent(i, T);
      axis.crossVectors(prevT, T);
      const sin = axis.length();
      if (sin > 1e-6) {
        axis.divideScalar(sin);
        N.applyAxisAngle(axis, Math.asin(Math.min(1, sin)));
        B.crossVectors(T, N);
      }
      ring(CAP + i, this.centres[i]!, this.radii[i]!, 0);
    }
    cap(true);
    this.pos.needsUpdate = true;
    this.nrm.needsUpdate = true;
  }

  dispose() {
    this.mesh.geometry.dispose();
  }
}

export interface LiquidLayer {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  resize(width: number, height: number): void;
  /** The picture the glass stands over (read through it). */
  setBehind(texture: THREE.Texture): void;
  update(t: number): void;
  dispose(): void;
}

export function createLiquidLayer(): LiquidLayer {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(38, 1, 0.1, 100);
  camera.position.set(0, 0, 8);
  const uniforms: GlassUniforms = { time: { value: 0 }, fill: { value: 0 }, tBase: { value: null }, screen: { value: new THREE.Vector2(1, 1) } };
  const glass = glassMaterial(uniforms);

  const streams = STREAMS.map((pts, i) => new Stream(pts, glass, i + 1));
  for (const s of streams) scene.add(s.mesh);
  // bubbles: spheres of the same glass, their surface coordinates running pole to pole (always full)
  const bubbleGeo = new THREE.SphereGeometry(1, 48, 32);
  const uvs = bubbleGeo.getAttribute('uv') as THREE.BufferAttribute;
  const surf = new Float32Array(uvs.count * 2);
  for (let i = 0; i < uvs.count; i++) {
    surf[i * 2] = 0;
    surf[i * 2 + 1] = uvs.getX(i);
  }
  bubbleGeo.setAttribute('aSurf', new THREE.BufferAttribute(surf, 2));
  const bubbles = BUBBLES.map(() => {
    const m = new THREE.Mesh(bubbleGeo, glass);
    m.visible = false;
    scene.add(m);
    return m;
  });

  let half = 1, aspect = 1;
  const toWorld = (x: number, y: number, out: THREE.Vector3) => out.set((x / 100 - 0.5) * 2 * half * aspect, (0.5 - y / 100) * 2 * half, 0);
  const p = new THREE.Vector3();

  return {
    scene,
    camera,
    resize(width, height) {
      aspect = width / Math.max(1, height);
      camera.aspect = aspect;
      camera.updateProjectionMatrix();
      half = camera.position.z * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
      uniforms.screen.value.set(width, height);
    },
    setBehind(texture) {
      uniforms.tBase.value = texture;
    },
    update(t) {
      uniforms.time.value = t;
      // the pour, eased at both ends
      const f = Math.min(1, t / POUR_S);
      uniforms.fill.value = f * f * (3 - 2 * f);
      const unit = (2 * half) / 100;
      for (const s of streams) s.update(t, toWorld, unit);
      BUBBLES.forEach(([x, y, r], i) => {
        const b = bubbles[i]!;
        // the bubbles appear once the streams have poured, each in its turn
        const grow = Math.min(1, Math.max(0, (t - POUR_S * 0.7 - i * 0.12) / 0.5));
        b.visible = grow > 0;
        toWorld(x + 0.5 * Math.sin(t * 0.5 + i * 2.1), y + 0.6 * Math.cos(t * 0.43 + i * 1.7), p);
        b.position.set(p.x, p.y, unit * Math.sin(t * 0.3 + i));
        b.scale.setScalar(r * unit * grow * (1 + 0.04 * Math.sin(t * 1.3 + i)));
      });
    },
    dispose() {
      for (const s of streams) s.dispose();
      bubbleGeo.dispose();
      glass.dispose();
    },
  };
}
