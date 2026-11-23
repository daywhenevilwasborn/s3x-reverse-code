import type { AppContext } from './context';

/**
 * «Тишина» (22.11, StarNet's E-STOP): one switch that holds everything REVERSE does by itself that acts or spends — the
 * agents' own runs and their daily routines, the autosender of letters, the lead finder, the front office round and its
 * AI revisor. Reading stays on (replies, the caller's desk, the portfolio counter): silence is not deafness. What the
 * owner starts by hand still runs. Saved in the settings, so it holds across a restart until he lifts it.
 */
export const isSilent = (ctx: Pick<AppContext, 'settings'>): boolean => ctx.settings.get().app.silence === true;
