import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import type { LensData } from '@modules/journal/contract';
import { LENS_GUIDE, LENS_HUD } from './hud';
import { uiLocale } from '@renderer/i18n/language';

/** A point or a direction: x, y, z. */
type Vec = number[];
/** A colour: linear r, g, b. */
type Rgb = number[];
/** A cubic curve and its colour (and the colour it fades to): p0, p1, p2, p3, from, to. */
type Seg = [Vec, Vec, Vec, Vec, Rgb, Rgb?];
type Curve = [Vec, Vec, Vec, Vec];
type Ev = LensData['events'][number];
type LeadRow = LensData['leads'][number];
type TaskRow = LensData['tasks'][number];

/** A path the sparks run along. */
interface Flow {
  pts: Float32Array;
  col: Rgb;
  w: number;
  speed: number;
  loop: boolean;
}
interface Label {
  p: THREE.Vector3;
  html: string;
  cls: string;
}
interface View {
  p: THREE.Vector3;
  t: THREE.Vector3;
}
interface LensInfo {
  legend: [string, string][];
  title: string;
  q: string;
  lines: string[];
}
/** One lens while it is being built: where every event sits, what moves, what is written. */
interface Draft {
  pos: Float32Array;
  col: Float32Array;
  size: Float32Array;
  dust: Uint8Array;
  flows: Flow[];
  group: THREE.Group;
  mats: THREE.Material[];
  labels: Label[];
}
interface Lens extends Draft {
  cam: View;
  info: LensInfo;
  alpha: number;
}
/** A step of the lead funnel (buildPath). */
interface PathNode {
  key: string;
  level: number;
  count: number;
  kids: Map<number, PathNode>;
  leads: number[];
  val: number;
  parent?: PathNode;
  x: number;
  y: number;
  z: number;
  y0: number;
  y1: number;
}

/**
 * The journal through five lenses.
 * Mounts the scene and its HUD into `root`; returns the function that takes it all down.
 */
