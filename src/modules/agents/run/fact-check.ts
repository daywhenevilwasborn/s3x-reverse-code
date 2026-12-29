/**
 * Checks the numbers of a research report against the pages it cites, by code: a number with [n] after it must be on
 * page n, and a price «per month» must not be «per year» on the page. It does not judge the model's conclusions, only
 * that the figures it quotes are really where it says they are. Everything it finds is a hint for a human, not a verdict.
 */

export interface SourcePage {
  n: number;
  url: string;
  text: string;
}

export interface FactIssue {
  n: number;
  kind: 'missing' | 'period' | 'unknown';
  number: string;
  claim: string;
  detail: string;
}

type Period = 'hour' | 'day' | 'week' | 'month' | 'year';

const PERIODS: [Period, RegExp][] = [
  ['hour', /(?:в|за)\s+час|почасов|\/\s*ч(?:ас)?(?![а-яё])|per\s+hour|an\s+hour|hourly|\/\s*h(?:r|our)?\b|za\s+godzin|na\s+godzin|\/\s*godz|godzinow/i],
  ['day', /(?:в|за)\s+день|ежедневн|в\s+сутки|per\s+day|a\s+day|daily|\/\s*day\b|dziennie|na\s+dzień|za\s+dzień/i],
  ['week', /(?:в|за)\s+недел|еженедельн|per\s+week|a\s+week|weekly|\/\s*w(?:ee)?k\b|tygodniowo|na\s+tydzień|w\s+tygodniu/i],
  ['month', /(?:в|за)\s+месяц|ежемесячн|\/\s*мес|per\s+month|a\s+month|monthly|\/\s*mo(?:nth)?\b|miesięczn|na\s+miesiąc|w\s+miesiącu|\/\s*mies|mies\./i],
  ['year', /(?:в|за)\s+год(?![а-яё])|ежегодн|годов[а-я]*|\/\s*год|per\s+(?:year|annum)|a\s+year|annual|yearly|\/\s*y(?:ea)?r\b|rocznie|roczn[a-ząęółśżźćń]*|na\s+rok|w\s+roku|\/\s*rok/i],
];

