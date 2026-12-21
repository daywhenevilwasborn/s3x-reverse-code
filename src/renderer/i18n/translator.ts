import type { UiLanguage } from '@shared/domain';

/**
 * The words behind the Polish and the English interface. Screens and modules write their Russian text straight in the
 * code; a translator is built from one dictionary (pl-dict.json, en-dict.json: Russian text → translation) and answers
 * with the text in its language, or null when it does not know it. Texts with numbers or names inside («Задача #{0}»)
 * are matched as patterns, and a value that is itself a known text is translated too. No DOM and no state here: the
 * screens use it through lib/live-translate.ts, the tray and the notifications through i18n/language.ts.
 */

export type TranslatedLanguage = Exclude<UiLanguage, 'ru'>;
export type Translate = (text: string) => string | null;

interface Pattern {
  /** the fixed pieces around the values, first and last included (possibly empty) */
  lits: string[];
  /** which value of the Russian text each hole of the translation takes */
  order: number[];
  out: string;
  weight: number;
  /** too few words of its own («{0} ч», «{0} из {1}»): only numbers may stand in it */
  numbers: boolean;
  /** a few words after a value («{0} мин {1}»): the value cannot be Russian text, or it would swallow half a sentence */
  open: boolean;
}

type Plural = [RegExp, string | ((...m: string[]) => string)];
const RU = /[а-яё]/i;
const HOLE = /\{\d+\}/;
const NUMBER = /^[\d\s.,:%+−×≈~/-]*$/;
const MAX_CACHE = 4000;

/** Of two translations the one with less Russian left in it; the first one when they are equal. */
function clearer(a: string | null, b: string | null): string | null {
  if (a === null || b === null) return a ?? b;
  const left = (s: string) => (s.match(/[а-яё]/gi) ?? []).length;
  return left(b) < left(a) ? b : a;
}

const manyPl = (n: number): boolean => n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20);
const en = (one: string, many: string) => (_: string, n: string) => `${n} ${Number(n) === 1 ? one : many}`;

const MONTHS: Record<TranslatedLanguage, Record<string, string>> = {
  pl: { янв: 'sty', фев: 'lut', мар: 'mar', апр: 'kwi', мая: 'maj', май: 'maj', июн: 'cze', июл: 'lip', авг: 'sie', сен: 'wrz', окт: 'paź', ноя: 'lis', дек: 'gru' },
  en: { янв: 'Jan', фев: 'Feb', мар: 'Mar', апр: 'Apr', мая: 'May', май: 'May', июн: 'Jun', июл: 'Jul', авг: 'Aug', сен: 'Sep', окт: 'Oct', ноя: 'Nov', дек: 'Dec' },
};
const DAY_MONTH = /^(\d+) (янв|фев|мар|апр|мая|май|июн|июл|авг|сен|окт|ноя|дек)\S*$/;
const LEADS_WAIT = /^> (\d+) (?:лид|лида|лидов) жд(?:ёт|ут) контакт\S*$/;
const WAIT_YES = /^(\d+) жд(?:ёт|ут) «да»$/;
const AT_STAKE = /^на кону ≈ (.+) PLN на руки$/;
const FOLLOWUPS = /^Лиды: (\d+) follow-up на сегодня — пройти «Следующий лид»$/;

