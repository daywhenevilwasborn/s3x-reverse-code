import type { AppContext } from '@main/core/context';
import { readCapped, readCappedText } from '@main/web/body';
import type { CardLabel, LayerData, OsintPoint } from '../contract';

/** A generic name: the sources need to know that a program asks, not whose it is. */
export const UA = 'osint-map/0.2 (desktop app)';

export type FeedDeps = Pick<AppContext, 'http' | 'clock' | 'log'>;
/** What a feed gives back: the service adds the layer and the time. */
export type Found = Pick<LayerData, 'points'> & Partial<Pick<LayerData, 'lines' | 'partial'>>;

const JSON_BYTES = 30_000_000;

/** The source asked for fewer questions: it is left alone for long, not for a moment. */
export class Throttled extends Error {}

function refuse(url: string, status: number): never {
  const text = `${new URL(url).hostname}: HTTP ${status}`;
  throw status === 429 ? new Throttled(text) : new Error(text);
}

export async function getText(deps: FeedDeps, url: string, ms = 25_000, init: { method?: string; body?: string } = {}): Promise<string> {
  const res = await deps.http(url, {
    headers: { 'user-agent': UA, accept: 'application/json, text/plain;q=0.8, */*;q=0.5', ...(init.body ? { 'content-type': 'application/x-www-form-urlencoded' } : {}) },
    signal: AbortSignal.timeout(ms),
    ...init,
  });
  if (!res.ok) refuse(url, res.status);
  return readCappedText(res, JSON_BYTES);
}

export const getJson = async (deps: FeedDeps, url: string, ms?: number): Promise<unknown> => JSON.parse(await getText(deps, url, ms)) as unknown;

export async function getBytes(deps: FeedDeps, url: string, max: number, ms = 25_000, init: { method?: string; body?: string } = {}): Promise<Uint8Array> {
  const res = await deps.http(url, { headers: { 'user-agent': UA, ...(init.body ? { 'content-type': 'application/x-www-form-urlencoded' } : {}) }, signal: AbortSignal.timeout(ms), ...init });
  if (!res.ok) refuse(url, res.status);
  const { bytes, cut } = await readCapped(res, max);
  if (cut) throw new Error(`${new URL(url).hostname}: the file is too big`);
  return bytes;
}

/** A finite number out of whatever the source sent, else null. */
export function num(v: unknown): number | null {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : Number.NaN;
  return Number.isFinite(n) ? n : null;
}

export const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '');
export const clamp01 = (n: number): number => Math.max(0, Math.min(1, n));
const round = (n: number, d: number): number => Math.round(n * 10 ** d) / 10 ** d;

type Facts = [CardLabel, string | number | null | undefined][];

/** A point with everything it does not have left empty; null when the place itself is not a place on the Earth. */
export function point(p: { id: string; lon: unknown; lat: unknown; title: string; kind: string; facts?: Facts } & Partial<Omit<OsintPoint, 'id' | 'lon' | 'lat' | 'title' | 'kind' | 'facts'>>): OsintPoint | null {
  const lon = num(p.lon);
  const lat = num(p.lat);
  if (lon === null || lat === null || Math.abs(lon) > 180 || Math.abs(lat) > 90 || (lon === 0 && lat === 0)) return null;
  return {
    id: p.id,
    lon: round(lon, 5),
    lat: round(lat, 5),
    title: p.title.slice(0, 200),
    kind: p.kind,
    weight: clamp01(p.weight ?? 0.3),
    at: p.at ?? null,
    course: p.course ?? null,
    speed: p.speed ?? null,
    url: /^https?:\/\//.test(p.url ?? '') ? p.url! : '',
    image: p.image ?? '',
    ...(p.video ? { video: p.video } : {}),
    facts: (p.facts ?? []).flatMap(([label, value]) => (value === null || value === undefined || value === '' ? [] : [[label, String(value).slice(0, 300)] as [CardLabel, string]])),
  };
}

export const points = (list: (OsintPoint | null)[]): OsintPoint[] => list.filter((p): p is OsintPoint => p !== null);

/** A time from a source (milliseconds, seconds or text) as ISO; null when it is no time. */
export function isoOf(v: unknown): string | null {
  const n = num(v);
  const d = n === null ? new Date(str(v)) : new Date(n > 1e11 ? n : n * 1000);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** Several askings side by side: what answered, and whether something did not. Nothing at all = the first error. */
export async function together<T>(jobs: Promise<T[]>[]): Promise<{ items: T[]; partial: boolean }> {
  const done = await Promise.allSettled(jobs);
  const ok = done.filter((d) => d.status === 'fulfilled');
  if (!ok.length) throw (done[0] as PromiseRejectedResult).reason;
  return { items: ok.flatMap((d) => d.value), partial: ok.length < done.length };
}
