import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { WALLETS, addressesIn, parseSwap, priceSane, walletsIn, walletAdd, walletCard, walletsBoard, walletsStep, type Swap } from './wallets';

let app: TestApp;
afterEach(() => app?.close());
// no queue between Helius calls in tests
WALLETS.heliusGapMs = 0;

const W = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU';
const MINT = 'Ar1v8Bv7kn3cm3cWFwGnGGG6WoxGcm9Ey8nyy4ifpump';
const WSOL = 'So11111111111111111111111111111111111111112';
const tok = (owner: string, mint: string, amt: number) => ({ owner, mint, uiTokenAmount: { uiAmountString: String(amt) } });
/** a swap transaction as the RPC answers it: `owner` pays `sol` for `tokens` (negative: sells) */
const swapTx = (sig: string, owner: string, sol: number, tokens: number, at: number, opts: { wsol?: boolean; fresh?: boolean } = {}) => ({
  blockTime: Math.round(at / 1000),
  transaction: { signatures: [sig], message: { accountKeys: [{ pubkey: owner, signer: true }, { pubkey: 'Pool111111111111111111111111111111111111111', signer: false }] } },
  meta: {
    err: null,
    fee: 5000,
    preBalances: [10e9, 1e9],
    postBalances: [10e9 - (opts.wsol ? 0 : sol * 1e9) - 5000 - (opts.fresh ? 2039280 : 0), 1e9],
    preTokenBalances: [...(opts.fresh ? [] : [tok(owner, MINT, 1000)]), ...(opts.wsol ? [tok(owner, WSOL, 5)] : [])],
    postTokenBalances: [tok(owner, MINT, (opts.fresh ? 0 : 1000) + tokens), ...(opts.wsol ? [tok(owner, WSOL, 5 - sol)] : [])],
  },
});