/** counted words: their ending depends on the number, so a dictionary line is not enough */
const PLURALS: Record<TranslatedLanguage, Plural[]> = {
  pl: [
    [/^(\d+) (?:день|дня|дней)$/, '$1 dni'],
    [/^(\d+) (?:час|часа|часов)$/, '$1 godz.'],
    [/^(\d+) (?:минута|минуты|минут)$/, '$1 min'],
    [/^(\d+) (?:вариант|варианта|вариантов)$/, (_, n) => `${n} ${Number(n) === 1 ? 'wariant' : manyPl(Number(n)) ? 'warianty' : 'wariantów'}`],
    [/^(\d+) (?:лид|лида|лидов)$/, (_, n) => `${n} ${Number(n) === 1 ? 'lead' : 'leadów'}`],
    [LEADS_WAIT, '> $1 leadów czeka na kontakt'],
    [WAIT_YES, '$1 czeka na «tak»'],
    [DAY_MONTH, (_, d, m) => `${d} ${MONTHS.pl[m!] ?? m}`],
    [AT_STAKE, 'w grze ≈ $1 PLN na rękę'],
    [FOLLOWUPS, 'Leady: $1 follow-upów na dziś — przejdź «Następny lead»'],
  ],
  en: [
    [/^(\d+) (?:день|дня|дней)$/, en('day', 'days')],
    [/^(\d+) (?:час|часа|часов)$/, '$1 h'],
    [/^(\d+) (?:минута|минуты|минут)$/, '$1 min'],
    [/^(\d+) (?:вариант|варианта|вариантов)$/, en('variant', 'variants')],
    [/^(\d+) (?:лид|лида|лидов)$/, en('lead', 'leads')],
    [LEADS_WAIT, (_, n) => `> ${n} ${Number(n) === 1 ? 'lead' : 'leads'} to contact`],
    [WAIT_YES, '$1 waiting for a yes'],
    [DAY_MONTH, (_, d, m) => `${d} ${MONTHS.en[m!] ?? m}`],
    [AT_STAKE, 'at stake ≈ $1 PLN net'],
    [FOLLOWUPS, (_, n) => `Leads: ${n} ${Number(n) === 1 ? 'follow-up' : 'follow-ups'} today: go through “Next lead”`],
  ],
};

/** «{0}{1} из {2}» with the same run of holes in the translation → one hole for the run (two values that touch cannot be told apart) */
function joinTouching(ru: string, out: string): [string, string] {
  for (const run of ru.match(/(?:\{\d+\}){2,}/g) ?? []) {
    if (!out.includes(run)) continue;
    const first = /\{\d+\}/.exec(run)![0];
    ru = ru.replace(run, first);
    out = out.replace(run, first);
  }
  return [ru, out];
}

function toPattern(key: string, value: string): Pattern | null {
  const [ru, out] = joinTouching(key, value);
  const lits = ru.split(/\{\d+\}/);
  const words = (lits.join('').match(/[а-яё]/gi) ?? []).length;
  if (words === 0) return null;
  return { lits, order: [...ru.matchAll(/\{(\d+)\}/g)].map((m) => Number(m[1])), out, weight: lits.join('').length, numbers: words < 3, open: words < 5 && lits[0] === '' };
}

/** The values of a text that fits the pattern: the fixed pieces are found one after another, the last one at the very end. */
function values(p: Pattern, t: string): string[] | null {
  const last = p.lits.length - 1;
  const head = p.lits[0]!;
  const tail = p.lits[last]!;
  if (!t.startsWith(head) || !t.endsWith(tail)) return null;
  const end = t.length - tail.length;
  const got: string[] = [];
  let pos = head.length;
  for (let i = 1; i < last; i++) {
    const lit = p.lits[i]!;
    const at = lit === '' ? pos + 1 : t.indexOf(lit, pos);
    if (at === -1 || at + lit.length > end) return null;
    got.push(t.slice(pos, at));
    pos = at + lit.length;
  }
  if (pos > end) return null;
  got.push(t.slice(pos, end));
  if (p.open && RU.test(got[0]!)) return null;
  return p.numbers && !got.every((v) => v !== '' && NUMBER.test(v)) ? null : got;
}

