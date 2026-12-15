import type { AppContext } from '@main/core/context';
import { getTx, parseSwap, rpc, signerOf, type RawTx } from './wallets';

/**
 * A coin's launch, read once from the chain: who bought in the very block it was created in (a bundle — wallets that
 * buy together with the launch, usually the developer's own, to hide how much he holds) and in the next few blocks
 * (snipers: bots that buy before any person can). Both are shares of the whole supply. Studies of Solana launchpads
 * found early buyers of risky launches holding a large share through bundled accounts; the checklist had both rules
 * as «unknown» until now. The lab then tells on our own history whether they matter.
 *
 * Cheap on purpose: one walk back to the first transactions (young coins only), at most `maxTx` of them read, a daily
 * cap of coins on the owner's Helius key. When the start is out of reach the coin is marked and never walked again.
 */
export const LAUNCH = {
  /** the blocks after the launch block whose buys count as snipers (~0.4 s a block) */
  sniperSlots: 4,
  /** signature pages of 1000 walked back at most */
  maxPages: 3,
  /** earliest transactions read at most */
  maxTx: 30,
  /** coins older than this are not walked: their start is too deep */
  maxAgeH: 24,
  /** coins read a day at most (each costs up to ~33 Helius calls of the free plan's ~33k a day) */
  perDay: 250,
} as const;

/** pump.fun and its kin mint a billion tokens */
const LAUNCHPAD_SUPPLY = 1_000_000_000;

export interface LaunchShares {
  /** the launch block */
  slot: number;
  /** % of the supply bought by others in the launch block */
  bundlersPct: number;
  bundlers: number;
  /** % of the supply bought in the next `sniperSlots` blocks */
  snipersPct: number;
  snipers: number;
}

export interface EarlyTx {
  slot: number;
  tx: RawTx | null;
}

const round1 = (x: number): number => Math.round(x * 10) / 10;

/**
 * From the earliest transactions (oldest first, the first is the launch): the bundlers' and snipers' share of the
 * supply. The developer's own buy is the `dev` rule's, not counted here. Pure.
 */
export function launchShares(early: readonly EarlyTx[], mint: string, creator: string | null, supply = LAUNCHPAD_SUPPLY): LaunchShares | null {
  if (!early.length || supply <= 0) return null;
  const slot = early[0]!.slot;
  const bought = { bundle: new Map<string, number>(), snipe: new Map<string, number>() };
  for (const e of early) {
    if (e.slot > slot + LAUNCH.sniperSlots) break;
    const who = signerOf(e.tx);
    if (!who || who === creator) continue;
    const sw = parseSwap(e.tx, who);
    if (!sw || sw.side !== 'buy' || sw.mint !== mint) continue;
    const into = e.slot === slot ? bought.bundle : bought.snipe;
    into.set(who, (into.get(who) ?? 0) + sw.tokens);
  }
  // a wallet in the bundle that buys again a block later is still the bundle
  for (const w of bought.bundle.keys()) {
    const more = bought.snipe.get(w);
    if (more) {
      bought.bundle.set(w, bought.bundle.get(w)! + more);
      bought.snipe.delete(w);
    }
  }
  const pct = (m: Map<string, number>) => round1(([...m.values()].reduce((s, x) => s + x, 0) / supply) * 100);
  return { slot, bundlersPct: pct(bought.bundle), bundlers: bought.bundle.size, snipersPct: pct(bought.snipe), snipers: bought.snipe.size };
}

/**
 * Reads a coin's launch from the chain through the owner's Helius key: null when its start is out of reach (too many
 * transactions already) or nothing could be read.
 */
export async function readLaunch(ctx: AppContext, mint: string, creator: string | null): Promise<LaunchShares | null> {
  let before: string | undefined;
  let page: { signature: string; slot: number; err?: unknown }[] = [];
  for (let k = 0; k < LAUNCH.maxPages; k++) {
    page = await rpc(ctx, 'getSignaturesForAddress', [mint, before ? { before, limit: 1000 } : { limit: 1000 }], true);
    if (page.length < 1000) break;
    before = page[page.length - 1]!.signature;
  }
  if (page.length >= 1000 || !page.length) return null;
  const oldest = page.filter((s) => !s.err).reverse();
  const first = oldest[0];
  if (!first) return null;
  const window = oldest.filter((s) => s.slot <= first.slot + LAUNCH.sniperSlots).slice(0, LAUNCH.maxTx);
  const early: EarlyTx[] = [];
  for (const s of window) early.push({ slot: s.slot, tx: await getTx(ctx, s.signature).catch(() => null) });
  return launchShares(early, mint, creator);
}

/** Today's count of coins read; false when the day's cap is reached. Counts the one about to be read. */
export function launchTurn(ctx: AppContext): boolean {
  const day = ctx.clock.now().toISOString().slice(0, 10);
  const raw = ctx.state.get('pulse.launch.day');
  const use = raw ? (JSON.parse(raw) as { day: string; n: number }) : { day, n: 0 };
  const n = use.day === day ? use.n : 0;
  if (n >= LAUNCH.perDay) return false;
  ctx.state.set('pulse.launch.day', JSON.stringify({ day, n: n + 1 }));
  return true;
}
