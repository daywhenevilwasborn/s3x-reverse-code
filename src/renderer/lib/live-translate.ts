import dict from '../i18n/pl-dict.json';

/**
 * The Polish interface, laid over the Russian one at runtime. Most screens write their Russian text straight in the
 * code, so instead of rewriting every screen this layer swaps text nodes and a few attributes (placeholder, title,
 * aria-label) for their Polish version from one dictionary (renderer/i18n/pl-dict.json). Texts with numbers or names
 * inside («Задача #{0}») are matched as patterns. What the person types (inputs, text areas, editable notes) and data
 * from the base (names of leads, results of agents) are left as they are. Switching back restores every original.
 */

export type UiLanguage = 'ru' | 'pl';

const exact = new Map<string, string>();
const patterns: { re: RegExp; pl: string; order: number[] }[] = [];
const esc = (s: string) => s.replace(/[.*+?^$()|[\]\\{}]/g, '\\$&');

for (const [ru, pl] of Object.entries(dict as Record<string, string>)) {
  if (!/\{\d+\}/.test(ru)) {
    exact.set(ru, pl);
    continue;
  }
  const parts = ru.split(/(\{\d+\})/);
  // a pattern that is almost only holes would match any text: it needs some fixed Russian words of its own
  if ((ru.replace(/\{\d+\}/g, '').match(/[а-яё]/gi) ?? []).length < 3) continue;
  const re = new RegExp(`^${parts.map((p) => (/^\{\d+\}$/.test(p) ? '([\\s\\S]+?)' : esc(p))).join('')}$`);
  patterns.push({ re, pl, order: [...ru.matchAll(/\{(\d+)\}/g)].map((m) => Number(m[1])) });
  // React splits «text {value} text» into several text nodes: the fixed pieces are translated on their own too
  const ruBits = ru.split(/\{\d+\}/);
  const plBits = pl.split(/\{\d+\}/);
  if (ruBits.length === plBits.length) {
    ruBits.forEach((bit, i) => {
      const k = bit.trim();
      if (k.length >= 3 && /[а-яё]/i.test(k) && !exact.has(k)) exact.set(k, plBits[i]!.trim());
    });
  }
}

// words and phrases that live outside the screens' code (niches of the lead finder, Russian plural forms, short months)
const EXTRA: Record<string, string> = {
  Автосервисы: 'Warsztaty samochodowe', Барберы: 'Barberzy', Бухгалтеры: 'Księgowi', Ветеринары: 'Weterynarze', Галереи: 'Galerie', Груминг: 'Groomerzy',
  'Йога и пилатес': 'Joga i pilates', 'Косметологи и ногти': 'Kosmetolodzy i paznokcie', 'Кофейни и кафе': 'Kawiarnie', 'Крафт-пивоварни': 'Browary rzemieślnicze',
  Недвижимость: 'Nieruchomości', Пекарни: 'Piekarnie', Рестораны: 'Restauracje', 'Салоны красоты': 'Salony urody', Стоматологии: 'Stomatologia',
  'Тату-студии': 'Studia tatuażu', 'Физио и массаж': 'Fizjoterapia i masaż', Фотографы: 'Fotografowie', Цветочные: 'Kwiaciarnie', Юристы: 'Prawnicy',
  ждём: 'czekamy', молчат: 'milczą', 'Первый контакт': 'Pierwszy kontakt', Телефон: 'Telefon', Сайт: 'Strona', 'Страница слишком тяжёлая': 'Strona jest za ciężka',
  'Не реализовано': 'Nie zrealizowano',
};
for (const [k, v] of Object.entries(EXTRA)) if (!exact.has(k)) exact.set(k, v);