/** A translator for one language, built from its dictionary. */
export function makeTranslator(lang: TranslatedLanguage, dict: Record<string, string>): Translate {
  const exact = new Map<string, string>();
  /** the same texts in capitals: some screens write their headings with toUpperCase() */
  const capitals = new Map<string, string>();
  const patterns: Pattern[] = [];
  const bits: [string, string][] = [];
  for (const [ru, out] of Object.entries(dict)) {
    if (!HOLE.test(ru)) {
      exact.set(ru, out);
      continue;
    }
    const p = toPattern(ru, out);
    if (!p) continue;
    patterns.push(p);
    // React splits «text {value} text» into several text nodes: the fixed pieces are translated on their own too
    const ruBits = ru.split(/\{\d+\}/);
    const outBits = out.split(/\{\d+\}/);
    if (ruBits.length === outBits.length) ruBits.forEach((b, i) => b.trim().length >= 3 && RU.test(b) && bits.push([b.trim(), outBits[i]!.trim()]));
  }
  for (const [k, v] of bits) if (v && !exact.has(k)) exact.set(k, v);
  for (const [k, v] of exact) capitals.set(k.toUpperCase(), v.toUpperCase());
  // the most specific patterns first: «Проект #{0} «{1}»: этап → {2}» must win over «Проект #{0}»
  patterns.sort((x, y) => y.weight - x.weight);

  const byPattern = (t: string, depth: number): string | null => {
    for (const p of patterns) {
      const got = values(p, t);
      if (!got) continue;
      return p.out.replace(/\{(\d+)\}/g, (_, n: string) => {
        const v = got[p.order.indexOf(Number(n))] ?? '';
        return depth < 3 ? (inner(v, depth + 1) ?? v) : v;
      });
    }
    return null;
  };

  /** «A · B», «почта → сайт сильный», «Европа, США»: every known piece on its own (or nothing at all, when `whole`) */
  const byPieces = (t: string, sep: string, depth: number, whole = false): string | null => {
    if (!t.includes(sep)) return null;
    const pieces = t.split(sep);
    const done = pieces.map((b) => (b ? (inner(b, depth + 1) ?? b) : b));
    if (whole && done.some((x, i) => x === pieces[i] && RU.test(x))) return null;
    return done.some((x, i) => x !== pieces[i]) ? done.join(sep) : null;
  };

  /** «Охотник: мало задач, чтобы судить»: a name and its state, cut where both sides are known */
  const byPair = (t: string, depth: number): string | null => {
    for (let at = t.indexOf(': '); at > 0; at = t.indexOf(': ', at + 2)) {
      const name = t.slice(0, at);
      const state = t.slice(at + 2);
      const a = inner(name, depth + 1) ?? (RU.test(name) ? null : name);
      const b = a === null ? null : (inner(state, depth + 1) ?? (RU.test(state) ? null : state));
      if (b !== null) return `${a}: ${b}`;
    }
    return null;
  };

  const plain = (t: string, depth: number): string | null => {
    const hit = exact.get(t) ?? (t.length > 1 ? capitals.get(t) : undefined);
    if (hit !== undefined) return hit;
    // a whole-text pattern («сильных лидов: {0} · оферты молчат: {1} · …») wins over cutting the text at « · »
    if (t.includes(' · ')) {
      const whole = byPattern(t, depth);
      const best = whole !== null && !RU.test(whole) ? whole : clearer(whole, byPieces(t, ' · ', depth));
      if (best !== null) return best;
    }
    for (const [re, to] of PLURALS[lang]) {
      if (re.test(t)) return typeof to === 'string' ? t.replace(re, to) : t.replace(re, to as (...m: string[]) => string);
    }
    // «5 задач»: the counted word is in the dictionary in the form the number asked for
    const counted = /^([+−-]?\d[\d\s.,]*) (\D.*)$/.exec(t);
    const word = counted ? exact.get(counted[2]!) : undefined;
    if (counted && word) {
      // Russian says «21 задача» with the singular, English does not
      const odd = lang === 'en' && counted[1]!.endsWith('1') && counted[1] !== '1' && /^[a-z]+[^sy]$/i.test(word);
      return `${counted[1]} ${word}${odd ? 's' : ''}`;
    }
    const found = byPattern(t, depth);
    if (found !== null && !RU.test(found)) return found;
    // «label: 57», «label:», «· label», «label →»: the label alone is known
    const label = /^([·>+−✓✕⚠]\s*)?(.+?)(\s*[:·→↗…,.]+\s*[\d\s.,%]*)?$/.exec(t);
    const known = label && (label[1] || label[3]) ? exact.get(label[2]!) : undefined;
    if (found === null && label && known) return `${label[1] ?? ''}${known}${label[3] ?? ''}`;
    if (depth === 0 && t.length >= 160) return found;
    // these two only whole: half a sentence in another language is worse than none
    return clearer(found, byPieces(t, '; ', depth, true) ?? byPair(t, depth) ?? byPieces(t, ' → ', depth) ?? byPieces(t, ', ', depth));
  };

  /** the text around its own spaces (inline layout depends on them) */
  const inner = (text: string, depth: number): string | null => {
    const t = text.trim();
    if (!t || depth > 4 || !RU.test(t)) return null;
    const out = plain(t, depth);
    return out === null ? null : text.slice(0, text.indexOf(t)) + out + text.slice(text.indexOf(t) + t.length);
  };

  const cache = new Map<string, string | null>();
  return (text) => {
    if (!RU.test(text)) return null;
    const had = cache.get(text);
    if (had !== undefined) return had;
    const out = inner(text, 0);
    if (cache.size >= MAX_CACHE) cache.clear();
    cache.set(text, out);
    return out;
  };
}
