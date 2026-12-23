import type { AppContext } from '@main/core/context';
import type { Clock } from '@main/core/clock';
import { nowIso } from '@main/core/clock';
import type { Db } from '@main/db/connection';

/**
 * Wallets. The lesson of copy trading memecoins: the copy is always a shadow of the wallet, late and dearer — the target made
 * +388 SOL, its copy −13.9.
 *
 * So this measures what a copy would really get, before any money: every swap of the watched wallets is read from the
 * chain (Solana RPC: the free public one, and Helius with the owner's key for the reading of transactions), and each buy
 * gets a learning copy that enters at the price of the first other swap of that coin at least 3 seconds later and
 * leaves the same way after the wallet sells — the «entry against the target» is the number that decides. Each wallet
 * gets a card checked for the six traps of that video. Demo only: no keys of wallets, no orders.
 */

export const WALLETS = {
  /** a copy bot is seconds behind: the copy's price is the first other swap at least this long after the target's */
  delayMs: 3000,
  sizeSol: 0.5,
  /** slippage and the terminal's fee on each side, % */
  costPct: 1,
  /** priority fee per transaction, SOL */
  prioritySol: 0.001,
  /** transactions read on the first look at a wallet */
  backfillTx: 200,
  /** transactions read per minute in all (Helius free plan: 10 a second, 1M credits a month) */
  perRunTx: 120,
  /** a buy older than this when seen is not copied (we would never have been in time) */
  liveMs: 10 * 60_000,
  /** a copy the wallet did not close within this is closed at the last price */
  maxHoldMs: 24 * 3_600_000,
  pause: { minCopies: 15, maxGapPct: 30 },
  findPerRun: 6,
  maxFound: 30,
  /** Helius calls a day at most (free plan: 1M credits a month, about 33k a day); past it, the public node until midnight UTC */
  heliusDay: 30_000,
  /** at least this long between two Helius calls (free plan: 10 a second; the finder and the watcher share it) */
  heliusGapMs: 200,
};

/** when the next Helius call may go out, per clock (one clock per app) */
const heliusNext = new WeakMap<Clock, number>();
/** a place in the Helius queue: calls go out one by one, `heliusGapMs` apart */
async function heliusTurn(clock: Clock): Promise<void> {
  const now = clock.now().getTime();
  const at = Math.max(now, heliusNext.get(clock) ?? 0);
  heliusNext.set(clock, at + WALLETS.heliusGapMs);
  if (at > now) await clock.wait(at - now);
}

const WSOL = 'So11111111111111111111111111111111111111112';
const QUOTES = new Set([WSOL, 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB']);
const PUBLIC_RPC = 'https://api.mainnet-beta.solana.com';
const RENT_ATA = 0.00203928;

export const isAddress = (s: string): boolean => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s);

/** One JSON-RPC call. `helius`: through the owner's Helius key when there is one (counted per day), else the public node. */
export async function rpc<T>(ctx: AppContext, method: string, params: unknown[], helius: boolean): Promise<T> {
  const day = ctx.clock.now().toISOString().slice(0, 10);
  const raw = ctx.state.get('pulse.helius.use');
  const use = raw ? (JSON.parse(raw) as { day: string; n: number }) : { day, n: 0 };
  const today = use.day === day ? use.n : 0;
  const key = helius && today < WALLETS.heliusDay ? ctx.secrets.get('pulse.helius') : null;
  const url = key ? `https://mainnet.helius-rpc.com/?api-key=${encodeURIComponent(key)}` : PUBLIC_RPC;
  const call = async () => {
    if (key) await heliusTurn(ctx.clock);
    return ctx.http(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(20_000) });
  };
  let res = await call();
  // too often: one more try after a pause (Helius free plan: 10 a second)
  if (res.status === 429) {
    await ctx.clock.wait(WALLETS.heliusGapMs * 8);
    res = await call();
  }
  if (key) ctx.state.set('pulse.helius.use', JSON.stringify({ day, n: today + 1 }));
  if (!res.ok) throw new Error(`${key ? 'Helius' : 'Solana RPC'}: HTTP ${res.status}`);
  const j = (await res.json()) as { result?: T; error?: { message?: string } };
  if (j.error) throw new Error(`${key ? 'Helius' : 'Solana RPC'}: ${j.error.message ?? 'ошибка'}`);
  return j.result as T;
}