/** «1 500», «2,400», «1.200.000», «2,4», «68»: thousand groups with one separator, then an optional decimal part. «2025, 68» stays two numbers. */
const NUMBER = /\d{1,3}(?:[ \u00a0\u202f.,']\d{3})+(?:[.,]\d+)?|\d+(?:[.,]\d+)?/g;
const NUMBER_AT = new RegExp(`^(?:${NUMBER.source})`);
const CITE = /\[(\d{1,3})(?:\s*[,;]\s*(\d{1,3}))*\]/g;

/** The digits of a number, without spaces and separators: «1 200», «1,200» and «1.200» are all «1200». */
const digits = (raw: string): string => raw.replace(/[^\d]/g, '').replace(/^0+(?=\d)/, '');

/** «1,5» / «1.5» as a value (decimal comma or point), so «1,5 тыс» can be compared with «1500». */
function value(raw: string): number | null {
  const s = raw.replace(/[\s  ']/g, '');
  const m = /^(\d+)(?:[.,](\d{1,2}))?$/.exec(s);
  if (!m) return null;
  return Number(`${m[1]}.${m[2] ?? '0'}`);
}

/** The period that follows a number most closely («240 zł rocznie. Wsparcie 99 zł miesięcznie»: 240 is yearly). */
function periodAfter(text: string): Period | null {
  let best: { p: Period; at: number } | null = null;
  for (const [p, re] of PERIODS) {
    const m = re.exec(text);
    if (m && (!best || m.index < best.at)) best = { p, at: m.index };
  }
  return best?.p ?? null;
}

/** Every number of a page as keys it may be quoted by: plain digits, and ×1000 for «тыс / k / tys». */
function pageNumbers(text: string): Map<string, number[]> {
  const out = new Map<string, number[]>();
  const add = (key: string, at: number) => {
    if (!key) return;
    const list = out.get(key) ?? [];
    list.push(at);
    out.set(key, list);
  };
  for (const m of text.matchAll(NUMBER)) {
    const raw = m[0].trim();
    const at = m.index ?? 0;
    add(digits(raw), at);
    const v = value(raw);
    if (v !== null) {
      add(String(Math.round(v * 1000)), at);
      if (Number.isInteger(v)) add(String(v), at);
    }
  }
  return out;
}

/** Numbers worth checking: two digits or more, or any number with %, a currency or a thousand word next to it. Years in titles and list numbers are left alone. */
function claimNumbers(sentence: string): { raw: string; keys: string[]; at: number }[] {
  const out: { raw: string; keys: string[]; at: number }[] = [];
  const bare = sentence.replace(CITE, (s) => ' '.repeat(s.length));
  for (const m of bare.matchAll(NUMBER)) {
    const raw = m[0].replace(/[\s.,']+$/, '').trim();
    const at = m.index ?? 0;
    const d = digits(raw);
    if (!d) continue;
    const around = bare.slice(Math.max(0, at - 3), at + m[0].length + 8);
    const unit = /%|\$|€|£|zł|pln|usd|eur|руб|₽|грн|тыс|tys|\bk\b|млн|mln|mld/i.test(around);
    if (d.length < 2 && !unit) continue;
    const keys = new Set([d]);
    const v = value(raw);
    if (v !== null) {
      if (Number.isInteger(v)) keys.add(String(v));
      if (/^\s*(?:тыс|tys|k\b)/i.test(bare.slice(at + m[0].length, at + m[0].length + 6))) keys.add(String(Math.round(v * 1000)));
    }
    out.push({ raw, keys: [...keys], at });
  }
  return out;
}

const amount = (raw: string): number => value(raw) ?? Number(digits(raw));

/**
 * «150 zł (посчитано: 100 и 199)»: a figure the agent worked out itself and said from what. No page holds it, so it is
 * not looked for there; it only has to lie between the figures it names, and those are checked like any other. A mark
 * without two figures behind it frees nothing (27.12: an honest median was reported as an invented price).
 */
function workedOut(raw: string, after: string): boolean {
  const from = /^[^\d()|\n]{0,24}\((?:посчитано|obliczono|calculated)([^)\n]{3,120})\)/i.exec(after)?.[1];
  const base = [...(from ?? '').matchAll(NUMBER)].map((m) => amount(m[0].trim()));
  const v = amount(raw);
  return base.length >= 2 && v >= Math.min(...base) && v <= Math.max(...base);
}

/** The report, cut into the sentences that cite something. The heading lines and the list of sources are not claims. */
function citedSentences(report: string): { text: string; cites: number[] }[] {
  const out: { text: string; cites: number[] }[] = [];
  for (const line of report.split('\n')) {
    if (/^\s*#{1,6}\s*(Источники|Sources|Źródła)/i.test(line)) break;
    if (/^\s*#/.test(line) || /^\s*\[\d+\]\s/.test(line)) continue;
    for (const s of line.split(/(?<=[.!?…])\s+(?=[A-ZА-ЯЁŁŚŻŹĆŃÓ«"(\d-])/)) {
      const cites = new Set<number>();
      for (const m of s.matchAll(CITE)) for (const n of m[0].match(/\d+/g) ?? []) cites.add(Number(n));
      if (cites.size) out.push({ text: s.trim(), cites: [...cites] });
    }
  }
  return out;
}

const short = (s: string, n = 140) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/**
 * `given` = what the task itself handed the agent (its card, the brief, the data a recipe gathered): a number found there
 * is not one the agent took from the cited page. Without it our own price list in a comparison table («$49 / 149 zł», a
 * row that cites a competitor's page) was flagged as a figure the source does not hold, and lessons and rules grew out
 * of that false alarm (23.12: rule #2 failed its test on 149 zł from the brief).
 */
export function checkFacts(report: string, pages: SourcePage[], given = ''): FactIssue[] {
  if (pages.length === 0) return [];
  const byN = new Map(pages.map((p) => [p.n, { page: p, numbers: pageNumbers(p.text) }]));
  const ours = given ? pageNumbers(given) : null;
  const maxN = Math.max(...pages.map((p) => p.n));
  const issues: FactIssue[] = [];
  const seen = new Set<string>();
  const push = (i: FactIssue) => {
    const key = `${i.kind}:${i.n}:${i.number}`;
    if (seen.has(key)) return;
    seen.add(key);
    issues.push(i);
  };

  for (const { text, cites } of citedSentences(report)) {
    const known = cites.filter((n) => byN.has(n));
    for (const n of cites) if (n > maxN) push({ n, kind: 'unknown', number: '', claim: short(text), detail: `источника [${n}] нет: прочитано только ${maxN}` });
    if (known.length === 0) continue;
    for (const num of claimNumbers(text)) {
      // where the number stands on the cited pages
      const hits: { n: number; at: number }[] = [];
      for (const n of known) {
        const nums = byN.get(n)!.numbers;
        for (const k of num.keys) for (const at of nums.get(k) ?? []) hits.push({ n, at });
      }
      if (hits.length === 0) {
        if (ours && num.keys.some((k) => ours.has(k))) continue;
        if (workedOut(num.raw, text.slice(num.at + num.raw.length))) continue;
        push({ n: known[0]!, kind: 'missing', number: num.raw, claim: short(text), detail: `числа ${num.raw} нет на ${known.map((n) => `[${n}]`).join(', ')}` });
        continue;
      }
      // the same number, but for another period: «в месяц» in the report, «rocznie» on the page
      const claimed = periodAfter(text.slice(num.at + num.raw.length, num.at + num.raw.length + 30));
      if (!claimed) continue;
      const onPage = new Set<Period>();
      for (const h of hits) {
        const t = byN.get(h.n)!.page.text;
        // after the number itself, up to the end of its sentence
        const rest = t.slice(h.at + (t.slice(h.at).match(NUMBER_AT)?.[0].length ?? 0));
        const p = periodAfter(rest.match(/^[^.!?\n]{0,60}/)?.[0] ?? '');
        if (p) onPage.add(p);
      }
      if (onPage.size === 0 || onPage.has(claimed)) continue;
      const ru: Record<Period, string> = { hour: 'в час', day: 'в день', week: 'в неделю', month: 'в месяц', year: 'в год' };
      push({
        n: hits[0]!.n,
        kind: 'period',
        number: num.raw,
        claim: short(text),
        detail: `${num.raw}: в отчёте «${ru[claimed]}», на [${hits[0]!.n}] «${[...onPage].map((p) => ru[p]).join('/')}»`,
      });
    }
  }
  return issues;
}

/** The block that goes under the report, so the owner sees the doubtful figures before trusting them. */
export function factBlock(issues: FactIssue[], limit = 10): string {
  if (issues.length === 0) return '';
  const order = { period: 0, missing: 1, unknown: 2 } as const;
  const list = [...issues].sort((a, b) => order[a.kind] - order[b.kind]).slice(0, limit);
  const lines = list.map((i) => `- ${i.detail} — «${i.claim}»`);
  const more = issues.length > limit ? `\n- …и ещё ${issues.length - limit}` : '';
  return `⚠ Сверка цифр с источниками (код, проверь вручную):\n${lines.join('\n')}${more}`;
}
