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

/** When a job that runs every `everyMs` is due again: a restart does not bring it forward. */
export function dueIn({ state, clock }: Deps, job: string, everyMs: number, firstMs: number): number {
  const last = Date.parse(state.get(`job.last.${job}`) ?? '');
  return Number.isFinite(last) ? Math.min(everyMs, Math.max(firstMs, last + everyMs - clock.now().getTime())) : firstMs;
}

export const started = ({ state, clock }: Deps, job: string): void => state.set(`job.last.${job}`, clock.now().toISOString());