const MONTHS: Record<string, string> = { янв: 'sty', фев: 'lut', мар: 'mar', апр: 'kwi', мая: 'maj', май: 'maj', июн: 'cze', июл: 'lip', авг: 'sie', сен: 'wrz', окт: 'paź', ноя: 'lis', дек: 'gru' };
const PLURALS: [RegExp, string | ((...m: string[]) => string)][] = [
  [/^(\d+) (?:день|дня|дней)$/, '$1 dni'],
  [/^(\d+) (?:час|часа|часов)$/, '$1 godz.'],
  [/^(\d+) (?:минута|минуты|минут)$/, '$1 min'],
  [/^(\d+) (?:вариант|варианта|вариантов)$/, (_, n) => `${n} ${Number(n) === 1 ? 'wariant' : Number(n) % 10 >= 2 && Number(n) % 10 <= 4 && (Number(n) % 100 < 10 || Number(n) % 100 >= 20) ? 'warianty' : 'wariantów'}`],
  [/^(\d+) (?:лид|лида|лидов)$/, (_, n) => `${n} ${Number(n) === 1 ? 'lead' : 'leadów'}`],
  [/^> (\d+) (?:лид|лида|лидов) жд(?:ёт|ут) контакт\S*$/, '> $1 leadów czeka na kontakt'],
  [/^(\d+) жд(?:ёт|ут) «да»$/, '$1 czeka na «tak»'],
  [/^(\d+) (янв|фев|мар|апр|мая|май|июн|июл|авг|сен|окт|ноя|дек)\S*$/, (_, d, m) => `${d} ${MONTHS[m!] ?? m}`],
  [/^на кону ≈ (.+) PLN на руки$/, 'w grze ≈ $1 PLN na rękę'],
  [/^Лиды: (\d+) follow-up на сегодня — пройти «Следующий лид»$/, 'Leady: $1 follow-upów na dziś — przejdź «Następny lead»'],
];

// the most specific patterns first: «Проект #{0} «{1}»: этап → {2}» must win over «Проект #{0}»
patterns.sort((x, y) => y.re.source.length - x.re.source.length);

/** the first dictionary pattern that matches the whole text, with its values put back in */
function byPattern(t: string): string | null {
  for (const p of patterns) {
    const m = p.re.exec(t);
    if (!m) continue;
    // a value inside the text may itself be a known word («Ukryj w menu: Контент»)
    const val = (i: number): string => {
      const v = m[i] ?? '';
      const known = exact.get(v.trim()) ?? (/^\d+ \S+$/.test(v.trim()) ? toPolish(v)?.trim() : undefined);
      if (known !== undefined) return known;
      // a list inside the value («Европа, США», «почта → сайт сильный → отправлено»): each piece on its own
      for (const sep of [' → ', ', ', ' · ']) {
        if (!v.includes(sep)) continue;
        const bits = v.split(sep);
        const tr = bits.map((b) => exact.get(b.trim()) ?? b);
        if (tr.some((x, j) => x !== bits[j])) return tr.join(sep);
      }
      return v;
    };
    return p.pl.replace(/\{(\d+)\}/g, (_, n: string) => val(p.order.indexOf(Number(n)) + 1));
  }
  return null;
}

/** The Polish text for a Russian one, or null when the dictionary does not know it. */
export function toPolish(text: string): string | null {
  const t = text.trim();
  if (!t || !/[а-яё]/i.test(t)) return null;
  const hit = exact.get(t);
  let out: string | null = hit ?? null;
  // a whole-text pattern («сильных лидов: {0} · оферты молчат: {1} · …») wins over cutting the text at « · »
  if (out === null && t.includes(' · ')) out = byPattern(t);
  // «A · B · C»: every part on its own (a list of channels, a region with a count…)
  if (out === null && t.includes(' · ')) {
    const bits = t.split(' · ');
    const tr = bits.map((b) => (b ? (toPolish(b)?.trim() ?? b) : b));
    if (tr.some((x, i) => x !== bits[i])) out = tr.join(' · ');
  }
  if (out === null && t.startsWith('· ')) {
    const rest = toPolish(t.slice(2));
    if (rest) out = `· ${rest.trim()}`;
  }
  if (out === null) {
    for (const [re, to] of PLURALS) {
      if (!re.test(t)) continue;
      out = typeof to === 'string' ? t.replace(re, to) : t.replace(re, to as (...m: string[]) => string);
      break;
    }
  }
  if (out === null) out = byPattern(t);
  // «label: 57» where only the label is known
  if (out === null) {
    const m = /^(.+?)(:\s*[\d\s.,%]+)$/.exec(t);
    const lab = m ? exact.get(m[1]!.trim()) : undefined;
    if (m && lab) out = `${lab}${m[2]}`;
  }
  if (out === null) return null;
  // keep the spaces around the text as they were (inline layout depends on them)
  const lead = text.match(/^\s*/)?.[0] ?? '';
  const trail = text.match(/\s*$/)?.[0] ?? '';
  return lead + out + trail;
}

