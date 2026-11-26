/*
 * Live glass everywhere the chrome skin has a picture frame (26.11, the Eye's step 2, then Lelouch: «переделай всё на
 * живое везде»). The frames stay the pictures (border-image); the glass inside is drawn by code over the frame's own
 * glass (lib/live-controls.ts, the shared context): smoky glass in the picture's colour, smoke drifting and a soft
 * light under the cursor, one still picture at rest. Where the picture's glass is see-through (the screens' panels,
 * windows, fields, notices), it stays and code adds only the living part. What the sheets show «switched on» (a
 * chosen row, the calendar's day, the active tab, a meter's liquid, «да» under the cursor) is glowing liquid glass
 * with sparkles poured from the centre, as on the live buttons.
 *
 * The elements come and go all over the app, so they are found by selector: one observer watches the page and
 * attaches a glass to each one that appears. Where the glass sits in a frame is read from the element's own
 * border-image (slices, widths, outsets) and the window prep-glass.py measured in the picture.
 */
import GLASS from '../assets/chrome/live-glass.json';
import { liveControls, type GlassSpec, type LiveHandle, type LivePart } from './live-controls';

type Frame = keyof typeof GLASS;

/** which frame each element wears (the selectors of chrome.css) */
const FRAMES: [string, Frame][] = [
  ['.dock, .sdock', 'panel'],
  ['.dock__user, .say--me', 'mine'],
  ['.dock__eye, .say--her:not(.say--think)', 'her'],
  ['.offercard, .presence__cards .taskcard, .hintcard', 'card'],
  ['.pop--list', 'list'],
  ['.pop--cal, .pop--color', 'cal'],
  ['.pop--time', 'time'],
  ['.panel, .altar__list, .altar__body, .altar__pub, .market__key, .fo__agent, .pf-tile', 'box'],
  ['.select, .today__taskadd, .webpanel__url, .dirline__input, .jobs-tray__pill', 'field'],
  ['.modal, .palette, .more__list, .jobs-tray:not(.jobs-tray--min)', 'modal'],
  ['.notice', 'notice'],
  ['.voicehud__line', 'strip'],
  ['.offercard__yes', 'yes'],
  ['.offercard__no', 'no'],
];
/** «да» lights up under the cursor (the sheet's lit capsule) */
const LIT_ON_HOVER = new Set<Frame>(['yes']);

/** things that only glow when switched on: no frame of their own, the glass inset in them, lit by a class */
const LIT: { sel: string; on: (el: Element) => boolean; inset: number }[] = [
  { sel: '.picklist__row, .timelist__row', on: (el) => el.classList.contains('is-active'), inset: 1 },
  { sel: '.cal__day', on: (el) => el.classList.contains('is-on'), inset: 4 },
  { sel: '.tabs__glow', on: () => true, inset: 0 },
  { sel: '.meter__fill, .job__fill', on: () => true, inset: 0 },
];
/** whole live plates (chrome and lit liquid, like the live buttons) on elements no component draws itself: the lit plate
 *  that glides along Settings' sections pours its liquid anew each time it moves (26.11, Lelouch) */
const PLATES: { sel: string; part: LivePart; hover?: boolean; on?: (el: Element) => boolean }[] = [
  { sel: '.settings__glide', part: 'btn' },
  // buttons a screen draws by hand (the memory galaxy's): a plate at rest, lit glass under the cursor
  { sel: '.mgx__tools > button, .mgx__back, .mgx__open', part: 'btn-thin', hover: true },
  // the session window (Claude Лливель / Eye): its tabs, buttons and the ♠ 𓂀 button, lit when chosen / the main one
  { sel: '.sdock__tabs button, .sdock__fab', part: 'btn', on: (el) => el.classList.contains('is-on') },
  { sel: '.sdock__btn', part: 'btn', on: (el) => el.classList.contains('is-main') },
  // the voice switches: «ухо» / «поверх» full plates, the modes chips, «посмотреть на экран» a thin plate
  { sel: '.pctl__toggle', part: 'btn', on: (el) => el.classList.contains('on') },
  { sel: '.pctl__mode', part: 'chip', on: (el) => el.classList.contains('on') },
  { sel: '.pctl__look', part: 'btn-thin', hover: true },
];
const ALL = [...FRAMES.map(([s]) => s), ...LIT.map((l) => l.sel), ...PLATES.map((p) => p.sel)].join(', ');
const SMOKE: Record<Frame, number> = {
  panel: 0.09, her: 0.08, mine: 0.035, card: 0.09, list: 0.09, cal: 0.07, time: 0.07,
  box: 0.08, field: 0.06, modal: 0.08, notice: 0.06, strip: 0.07, yes: 0.07, no: 0.07,
};

