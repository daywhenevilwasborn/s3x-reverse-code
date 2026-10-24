import * as THREE from 'three';
import { EYE_ASPECT, EYE_FRAME_URLS, EYE_HEIGHT_URL } from './assets';
import type { EyeFrame, FrameWeights } from './eye-machine';

/**
 * The 2.5D pair of eyes: a dense plane displaced by the depth map, the four frames blended by
 * weights (premultiplied alpha), fake relief shading from the depth gradient and a glint sweeping
 * over the metal. Shared by the standalone <Eye size="hero"> and the Summary scene.
 */
type TextureSet = Record<EyeFrame | 'height', THREE.Texture>;
let shared: TextureSet | null = null;

function textures(): TextureSet {
  if (shared) return shared;
  const loader = new THREE.TextureLoader();
  const load = (url: string) => {
    const texture = loader.load(url);
    texture.colorSpace = THREE.NoColorSpace;
    texture.anisotropy = 8;
    return texture;
  };
  shared = {
    open: load(EYE_FRAME_URLS.open),
    half: load(EYE_FRAME_URLS.half),
    closed: load(EYE_FRAME_URLS.closed),
    alert: load(EYE_FRAME_URLS.alert),
    height: load(EYE_HEIGHT_URL),
  };
  return shared;
}

const VERTEX = /* glsl */ `
uniform sampler2D tH;
uniform float uDepth;
varying vec2 vUv;
varying float vH;
void main() {
  vUv = uv;
  float h = texture2D(tH, uv).r;
  vH = h;
  vec3 p = position;
  p.z += h * uDepth;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
}`;

const FRAGMENT = /* glsl */ `
precision highp float;
varying vec2 vUv;
varying float vH;
uniform sampler2D tOpen, tHalf, tClosed, tAlert;
uniform vec4 uW;
uniform vec2 uLight;
uniform float uTime;
uniform float uGlow;
vec4 pm(vec4 c) { return vec4(c.rgb * c.a, c.a); }
void main() {
  vec4 c = pm(texture2D(tOpen, vUv)) * uW.x + pm(texture2D(tHalf, vUv)) * uW.y + pm(texture2D(tClosed, vUv)) * uW.z + pm(texture2D(tAlert, vUv)) * uW.w;
  vec3 n = normalize(vec3(-dFdx(vH) * 160.0, -dFdy(vH) * 160.0, 1.0));
  float ndl = max(dot(n, normalize(vec3(uLight, 0.8))), 0.0);
  float lum = dot(c.rgb, vec3(0.299, 0.587, 0.114));
  c.rgb += vec3(0.85, 0.9, 1.0) * pow(ndl, 22.0) * 0.3 * lum * c.a;
  float s = vUv.x + vUv.y * 0.25 - fract(uTime * 0.085) * 2.4 + 0.6;
  c.rgb += vec3(1.0) * smoothstep(0.05, 0.0, abs(s)) * 0.22 * lum * c.a;
  c.rgb *= 1.0 + uGlow * 0.35;
  gl_FragColor = c;
}`;

export interface EyeMesh {
  readonly group: THREE.Group;
  readonly width: number;
  readonly height: number;
  /** time in seconds, blend weights, head pose (radians) and smoothed gaze (-1…1) */
  update(time: number, weights: FrameWeights, pose: { yaw: number; pitch: number; x: number; y: number }, glow?: number): void;
  dispose(): void;
}

export function createEyeMesh(width = 2.7, depth = 0.34): EyeMesh {
  const t = textures();
  const height = width / EYE_ASPECT;
  const uniforms = {
    tOpen: { value: t.open },
    tHalf: { value: t.half },
    tClosed: { value: t.closed },
    tAlert: { value: t.alert },
    tH: { value: t.height },
    uW: { value: new THREE.Vector4(1, 0, 0, 0) },
    uDepth: { value: depth },
    uTime: { value: 0 },
    uGlow: { value: 0 },
    uLight: { value: new THREE.Vector2(0.3, 0.4) },
  };
  const material = new THREE.ShaderMaterial({ uniforms, vertexShader: VERTEX, fragmentShader: FRAGMENT, transparent: true, depthWrite: false, premultipliedAlpha: true });
  const geometry = new THREE.PlaneGeometry(width, height, 240, 90);
  const mesh = new THREE.Mesh(geometry, material);
  const group = new THREE.Group();
  group.add(mesh);

  return {
    group,
    width,
    height,
    update(time, w, pose, glow = 0) {
      uniforms.uTime.value = time;
      uniforms.uGlow.value = glow;
      uniforms.uW.value.set(w.open, w.half, w.closed, w.alert);
      group.rotation.y = pose.yaw;
      group.rotation.x = pose.pitch;
      mesh.position.x = pose.x * width * 0.066;
      uniforms.uLight.value.set(0.4 * Math.sin(time * 0.4) + pose.x * 0.6, 0.35 + pose.y * 0.4);
    },
    dispose() {
      geometry.dispose();
      material.dispose();
    },
  };
}

let webgl: boolean | null = null;

/** Whether a WebGL2 context can be created at all (checked once). */
export function webglAvailable(): boolean {
  if (webgl !== null) return webgl;
  try {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('webgl2');
    webgl = !!ctx;
    ctx?.getExtension('WEBGL_lose_context')?.loseContext();
  } catch {
    webgl = false;
  }
  return webgl;
}
