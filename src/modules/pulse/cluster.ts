import type { AppContext } from '@main/core/context';
import { nowIso } from '@main/core/clock';
import { rpc } from './wallets';

/**
 * Who funded the biggest holders (13.12, Lelouch: «давай проверим» — Bubblemaps' idea without paying for it). A scam
 * spreads its supply over fresh wallets funded from one place: the top 10 look smeared and safe, one hand holds them.
 * For a coin minutes after its launch: the biggest token accounts → their owners (pools and programs left out) → each
 * wallet's first transaction → who sent it its first SOL, and when. Measured forward only: after a drain the holders
 * have sold, so the past cannot be measured again. Whether it tells drains apart is decided on the coins' fates.
 */

export const CLUSTER = {
  /** biggest token accounts asked (the RPC gives 20 at most) */
  top: 20,
  /** wallets traced to their funder, biggest first */
  trace: 12,
  /** a wallet whose first transaction is younger than this was made for the coin */
  freshMs: 24 * 3_600_000,
  /** coins measured per tick (each ~30 Helius calls; the free plan's day is shared with the wallets) */
  perTick: 1,
  /** coins this old at most are measured: the holders minutes after the launch, as at an entry */
  maxAgeMin: 90,
  minAgeMin: 8,
};

const SYSTEM = '11111111111111111111111111111111';

export interface Holder {
  owner: string;
  /** % of the supply */
  share: number;
  funder: string | null;
  /** ms of the wallet's first transaction; null = older than one page of history (not fresh) */
  first: number | null;
}

export interface ClusterStats {
  wallets: number;
  funded: number;
  linkedShare: number;
  freshShare: number;
  maxCluster: number;
  topShare: number;
}

const r1 = (x: number): number => Math.round(x * 10) / 10;

/**
 * The numbers of one coin from its holders. Holders and their funders are joined into groups (a holder that funded
 * another top holder is in its group too); a group of two or more holders is one hand. `hubs`: funders seen behind many
 * coins (exchanges' hot wallets), which tie strangers together, so they join nothing. Pure.
 */
export function clusterStats(holders: Holder[], now: number, hubs: ReadonlySet<string> = new Set()): ClusterStats {
  const up = new Map<string, string>();
  const find = (x: string): string => {
    let r = x;
    while (up.has(r) && up.get(r) !== r) r = up.get(r)!;
    up.set(x, r);
    return r;
  };
  const join = (a: string, b: string): void => {
    const [x, y] = [find(a), find(b)];
    if (x !== y) up.set(x, y);
  };
  for (const h of holders) {
    find(h.owner);
    if (h.funder && !hubs.has(h.funder)) join(h.owner, h.funder);
  }
  const share = new Map<string, number>();
  const size = new Map<string, number>();
  for (const h of holders) {
    const g = find(h.owner);
    share.set(g, (share.get(g) ?? 0) + h.share);
    size.set(g, (size.get(g) ?? 0) + 1);
  }
  let linked = 0;
  let max = 0;
  for (const [g, n] of size) {
    if (n < 2) continue;
    linked += share.get(g)!;
    max = Math.max(max, share.get(g)!);
  }
  return {
    wallets: holders.length,
    funded: holders.filter((h) => h.funder).length,
    linkedShare: r1(linked),
    freshShare: r1(holders.filter((h) => h.first !== null && now - h.first < CLUSTER.freshMs).reduce((s, h) => s + h.share, 0)),
    maxCluster: r1(max),
    topShare: r1(holders.reduce((s, h) => s + h.share, 0)),
  };
}

interface ParsedIx {
  program?: string;
  parsed?: { type?: string; info?: { source?: string; destination?: string; newAccount?: string } };
}
interface ParsedTx {
  blockTime?: number | null;
  transaction?: { message?: { accountKeys?: ({ pubkey: string; signer?: boolean } | string)[]; instructions?: ParsedIx[] } };
  meta?: { innerInstructions?: { instructions: ParsedIx[] }[] } | null;
}

/** Who sent `owner` its SOL in this (its first) transaction: a system transfer or account creation to it, else the fee payer. Pure. */
export function funderIn(tx: ParsedTx | null, owner: string): string | null {
  if (!tx?.transaction?.message) return null;
  const all = [...(tx.transaction.message.instructions ?? []), ...(tx.meta?.innerInstructions ?? []).flatMap((x) => x.instructions)];
  for (const ix of all) {
    if (ix.program !== 'system') continue;
    const i = ix.parsed?.info;
    if (!i?.source) continue;
    if ((ix.parsed?.type === 'transfer' && i.destination === owner) || (ix.parsed?.type === 'createAccount' && i.newAccount === owner)) return i.source === owner ? null : i.source;
  }
  const k0 = tx.transaction.message.accountKeys?.[0];
  const payer = typeof k0 === 'string' ? k0 : k0?.pubkey;
  return payer && payer !== owner ? payer : null;
}

