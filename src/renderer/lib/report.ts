/**
 * A finished answer turned into blocks for the screen (Rose-style): text cards that page, bar charts from tables or
 * «label: number» lists, big numbers, lists, pictures, videos, and the sources behind it all. Pure, so it is tested.
 */

export type Block =
  | { kind: 'text'; title: string; pages: string[] }
  | { kind: 'chart'; title: string; rows: { label: string; value: number; shown: string }[] }
  | { kind: 'stat'; label: string; value: string }
  | { kind: 'list'; title: string; items: string[] }
  | { kind: 'image'; url: string; caption: string }
  | { kind: 'video'; url: string; thumb: string; caption: string };

export interface Report {
  title: string;
  blocks: Block[];
  sources: string[];
}

const URL_RE = /https?:\/\/[^\s<>"'`)\]]+/g;
const IMG_RE = /\.(png|jpe?g|webp|gif|avif)(\?[^\s]*)?$/i;
const PAGE_CHARS = 420;

/** YouTube id of a link, or null. */
export function youtubeId(url: string): string | null {
  const m = /(?:youtube\.com\/(?:watch\?v=|shorts\/|embed\/)|youtu\.be\/)([\w-]{11})/i.exec(url);
  return m ? m[1]! : null;
}

/** «1 200», «35%», «$19», «1,2 млн», «4.5k» → a number (null when there is none). */
export function numberOf(raw: string): number | null {
  const s = raw.replace(/ /g, ' ').toLowerCase();
  const m = /(-?\d[\d\s]*(?:[.,]\d+)?)\s*(млрд|млн|тыс|bn|k|m|b)?/.exec(s);
  if (!m) return null;
  const n = Number(m[1]!.replace(/\s/g, '').replace(',', '.'));
  if (!Number.isFinite(n)) return null;
  const mult: Record<string, number> = { млрд: 1e9, bn: 1e9, b: 1e9, млн: 1e6, m: 1e6, тыс: 1e3, k: 1e3 };
  return n * (m[2] ? mult[m[2]]! : 1);
}

const clean = (s: string): string =>
  s
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\((https?:[^)]+)\)/g, '$1')
    .replace(URL_RE, '')
    .replace(/[*_`]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();

/** Long text in pages of ~420 characters, cut on sentence ends. */
export function paginate(text: string): string[] {
  const sentences = text.split(/(?<=[.!?…])\s+/).filter(Boolean);
  const pages: string[] = [];
  let cur = '';
  for (const s of sentences) {
    if (cur && cur.length + s.length > PAGE_CHARS) {
      pages.push(cur);
      cur = s;
    } else cur = cur ? `${cur} ${s}` : s;
  }
  if (cur) pages.push(cur);
  return pages;
}

function tableBlock(title: string, lines: string[]): Block | null {
  const rows = lines.filter((l) => !/^\s*\|?\s*:?-{2,}/.test(l)).map((l) => l.replace(/^\s*\||\|\s*$/g, '').split('|').map((c) => clean(c)));
  if (rows.length < 2) return null;
  const body = rows.slice(1);
  // the first column that holds numbers in most rows becomes the chart
  const width = rows[0]!.length;
  for (let c = 1; c < width; c += 1) {
    const nums = body.map((r) => (r[c] ? numberOf(r[c]!) : null));
    if (nums.filter((n) => n !== null).length >= Math.max(2, Math.ceil(body.length * 0.7))) {
      return {
        kind: 'chart',
        title: title || rows[0]![c] || '',
        rows: body.filter((_, i) => nums[i] !== null).slice(0, 10).map((r, i) => ({ label: r[0] ?? '', value: nums.filter((n) => n !== null)[i]!, shown: r[c] ?? '' })),
      };
    }
  }
  return { kind: 'list', title, items: body.map((r) => r.filter(Boolean).join(' · ')).slice(0, 12) };
}

function listBlock(title: string, items: string[]): Block[] {
  // «**Label** — 35%» lines: a few become big numbers, a run of them a chart
  const pairs = items.map((it) => /^(.{1,60}?)\s*[—:–-]\s*(.*\d.*)$/.exec(it)).map((m) => (m ? { label: clean(m[1]!), shown: clean(m[2]!), value: numberOf(m[2]!) } : null));
  const numeric = pairs.filter((p): p is { label: string; shown: string; value: number } => !!p && p.value !== null && p.shown.length <= 40);
  if (numeric.length >= 3 && numeric.length >= items.length * 0.7) return [{ kind: 'chart', title, rows: numeric.slice(0, 10).map((p) => ({ label: p.label, value: p.value, shown: p.shown })) }];
  if (numeric.length >= 1 && numeric.length <= 2 && items.length <= 2) return numeric.map((p) => ({ kind: 'stat' as const, label: p.label, value: p.shown }));
  return [{ kind: 'list', title, items: items.map(clean).filter(Boolean).slice(0, 12) }];
}

/** The answer → title, blocks, sources. */
export function parseReport(text: string, fallbackTitle = 'Отчёт'): Report {
  const sources = [...new Set([...text.matchAll(URL_RE)].map((m) => m[0].replace(/[.,;:]+$/, '')))];
  const blocks: Block[] = [];
  let title = '';
  const sections: { title: string; lines: string[] }[] = [{ title: '', lines: [] }];
  for (const line of text.split(/\r?\n/)) {
    const h = /^\s{0,3}(#{1,4})\s+(.*)$/.exec(line);
    if (h) {
      const t = clean(h[2]!);
      if (h[1]!.length === 1 && !title) title = t;
      else sections.push({ title: t, lines: [] });
      continue;
    }
    sections[sections.length - 1]!.lines.push(line);
  }
  for (const sec of sections) {
    let para: string[] = [];
    let list: string[] = [];
    let table: string[] = [];
    const flushPara = () => {
      const p = clean(para.join(' '));
      if (p.length >= 30) blocks.push({ kind: 'text', title: sec.title, pages: paginate(p) });
      para = [];
    };
    const flushList = () => {
      if (list.length) blocks.push(...listBlock(sec.title, list));
      list = [];
    };
    const flushTable = () => {
      const b = table.length ? tableBlock(sec.title, table) : null;
      if (b) blocks.push(b);
      table = [];
    };
    for (const raw of sec.lines) {
      const line = raw.trimEnd();
      const media = [...line.matchAll(URL_RE)].map((m) => m[0].replace(/[.,;:]+$/, ''));
      let shown = false;
      for (const url of media) {
        const yt = youtubeId(url);
        if (yt) blocks.push({ kind: 'video', url, thumb: `https://i.ytimg.com/vi/${yt}/hqdefault.jpg`, caption: clean(line.replace(url, '')) || sec.title });
        else if (IMG_RE.test(url)) blocks.push({ kind: 'image', url, caption: clean(line.replace(url, '')) || sec.title });
        else continue;
        shown = true;
      }
      // a picture or a video line: its words are the caption, not prose
      if (shown && clean(line).length < 80) continue;
      if (/^\s*\|.*\|\s*$/.test(line)) {
        flushPara();
        flushList();
        table.push(line);
        continue;
      }
      flushTable();
      const li = /^\s*(?:[-*•]|\d+[.)])\s+(.*)$/.exec(line);
      if (li) {
        flushPara();
        list.push(li[1]!);
        continue;
      }
      flushList();
      if (!line.trim()) {
        flushPara();
        continue;
      }
      // a line that is only a link (a source or a picture) is not prose
      if (media.length && clean(line.replace(URL_RE, '')).length < 4) continue;
      para.push(line);
    }
    flushPara();
    flushList();
    flushTable();
  }
  const firstText = blocks.find((b): b is Extract<Block, { kind: 'text' }> => b.kind === 'text');
  return { title: title || firstText?.title || fallbackTitle, blocks, sources };
}

/**
 * A «report» that only says it could not be made (no data, no access): not worth calling the person for. 13.11 the market
 * scout offered «Показать на экране?» twice for a text that began «Недостающие данные…».
 */
export function hollowReport(text: string): boolean {
  const head = text.replace(/[#*_`>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 500).toLowerCase();
  return /недостающие данные|не хватает данных|нет данных для|мне нужны (актуальные )?данные|данные (не получены|недоступны|отсутствуют)|не удалось получить данные|не могу (сформировать|подготовить|составить) (отч[её]т|сводку)/.test(head);
}

/** Does this answer deserve the screen (long, or with structure), rather than just being said? */
export function worthPresenting(text: string): boolean {
  if (text.length >= 900) return true;
  const r = parseReport(text);
  return r.blocks.length >= 3 && text.length >= 400;
}
