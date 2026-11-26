/*
 * Live controls (chrome skin, Settings → «Кнопки, чипы, переключатели» → «Живые»): buttons, chips and toggles drawn
 * the way the live menu plates are (lib/live-plate.ts, approved by Lelouch on 26.11): the chrome is the sheet's own
 * metal (live-<part>.png, cut by scripts/chrome-skin/live/prep-parts.py), its thorns stretch out under the cursor, a
 * glint follows the cursor along the metal; the glass inside is code — a smoky tablet that clears under the cursor,
 * and, switched on, a full body of glowing liquid glass with sparkles that pours in from the centre. A press lights a
 * star in the glass (the sheet's pressed button). A toggle's knob (the sheet's two knobs) slides and drags the light
 * along behind it.
 *
 * One WebGL context for the whole app, on an OffscreenCanvas that is never in the page: in the transparent window a
 * WebGL canvas made or dropped on the fly flashed white (see live-plate.ts). Each control shows its picture in a
 * canvas of its own that the shared one hands its picture to (an ImageBitmap, no copy); it is drawn only while
 * something changes, and lit glass keeps moving (at LIT_FPS) only while the control is on screen.
 */
import btnUrl from '../assets/chrome/live-btn.png';
import btnWarpUrl from '../assets/chrome/live-btn-warp.png';
import thinUrl from '../assets/chrome/live-btn-thin.png';
import thinWarpUrl from '../assets/chrome/live-btn-thin-warp.png';
import chipUrl from '../assets/chrome/live-chip.png';
import chipWarpUrl from '../assets/chrome/live-chip-warp.png';
import toggleUrl from '../assets/chrome/live-toggle.png';
import toggleWarpUrl from '../assets/chrome/live-toggle-warp.png';
import knobsUrl from '../assets/chrome/live-knobs.png';
import micUrl from '../assets/chrome/live-mic.png';
import micWarpUrl from '../assets/chrome/live-mic-warp.png';
import stopUrl from '../assets/chrome/live-stop.png';
import stopWarpUrl from '../assets/chrome/live-stop-warp.png';
import playUrl from '../assets/chrome/live-play.png';
import playWarpUrl from '../assets/chrome/live-play-warp.png';
import personaUrl from '../assets/chrome/live-persona.png';
import personaWarpUrl from '../assets/chrome/live-persona-warp.png';
import personaKnobsUrl from '../assets/chrome/live-persona-knobs.png';
import PARTS from '../assets/chrome/live-parts.json';
import SCENE from '../assets/chrome/live-scene.json';
import { plateLayout, type PartMeta, type PlateLayout } from './live-geometry';
import { isScrolling } from './scrolling';

/** the Office stage buttons (live/prep-scene.py, 26.11) are parts too: the microphone, stop, «запустить», the switch */
export type LivePart = 'btn' | 'btn-thin' | 'chip' | 'toggle' | 'mic' | 'stop' | 'play' | 'persona';

const URLS: Record<LivePart, [string, string]> = {
  btn: [btnUrl, btnWarpUrl],
  'btn-thin': [thinUrl, thinWarpUrl],
  chip: [chipUrl, chipWarpUrl],
  toggle: [toggleUrl, toggleWarpUrl],
  mic: [micUrl, micWarpUrl],
  stop: [stopUrl, stopWarpUrl],
  play: [playUrl, playWarpUrl],
  persona: [personaUrl, personaWarpUrl],
};
const META: Record<LivePart, PartMeta> = { ...PARTS, ...SCENE };

/**
 * How each part's glass looks (Lelouch's picks from the scene sheets): its lit colour (a multiplier of the white
 * liquid glass, 1 1 1 = white), how dark its glass is at rest, how far it clears under the cursor. The microphone
 * listening is blue glass with rings of light, stop is red glass while something runs, «запустить» pours white liquid
 * glass from the centre, the switch flows from Лливель's violet into the Eye's cold white.
 */
type Look = { tint: readonly [number, number, number]; tone: number; clear: number };
const WHITE = [1, 1, 1] as const;
const LOOK: Record<LivePart, Look> = {
  btn: { tint: WHITE, tone: 1, clear: 0.4 },
  'btn-thin': { tint: WHITE, tone: 1, clear: 0.4 },
  chip: { tint: WHITE, tone: 1, clear: 0.4 },
  toggle: { tint: WHITE, tone: 1, clear: 1 },
  mic: { tint: [0.5, 0.78, 1.35], tone: 0.62, clear: 0.8 },
  stop: { tint: [1.45, 0.4, 0.42], tone: 0.62, clear: 0.6 },
  play: { tint: WHITE, tone: 0.62, clear: 0.7 },
  persona: { tint: [0.92, 0.6, 1.45], tone: 0.7, clear: 0.5 },
};
/** the Eye's end of the switch */
const EYE_TINT = [0.88, 0.93, 1.1] as const;
type SceneMeta = PartMeta & { knob?: { radius: number; from: number; to: number; y: number } };

const VS = `#version 300 es
  in vec2 p; out vec2 uv;
  void main() { uv = p * 0.5 + 0.5; uv.y = 1.0 - uv.y; gl_Position = vec4(p, 0.0, 1.0); }`;