/** Measure one coin. ~3 + 2×trace RPC calls through Helius. */
export async function measureCluster(ctx: AppContext, mint: string): Promise<{ holders: Holder[]; stats: ClusterStats }> {
  const supply = await rpc<{ value: { uiAmount: number | null } }>(ctx, 'getTokenSupply', [mint], true);
  const total = supply.value.uiAmount ?? 0;
  if (!(total > 0)) throw new Error('нет данных о выпуске');
  const largest = await rpc<{ value: { address: string; uiAmount: number | null }[] }>(ctx, 'getTokenLargestAccounts', [mint], true);
  const accounts = largest.value.slice(0, CLUSTER.top);
  // the token accounts' owners
  const info = await rpc<{ value: ({ data: { parsed?: { info?: { owner?: string } } } } | null)[] }>(ctx, 'getMultipleAccounts', [accounts.map((a) => a.address), { encoding: 'jsonParsed' }], true);
  const rows = accounts
    .map((a, i) => ({ owner: info.value[i]?.data?.parsed?.info?.owner ?? null, share: ((a.uiAmount ?? 0) / total) * 100 }))
    .filter((x): x is { owner: string; share: number } => !!x.owner);
  // pools, bonding curves and other programs hold tokens too: only wallets (owned by the system program, or empty) count
  const kinds = await rpc<{ value: ({ owner: string } | null)[] }>(ctx, 'getMultipleAccounts', [rows.map((r) => r.owner), { encoding: 'base64', dataSlice: { offset: 0, length: 0 } }], true);
  const wallets = rows.filter((_, i) => !kinds.value[i] || kinds.value[i]!.owner === SYSTEM);
  const holders: Holder[] = [];
  for (const [i, w] of wallets.entries()) {
    if (i >= CLUSTER.trace) {
      holders.push({ owner: w.owner, share: w.share, funder: null, first: null });
      continue;
    }
    const sigs = await rpc<{ signature: string; blockTime: number | null }[]>(ctx, 'getSignaturesForAddress', [w.owner, { limit: 1000 }], true);
    // a full page: the wallet is older than what one page shows — not fresh, its first funder is not traced
    if (sigs.length === 0 || sigs.length >= 1000) {
      holders.push({ owner: w.owner, share: w.share, funder: null, first: null });
      continue;
    }
    const oldest = sigs[sigs.length - 1]!;
    const tx = await rpc<ParsedTx | null>(ctx, 'getTransaction', [oldest.signature, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 1, commitment: 'confirmed' }], true);
    holders.push({ owner: w.owner, share: w.share, funder: funderIn(tx, w.owner), first: oldest.blockTime ? oldest.blockTime * 1000 : null });
  }
  return { holders, stats: clusterStats(holders, ctx.clock.now().getTime()) };
}

/** The next coins to measure: checked, young, traded, not measured yet; coins with open learning trades first. */
export async function clustersStep(ctx: AppContext): Promise<number> {
  if (!ctx.secrets.get('pulse.helius')) return 0;
  const db = ctx.db;
  const now = ctx.clock.now().getTime();
  const iso = (ms: number) => new Date(ms).toISOString();
  const due = db
    .prepare(
      `SELECT t.id, t.mint, COALESCE(t.created_at, t.first_seen_at) AS born FROM pulse_tokens t
       WHERE t.checked_at IS NOT NULL AND t.rugged = 0 AND COALESCE(t.vol_h1, 0) >= 1000
         AND COALESCE(t.created_at, t.first_seen_at) BETWEEN ? AND ?
         AND NOT EXISTS (SELECT 1 FROM pulse_clusters c WHERE c.token_id = t.id)
       ORDER BY (t.id IN (SELECT token_id FROM pulse_shadow WHERE status = 'open')) DESC, COALESCE(t.vol_h1, 0) DESC LIMIT ?`,
    )
    .all(iso(now - CLUSTER.maxAgeMin * 60_000), iso(now - CLUSTER.minAgeMin * 60_000), CLUSTER.perTick) as { id: number; mint: string; born: string }[];
  const save = db.prepare(
    'INSERT OR REPLACE INTO pulse_clusters (token_id, at, age_min, wallets, funded, linked_share, fresh_share, max_cluster, top_share, holders, error) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  );
  let n = 0;
  for (const d of due) {
    const age = (now - Date.parse(d.born)) / 60_000;
    try {
      const m = await measureCluster(ctx, d.mint);
      const s = m.stats;
      save.run(d.id, nowIso(ctx.clock), age, s.wallets, s.funded, s.linkedShare, s.freshShare, s.maxCluster, s.topShare, JSON.stringify(m.holders), null);
      n++;
    } catch (e) {
      // remembered with the error, so one broken coin does not block the queue
      save.run(d.id, nowIso(ctx.clock), age, 0, 0, null, null, null, null, '[]', (e instanceof Error ? e.message : String(e)).slice(0, 200));
    }
  }
  return n;
}
