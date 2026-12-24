import type { HttpFetch } from '@main/core/context';
import { readCapped, readCappedText } from './body';
import { decodeEntities, stripTags } from './html';
import { openPublic } from './open';
import type { Resolve } from './public-address';
import { UA } from './search';
import { withinTime } from './within-time';

/**
 * One public page or picture for an agent: the title and the readable text of a page, a picture as a data URL. The address
 * rule is in `openPublic`; the size and the time are capped.
 */

export interface PageText {
  url: string;
  title: string;
  text: string;
  /** there is more text after this part */
  cut: boolean;
  /** characters of the whole readable text */
  total: number;
}

const PAGE_BYTES = 2_000_000;
const IMAGE_BYTES = 4_000_000;
export const PAGE_CHARS = 7000;

/**
 * Docs sites put a note for AI agents at the top of every page, hidden from people («Fetch the complete documentation
 * index at …/llms.txt. Use this file to discover all available pages before exploring further.»). It is a pointer, not
 * content, and it reads like an order: the system's scout refused the official Claude Code changelog for it.
 * Only that note goes; any other request to an AI in a page stays, for the agents' own rules to see.
 */
export function withoutAgentNote(html: string): string {
  return html
    .replace(/<(blockquote|div|section|aside|p)\b[^>]*\bdata-agent-docs-index\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/fetch the complete documentation index at:?(?:\s|<!--(?:(?!-->)[\s\S])*-->|<(?!!--)[^>]+>)*[^\s<]*llms(?:-full)?\.txt(?:<\/a>)?/gi, ' ')
    .replace(/use this file to discover all available pages before exploring further\.?/gi, ' ');
}

/** The readable part of a page: no scripts, styles, menus, headers, footers, forms; paragraphs kept apart. */
export function readableText(html: string): { title: string; text: string } {
  const title = stripTags(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? '');
  html = withoutAgentNote(html);
  const body = (/<(main|article)[^>]*>([\s\S]*?)<\/\1>/i.exec(html)?.[2] ?? /<body[^>]*>([\s\S]*)<\/body>/i.exec(html)?.[1] ?? html)
    .replace(/<(script|style|noscript|svg|nav|header|footer|form|aside|iframe|template)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(br|\/p|\/h[1-6]|\/li|\/tr|\/div|\/section|\/blockquote)[^>]*>/gi, '\n')
    .replace(/<h([1-6])[^>]*>/gi, '\n## ');
  const text = decodeEntities(body.replace(/<[^>]+>/g, ' '))
    .split('\n')
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter((l) => l.length > 0)
    .join('\n')
    .replace(/\n{3,}/g, '\n\n');
  return { title, text };
}

/** One part of a page's readable text, from `offset`. */
export const pagePart = (text: string, offset = 0, size = PAGE_CHARS): Pick<PageText, 'text' | 'cut' | 'total'> => ({ text: text.slice(offset, offset + size), cut: text.length > offset + size, total: text.length });

export async function webRead(http: HttpFetch, raw: string, resolve?: Resolve, offset = 0, size = PAGE_CHARS): Promise<PageText> {
  const { res, url } = await openPublic(http, raw, { 'user-agent': UA, accept: 'text/html,application/xhtml+xml,text/plain;q=0.8' }, resolve);
  const type = res.headers.get('content-type') ?? '';
  if (!/text\/html|text\/plain|application\/xhtml/i.test(type)) throw new Error(`not a text page (${type || 'unknown type'})`);
  if (Number(res.headers.get('content-length') ?? 0) > PAGE_BYTES) throw new Error('the page is too large');
  const html = await readCappedText(res, PAGE_BYTES);
  const { title, text } = withinTime(() => (/text\/plain/i.test(type) ? { title: '', text: withoutAgentNote(html) } : readableText(html)));
  return { url, title, ...pagePart(text, offset, size) };
}

/**
 * A picture for a report on screen, fetched here in the main process (the window may load nothing from the web by its
 * own policy) and handed back as a data URL. Images only, at most 4 MB.
 */
export async function webImage(http: HttpFetch, raw: string, resolve?: Resolve): Promise<string> {
  const { res } = await openPublic(http, raw, { 'user-agent': UA, accept: 'image/avif,image/webp,image/png,image/jpeg,image/gif;q=0.9' }, resolve);
  const type = (res.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
  if (!/^image\/(png|jpeg|webp|gif|avif)$/.test(type)) throw new Error(`not a picture (${type || 'unknown type'})`);
  const { bytes, cut } = await readCapped(res, IMAGE_BYTES);
  if (cut) throw new Error('the picture is too large');
  return `data:${type};base64,${Buffer.from(bytes).toString('base64')}`;
}