const FS = `#version 300 es
  precision highp float;
  in vec2 uv; out vec4 o;
  uniform sampler2D chromeTex, warpTex, knobTex;
  uniform vec2 sheet;          // the part's texture size (W, H)
  uniform float mid;           // where the part is cut to stretch: the middle of its body
  uniform float stretch;       // sheet px added in the middle (negative: taken out)
  uniform vec4 glassBox;       // x0 y0 x1 y1 on the sheet
  uniform float time, hover, fill, grow, sweep, pxs;   // pxs: sheet px per screen px
  uniform vec2 light;
  uniform float presence;     // the whole plate fades in and out
  uniform float drain;        // 1 while the glass drains away
  uniform float burst, burstX; // a press: a star lights in the glass at burstX (sheet px), burst fades it
  uniform float mode;          // 0: the light pours from the centre; 1: a toggle, the knob drags the light along
  uniform float knob;          // the toggle's knob, 0 left .. 1 right
  uniform float knobScale;     // sprite units (bubble radius = 1) per glass radius
  uniform float clear;         // how far the glass clears under the cursor (a label on it must stay readable)
  uniform vec3 tint;           // the lit glass's colour (1 1 1: white)
  uniform float tone;          // the glass at rest, 1 the buttons' grey, lower darker (the stage buttons)
  uniform float rings;         // the microphone listening: rings of light run out from the centre
  uniform vec2 knobRange;      // where the knob rides, sheet px (0 .. 1 of knob)
  uniform float knobR;         // the knob's radius, sheet px
  uniform float knobOver;      // 1: the knob lies over the chrome (the switch's knob is taller than its glass)
  uniform float knobLinear;    // 1: the two knob pictures cross-fade with the knob's place (Лливель .. the Eye)

  float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float noise(vec2 p) {
    vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
  }
  float sparkLayer(vec2 P, float cs, float density, float size, float soft, float seed, float rays_) {
    vec2 cell = floor(P / cs), f = P / cs - cell - 0.5;
    float h = hash(cell + seed);
    if (h > density) return 0.0;
    vec2 c = (vec2(hash(cell + 3.1 + seed), hash(cell + 7.7 + seed)) - 0.5) * 0.7;
    vec2 d = (f - c) * cs;
    float tw = 0.35 + 0.65 * pow(0.5 + 0.5 * sin(time * (1.0 + 2.6 * h) + h * 60.0), 3.0);
    float core = exp(-dot(d, d) / (0.7 * size + soft));
    vec2 a = abs(d);
    float rays = exp(-a.x * 2.6 / (1.0 + soft)) * exp(-a.y * 0.3 / size) + exp(-a.y * 2.6 / (1.0 + soft)) * exp(-a.x * 0.3 / size);
    return (core + 0.6 * rays * rays_) * tw / (1.0 + soft * 0.6);
  }
  float sparkles(vec2 P) {
    float acc = 0.0;
    acc += 0.45 * sparkLayer(P + vec2(time * 1.2, sin(time * 0.4) * 2.0), 8.0, 0.22, 0.35, 1.6, 31.0, 0.0);
    acc += 0.8 * sparkLayer(P + vec2(time * 2.2, sin(time * 0.6 + 1.0) * 2.5), 12.0, 0.26, 0.5, 0.3, 11.0, 0.5);
    acc += sparkLayer(P + vec2(time * 3.4, sin(time * 0.5 + 2.0) * 3.0), 28.0, 0.3, 1.0, 0.0, 0.0, 1.0);
    return acc;
  }

  void main() {
    vec2 P = uv * vec2(sheet.x + stretch, sheet.y);           // position in the stretched part, sheet px
    float sx = stretch >= 0.0
      ? (P.x < mid ? P.x : (P.x > mid + stretch ? P.x - stretch : mid))
      : (P.x < mid + stretch * 0.5 ? P.x : P.x - stretch);
    vec2 S = vec2(sx, P.y);

    // ---- the glass pill (code) ----
    float gx0 = glassBox.x, gy0 = glassBox.y, gx1 = glassBox.z + stretch, gy1 = glassBox.w;
    float gr = (gy1 - gy0) * 0.5, gcy = gy0 + gr;
    float cx = clamp(P.x, gx0 + gr, gx1 - gr);
    float sd = length(vec2(P.x - cx, P.y - gcy)) - gr;
    float cov = clamp(0.5 - sd / pxs, 0.0, 1.0);
    float depth = clamp(-sd / gr, 0.0, 1.0);
    vec2 toEdge = normalize(vec2(P.x - cx, P.y - gcy) + 1e-4);
    float tilt = 1.0 - sqrt(max(0.0, 1.0 - pow(1.0 - depth, 2.0)));
    vec3 n = normalize(vec3(toEdge * tilt * 0.9, 1.0));
    float y = (P.y - gy0) / (gy1 - gy0);
    vec3 g = mix(vec3(0.30, 0.31, 0.35), vec3(0.37, 0.38, 0.415), smoothstep(0.1, 0.85, y));
    g *= 1.0 - 0.45 * smoothstep(0.35, 0.0, y) * smoothstep(0.25, 0.0, depth);
    g += vec3(0.75, 0.78, 0.85) * pow(max(0.0, n.y), 2.0) * smoothstep(0.55, 0.9, y) * 0.55;
    g += vec3(0.9, 0.92, 1.0) * 0.09 * exp(-pow((y - 0.16) / 0.06, 2.0)) * smoothstep(0.05, 0.3, depth);
    g += vec3(0.45, 0.4, 0.55) * 0.18 * pow(max(0.0, abs(n.x)), 2.0);
    g *= tone;
    float lx = gx0 + (gx1 - gx0) * light.x;
    vec3 gh = g * (1.0 + 0.55 * clear) + (0.08 + 0.10 * exp(-pow((P.x - lx) / (gr * 1.6), 2.0))) * clear;
    g = mix(g, gh, hover);

    // ---- lit liquid glass ----
    vec2 C = vec2((gx0 + gx1) * 0.5, gcy);
    vec2 E = (P - C) / vec2((gx1 - gx0) * 0.5, gr);
    float e = length(E * vec2(1.0, 0.82));
    float ang = atan(E.y, E.x);
    float wob = 0.035 * sin(ang * 5.0 + time * 2.3) + 0.03 * (noise(vec2(ang * 3.0, time * 1.4)) - 0.5);
    float front = fill * 1.32 + wob * smoothstep(0.05, 0.45, fill) * (1.0 - smoothstep(0.9, 1.0, fill));
    float inside = smoothstep(front + 0.06, front - 0.06, e);
    float meniscus = exp(-pow((e - front) / 0.05, 2.0)) * smoothstep(0.02, 0.08, fill) * (1.0 - smoothstep(0.92, 1.0, fill));
    // a toggle: the light fills the track behind the knob, its front rides with the knob
    float kx = mix(knobRange.x, knobRange.y, knob);
    if (mode > 0.5) {
      float lead = gr * (0.15 + 0.1 * sin(P.y * 0.08 + time * 2.0));
      inside = smoothstep(kx + lead, kx - gr * 0.6, P.x) * smoothstep(0.0, 0.35, fill);
      meniscus = 0.0;
    }
    float dist = max(0.0, -sd);
    vec3 lit = vec3(0.30, 0.31, 0.345);
    lit += vec3(0.24, 0.245, 0.26) * exp(-pow(E.x / 0.7, 2.0)) * exp(-pow(E.y / 0.62, 2.0));
    float cur = noise(P * 0.012 + vec2(time * 0.22, -time * 0.09)) * 0.6 + noise(P * 0.03 - vec2(time * 0.31, 0.0)) * 0.4;
    lit += vec3(0.07, 0.075, 0.085) * smoothstep(0.45, 0.85, cur);
    lit += (hash(floor(P / pxs)) - 0.5) * 0.03;
    float walls = 0.72 * exp(-pow(dist / (gr * 0.1), 2.0)) + 0.36 * exp(-dist / (gr * 0.22));
    walls *= 1.0 + 0.35 * smoothstep(0.3, 1.0, E.y) + 0.15 * smoothstep(-0.3, -1.0, E.y);
    lit += vec3(0.92, 0.95, 1.0) * walls;
    lit -= 0.06 * exp(-pow((dist - gr * 0.3) / (gr * 0.08), 2.0));
    float streak = exp(-pow((y - 0.2) / 0.035, 2.0)) * smoothstep(0.92, 0.55, abs(E.x));
    lit += vec3(0.95, 0.97, 1.0) * 0.28 * streak;
    lit += vec3(0.95, 0.97, 1.0) * 0.1 * exp(-pow((y - 0.82) / 0.05, 2.0)) * smoothstep(0.9, 0.5, abs(E.x));
    lit *= tint;
    lit += vec3(1.0) * sparkles(P / pxs * 0.5);
    vec3 glassCol = mix(g, lit, inside) + vec3(0.92, 0.95, 1.0) * meniscus * mix(0.75, 0.12, drain);

    // ---- the toggle's knob: the sheet's dark bubble, turning into the lit pearl on the right ----
    float glowAdd = 0.0;
    vec4 kTop = vec4(0.0);
    if (mode > 0.5) {
      vec2 q = (P - vec2(kx, gcy)) / knobR * knobScale;         // sprite space, bubble radius = knobScale
      vec2 su = q * 0.5 + 0.5;
      if (all(greaterThanEqual(su, vec2(0.0))) && all(lessThanEqual(su, vec2(1.0)))) {
        vec4 kOff = texture(knobTex, vec2(su.x * 0.5, su.y));
        vec4 kOn = texture(knobTex, vec2(0.5 + su.x * 0.5, su.y));
        float lit_ = knobLinear > 0.5 ? knob : smoothstep(0.45, 0.95, knob) * smoothstep(0.0, 0.5, fill);
        vec4 k = mix(kOff, kOn, lit_);
        float inBubble = smoothstep(1.02, 0.97, length(q) / knobScale);
        if (knobOver > 0.5) kTop = vec4(k.rgb, k.a * inBubble);
        else glassCol = mix(glassCol, k.rgb, k.a * inBubble);
        glowAdd = k.a * (1.0 - inBubble) * lit_;
      }
      // the switch's knob glows in its glass's colour, a halo round its rim
      float kd = length(P - vec2(kx, gcy)) / knobR;
      glowAdd += knobOver * 0.45 * exp(-pow((kd - 1.0) / 0.22, 2.0)) * step(1.0, kd);
    }

    // ---- the microphone listening: rings of light run out from the centre, past the rim ----
    float ring = 0.0;
    if (rings > 0.001) {
      float rd = length(P - C) / gr;
      float band = fract(rd * 0.85 - time * 0.5);
      ring = exp(-pow((band - 0.5) / 0.07, 2.0)) * smoothstep(2.35, 1.2, rd) * smoothstep(0.25, 0.6, rd) * rings;
    }

    // ---- a press: a four-pointed star lights in the glass ----
    vec2 bd = (P - vec2(burstX, gcy)) / gr;
    vec2 ba = abs(bd);
    float star = exp(-ba.x * 9.0) * exp(-ba.y * 0.9) + exp(-ba.y * 9.0) * exp(-ba.x * 0.55) + 1.4 * exp(-dot(bd, bd) * 6.0);
    star *= burst;

    // ---- the chrome (the sheet's metal), thorns stretched outward by the warp field ----
    vec2 w = (texture(warpTex, (S + 0.5) / sheet).xy * 255.0 - 128.0);
    vec2 src = S - w * (1.0 - 1.0 / grow);
    vec4 ch = textureGrad(chromeTex, src / sheet, dFdx(P / sheet), dFdy(P / sheet));
    float lum = dot(ch.rgb, vec3(0.333));
    float gl = exp(-pow((P.x - lx) / 40.0, 2.0)) * (0.15 + 0.55 * hover);
    float fl = exp(-pow((P.x - mix(-80.0, sheet.x + stretch + 80.0, 1.0 - sweep)) / 55.0, 2.0)) * step(0.001, sweep);
    ch.rgb += vec3(1.0, 1.0, 1.02) * pow(lum, 1.6) * (gl + 0.9 * fl + 0.6 * star);

    vec3 col = ch.rgb * ch.a + glassCol * cov * (1.0 - ch.a);
    float a = ch.a + cov * (1.0 - ch.a);
    col = mix(col, kTop.rgb, kTop.a);
    a = max(a, kTop.a);
    vec3 ringCol = min(vec3(1.0), vec3(0.75) * tint);
    col += ringCol * ring * (1.0 - 0.6 * a);
    a = clamp(a + ring * 0.8 * (1.0 - a), 0.0, 1.0);
    // the star's light and the pearl's glow fall over glass and metal alike
    float add = clamp(star * (cov + 0.35 * ch.a) + glowAdd * 0.6, 0.0, 1.0);
    col += vec3(0.97, 0.98, 1.0) * add * (1.0 - 0.5 * a);
    a = clamp(a + add * (1.0 - a), 0.0, 1.0);
    o = vec4(col, a) * presence;
  }`;