export function mountLenses(root: HTMLElement, D: LensData): () => void {
  root.innerHTML = LENS_HUD;
  const $q = <T extends HTMLElement = HTMLElement>(id: string): T => {
    const el = root.querySelector<T>('#lz-' + id);
    if (!el) throw new Error(`lenses: the HUD has no #lz-${id}`);
    return el;
  };
  let dead = false, raf = 0;
  const $guide = $q('guide');
  const toggleGuide = (on?: boolean) => $guide.classList.toggle('on', on ?? !$guide.classList.contains('on'));
  $q('help').onclick = () => toggleGuide();
  $q('guide-close').onclick = () => toggleGuide(false);
  $q('guide').querySelector('.lz-guide__body')!.innerHTML = LENS_GUIDE;
  THREE.ColorManagement.enabled = false;


  const E = D.events;
  const N = E.length;
  const START = Date.parse(D.start);
  const NOW = Date.parse(D.end);
  const fmt = (n: number) => Math.round(n).toLocaleString(uiLocale());
  const dd = (d: Date) => `${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')}`;

  // ---------- randomness, colours ----------
  function mulberry32(a: number): () => number { return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
  const rnd = mulberry32(20261128);
  const R1 = new Float32Array(N), R2 = new Float32Array(N), R3 = new Float32Array(N), R4 = new Float32Array(N);
  for (let i = 0; i < N; i++) { R1[i] = rnd(); R2[i] = rnd(); R3[i] = rnd(); R4[i] = rnd(); }
  const hash = (s: string) => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return ((h >>> 0) % 10000) / 10000; };
  const hex = (h: string): Rgb => { const c = new THREE.Color(h); return [c.r, c.g, c.b]; };
  const mul = (c: Rgb, k: number): Rgb => [c[0]! * k, c[1]! * k, c[2]! * k];
  const GC = [hex('#5f8fc2'), hex('#9060cc'), hex('#8c929c'), hex('#d2ac6e'), hex('#b8c0ca')];
  const RED = hex('#ff2440'), WHITE = [1, 1, 1], SILVER = hex('#e8ecf1'), DUST = [0.09, 0.1, 0.12];
  const GROUP_RU = ['лиды', 'офис агентов', 'заказы useme', 'пульс', 'система'];
  const DEPT_RU: Record<string, string> = { core: 'ядро', research: 'разведка', content: 'контент', creative: 'креатив', build: 'сборка', 'mail-us': 'письма сша', clients: 'клиенты', analytics: 'аналитика', guard: 'страж', 'mail-pl': 'письма pl', frontoffice: 'фронт-офис', pulse: 'пульс' };
  const CH_RU = ['канал: почта', 'канал: инстаграм', 'канал: фейсбук', 'канал: другое'];
  const SCR_RU = ['сайт сильный', 'сайт слабый', 'сайта нет', 'сайт пропал', 'сайт не открылся', 'сайт не проверен'];
  const EM_RU = ['адрес ок', 'адрес рискованный', 'адрес не проверен', 'адрес плохой', 'адрес заблокирован'];
  const ST_RU = ['отправлено', 'в очереди', 'новый', 'пауза', 'потерян'];
  /** the funnel's levels below the root: channel, site, address, result */
  const LEVEL_RU = [CH_RU, SCR_RU, EM_RU, ST_RU];
  const kindName = (e: Ev) => D.kinds[e[2]]!;

  // local calendar day / time of day
  const evDate = (i: number) => new Date(START + E[i]![0] * 60000);
  const epochDay = (d: Date) => Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 864e5);
  const DAY0 = epochDay(new Date(START));
  const DAYS = epochDay(new Date(NOW)) - DAY0 + 1;
  const DAY = new Int16Array(N), TOD = new Float32Array(N);
  for (let i = 0; i < N; i++) { const d = evDate(i); DAY[i] = epochDay(d) - DAY0; TOD[i] = d.getHours() * 60 + d.getMinutes(); }

  // dust: a far faint shell the unrelated events drift to
  const DUSTPOS = new Float32Array(N * 3);
  for (let i = 0; i < N; i++) {
    const u = R3[i]! * 2 - 1, a = R4[i]! * Math.PI * 2, s = Math.sqrt(1 - u * u), r = 80 + R1[i]! * 50;
    DUSTPOS[i * 3] = Math.cos(a) * s * r; DUSTPOS[i * 3 + 1] = u * r * 0.55; DUSTPOS[i * 3 + 2] = Math.sin(a) * s * r - 30;
  }

  // ---------- helpers ----------
  const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
  function bez(p0: Vec, p1: Vec, p2: Vec, p3: Vec, t: number, out: Vec): Vec {
    const u = 1 - t, a = u * u * u, b = 3 * u * u * t, c = 3 * u * t * t, d = t * t * t;
    out[0] = a * p0[0]! + b * p1[0]! + c * p2[0]! + d * p3[0]!;
    out[1] = a * p0[1]! + b * p1[1]! + c * p2[1]! + d * p3[1]!;
    out[2] = a * p0[2]! + b * p1[2]! + c * p2[2]! + d * p3[2]!;
    return out;
  }
  function lens(): Draft {
    return { pos: new Float32Array(N * 3), col: new Float32Array(N * 3), size: new Float32Array(N), dust: new Uint8Array(N), flows: [], group: new THREE.Group(), mats: [], labels: [] };
  }
  /** A built lens: where the camera looks and what the side panel says. */
  const finish = (L: Draft, cam: View, info: LensInfo): Lens => Object.assign(L, { cam, info, alpha: 0 });
  // flows: paths the sparks run along (what moves in the lens)
  function flowBez(L: Draft, p0: Vec, p1: Vec, p2: Vec, p3: Vec, col: Rgb, w = 1, speed = 1, n = 20) {
    const pts = new Float32Array((n + 1) * 3), o: Vec = [0, 0, 0];
    for (let j = 0; j <= n; j++) { bez(p0, p1, p2, p3, j / n, o); pts.set(o, j * 3); }
    L.flows.push({ pts, col, w, speed, loop: false });
  }
  function flowRing(L: Draft, c: Vec, u: Vec, v: Vec, r: number, col: Rgb, w = 1, speed = 1, n = 64) {
    const pts = new Float32Array((n + 1) * 3);
    for (let j = 0; j <= n; j++) { const a = (j / n) * Math.PI * 2; for (let k = 0; k < 3; k++) pts[j * 3 + k] = c[k]! + (u[k]! * Math.cos(a) + v[k]! * Math.sin(a)) * r; }
    L.flows.push({ pts, col, w, speed, loop: true });
  }
  function flowLine(L: Draft, a: Vec, b: Vec, col: Rgb, w = 1, speed = 1) {
    const pts = new Float32Array([...a, ...b]);
    L.flows.push({ pts, col, w, speed, loop: false });
  }
  function put(L: Draft, i: number, p: Vec, c: Rgb, s: number) { L.pos[i * 3]! = p[0]!; L.pos[i * 3 + 1]! = p[1]!; L.pos[i * 3 + 2]! = p[2]!; L.col[i * 3]! = c[0]!; L.col[i * 3 + 1]! = c[1]!; L.col[i * 3 + 2]! = c[2]!; L.size[i] = s; }
  function toDust(L: Draft, i: number) { put(L, i, [DUSTPOS[i * 3]!, DUSTPOS[i * 3 + 1]!, DUSTPOS[i * 3 + 2]!], DUST, 0.7); L.dust[i] = 1; }
  function lines(L: Draft, verts: Float32Array, cols: Float32Array, opacity: number): THREE.LineSegments {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(verts, 3));
    g.setAttribute('color', new THREE.BufferAttribute(cols, 3));
    const m = new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, depthTest: false });
    m.userData.base = opacity; L.mats.push(m);
    const o = new THREE.LineSegments(g, m); o.frustumCulled = false; L.group.add(o); return o;
  }
  function curveSegs(list: Seg[], n: number): [Float32Array, Float32Array] {
    const verts = new Float32Array(list.length * n * 6), cols = new Float32Array(list.length * n * 6);
    const a: Vec = [0, 0, 0], b: Vec = [0, 0, 0]; let k = 0;
    const ca: Rgb = [0, 0, 0], cb: Rgb = [0, 0, 0];
    const mix = (c: Rgb, e: Rgb, t: number, o: Rgb) => { o[0] = c[0]! + (e[0]! - c[0]!) * t; o[1] = c[1]! + (e[1]! - c[1]!) * t; o[2] = c[2]! + (e[2]! - c[2]!) * t; return o; };
    for (const [p0, p1, p2, p3, c, ce] of list) {
      const e = ce || c;
      bez(p0, p1, p2, p3, 0, a);
      for (let j = 1; j <= n; j++) {
        bez(p0, p1, p2, p3, j / n, b);
        verts.set(a, k); verts.set(b, k + 3); cols.set(mix(c, e, (j - 1) / n, ca), k); cols.set(mix(c, e, j / n, cb), k + 3); k += 6;
        a[0]! = b[0]!; a[1]! = b[1]!; a[2]! = b[2]!;
      }
    }
    return [verts, cols];
  }
  let glowTex: THREE.CanvasTexture | null = null;
  function glow(L: Draft, p: Vec, scale: number, color: Rgb, opacity: number): THREE.Sprite {
    if (!glowTex) {
      const cv = document.createElement('canvas'); cv.width = cv.height = 256; const x = cv.getContext('2d')!;
      const g = x.createRadialGradient(128, 128, 0, 128, 128, 128);
      g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(0.08, 'rgba(255,255,255,.8)'); g.addColorStop(0.3, 'rgba(200,220,255,.18)'); g.addColorStop(1, 'rgba(0,0,0,0)');
      x.fillStyle = g; x.fillRect(0, 0, 256, 256);
      x.globalCompositeOperation = 'lighter'; x.strokeStyle = 'rgba(255,255,255,.55)';
      for (let r = 0; r < 14; r++) { const a = (r / 14) * Math.PI * 2 + (r % 2) * 0.1, len = r % 2 ? 70 : 120; x.lineWidth = r % 2 ? 1 : 1.6; x.beginPath(); x.moveTo(128, 128); x.lineTo(128 + Math.cos(a) * len, 128 + Math.sin(a) * len); x.stroke(); }
      glowTex = new THREE.CanvasTexture(cv);
    }
    const m = new THREE.SpriteMaterial({ map: glowTex, color: new THREE.Color().fromArray(color), transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, depthTest: false });
    m.userData.base = opacity; L.mats.push(m);
    const s = new THREE.Sprite(m); s.position.fromArray(p); s.scale.set(scale, scale, 1); L.group.add(s); return s;
  }
  const label = (L: Draft, p: Vec, html: string, cls = '') => L.labels.push({ p: new THREE.Vector3().fromArray(p), html, cls });

  // =====================================================================
  // 1. ПУТЬ — the lead funnel as a search tree; branches stop where leads stopped
  // =====================================================================
  function buildPath(): Lens {
    const L = lens();
    const leads = D.leads;
    const X0 = -40, DX = 19, H = 40;
    // the tree keeps its height while the leads grow, and light adds up: past about a thousand strands each one is
    // dimmer, so the whole stays as bright (at 5 281 leads the picture burnt out to white and hid its labels)
    const thin = Math.min(1, 1100 / Math.max(1, leads.length));
    const reachOf = (l: LeadRow) => { const st = l[3], em = l[2], scr = l[1]; if (st !== 2) return 4; if (em !== 2) return 3; if (scr !== 5) return 2; return 1; };
    const root: PathNode = { key: 'r', level: 0, count: 0, kids: new Map(), leads: [], val: -1, x: 0, y: 0, z: 0, y0: 0, y1: 0 };
    const reach = new Int8Array(leads.length);
    leads.forEach((l, li) => {
      const r = reachOf(l); reach[li] = r; let n = root; n.count++;
      for (let lv = 1; lv <= r; lv++) {
        const v = l[lv - 1]!; let k = n.kids.get(v);
        if (!k) { k = { key: `${n.key}.${v}`, level: lv, count: 0, kids: new Map(), leads: [], val: v, parent: n, x: 0, y: 0, z: 0, y0: 0, y1: 0 }; n.kids.set(v, k); }
        k.count++; n = k;
      }
      n.leads.push(li);
    });
    // icicle bands
    const nodes: PathNode[] = [];
    (function lay(n: PathNode, y0: number, y1: number) {
      n.y0 = y0; n.y1 = y1; n.y = (y0 + y1) / 2; n.x = X0 + n.level * DX;
      n.z = n.level ? (hash(n.key) - 0.5) * 16 * (n.level / 4) : 0; nodes.push(n);
      const kids = [...n.kids.values()].sort((a, b) => b.count - a.count); let y = y0;
      for (const k of kids) { const h = (y1 - y0) * (k.count / n.count); lay(k, y, y + h); y += h; }
    })(root, H / 2, -H / 2);
    // each lead: its node chain + per-lead jitter
    const chainOf = (li: number) => { const l = leads[li]!, out = [root]; let n = root; for (let lv = 1; lv <= reach[li]!; lv++) { n = n.kids.get(l[lv - 1]!)!; out.push(n); } return out; };
    const lr = mulberry32(7);
    const PTS = leads.map((_l, li) => chainOf(li).map((n): Vec => { const bh = Math.abs(n.y1 - n.y0); return [n.x, n.y + (lr() - 0.5) * (bh * 0.14 + 0.3), n.z + (lr() - 0.5) * 0.6]; }));
    // hair: each strand bulges its own way between two nodes
    const HJ = leads.map((_l, li) => { const out: number[][] = []; for (let s = 0; s < 4; s++) { const n = chainOf(li)[s] || root; const bh = Math.abs(n.y1 - n.y0); out.push([(lr() - 0.5) * (bh * 0.55 + 1.5), (lr() - 0.5) * 5, (lr() - 0.5) * (bh * 0.35 + 1), (lr() - 0.5) * 4]); } return out; });
    // best: the 'sent' leaf with the most leads
    let best: PathNode | null = null;
    for (const n of nodes) if (n.level === 4 && n.val === 0 && (!best || n.count > best.count)) best = n;
    const bestChain: PathNode[] = []; for (let n: PathNode | null | undefined = best; n; n = n.parent) bestChain.unshift(n);
    const bestSet = new Set(best ? best.leads : []);
    const RES = [mul(SILVER, 0.6), mul(GC[0]!, 0.55), mul(GC[0]!, 0.26), mul(GC[2]!, 0.32), mul(RED, 0.55)];
    const colOf = (li: number) => (bestSet.has(li) ? WHITE : RES[leads[li]![3]]!);
    const segFor = (P: Vec[], s: number, li: number): Curve => { const a = P[s]!, b = P[s + 1]!, j = HJ[li]![s]!; return [a, [a[0]! + DX * 0.45, a[1]! + j[0]!, a[2]! + j[1]!], [b[0]! - DX * 0.4, b[1]! + j[2]!, b[2]! + j[3]!], b]; };
    const list: Seg[] = [];
    PTS.forEach((P, li) => { const c = mul(colOf(li), 0.55), dies = reach[li]! < 4; for (let s = 0; s < P.length - 1; s++) list.push([...segFor(P, s, li), c, dies && s === P.length - 2 ? mul(c, 0.05) : c]); });
    lines(L, ...curveSegs(list, 8), Math.max(0.02, 0.16 * thin));
    // sparks: leads moving down the tree, a sample of strands; the best path carries the most
    PTS.forEach((P, li) => { if (li % 3) return; for (let s = 0; s < P.length - 1; s++) flowBez(L, ...segFor(P, s, li), mul(colOf(li), 1.1), 1, 0.8 + s * 0.15); });
    // the best path, bright, three strands
    const bl: Seg[] = [];
    for (let s = 0; s < bestChain.length - 1; s++) for (const o of [-0.12, 0, 0.12]) { const a = bestChain[s]!, b = bestChain[s + 1]!; bl.push([[a.x, a.y + o, a.z], [a.x + DX * 0.5, a.y + o, a.z], [b.x - DX * 0.5, b.y + o, b.z], [b.x, b.y + o, b.z], [1, 1, 1]]); }
    lines(L, ...curveSegs(bl, 32), 0.85);
    for (const b of bl) flowBez(L, b[0], b[1], b[2], b[3], [1, 1, 1], 30, 1.4, 32);
    // the empty level after 'sent'
    // no lead was sent yet: the empty level grows from the root
    const end = bestChain[bestChain.length - 1] ?? root;
    const ghost = [end.x + DX, end.y, end.z];
    const dv: number[] = [], dc: number[] = []; for (let j = 0; j < 14; j += 2) { const t0 = j / 14, t1 = (j + 1) / 14; dv.push(end.x + DX * t0, end.y, end.z, end.x + DX * t1, end.y, end.z); dc.push(0.5, 0.5, 0.55, 0.5, 0.5, 0.55); }
    lines(L, new Float32Array(dv), new Float32Array(dc), 0.6);
    glow(L, [end.x, end.y, end.z], 9, [1, 1, 1], 1);
    glow(L, [root.x, root.y, root.z], 5, [0.6, 0.75, 1], 0.6);
    // labels
    label(L, [root.x - 3, root.y + 2.5, 0], `найдено · ${fmt(root.count)}`, 'box');
    for (const n of nodes) {
      if (!n.level) continue;
      const onBest = bestChain.includes(n);
      if (!onBest && (n.level > 2 || n.count < 120)) continue;
      const name = LEVEL_RU[n.level - 1]![n.val];
      label(L, [n.x, n.y + 1.6, n.z], `${name} · ${fmt(n.count)}`, onBest ? 'best' : 'faint');
    }
    label(L, [ghost[0]!, ghost[1]! + 1.6, ghost[2]!], 'ответ · 0', 'red');
    // particles: lead events sit on their lead's strand at the step they belong to
    const STEP: Record<string, number> = { 'lead.created': 0, 'lead.imported': 0, 'lead.site_checked': 1, 'lead.email_checked': 2, 'lead.sent': 3, 'lead.status': 3, 'lead.cooled': 3, 'lead.followup_due': 3, 'lead.bounced': 3 };
    const p: Vec = [0, 0, 0];
    for (let i = 0; i < N; i++) {
      const e = E[i]!;
      if (e[1] !== 0) { toDust(L, i); continue; }
      if (e[3] < 0) { put(L, i, [root.x + (R1[i]! - 0.5) * 3, root.y + (R2[i]! - 0.5) * 3, (R3[i]! - 0.5) * 3], mul(GC[0]!, 0.4), 0.8); continue; }
      const P = PTS[e[3]]!; let s = STEP[kindName(e)] ?? 0; s = Math.min(s, P.length - 2);
      if (s < 0) { put(L, i, P[0]!, mul(GC[0]!, 0.4), 0.8); continue; }
      const [a, b, c, d] = segFor(P, s, e[3]); bez(a, b, c, d, 0.15 + R1[i]! * 0.85, p);
      const err = e[4];
      put(L, i, [p[0]!, p[1]! + (R2[i]! - 0.5) * 0.3, p[2]! + (R3[i]! - 0.5) * 0.3], err ? RED : mul(colOf(e[3]!), Math.max(0.12, 0.9 * thin)), err ? 1.8 : 1.05);
    }
    const r2 = leads.filter((l) => l[1] !== 5).length, r3 = leads.filter((l) => l[2] !== 2).length, r4 = leads.filter((l) => l[3] !== 2).length, sent = leads.filter((l) => l[3] === 0).length;
    const chainTxt = bestChain.slice(1).map((n) => LEVEL_RU[n.level - 1]![n.val]).join(' → ');
    return finish(L, { p: V(-4, 5, 84), t: V(5, 0, 0) }, {
      legend: [['#ffffff', 'лучший путь'], ['#e8ecf1', 'отправлено'], ['#5f8fc2', 'в очереди / новый'], ['#8c929c', 'пауза'], ['#ff2440', 'потерян, сбой']],
      title: '01 · путь — где умирают лиды',
      q: `лучший путь: <b>${ST_RU[0]} ${fmt(best ? best.count : 0)}</b>`,
      lines: [
        `<b>${fmt(root.count)}</b> лидов: сайт проверен у <b>${fmt(r2)}</b>, адрес — у <b>${fmt(r3)}</b>, дальше «нового» ушли <b>${fmt(r4)}</b>, отправлено <b>${fmt(sent)}</b>. Каждая нить — один лид, обрывается там, где он остановился.`,
        `Белая нить — самая длинная ветка: ${chainTxt} (<b>${fmt(best ? best.count : 0)}</b>).`,
        `Дальше «отправлено» дерево не растёт: ни у одного лида нет статуса «ответил», «звонок» или «сделка».`,
      ],
    });
  }

  // =====================================================================
  // 2. СФЕРЫ — each part of the system as a wire sphere of its events
  // =====================================================================
  function buildSpheres(): Lens {
    const L = lens();
    const ORDER = [0, 1, 3, 2, 4];
    const count = [0, 0, 0, 0, 0], last7 = [0, 0, 0, 0, 0], last1 = [0, 0, 0, 0, 0], errs = [0, 0, 0, 0, 0];
    const nowM = (NOW - START) / 60000;
    for (const e of E) { count[e[1]]!++; if (nowM - e[0] < 7 * 1440) last7[e[1]]!++; if (nowM - e[0] < 1440) last1[e[1]]!++; if (e[4]) errs[e[1]]!++; }
    const R = count.map((c) => 3 + 1.5 * Math.sqrt(c / 1000));
    const cx: number[] = []; let x = 0;
    ORDER.forEach((g, j) => { if (j) x += (R[ORDER[j - 1]!]! + R[g]!) * 0.86; cx[g] = x; });
    const shift = x / 2; ORDER.forEach((g) => (cx[g]! -= shift));
    let best = 0; for (let g = 1; g < 5; g++) if (last1[g]! > last1[best]!) best = g;
    const wr = mulberry32(11);
    for (const g of ORDER) {
      const verts: number[] = [], cols: number[] = [], c = g === best ? [0.9, 0.92, 0.95] : mul(GC[g]!, 0.9);
      for (let k = 0; k < 26; k++) {
        const n = V(wr() * 2 - 1, wr() * 2 - 1, wr() * 2 - 1).normalize();
        const u = V(0, 1, 0).cross(n); if (u.lengthSq() < 1e-4) u.set(1, 0, 0); u.normalize(); const v = n.clone().cross(u);
        let px: THREE.Vector3 | null = null;
        for (let s = 0; s <= 72; s++) { const a = (s / 72) * Math.PI * 2; const q = u.clone().multiplyScalar(Math.cos(a) * R[g]!).addScaledVector(v, Math.sin(a) * R[g]!); if (px) { verts.push(px.x, px.y, px.z, q.x, q.y, q.z); cols.push(...c, ...c); } px = q; }
      }
      for (let k = 0; k < 24; k++) { const a = V(wr() * 2 - 1, wr() * 2 - 1, wr() * 2 - 1).normalize().multiplyScalar(R[g]!), b = V(wr() * 2 - 1, wr() * 2 - 1, wr() * 2 - 1).normalize().multiplyScalar(R[g]!); verts.push(a.x, a.y, a.z, b.x, b.y, b.z); cols.push(...c, ...c); }
      const o = lines(L, new Float32Array(verts), new Float32Array(cols), g === best ? 0.32 : 0.16);
      o.position.set(cx[g]!, 0, 0); o.userData.spin = 0.05 + wr() * 0.05;
      // orbits: the busier the part this week, the more sparks circle it
      for (let k = 0; k < 7; k++) {
        const n = V(wr() * 2 - 1, wr() * 2 - 1, wr() * 2 - 1).normalize();
        const u = V(0, 1, 0).cross(n); if (u.lengthSq() < 1e-4) u.set(1, 0, 0); u.normalize(); const v = n.clone().cross(u);
        flowRing(L, [cx[g]!, 0, 0], [u.x, u.y, u.z], [v.x, v.y, v.z], R[g]! * (1.04 + k * 0.025), g === best ? [0.85, 0.88, 0.95] : mul(GC[g]!, 0.8), 1 + Math.sqrt(last7[g]!) * 0.15, 0.35 + wr() * 0.4);
      }
      label(L, [cx[g]!, ORDER.indexOf(g) % 2 ? R[g]! + 2.4 : -R[g]! - 2.4, 0], `#${GROUP_RU[g]} · ${fmt(count[g]!)} · 7 дн ${fmt(last7[g]!)}${errs[g] ? ` · сбоев ${errs[g]}` : ''}`, g === best ? 'best' : '');
    }
    glow(L, [cx[best]!, 0, 0], R[best]! * 1.4, [0.8, 0.85, 1], 0.35);
    // the liveliest sphere is silver: with thousands of points on a small ball it burnt out to a white disc
    const bestLight = Math.min(0.6, (0.6 * 900) / Math.max(1, count[best]!));
    const seen = [0, 0, 0, 0, 0];
    for (let i = 0; i < N; i++) {
      const e = E[i]!, g = e[1], n = count[g]!, j = seen[g]!++;
      const y = 1 - (2 * (j + 0.5)) / n, r = Math.sqrt(Math.max(0, 1 - y * y)), ph = j * 2.399963 + R1[i]! * 0.3;
      const rad = R[g]! * (e[4] ? 1.1 : 0.97 + R2[i]! * 0.05);
      const fresh = (NOW - START) / 60000 - e[0] < 7 * 1440;
      const k = Math.min(1, 900 / n) * (fresh ? 1.25 : 0.7) + 0.15;
      put(L, i, [cx[g]! + Math.cos(ph) * r * rad, y * rad, Math.sin(ph) * r * rad], e[4] ? RED : mul(g === best ? SILVER : GC[g]!, g === best ? k * bestLight : k), e[4] ? 1.8 : 0.85);
    }
    const totalErr = errs.reduce((a, b) => a + b, 0);
    return finish(L, { p: V(0, 6, 64), t: V(0, 0, 0) }, {
      legend: [['#5f8fc2', 'лиды'], ['#9060cc', 'офис'], ['#d2ac6e', 'пульс'], ['#8c929c', 'useme'], ['#b8c0ca', 'система'], ['#ff2440', 'сбой']],
      title: '02 · сферы — какая часть системы живая',
      q: `живее всех за сутки: <b>${GROUP_RU[best]} ${fmt(last1[best]!)}</b>`,
      lines: [
        `Каждая сфера — часть REVERSE, каждая точка на ней — одно событие журнала. Размер — сколько событий всего, яркие точки — последние 7 дней.`,
        `За сутки: ${ORDER.map((g) => `${GROUP_RU[g]} <b>${fmt(last1[g]!)}</b>`).join(' · ')}.`,
        `Красные точки снаружи — сбои: всего <b>${fmt(totalErr)}</b> (${ORDER.filter((g) => errs[g]).map((g) => `${GROUP_RU[g]} ${errs[g]}`).join(', ')}).`,
      ],
    });
  }

  // =====================================================================
  // 3. ВОЛОКНО — every office task as a fibre from its department into the result
  // =====================================================================
  function buildFibre(): Lens {
    const L = lens();
    const T = D.tasks, nd = D.depts.length;
    const per = D.depts.map(() => 0); T.forEach((t) => per[t[1]]!++);
    const order = D.depts.map((_, i) => i).sort((a, b) => per[b]! - per[a]!);
    // biggest in the middle
    const slots: number[] = []; order.forEach((d, j) => (slots[d] = j % 2 ? -Math.ceil(j / 2) : Math.ceil(j / 2)));
    const span = 34 / Math.ceil(nd / 2);
    const bx = (d: number) => slots[d]! * span;
    const SINK: Vec = [0, -17, 0], SIDE: Vec = [27, -13, 5];
    const fr = mulberry32(5);
    const F = T.map((t): Curve => {
      const done = t[2] === 0; const s = done ? SINK : SIDE;
      const a = [bx(t[1]) + (fr() - 0.5) * 3, 17, (fr() - 0.5) * 4];
      const end = [s[0]! + (fr() - 0.5) * 0.6, s[1]! + (fr() - 0.5) * 0.6, s[2]! + (fr() - 0.5) * 0.6];
      return [a, [a[0]!, 4 + fr() * 3, a[2]! * 2], [end[0]! + (a[0]! - end[0]!) * 0.12, end[1]! + 7, end[2]! + a[2]! * 0.4], end];
    });
    const fc = (t: TaskRow) => (t[2] === 0 ? mul(GC[1]!, 0.85) : t[2] === 2 ? RED : mul(GC[2]!, 0.8));
    // a department's strands share its light, and all of them dim towards the one point they meet in
    const thinAt = (t: TaskRow) => Math.min(1, 110 / Math.max(1, per[t[1]]!));
    const thinEnd = Math.min(1, 130 / Math.max(1, T.length));
    lines(L, ...curveSegs(F.map((f, j): Seg => { const t = T[j]!, c = fc(t); return t[2] === 0 ? [...f, mul(c, thinAt(t)), mul(c, Math.min(thinAt(t), thinEnd))] : [...f, c]; }), 24), Math.min(0.22, 14 / Math.sqrt(Math.max(1, Math.max(...per)) * 40)));
    F.forEach((f, j) => flowBez(L, f[0], f[1], f[2], f[3], T[j]![2] === 2 ? RED : T[j]![2] === 0 ? [0.85, 0.75, 1] : mul(GC[2]!, 1.2), T[j]![2] === 2 ? 6 : 1, 0.7 + fr() * 0.6, 24));
    glow(L, SINK, 11, [0.92, 0.88, 1], 1);
    glow(L, SIDE, 4, [0.8, 0.6, 0.65], 0.5);
    D.depts.forEach((d, i) => label(L, [bx(i), 19.6 + (Math.abs(slots[i]!) % 2) * 2.2, 0], `${DEPT_RU[d] ?? d} · ${per[i]}`, 'box'));
    const st = [0, 0, 0, 0, 0]; T.forEach((t) => st[t[2]]!++);
    label(L, [SINK[0]!, SINK[1]! - 3.2, 0], `готово · ${fmt(st[0]!)}`, 'best');
    label(L, [SIDE[0]!, SIDE[1]! - 2.6, SIDE[2]!], `ждёт ${st[1]} · сбой ${st[2]}`, st[2] ? 'red' : '');
    const p: Vec = [0, 0, 0];
    const dots = Math.min(1, 700 / Math.max(1, E.reduce((n, e) => n + (e[1] === 1 ? 1 : 0), 0)));
    for (let i = 0; i < N; i++) {
      const e = E[i]!;
      if (e[1] !== 1) { toDust(L, i); continue; }
      const j = e[5] >= 0 ? e[5] : Math.floor(R4[i]! * T.length);
      const f = F[j]!; bez(f[0], f[1], f[2], f[3], e[5]! >= 0 ? 0.25 + R1[i]! * 0.75 : R1[i]!, p);
      put(L, i, [p[0]! + (R2[i]! - 0.5) * 0.25, p[1]!, p[2]! + (R3[i]! - 0.5) * 0.25], e[4] ? RED : e[5] >= 0 ? mul([0.85, 0.78, 1], dots) : mul(GC[1]!, 1.1 * dots), e[5] >= 0 ? 1.25 : 0.95);
    }
    const durs = T.filter((t) => t[2] === 0).map((t) => t[3]).sort((a, b) => a - b);
    const med = durs.length ? durs[Math.floor(durs.length / 2)]! : 0;
    const top = order[0]!;
    return finish(L, { p: V(0, 3, 76), t: V(1, 2, 0) }, {
      legend: [['#9060cc', 'готово'], ['#8c929c', 'ждёт'], ['#ff2440', 'упала'], ['#d9ccff', 'событие задачи']],
      title: '03 · волокно — что агенты довели до конца',
      q: `результат: <b>готово ${fmt(st[0]!)} из ${fmt(T.length)}</b>`,
      lines: [
        `Каждое волокно — одна задача офиса: от отдела сверху в точку результата. Ушедшие вбок — ждут или упали.`,
        `Больше всех работы у отдела «${DEPT_RU[D.depts[top]!] ?? D.depts[top]}»: <b>${per[top]}</b> задач. Медиана задачи — <b>${med < 60 ? `${Math.round(med)} мин` : `${(med / 60).toFixed(1)} ч`}</b>.`,
        `Сейчас ждут: <b>${st[1]}</b>, упала: <b>${st[2]}</b>.`,
      ],
    });
  }

  // =====================================================================
  // 4. ГОРОД — days × parts, columns of events, failures on the roofs
  // =====================================================================
  function buildCity(): Lens {
    const L = lens();
    const SX = 1.45, SZ = 5, X0 = -((DAYS - 1) * SX) / 2;
    const cells = new Map<number, number[]>();
    for (let i = 0; i < N; i++) { const k = DAY[i]! * 5 + E[i]![1]; let c = cells.get(k); if (!c) cells.set(k, (c = [])); c.push(i); }
    const zOf = (g: number) => (g - 2) * SZ;
    let peak: { day: number; g: number; n: number; h: number } | null = null, quiet = 0;
    const errDays = new Set<number>();
    const perDay = new Array<number>(DAYS).fill(0);
    for (const [k, list] of cells) {
      const day = Math.floor(k / 5), g = k % 5, n = list.length, h = 0.6 * Math.sqrt(n);
      perDay[day]! += n;
      if (!peak || n > peak.n) peak = { day, g, n, h };
      const ok = list.filter((i) => !E[i]![4]), bad = list.filter((i) => E[i]![4]);
      if (bad.length) errDays.add(day);
      // activity rises up the busy columns; failures spark from the roofs
      if (n >= 6) flowLine(L, [X0 + day * SX, 0, zOf(g)], [X0 + day * SX, h + 0.6, zOf(g)], mul(GC[g]!, 1.4), Math.sqrt(n) * 0.5, 0.6 + R1[list[0]!]! * 0.6);
      if (bad.length) flowLine(L, [X0 + day * SX, h, zOf(g)], [X0 + day * SX, h + 3, zOf(g)], RED, 3 + bad.length, 0.9);
      ok.forEach((i, j) => put(L, i, [X0 + day * SX + (R1[i]! - 0.5) * 0.9, ((j + R2[i]!) / n) * h, zOf(g) + (R3[i]! - 0.5) * 0.9], mul(GC[g]!, 0.55 + 0.6 * Math.min(1, 40 / n)), 0.8));
      bad.forEach((i, j) => put(L, i, [X0 + day * SX + (R1[i]! - 0.5) * 0.7, (ok.length / n) * h + 0.4 + j * 0.25, zOf(g) + (R3[i]! - 0.5) * 0.7], RED, 1.6));
    }
    for (const c of perDay) if (c < 5) quiet++;
    if (!peak) peak = { day: 0, g: 0, n: 0, h: 0 }; // an empty journal: no column stands out
    const verts: number[] = [], cols: number[] = [], gc = [0.35, 0.38, 0.42];
    for (let g = 0; g < 5; g++) { verts.push(X0 - 1, 0, zOf(g), X0 + (DAYS - 1) * SX + 1, 0, zOf(g)); cols.push(...gc, ...gc); }
    for (let d = 0; d < DAYS; d += 7) { const x = X0 + d * SX; verts.push(x, 0, zOf(0) - 2, x, 0, zOf(4) + 2); cols.push(...gc, ...gc); }
    lines(L, new Float32Array(verts), new Float32Array(cols), 0.5);
    // the scan: a line walking the days, left to right
    const sc = lines(L, new Float32Array([0, 0, zOf(0) - 3, 0, 0, zOf(4) + 3, 0, 0, zOf(0) - 3, 0, 14, zOf(0) - 3]), new Float32Array([0.9, 0.95, 1, 0.9, 0.95, 1, 0.6, 0.7, 0.9, 0, 0, 0]), 0.7);
    sc.userData.scan = { x0: X0 - 1, x1: X0 + (DAYS - 1) * SX + 1, period: 9 };
    for (let g = 0; g < 5; g++) label(L, [X0 - 6, 0, zOf(g)], GROUP_RU[g]!, 'faint');
    for (let d = 0; d < DAYS; d += 7) label(L, [X0 + d * SX, 0, zOf(4) + 3.2], dd(new Date((DAY0 + d) * 864e5)), 'faint');
    const pd = new Date((DAY0 + peak.day) * 864e5);
    label(L, [X0 + peak.day * SX, peak.h + 2, zOf(peak.g)], `пик · ${dd(pd)} · ${GROUP_RU[peak.g]} ${fmt(peak.n)}`, 'best');
    return finish(L, { p: V(-34, 36, 76), t: V(4, 8, 0) }, {
      legend: [['#5f8fc2', 'лиды'], ['#9060cc', 'офис'], ['#8c929c', 'useme'], ['#d2ac6e', 'пульс'], ['#b8c0ca', 'система'], ['#ff2440', 'сбой']],
      title: '04 · город — когда что работало и ломалось',
      q: `пик: <b>${dd(pd)} · ${fmt(peak.n)}</b>`,
      lines: [
        `Слева направо — дни с ${dd(new Date(START))} по ${dd(new Date(NOW))}, ряды — части системы, высота столбика — сколько событий за день. Красные крыши — сбои.`,
        `Дней со сбоями: <b>${errDays.size}</b> из ${DAYS}. Тихих дней (меньше 5 событий на всю систему): <b>${quiet}</b>.`,
        `Самый плотный столбик — ${GROUP_RU[peak.g]} ${dd(pd)}: <b>${fmt(peak.n)}</b> событий.`,
      ],
    });
  }

  // =====================================================================
  // 5. КАТУШКА — the day's clock; every ring outwards is a later day
  // =====================================================================
  function buildReel(): Lens {
    const L = lens();
    const r0 = 6.5, dr = 15.5 / Math.max(1, DAYS - 1);
    const byHour = new Array<number>(24).fill(0);
    for (let i = 0; i < N; i++) {
      const e = E[i]!, a = (TOD[i]! / 1440) * Math.PI * 2 - Math.PI / 2, r = r0 + DAY[i]! * dr + (R1[i]! - 0.5) * dr * 0.8;
      byHour[Math.floor(TOD[i]! / 60)]!++;
      put(L, i, [Math.cos(a) * r, (e[1] - 2) * 0.45 + (R2[i]! - 0.5) * 0.35, Math.sin(a) * r], e[4] ? RED : mul(GC[e[1]]!, e[1] === 0 ? 0.6 : 1.1), e[4] ? 1.6 : 0.85);
    }
    const verts: number[] = [], cols: number[] = [], gc = [0.3, 0.33, 0.37];
    for (let d = 0; d < DAYS; d += 7) { const r = r0 + d * dr; for (let s = 0; s < 96; s++) { const a = (s / 96) * Math.PI * 2, b = ((s + 1) / 96) * Math.PI * 2; verts.push(Math.cos(a) * r, 0, Math.sin(a) * r, Math.cos(b) * r, 0, Math.sin(b) * r); cols.push(...gc, ...gc); } }
    for (let h = 0; h < 24; h++) { const a = (h / 24) * Math.PI * 2 - Math.PI / 2, r1 = r0 - 1, r2 = r0 + (DAYS - 1) * dr + (h % 6 ? 1 : 2.5); verts.push(Math.cos(a) * r1, 0, Math.sin(a) * r1, Math.cos(a) * r2, 0, Math.sin(a) * r2); cols.push(...gc, ...gc); }
    lines(L, new Float32Array(verts), new Float32Array(cols), 0.45);
    // every day's ring carries sparks by how much happened that day; a hand sweeps the clock
    const perDay = new Array<number>(DAYS).fill(0); for (let i = 0; i < N; i++) perDay[DAY[i]!]!++;
    for (let d = 0; d < DAYS; d++) if (perDay[d]) flowRing(L, [0, 0, 0], [1, 0, 0], [0, 0, 1], r0 + d * dr, d >= DAYS - 7 ? [0.5, 0.56, 0.68] : mul(SILVER, 0.2), Math.sqrt(perDay[d]!), 0.25);
    const rOut = r0 + (DAYS - 1) * dr + 1;
    const hand = lines(L, new Float32Array([0, 0, -r0 + 1, 0, 0, -rOut, 0, 0, -rOut, -1.6, 0, -rOut + 1.2]), new Float32Array([0.2, 0.25, 0.3, 1, 1, 1, 0.8, 0.85, 1, 0, 0, 0]), 0.9);
    hand.userData.sweep = 0.45;
    const rl = r0 + (DAYS - 1) * dr + 4.5;
    for (let h = 0; h < 24; h += 3) { const a = (h / 24) * Math.PI * 2 - Math.PI / 2; label(L, [Math.cos(a) * rl, 0, Math.sin(a) * rl], `${String(h).padStart(2, '0')}:00`, 'faint'); }
    let ph = 0; for (let h = 1; h < 24; h++) if (byHour[h]! > byHour[ph]!) ph = h;
    const pa = ((ph + 0.5) / 24) * Math.PI * 2 - Math.PI / 2, pr = r0 + (DAYS - 1) * dr + 1.5;
    label(L, [Math.cos(pa) * pr, 1.5, Math.sin(pa) * pr], `пик · ${String(ph).padStart(2, '0')}–${String((ph + 1) % 24).padStart(2, '0')}`, 'best');
    glow(L, [0, 0, 0], 6, [0.7, 0.8, 1], 0.45);
    const night = byHour.slice(0, 7).reduce((a, b) => a + b, 0);
    return finish(L, { p: V(0, 58, 30), t: V(0, 0, 2) }, {
      legend: [['#ffffff', 'последняя неделя'], ['#5f8fc2', 'лиды'], ['#9060cc', 'офис'], ['#d2ac6e', 'пульс'], ['#ff2440', 'сбой']],
      title: '05 · катушка — ритм суток системы',
      q: `пик: <b>${String(ph).padStart(2, '0')}:00–${String((ph + 1) % 24).padStart(2, '0')}:00</b>`,
      lines: [
        `Круг — сутки (00:00 сверху, по часовой), каждое кольцо наружу — следующая неделя. Точка — событие в своё время дня.`,
        `Ночью (00–07) система делает <b>${Math.round((night / N) * 100)}%</b> всей работы. Пиковый час — <b>${String(ph).padStart(2, '0')}:00</b> (${fmt(byHour[ph]!)} событий).`,
        `Пустые сектора — часы, когда REVERSE был закрыт или спал.`,
      ],
    });
  }

  // ---------- scene ----------
  const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
  renderer.setClearColor(0x000000, 1);
  root.prepend(renderer.domElement);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 600);

  const LENSES = [buildPath(), buildSpheres(), buildFibre(), buildCity(), buildReel()];
  const NAMES = ['путь', 'сферы', 'волокно', 'город', 'катушка'];
  LENSES.forEach((L) => { L.alpha = 0; scene.add(L.group); });

  const geo = new THREE.BufferGeometry();
  const A = new Float32Array(N * 3), B = new Float32Array(N * 3), CA = new Float32Array(N * 3), CB = new Float32Array(N * 3), SA = new Float32Array(N), SB = new Float32Array(N), DL = new Float32Array(N);
  for (let i = 0; i < N; i++) { DL[i]! = R4[i]!; CA.set(DUST, i * 3); SA[i] = 0.7; A[i * 3]! = DUSTPOS[i * 3]!; A[i * 3 + 1]! = DUSTPOS[i * 3 + 1]!; A[i * 3 + 2]! = DUSTPOS[i * 3 + 2]!; }
  geo.setAttribute('position', new THREE.BufferAttribute(B, 3));
  geo.setAttribute('aA', new THREE.BufferAttribute(A, 3));
  geo.setAttribute('aCA', new THREE.BufferAttribute(CA, 3));
  geo.setAttribute('aCB', new THREE.BufferAttribute(CB, 3));
  geo.setAttribute('aSA', new THREE.BufferAttribute(SA, 1));
  geo.setAttribute('aSB', new THREE.BufferAttribute(SB, 1));
  geo.setAttribute('aDelay', new THREE.BufferAttribute(DL, 1));
  // when each event happened, 0..1 over the journal: the history replay lights them in order
  const SPAN = Math.max(1, (NOW - START) / 60000);
  const WHEN = new Float32Array(N); for (let i = 0; i < N; i++) WHEN[i] = E[i]![0] / SPAN;
  geo.setAttribute('aWhen', new THREE.BufferAttribute(WHEN, 1));
  const DUR = 1.5, SPREAD = 0.7;
  const SPRITE = `
        float r = length(gl_PointCoord - 0.5) * 2.0;
        if (r > 1.0) discard;
        float a = exp(-r * r * 10.0) + 0.28 * exp(-r * r * 2.6);`;
  const mat = new THREE.ShaderMaterial({
    uniforms: { uT: { value: 0 }, uDur: { value: DUR }, uSpread: { value: SPREAD }, uPix: { value: renderer.getPixelRatio() }, uTime: { value: 0 }, uCut: { value: 1.001 } },
    vertexShader: `
      attribute vec3 aA; attribute vec3 aCA; attribute vec3 aCB; attribute float aSA; attribute float aSB; attribute float aDelay; attribute float aWhen;
      uniform float uT, uDur, uSpread, uPix, uTime, uCut;
      varying vec3 vC;
      void main() {
        float k = clamp((uT - aDelay * uSpread) / uDur, 0.0, 1.0);
        k = k * k * k * (k * (k * 6.0 - 15.0) + 10.0);
        vec3 p = mix(aA, position, k);
        p += normalize(vec3(aDelay - 0.5, 0.7, fract(aDelay * 7.13) - 0.5)) * sin(k * 3.14159265) * 4.0;
        float tw = 0.82 + 0.18 * sin(uTime * 1.6 + aDelay * 60.0);
        // the replay: what has not happened yet is a faint ghost, what just happened flares
        float on = step(aWhen, uCut);
        float flare = on * smoothstep(0.025, 0.0, uCut - aWhen) * step(uCut, 1.0);
        vC = mix(aCA, aCB, k) * tw * (mix(0.05, 1.0, on) + flare * 2.5);
        vec4 mv = modelViewMatrix * vec4(p, 1.0);
        gl_PointSize = min(30.0, mix(aSA, aSB, k) * (1.0 + flare * 1.5) * uPix * (260.0 / max(1.0, -mv.z)));
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: `
      varying vec3 vC;
      void main() {${SPRITE}
        gl_FragColor = vec4(vC, a * 0.95);
      }`,
    transparent: true, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending,
  });
  const points = new THREE.Points(geo, mat); points.frustumCulled = false; scene.add(points);

  // ---------- sparks: what moves along each lens ----------
  const K = 2600;
  const sGeo = new THREE.BufferGeometry();
  const sPos = new Float32Array(K * 3), sCol = new Float32Array(K * 3), sSize = new Float32Array(K);
  sGeo.setAttribute('position', new THREE.BufferAttribute(sPos, 3));
  sGeo.setAttribute('color', new THREE.BufferAttribute(sCol, 3));
  sGeo.setAttribute('aSize', new THREE.BufferAttribute(sSize, 1));
  const sMat = new THREE.ShaderMaterial({
    uniforms: { uPix: { value: renderer.getPixelRatio() } },
    vertexShader: `
      attribute vec3 color; attribute float aSize; uniform float uPix; varying vec3 vC;
      void main() { vC = color; vec4 mv = modelViewMatrix * vec4(position, 1.0); gl_PointSize = min(22.0, aSize * uPix * (260.0 / max(1.0, -mv.z))); gl_Position = projectionMatrix * mv; }`,
    fragmentShader: `varying vec3 vC; void main() {${SPRITE} gl_FragColor = vec4(vC, a); }`,
    transparent: true, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending,
  });
  const sparks = new THREE.Points(sGeo, sMat); sparks.frustumCulled = false; scene.add(sparks);
  const sFlow = new Int32Array(K), sPhase = new Float32Array(K), sSpeed = new Float32Array(K), sBorn = new Float32Array(K);
  const sr = mulberry32(99);
  for (let s = 0; s < K; s++) { sPhase[s] = sr(); sSpeed[s] = 0.7 + sr() * 0.6; sSize[s] = 1 + sr() * 1.3; }
  let flows: Flow[] = [];
  function assignSparks(L: Lens, now: number) {
    flows = L.flows;
    if (!flows.length) return;
    const cum: number[] = []; let tot = 0; for (const f of flows) cum.push((tot += f.w));
    for (let s = 0; s < K; s++) {
      const x = sr() * tot; let lo = 0, hi = cum.length - 1;
      while (lo < hi) { const m = (lo + hi) >> 1; if (cum[m]! < x) lo = m + 1; else hi = m; }
      sFlow[s] = lo; sBorn[s] = now + DUR * 0.6 + sr() * 1.2;
    }
  }
  let sAlpha = 0;
  function moveSparks(now: number, dt: number) {
    sAlpha += ((cur >= 0 ? 1 : 0) - sAlpha) * (1 - Math.exp(-dt * 2));
    for (let s = 0; s < K; s++) {
      const f = flows[sFlow[s]!];
      if (!f || now < sBorn[s]!) { sCol[s * 3] = sCol[s * 3 + 1] = sCol[s * 3 + 2] = 0; continue; }
      const m = f.pts.length / 3 - 1;
      const u = (sPhase[s]! + (now - sBorn[s]!) * 0.12 * f.speed * sSpeed[s]!) % 1;
      const x = u * m, j = Math.min(m - 1, Math.floor(x)), t = x - j;
      for (let c = 0; c < 3; c++) sPos[s * 3 + c] = f.pts[j * 3 + c]! + (f.pts[(j + 1) * 3 + c]! - f.pts[j * 3 + c]!) * t;
      const fade = (f.loop ? 1 : Math.sin(u * Math.PI)) * Math.min(1, (now - sBorn[s]!) * 1.5) * sAlpha;
      for (let c = 0; c < 3; c++) sCol[s * 3 + c] = f.col[c]! * fade;
    }
    sGeo.attributes.position!.needsUpdate = true; sGeo.attributes.color!.needsUpdate = true;
  }

  // ---------- far stars ----------
  let stars: THREE.Points;
  {
    const M = 1800, p = new Float32Array(M * 3), c = new Float32Array(M * 3), z = new Float32Array(M), q = mulberry32(3);
    for (let i = 0; i < M; i++) {
      const u = q() * 2 - 1, a = q() * Math.PI * 2, s = Math.sqrt(1 - u * u), r = 230 + q() * 120;
      p.set([Math.cos(a) * s * r, u * r, Math.sin(a) * s * r], i * 3);
      const b = 0.08 + Math.pow(q(), 3) * 0.5; c.set([b, b * 1.02, b * 1.08], i * 3); z[i] = 0.5 + q() * 1.2;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(p, 3)); g.setAttribute('color', new THREE.BufferAttribute(c, 3)); g.setAttribute('aSize', new THREE.BufferAttribute(z, 1));
    const st = new THREE.Points(g, sMat); st.frustumCulled = false; st.userData.stars = true; scene.add(st);
    stars = st;
  }

  // ---------- glow ----------
  const composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  const bloom = new UnrealBloomPass(new THREE.Vector2(root.clientWidth || 800, root.clientHeight || 600), 0.55, 0.5, 0.25);
  composer.addPass(bloom);

  // ---------- UI ----------
  const $tabs = $q('tabs'), $stats = $q('stats'), $read = $q('read'), $labels = $q('labels');
  NAMES.forEach((n, i) => { const b = document.createElement('button'); b.className = 'lz-tab'; b.textContent = `${String(i + 1).padStart(2, '0')} ${n}`; b.onclick = () => go(i); $tabs.append(b); });
  const errAll = E.reduce((a, e) => a + e[4], 0);
  const statsBase = `<span>событий <b>${fmt(N)}</b></span><span>лидов <b>${fmt(D.leads.length)}</b></span><span>задач офиса <b>${fmt(D.tasks.length)}</b></span><span>дней <b>${DAYS}</b></span><span>сбоев <b>${fmt(errAll)}</b></span><span>${dd(new Date(START))} → ${dd(new Date(NOW))}</span>`;

  let cur = -1, tStart = performance.now() / 1000;
  let live: { el: HTMLElement; p: THREE.Vector3 }[] = [], curL: Lens | null = null;
  const camFrom: View = { p: V(0, 0, 90), t: V(0, 0, 0) }, camTo = { p: V(0, 0, 90), t: V(0, 0, 0) }, camBase = { p: V(0, 0, 90), t: V(0, 0, 0) };
  let yaw = 0, pitch = 0, zoom = 1, yawT = 0, pitchT = 0;

  function freeze(now: number) {
    const t = now - tStart;
    for (let i = 0; i < N; i++) {
      let k = Math.min(1, Math.max(0, (t - DL[i]! * SPREAD) / DUR)); k = k * k * k * (k * (k * 6 - 15) + 10);
      const lift = Math.sin(k * Math.PI) * 4, d = DL[i]! - 0.5, f = (DL[i]! * 7.13) % 1 - 0.5, nl = Math.hypot(d, 0.7, f);
      for (let c = 0; c < 3; c++) { const j = i * 3 + c; A[j] = A[j]! + (B[j]! - A[j]!) * k; CA[j] = CA[j]! + (CB[j]! - CA[j]!) * k; }
      A[i * 3]! += (d / nl) * lift; A[i * 3 + 1]! += (0.7 / nl) * lift; A[i * 3 + 2]! += (f / nl) * lift;
      SA[i] = SA[i]! + (SB[i]! - SA[i]!) * k;
    }
  }
  function go(to: number) {
    to = (to + LENSES.length) % LENSES.length;
    if (to === cur) return;
    const now = performance.now() / 1000;
    if (cur >= 0) freeze(now);
    const L = LENSES[to]!;
    B.set(L.pos); CB.set(L.col); SB.set(L.size);
    for (const k of ['position', 'aA', 'aCA', 'aCB', 'aSA', 'aSB']) geo.attributes[k]!.needsUpdate = true;
    tStart = now; camFrom.p.copy(camBase.p); camFrom.t.copy(camBase.t); camTo.p.copy(L.cam.p); camTo.t.copy(L.cam.t);
    yawT = 0; pitchT = 0;
    cur = to;
    [...$tabs.children].forEach((b, i) => b.classList.toggle('on', i === to));
    $stats.innerHTML = `${statsBase}<span class="q">${L.info.q}</span>`;
    $read.style.opacity = '0';
    setTimeout(() => { $read.innerHTML = `<h2>${L.info.title}</h2>${L.info.lines.map((l) => `<p>${l}</p>`).join('')}${L.info.legend ? `<div class="lz-legend">${L.info.legend.map(([c, t]) => `<span><i style="background:${c};color:${c}"></i>${t}</span>`).join('')}</div>` : ''}`; $read.style.opacity = '1'; }, 250);
    assignSparks(L, now);
    curL = L;
    for (const o of live) { o.el.classList.remove('on'); setTimeout(() => o.el.remove(), 800); }
    live = L.labels.map((l) => { const el = document.createElement('div'); el.className = `lz-lb ${l.cls}`; el.innerHTML = l.html; $labels.append(el); return { el, p: l.p }; });
    const mine = live; setTimeout(() => mine.forEach((o) => o.el.classList.add('on')), 1300);
  }

  // drag / wheel / keys
  let drag: { x: number; y: number; yaw: number; pitch: number } | null = null;
  renderer.domElement.addEventListener('pointerdown', (e) => { drag = { x: e.clientX, y: e.clientY, yaw: yawT, pitch: pitchT }; renderer.domElement.classList.add('drag'); renderer.domElement.setPointerCapture(e.pointerId); });
  renderer.domElement.addEventListener('pointermove', (e) => { if (!drag) return; yawT = drag.yaw - (e.clientX - drag.x) * 0.005; pitchT = Math.max(-0.9, Math.min(0.9, drag.pitch + (e.clientY - drag.y) * 0.004)); });
  renderer.domElement.addEventListener('pointerup', () => { drag = null; renderer.domElement.classList.remove('drag'); });
  renderer.domElement.addEventListener('wheel', (e) => { e.preventDefault(); zoom = Math.max(0.35, Math.min(1.8, zoom * Math.exp(e.deltaY * 0.001))); }, { passive: false });
  // ---------- the history replay ----------
  const $play = $q('play'), $cut = $q<HTMLInputElement>('cut'), $when = $q('when');
  let playing = false, cut = 1.001;
  const whenText = (k: number) => { if (k > 1) return 'сейчас'; const d = new Date(START + k * (NOW - START)); return `${dd(d)} ${String(d.getHours()).padStart(2, '0')}:00`; };
  function setCut(k: number) { cut = k; mat.uniforms.uCut!.value = k; $cut.value = String(Math.round(Math.min(1, k) * 1000)); $when.textContent = whenText(k); }
  function togglePlay() {
    playing = !playing;
    if (playing && cut >= 1) setCut(0);
    $play.textContent = playing ? '❚❚ пауза' : '▶ история';
  }
  $play.onclick = togglePlay;
  $cut.oninput = () => { playing = false; $play.textContent = '▶ история'; const v = Number($cut.value) / 1000; setCut(v >= 1 ? 1.001 : v); };

  // ---------- what is this point ----------
  const $tip = $q('tip');
  const ray = new THREE.Raycaster(); ray.params.Points.threshold = 0.45;
  const mouse = new THREE.Vector2(); let hoverAt = 0, hx = 0, hy = 0;
  const KIND_RU: Record<string, string> = { 'lead.created': 'лид найден', 'lead.imported': 'лид загружен', 'lead.site_checked': 'сайт проверен', 'lead.email_checked': 'адрес проверен', 'lead.sent': 'письмо отправлено', 'lead.status': 'статус лида', 'lead.cooled': 'лид остыл', 'lead.followup_due': 'пора напомнить', 'lead.bounced': 'письмо вернулось',
    'task.created': 'задача поставлена', 'task.done': 'задача сделана', 'task.failed': 'задача упала', 'task.waiting': 'задача ждёт тебя', 'task.cancel': 'задача отменена', 'agent.task': 'агент взял задачу', 'pipeline.start': 'конвейер запущен',
    'template.saved': 'шаблон сохранён', 'bid.created': 'оферта создана', 'bid.status': 'статус оферты', 'uk.key_checked': 'проверка ключа', 'job.failed': 'фоновая работа упала', 'job.recovered': 'фоновая работа ожила',
    'link.trusted': 'связь: доверено', 'link.client': 'связь: подключение', 'link.short': 'связь: короткая сессия', 'link.launch': 'связь: запуск', 'link.autooff': 'связь: автовыключение', 'mcp.call': 'запрос через MCP',
    'pulse.token': 'монета найдена', 'pulse.check': 'монета проверена', 'pulse.macro': 'замер рынка', 'pulse.news': 'новость рынка', 'pulse.error': 'сбой источника' };
  function hover() {
    const L = curL;
    if (!L || drag) { $tip.classList.remove('on'); return; }
    ray.setFromCamera(mouse, camera);
    const hit = ray.intersectObject(points).find((h) => h.index !== undefined && !L.dust[h.index] && WHEN[h.index]! <= cut);
    if (hit?.index === undefined) { $tip.classList.remove('on'); return; }
    const e = E[hit.index]!, d = evDate(hit.index), k = kindName(e);
    let lead = '';
    if (e[1] === 0 && e[3] >= 0 && D.leads[e[3]]) { const l = D.leads[e[3]]!; lead = `<br>лид: ${CH_RU[l[0]]!.replace('канал: ', '')} · ${SCR_RU[l[1]]} · ${EM_RU[l[2]]} · <b>${ST_RU[l[3]]}</b>`; }
    let task = '';
    if (e[1] === 1 && e[5] >= 0 && D.tasks[e[5]]) { const t = D.tasks[e[5]]!; task = `<br>задача отдела «${DEPT_RU[D.depts[t[1]]!] ?? D.depts[t[1]]}» · ${['готово', 'ждёт', 'упала', '—', '—'][t[2]]}`; }
    $tip.innerHTML = `<b>${KIND_RU[k] ?? k}</b> · ${GROUP_RU[e[1]]}<br>${dd(d)} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}${e[4] ? ' · <span class="r">сбой</span>' : ''}${lead}${task}`;
    const w = root.clientWidth;
    $tip.style.transform = `translate(${Math.min(w - 310, hx + 16)}px, ${hy + 16}px)`;
    $tip.classList.add('on');
  }
  renderer.domElement.addEventListener('pointermove', (e) => { const rc = root.getBoundingClientRect(); mouse.set(((e.clientX - rc.left) / rc.width) * 2 - 1, -((e.clientY - rc.top) / rc.height) * 2 + 1); hx = e.clientX - rc.left; hy = e.clientY - rc.top; hoverAt = performance.now() + 60; });
  renderer.domElement.addEventListener('pointerleave', () => { hoverAt = 0; $tip.classList.remove('on'); });

  const onKey = (e: KeyboardEvent) => {
    // only while the lenses are on screen, and never while typing somewhere
    if (!root.isConnected || !root.offsetParent || (e.target instanceof HTMLElement && /INPUT|TEXTAREA|SELECT/.test(e.target.tagName)) || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === '?' || e.key === 'h' || e.key === 'р') { toggleGuide(); return; }
    if (e.key === ' ') { e.preventDefault(); togglePlay(); return; }
    if (e.key >= '1' && e.key <= '5') go(Number(e.key) - 1);
    else if (e.key === 'ArrowRight') go(cur + 1);
    else if (e.key === 'ArrowLeft') go(cur - 1);
  };
  window.addEventListener('keydown', onKey);

  function resize() { const w = Math.max(1, root.clientWidth), h = Math.max(1, root.clientHeight); renderer.setSize(w, h); composer.setSize(w, h); bloom.setSize(w, h); camera.aspect = w / h; camera.fov = w < h ? 62 : 42; camera.updateProjectionMatrix(); }
  const ro = new ResizeObserver(() => resize()); ro.observe(root); resize();

  const tmp = new THREE.Vector3(), up = V(0, 1, 0);
  let last = 0;
  function frame(ms: number) {
    if (dead) return;
    const now = ms / 1000, t = now - tStart, dt = Math.min(0.1, last ? now - last : 0.016); last = now;
    mat.uniforms.uT!.value = t; mat.uniforms.uTime!.value = now;
    // camera
    let k = Math.min(1, t / (DUR + SPREAD * 0.6)); k = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
    camBase.p.lerpVectors(camFrom.p, camTo.p, k); camBase.t.lerpVectors(camFrom.t, camTo.t, k);
    const ky = 1 - Math.exp(-dt * 5); yaw += (yawT - yaw) * ky; pitch += (pitchT - pitch) * ky;
    const off = tmp.copy(camBase.p).sub(camBase.t);
    off.applyAxisAngle(up, yaw + Math.sin(now * 0.12) * 0.07);
    const right = V(0, 0, 0).crossVectors(off, up).normalize();
    off.applyAxisAngle(right, pitch).multiplyScalar(zoom);
    camera.position.copy(camBase.t).add(off); camera.lookAt(camBase.t);
    // overlays fade
    LENSES.forEach((L, i) => {
      L.alpha += ((i === cur ? 1 : 0) - L.alpha) * (1 - Math.exp(-dt * (i === cur ? 2.2 : 5.5)));
      L.group.visible = L.alpha > 0.03;
      if (L.group.visible) for (const m of L.mats) m.opacity = m.userData.base * L.alpha;
      for (const c of L.group.children) {
        if (c.userData.spin) c.rotation.y += c.userData.spin * dt;
        if (c.userData.sweep) c.rotation.y = -now * c.userData.sweep;
        if (c.userData.scan) { const s = c.userData.scan; c.position.x = s.x0 + ((now / s.period) % 1) * (s.x1 - s.x0); }
      }
    });
    moveSparks(now, dt);
    stars.rotation.y = now * 0.004;
    if (playing) { setCut(Math.min(1.001, cut + dt / 16)); if (cut >= 1) { playing = false; $play.textContent = '▶ история'; } }
    if (hoverAt && ms > hoverAt) { hoverAt = 0; hover(); }
    // labels
    const w = root.clientWidth, h = root.clientHeight;
    for (const o of live) {
      tmp.copy(o.p).project(camera);
      if (tmp.z > 1) { o.el.style.visibility = 'hidden'; continue; }
      o.el.style.visibility = 'visible';
      o.el.style.transform = `translate(${((tmp.x + 1) / 2) * w}px, ${((1 - tmp.y) / 2) * h}px) translate(-50%, -50%)`;
    }
    composer.render(dt);
    raf = requestAnimationFrame(frame);
  }
  go(0);
  raf = requestAnimationFrame(frame);

  return () => {
    dead = true;
    cancelAnimationFrame(raf);
    ro.disconnect();
    window.removeEventListener('keydown', onKey);
    composer.dispose?.();
    renderer.dispose();
    root.innerHTML = '';
  };
}
