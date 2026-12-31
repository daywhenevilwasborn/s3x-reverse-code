import type { AppContext } from '@main/core/context';
import { readCapped } from '@main/web/body';
import type { LivePiece } from '../contract';
import { isoOf, UA } from './common';

/**
 * Live video of the road agencies. The window reaches nothing by itself, so it asks here for the next pieces of a stream
 * (HLS: a list of short files that grows at its end) and plays them with what the browser has. Nothing is kept.
 */

/** where the agencies keep their streams and clips, and nothing beside them */
const STREAMS: Record<string, RegExp> = {
  'video.iowadot.gov': /^\/hls(?:\/[\w-]+){2}\/[\w.-]+\.(?:m3u8|mp4|m4s|ts)$/,
  'video.deldot.gov': /^\/live\/[\w-]+\.stream\/[\w.-]+\.(?:m3u8|ts)$/,
};
const CLIPS: Record<string, RegExp> = { 's3-eu-west-1.amazonaws.com': /^\/jamcams\.tfl\.gov\.uk\/[\w.]+\.mp4$/ };

const LIST_BYTES = 200_000;
const PIECE_BYTES = 12_000_000;
const ANSWER_MS = 12_000;
/** The address inside a stream's first list belongs to one viewing: it is asked anew when nobody has looked for a while. */
const OPEN_MS = 60_000;
const OPEN_KEEP = 200;
/** a viewer who comes back after a pause gets the newest pieces, not everything missed */
const PIECES_MAX = 4;
/** what a stream that does not name its coding is taken for: H.264, as every road camera here */
const CODING = 'avc1.64001f';

function listed(raw: string, where: Record<string, RegExp>): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' || url.username || url.port) return false;
  return where[url.hostname]?.test(url.pathname) ?? false;
}
/** Only these addresses may be asked for video: the screen names one, and nothing else on the internet opens by it. */
export const videoAllowed = (raw: string): boolean => listed(raw, STREAMS) || listed(raw, CLIPS);

export interface Playlist {
  /** a list of lists: the first stream of it */
  inner: { url: string; coding: string } | null;
  /** what must be read before the first piece (fragmented MP4); null = every piece stands by itself */
  init: string | null;
  parts: { seq: number; url: string; seconds: number }[];
}

export function parsePlaylist(text: string, base: string): Playlist {
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  if (lines[0] !== '#EXTM3U') throw new Error('not a stream');
  const out: Playlist = { inner: null, init: null, parts: [] };
  let seq = 0;
  let seconds = 0;
  let coding: string | null = null;
  for (const line of lines) {
    if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) seq = Number(line.slice(22)) || 0;
    else if (line.startsWith('#EXTINF:')) seconds = Number.parseFloat(line.slice(8)) || 0;
    else if (line.startsWith('#EXT-X-MAP:')) out.init = new URL(/URI="([^"]+)"/.exec(line)?.[1] ?? '', base).href;
    else if (line.startsWith('#EXT-X-STREAM-INF:')) coding = /CODECS="([\w.,\- ]{3,80})"/.exec(line)?.[1] ?? CODING;
    else if (line && !line.startsWith('#')) {
      const url = new URL(line, base).href;
      if (coding !== null) return { ...out, inner: { url, coding } };
      out.parts.push({ seq: seq++, url, seconds });
    }
  }
  return out;
}

/** a first picture soon, and still something in store until the next piece is there */
const STORE_S = 5;
/** The newest pieces a viewer begins with. */
function newest(parts: Playlist['parts']): Playlist['parts'] {
  let [from, sum] = [parts.length, 0];
  while (from > 0 && sum < STORE_S && parts.length - from < PIECES_MAX) sum += parts[--from]!.seconds;
  return parts.slice(from);
}

const base64 = (b: Uint8Array): string => Buffer.from(b).toString('base64');

export class LiveCameras {
  private readonly open = new Map<string, { url: string; coding: string; at: number }>();

  constructor(private readonly deps: Pick<AppContext, 'http' | 'clock'>) {}

  /** What comes after piece number `after` (-1 = from the newest on); null when the camera is silent. */
  async next(url: string, after: number): Promise<LivePiece | null> {
    try {
      if (listed(url, CLIPS)) return await this.clip(url);
      return listed(url, STREAMS) ? await this.stream(url, after) : null;
    } catch {
      this.open.delete(url);
      return null;
    }
  }

  private async clip(url: string): Promise<LivePiece> {
    const { bytes, at } = await this.read(url, PIECE_BYTES);
    return { kind: 'clip', type: 'video/mp4', data: base64(bytes), at };
  }

  private async stream(url: string, after: number): Promise<LivePiece | null> {
    const { url: inner, coding } = await this.opened(url);
    const list = parsePlaylist(await this.text(inner), inner);
    const last = list.parts.at(-1);
    if (!last) return null;
    // a camera that was restarted counts from the beginning again
    const start = after < 0 || last.seq < after;
    const fresh = start ? newest(list.parts) : list.parts.filter((p) => p.seq > after).slice(-PIECES_MAX);
    const mean = list.parts.reduce((sum, p) => sum + p.seconds, 0) / list.parts.length;
    const [init, ...parts] = await Promise.all([start && list.init ? this.read(list.init, PIECE_BYTES) : null, ...fresh.map((p) => this.read(p.url, PIECE_BYTES))]);
    return {
      kind: 'stream',
      type: `${list.init ? 'video/mp4' : 'video/mp2t'}; codecs="${coding}"`,
      run: list.init ?? inner,
      start,
      init: init ? base64(init.bytes) : null,
      parts: parts.map((p) => base64(p!.bytes)),
      next: fresh.at(-1)?.seq ?? after,
      wait: Math.round(Math.max(1000, Math.min(6000, mean * 600))),
    };
  }

  private async opened(url: string): Promise<{ url: string; coding: string }> {
    const now = this.deps.clock.now().getTime();
    const known = this.open.get(url);
    if (known && now - known.at < OPEN_MS) {
      known.at = now;
      return known;
    }
    const inner = parsePlaylist(await this.text(url), url).inner ?? { url, coding: CODING };
    this.open.delete(url);
    this.open.set(url, { ...inner, at: now });
    if (this.open.size > OPEN_KEEP) this.open.delete(this.open.keys().next().value!);
    return inner;
  }

  private async text(url: string): Promise<string> {
    return new TextDecoder().decode((await this.read(url, LIST_BYTES)).bytes);
  }

  /** A list may name any address: each one is held against the agencies' own again. */
  private async read(url: string, max: number): Promise<{ bytes: Uint8Array; at: string | null }> {
    if (!videoAllowed(url)) throw new Error('the stream leads elsewhere');
    const res = await this.deps.http(url, { headers: { 'user-agent': UA }, redirect: 'error', signal: AbortSignal.timeout(ANSWER_MS) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const { bytes, cut } = await readCapped(res, max);
    if (cut) throw new Error('the piece is too big');
    return { bytes, at: isoOf(res.headers.get('last-modified')) };
  }
}