function four(v: string): [number, number, number, number] {
  const n = v.split(/\s+/).map((x) => parseFloat(x)).filter((x) => Number.isFinite(x));
  const [a = 0, b = a, c = a, d = b] = n;
  return [a, b, c, d];
}

type FrameGeo = { w: number; h: number; glass: number[]; r: number };

/**
 * The glass window in css px from the element's border box, or null when the frame is not drawn (classic skin). A
 * pill frame with no top and bottom slice is stretched in height: its window is given as fractions (v).
 */
export function glassInsets(slice: string, width: string, outset: string, frame: FrameGeo): Pick<GlassSpec, 'insets' | 'radius' | 'v'> | null {
  const [st, sr, sb, sl] = four(slice.replace('fill', ''));
  const [wt, wr, wb, wl] = four(width);
  const [ot, or, ob, ol] = four(outset);
  if (!sr || !sl || !wr || !wl) return null;
  const kr = wr / sr, kl = wl / sl;
  const [x0, y0, x1, y1] = frame.glass as [number, number, number, number];
  const left = x0 * kl - ol, right = (frame.w - x1) * kr - or;
  if (!st && !sb && !wt && !wb) return { insets: [left, 0, right, 0], radius: 999, v: [y0 / frame.h, (frame.h - y1) / frame.h, ot, ob] };
  if (!st || !sb || !wt || !wb) return null;
  const kt = wt / st, kb = wb / sb;
  return {
    insets: [left, y0 * kt - ot, right, (frame.h - y1) * kb - ob],
    radius: frame.r * ((kt + kr + kb + kl) / 4),
  };
}

interface Attached {
  key: string;
  h: LiveHandle;
  lit?: (el: Element) => boolean;
  off: () => void;
}

