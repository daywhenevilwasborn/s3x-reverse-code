import glassFrag from './glassOrb.frag.glsl?raw';
import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import spadeUrl from '../assets/models/spade-relief.glb?url';
import { useLlivel } from '../store/llivel';

export type OrbMood = 'idle' | 'working' | 'attention' | 'paused';

/** Colours of the inner layer: hush steel, pulse red, glitch violet, frame blue. */
const MOOD_COLOR: Record<string, number> = { idle: 0x8fa3b8, listening: 0x5f8fc2, thinking: 0xc2585f, speaking: 0xe8ecf1, working: 0xc2585f, attention: 0x9060cc, paused: 0x5c6572 };
/** the glass orb wants saturated light, not the UI greys */
const GLASS_COLOR: Record<string, number> = { idle: 0x7a3cff, listening: 0x5a6cff, thinking: 0xc23caf, speaking: 0x9a5cff, working: 0xc83a78, attention: 0x9a40ff, paused: 0x3a3560 };

const chrome = (color: number, roughness = 0.06): THREE.MeshPhysicalMaterial =>
  new THREE.MeshPhysicalMaterial({ color, metalness: 1, roughness, envMapIntensity: 1.5, clearcoat: 0.6, clearcoatRoughness: 0.08 });

/**
 * Лливель in three dimensions: the spade sigil in real chrome (the relief from the site), inside a gyroscope of chrome rings
 * and a ring of ticks. The same lights as the site's chrome orb (cold key, violet rim) and a soft bloom.
 * Voice state and loudness come from the store each frame; the office mood comes in as a prop.
 */
