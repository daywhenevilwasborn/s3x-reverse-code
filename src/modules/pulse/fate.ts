/**
 * A coin's fate: was its pool drained? Asked a day after the launch, when most rugs are done, from the pool's own
 * reserve on GeckoTerminal. The same rule as the learning trades' `liquidityPulled`: under $500, or under 5 % of the most
 * liquidity the coin had. A pool GeckoTerminal does not return is 'gone': unknown, not drained — DexScreener and
 * GeckoTerminal drop dead pairs and coins still on the curve whose pools hold money and can be sold into.
 */
export type Fate = 'alive' | 'pulled' | 'gone';

export const FATE = {
  /** ask once the coin is this old */
  afterMs: 24 * 3_600_000,
  /**
   * coins asked per tick: two GeckoTerminal calls a minute (its free limit, 30 a minute, is shared with the candles and the
   * new pools). 23.12: the coins that died in minutes are asked too — a backlog of ~25 thousand, about 7 hours.
   */
  perTick: 60,
  /** a «too many requests» is asked once more after this */
  retryMs: 12_000,
  floorUsd: 500,
  share: 0.05,
};

/** The fate from the pool's reserve, USD (null/undefined = the pool was not in the answer). Pure. */
export function fateOf(reserveUsd: number | null | undefined, peakLiqUsd: number | null): { fate: Fate; liq: number | null } {
  if (reserveUsd === null || reserveUsd === undefined || !Number.isFinite(reserveUsd)) return { fate: 'gone', liq: null };
  const pulled = reserveUsd < Math.max(FATE.floorUsd, (peakLiqUsd ?? 0) * FATE.share);
  return { fate: pulled ? 'pulled' : 'alive', liq: reserveUsd };
}

/** GeckoTerminal's /pools/multi answer → reserve by pool address. Pure. */
export function reservesOf(raw: unknown): Map<string, number> {
  const out = new Map<string, number>();
  const data = (raw as { data?: unknown } | null)?.data;
  if (!Array.isArray(data)) return out;
  for (const x of data) {
    const a = (x as { attributes?: { address?: unknown; reserve_in_usd?: unknown } }).attributes;
    const raw = a?.reserve_in_usd;
    // no reserve is unknown, not $0 (Number(null) is 0 and would read as a drained pool)
    if (raw === null || raw === undefined || raw === '') continue;
    const v = Number(raw);
    if (typeof a?.address === 'string' && Number.isFinite(v)) out.set(a.address, v);
  }
  return out;
}
