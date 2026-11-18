/**
 * The presence: Лливель and the Eye are ONE thing each, everywhere in the app — the same orb, the same voice, the same
 * Claude Code session, whether it sits in the corner, fills the screen or stands on the stage of the Лливель tab.
 * This file holds the pure parts (what form the energy takes, where the orb goes) so they can be tested.
 */

/** What the energy is doing; each has its own form. */
export type OrbForm = 'sleep' | 'idle' | 'listening' | 'thinking' | 'speaking' | 'working' | 'attention' | 'presenting' | 'paused';

/** Where the orb lives right now. */
export type Phase = 'sleep' | 'awake' | 'working' | 'presenting';

export interface FormTarget {
  /** how the glass outline flows (see eyeOrb.frag.glsl): all zero = the round orb */
  wobble: number;
  breath: number;
  ripple: number;
  twist: number;
  lobes: number;
  star: number;
  squash: number;
  /** the nebula inside: how fast it turns, which way it is pulled, how bright the core is */
  spin: number;
  pull: number;
  glow: number;
  dim: number;
}

const F = (o: Partial<FormTarget>): FormTarget => ({ wobble: 0, breath: 0, ripple: 0, twist: 0, lobes: 0, star: 0, squash: 0, spin: 0.35, pull: 0, glow: 0.85, dim: 0, ...o });

/**
 * The shape of the glass for each state (the material stays the Eye's glass orb). Asleep it only drifts like a drop;
 * it takes a definite form while it does something.
 */
export const FORMS: Record<OrbForm, FormTarget> = {
  sleep: F({ wobble: 0.7, spin: 0.22, glow: 0.72 }),
  idle: F({ wobble: 1, breath: 0.25, spin: 0.35, glow: 0.85 }),
  listening: F({ breath: 1, wobble: 0.3, spin: 0.55, pull: 1, glow: 1 }),
  thinking: F({ twist: 1, wobble: 0.25, spin: 2.2, pull: 0.3, glow: 1.05 }),
  speaking: F({ ripple: 1, breath: 0.35, spin: 0.8, pull: -1, glow: 1.1 }),
  working: F({ lobes: 1, wobble: 0.2, spin: 1.2, pull: 0.2, glow: 0.95 }),
  attention: F({ star: 0.85, spin: 0.9, glow: 1.05 }),
  presenting: F({ squash: 1, wobble: 0.3, spin: 0.5, glow: 0.95 }),
  paused: F({ wobble: 0.2, spin: 0.08, glow: 0.7, dim: 1 }),
};

export type OfficeMood = 'idle' | 'working' | 'attention' | 'paused';
export type VoiceMode = 'idle' | 'listening' | 'thinking' | 'speaking';

/**
 * One rule for the form, used by every place the orb is drawn: the voice wins while it is this persona's voice, then a
 * pause of the office, then the report, then a task of this persona; an offer waiting for «да» makes it a star; with
 * nothing going on the energy falls asleep.
 */
export function formOf(s: { mode: VoiceMode; mine: boolean; phase: Phase; mood: OfficeMood; task: boolean }): OrbForm {
  if (s.mine && s.mode !== 'idle') return s.mode;
  if (s.mood === 'paused') return 'paused';
  if (s.phase === 'presenting') return 'presenting';
  if (s.task) return 'working';
  // the office's own work does not shape her (that is the agents, not her): only a fresh offer calls for attention
  if (s.mood === 'attention' && s.phase === 'awake') return 'attention';
  return s.phase === 'awake' ? 'idle' : 'sleep';
}

/** Eases every number of the current form toward the target (k = 0..1 share of the way per frame). */
export function easeForm(cur: FormTarget, target: FormTarget, k: number): FormTarget {
  const out = { ...cur };
  for (const key of Object.keys(target) as (keyof FormTarget)[]) out[key] = cur[key] + (target[key] - cur[key]) * k;
  return out;
}

/** The speed of every number of the form while it flows (the spring's own state). */
export type FormVelocity = Record<keyof FormTarget, number>;

export const stillForm = (): FormVelocity => Object.fromEntries(Object.keys(FORMS.idle).map((k) => [k, 0])) as FormVelocity;

/**
 * A critically damped spring toward the target form: the change starts gently, never overshoots and settles softly
 * (the plain exponential ease jumped into full speed on the first frame of every new state). `omega` sets the pace:
 * ≈ 4 settles in about a second. Stable for any dt, because the spring is solved exactly, not stepped.
 */