/** Starts the glass for every matching element on the page; returns the stop. */
export function startLiveGlass(): () => void {
  const lc = liveControls();
  const on = new Map<HTMLElement, Attached>();
  let frame = 0;

  const kindOf = (el: Element): { key: string; frame?: Frame; lit?: (typeof LIT)[number]; plate?: (typeof PLATES)[number] } | null => {
    for (const [sel, f] of FRAMES) if (el.matches(sel)) return { key: f, frame: f };
    for (const l of LIT) if (el.matches(l.sel)) return { key: l.sel, lit: l };
    for (const p of PLATES) if (el.matches(p.sel)) return { key: p.sel, plate: p };
    return null;
  };

  /** the canvas is positioned in the element and lies behind its content */
  const host = (el: HTMLElement, cs: CSSStyleDeclaration): void => {
    if (cs.position === 'static') el.style.position = 'relative';
    el.style.isolation = 'isolate';
  };

  const listen = (el: HTMLElement, h: LiveHandle, litOnHover: boolean, scrolls: boolean): (() => void) => {
    const at = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      h.pointer((e.clientX - r.left) / Math.max(1, r.width), (e.clientY - r.top) / Math.max(1, r.height));
    };
    const enter = (e: PointerEvent) => {
      at(e);
      h.set(litOnHover ? { hover: 1, on: 1 } : { hover: 1 });
    };
    const leave = () => h.set(litOnHover ? { hover: 0, on: 0 } : { hover: 0 });
    const scroll = () => h.scrolled();
    el.addEventListener('pointerenter', enter);
    el.addEventListener('pointerleave', leave);
    el.addEventListener('pointermove', at);
    if (scrolls) el.addEventListener('scroll', scroll, { passive: true });
    return () => {
      el.removeEventListener('pointerenter', enter);
      el.removeEventListener('pointerleave', leave);
      el.removeEventListener('pointermove', at);
      el.removeEventListener('scroll', scroll);
    };
  };

  const attachFrame = (el: HTMLElement, f: Frame): void => {
    // a text field or text area cannot hold a canvas: it keeps its picture
    if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) return;
    const cs = getComputedStyle(el);
    if (!cs.borderImageSource || cs.borderImageSource === 'none') return;
    const g = GLASS[f];
    const geo = glassInsets(cs.borderImageSlice, cs.borderImageWidth, cs.borderImageOutset, g);
    if (!geo) return;
    host(el, cs);
    const scrolls = /auto|scroll/.test(cs.overflowY + cs.overflowX);
    const h = lc.attachGlass(el, { ...geo, stops: g.stops, smoke: SMOKE[f], scrolls, overlay: g.alpha < 0.95 });
    const unlisten = listen(el, h, LIT_ON_HOVER.has(f), scrolls);
    on.set(el, { key: f, h, off: () => (unlisten(), h.detach()) });
  };

  const attachLit = (el: HTMLElement, l: (typeof LIT)[number]): void => {
    const cs = getComputedStyle(el);
    host(el, cs);
    const i = l.inset;
    // dark glass under the light (seen only while it pours), the calendar's tone
    const h = lc.attachGlass(el, { insets: [i, i, i, i], radius: 999, stops: GLASS.cal.stops, smoke: 0, scrolls: false }, { on: l.on(el) ? 1 : 0, rest: 0 });
    on.set(el, { key: l.sel, h, lit: l.on, off: () => h.detach() });
  };

  const attachPlate = (el: HTMLElement, p: (typeof PLATES)[number]): void => {
    host(el, getComputedStyle(el));
    if (p.on) {
      const h = lc.attach(el, p.part, { hover: 0, on: p.on(el) ? 1 : 0, rest: 1 });
      const unlisten = listen(el, h, false, false);
      on.set(el, { key: p.sel, h, lit: p.on, off: () => (unlisten(), h.detach()) });
      return;
    }
    if (p.hover) {
      const h = lc.attach(el, p.part, { hover: 0, on: 0, rest: 1 });
      const unlisten = listen(el, h, true, false);
      on.set(el, { key: p.sel, h, off: () => (unlisten(), h.detach()) });
      return;
    }
    const h = lc.attach(el, p.part, { hover: 0, on: 1, rest: 1 });
    // it slides to another section (its top changes): the liquid drains a little and pours in again, a star lights
    let top = el.style.top;
    let t = 0;
    const moved = new MutationObserver(() => {
      if (el.style.top === top) return;
      top = el.style.top;
      h.set({ on: 0 });
      h.press(0.5);
      clearTimeout(t);
      t = window.setTimeout(() => h.set({ on: 1 }), 200);
    });
    moved.observe(el, { attributes: true, attributeFilter: ['style'] });
    on.set(el, { key: p.sel, h, off: () => (moved.disconnect(), clearTimeout(t), h.detach()) });
  };

  /*
   * Incremental (26.11, Lelouch: sections froze while scrolling): the first look walks the page once; after that only
   * what changed is looked at — new subtrees, elements whose class really changed, and the attached ones when
   * something was removed. The engine's own marks (is-live / is-glass) and its canvases do not count as changes: they
   * used to wake a walk over the whole page for every control that came into view.
   */
  let full = true;
  let removed = false;
  const added = new Set<Element>();
  const reclassed = new Set<HTMLElement>();
  const OWN = /\b(is-live|is-glass)\b/g;
  const own = (n: Node) => n instanceof HTMLCanvasElement && n.classList.contains('livectl');
  const consider = (el: HTMLElement): void => {
    if (on.has(el)) return;
    const k = kindOf(el);
    if (k?.frame) attachFrame(el, k.frame);
    else if (k?.lit) attachLit(el, k.lit);
    else if (k?.plate) attachPlate(el, k.plate);
  };
  const scan = (): void => {
    frame = 0;
    if (!lc.usable) return;
    if (full) {
      full = false;
      added.clear();
      reclassed.clear();
      removed = false;
      for (const el of document.querySelectorAll<HTMLElement>(ALL)) consider(el);
      return;
    }
    if (removed) {
      removed = false;
      for (const [el, a] of on) {
        if (el.isConnected) continue;
        a.off();
        on.delete(el);
      }
    }
    for (const el of reclassed) {
      const a = on.get(el);
      if (a && kindOf(el)?.key !== a.key) {
        a.off();
        on.delete(el);
      } else if (a?.lit) a.h.set({ on: a.lit(el) ? 1 : 0 });
      if (!on.has(el) && el.matches(ALL)) consider(el);
    }
    reclassed.clear();
    for (const root of added) {
      if (!root.isConnected) continue;
      if (root instanceof HTMLElement && root.matches(ALL)) consider(root);
      for (const el of root.querySelectorAll<HTMLElement>(ALL)) consider(el);
    }
    added.clear();
  };
  const later = () => {
    if (!frame) frame = requestAnimationFrame(scan);
  };
  const mo = new MutationObserver((records) => {
    let any = false;
    for (const r of records) {
      if (r.type === 'attributes') {
        const el = r.target as HTMLElement;
        const before = (r.oldValue ?? '').replace(OWN, '').replace(/\s+/g, ' ').trim();
        const now = el.className.toString().replace(OWN, '').replace(/\s+/g, ' ').trim();
        if (before === now) continue;
        reclassed.add(el);
        any = true;
      } else {
        for (const n of r.addedNodes) {
          if (n.nodeType !== 1 || own(n)) continue;
          added.add(n as Element);
          any = true;
        }
        for (const n of r.removedNodes) {
          if (n.nodeType !== 1 || own(n)) continue;
          removed = true;
          any = true;
        }
      }
    }
    if (any) later();
  });
  mo.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'], attributeOldValue: true });
  later();
  return () => {
    mo.disconnect();
    if (frame) cancelAnimationFrame(frame);
    for (const a of on.values()) a.off();
    on.clear();
  };
}