export function Orb3D({ mood, className }: { mood: OrbMood; className?: string }) {
  const mount = useRef<HTMLDivElement>(null);
  const moodRef = useRef<OrbMood>(mood);
  moodRef.current = mood;

  useEffect(() => {
    const el = mount.current;
    if (!el) return;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(34, 1, 0.1, 100);
    camera.position.set(0, 0, 10.6);

    const renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true, powerPreference: 'high-performance' });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 0.9;
    el.appendChild(renderer.domElement);
    Object.assign(renderer.domElement.style, { width: '100%', height: '100%', display: 'block' });

    const pmrem = new THREE.PMREMGenerator(renderer);
    scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.02).texture;

    const key = new THREE.PointLight(0xffffff, 60, 30, 2);
    key.position.set(4.5, 3.5, 5);
    const rim = new THREE.PointLight(0x9060cc, 34, 30, 2);
    rim.position.set(-4, 0.5, 3);
    const accent = new THREE.PointLight(0x8fa3b8, 14, 20, 2);
    accent.position.set(0, -3, 4);
    scene.add(key, rim, accent);

    const rig = new THREE.Group();
    scene.add(rig);


    // the glass orb (after the Apollo "Aether" study): refracted radial swirl, liquid blobs, sparkles, dark dispersive rim
    const plasmaMat = new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 }, uColor: { value: new THREE.Color(GLASS_COLOR['idle']) }, uPower: { value: 0.6 }, uLevel: { value: 0 }, uVoid: { value: 1 } },
      vertexShader: `varying vec3 vN; void main(){ vN = normalize(normalMatrix * normal); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
      fragmentShader: glassFrag,
    });
    const plasma = new THREE.Mesh(new THREE.SphereGeometry(1.9, 96, 64), plasmaMat);
    plasma.position.z = -2.1;
    rig.add(plasma);

    // the core: the spade relief, turned to face the camera
    const core = new THREE.Group();
    rig.add(core);
    const fallback = new THREE.Mesh(new THREE.SphereGeometry(0.9, 64, 64), chrome(0x7a7c86, 0.05));
    core.add(fallback);
    let disposed = false;
    new GLTFLoader().load(
      spadeUrl,
      (gltf) => {
        if (disposed) return;
        const model = gltf.scene;
        model.traverse((o) => {
          if ((o as THREE.Mesh).isMesh) (o as THREE.Mesh).material = chrome(0x9a9ca6, 0.07);
        });
        // the node inside the file is already turned to face +Z
        const box = new THREE.Box3().setFromObject(model);
        const size = box.getSize(new THREE.Vector3());
        const scale = 1.95 / Math.max(size.x, size.y, size.z);
        model.scale.setScalar(scale);
        const center = new THREE.Box3().setFromObject(model).getCenter(new THREE.Vector3());
        model.position.sub(center);
        core.remove(fallback);
        fallback.geometry.dispose();
        core.add(model);
      },
      undefined,
      () => {
        // the sphere stays: a chrome ball is still her
      },
    );




    // the gyroscope: three thin chrome rings on different axes
    const rings: THREE.Mesh[] = [];
    const defs: [number, number, number][] = [
      [1.75, 0.018, 0.0],
      [2.05, 0.014, Math.PI / 3],
      [2.35, 0.011, -Math.PI / 4],
    ];
    for (const [r, tube, tilt] of defs) {
      const ring = new THREE.Mesh(new THREE.TorusGeometry(r, tube, 24, 220), chrome(0xb8c2ce, 0.08));
      ring.rotation.x = tilt;
      rig.add(ring);
      rings.push(ring);
    }

    // the ring of ticks (the layer-00 instrument ring)
    const tickMat = new THREE.MeshBasicMaterial({ color: 0x99a2ad, transparent: true, opacity: 0.55 });
    const ticks = new THREE.InstancedMesh(new THREE.BoxGeometry(0.012, 0.11, 0.004), tickMat, 96);
    const m4 = new THREE.Matrix4();
    for (let i = 0; i < 96; i += 1) {
      const a = (i / 96) * Math.PI * 2;
      const rad = 2.75;
      const long = i % 8 === 0;
      m4.compose(new THREE.Vector3(Math.cos(a) * rad, Math.sin(a) * rad, 0), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, a + Math.PI / 2)), new THREE.Vector3(1, long ? 1.9 : 1, 1));
      ticks.setMatrixAt(i, m4);
    }
    rig.add(ticks);

    // the arc that runs while she works
    const arcMat = new THREE.MeshBasicMaterial({ color: 0xc2585f, transparent: true, opacity: 0 });
    const arc = new THREE.Mesh(new THREE.TorusGeometry(2.55, 0.03, 8, 120, Math.PI * 0.55), arcMat);
    rig.add(arc);

    const composer = new EffectComposer(renderer);
    composer.addPass(new RenderPass(scene, camera));
    const bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.5, 0.4, 0.92);
    composer.addPass(bloom);
    composer.addPass(new OutputPass());

    const resize = () => {
      const w = Math.max(1, el.clientWidth);
      const h = Math.max(1, el.clientHeight);
      renderer.setSize(w, h, false);
      composer.setSize(w, h);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(el);

    const pointer = { x: 0, y: 0 };
    const onMove = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      pointer.x = ((e.clientX - r.left) / r.width - 0.5) * 2;
      pointer.y = ((e.clientY - r.top) / r.height - 0.5) * 2;
    };
    window.addEventListener('pointermove', onMove);

    let visible = true;
    const io = new IntersectionObserver((entries) => {
      visible = entries[0]?.isIntersecting ?? true;
    });
    io.observe(el);

    const target = new THREE.Color(MOOD_COLOR['idle']);
    const current = new THREE.Color(MOOD_COLOR['idle']);
    const glassTarget = new THREE.Color(GLASS_COLOR['idle']);
    let raf = 0;
    let last = performance.now();
    let spin = 0;
    let smoothLevel = 0;
    let expand = 0;

    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      if (!visible || document.hidden) {
        last = now;
        return;
      }
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const voice = useLlivel.getState();
      const office = moodRef.current;
      const busy = voice.mode === 'thinking' || office === 'working';
      const mode = voice.mode !== 'idle' ? voice.mode : office;

      target.setHex(MOOD_COLOR[mode] ?? MOOD_COLOR['idle']!);
      current.lerp(target, Math.min(1, dt * 4));
      accent.color.copy(current);
      arcMat.color.copy(current);
      plasmaMat.uniforms['uTime']!.value += dt * (busy ? 1.8 : 1);
      glassTarget.setHex(GLASS_COLOR[mode] ?? GLASS_COLOR['idle']!);
      (plasmaMat.uniforms['uColor']!.value as THREE.Color).lerp(glassTarget, Math.min(1, dt * 3));
      plasmaMat.uniforms['uLevel']!.value = smoothLevel;
      plasmaMat.uniforms['uPower']!.value = 0.55 + (busy ? 0.35 : 0) + smoothLevel * 0.8 + (office === 'attention' ? 0.25 : 0);
      plasma.scale.setScalar(1 + smoothLevel * 0.06);

      const speed = office === 'paused' && voice.mode === 'idle' ? 0 : busy ? 1.6 : voice.mode === 'listening' ? 0.5 : 0.22;
      if (!reduced) spin += dt * speed;
      smoothLevel += (voice.level - smoothLevel) * Math.min(1, dt * 12);
      const wantExpand = voice.mode === 'listening' ? 0.05 + smoothLevel * 0.35 : voice.mode === 'speaking' ? smoothLevel * 0.18 : 0;
      expand += (wantExpand - expand) * Math.min(1, dt * 8);

      rings.forEach((ring, i) => {
        ring.rotation.y = spin * (0.8 + i * 0.35) * (i % 2 ? -1 : 1);
        ring.rotation.z = spin * 0.25 * (i + 1);
        ring.scale.setScalar(1 + expand * (1 + i * 0.4));
      });
      ticks.rotation.z = -spin * 0.18;
      ticks.scale.setScalar(1 + expand * 0.5);
      tickMat.opacity = 0.4 + (busy ? 0.3 : 0) + smoothLevel * 0.3;
      arc.rotation.z = spin * 2.4;
      arcMat.opacity += ((busy || voice.mode === 'speaking' || office === 'attention' ? 0.9 : 0) - arcMat.opacity) * Math.min(1, dt * 5);

      const bob = reduced ? 0 : Math.sin(now / 1500) * 0.06;
      core.position.y = bob;
      core.scale.setScalar(1 + (voice.mode === 'speaking' ? smoothLevel * 0.16 : 0) + (busy ? Math.sin(now / 260) * 0.02 : 0));
      core.rotation.y += ((pointer.x * 0.22 - core.rotation.y) * Math.min(1, dt * 3));
      core.rotation.x += ((pointer.y * 0.14 - core.rotation.x) * Math.min(1, dt * 3));
      rig.rotation.y += ((pointer.x * 0.12 - rig.rotation.y) * Math.min(1, dt * 2));
      rig.rotation.x += ((pointer.y * 0.1 - rig.rotation.x) * Math.min(1, dt * 2));
      rim.intensity = office === 'attention' ? 34 + Math.sin(now / 400) * 12 : 34;

      composer.render();
    };
    raf = requestAnimationFrame(frame);

    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      ro.disconnect();
      io.disconnect();
      window.removeEventListener('pointermove', onMove);
      scene.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (mesh.geometry) mesh.geometry.dispose();
        const mat = mesh.material as THREE.Material | THREE.Material[] | undefined;
        if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
        else mat?.dispose();
      });
      pmrem.dispose();
      composer.dispose();
      renderer.dispose();
      renderer.domElement.remove();
    };
  }, []);

  return <div ref={mount} className={className ?? 'orb3d'} aria-label="Лливель" />;
}