/*
 * The smoky glass inside the conversation panels and the pickers (lib/live-glass.ts): drawn over the glass of their
 * picture frames, in the window prep-glass.py measured, with the picture's own colour down its height. Smoke drifts in
 * it and a soft light follows the cursor only while the cursor is on it; at rest it is one still picture.
 */
const GLASS_FS = `#version 300 es
  precision highp float;
  in vec2 uv; out vec4 o;
  uniform vec2 size;           // the canvas, css px
  uniform float rad, dpx, time, hover, presence, smoke;
  uniform float overlay;       // 1: the picture's glass is see-through and stays; code adds only the living part
  uniform float fill, ltime;   // switched on: glowing liquid glass pours from the centre, its sparkles on ltime
  uniform vec2 light;          // the cursor, 0..1 of the glass
  uniform vec3 stops[6];       // the picture's glass colour from top to bottom
  float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float noise(vec2 p) {
    vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
  }
  float fbm(vec2 p) { float a = 0.5, s = 0.0; for (int i = 0; i < 4; i++) { s += a * noise(p); p = p * 2.03 + 7.1; a *= 0.5; } return s; }
  float spark(vec2 P, float cs, float density, float seed) {
    vec2 cell = floor(P / cs), f = P / cs - cell - 0.5;
    float h = hash(cell + seed);
    if (h > density) return 0.0;
    vec2 d = (f - (vec2(hash(cell + 3.1 + seed), hash(cell + 7.7 + seed)) - 0.5) * 0.7) * cs;
    float tw = 0.35 + 0.65 * pow(0.5 + 0.5 * sin(ltime * (1.0 + 2.6 * h) + h * 60.0), 3.0);
    vec2 a = abs(d);
    return (exp(-dot(d, d) / 0.6) + 0.5 * (exp(-a.x * 2.6) * exp(-a.y * 0.4) + exp(-a.y * 2.6) * exp(-a.x * 0.4))) * tw;
  }
  void main() {
    vec2 P = uv * size;
    vec2 c = size * 0.5;
    vec2 q = abs(P - c) - (c - rad);
    float sd = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - rad;
    float cov = clamp(0.5 - sd / dpx, 0.0, 1.0);
    float y = clamp(P.y / size.y, 0.0, 1.0) * 5.0;
    int i = int(min(4.0, floor(y)));
    vec3 col = mix(stops[i], stops[i + 1], smoothstep(0.0, 1.0, y - float(i)));
    vec3 base = col;
    float lum = dot(col, vec3(0.333));
    // smoke: slow clouds, lighter and darker than the glass, drifting while the cursor is on it
    vec2 sp = P / 140.0 + vec2(time * 0.05, time * 0.021);
    float sm = fbm(sp + 1.7 * vec2(fbm(sp * 0.6 + time * 0.03), fbm(sp * 0.6 - 3.0)));
    col += (sm - 0.5) * smoke * (0.25 + lum);
    // depth: the glass darkens towards the lip, a thin dome light just under its top edge
    float inner = max(0.0, -sd);
    col *= 1.0 - 0.16 * exp(-inner / 9.0);
    col += vec3(0.85, 0.88, 0.95) * 0.05 * exp(-pow((P.y - 5.0) / 4.0, 2.0)) * smoothstep(rad * 0.6, rad * 1.2, min(P.x, size.x - P.x));
    // the cursor's light
    vec2 d = (P - light * size) / max(60.0, min(size.x, size.y) * 0.55);
    col += vec3(0.88, 0.91, 1.0) * 0.075 * hover * exp(-dot(d, d));
    col += (hash(floor(P / dpx)) - 0.5) * 0.012;
    // switched on (a chosen row, the calendar's day, the active tab, a meter): glowing liquid glass with sparkles
    float litIn = 0.0;
    if (fill > 0.001) {
      vec2 E = (P - c) / c;
      litIn = smoothstep(fill * 1.5 + 0.06, fill * 1.5 - 0.06, length(E));
      vec3 lit = vec3(0.6, 0.62, 0.68) + vec3(0.3, 0.3, 0.32) * exp(-dot(E * vec2(0.8, 1.2), E * vec2(0.8, 1.2)));
      lit += vec3(0.95, 0.97, 1.0) * 0.55 * exp(-inner / max(2.0, min(size.x, size.y) * 0.1));
      lit += vec3(0.95, 0.97, 1.0) * 0.18 * exp(-pow((P.y / size.y - 0.22) / 0.08, 2.0));
      vec2 sp2 = P / dpx * 0.5 + vec2(ltime * 3.0, 0.0);
      lit += vec3(1.0) * (0.5 * spark(sp2, 10.0, 0.25, 11.0) + spark(sp2 * 0.7, 22.0, 0.3, 3.0));
      col = mix(col, lit, litIn);
    }
    if (overlay > 0.5 && litIn < 0.999) {
      // the picture's glass shows: only how this glass differs from it, as white light or a shadow
      float dl = dot(col - base, vec3(0.333)) * 1.6 * (1.0 - litIn);
      vec4 add = dl > 0.0 ? vec4(vec3(dl), dl) : vec4(0.0, 0.0, 0.0, -dl);
      vec4 full = vec4(clamp(col, 0.0, 1.0), 1.0);
      o = mix(add, full, litIn) * cov * presence;
      return;
    }
    o = vec4(clamp(col, 0.0, 1.0) * cov, cov) * presence;
  }`;