describe('wallets', () => {
  it('takes addresses from links and lists, as pasted from GMGN, Solscan or Birdeye', () => {
    const A = 'BxVqJPipyk7Qk9izLny8pwZEMneocz6dzQsWGmiuViSh',
      B = '4vw54BmAogeRV3vPKWyFet5yf8DTLcREzdSzx4rw9Ud9';
    expect(addressesIn(`https://gmgn.ai/sol/address/${A}`)).toEqual([A]);
    expect(addressesIn(`https://solscan.io/account/${B}?cluster=mainnet
${A}, ${A}`)).toEqual([B, A]);
    expect(addressesIn('hello world')).toEqual([]);
    expect(walletsIn(`${A} til; https://gmgn.ai/sol/address/${B} GMGN #6`)).toEqual([
      { address: A, label: 'til' },
      { address: B, label: 'GMGN #6' },
    ]);
    expect(walletsIn(`${A} ${B}`)).toEqual([
      { address: A, label: '' },
      { address: B, label: '' },
    ]);
  });

  it('past the daily Helius limit the reads go to the public node, the key is spared', async () => {
    app = createTestApp({ now: '2026-11-30T12:00:00Z', modules: ['pulse'] });
    app.ctx.secrets.set('pulse.helius', 'k');
    app.ctx.state.set('pulse.helius.use', JSON.stringify({ day: '2026-11-30', n: WALLETS.heliusDay }));
    const urls: string[] = [];
    app.http.handler = async (url) => {
      urls.push(String(url));
      return Response.json({ result: [] });
    };
    walletAdd(app.ctx, W, '');
    await walletsStep(app.ctx);
    expect(urls.length).toBeGreaterThan(0);
    expect(urls.every((u) => !u.includes('helius'))).toBe(true);
  });

  it('reads a buy and a sell from the balances, the fee and the new account aside; a coin for a coin is not a swap', () => {
    const t0 = Date.parse('2026-11-30T12:00:00Z');
    const buy = parseSwap(swapTx('s1', W, 0.5, 5000, t0, { fresh: true }), W)!;
    expect(buy).toMatchObject({ side: 'buy', mint: MINT, tokens: 5000 });
    expect(buy.sol).toBeCloseTo(0.5, 6);
    expect(buy.price).toBeCloseTo(0.0001, 9);
    const viaWsol = parseSwap(swapTx('s2', W, 1, 8000, t0, { wsol: true }), W)!;
    expect(viaWsol.sol).toBeCloseTo(1, 6);
    const sell = parseSwap(swapTx('s3', W, -0.7, -5000, t0), W)!;
    expect(sell).toMatchObject({ side: 'sell' });
    expect(sell.sol).toBeCloseTo(0.7, 6);
    const coinForCoin = swapTx('s4', W, 0, 100, t0);
    coinForCoin.meta.postTokenBalances.push(tok(W, 'Other1111111111111111111111111111111111111', -50));
    coinForCoin.meta.preTokenBalances.push(tok(W, 'Other1111111111111111111111111111111111111', 0));
    expect(parseSwap(coinForCoin, W)).toBeNull();
  });

  it('the card finds the traps: unsold bags, one coin, own launches, a bot, a whale', () => {
    const now = Date.parse('2026-11-30T12:00:00Z');
    const s = (mint: string, side: 'buy' | 'sell', sol: number, at: number, fee = 0.0001): Swap => ({ sig: `${mint}${side}${at}`, wallet: W, mint, side, sol, tokens: 1000, price: sol / 1000, feeSol: fee, at });
    // a bot: in and out within seconds, every time
    const bot = Array.from({ length: 8 }, (_, k) => [s(`m${k}`, 'buy', 0.5, now - 3_600_000 + k * 60_000), s(`m${k}`, 'sell', 0.55, now - 3_600_000 + k * 60_000 + 4000)]).flat();
    expect(walletCard(bot, [], now).traps.join(' ')).toMatch(/бот/);
    // 100 % win on what it sold, but the bags it never sold are most of it
    const bags = [...Array.from({ length: 3 }, (_, k) => [s(`w${k}`, 'buy', 1, now - 5 * 86_400_000), s(`w${k}`, 'sell', 2, now - 4 * 86_400_000)]).flat(), ...Array.from({ length: 6 }, (_, k) => s(`b${k}`, 'buy', 1, now - 3 * 86_400_000))];
    const c = walletCard(bags, [], now);
    expect(c.winRate).toBe(100);
    expect(c.honestWin).toBeLessThan(40);
    expect(c.traps.join(' ')).toMatch(/без непроданных/);
    // sells of coins it never bought: its own launches
    const dev = [...Array.from({ length: 4 }, (_, k) => s(`d${k}`, 'sell', 5, now - 43_200_000)), ...Array.from({ length: 6 }, (_, k) => [s(`x${k}`, 'buy', 1, now - 2 * 86_400_000), s(`x${k}`, 'sell', 1.2, now - 86_400_000)]).flat()];
    expect(walletCard(dev, [], now).traps.join(' ')).toMatch(/свои запуски/);
    // sells in the first day of what we read: bought before we looked, not its own launches
    const edge = [...Array.from({ length: 4 }, (_, k) => s(`e${k}`, 'sell', 5, now - 2 * 86_400_000 + 3_600_000)), ...Array.from({ length: 6 }, (_, k) => [s(`x${k}`, 'buy', 1, now - 2 * 86_400_000), s(`x${k}`, 'sell', 1.2, now - 86_400_000)]).flat()];
    expect(walletCard(edge, [], now).traps.join(' ')).not.toMatch(/свои запуски/);
    // a sell before the first buy we saw does not make a negative hold; three closed coins are a caution, not a trap
    const few = [s('f0', 'sell', 1, now - 3 * 86_400_000), ...Array.from({ length: 3 }, (_, k) => [s(`f${k}`, 'buy', 1, now - 2 * 86_400_000), s(`f${k}`, 'sell', 1.3, now - 2 * 86_400_000 + 3_600_000)]).flat()];
    const fc = walletCard(few, [], now);
    expect(fc.medianHoldS).toBeGreaterThan(0);
    expect(fc.traps.join(' ')).toMatch(/выборка мала/);
    expect(fc.verdict).toBe('watch');
    // a whale buying 50 SOL at a time
    const whale = Array.from({ length: 6 }, (_, k) => [s(`h${k}`, 'buy', 50, now - 2 * 86_400_000 + k * 3_600_000), s(`h${k}`, 'sell', 60, now - 86_400_000 + k * 3_600_000)]).flat();
    expect(walletCard(whale, [], now).traps.join(' ')).toMatch(/кит/);
  });

  it('three more traps (05.12): flips in minutes for its copiers, buys every new coin, has gone quiet', () => {
    const now = Date.parse('2026-12-05T12:00:00Z');
    const s = (mint: string, side: 'buy' | 'sell', sol: number, at: number): Swap => ({ sig: `${mint}${side}${at}`, wallet: W, mint, side, sol, tokens: 1000, price: sol / 1000, feeSol: 0.0001, at });
    // in, and out 2–3 minutes later, coin after coin: it earns on those who copy it
    const flipper = Array.from({ length: 8 }, (_, k) => [s(`f${k}`, 'buy', 0.5, now - 3_600_000 * (k + 1)), s(`f${k}`, 'sell', 0.6, now - 3_600_000 * (k + 1) + 150_000)]).flat();
    const fc = walletCard(flipper, [], now);
    expect(fc.flipShare).toBe(100);
    expect(fc.traps.join(' ')).toMatch(/зарабатывает на тех, кто его копирует/);
    // seconds are a bot, not a flipper: one trap, not two
    expect(fc.traps.join(' ')).not.toMatch(/бот/);
    // 30 new coins a day for two days: one early win among them says nothing
    const spray = [0, 1].flatMap((d) =>
      Array.from({ length: 30 }, (_, k) => [s(`p${d}_${k}`, 'buy', 0.2, now - (d + 1) * 86_400_000 + k * 60_000), s(`p${d}_${k}`, 'sell', 0.25, now - (d + 1) * 86_400_000 + k * 60_000 + 7_200_000)]).flat(),
    );
    const sc = walletCard(spray, [], now);
    expect(sc.coinsPerDay).toBe(30);
    expect(sc.traps.join(' ')).toMatch(/новых монет в день/);
    // nothing for ten days: nothing to copy
    const idle = Array.from({ length: 6 }, (_, k) => [s(`i${k}`, 'buy', 1, now - 12 * 86_400_000), s(`i${k}`, 'sell', 1.4, now - 10 * 86_400_000)]).flat();
    const ic = walletCard(idle, [], now);
    expect(ic.idleDays).toBe(10);
    expect(ic.traps.join(' ')).toMatch(/неактивен/);
    expect(ic.verdict).toBe('trap');
    // a calm, choosy, living wallet: none of the three
    const calm = Array.from({ length: 6 }, (_, k) => [s(`c${k}`, 'buy', 1, now - 2 * 86_400_000 + k * 3_600_000), s(`c${k}`, 'sell', 1.5, now - 86_400_000 + k * 3_600_000)]).flat();
    expect(walletCard(calm, [], now).traps.join(' ')).not.toMatch(/копирует|новых монет|неактивен/);
  });

  it('the old wrong copies leave the count within the table\'s rule (025: a status the table refuses stopped REVERSE)', () => {
    app = createTestApp({ now: '2026-12-23T12:00:00Z', modules: ['pulse'] });
    const db = app.ctx.db;
    const put = db.prepare("INSERT INTO pulse_wallet_copies (wallet, mint, target_sig, target_price, opened_at, entry, gap_pct, size_sol, status, ret_pct, reason) VALUES ('w', ?, ?, 1, 1, 1, ?, 0.5, ?, ?, 'x')");
    put.run('a', 's1', -99.9, 'closed', 127196.8);
    put.run('b', 's2', 950, 'open', null);
    put.run('c', 's3', 20, 'closed', -12);
    db.exec(readFileSync(join(__dirname, 'migrations', '025_wallet_copy_sanity.sql'), 'utf8'));
    const rows = db.prepare('SELECT mint, status, ret_pct AS ret FROM pulse_wallet_copies ORDER BY mint').all();
    expect(rows).toEqual([
      { mint: 'a', status: 'closed', ret: null },
      { mint: 'b', status: 'closed', ret: null },
      { mint: 'c', status: 'closed', ret: -12 },
    ]);
  });

  it('a copy price ten times off the wallet is a swap read wrong, not a fill (23.12: +30 000 % «copies»)', () => {
    expect(priceSane(0.00012, 0.0001)).toBe(true);
    expect(priceSane(0.00005, 0.0001)).toBe(true);
    // a thousand times below the wallet three seconds later, and ten times above: neither is a price anyone got
    expect(priceSane(1.17e-10, 3.68e-7)).toBe(false);
    expect(priceSane(0.001, 0.0001)).toBe(false);
    expect(priceSane(0, 0.0001)).toBe(false);
  });

  it('watches a wallet: the first look reads its past, a fresh buy gets a copy 3 s later at the next swap, its sell closes it', async () => {
    app = createTestApp({ now: '2026-11-30T12:00:00Z', modules: ['pulse'] });
    const now = app.ctx.clock.now().getTime();
    const OTHER = 'Buyer1111111111111111111111111111111111111';
    const txs: Record<string, unknown> = {
      old1: swapTx('old1', W, 0.5, 5000, now - 3 * 86_400_000, { fresh: true }),
      old2: swapTx('old2', W, -0.8, -5000, now - 2 * 86_400_000),
      // the fresh buy, another trader 1 s later (too soon for a copy), and 5 s later (the copy's price: +20 % dearer)
      buy: swapTx('buy', W, 1, 10_000, now - 60_000, { fresh: true }),
      o1: swapTx('o1', OTHER, 0.1, 1000, now - 59_000, { fresh: true }),
      // 4 s later a swap read wrong (a thousand times cheaper): passed over for the next one
      oBad: swapTx('oBad', OTHER, 0.0001, 1000, now - 56_000, { fresh: true }),
      o2: swapTx('o2', OTHER, 0.12, 1000, now - 55_000, { fresh: true }),
      sell: swapTx('sell', W, -2, -10_000, now - 20_000),
      o3: swapTx('o3', OTHER, -0.18, -1000, now - 15_000),
    };
    let stage = 0;
    app.http.handler = async (_url, init) => {
      const { method, params } = JSON.parse(String(init?.body)) as { method: string; params: [string, { until?: string }] };
      if (method === 'getTransaction') return Response.json({ result: txs[params[0]] ?? null });
      const [addr, opt] = params;
      const sigs = (names: string[]) => names.map((n) => ({ signature: n, blockTime: (txs[n] as { blockTime: number }).blockTime, err: null }));
      if (addr === W) return Response.json({ result: stage === 0 ? sigs(['old2', 'old1']) : opt.until === 'old2' ? sigs(['buy']) : sigs(['sell']) });
      if (addr === MINT) return Response.json({ result: opt.until === 'buy' ? sigs(['o3', 'sell', 'o2', 'oBad', 'o1']) : sigs(['o3']) });
      return Response.json({ result: [] });
    };
    walletAdd(app.ctx, W, 'тест');
    await walletsStep(app.ctx); // the past: two swaps, no copies
    let b = walletsBoard(app.ctx);
    expect(b.wallets[0]!.card).toMatchObject({ swaps: 2, closed: 1 });
    expect(b.copies).toHaveLength(0);
    stage = 1;
    await walletsStep(app.ctx); // the fresh buy → a copy at o2's price
    b = walletsBoard(app.ctx);
    expect(b.copies).toHaveLength(1);
    expect(b.copies[0]!.gap).toBeCloseTo(20, 0);
    stage = 2;
    await walletsStep(app.ctx); // the sell → the copy leaves at o3's price
    b = walletsBoard(app.ctx);
    expect(b.copies[0]).toMatchObject({ status: 'closed' });
    // entered at 0.00012, left at 0.00018, 1 % each way and two priority fees: about +46 %
    expect(b.copies[0]!.ret!).toBeGreaterThan(40);
    expect(b.copies[0]!.ret!).toBeLessThan(50);
  });
});
