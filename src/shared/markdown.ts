import { isHttpUrl } from './text';

/**
 * Tiny Markdown subset parser producing a plain AST (no HTML strings), rendered by React in the
 * renderer. Supported: headings, paragraphs (line breaks kept), - / 1. lists, task items,
 * fenced code, blockquotes, horizontal rules, `code`, **strong**, *em*, ~~del~~, [links](https://…)
 * and bare http(s) URLs. Anything else is plain text, so notes can never inject markup.
 */
export type Inline =
  | { t: 'text'; v: string }
  | { t: 'code'; v: string }
  | { t: 'strong'; c: Inline[] }
  | { t: 'em'; c: Inline[] }
  | { t: 'del'; c: Inline[] }
  | { t: 'link'; href: string; c: Inline[] }
  | { t: 'br' };

export interface ListItem {
  checked: boolean | null;
  c: Inline[];
}

export type Block =
  | { t: 'h'; level: number; c: Inline[] }
  | { t: 'p'; c: Inline[] }
  | { t: 'ul'; items: ListItem[] }
  | { t: 'ol'; start: number; items: ListItem[] }
  | { t: 'code'; lang: string; v: string }
  | { t: 'quote'; c: Inline[] }
  | { t: 'hr' };

const MAX_DEPTH = 6;

interface InlineRule {
  re: RegExp;
  build: (m: RegExpExecArray, depth: number) => Inline;
}

const INLINE_RULES: InlineRule[] = [
  { re: /`([^`\n]+)`/, build: (m) => ({ t: 'code', v: m[1]! }) },
  {
    re: /\[([^\]\n]+)\]\(([^)\s]+)\)/,
    build: (m, depth) =>
      isHttpUrl(m[2]) ? { t: 'link', href: m[2]!, c: parseInline(m[1]!, depth + 1) } : { t: 'text', v: m[0] },
  },
  { re: /<(https?:\/\/[^>\s]+)>/, build: (m) => ({ t: 'link', href: m[1]!, c: [{ t: 'text', v: m[1]! }] }) },
  {
    re: /https?:\/\/[^\s<>()]*[^\s<>().,;:!?'"»]/,
    build: (m) => (isHttpUrl(m[0]) ? { t: 'link', href: m[0], c: [{ t: 'text', v: m[0] }] } : { t: 'text', v: m[0] }),
  },
  { re: /\*\*(?=\S)([\s\S]+?)\*\*/, build: (m, depth) => ({ t: 'strong', c: parseInline(m[1]!, depth + 1) }) },
  { re: /__(?=\S)([\s\S]+?)__/, build: (m, depth) => ({ t: 'strong', c: parseInline(m[1]!, depth + 1) }) },
  { re: /~~(?=\S)([\s\S]+?)~~/, build: (m, depth) => ({ t: 'del', c: parseInline(m[1]!, depth + 1) }) },
  { re: /\*(?=[^\s*])([^*\n]+?)\*/, build: (m, depth) => ({ t: 'em', c: parseInline(m[1]!, depth + 1) }) },
  { re: /(?<![\p{L}\p{N}])_(?=[^\s_])([^_\n]+?)_(?![\p{L}\p{N}])/u, build: (m, depth) => ({ t: 'em', c: parseInline(m[1]!, depth + 1) }) },
];

function pushText(out: Inline[], text: string): void {
  if (!text) return;
  const parts = text.split('\n');
  parts.forEach((part, idx) => {
    if (idx > 0) out.push({ t: 'br' });
    if (!part) return;
    const last = out[out.length - 1];
    if (last && last.t === 'text') last.v += part;
    else out.push({ t: 'text', v: part });
  });
}

export function parseInline(text: string, depth = 0): Inline[] {
  const out: Inline[] = [];
  if (depth > MAX_DEPTH) {
    pushText(out, text);
    return out;
  }
  let rest = text;
  while (rest.length > 0) {
    let best: { idx: number; m: RegExpExecArray; rule: InlineRule } | null = null;
    for (const rule of INLINE_RULES) {
      const m = rule.re.exec(rest);
      if (m && (best === null || m.index < best.idx)) best = { idx: m.index, m, rule };
    }
    if (!best) {
      pushText(out, rest);
      break;
    }
    pushText(out, rest.slice(0, best.idx));
    const node = best.rule.build(best.m, depth);
    if (node.t === 'text') pushText(out, node.v);
    else out.push(node);
    rest = rest.slice(best.idx + best.m[0].length);
  }
  return out;
}

const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
const HR = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;
const FENCE = /^\s{0,3}(```|~~~)\s*([\w+-]*)\s*$/;
const UL = /^\s{0,3}[-*+]\s+(.*)$/;
const OL = /^\s{0,3}(\d{1,9})[.)]\s+(.*)$/;
const QUOTE = /^\s{0,3}>\s?(.*)$/;
const TASK = /^\[( |x|X)\]\s+(.*)$/;

function listItem(text: string): ListItem {
  const task = TASK.exec(text);
  if (task) return { checked: task[1] !== ' ', c: parseInline(task[2]!) };
  return { checked: null, c: parseInline(text) };
}

export function parseMarkdown(source: string): Block[] {
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  const blocks: Block[] = [];
  let i = 0;

  const isBlockStart = (line: string): boolean =>
    HEADING.test(line) || HR.test(line) || FENCE.test(line) || UL.test(line) || OL.test(line) || QUOTE.test(line);

  while (i < lines.length) {
    const line = lines[i]!;
    if (line.trim() === '') {
      i += 1;
      continue;
    }
    const fence = FENCE.exec(line);
    if (fence) {
      const body: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i]!.trim().startsWith(fence[1]!)) {
        body.push(lines[i]!);
        i += 1;
      }
      i += 1; // closing fence (or EOF)
      blocks.push({ t: 'code', lang: fence[2] ?? '', v: body.join('\n') });
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      blocks.push({ t: 'h', level: heading[1]!.length, c: parseInline(heading[2]!) });
      i += 1;
      continue;
    }
    if (HR.test(line)) {
      blocks.push({ t: 'hr' });
      i += 1;
      continue;
    }
    if (QUOTE.test(line)) {
      const body: string[] = [];
      while (i < lines.length && QUOTE.test(lines[i]!)) {
        body.push(QUOTE.exec(lines[i]!)![1]!);
        i += 1;
      }
      blocks.push({ t: 'quote', c: parseInline(body.join('\n')) });
      continue;
    }
    if (UL.test(line)) {
      const items: ListItem[] = [];
      while (i < lines.length && UL.test(lines[i]!)) {
        items.push(listItem(UL.exec(lines[i]!)![1]!));
        i += 1;
      }
      blocks.push({ t: 'ul', items });
      continue;
    }
    const ol = OL.exec(line);
    if (ol) {
      const items: ListItem[] = [];
      while (i < lines.length && OL.test(lines[i]!)) {
        items.push(listItem(OL.exec(lines[i]!)![2]!));
        i += 1;
      }
      blocks.push({ t: 'ol', start: Number(ol[1]), items });
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && lines[i]!.trim() !== '' && (para.length === 0 || !isBlockStart(lines[i]!))) {
      para.push(lines[i]!);
      i += 1;
    }
    blocks.push({ t: 'p', c: parseInline(para.join('\n')) });
  }
  return blocks;
}

/** Plain-text projection (for previews and the assistant). */
export function inlineToText(nodes: Inline[]): string {
  return nodes
    .map((n) => {
      switch (n.t) {
        case 'text':
        case 'code':
          return n.v;
        case 'br':
          return '\n';
        default:
          return inlineToText(n.c);
      }
    })
    .join('');
}