export function springForm(cur: FormTarget, vel: FormVelocity, target: FormTarget, dt: number, omega = 4): { form: FormTarget; vel: FormVelocity } {
  const form = { ...cur };
  const v = { ...vel };
  const e = Math.exp(-omega * dt);
  for (const key of Object.keys(target) as (keyof FormTarget)[]) {
    const x0 = cur[key] - target[key];
    const v0 = vel[key] ?? 0;
    const c = v0 + omega * x0;
    form[key] = target[key] + (x0 + c * dt) * e;
    v[key] = (v0 - omega * c * dt) * e;
  }
  return { form, vel: v };
}

/**
 * A new form is taken only after it has held for `hold` seconds, so a flicker of the state (listening → thinking →
 * listening within a moment) does not shake the glass. Returns the form to flow toward now.
 */
export function settledForm(st: { shown: OrbForm; next: OrbForm; since: number }, want: OrbForm, now: number, hold = 0.15): OrbForm {
  if (want === st.shown) {
    st.next = want;
    return st.shown;
  }
  if (want !== st.next) {
    st.next = want;
    st.since = now;
  }
  if (now - st.since >= hold) st.shown = want;
  return st.shown;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Where the orb goes: its home is the stage of the Лливель tab when that tab is open (so it is the same orb there),
 * else the corner. Awake away from that tab it grows in its corner (18.11: in the middle it covered tables and text);
 * presenting it steps back to the small corner so the report has the screen.
 */
export function placeOf(phase: Phase, view: { w: number; h: number }, anchor: Rect | null): Rect {
  const corner = { x: view.w - 96, y: view.h - 180, w: 76, h: 76 };
  if (phase === 'awake' && !anchor) {
    const s = Math.round(Math.min(view.w, view.h) * 0.2);
    return { x: view.w - s - 28, y: view.h - s - 120, w: s, h: s };
  }
  if (phase === 'presenting') return corner;
  return anchor ?? corner;
}

/** «Лливель, …», «Эй, Глаз», «Ливель» (the start of a word is often clipped) — the name opens the phrase. */
// how the recogniser writes the names: «Лливель», «Ливель», «Ливэль», «Левель», a clipped «ивель»; «Глаз», «Глаза»
export const NAME_RE = /^\s*(?:эй|слушай|hey|ну)?[\s,]*(л{0,2}[иеэь]?в[еэиа]л[ьяи]?|ли+вел[ьи]?|глаз[ау]?|око)(?=[\s,.:!?—-]|$)/i;

/** Is this phrase meant for her / the Eye? Returns the phrase to act on, or null when it was not addressed. */
export function addressedPhrase(text: string): { text: string; bare: boolean } | null {
  const m = NAME_RE.exec(text);
  if (!m) return null;
  const rest = text.slice(m[0].length).replace(/^[\s,.:!?—-]+/, '').trim();
  const name = /глаз|око/i.test(m[1]!) ? 'Глаз' : 'Лливель';
  return { text: rest ? `${name}, ${rest}` : name, bare: !rest };
}

/**
 * «[[показать: Лиды]]» in what the session says: REVERSE opens that section so Lelouch sees what is being done.
 * A few tokens instead of screenshots. The marks are taken out before the words are said or written.
 */
export function showMarks(text: string): { clean: string; targets: string[]; links: string[] } {
  const targets: string[] = [];
  const links: string[] = [];
  const clean = text
    // «[[открыть: https://…]]» or «[[сайт: …]]»: a page for the browser inside REVERSE
    .replace(/\[\[\s*(?:открыть|открой|сайт|ссылка|браузер)\s*:\s*(https?:\/\/[^\]\s]+)\s*\]\]/gi, (_m, u: string) => {
      links.push(u.trim());
      return '';
    })
    .replace(/\[\[\s*(?:показать|покажи|открыть|открой)\s*:\s*([^\]]{1,40})\]\]/gi, (_m, t: string) => {
      targets.push(t.trim());
      return '';
    })
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
  return { clean, targets, links };
}

/** Is this a question worth a hint card (a «?» at the end, or the usual question words in Russian, Polish, English)? */
export function isQuestion(text: string): boolean {
  const t = text.trim().toLowerCase();
  if (t.length < 6) return false;
  if (/\?\s*$/.test(t)) return true;
  return /^(что|как|почему|зачем|где|когда|какой|какая|какие|сколько|чем|в чем|объясни|расскажи|co|jak|dlaczego|gdzie|kiedy|ile|czym|jaki|jaka|czy|what|how|why|where|when|which|who|explain|is|are|can|do|does)\b/.test(t);
}
