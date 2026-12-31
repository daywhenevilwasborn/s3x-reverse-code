import { join } from 'node:path';
import type { AppContext } from '@main/core/context';
import { readCappedText } from '@main/web/body';
import { openPublic } from '@main/web/open';
import type { OsintPoint } from './contract';
import { UA } from './feeds/common';
import { REFERRER, videoOf } from './sites';
import { readStored, writeStored } from './world/files';

/**
 * Whether a webcam's address still leads anywhere. People typed these addresses into the open map by hand, some of them
 * years ago: about one page in ten is gone. The webcams on the screen are looked at quietly, a few at a time, and what
 * is gone is taken off the map; an address is looked at again after two weeks.
 */
export type LinkState = 'ok' | 'gone' | 'unsure';

const DAY = 86_400_000;
const KEEP_MS: Record<LinkState, number> = { ok: 14 * DAY, gone: 14 * DAY, unsure: DAY };
const AT_ONCE = 6;
/** so many of the marks nearest to the middle of the screen wait their turn; a moved map puts others in their place */
const QUEUE = 120;
/** «no such host» is the fault of the page only while other pages answer, not when this computer has no internet */
const ONLINE_MS = 60_000;
const HEAD_BYTES = 120_000;
/** what a player's page says of its video stands behind a hundred kilobytes of its own code */
const PLAYER_BYTES = 240_000;
const WRITE_MS = 5000;

const LOST = /\b(?:404|not found|page introuvable|nicht gefunden|no encontrad[ao]|non trovata|nie znaleziono|nie istnieje)\b/i;
const titleOf = (html: string): string => /<title[^>]*>([^<]{0,300})/i.exec(html)?.[1] ?? '';

/** What an answer means. A closed door (403) or a server in trouble is not a page that is gone: a browser may well open it. */
export function judge(asked: string, answer: { url: string; title: string } | { error: string }, online: boolean): LinkState {
  if ('error' in answer) {
    if (/^HTTP (?:404|410)$/.test(answer.error)) return 'gone';
    return /ENOTFOUND/.test(answer.error) && online ? 'gone' : 'unsure';
  }
  const [from, to] = [new URL(asked), new URL(answer.url)];
  // a deep address that ends on the front page: the camera's own page was taken away
  const home = (u: URL) => u.pathname.replace(/\/(?:index\.\w+)?$/, '') === '' && !u.search;
  return LOST.test(answer.title) || (home(to) && !home(from)) ? 'gone' : 'ok';
}

/** YouTube answers for a broadcast that ended as for a living one; only its player says that there is nothing to play. */
export function judgeVideo(player: string): LinkState {
  const [, status, reason = ''] = /[pP]layabilityStatus\\?":\{\\?"status\\?":\\?"(\w+)\\?"(?:,\\?"reason\\?":\\?"([^"\\]*))?/.exec(player) ?? [];
  if (status === 'OK') return 'ok';
  // a player that does not like who asks, may not stand on other sites or begins later is not gone
  const lost = (status === 'ERROR' && /unavailable|private|removed|terminated|deleted/i.test(reason)) || (status === 'UNPLAYABLE' && /recording is not available/i.test(reason));
  return lost ? 'gone' : 'unsure';
}

const wordsOf = (e: unknown): string => (e instanceof Error ? [e.message, (e as { code?: string }).code, e.cause instanceof Error ? wordsOf(e.cause) : ''].join(' ').trim() : String(e));

export class Links {
  private known: Map<string, [state: LinkState, at: number]> | null = null;
  private queue: string[] = [];
  private readonly busy = new Map<string, string>();
  private answered = Number.NEGATIVE_INFINITY;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly ctx: AppContext) {}

  /** The marks without those that lead nowhere; `waiting` = some of them are being looked at right now. */
  async sift(points: OsintPoint[], middle: [lon: number, lat: number]): Promise<{ points: OsintPoint[]; waiting: boolean }> {
    await this.load();
    const far = (p: OsintPoint) => (p.lon - middle[0]) ** 2 + (p.lat - middle[1]) ** 2;
    const unknown = points.filter((p) => p.url && !this.stateOf(p.url) && !this.busy.has(p.url));
    this.queue = unknown.sort((a, b) => far(a) - far(b)).slice(0, QUEUE).map((p) => p.url);
    this.next();
    return { points: points.filter((p) => this.stateOf(p.url) !== 'gone'), waiting: this.queue.length + this.busy.size > 0 };
  }

  /** Looks at one address now, whatever is known of it. */
  async look(url: string): Promise<LinkState> {
    await this.load();
    const state = await this.ask(url);
    this.known!.set(url, [state, this.now()]);
    this.save();
    return state;
  }

  private now(): number {
    return this.ctx.clock.now().getTime();
  }

  private stateOf(url: string): LinkState | null {
    const known = this.known?.get(url);
    return known && this.now() - known[1] < KEEP_MS[known[0]] ? known[0] : null;
  }

  private next(): void {
    while (this.busy.size < AT_ONCE) {
      // one question at a time to one site, or a site with three hundred cameras would take us for an attack
      const asked = new Set(this.busy.values());
      const i = this.queue.findIndex((url) => !asked.has(new URL(url).hostname));
      if (i < 0) return;
      const [url] = this.queue.splice(i, 1) as [string];
      this.busy.set(url, new URL(url).hostname);
      void this.look(url).finally(() => {
        this.busy.delete(url);
        this.next();
      });
    }
  }

  private async ask(url: string): Promise<LinkState> {
    const video = videoOf(url);
    const target = video ? `https://www.youtube.com/embed/${video}` : url;
    try {
      const { res, url: at } = await openPublic(this.ctx.http, target, { 'user-agent': UA, accept: 'text/html, image/*;q=0.9, */*;q=0.5', 'accept-language': 'en', ...(video ? { referer: REFERRER } : {}) });
      this.answered = this.now();
      if (video) return judgeVideo(await readCappedText(res, PLAYER_BYTES));
      const html = (res.headers.get('content-type') ?? '').includes('html');
      const title = html ? titleOf(await readCappedText(res, HEAD_BYTES)) : '';
      if (!html) void res.body?.cancel().catch(() => undefined);
      return judge(url, { url: at, title }, true);
    } catch (e) {
      const error = wordsOf(e);
      if (error.startsWith('HTTP ')) this.answered = this.now();
      return judge(url, { error }, this.now() - this.answered < ONLINE_MS);
    }
  }

  // ── kept between the starts ───────────────────────────────────────────────

  private get path(): string {
    return join(this.ctx.paths.dataDir, 'osint', 'links.json');
  }

  private async load(): Promise<void> {
    if (this.known) return;
    const file = await readStored(this.path);
    let kept: [string, [LinkState, number]][] = [];
    try {
      kept = file ? (Object.entries(JSON.parse(file.bytes.toString('utf8')) as Record<string, [LinkState, number]>)) : [];
    } catch {
      // a broken file only means the pages are looked at again
    }
    this.known ??= new Map(kept);
  }

  private save(): void {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      const now = this.now();
      const fresh = [...this.known!].filter(([, [state, at]]) => now - at < KEEP_MS[state]);
      void writeStored(this.path, JSON.stringify(Object.fromEntries(fresh)), now).catch((e: unknown) => this.ctx.log.warn('osint: the state of the links is not kept', e));
    }, WRITE_MS);
    this.timer.unref?.();
  }
}