// ── reading a swap ──────────────────────────────────────────────────────────

export interface Swap {
  sig: string;
  wallet: string;
  mint: string;
  side: 'buy' | 'sell';
  /** SOL paid (buy) or received (sell), the fee aside */
  sol: number;
  tokens: number;
  /** SOL per token */
  price: number;
  feeSol: number;
  at: number;
}

export interface RawTx {
  blockTime?: number | null;
  transaction?: { signatures?: string[]; message?: { accountKeys?: (string | { pubkey: string; signer?: boolean })[] } };
  meta?: {
    err?: unknown;
    fee?: number;
    preBalances?: number[];
    postBalances?: number[];
    preTokenBalances?: { owner?: string; mint: string; uiTokenAmount?: { uiAmountString?: string } }[];
    postTokenBalances?: { owner?: string; mint: string; uiTokenAmount?: { uiAmountString?: string } }[];
  } | null;
}

/**
 * What one wallet did in a transaction: a swap of SOL (or wrapped SOL) for exactly one coin, read from the balances
 * before and after — the same for every DEX and aggregator. Anything else (a coin for a coin, a transfer) is null.
 */
export function parseSwap(tx: RawTx | null, owner: string): Swap | null {
  const m = tx?.meta;
  const keys = (tx?.transaction?.message?.accountKeys ?? []).map((k) => (typeof k === 'string' ? k : k.pubkey));
  const idx = keys.indexOf(owner);
  if (!m || m.err || idx < 0 || !m.preBalances || !m.postBalances) return null;
  const toks = new Map<string, number>();
  const had = new Set<string>();
  for (const b of m.preTokenBalances ?? [])
    if (b.owner === owner) {
      toks.set(b.mint, (toks.get(b.mint) ?? 0) - Number(b.uiTokenAmount?.uiAmountString ?? 0));
      had.add(b.mint);
    }
  for (const b of m.postTokenBalances ?? []) if (b.owner === owner) toks.set(b.mint, (toks.get(b.mint) ?? 0) + Number(b.uiTokenAmount?.uiAmountString ?? 0));
  const wsol = toks.get(WSOL) ?? 0;
  toks.delete(WSOL);
  const moved = [...toks].filter(([mint, d]) => Math.abs(d) > 1e-9 && !QUOTES.has(mint));
  if (moved.length !== 1 || [...toks].some(([mint, d]) => QUOTES.has(mint) && Math.abs(d) > 1e-9)) return null;
  const [mint, d] = moved[0]!;
  const feePayer = idx === 0;
  const fee = (m.fee ?? 0) / 1e9;
  const lamports = (m.postBalances[idx]! - m.preBalances[idx]!) / 1e9;
  const net = lamports + wsol + (feePayer ? fee : 0);
  const side = d > 0 ? 'buy' : 'sell';
  let sol = side === 'buy' ? -net : net;
  // a first buy opens a token account: its rent is not the price
  if (side === 'buy' && !had.has(mint) && sol > RENT_ATA * 1.5) sol -= RENT_ATA;
  if (!(sol > 1e-6)) return null;
  return { sig: tx?.transaction?.signatures?.[0] ?? '', wallet: owner, mint, side, sol, tokens: Math.abs(d), price: sol / Math.abs(d), feeSol: feePayer ? fee : 0, at: (tx?.blockTime ?? 0) * 1000 };
}

export const getTx = (ctx: AppContext, sig: string) => rpc<RawTx | null>(ctx, 'getTransaction', [sig, { /* version 1 transactions are on the chain since 2026 */  encoding: 'jsonParsed', maxSupportedTransactionVersion: 1, commitment: 'confirmed' }], true);
export const signerOf = (tx: RawTx | null): string | null => {
  const k = tx?.transaction?.message?.accountKeys?.[0];
  return k ? (typeof k === 'string' ? k : k.pubkey) : null;
};

/**
 * A swap's price a copy could really have got next to the wallet's own price `ref`: within ten times either way. 23.12:
 * 11 copies «entered» a thousand times below the wallet's price three seconds after it (a swap read wrong: another
 * token's leg, a route through a pool) and showed +30 000 % each — the mean of all 2 672 copies was +123 % while the
 * median was −12.5 %. Pure.
 */