const ATTRS = ['placeholder', 'title', 'aria-label'] as const;
const SKIP = 'textarea, input, [contenteditable="true"], script, style, code, pre, [data-no-translate]';

/** original Russian of every node we changed, and what we wrote, so React updates and switching back both work */
const original = new WeakMap<Node, string>();
const written = new WeakMap<Node, string>();
const originalAttr = new WeakMap<Element, Map<string, string>>();

let lang: UiLanguage = 'ru';
let observer: MutationObserver | null = null;

function skip(node: Node): boolean {
  const el = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
  return !el || !!el.closest(SKIP);
}

function doText(node: Text): void {
  if (skip(node)) return;
  const now = node.data;
  // React changed the text since our swap: the new value is the new original
  if (written.get(node) !== now) original.set(node, now);
  const src = original.get(node) ?? now;
  const next = lang === 'pl' ? (toPolish(src) ?? src) : src;
  if (next !== now) {
    written.set(node, next);
    node.data = next;
  } else written.set(node, now);
}

function doAttrs(el: Element): void {
  if (el.closest('script, style, [data-no-translate]')) return;
  for (const a of ATTRS) {
    const v = el.getAttribute(a);
    if (v === null) continue;
    let saved = originalAttr.get(el);
    if (!saved) {
      saved = new Map();
      originalAttr.set(el, saved);
    }
    const mine = saved.get(`${a}:w`);
    if (mine !== v) saved.set(a, v);
    const src = saved.get(a) ?? v;
    const next = lang === 'pl' ? (toPolish(src) ?? src) : src;
    saved.set(`${a}:w`, next);
    if (next !== v) el.setAttribute(a, next);
  }
}

function walk(root: Node): void {
  if (root.nodeType === Node.TEXT_NODE) {
    doText(root as Text);
    return;
  }
  if (root.nodeType !== Node.ELEMENT_NODE && root.nodeType !== Node.DOCUMENT_NODE) return;
  if (root.nodeType === Node.ELEMENT_NODE) doAttrs(root as Element);
  const tw = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  for (let n = tw.nextNode(); n; n = tw.nextNode()) {
    if (n.nodeType === Node.TEXT_NODE) doText(n as Text);
    else doAttrs(n as Element);
  }
}

/** Turns the layer on (pl) or off (ru). Safe to call again with the same language. */
export function setUiLanguage(next: UiLanguage): void {
  if (next === lang && (next === 'ru' || observer)) return;
  lang = next;
  document.documentElement.lang = next;
  walk(document.body);
  if (next === 'pl' && !observer) {
    observer = new MutationObserver((records) => {
      for (const r of records) {
        if (r.type === 'characterData') doText(r.target as Text);
        else if (r.type === 'attributes') doAttrs(r.target as Element);
        else r.addedNodes.forEach((n) => walk(n));
      }
    });
    observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: [...ATTRS] });
  }
  if (next === 'ru' && observer) {
    observer.disconnect();
    observer = null;
  }
}

export const uiLanguage = (): UiLanguage => lang;