type GlassUniform = 'size' | 'rad' | 'dpx' | 'time' | 'hover' | 'presence' | 'smoke' | 'light' | 'stops' | 'overlay' | 'fill' | 'ltime';
const GLASS_UNIFORMS: GlassUniform[] = ['size', 'rad', 'dpx', 'time', 'hover', 'presence', 'smoke', 'light', 'stops', 'overlay', 'fill', 'ltime'];

/** a glass window in an element (lib/live-glass.ts): its insets from the border box, css px, and its look */
export interface GlassSpec {
  /** left, top, right, bottom */
  insets: [number, number, number, number];
  radius: number;
  /** six colours down the glass, 0..1 */
  stops: number[][];
  /** how strong the smoke is (dark glass more, the light bubble less) */
  smoke: number;
  /** the element scrolls its content: the glass stays put */
  scrolls: boolean;
  /** the picture's glass is see-through: code adds only smoke, light and the lit liquid */
  overlay?: boolean;
  /** a pill frame stretched in height (no top / bottom slice): the glass's top and bottom as fractions of the
   *  picture laid over the element plus its outsets — f0, f1, outset top, outset bottom */
  v?: [number, number, number, number];
}

type UniformName =
  | 'chromeTex' | 'warpTex' | 'knobTex' | 'sheet' | 'mid' | 'stretch' | 'glassBox' | 'time' | 'hover' | 'fill' | 'grow' | 'sweep' | 'pxs'
  | 'light' | 'presence' | 'drain' | 'burst' | 'burstX' | 'mode' | 'knob' | 'knobScale' | 'clear'
  | 'tint' | 'tone' | 'rings' | 'knobRange' | 'knobR' | 'knobOver' | 'knobLinear';
const UNIFORMS: UniformName[] = [
  'chromeTex', 'warpTex', 'knobTex', 'sheet', 'mid', 'stretch', 'glassBox', 'time', 'hover', 'fill', 'grow', 'sweep', 'pxs',
  'light', 'presence', 'drain', 'burst', 'burstX', 'mode', 'knob', 'knobScale', 'clear',
  'tint', 'tone', 'rings', 'knobRange', 'knobR', 'knobOver', 'knobLinear',
];

