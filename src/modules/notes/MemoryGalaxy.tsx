import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { Markdown } from '@renderer/components/Markdown';
import { api } from '@renderer/lib/api';
import { useQuery } from '@renderer/lib/use-query';
import { notesContract } from './contract';
import type { GalaxyNote, MemoryGalaxy } from './galaxy';
import './galaxy.css';
import { useNow } from '@renderer/lib/use-now';
import { uiLocale } from '@renderer/i18n/language';

/**
 * The memory as a galaxy (the «Second Brain» reference, in our own
 * Void Chrome). Every note is a star, every [[link]] a thread, the themes are clusters on the galactic disk, and in the
 * middle the Eye: a black hole with a silver accretion disk and its lensed ring. Clicking a cluster flies into it,
 * clicking a star opens the note; the threads of the picked note carry running light, like the wires of the site.
 */

const gx = api(notesContract);
/** the note as a person reads it: no frontmatter, links as their words */
const readable = (md: string): string =>
  md
    .replace(/^---[\s\S]*?\n---\n?/, '')
    .replace(/\[([^\]]+)\]\([^)\s]+\.md\)/g, '$1')
    .replace(/\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]*))?\]\]/g, (_m, a: string, b?: string) => b || a);
const WEEK = 7 * 86_400_000;
/** a faint tint per theme, inside the brand's four archetypes; the stars stay mostly silver */
const TINTS = ['#c9d3e0', '#9fb6d6', '#b9a6dc', '#d6b3b6', '#a9c4c0', '#d8d0bb', '#b0b8c4', '#c2b5d8', '#aebfd0', '#cfc4d6'];

