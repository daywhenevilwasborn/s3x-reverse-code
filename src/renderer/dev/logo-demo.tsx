import * as THREE from 'three';
import { createLogoLayer, loadPhotoGeometry, preloadPhotoLogo, PHOTO_CHROME, type LogoLayer } from '../components/Title/logo';
import nowUrl from '../assets/title/logo-mesh.bin?url';
import likedUrl from '../assets/title/logo-mesh-v3.bin?url';

// The logo alone, large (27.11, the photo model on trial): ?logo=photo for the model from the photo; drag nothing,
// the cursor turns it as on the title screen.
const params = new URLSearchParams(location.search);
const photo = params.get('logo') === 'photo';
// ?still: held whole, for a look at the shape (no fly-in, no break-ups)
const still = params.has('still');
const spin = params.has('spin');
// ?logo=photo&compare shows two side by side (27.11, Lelouch): left the one he liked (46c577c), right the current one
const label = (text: string, left: string) => {
  const d = document.createElement('div');
  d.textContent = text;
  d.style.cssText = `position:fixed;bottom:28px;left:${left};transform:translateX(-50%);color:#99a2ad;font:11px/1 monospace;letter-spacing:.25em;text-transform:uppercase;pointer-events:none`;
  document.body.appendChild(d);
};

// ?tune: sliders for the metal (28.11, Lelouch: «дай ползунки, я покручу и скажу значения»)
function tunePanel(renderer: THREE.WebGLRenderer, layers: LogoLayer[]) {
  const box = document.createElement('div');
  box.style.cssText = 'position:fixed;top:16px;right:16px;width:280px;padding:14px 16px;background:rgba(10,11,13,.82);border:1px solid #2a2d33;border-radius:10px;color:#e8ecf1;font:12px/1.4 monospace;z-index:9;backdrop-filter:blur(6px)';
  const out = document.createElement('div');
  out.style.cssText = 'margin-top:10px;padding:8px;background:#000;border:1px solid #2a2d33;border-radius:6px;color:#99a2ad;user-select:all;white-space:pre-wrap;word-break:break-all';
  const mats = layers.map((l) => l.material);
  const hex = new THREE.Color(PHOTO_CHROME.color);
  const v: Record<string, number> = {
    brightness: Math.round(hex.getHSL({ h: 0, s: 0, l: 0 }).l * 100) / 100,
    roughness: PHOTO_CHROME.roughness,
    reflection: PHOTO_CHROME.envMapIntensity,
    lamps: PHOTO_CHROME.lightGain,
    exposure: 1,
    coat: 0,
  };
  const names: Record<string, string> = { brightness: 'яркость металла', roughness: 'матовость', reflection: 'отражение студии', lamps: 'реакция на свет', exposure: 'экспозиция', coat: 'лак сверху' };
  const ranges: Record<string, [number, number]> = { brightness: [0.3, 1], roughness: [0, 0.5], reflection: [0, 2], lamps: [0, 1.5], exposure: [0.4, 1.8], coat: [0, 1] };
  const apply = () => {
    const c = new THREE.Color().setHSL(hex.getHSL({ h: 0, s: 0, l: 0 }).h, hex.getHSL({ h: 0, s: 0, l: 0 }).s, v.brightness!);
    for (const m of mats) {
      m.color.copy(c);
      m.roughness = v.roughness!;
      m.envMapIntensity = v.reflection!;
      if ((m.clearcoat > 0) !== (v.coat! > 0)) m.needsUpdate = true; // the coat switches a shader branch
      m.clearcoat = v.coat!;
      m.clearcoatRoughness = 0.05;
    }
    for (const l of layers) l.setLightGain(v.lamps!);
    renderer.toneMappingExposure = v.exposure!;
    out.textContent = Object.keys(v).map((k) => `${names[k]} ${v[k]!.toFixed(2)}`).join(' · ');
  };
  for (const k of Object.keys(v)) {
    const row = document.createElement('label');
    row.style.cssText = 'display:block;margin:6px 0';
    const name = document.createElement('div');
    const input = document.createElement('input');
    input.type = 'range';
    input.min = String(ranges[k]![0]);
    input.max = String(ranges[k]![1]);
    input.step = '0.01';
    input.value = String(v[k]);
    input.style.cssText = 'width:100%;accent-color:#99a2ad';
    const show = () => (name.textContent = `${names[k]}: ${v[k]!.toFixed(2)}`);
    input.addEventListener('input', () => {
      v[k] = Number(input.value);
      show();
      apply();
    });
    show();
    row.append(name, input);
    box.appendChild(row);
  }
  const hint = document.createElement('div');
  hint.style.cssText = 'margin-top:8px;color:#99a2ad';
  hint.textContent = 'скопируй строку ниже и пришли:';
  box.append(hint, out);
  document.body.appendChild(box);
  apply();
}
const compare = params.has('compare');
void (photo && compare ? Promise.all([loadPhotoGeometry(likedUrl), loadPhotoGeometry(nowUrl)]) : preloadPhotoLogo().then(() => null)).then((pair) => {
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(2, devicePixelRatio));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.autoClear = false;
  document.body.appendChild(renderer.domElement);
  const layers = pair
    ? [createLogoLayer(renderer, { x: 0.26, y: 0.5, width: 0.62 }, pair[0]), createLogoLayer(renderer, { x: 0.74, y: 0.5, width: 0.62 }, pair[1])]
    : [createLogoLayer(renderer, params.has('tune') ? { x: 0.42, y: 0.5, width: 1.0 } : { x: 0.5, y: 0.5, width: 1.25 })];
  if (pair) {
    label('понравилась', '26%');
    label('нынешняя', '74%');
  }
  if (params.has('tune')) tunePanel(renderer, layers);
  const size = () => {
    renderer.setSize(innerWidth, innerHeight);
    for (const l of layers) l.resize(innerWidth, innerHeight);
  };
  size();
  addEventListener('resize', size);
  const look = { x: 0, y: 0 };
  addEventListener('pointermove', (e) => {
    look.x = e.clientX / innerWidth - 0.5;
    look.y = e.clientY / innerHeight - 0.5;
  });
  let last = performance.now();
  const t0 = last;
  const frame = (now: number) => {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    const sec = (now - t0) / 1000;
    renderer.clear();
    for (const l of layers) {
      l.update(still ? 3 : sec, dt, spin ? { x: Math.sin(sec * 0.6) * 0.5, y: Math.sin(sec * 0.37) * 0.25 } : look, { x: 0, y: 0 });
      renderer.render(l.scene, l.camera);
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
});