export const priceSane = (price: number, ref: number): boolean => price > 0 && ref > 0 && price / ref > 0.1 && price / ref < 10;

/**
 * The price a copy would have got: the first other swap of the coin on the same side (a buy for a copy's entry, a sell
 * for its exit — a sell right after a buy is far below it on a bonding curve) at least `delayMs` after the target's,
 * and near the target's own price `ref` (priceSane): a swap read wrong is passed over for the next one.
 */
export async function priceAfter(ctx: AppContext, mint: string, sig: string, at: number, side: 'buy' | 'sell', ref?: number): Promise<number | null> {
  const list = await rpc<{ signature: string; blockTime?: number | null; err?: unknown }[]>(ctx, 'getSignaturesForAddress', [mint, { until: sig, limit: 300 }], false);
  const later = (list ?? []).filter((s) => !s.err && (s.blockTime ?? 0) * 1000 >= at + WALLETS.delayMs).reverse();
  for (const s of later.slice(0, 8)) {
    const tx = await getTx(ctx, s.signature);
    const who = signerOf(tx);
    const sw = who ? parseSwap(tx, who) : null;
    if (sw && sw.mint === mint && sw.side === side && (ref === undefined || priceSane(sw.price, ref))) return sw.price;
  }
  return null;
}

// ── the card: the six traps ─────────────────────────────────────────────────

export interface WalletCard {
  swaps: number;
  coins: number;
  closed: number;
  /** SOL won and lost on what it sold (FIFO), over the swaps read */
  realizedSol: number;
  /** wins among the coins it closed — what the screens show */
  winRate: number | null;
  /** wins among the closed and the bags it never sold (older than a day) — the honest one */
  honestWin: number | null;
  /** the share of the profit made by the best coin, % */
  topShare: number | null;
  /** coins it sold but never bought here — its own launches, % */
  ownShare: number | null;
  /** coins sold within 10 s of the buy, % — a bot */
  botShare: number | null;
  /**
   * coins sold 10 s – 5 min after the buy, % (a wallet that sells 2–3 minutes after buying most likely earns on those
   * who copy its trades)
   */
  flipShare?: number | null;
  /** new coins bought per day it traded (a wallet that buys every new coin proves nothing by one lucky pick) */
  coinsPerDay?: number | null;
  /** days since its last swap (a wallet idle for long is of no use) */
  idleDays?: number | null;
  medianHoldS: number | null;
  medianFeeSol: number | null;
  medianBuySol: number | null;
  copies: { n: number; mean: number | null; gap: number | null; sumSol: number };
  traps: string[];
  verdict: 'copy' | 'watch' | 'trap';
}

const median = (xs: number[]): number | null => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)]!;
};
const r1 = (x: number | null) => (x === null ? null : Math.round(x * 10) / 10);