/** what a control asks of its plate */
export interface LiveTarget {
  /** the cursor rests on it */
  hover: number;
  /** switched on: lit glass (an active chip, a checked toggle, a primary button under the cursor) */
  on: number;
  /** how much of the plate shows at rest: 1 a button, 0.45 a ghost button, 0 a chip (it appears on hover) */
  rest: number;
}

export interface LiveHandle {
  set(t: Partial<LiveTarget>): void;
  /** the cursor along the control, 0 left .. 1 right */
  pointer(x01: number, y01?: number): void;
  /** pressed at x (0..1 along the control) */
  press(x01: number): void;
  /** the element scrolled: a glass keeps its place */
  scrolled(): void;
  detach(): void;
}

interface Item {
  el: HTMLElement;
  part: LivePart;
  mode: 'body' | 'whole';
  target: LiveTarget;
  hover: number;
  fill: number;
  grow: number;
  sweep: number;
  presence: number;
  light: number;
  lightTarget: number;
  burst: number;
  burstX: number;
  knob: number;
  layout: PlateLayout | null;
  canvas: HTMLCanvasElement | null;
  ctx: ImageBitmapRenderingContext | null;
  /** when the lit glass was last drawn while nothing else moved (its sparkles need no more than LIT_FPS) */
  litAt: number;
  visible: boolean;
  /** the border box (css px) and the border's width, as the resize observer last reported them */
  w: number;
  h: number;
  bl: number;
  bt: number;
  /** something changed since the last picture */
  dirty: boolean;
  /** the picture's own size in device px (its canvas is a little bigger: see place) */
  pw: number;
  ph: number;
  /** a glass window (live-glass.ts) instead of a chrome part */
  glass: GlassSpec | null;
  /** the glass's own clock: it runs only while the cursor is on it, so the smoke does not jump when it comes back */
  gt: number;
  lightY: number;
  /** the canvas holds a picture (cleared once the plate has faded out) */
  shown: boolean;
}

interface PartTex {
  chrome: WebGLTexture;
  warp: WebGLTexture;
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((res, rej) => {
    const i = new Image();
    i.onload = () => res(i);
    i.onerror = rej;
    i.src = src;
  });
}

const EPS = 0.002;
/** lit glass standing still only twinkles: that is drawn this many times a second, not at the screen's 120 */
const LIT_FPS = 30;
/** new pictures drawn in one frame at most: a screen with a thousand buttons fills in over a few frames, not at once */
// (24 made scrolling into a long list stutter: each one is a GPU draw handed over in the same frame, 26.11)
const NEW_PER_FRAME = 8;
/** past this many canvases, the ones of controls off screen are given back (their picture returns when they do) */
const MAX_CANVASES = 160;

