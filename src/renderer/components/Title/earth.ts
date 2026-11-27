import * as THREE from 'three';
import dayUrl from '../../assets/earth/earth-daymap-4k.webp';
import nightUrl from '../../assets/earth/earth-nightmap-4k.webp';
import cloudsUrl from '../../assets/earth/earth-clouds-4k.webp';

/*
 * The Earth of the title screen (27.11, Lelouch: the title screen is a «level» like a game menu; the Earth stands on
 * the RIGHT, the black hole on the left). Mostly its night side faces us, with the golden lights of the cities, as on
 * his sheet; the Sun stands behind and to the left, so a thin lit crescent turns towards the middle of the screen.
 * One shader does the day and night maps across the terminator, the clouds (they drift a little faster than the
 * ground and cast a soft shadow), the sea's glint and the thin air at the rim; a second, larger shell is the glow of the
 * air around the planet. Textures: Solar System Scope (CC BY 4.0, from NASA imagery), 8K reduced to 4K WebP.
 */

const VS = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vN;
  varying vec3 vView;
  void main() {
    vUv = uv;
    vec4 world = modelMatrix * vec4(position, 1.0);
    vN = normalize(mat3(modelMatrix) * normal);
    vView = cameraPosition - world.xyz;
    gl_Position = projectionMatrix * viewMatrix * world;
  }`;

const FS = /* glsl */ `
  uniform sampler2D dayMap, nightMap, cloudMap;
  uniform vec3 sunDir;
  uniform float excite;
  uniform float cloudShift;
  varying vec2 vUv;
  varying vec3 vN;
  varying vec3 vView;
  void main() {
    vec3 N = normalize(vN), V = normalize(vView), L = normalize(sunDir);
    float ndl = dot(N, L);
    float lit = smoothstep(-0.10, 0.30, ndl);
    vec3 day = texture2D(dayMap, vUv).rgb;
    // Void Chrome: the day side a little colder and quieter than a photo
    float grey = dot(day, vec3(0.2126, 0.7152, 0.0722));
    day = mix(day, vec3(grey) * vec3(0.92, 0.97, 1.06), 0.28);
    float cloud = texture2D(cloudMap, vUv + vec2(cloudShift, 0.0)).r;
    float shade = texture2D(cloudMap, vUv + vec2(cloudShift + 0.0025, 0.0015)).r;
    // the sea: where the map is bluer than it is red
    float sea = smoothstep(0.015, 0.07, day.b - day.r) * (1.0 - cloud);
    vec3 H = normalize(L + V);
    float glint = pow(max(dot(N, H), 0.0), 110.0) * sea * lit * 0.45;
    float sun = max(ndl, 0.0);
    vec3 dayCol = day * sun * 1.55 * (1.0 - 0.45 * shade) + vec3(0.95, 0.97, 1.0) * cloud * sun * 1.15 + vec3(1.0, 0.96, 0.9) * glint;
    // the night side: the land barely seen in a cold light, the clouds a breath lighter, the cities warm gold
    // a cold moonlight, so the night side reads as a planet and not a hole (27.11, «она тёмная»)
    vec3 nightCol = day * vec3(0.03, 0.036, 0.055) + vec3(0.03, 0.035, 0.05) * cloud;
    // 27.11, Lelouch: «больше огней, а то тёмная» — the small towns brought up (a softer curve), brighter cores, and a
    // warm haze around the lit regions from a blurred read of the same map (its smaller mip levels)
    // the map has a dim glow over all the land (the Sahara is not lit): cut that floor first, keep only the cities
    vec3 cities = max(texture2D(nightMap, vUv).rgb - 0.007, 0.0) / 0.993;
    vec3 haze = max(texture2D(nightMap, vUv, 3.0).rgb - 0.02, 0.0) + max(texture2D(nightMap, vUv, 5.0).rgb - 0.02, 0.0) * 0.5;
    cities = pow(cities, vec3(0.85)) * vec3(1.8, 1.2, 0.6) * 5.6 + haze * vec3(1.0, 0.62, 0.28) * 2.2;
    vec3 col = mix(nightCol, dayCol, lit) + cities * (1.0 - lit) * (1.0 - 0.55 * cloud) * (1.0 + excite * 1.3);
    // twilight: a narrow warm band along the terminator
    col += vec3(1.0, 0.5, 0.28) * exp(-pow((ndl + 0.02) * 16.0, 2.0)) * 0.018 * (1.0 - cloud * 0.6);
    // the air at the rim: blue-silver on the lit side, a faint silver line on the night side
    float rim = pow(1.0 - max(dot(N, V), 0.0), 3.2);
    col += mix(vec3(0.10, 0.11, 0.14), vec3(0.34, 0.5, 0.86), smoothstep(-0.3, 0.5, ndl)) * rim * (0.22 + 0.6 * smoothstep(-0.4, 0.6, ndl)) * (1.0 + excite * 2.0);
    gl_FragColor = vec4(col, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }`;

const GLOW_VS = /* glsl */ `
  varying vec3 vN;
  varying vec3 vView;
  void main() {
    vec4 world = modelMatrix * vec4(position, 1.0);
    vN = normalize(mat3(modelMatrix) * normal);
    vView = cameraPosition - world.xyz;
    gl_Position = projectionMatrix * viewMatrix * world;
  }`;

const GLOW_FS = /* glsl */ `
  uniform vec3 sunDir;
  uniform float excite;
  varying vec3 vN;
  varying vec3 vView;
  void main() {
    vec3 N = normalize(vN), V = normalize(vView);
    // the back faces of a larger shell: brightest just outside the planet's edge, fading out into space
    // a back face seen through the shell: dot(N, V) is about -0.45 just past the planet's limb and 0 at the shell's own edge
    float edge = pow(clamp(-dot(N, V) / 0.47, 0.0, 1.0), 4.5);
    float day = smoothstep(-0.45, 0.6, dot(N, normalize(sunDir)));
    vec3 col = mix(vec3(0.62, 0.66, 0.74), vec3(0.42, 0.6, 1.0), day) * edge * (0.08 + 0.55 * day) * (1.0 + excite * 2.5);
    // added light only: the alpha carries as much as the colour, so the empty part of the shell stays see-through
    gl_FragColor = vec4(col, max(col.r, max(col.g, col.b)));
    #include <colorspace_fragment>
  }`;

/** The Earth as one layer of the title stage: its own scene and camera, drawn by the stage's renderer. */
export interface EarthLayer {
  /** The planet's centre and radius in the world. */
  centre(): THREE.Vector3;
  radius(): number;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  /** Size of the picture in device pixels. */
  resize(width: number, height: number): void;
  /** Moves the planet to `seconds` of the scene's own clock. */
  update(seconds: number): void;
  /** 0..1: the air flares and the cities burn brighter (the logo diving in). */
  excite(x: number): void;
  /** True once all three maps are in. */
  ready(): boolean;
  dispose(): void;
}

export interface EarthPlacement {
  /** Centre of the planet across the screen, 0 = left edge, 1 = right edge. */
  x: number;
  /** Centre of the planet down the screen, 0 = top, 1 = bottom. */
  y: number;
  /** Diameter as a share of the screen height. */
  size: number;
}

/** On the right, low, large and cut by the edge of the screen, as on his sheet (mirrored: the Earth is the right side). */
export const EARTH_RIGHT: EarthPlacement = { x: 0.84, y: 0.78, size: 0.86 };

const TILT = THREE.MathUtils.degToRad(23.4);
/** One turn in six minutes: alive, never busy. */
const TURN_SECONDS = 360;
/** The turn of the globe at the start of its clock. */
const START = -2.35;

/**
 * `shared`: the stage's one camera and how deep the planet stands (27.11, the fly-in follows the logo through one 3D
 * world); the planet is placed so that from the camera's starting point it fills the same part of the screen.
 */
export function createEarthLayer(renderer: THREE.WebGLRenderer, place: EarthPlacement = EARTH_RIGHT, shared?: { camera: THREE.PerspectiveCamera; depth: number; eyeZ: number }): EarthLayer {
  const scene = new THREE.Scene();
  const camera = shared?.camera ?? new THREE.PerspectiveCamera(28, 1, 0.1, 100);
  if (!shared) camera.position.set(0, 0, 6);
  const depth = shared?.depth ?? 0;
  const eyeZ = shared?.eyeZ ?? 6;

  let loaded = 0;
  const aniso = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  const loader = new THREE.TextureLoader();
  const load = (url: string, srgb: boolean) =>
    loader.load(url, (t) => {
      t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
      t.anisotropy = aniso;
      t.wrapS = THREE.RepeatWrapping;
      t.needsUpdate = true;
      loaded += 1;
    });

  const uniforms = {
    dayMap: { value: load(dayUrl, true) },
    nightMap: { value: load(nightUrl, true) },
    cloudMap: { value: load(cloudsUrl, false) },
    // the Sun behind and to the upper left: a crescent towards the middle of the screen, the night side faces us
    sunDir: { value: new THREE.Vector3(-0.62, 0.38, -1.0).normalize() },
    excite: { value: 0 },
    cloudShift: { value: 0 },
  };

  const tilt = new THREE.Group();
  tilt.rotation.z = -TILT;

  const globe = new THREE.Mesh(new THREE.SphereGeometry(1, 160, 96), new THREE.ShaderMaterial({ uniforms, vertexShader: VS, fragmentShader: FS }));
  // Europe, the Middle East and the Nile towards us at the start: the brightest lights of the map
  globe.rotation.y = START;
  tilt.add(globe);

  const glow = new THREE.Mesh(
    new THREE.SphereGeometry(1.12, 96, 64),
    new THREE.ShaderMaterial({ uniforms: { sunDir: uniforms.sunDir, excite: uniforms.excite }, vertexShader: GLOW_VS, fragmentShader: GLOW_FS, side: THREE.BackSide, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }),
  );

  const holder = new THREE.Group();
  holder.add(tilt, glow);
  scene.add(holder);

  const resize = (width: number, height: number) => {
    camera.aspect = width / Math.max(1, height);
    camera.updateProjectionMatrix();
    // place the planet by the screen: half-height of the view at the planet's distance, then the planet's own scale
    const half = (eyeZ - depth) * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
    holder.position.set((place.x - 0.5) * 2 * half * camera.aspect, -(place.y - 0.5) * 2 * half, depth);
    holder.scale.setScalar(place.size * half);
    if (!shared) camera.lookAt(0, 0, 0);
  };

  return {
    centre: () => holder.position.clone(),
    radius: () => holder.scale.x,
    scene,
    camera,
    resize,
    ready: () => loaded >= 3,
    excite(x) {
      uniforms.excite.value = x;
    },
    update(seconds) {
      globe.rotation.y = START + (seconds / TURN_SECONDS) * Math.PI * 2;
      // the clouds go round a little faster than the ground
      uniforms.cloudShift.value = (seconds / (TURN_SECONDS * 6)) % 1;
    },
    dispose() {
      scene.traverse((o) => {
        if (o instanceof THREE.Mesh) {
          o.geometry.dispose();
          (o.material as THREE.Material).dispose();
        }
      });
      uniforms.dayMap.value.dispose();
      uniforms.nightMap.value.dispose();
      uniforms.cloudMap.value.dispose();
    },
  };
}