export function walletCard(swaps: Swap[], copies: { ret: number | null; gap: number; status: string }[], now: number): WalletCard {
  const byMint = new Map<string, Swap[]>();
  for (const s of [...swaps].sort((a, b) => a.at - b.at)) (byMint.get(s.mint) ?? byMint.set(s.mint, []).get(s.mint)!).push(s);
  let realized = 0,
    closed = 0,
    wins = 0,
    stale = 0,
    own = 0,
    edge = 0,
    bot = 0,
    flip = 0;
  const pnl: number[] = [];
  const holds: number[] = [];
  // where our reading of its past begins: a coin only sold in its first day may have been bought before that
  const start = swaps.reduce((m, s) => Math.min(m, s.at), Infinity);
  for (const list of byMint.values()) {
    const buys = list.filter((s) => s.side === 'buy');
    if (!buys.length) {
      if (list[0]!.at - start > 86_400_000) own++;
      else edge++;
      continue;
    }
    let held = 0,
      cost = 0,
      got = 0,
      bought = 0;
    for (const s of list) {
      if (s.side === 'buy') {
        held += s.tokens;
        bought += s.tokens;
        cost += s.sol;
      } else {
        const part = held > 0 ? Math.min(1, s.tokens / held) : 0;
        const basis = cost * part;
        got += s.sol - basis;
        cost -= basis;
        held = Math.max(0, held - s.tokens);
      }
    }
    // the first sell after its first buy (a sell before it closes what was bought before we looked)
    const firstSell = list.find((s) => s.side === 'sell' && s.at >= buys[0]!.at);
    if (firstSell) holds.push((firstSell.at - buys[0]!.at) / 1000);
    if (held <= bought * 0.01) {
      closed++;
      realized += got;
      pnl.push(got);
      if (got > 0) wins++;
      if (firstSell && firstSell.at - buys[0]!.at < 10_000) bot++;
      else if (firstSell && firstSell.at - buys[0]!.at <= 300_000) flip++;
    } else if (now - buys[buys.length - 1]!.at > 86_400_000) stale++;
  }
  const pos = pnl.filter((x) => x > 0);
  const posSum = pos.reduce((a, b) => a + b, 0);
  // the days it bought on (UTC), and the coins it first bought on them
  const buyDays = new Set<string>();
  let bought = 0;
  for (const list of byMint.values()) {
    const b = list.find((s) => s.side === 'buy');
    if (!b) continue;
    bought++;
    for (const s of list) if (s.side === 'buy') buyDays.add(new Date(s.at).toISOString().slice(0, 10));
  }
  const lastAt = swaps.reduce((m, s) => Math.max(m, s.at), 0);
  const c = copies.filter((x) => x.status === 'closed' && x.ret !== null);
  const card: WalletCard = {
    swaps: swaps.length,
    coins: byMint.size,
    closed,
    realizedSol: Math.round(realized * 1000) / 1000,
    winRate: closed ? r1((wins / closed) * 100) : null,
    honestWin: closed + stale ? r1((wins / (closed + stale)) * 100) : null,
    topShare: posSum > 0 ? r1((Math.max(...pos) / posSum) * 100) : null,
    ownShare: byMint.size - edge ? r1((own / (byMint.size - edge)) * 100) : null,
    botShare: closed ? r1((bot / closed) * 100) : null,
    flipShare: closed ? r1((flip / closed) * 100) : null,
    coinsPerDay: buyDays.size ? r1(bought / buyDays.size) : null,
    idleDays: lastAt ? r1((now - lastAt) / 86_400_000) : null,
    medianHoldS: r1(median(holds)),
    medianFeeSol: median(swaps.filter((s) => s.side === 'buy').map((s) => s.feeSol)),
    medianBuySol: r1(median(swaps.filter((s) => s.side === 'buy').map((s) => s.sol))),
    copies: {
      n: c.length,
      mean: c.length ? r1(c.reduce((a, x) => a + x.ret!, 0) / c.length) : null,
      gap: r1(median(copies.map((x) => x.gap))),
      sumSol: Math.round(c.reduce((a, x) => a + (x.ret! / 100) * WALLETS.sizeSol, 0) * 1000) / 1000,
    },
    traps: [],
    verdict: 'watch',
  };
  // the six traps of copy trading
  if (card.winRate !== null && card.honestWin !== null && card.winRate - card.honestWin >= 20) card.traps.push(`винрейт ${card.winRate}% без непроданных; честно ${card.honestWin}%`);
  // a small sample is a caution, not a trap: it does not decide the verdict
  const thin = closed > 0 && closed < 5 ? `закрыто всего ${closed} монет — выборка мала` : null;
  if (!thin && card.topShare !== null && card.topShare >= 70) card.traps.push(`${card.topShare}% прибыли — одна монета`);
  if (card.ownShare !== null && card.ownShare >= 30 && byMint.size >= 3) card.traps.push(`${card.ownShare}% монет продавал, не покупая — свои запуски (дев)`);
  if (card.botShare !== null && card.botShare >= 50) card.traps.push(`${card.botShare}% сделок закрыто за секунды — бот, копия не успеет`);
  if (card.medianFeeSol !== null && card.medianFeeSol >= 0.005) card.traps.push(`платит ~${card.medianFeeSol.toFixed(3)} SOL за место первым в блоке — копия войдёт дороже`);
  if (card.medianBuySol !== null && card.medianBuySol >= WALLETS.sizeSol * 40) card.traps.push(`входит по ~${card.medianBuySol} SOL — кит, его вход сам двигает цену`);
  if (card.copies.gap !== null && card.copies.n >= 5 && card.copies.gap >= WALLETS.pause.maxGapPct) card.traps.push(`копия входит дороже на ${card.copies.gap}%`);
  // three more ways a good-looking wallet is no use
  if (!thin && card.flipShare && card.flipShare >= 50) card.traps.push(`${card.flipShare}% монет продаёт через 10 с – 5 мин — похоже, зарабатывает на тех, кто его копирует`);
  if (card.coinsPerDay !== null && card.coinsPerDay !== undefined && card.coinsPerDay >= 25 && buyDays.size >= 2)
    card.traps.push(`покупает ~${card.coinsPerDay} новых монет в день — ранний вход в одну удачную ничего не значит`);
  if (card.idleDays !== null && card.idleDays !== undefined && card.idleDays >= 7) card.traps.push(`не торговал ${Math.floor(card.idleDays)} дн — неактивен, копировать нечего`);
  card.verdict = card.traps.length ? 'trap' : card.copies.n >= WALLETS.pause.minCopies && (card.copies.mean ?? 0) > 0 ? 'copy' : 'watch';
  if (thin) card.traps.unshift(thin);
  return card;
}