class LiveControls {
  private readonly off = new OffscreenCanvas(256, 96);
  private gl: WebGL2RenderingContext | null = null;
  private u: Record<UniformName, WebGLUniformLocation | null> | null = null;
  private tex: Map<LivePart, PartTex> | null = null;
  private knobs: WebGLTexture | null = null;
  private personaKnobs: WebGLTexture | null = null;
  private prog: WebGLProgram | null = null;
  private glassProg: WebGLProgram | null = null;
  private gu: Record<GlassUniform, WebGLUniformLocation | null> | null = null;
  private failed = false;
  private readonly items = new Set<Item>();
  /** the sparkles' clock: it stops while the glass rests (a scroll, the background) and goes on from there, no jump */
  private clock = 0;
  private last = 0;
  private frame = 0;
  /*
   * Sizes come from the resize observer, never from reading the page while drawing: reading a size after a canvas was
   * added makes the browser lay the whole screen out again, and with a thousand buttons that was half a minute of a
   * frozen app (26.11, «Рынок»). The observer reports right after layout, when the borders are cheap to read too.
   */
  private readonly ro = new ResizeObserver((entries) => {
    for (const e of entries) {
      const it = this.byEl.get(e.target as HTMLElement);
      if (!it) continue;
      const b = e.borderBoxSize[0];
      it.w = b ? b.inlineSize : it.el.offsetWidth;
      it.h = b ? b.blockSize : it.el.offsetHeight;
      it.bl = it.el.clientLeft;
      it.bt = it.el.clientTop;
      it.layout = null;
      it.dirty = true;
    }
    this.wake();
  });
  /** only controls on screen are drawn; the others keep their picture until they come into view */
  private readonly io = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        const it = this.byEl.get(e.target as HTMLElement);
        if (!it) continue;
        it.visible = e.isIntersecting;
        // a control that comes back into view still holds its picture: it is drawn again only if it has none (26.11:
        // redrawing every control that scrolled back in made the long lists stutter)
        if (it.visible && !it.shown) it.dirty = true;
      }
      this.wake();
    },
    { rootMargin: '120px' },
  );
  private canvases = 0;
  private readonly byEl = new Map<HTMLElement, Item>();
  /*
   * React writes a control's whole class list when its state changes (the microphone gets «mic--on», a row
   * «is-active»): that wiped «is-live» / «is-glass», and the old pictures came back over the live drawing (26.11,
   * Lelouch: pressing the microphone showed the old lit photo). The mark is put back before the page is painted.
   */
  private readonly marks = new MutationObserver((records) => {
    for (const r of records) {
      const it = this.byEl.get(r.target as HTMLElement);
      if (!it) continue;
      // React set the element's text and threw its canvas out with the old children («ухо» → «ухо ●», 26.11):
      // a new canvas is made on the next frame
      if (it.canvas && !it.canvas.isConnected) {
        it.canvas = null;
        it.ctx = null;
        this.canvases--;
        it.shown = false;
        it.dirty = true;
        this.wake();
        continue;
      }
      if (!it.shown) continue;
      const cls = it.glass ? 'is-glass' : 'is-live';
      if (!it.el.classList.contains(cls)) it.el.classList.add(cls);
    }
  });

  constructor(private readonly opts: { instant: () => boolean }) {
    // back from the background: lit glass moves again
    window.addEventListener('focus', () => this.wake());
    void Promise.all([
      Promise.all((Object.keys(URLS) as LivePart[]).map((p) => Promise.all(URLS[p].map(loadImage)).then((imgs) => [p, imgs] as const))),
      loadImage(knobsUrl),
      loadImage(personaKnobsUrl),
    ])
      .then(([parts, knobs, personaKnobs]) => this.initGL(parts, knobs, personaKnobs))
      .catch(() => {
        this.failed = true;
      });
  }

  /** false when WebGL is not there: the controls keep their pictures */
  get usable(): boolean {
    return !this.failed;
  }

  /** a glass window drawn over an element's picture frame (lib/live-glass.ts) */
  attachGlass(el: HTMLElement, spec: GlassSpec, target: { on?: number; rest?: number } = {}): LiveHandle {
    return this.attach(el, 'btn', { hover: 0, on: target.on ?? 0, rest: target.rest ?? 1 }, spec);
  }

  attach(el: HTMLElement, part: LivePart, target: LiveTarget, glass: GlassSpec | null = null): LiveHandle {
    const it: Item = {
      el,
      part,
      mode: part === 'toggle' || part === 'persona' ? 'whole' : 'body',
      target: { ...target },
      hover: 0,
      fill: target.on,
      grow: 1,
      sweep: 0,
      presence: target.rest,
      light: 0.5,
      lightTarget: 0.5,
      burst: 0,
      burstX: 0.5,
      knob: target.on,
      layout: null,
      canvas: null,
      ctx: null,
      litAt: 0,
      visible: false,
      w: 0,
      h: 0,
      bl: 0,
      bt: 0,
      dirty: true,
      shown: false,
      pw: 1,
      ph: 1,
      glass,
      gt: 0,
      lightY: 0.5,
    };
    this.items.add(it);
    this.byEl.set(el, it);
    this.ro.observe(el);
    this.marks.observe(el, { attributes: true, attributeFilter: ['class'], childList: true });
    this.io.observe(el);
    this.wake();
    return {
      set: (t) => {
        const wasOn = it.target.on;
        Object.assign(it.target, t);
        if (it.target.on && !wasOn) it.sweep = 1;
        it.dirty = true;
        this.wake();
      },
      pointer: (x01, y01) => {
        it.lightTarget = Math.min(1, Math.max(0, x01));
        if (y01 !== undefined) it.lightY = Math.min(1, Math.max(0, y01));
        if (it.glass) it.dirty = true;
        this.wake();
      },
      scrolled: () => this.shift(it),
      press: (x01) => {
        it.burst = 1;
        it.burstX = Math.min(1, Math.max(0, x01));
        it.sweep = Math.max(it.sweep, 0.6);
        this.wake();
      },
      detach: () => {
        this.items.delete(it);
        this.byEl.delete(el);
        this.ro.unobserve(el);
        this.io.unobserve(el);
        this.release(it);
      },
    };
  }

  private wake(): void {
    if (!this.frame && this.gl) {
      this.last = 0;
      this.frame = requestAnimationFrame(this.loop);
    }
  }

  private initGL(parts: (readonly [LivePart, HTMLImageElement[]])[], knobs: HTMLImageElement, personaKnobs: HTMLImageElement): void {
    const gl = this.off.getContext('webgl2', { premultipliedAlpha: true, alpha: true, antialias: false });
    if (!gl) {
      this.failed = true;
      return;
    }
    const sh = (type: number, src: string): WebGLShader => {
      const o = gl.createShader(type);
      if (!o) throw new Error('shader');
      gl.shaderSource(o, src);
      gl.compileShader(o);
      if (!gl.getShaderParameter(o, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(o) ?? 'shader');
      return o;
    };
    const pr = gl.createProgram();
    if (!pr) return;
    gl.attachShader(pr, sh(gl.VERTEX_SHADER, VS));
    gl.attachShader(pr, sh(gl.FRAGMENT_SHADER, FS));
    gl.bindAttribLocation(pr, 0, 'p');
    gl.linkProgram(pr);
    if (!gl.getProgramParameter(pr, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(pr) ?? 'link');
    // the glass windows' program shares the quad
    const gp = gl.createProgram();
    if (!gp) return;
    gl.attachShader(gp, sh(gl.VERTEX_SHADER, VS));
    gl.attachShader(gp, sh(gl.FRAGMENT_SHADER, GLASS_FS));
    gl.bindAttribLocation(gp, 0, 'p');
    gl.linkProgram(gp);
    if (!gl.getProgramParameter(gp, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(gp) ?? 'link');
    this.glassProg = gp;
    this.gu = Object.fromEntries(GLASS_UNIFORMS.map((n) => [n, gl.getUniformLocation(gp, n)])) as Record<GlassUniform, WebGLUniformLocation | null>;
    this.prog = pr;
    gl.useProgram(pr);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(pr, 'p');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    const tex = (img: HTMLImageElement, mip: boolean): WebGLTexture => {
      const t = gl.createTexture();
      if (!t) throw new Error('texture');
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      if (mip) {
        gl.generateMipmap(gl.TEXTURE_2D);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      } else {
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      }
      return t;
    };
    const map = new Map<LivePart, PartTex>();
    for (const [p, [chrome, warp]] of parts) map.set(p, { chrome: tex(chrome!, true), warp: tex(warp!, false) });
    this.knobs = tex(knobs, true);
    this.personaKnobs = tex(personaKnobs, true);
    this.tex = map;
    const u = Object.fromEntries(UNIFORMS.map((n) => [n, gl.getUniformLocation(pr, n)])) as Record<UniformName, WebGLUniformLocation | null>;
    gl.uniform1i(u.chromeTex, 0);
    gl.uniform1i(u.warpTex, 1);
    gl.uniform1i(u.knobTex, 2);
    gl.disable(gl.BLEND);
    gl.enable(gl.SCISSOR_TEST);
    this.u = u;
    this.gl = gl;
    for (const it of this.items) it.dirty = true;
    this.wake();
  }

  /** the plate's box round the element's border box, kept until the element resizes */
  private layoutOf(it: Item): PlateLayout | null {
    if (it.layout) return it.layout;
    if (it.w <= 0 || it.h <= 0) return null;
    if (it.glass) {
      let [l, t, r, b] = it.glass.insets;
      const v = it.glass.v;
      if (v) {
        const full = it.h + v[2] + v[3];
        t = v[0] * full - v[2];
        b = v[1] * full - v[3];
      }
      const width = it.w - l - r, height = it.h - t - b;
      if (width <= 4 || height <= 4) return null;
      it.layout = { k: 1, kx: 1, stretch: 0, left: l, top: t, width, height };
    } else it.layout = plateLayout(META[it.part], it.w, it.h, it.mode);
    if (it.canvas) this.place(it);
    return it.layout;
  }

  /** the control goes back to its picture and its canvas is dropped (a 2D canvas: no flash) */
  private release(it: Item): void {
    if (it.canvas) {
      it.canvas.remove();
      this.canvases--;
    }
    it.canvas = null;
    it.ctx = null;
    it.shown = false;
    it.dirty = true;
    it.el.classList.remove(it.glass ? 'is-glass' : 'is-live');
  }

  /** a glass in a scrolling element is moved back by the scroll, so it stays over the frame's glass */
  private shift(it: Item): void {
    if (it.canvas && it.glass?.scrolls) it.canvas.style.transform = `translate(${it.el.scrollLeft}px, ${it.el.scrollTop}px)`;
  }

  /** the control's own canvas, made the first time it has something to show and kept while the control lives */
  private canvasOf(it: Item): ImageBitmapRenderingContext | null {
    if (!it.canvas) {
      const c = document.createElement('canvas');
      c.className = 'livectl';
      c.setAttribute('aria-hidden', 'true');
      it.el.prepend(c);
      it.canvas = c;
      it.ctx = c.getContext('bitmaprenderer');
      this.canvases++;
      this.place(it);
    }
    return it.ctx;
  }

  /** the canvas over the element's border box (it is positioned against the padding box, inside the border) */
  private place(it: Item): void {
    const c = it.canvas, l = it.layout;
    if (!c || !l) return;
    const bl = it.bl, bt = it.bt;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    /*
     * The canvas is sized in steps (128 × 64 device px) and the picture drawn into its top-left corner, the rest left
     * clear: the one shared canvas then changes its size only now and then. Resizing it for every control (each a
     * different width) reallocated its GPU buffer per picture — most of the drawing time while a list scrolled (26.11).
     */
    const W = Math.max(1, Math.round(l.width * dpr)), H = Math.max(1, Math.round(l.height * dpr));
    const BW = Math.ceil(W / 128) * 128, BH = Math.ceil(H / 64) * 64;
    it.pw = W;
    it.ph = H;
    c.style.left = `${l.left - bl}px`;
    c.style.top = `${l.top - bt}px`;
    c.style.width = `${(BW / W) * l.width}px`;
    c.style.height = `${(BH / H) * l.height}px`;
    if (c.width !== BW || c.height !== BH) {
      c.width = BW;
      c.height = BH;
    }
    this.shift(it);
    it.dirty = true;
  }

  private readonly loop = (now: number): void => {
    this.frame = 0;
    const gl = this.gl, u = this.u, tex = this.tex;
    if (!gl || !u || !tex || !this.knobs) return;
    const dt = this.last ? Math.min(0.05, (now - this.last) / 1000) : 0;
    this.last = now;
    const instant = this.opts.instant();
    // in the background (another window has the focus) lit glass stands still: only real changes are drawn
    const scrolling = isScrolling();
    const resting = document.documentElement.dataset.focus === 'off' || scrolling;
    const ease = (a: number, b: number, rate: number) => (instant ? b : a + (b - a) * (1 - Math.exp(-dt * rate)));
    if (!resting) this.clock += dt;
    const time = instant ? 0 : this.clock;
    let busy = false;
    let fresh = 0;
    // too many canvases: give back those of controls off screen
    if (this.canvases > MAX_CANVASES) for (const it of this.items) if (!it.visible && it.canvas && it.target.on === 0 && it.target.hover === 0) this.release(it);
    for (const it of this.items) {
      const tg = it.target;
      const want = Math.max(tg.rest, tg.hover, tg.on);
      const growTo = 1 + 0.16 * tg.hover + 0.07 * tg.on;
      // still on the way somewhere (everything eases, so "there" means within a hair of it)
      const moving =
        Math.abs(it.hover - tg.hover) > EPS ||
        Math.abs(it.fill - tg.on) > EPS ||
        Math.abs(it.knob - tg.on) > EPS ||
        Math.abs(it.grow - growTo) > EPS ||
        Math.abs(it.presence - want) > EPS ||
        Math.abs(it.light - it.lightTarget) > EPS ||
        it.sweep > 0 ||
        it.burst > 0;
      it.hover = ease(it.hover, tg.hover, 10);
      it.fill = instant ? tg.on : Math.min(1, Math.max(0, it.fill + Math.sign(tg.on - it.fill) * (dt / 0.6)));
      it.knob = ease(it.knob, tg.on, 9);
      it.grow = ease(it.grow, growTo, 8);
      it.sweep = instant ? 0 : Math.max(0, it.sweep - dt / 0.9);
      it.burst = instant ? 0 : Math.max(0, it.burst - dt / 0.55);
      it.presence = ease(it.presence, want, want > it.presence ? 12 : 7);
      it.light = ease(it.light, it.lightTarget, 10);
      // lit glass keeps moving (sparkles, light currents) while it is on screen; the switch's glass is always lit; a
      // glass window's smoke drifts only while the cursor is on it
      const lit = (it.glass ? it.hover > 0.001 || it.fill > 0.001 : it.fill > 0.001 || it.part === 'persona') && !instant && !resting;
      if (it.glass && !instant) it.gt += dt * it.hover;
      if (moving || lit) busy = true;
      // held still only for the scroll: keep the loop alive so the light moves again when it ends
      else if (!instant && isScrolling() && (it.fill > 0.001 || it.part === 'persona')) busy = true;
      if (!it.visible) continue;
      // while a list scrolls nothing is drawn (26.11, «Оферты»): the controls passing under the still cursor each
      // started a hover animation, and each control coming into view made a canvas, a layout and a GPU draw in the
      // middle of the scroll. Meanwhile a new one shows its chrome picture, an old one keeps its live picture; they
      // catch up a moment after the scroll stops.
      if (scrolling) {
        if (moving || it.dirty || !it.shown) busy = true;
        continue;
      }
      if (!moving && !lit && !it.dirty) continue;
      if (!moving && !it.dirty && now - it.litAt < 1000 / LIT_FPS) continue;
      it.litAt = now;
      // a control drawn for the first time waits its turn when many come at once (it shows its picture meanwhile)
      if (!it.shown && it.presence >= 0.004) {
        if (fresh >= NEW_PER_FRAME) {
          busy = true;
          continue;
        }
        fresh++;
      }
      it.dirty = false;
      if (it.presence < 0.004) {
        if (it.shown && it.ctx) it.ctx.transferFromImageBitmap(null);
        it.shown = false;
        continue;
      }
      const l = this.layoutOf(it);
      if (!l) continue;
      const ctx = this.canvasOf(it);
      const c = it.canvas;
      if (!ctx || !c) continue;
      this.frameTo(gl, c.width, c.height, it.pw, it.ph);
      if (it.glass) this.drawGlass(gl, it, l, it.pw, time);
      else this.draw(gl, u, tex.get(it.part)!, it, l, it.pw, time);
      // handed over, not copied: copying the shared picture into the control's own canvas made the CPU wait for the
      // GPU each time, a second for a hundred buttons on «Оферты» (26.11)
      ctx.transferFromImageBitmap(this.off.transferToImageBitmap());
      if (!it.shown) it.el.classList.add(it.glass ? 'is-glass' : 'is-live');
      it.shown = true;
    }
    if (busy) this.frame = requestAnimationFrame(this.loop);
  };

  /** a glass window: the same shared context, its own program */
  /** the shared canvas at the control canvas's (stepped) size, cleared, the picture's viewport in its top-left corner */
  private frameTo(gl: WebGL2RenderingContext, bw: number, bh: number, pw: number, ph: number): void {
    if (this.off.width !== bw) this.off.width = bw;
    if (this.off.height !== bh) this.off.height = bh;
    gl.scissor(0, 0, bw, bh);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.viewport(0, bh - ph, pw, ph);
    gl.scissor(0, bh - ph, pw, ph);
  }

  private drawGlass(gl: WebGL2RenderingContext, it: Item, l: PlateLayout, pw: number, time: number): void {
    const g = it.glass, gu = this.gu;
    if (!g || !gu || !this.glassProg) return;
    gl.useProgram(this.glassProg);
    gl.uniform2f(gu.size, l.width, l.height);
    gl.uniform1f(gu.rad, Math.min(g.radius, l.width / 2, l.height / 2));
    gl.uniform1f(gu.dpx, l.width / Math.max(1, pw));
    gl.uniform1f(gu.time, it.gt);
    gl.uniform1f(gu.hover, it.hover);
    gl.uniform1f(gu.presence, it.presence);
    gl.uniform1f(gu.smoke, g.smoke);
    gl.uniform2f(gu.light, it.light, it.lightY);
    gl.uniform3fv(gu.stops, new Float32Array(g.stops.flat()));
    gl.uniform1f(gu.overlay, g.overlay ? 1 : 0);
    const f = it.fill;
    gl.uniform1f(gu.fill, f * f * (3 - 2 * f));
    gl.uniform1f(gu.ltime, time);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  private draw(gl: WebGL2RenderingContext, u: Record<UniformName, WebGLUniformLocation | null>, t: PartTex, it: Item, l: PlateLayout, pw: number, time: number): void {
    // the shared canvas was framed by frameTo: the picture lies in its top-left corner
    const m = META[it.part];
    gl.useProgram(this.prog);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, t.chrome);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, t.warp);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, it.part === 'persona' ? this.personaKnobs : this.knobs);
    const sheetW = m.W + l.stretch;
    const [gx0, gy0, gx1, gy1] = m.glass as [number, number, number, number];
    gl.uniform2f(u.sheet, m.W, m.H);
    gl.uniform1f(u.mid, (m.body[0]! + m.body[2]!) / 2);
    gl.uniform1f(u.stretch, l.stretch);
    gl.uniform4f(u.glassBox, gx0, gy0, gx1, gy1);
    gl.uniform1f(u.time, time);
    gl.uniform1f(u.pxs, sheetW / Math.max(1, pw));
    gl.uniform1f(u.hover, it.hover);
    // the switch's glass is lit at both ends, only its colour changes; the microphone's glass is always blue and stop's
    // always red, as on the sheet (26.11, Lelouch), their state only makes them burn brighter (and rings the microphone)
    const always = it.part === 'persona' || it.part === 'mic' || it.part === 'stop';
    const f = always ? 1 : it.fill;
    const st = it.fill * it.fill * (3 - 2 * it.fill);
    gl.uniform1f(u.fill, f * f * (3 - 2 * f));
    gl.uniform1f(u.grow, it.grow);
    gl.uniform1f(u.sweep, it.sweep);
    gl.uniform2f(u.light, it.light, 0.5);
    gl.uniform1f(u.presence, it.presence);
    gl.uniform1f(u.drain, it.target.on ? 0 : 1);
    const b = it.burst;
    gl.uniform1f(u.burst, b > 0 ? Math.sin(Math.min(1, (1 - b) * 3.2) * Math.PI * 0.5) * b * 1.3 : 0);
    gl.uniform1f(u.burstX, gx0 + (gx1 + l.stretch - gx0) * it.burstX);
    gl.uniform1f(u.mode, it.part === 'toggle' || it.part === 'persona' ? 1 : 0);
    gl.uniform1f(u.knob, it.knob);
    const k = PARTS.knobs;
    gl.uniform1f(u.knobScale, k.radius / (k.size / 2));
    // a label sits on a button's or a chip's glass: it clears only a little; a toggle has no label on it
    const look = LOOK[it.part];
    gl.uniform1f(u.clear, look.clear);
    const kn = (m as SceneMeta).knob;
    const glow = it.part === 'mic' || it.part === 'stop' ? 0.36 + 0.74 * st : 1;
    const tn = it.part === 'persona' ? look.tint.map((v, i) => v + (EYE_TINT[i]! - v) * it.knob) : look.tint.map((v) => v * glow);
    gl.uniform3f(u.tint, tn[0]!, tn[1]!, tn[2]!);
    gl.uniform1f(u.tone, look.tone);
    gl.uniform1f(u.rings, it.part === 'mic' ? st : 0);
    const gr = (gy1 - gy0) / 2;
    if (kn) gl.uniform2f(u.knobRange, kn.from, kn.to);
    else gl.uniform2f(u.knobRange, gx0 + gr, gx1 + l.stretch - gr);
    gl.uniform1f(u.knobR, kn ? kn.radius : gr);
    gl.uniform1f(u.knobOver, kn ? 1 : 0);
    gl.uniform1f(u.knobLinear, kn ? 1 : 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }
}

let shared: LiveControls | null = null;
let reducedMotion = () => false;

/** Reduced motion (Settings) makes every change instant and stills the sparkles. */
export function setLiveControlsMotion(reduced: () => boolean): void {
  reducedMotion = reduced;
}

/** the app's one live control renderer, made on first use */
export function liveControls(): LiveControls {
  return (shared ??= new LiveControls({ instant: () => reducedMotion() || matchMedia('(prefers-reduced-motion: reduce)').matches }));
}
