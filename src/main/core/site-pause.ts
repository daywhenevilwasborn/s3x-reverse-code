import type { Clock } from './clock';
import type { AppState } from './state';

/**
 * A site that refused us (Cloudflare's 403, a 429) is left alone for a while by every part of the app, across restarts.
 * Six installs in one night each read the same sixty order pages of Useme again, and it stopped letting this computer in;
 * knocking on only prolongs such a block, and the owner opens the same site from the same address.
 */
const HOURS = 3;
const key = (site: string): string => `site.pause.${site}`;

type Deps = { readonly state: AppState; readonly clock: Clock };

export const isRefusal = (status: number): boolean => status === 403 || status === 429;

export function refused({ state, clock }: Deps, site: string): void {
  state.set(key(site), new Date(clock.now().getTime() + HOURS * 3_600_000).toISOString());
}

export function isPaused({ state, clock }: Deps, site: string): boolean {
  return (state.get(key(site)) ?? '') > clock.now().toISOString();
}

/**
 * Cloudflare's browser check: the site now lets only a person's browser in (Useme since 17.12.2026, header
 * `cf-mitigated: challenge`, page «Just a moment…»). That is a wall, not a blip: REVERSE does not get round it, asks
 * once a day whether it is gone, and says so once instead of reporting a broken job twice a day.
 * «Access denied» after too many requests is not this: that is an ordinary refusal (see `refused`).
 */
const WALL_HOURS = 24;
const wallKey = (site: string): string => `site.wall.${site}`;

export function isChallenge(response: { readonly headers: Headers }, body = ''): boolean {
  return response.headers.get('cf-mitigated') === 'challenge' || /<title>\s*Just a moment/i.test(body) || /window\._cf_chl_opt|id="cf-chl-widget/.test(body);
}

/** The site showed its browser check: left alone for a day. True when the wall is new (it was not there before). */
export function walled({ state, clock }: Deps, site: string): boolean {
  const isNew = !state.get(wallKey(site));
  if (isNew) state.set(wallKey(site), clock.now().toISOString());
  state.set(key(site), new Date(clock.now().getTime() + WALL_HOURS * 3_600_000).toISOString());
  return isNew;
}

/** Since when the site has shown its browser check, or null. */
export const wallSince = ({ state }: Deps, site: string): string | null => state.get(wallKey(site)) || null;

/** The site let us in again. True when a wall stood until now. */
export function wallGone({ state }: Deps, site: string): boolean {
  if (!state.get(wallKey(site))) return false;
  state.delete(wallKey(site));
  return true;
}

/** When a job that runs every `everyMs` is due again: a restart does not bring it forward. */
export function dueIn({ state, clock }: Deps, job: string, everyMs: number, firstMs: number): number {
  const last = Date.parse(state.get(`job.last.${job}`) ?? '');
  return Number.isFinite(last) ? Math.min(everyMs, Math.max(firstMs, last + everyMs - clock.now().getTime())) : firstMs;
}

export const started = ({ state, clock }: Deps, job: string): void => state.set(`job.last.${job}`, clock.now().toISOString());