// ── watching ────────────────────────────────────────────────────────────────

interface WalletRow {
  address: string;
  label: string;
  source: string;
  status: string;
  added_at: string;
  last_sig: string | null;
  synced_at: string | null;
  why: string;
  card: string;
}

function saveSwap(db: Db, s: Swap): boolean {
  return db.prepare('INSERT OR IGNORE INTO pulse_wallet_swaps (sig, wallet, mint, side, sol, tokens, price, fee_sol, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(s.sig, s.wallet, s.mint, s.side, s.sol, s.tokens, s.price, s.feeSol, s.at).changes > 0;
}

/** A live buy gets a learning copy; a live sell closes the copies of that coin. */
async function copyStep(ctx: AppContext, s: Swap): Promise<void> {
  const db = ctx.db;
  if (s.side === 'buy') {
    if (s.sol < 0.05) return;
    const entry = await priceAfter(ctx, s.mint, s.sig, s.at, 'buy', s.price);
    if (entry === null) return;
    db.prepare("INSERT OR IGNORE INTO pulse_wallet_copies (wallet, mint, target_sig, target_price, opened_at, entry, gap_pct, size_sol, reason) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'открыта вслед')").run(
      s.wallet,
      s.mint,
      s.sig,
      s.price,
      s.at + WALLETS.delayMs,
      entry,
      Math.round((entry / s.price - 1) * 1000) / 10,
      WALLETS.sizeSol,
    );
    return;
  }
  const open = db.prepare("SELECT id, entry FROM pulse_wallet_copies WHERE wallet = ? AND mint = ? AND status = 'open'").all(s.wallet, s.mint) as { id: number; entry: number }[];
  if (!open.length) return;
  const exit = (await priceAfter(ctx, s.mint, s.sig, s.at, 'sell', s.price)) ?? s.price * 0.9;
  for (const c of open) closeCopy(db, c.id, c.entry, exit, s.at + WALLETS.delayMs, 'кошелёк продал — копия вслед');
}

function closeCopy(db: Db, id: number, entry: number, exit: number, at: number, reason: string): void {
  const k = 1 - WALLETS.costPct / 100;
  const tokens = (WALLETS.sizeSol * k) / entry;
  const back = tokens * exit * k - 2 * WALLETS.prioritySol;
  const ret = Math.round(((back - WALLETS.sizeSol) / WALLETS.sizeSol) * 1000) / 10;
  db.prepare("UPDATE pulse_wallet_copies SET status = 'closed', closed_at = ?, exit = ?, ret_pct = ?, reason = ? WHERE id = ?").run(at, exit, ret, reason, id);
}

/** One minute of watching: the new swaps of every wallet, the copies they open and close, the cards. */
export async function walletsStep(ctx: AppContext): Promise<number> {
  const db = ctx.db;
  const now = ctx.clock.now().getTime();
  const rows = db.prepare("SELECT * FROM pulse_wallets WHERE status <> 'paused' ORDER BY COALESCE(synced_at, '') ASC").all() as WalletRow[];
  let budget = WALLETS.perRunTx,
    seen = 0;
  for (const w of rows) {
    if (budget <= 0) break;
    const first = !w.last_sig;
    let sigs: { signature: string; blockTime?: number | null; err?: unknown }[];
    const opt = first ? { limit: WALLETS.backfillTx } : { until: w.last_sig, limit: 100 };
    try {
      sigs = await rpc(ctx, 'getSignaturesForAddress', [w.address, opt], false);
    } catch {
      try {
        sigs = await rpc(ctx, 'getSignaturesForAddress', [w.address, opt], true);
      } catch (e) {
        // both nodes refused this one: the next minute it is first in line, the others go on now
        ctx.log.warn(`pulse: кошелёк ${w.address.slice(0, 6)} — ${(e as Error).message}`);
        continue;
      }
    }
    const fresh = (sigs ?? []).filter((s) => !s.err).reverse();
    let last = w.last_sig;
    for (const s of fresh) {
      if (budget <= 0) break;
      budget--;
      let tx: RawTx | null;
      try {
        tx = await getTx(ctx, s.signature);
      } catch {
        // the node refused (a limit): this one and the rest are read the next minute, none is lost
        break;
      }
      last = s.signature;
      const sw = parseSwap(tx, w.address);
      if (!sw || !saveSwap(db, sw)) continue;
      seen++;
      if (!first && now - sw.at <= WALLETS.liveMs) await copyStep(ctx, sw).catch((e: Error) => ctx.log.warn(`pulse: копия ${w.address.slice(0, 6)} — ${e.message}`));
    }
    // nothing read on the first look (a refusal): it stays «reading», not «no swaps»
    if (last || !fresh.length) db.prepare('UPDATE pulse_wallets SET last_sig = ?, synced_at = ? WHERE address = ?').run(last, nowIso(ctx.clock), w.address);
  }
  // copies the wallet never closed: closed at the last price after a day
  const stale = db.prepare("SELECT id, mint, entry FROM pulse_wallet_copies WHERE status = 'open' AND opened_at < ?").all(now - WALLETS.maxHoldMs) as { id: number; mint: string; entry: number }[];
  for (const c of stale) {
    const last = db.prepare('SELECT price FROM pulse_wallet_swaps WHERE mint = ? ORDER BY at DESC LIMIT 1').get(c.mint) as { price: number } | undefined;
    closeCopy(db, c.id, c.entry, last?.price ?? 0, now, 'кошелёк не продал за сутки — закрыта по последней цене');
  }
  rejudge(ctx);
  return seen;
}

/** Each wallet's card again, and the ladder: a copy that holds goes «copy»; one that turns bad is paused. */
export function rejudge(ctx: AppContext): void {
  const db = ctx.db;
  const now = ctx.clock.now().getTime();
  for (const w of db.prepare('SELECT address, status FROM pulse_wallets').all() as { address: string; status: string }[]) {
    const swaps = (db.prepare('SELECT * FROM pulse_wallet_swaps WHERE wallet = ?').all(w.address) as { sig: string; wallet: string; mint: string; side: 'buy' | 'sell'; sol: number; tokens: number; price: number; fee_sol: number; at: number }[]).map((r) => ({ ...r, feeSol: r.fee_sol }));
    const copies = db.prepare('SELECT ret_pct AS ret, gap_pct AS gap, status FROM pulse_wallet_copies WHERE wallet = ?').all(w.address) as { ret: number | null; gap: number; status: string }[];
    const card = walletCard(swaps, copies, now);
    let status = w.status,
      why = '';
    if (w.status !== 'paused') {
      if (card.copies.n >= WALLETS.pause.minCopies && ((card.copies.mean ?? 0) <= 0 || (card.copies.gap ?? 0) >= WALLETS.pause.maxGapPct)) {
        status = 'paused';
        why = `снят с копии: ${card.copies.n} учебных копий, ${card.copies.mean}% в среднем, вход дороже на ${card.copies.gap}%`;
      } else if (card.verdict === 'copy') {
        status = 'copy';
        why = `копия держит плюс: ${card.copies.n} учебных копий, ${card.copies.mean}% в среднем`;
      } else status = 'watch';
    }
    db.prepare("UPDATE pulse_wallets SET card = ?, status = ?, why = CASE WHEN ? <> '' THEN ? ELSE why END WHERE address = ?").run(JSON.stringify(card), status, why, why, w.address);
  }
}

// ── finding wallets ─────────────────────────────────────────────────────────

/**
 * Candidates found by REVERSE itself: the first buyers of coins that later went ×3 and more (from the collector's
 * own history); a wallet that was early in two or more of them is put on watch.
 */
export async function walletsFind(ctx: AppContext): Promise<number> {
  const db = ctx.db;
  const found = (db.prepare("SELECT COUNT(*) AS n FROM pulse_wallets WHERE source = 'found'").get() as { n: number }).n;
  if (found >= WALLETS.maxFound || !ctx.secrets.get('pulse.helius')) return 0;
  const done = new Set(JSON.parse(ctx.state.get('pulse.wallets.scanned') ?? '[]') as string[]);
  const since = new Date(ctx.clock.now().getTime() - 3 * 86_400_000).toISOString();
  const winners = (
    db
      .prepare(
        `SELECT t.mint, t.symbol FROM pulse_tokens t
         WHERE t.first_seen_at >= ? AND t.rugged = 0
           AND (SELECT MAX(price_usd) FROM pulse_snapshots s WHERE s.token_id = t.id) >= 3 * (SELECT price_usd FROM pulse_snapshots s WHERE s.token_id = t.id AND price_usd > 0 ORDER BY at LIMIT 1)
         ORDER BY t.first_seen_at DESC LIMIT 40`,
      )
      .all(since) as { mint: string; symbol: string }[]
  ).filter((x) => !done.has(x.mint));
  const early = new Map<string, Set<string>>();
  for (const prev of JSON.parse(ctx.state.get('pulse.wallets.early') ?? '[]') as [string, string[]][]) early.set(prev[0], new Set(prev[1]));
  let refused: Error | null = null;
  for (const coin of winners.slice(0, WALLETS.findPerRun)) {
    // walk back to the coin's first transactions (at most 15 pages of 1000)
    let before: string | undefined;
    let page: { signature: string; err?: unknown }[] = [];
    try {
      for (let k = 0; k < 15; k++) {
        page = await rpc(ctx, 'getSignaturesForAddress', [coin.mint, before ? { before, limit: 1000 } : { limit: 1000 }], true);
        if (page.length < 1000) break;
        before = page[page.length - 1]!.signature;
      }
    } catch (e) {
      // the node refused: this coin and the rest wait for the next run, what was found so far is kept
      refused = e as Error;
      break;
    }
    done.add(coin.mint);
    if (page.length >= 1000) continue;
    const first = page.filter((s) => !s.err).reverse().slice(0, 60);
    for (const s of first) {
      const tx = await getTx(ctx, s.signature).catch(() => null);
      const who = signerOf(tx);
      const sw = who ? parseSwap(tx, who) : null;
      if (sw && sw.side === 'buy' && sw.mint === coin.mint && sw.sol >= 0.2) (early.get(who!) ?? early.set(who!, new Set()).get(who!)!).add(coin.mint);
    }
  }
  ctx.state.set('pulse.wallets.scanned', JSON.stringify([...done].slice(-500)));
  ctx.state.set('pulse.wallets.early', JSON.stringify([...early].map(([w, s]) => [w, [...s]]).slice(-3000)));
  let added = 0;
  for (const [w, coins] of early) {
    if (coins.size < 2 || found + added >= WALLETS.maxFound) continue;
    const r = db.prepare("INSERT OR IGNORE INTO pulse_wallets (address, label, source, status, added_at, why) VALUES (?, ?, 'found', 'watch', ?, ?)").run(w, `ранний в ${coins.size} взлётах`, nowIso(ctx.clock), `найден: среди первых покупателей ${coins.size} монет, выросших ×3+`);
    added += r.changes;
  }
  if (refused && !added) ctx.log.warn(`pulse: поиск кандидатов прерван — ${refused.message}; продолжит в следующий раз`);
  return added;
}

// ── the board ───────────────────────────────────────────────────────────────

export interface WalletsBoard {
  helius: { key: boolean; usedToday: number };
  wallets: { address: string; label: string; source: string; status: string; addedAt: string; syncedAt: string | null; why: string; card: WalletCard | null }[];
  copies: { wallet: string; label: string; mint: string; symbol: string | null; openedAt: number; gap: number; ret: number | null; status: string; reason: string }[];
}

export function walletsBoard(ctx: AppContext): WalletsBoard {
  const db = ctx.db;
  const use = ctx.state.get('pulse.helius.use');
  const today = ctx.clock.now().toISOString().slice(0, 10);
  const u = use ? (JSON.parse(use) as { day: string; n: number }) : null;
  const wallets = (db.prepare("SELECT * FROM pulse_wallets ORDER BY CASE status WHEN 'copy' THEN 0 WHEN 'watch' THEN 1 ELSE 2 END, added_at DESC").all() as WalletRow[]).map((w) => {
    let card: WalletCard | null = null;
    try {
      const c = JSON.parse(w.card) as WalletCard;
      card = typeof c.swaps === 'number' ? c : null;
    } catch {
      card = null;
    }
    return { address: w.address, label: w.label, source: w.source, status: w.status, addedAt: w.added_at, syncedAt: w.synced_at, why: w.why, card };
  });
  const copies = db
    .prepare(
      `SELECT c.wallet, w.label, c.mint, t.symbol, c.opened_at AS openedAt, c.gap_pct AS gap, c.ret_pct AS ret, c.status, c.reason
       FROM pulse_wallet_copies c LEFT JOIN pulse_wallets w ON w.address = c.wallet LEFT JOIN pulse_tokens t ON t.mint = c.mint
       ORDER BY COALESCE(c.closed_at, c.opened_at) DESC LIMIT 40`,
    )
    .all() as WalletsBoard['copies'];
  return { helius: { key: ctx.secrets.get('pulse.helius') !== null, usedToday: u && u.day === today ? u.n : 0 }, wallets, copies };
}

/**
 * The addresses in what was pasted: bare addresses or links (gmgn.ai/sol/address/…, solscan.io/account/…,
 * birdeye.so/profile/…), one or many, separated by anything (the owner pastes from GMGN).
 */
export function addressesIn(text: string): string[] {
  const out: string[] = [];
  for (const part of text.split(/[\s,;]+/)) {
    const found = part.match(/[1-9A-HJ-NP-Za-km-z]{32,44}/g) ?? [];
    const a = found.reverse().find(isAddress);
    if (a && !out.includes(a)) out.push(a);
  }
  return out;
}

/**
 * Wallets with their names: entries split by «;» or new lines; an entry with one address takes the rest of
 * its words as the name («CAsJ… til; 4g73… gr3g»), an entry with several gets none.
 */
export function walletsIn(text: string): { address: string; label: string }[] {
  const out: { address: string; label: string }[] = [];
  for (const entry of text.split(/[;\r\n]+/)) {
    const list = addressesIn(entry);
    const label =
      list.length === 1
        ? entry
            .split(/\s+/)
            .filter((w) => !/[1-9A-HJ-NP-Za-km-z]{32,44}/.test(w) && !/^https?:/i.test(w))
            .join(' ')
            .replace(/^[\s,|·—–-]+|[\s,|·—–-]+$/g, '')
            .slice(0, 60)
        : '';
    for (const address of list) if (!out.some((x) => x.address === address)) out.push({ address, label });
  }
  return out;
}

export function walletAdd(ctx: AppContext, text: string, label: string): WalletsBoard {
  const list = walletsIn(text);
  if (!list.length) throw new Error('не вижу адреса кошелька Solana — вставь адрес или ссылку на кошелёк (GMGN, Solscan, Birdeye)');
  const ins = ctx.db.prepare("INSERT INTO pulse_wallets (address, label, source, status, added_at) VALUES (?, ?, 'manual', 'watch', ?) ON CONFLICT(address) DO UPDATE SET label = CASE WHEN excluded.label <> '' THEN excluded.label ELSE label END, status = CASE WHEN status = 'paused' THEN 'watch' ELSE status END");
  for (const w of list) ins.run(w.address, (w.label || (list.length === 1 ? label : '')).trim().slice(0, 60), nowIso(ctx.clock));
  return walletsBoard(ctx);
}