const DISK_VERT = /* glsl */ `
varying vec2 vUv;
void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
// the accretion disk: hot silver inside, cold violet at the edge, streaks turning, one side brighter (the disk moves toward us there)
const DISK_FRAG = /* glsl */ `
uniform float uTime;
varying vec2 vUv;
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y); }
void main() {
  vec2 p = vUv * 2.0 - 1.0;
  float r = length(p);
  float a = atan(p.y, p.x);
  if (r < 0.25 || r > 1.0) discard;
  float t = (r - 0.25) / 0.75;
  float streak = pow(noise(vec2(a * 7.0 - uTime * 0.5 / (0.3 + t), t * 34.0)), 1.6) * 0.9 + noise(vec2(a * 40.0 - uTime * 1.2, t * 90.0)) * 0.35;
  float glow = pow(1.0 - t, 3.0) * 1.5 + 0.03;
  float doppler = 0.55 + 0.45 * cos(a + 0.6);
  float edge = smoothstep(0.0, 0.02, t) * smoothstep(1.0, 0.4, t);
  vec3 hot = vec3(1.0, 0.98, 0.95);
  vec3 cold = vec3(0.56, 0.47, 0.8);
  vec3 col = mix(hot, cold, smoothstep(0.05, 0.9, t)) * glow * (0.55 + streak) * doppler;
  gl_FragColor = vec4(col, edge * clamp(glow, 0.0, 1.0));
}`;
// the lensed ring: the far side of the disk bent over and under the shadow, and the thin photon ring around it
const HALO_FRAG = /* glsl */ `
uniform float uTime;
varying vec2 vUv;
void main() {
  vec2 p = vUv * 2.0 - 1.0;
  float r = length(p);
  float photon = exp(-pow((r - 0.232) * 110.0, 2.0)) * 1.2;
  vec2 q = vec2(p.x * 0.92, p.y * 1.0);
  float lens = exp(-pow((length(q) - 0.27) * 34.0, 2.0)) * (0.1 + 0.8 * pow(abs(p.y) / max(r, 0.001), 2.0));
  float bloom = exp(-r * 7.0) * 0.05;
  float shadow = smoothstep(0.205, 0.225, r);
  vec3 col = vec3(0.96, 0.95, 1.0) * (photon + lens);
  gl_FragColor = vec4(col * shadow, (photon + lens) * shadow);
}`;
const STAR_VERT = /* glsl */ `
attribute float aSize; attribute vec3 aColor; attribute float aLit;
uniform float uScale; varying vec3 vColor; varying float vLit;
void main() { vColor = aColor; vLit = aLit; vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_PointSize = aSize * uScale / -mv.z; gl_Position = projectionMatrix * mv; }`;
const STAR_FRAG = /* glsl */ `
varying vec3 vColor; varying float vLit;
void main() { vec2 c = gl_PointCoord - 0.5; float d = length(c); if (d > 0.5) discard;
  float core = smoothstep(0.16, 0.0, d); float halo = smoothstep(0.5, 0.0, d) * 0.35;
  gl_FragColor = vec4(vColor * (core * 2.2 + halo * 1.4) * vLit, (core + halo) * vLit); }`;

function radialTexture(inner: string, outer: string): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d')!;
  const grd = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grd.addColorStop(0, inner);
  grd.addColorStop(1, outer);
  g.fillStyle = grd;
  g.fillRect(0, 0, 128, 128);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** seeded noise: the galaxy keeps its shape between visits */
function rng(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return ((s >>> 0) % 100000) / 100000;
  };
}
const gauss = (r: () => number) => Math.sqrt(-2 * Math.log(r() + 1e-6)) * Math.cos(2 * Math.PI * r());

interface Layout {
  pos: Map<string, THREE.Vector3>;
  centers: Map<string, THREE.Vector3>;
  tint: Map<string, string>;
}

function layoutOf(g: MemoryGalaxy): Layout {
  const r = rng(2026);
  const pos = new Map<string, THREE.Vector3>();
  const centers = new Map<string, THREE.Vector3>();
  const tint = new Map<string, string>();
  // the themes sit on a flattened sphere around the Eye (a Fibonacci spread), so none hides behind another
  const n = g.clusters.length;
  g.clusters.forEach((c, i) => {
    const y = 1 - ((i + 0.5) / n) * 2;
    const ring = Math.sqrt(1 - y * y);
    const ang = i * 2.399963 + 0.5;
    const rad = 70 + (i % 2) * 14;
    centers.set(c.id, new THREE.Vector3(Math.cos(ang) * ring * rad, y * rad * 0.42, Math.sin(ang) * ring * rad));
    tint.set(c.id, TINTS[i % TINTS.length]!);
  });
  for (const n of g.notes) {
    const c = centers.get(n.cluster)!;
    const size = g.clusters.find((x) => x.id === n.cluster)?.count ?? 1;
    const s = 3 + Math.sqrt(size) * 1.1;
    pos.set(n.id, new THREE.Vector3(c.x + gauss(r) * s, c.y + gauss(r) * s * 0.45, c.z + gauss(r) * s));
  }
  return { pos, centers, tint };
}

export function MemoryGalaxyView({ onOpenVault }: { onOpenVault: (path: string) => void }) {
  const q = useQuery(() => gx.galaxy(), [], []);
  const data = q.data;
  const host = useRef<HTMLDivElement>(null);
  const labels = useRef<HTMLDivElement>(null);
  const [picked, setPicked] = useState<GalaxyNote | null>(null);
  const [hover, setHover] = useState<{ n: GalaxyNote; x: number; y: number } | null>(null);
  const [focus, setFocus] = useState<string | null>(null);
  const [find, setFind] = useState('');
  const [overview, setOverview] = useState(false);
  const api3 = useRef<{ fly: (cluster: string | null) => void; pick: (id: string | null) => void } | null>(null);
  const byId = useMemo(() => new Map((data?.notes ?? []).map((n) => [n.id, n])), [data]);

  // who links here: the threads both ways
  const backlinks = useMemo(() => {
    const m = new Map<string, string[]>();
    for (const n of data?.notes ?? []) for (const l of n.links) m.set(l, [...(m.get(l) ?? []), n.id]);
    return m;
  }, [data]);

  useEffect(() => {
    const el = host.current;
    if (!el || !data || !data.notes.length) return;
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    // see-through: the app's cosmos is the galaxy's sky too, one world
    renderer.setClearColor(0x000000, 0);
    el.appendChild(renderer.domElement);
    const scene = new THREE.Scene();
    scene.fog = new THREE.FogExp2(0x000000, 0.0022);
    const camera = new THREE.PerspectiveCamera(52, 1, 0.1, 2000);
    camera.position.set(0, 30, 155);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.06;
    controls.enablePan = false;
    controls.minDistance = 18;
    controls.maxDistance = 330;
    controls.autoRotate = !still;
    controls.autoRotateSpeed = 0.18;
    // no screen-wide bloom: it greys the shadow of the Eye; the stars glow in their own shader instead
    const disposables: { dispose: () => void }[] = [];
    const keep = <T extends { dispose: () => void }>(x: T): T => (disposables.push(x), x);

    // the Eye: shadow, disk, lensed ring
    const time = { value: 0 };
    const hole = new THREE.Group();
    hole.scale.setScalar(2.5);
    scene.add(hole);
    hole.add(new THREE.Mesh(keep(new THREE.SphereGeometry(4.5, 48, 32)), keep(new THREE.MeshBasicMaterial({ color: 0x000000 }))));
    const disk = new THREE.Mesh(keep(new THREE.PlaneGeometry(36, 36)), keep(new THREE.ShaderMaterial({ vertexShader: DISK_VERT, fragmentShader: DISK_FRAG, uniforms: { uTime: time }, transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending })));
    disk.rotation.x = -Math.PI / 2 + 0.16;
    hole.add(disk);
    const halo = new THREE.Mesh(keep(new THREE.PlaneGeometry(40, 40)), keep(new THREE.ShaderMaterial({ vertexShader: DISK_VERT, fragmentShader: HALO_FRAG, uniforms: { uTime: time }, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending })));
    hole.add(halo);
    // a soft light around the Eye, drawn behind its shadow, so the shadow stays black
    const auraTex = keep(radialTexture('rgba(235,232,255,0.5)', 'rgba(0,0,0,0)'));
    const aura = new THREE.Sprite(keep(new THREE.SpriteMaterial({ map: auraTex, transparent: true, opacity: 0.55, depthWrite: false, blending: THREE.AdditiveBlending })));
    aura.scale.setScalar(70);
    aura.position.set(0, 0, 0);
    hole.add(aura);

    // far dust and haze
    const r = rng(7);
    const dustGeo = keep(new THREE.BufferGeometry());
    const dust = new Float32Array(7000 * 3);
    for (let i = 0; i < 7000; i++) {
      const rad = 20 + Math.pow(r(), 0.7) * 260;
      const a = r() * Math.PI * 2;
      dust.set([Math.cos(a) * rad + gauss(r) * 6, gauss(r) * (6 + rad * 0.06), Math.sin(a) * rad + gauss(r) * 6], i * 3);
    }
    dustGeo.setAttribute('position', new THREE.BufferAttribute(dust, 3));
    const dustTex = keep(radialTexture('rgba(255,255,255,1)', 'rgba(255,255,255,0)'));
    const dustPts = new THREE.Points(dustGeo, keep(new THREE.PointsMaterial({ color: 0x8c929c, map: dustTex, size: 0.9, transparent: true, opacity: 0.6, depthWrite: false, sizeAttenuation: true, blending: THREE.AdditiveBlending })));
    scene.add(dustPts);
    const hazeTex = keep(radialTexture('rgba(150,140,190,0.55)', 'rgba(0,0,0,0)'));
    for (let i = 0; i < 9; i++) {
      const s = new THREE.Sprite(keep(new THREE.SpriteMaterial({ map: hazeTex, transparent: true, opacity: 0.07 + r() * 0.05, depthWrite: false, blending: THREE.AdditiveBlending })));
      const a = r() * Math.PI * 2;
      // the haze stays out in the far field: in front of the Eye it would grey its shadow
      s.position.set(Math.cos(a) * (150 + r() * 110), gauss(r) * 20, Math.sin(a) * (150 + r() * 110));
      s.scale.setScalar(90 + r() * 110);
      scene.add(s);
    }
    // the great orbits
    for (let i = 0; i < 3; i++) {
      const curve = new THREE.EllipseCurve(0, 0, 230 + i * 50, 230 + i * 50, 0, Math.PI * (0.9 + r() * 0.6), false, r() * 6);
      const line = new THREE.Line(keep(new THREE.BufferGeometry().setFromPoints(curve.getPoints(200))), keep(new THREE.LineBasicMaterial({ color: 0xe8ecf1, transparent: true, opacity: 0.06 })));
      line.rotation.set(-Math.PI / 2 + 0.35 + r() * 0.5, (r() - 0.5) * 0.5, 0);
      scene.add(line);
    }

    // the notes
    const L = layoutOf(data);
    const now = Date.now();
    const ids = data.notes.map((n) => n.id);
    const degree = new Map(ids.map((id) => [id, (byId.get(id)?.links.length ?? 0) + (backlinks.get(id)?.length ?? 0)]));
    const pos = new Float32Array(ids.length * 3);
    const col = new Float32Array(ids.length * 3);
    const size = new Float32Array(ids.length);
    const lit = new Float32Array(ids.length).fill(1);
    const c = new THREE.Color();
    ids.forEach((id, i) => {
      const n = byId.get(id)!;
      const p = L.pos.get(id)!;
      pos.set([p.x, p.y, p.z], i * 3);
      c.set(L.tint.get(n.cluster)!);
      const fresh = now - n.mtimeMs < WEEK;
      if (fresh) c.lerp(new THREE.Color('#ffffff'), 0.5);
      col.set([c.r, c.g, c.b], i * 3);
      size[i] = 2.1 + Math.min(4, Math.sqrt(degree.get(id) ?? 0)) * 0.9 + (fresh ? 1.2 : 0) + (n.path.startsWith('hub_') ? 3 : 0);
    });
    const starGeo = keep(new THREE.BufferGeometry());
    starGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    starGeo.setAttribute('aColor', new THREE.BufferAttribute(col, 3));
    starGeo.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
    starGeo.setAttribute('aLit', new THREE.BufferAttribute(lit, 1));
    const starMat = keep(new THREE.ShaderMaterial({ vertexShader: STAR_VERT, fragmentShader: STAR_FRAG, uniforms: { uScale: { value: 300 } }, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
    const stars = new THREE.Points(starGeo, starMat);
    scene.add(stars);

    // the threads
    const idx = new Map(ids.map((id, i) => [id, i]));
    const pairs: [number, number][] = [];
    for (const n of data.notes) for (const l of n.links) if (idx.has(l)) pairs.push([idx.get(n.id)!, idx.get(l)!]);
    const linePos = new Float32Array(pairs.length * 6);
    pairs.forEach(([a, b], i) => linePos.set([pos[a * 3]!, pos[a * 3 + 1]!, pos[a * 3 + 2]!, pos[b * 3]!, pos[b * 3 + 1]!, pos[b * 3 + 2]!], i * 6));
    const lineGeo = keep(new THREE.BufferGeometry());
    lineGeo.setAttribute('position', new THREE.BufferAttribute(linePos, 3));
    const lineMat = keep(new THREE.LineBasicMaterial({ color: 0xc9d1dc, transparent: true, opacity: 0.04, depthWrite: false, blending: THREE.AdditiveBlending }));
    scene.add(new THREE.LineSegments(lineGeo, lineMat));
    // the picked note's threads, lit, with light running along them
    const hotGeo = keep(new THREE.BufferGeometry());
    const hotMat = keep(new THREE.LineBasicMaterial({ color: 0xf4f7fa, transparent: true, opacity: 0.55, depthWrite: false, blending: THREE.AdditiveBlending }));
    scene.add(new THREE.LineSegments(hotGeo, hotMat));
    const pulseGeo = keep(new THREE.BufferGeometry());
    const pulses = new THREE.Points(pulseGeo, keep(new THREE.PointsMaterial({ color: 0xffffff, map: dustTex, size: 3.2, transparent: true, opacity: 1, depthWrite: false, blending: THREE.AdditiveBlending })));
    scene.add(pulses);
    let hotPairs: [THREE.Vector3, THREE.Vector3][] = [];

    const pick = (id: string | null) => {
      const n = id ? byId.get(id) ?? null : null;
      setPicked(n);
      if (n) setOverview(false);
      const near = new Set(n ? [n.id, ...n.links, ...(backlinks.get(n.id) ?? [])] : []);
      ids.forEach((x, i) => (lit[i] = !n || near.has(x) ? 1 : 0.22));
      (starGeo.getAttribute('aLit') as THREE.BufferAttribute).needsUpdate = true;
      hotPairs = n ? [...n.links, ...(backlinks.get(n.id) ?? [])].filter((x) => L.pos.has(x)).map((x) => [L.pos.get(n.id)!, L.pos.get(x)!]) : [];
      const hp = new Float32Array(hotPairs.length * 6);
      hotPairs.forEach(([a, b], i) => hp.set([a.x, a.y, a.z, b.x, b.y, b.z], i * 6));
      hotGeo.setAttribute('position', new THREE.BufferAttribute(hp, 3));
      pulseGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(hotPairs.length * 3), 3));
      lineMat.opacity = n ? 0.02 : 0.04;
    };

    // the camera flies between the whole and a theme
    let flight: { from: THREE.Vector3; to: THREE.Vector3; tFrom: THREE.Vector3; tTo: THREE.Vector3; t0: number } | null = null;
    const fly = (cluster: string | null) => {
      const target = cluster ? L.centers.get(cluster)!.clone() : new THREE.Vector3();
      const dir = cluster ? target.clone().normalize() : new THREE.Vector3(0, 0.3, 1).normalize();
      const to = cluster ? target.clone().add(dir.multiplyScalar(34)).add(new THREE.Vector3(0, 14, 0)) : new THREE.Vector3(0, 30, 155);
      flight = { from: camera.position.clone(), to, tFrom: controls.target.clone(), tTo: target, t0: performance.now() };
      controls.autoRotate = !still && !cluster;
      setFocus(cluster);
    };
    api3.current = { fly, pick };

    // labels follow their clusters on screen
    const labelEls = new Map<string, HTMLElement>();
    for (const el2 of Array.from(labels.current?.children ?? [])) labelEls.set((el2 as HTMLElement).dataset['cluster']!, el2 as HTMLElement);
    const hello = el.parentElement?.querySelector<HTMLElement>('.mgx__hello') ?? null;

    const ray = new THREE.Raycaster();
    ray.params.Points = { threshold: 1.6 };
    const mouse = new THREE.Vector2();
    const hit = (e: PointerEvent): GalaxyNote | null => {
      const b = renderer.domElement.getBoundingClientRect();
      mouse.set(((e.clientX - b.left) / b.width) * 2 - 1, -((e.clientY - b.top) / b.height) * 2 + 1);
      ray.setFromCamera(mouse, camera);
      const h = ray.intersectObject(stars)[0];
      return h?.index !== undefined ? byId.get(ids[h.index]!) ?? null : null;
    };
    let downAt = 0;
    const onMove = (e: PointerEvent) => {
      const n = hit(e);
      const b = renderer.domElement.getBoundingClientRect();
      setHover(n ? { n, x: e.clientX - b.left, y: e.clientY - b.top } : null);
      renderer.domElement.style.cursor = n ? 'pointer' : 'grab';
    };
    const onDown = () => (downAt = performance.now());
    const onUp = (e: PointerEvent) => {
      if (performance.now() - downAt > 250) return; // a drag turns the galaxy, a tap picks
      const n = hit(e);
      pick(n ? n.id : null);
      if (n) controls.autoRotate = false;
    };
    if (import.meta.env.DEV) Object.assign(window, { __mgx: { camera, controls, hole, disk, halo, scene } });
    renderer.domElement.addEventListener('pointermove', onMove);
    renderer.domElement.addEventListener('pointerdown', onDown);
    renderer.domElement.addEventListener('pointerup', onUp);

    const resize = () => {
      const w = el.clientWidth;
      const h = el.clientHeight;
      renderer.setSize(w, h, false);
      camera.aspect = w / Math.max(1, h);
      camera.updateProjectionMatrix();
      starMat.uniforms['uScale']!.value = h * 0.9;
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(el);

    const v = new THREE.Vector3();
    let raf = 0;
    const clock = new THREE.Clock();
    const frame = () => {
      raf = requestAnimationFrame(frame);
      if (document.hidden) return;
      const dt = clock.getDelta();
      if (!still) time.value += dt;
      halo.quaternion.copy(camera.quaternion);
      dustPts.rotation.y += still ? 0 : dt * 0.004;
      if (flight) {
        const k = Math.min(1, (performance.now() - flight.t0) / 1400);
        const e = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
        camera.position.lerpVectors(flight.from, flight.to, e);
        controls.target.lerpVectors(flight.tFrom, flight.tTo, e);
        if (k >= 1) flight = null;
      }
      controls.update();
      // light runs along the picked threads, from the note outward
      if (hotPairs.length) {
        const pa = pulseGeo.getAttribute('position') as THREE.BufferAttribute;
        const ph = still ? 0.5 : (time.value * 0.45) % 1;
        hotPairs.forEach(([a, b], i) => pa.setXYZ(i, a.x + (b.x - a.x) * ph, a.y + (b.y - a.y) * ph, a.z + (b.z - a.z) * ph));
        pa.needsUpdate = true;
      }
      const w = el.clientWidth;
      const h = el.clientHeight;
      // the greeting text in the corner: a label that lands on it steps back (on a narrow window «Сайт бренда
      // S3X» lay over the week's links and took their clicks)
      const sky = el.getBoundingClientRect();
      const hr = hello?.getBoundingClientRect();
      const box = hr && hr.width ? { l: hr.left - sky.left - 8, t: hr.top - sky.top - 8, r: hr.right - sky.left + 8, b: hr.bottom - sky.top + 8 } : null;
      for (const [id, lab] of labelEls) {
        v.copy(L.centers.get(id)!).add(new THREE.Vector3(0, 9, 0)).project(camera);
        const behind = v.z > 1;
        const x = ((v.x + 1) / 2) * w;
        const y = ((1 - v.y) / 2) * h;
        const half = lab.offsetWidth / 2;
        const under = !!box && x + half > box.l && x - half < box.r && y > box.t && y - lab.offsetHeight < box.b;
        lab.style.transform = `translate(${x}px, ${y}px) translate(-50%, -100%)`;
        lab.style.opacity = behind ? '0' : under ? '0.12' : '1';
        lab.style.pointerEvents = behind || under ? 'none' : '';
      }
      renderer.render(scene, camera);
    };
    frame();

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      renderer.domElement.removeEventListener('pointermove', onMove);
      renderer.domElement.removeEventListener('pointerdown', onDown);
      renderer.domElement.removeEventListener('pointerup', onUp);
      controls.dispose();
      for (const d of disposables) d.dispose();
      renderer.dispose();
      renderer.domElement.remove();
      api3.current = null;
    };
  }, [data, byId, backlinks]);

  const now = useNow(60_000);
  const text = useQuery(() => (picked ? gx.galaxyRead({ source: picked.source, path: picked.path }) : Promise.resolve(null)), [picked?.id], []);
  const week = (data?.notes ?? []).filter((n) => now - n.mtimeMs < WEEK).sort((a, b) => b.mtimeMs - a.mtimeMs);
  const matches = find.trim().length >= 2 ? (data?.notes ?? []).filter((n) => `${n.title} ${n.description}`.toLowerCase().includes(find.trim().toLowerCase())).slice(0, 8) : [];
  const clusterTitle = (id: string) => data?.clusters.find((c) => c.id === id)?.title ?? id;
  const connected = useMemo(() => [...(data?.notes ?? [])].map((n) => ({ n, d: n.links.length + (backlinks.get(n.id)?.length ?? 0) })).sort((a, b) => b.d - a.d).slice(0, 6), [data, backlinks]);
  const day = new Date(now).toLocaleDateString(uiLocale(), { weekday: 'long', day: 'numeric', month: 'long' });

  const go = (id: string) => {
    const n = byId.get(id);
    if (!n) return;
    api3.current?.fly(n.cluster);
    api3.current?.pick(id);
  };

  if (q.error) return <div className="mgx mgx--empty">память не открылась: {String(q.error)}</div>;
  return (
    <div className="mgx">
      <div className="mgx__sky" ref={host} />
      <div className="mgx__labels" ref={labels}>
        {(data?.clusters ?? []).map((c) => (
          <button type="button" key={c.id} data-cluster={c.id} className={focus === c.id ? 'is-on' : ''} onClick={() => api3.current?.fly(focus === c.id ? null : c.id)}>
            {c.title}
            <small>{c.count}</small>
          </button>
        ))}
      </div>

      <header className="mgx__hello">
        <p className="mgx__day">{day}</p>
        <h2>𓂀 память системы</h2>
        <p className="mgx__lead">
          {week.length ? (
            <>
              за неделю изменилось {week.length}:{' '}
              {week.slice(0, 3).map((n, i) => (
                <Fragment key={n.id}>
                  {i > 0 ? ', ' : ''}
                  <button type="button" onClick={() => go(n.id)}>
                    {n.title}
                  </button>
                </Fragment>
              ))}
              {week.length > 3 ? '…' : ''}
            </>
          ) : (
            'за неделю тихо'
          )}
        </p>
        <p className="mgx__readout">
          MEMORY <b>{data?.notes.length ?? '—'}</b> · LINKS <b>{data?.links ?? '—'}</b> · CLUSTERS <b>{data?.clusters.length ?? '—'}</b> · STATE <b>{data ? 'STABLE' : 'SYNC'}</b>
        </p>
      </header>

      <div className="mgx__tools">
        <div className="mgx__find">
          <input value={find} onChange={(e) => setFind(e.target.value)} placeholder="найти в памяти…" onKeyDown={(e) => e.key === 'Enter' && matches[0] && go(matches[0].id)} />
          {matches.length > 0 && (
            <ul>
              {matches.map((n) => (
                <li key={n.id}>
                  <button type="button" onClick={() => go(n.id)}>
                    {n.title}
                    <small>{clusterTitle(n.cluster)}</small>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
        <button type="button" className={overview ? 'is-on' : ''} onClick={() => {
            if (!overview) api3.current?.pick(null);
            setOverview(!overview);
          }}>
          обзор
        </button>
      </div>

      {focus && (
        <button type="button" className="mgx__back" onClick={() => api3.current?.fly(null)}>
          ← вся галактика
        </button>
      )}

      {hover && !picked && (
        <div className="mgx__tip" style={{ left: hover.x + 14, top: hover.y + 12 }}>
          <b>{hover.n.title}</b>
          <span>{clusterTitle(hover.n.cluster)}</span>
        </div>
      )}

      {picked && (
        <aside className="mgx__note">
          <div className="mgx__note-head">
            <span>
              {clusterTitle(picked.cluster)} · {picked.source === 'memory' ? 'память' : 'Obsidian'} · {new Date(picked.mtimeMs).toLocaleDateString(uiLocale())}
            </span>
            <button type="button" onClick={() => api3.current?.pick(null)} aria-label="закрыть">
              ×
            </button>
          </div>
          <h3>{picked.title}</h3>
          {picked.description && <p className="mgx__desc">{picked.description}</p>}
          {[...picked.links, ...(backlinks.get(picked.id) ?? [])].length > 0 && (
            <div className="mgx__links">
              {[...new Set([...picked.links, ...(backlinks.get(picked.id) ?? [])])].map((id) => (
                <button type="button" key={id} onClick={() => go(id)}>
                  {byId.get(id)?.title ?? id}
                </button>
              ))}
            </div>
          )}
          <div className="mgx__body">{text.data ? <Markdown source={readable(text.data.content)} /> : '…'}</div>
          {picked.source === 'vault' && (
            <button type="button" className="mgx__open" onClick={() => onOpenVault(picked.path)}>
              открыть в хранилище для правки →
            </button>
          )}
        </aside>
      )}

      {overview && data && (
        <section className="mgx__overview">
          <div className="mgx__cards">
            <div>
              <b>{data.notes.length}</b>
              <span>заметок</span>
            </div>
            <div>
              <b>{data.links}</b>
              <span>связей</span>
            </div>
            <div>
              <b>{data.clusters.length}</b>
              <span>тем</span>
            </div>
            <div>
              <b>{week.length}</b>
              <span>изменено за неделю</span>
            </div>
          </div>
          <div className="mgx__cols">
            <div>
              <h4>заметки по темам</h4>
              {data.clusters.map((c) => (
                <button type="button" key={c.id} className="mgx__bar" onClick={() => api3.current?.fly(c.id)}>
                  <span>{c.title}</span>
                  <i style={{ width: `${(c.count / data.clusters[0]!.count) * 100}%` }} />
                  <small>{c.count}</small>
                </button>
              ))}
            </div>
            <div>
              <h4>самые связанные</h4>
              {connected.map(({ n, d }) => (
                <button type="button" key={n.id} className="mgx__row" onClick={() => go(n.id)}>
                  <span>{n.title}</span>
                  <small>{d}</small>
                </button>
              ))}
              <h4>недавно изменённые</h4>
              {week.slice(0, 6).map((n) => (
                <button type="button" key={n.id} className="mgx__row" onClick={() => go(n.id)}>
                  <span>{n.title}</span>
                  <small>{new Date(n.mtimeMs).toLocaleDateString(uiLocale(), { day: 'numeric', month: 'short' })}</small>
                </button>
              ))}
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
