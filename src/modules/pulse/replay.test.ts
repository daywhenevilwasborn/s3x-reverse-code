import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { exitOf, netPnl, packCandles, playStrategy, signalOf, strategyById, STRATEGIES, unpackCandles, VARIANTS, verdictOf, type Story, type Strategy, type StrategyResult } from './backtest';
import { liveSignal, type LiveCoin } from './live';
import { checklist, scoreOf } from './checklist';
import { pulseContract } from './contract';
import { statsOf } from './paper';
import { applyRisk, riskSize } from './risk';
import type { Candle, SafetyReport } from './sources';

let app: TestApp;
afterEach(() => app?.close());

const T0 = Date.parse('2026-11-28T10:00:00Z');
const STEP = 5 * 60_000;
const FR = { feePct: 1, haircutPct: 1.5, prioritySol: 0.0005 };

/** candles from a list of closes: each opens at the previous close, a 1% wick both ways */
function path(closes: number[], vol = 2_000, start = T0): Candle[] {
  let prev = closes[0]!;
  return closes.map((c, i) => {
    const o = i ? prev : c;
    prev = c;
    return { t: start + i * STEP, o, h: Math.max(o, c) * 1.01, l: Math.min(o, c) * 0.99, c, v: vol };
  });
}
const safety = (over: Partial<SafetyReport> = {}): SafetyReport => ({
  holders: 400,
  top10Pct: 18,
  top1Pct: 3,
  top2Pct: 2.5,
  devPct: 0.5,
  insiderPct: 4,
  linkedPct: 0,
  linkedNetworks: 0,
  mintAuthority: false,
  freezeAuthority: false,
  rugged: false,
  risks: [],
  launchpad: 'Pump.Fun',
  ...over,
});
const check = (at: number, over: Partial<SafetyReport> = {}) => {
  const rules = checklist({ safety: safety(over), dexPaid: true, buysH1: 80, sellsH1: 40 });
  return { at, score: scoreOf(rules, false), rules, rugged: false };
};
const story = (id: number, candles: Candle[], checks: Story['checks'] = [], over: Partial<Story> = {}): Story => ({
  id,
  symbol: `S${id}`,
  born: candles[0]!.t,
  coversTo: candles[0]!.t + 24 * 3_600_000,
  candles,
  supply: 1e9,
  checks,
  liqAt: () => 50_000,
  ...over,
});
const plain: Strategy = { id: 't', name: 't', about: '', entry: { minAgeMin: 0, maxAgeMin: 10_000 }, tp: 100, sl: 40, holdMin: 120 };

describe('risk by volume', () => {
  it('sizes a position by what the account can lose, not by how sure anyone is', () => {
    expect(riskSize(10, 40)).toBeCloseTo(0.2, 6); // a rug may take all of it: 2% of the account
    expect(riskSize(10, 90)).toBeCloseTo(0.1 / 0.98, 6); // a wide stop: the loss at the stop rules
    expect(riskSize(10, null)).toBeCloseTo(0.1, 6); // no stop: the whole position is the risk
    expect(riskSize(0, 40)).toBe(0);
  });

  it('cuts to the room left, stops a bad day, refuses what does not fit', () => {
    const base = { equitySol: 10, openCostSol: 0, dayPnlSol: 0 };
    expect(applyRisk(5, 40, base, 0.05)).toMatchObject({ sizeSol: 0.2 });
    expect(applyRisk(5, 40, base, 0.05).why).toContain('урезано');
    expect(applyRisk(0.1, 40, base, 0.05)).toEqual({ sizeSol: 0.1, why: null });
    const full = applyRisk(1, 40, { ...base, openCostSol: 0.95 }, 0.05);
    expect(full.sizeSol).toBeCloseTo(0.05, 6);
    expect(full.why).toContain('10%');
    expect(applyRisk(1, 40, { ...base, openCostSol: 1 }, 0.05)).toMatchObject({ sizeSol: 0 });
    const stopped = applyRisk(0.1, 40, { equitySol: 9.6, openCostSol: 0, dayPnlSol: -0.4 }, 0.05);
    expect(stopped.sizeSol).toBe(0);
    expect(stopped.why).toContain('дневной стоп');
  });

  it('99 small wins and one big loss: the win rate lies, the average trade does not', () => {
    const journal = [...Array.from({ length: 99 }, (_, i) => ({ pnlSol: 0.01, pnlPct: 5, exitReason: 'тейк', closedAt: `a${i}` })), { pnlSol: -5, pnlPct: -100, exitReason: 'раг', closedAt: 'z' }];
    const s = statsOf(journal, 10);
    expect(s.winRate).toBe(99);
    expect(s.expectancySol).toBeLessThan(0);
    expect(s.worstSol).toBe(-5);
    // the loss came when the account held 10.99 SOL
    expect(s.worstPctOfEquity).toBeCloseTo((5 / 10.99) * 100, 0);
    expect(s.payoff).toBeCloseTo(0.002, 3);
    expect(s.breakEvenWinRate).toBeGreaterThan(99);
  });
});

describe('the replay', () => {
  it('exits at the take-profit, the stop, a crash candle\'s low, the time, or half the price when trading died', () => {
    const tp = exitOf(plain, story(1, path([1, 1, 1.2, 1.5, 2.2, 2.5])), 1);
    expect(tp).toMatchObject({ reason: 'тейк', mult: 2 });
    const sl = exitOf(plain, story(2, path([1, 1, 0.9, 0.7, 0.55])), 1);
    expect(sl.reason).toBe('стоп');
    expect(sl.mult).toBeCloseTo(0.6, 6);
    const rug = exitOf(plain, story(3, path([1, 1, 1, 0.02])), 1);
    expect(rug.reason).toBe('обвал');
    expect(rug.mult).toBeLessThan(0.05);
    const flat = exitOf(plain, story(4, path(Array.from({ length: 40 }, () => 1))), 1);
    expect(flat).toMatchObject({ reason: 'время', mult: 1 });
    const died = exitOf(plain, story(5, path([1, 1, 1])), 1);
    expect(died).toMatchObject({ reason: 'торги затихли', mult: 0.5 });
    const young = exitOf(plain, story(6, path([1, 1, 1.1]), [], { coversTo: T0 + 20 * 60_000 }), 1);
    expect(young.reason).toBe('конец данных');
  });

  it('enters only on what was known then: after the first check, never on a hard red flag', () => {
    const s = STRATEGIES.find((x) => x.id === 'checklist')!;
    const cs = path(Array.from({ length: 30 }, (_, i) => 1 + i * 0.01));
    expect(signalOf(s, story(1, cs))).toBeNull(); // never checked
    const k = signalOf(s, story(2, cs, [check(T0 + 22 * 60_000)]));
    expect(k).not.toBeNull();
    // the fill candle (the one after the signal) is the one the check came in, or later — never a fill before it
    expect(cs[k!]!.t + 2 * STEP).toBeGreaterThan(T0 + 22 * 60_000);
    expect(signalOf(s, story(3, cs, [check(T0 + 10 * 60_000, { devPct: 30 })]))).toBeNull();
    const rnd = STRATEGIES.find((x) => x.id === 'random')!;
    const a = signalOf(rnd, story(4, cs), () => 0.5);
    expect(a).toBe(signalOf(rnd, story(4, cs), () => 0.5));
  });

  it('costs eat a thin coin: a round trip at the same price loses fees, haircut and impact', () => {
    const thin = netPnl(0.5, 1, 5_000, 200, FR);
    const deep = netPnl(0.5, 1, 500_000, 200, FR);
    expect(thin).toBeLessThan(deep);
    expect(deep / 0.5).toBeCloseTo(-0.05, 1);
  });

  it('plays a strategy on one account under the risk rules: even a rug costs about 2% of it', () => {
    const s = STRATEGIES.find((x) => x.id === 'checklist')!;
    const at = (h: number) => T0 + h * 3_600_000;
    const win = story(1, path([1, 1, 1.1, 1.4, 1.8, 2.3, 2.4], 3_000, at(0)), [check(at(0) + 5 * 60_000)]);
    const lose = story(2, path([1, 1, 0.9, 0.7, 0.5, 0.5], 3_000, at(1)), [check(at(1) + 5 * 60_000)]);
    const rug = story(3, path([1, 1, 1, 0.01, 0.01], 3_000, at(2)), [check(at(2) + 5 * 60_000)]);
    const r = playStrategy(s, [win, lose, rug], { startSol: 10, solUsd: 200, fr: FR });
    expect(r.signals).toBe(3);
    expect(r.trades).toBe(3);
    expect(r.exits).toMatchObject({ тейк: 1, стоп: 1, обвал: 1 });
    expect(r.stats.worstPctOfEquity!).toBeLessThan(2.2);
    expect(r.stats.expectancySol).not.toBeNull();
    expect(r.flat.n).toBe(3);
  });

  it('keeps candles small and gives them back as they were', () => {
    const cs = path([0.000012, 0.000015, 0.0000099]);
    const { p0, data } = packCandles(cs, T0);
    const back = unpackCandles(data, T0, p0);
    expect(back).toHaveLength(3);
    expect(back[2]!.c).toBeCloseTo(0.0000099, 10);
    expect(back[1]!.t).toBe(T0 + STEP);
  });
});

describe('history in the collector', () => {
  const POOL = 'PoolHist1111111111111111111111111111111111';
  const ohlcv = (cs: Candle[]) => ({ data: { attributes: { ohlcv_list: [...cs].reverse().map((c) => [c.t / 1000, c.o, c.h, c.l, c.c, c.v]) } } });

  it('reads a ripe coin\'s candles, replays the strategies on them and keeps the report', async () => {
    app = createTestApp({ now: '2026-11-28T13:00:00Z', modules: ['pulse'] });
    const born = Date.parse('2026-11-28T10:00:00Z');
    const rules = checklist({ safety: safety(), dexPaid: true, buysH1: 80, sellsH1: 40 });
    const id = Number(
      app.ctx.db
        .prepare(
          `INSERT INTO pulse_tokens (mint, symbol, pool, dex, stage, found_via, created_at, first_seen_at, updated_at, price_usd, mcap_usd, vol_h24, checklist, score, checked_at)
           VALUES ('Mint1111111111111111111111111111111111111', 'HIST', ?, 'pump-fun', 'final', 'new-pools', ?, ?, ?, 0.00004, 40000, 90000, ?, ?, ?)`,
        )
        .run(POOL, new Date(born).toISOString(), new Date(born).toISOString(), new Date(born).toISOString(), JSON.stringify(rules), scoreOf(rules, false), new Date(born + 6 * 60_000).toISOString()).lastInsertRowid,
    );
    app.ctx.db.prepare('INSERT INTO pulse_checks (token_id, at, score, checklist) VALUES (?, ?, ?, ?)').run(id, new Date(born + 6 * 60_000).toISOString(), scoreOf(rules, false), JSON.stringify(rules));
    const cs = path([0.00004, 0.00004, 0.000045, 0.00006, 0.00009, 0.0001, 0.00008, 0.00007], 4_000, born);
    app.http.handler = (url) => (url.includes(`/pools/${POOL}/ohlcv/`) ? Response.json(ohlcv(cs)) : new Response('nope', { status: 404 }));
    const pulse = app.client(pulseContract);
    await pulse.collect();
    const row = app.ctx.db.prepare('SELECT candles, covers_h, max_mult, supply FROM pulse_candles WHERE token_id = ?').get(id) as { candles: number; covers_h: number; max_mult: number; supply: number };
    expect(row).toMatchObject({ candles: 8, covers_h: 3 });
    expect(row.max_mult).toBeCloseTo(2.525, 2);
    expect(row.supply).toBeCloseTo(1e9, -3);
    const calls = app.http.calls.filter((c) => c.url.includes('/ohlcv/')).length;
    expect(calls).toBe(1);

    const rep = await pulse.replayRun();
    expect(rep.tokens).toBe(1);
    const cl = rep.strategies.find((s) => s.id === 'checklist')!;
    expect(cl.trades).toBe(1);
    expect(cl.exits['тейк']).toBe(1);
    expect(rep.global.n).toBe(1);
    const h = await pulse.replay();
    expect(h.coverage.tokens).toBe(1);
    expect(h.report?.tokens).toBe(1);

    // read again only when the coin is a day old
    await pulse.collect();
    expect(app.http.calls.filter((c) => c.url.includes('/ohlcv/')).length).toBe(calls);
  });

  it('a slow rugcheck answer for one coin does not block the queue', async () => {
    app = createTestApp({ now: '2026-11-28T13:00:00Z', modules: ['pulse'] });
    const put = app.ctx.db.prepare(
      `INSERT INTO pulse_tokens (mint, symbol, stage, first_seen_at, updated_at, created_at, vol_h1, vol_h24) VALUES (?, ?, 'new', '2026-11-28T12:00:00.000Z', '2026-11-28T12:00:00.000Z', '2026-11-28T12:00:00.000Z', ?, 9000)`,
    );
    const slow = Number(put.run('SlowMint1111111111111111111111111111111111', 'SLOW', 9_000).lastInsertRowid);
    const fine = Number(put.run('FineMint1111111111111111111111111111111111', 'FINE', 8_000).lastInsertRowid);
    app.http.handler = (url) => {
      if (url.includes('rugcheck') && url.includes('SlowMint')) throw new Error('The operation was aborted due to timeout');
      if (url.includes('rugcheck'))
        return Response.json({ token: { supply: 1e9, decimals: 6, mintAuthority: null, freezeAuthority: null }, creatorBalance: 0, totalHolders: 300, rugged: false, topHolders: [{ address: 'h', owner: 'w', pct: 2 }] });
      return new Response('nope', { status: 404 });
    };
    await app.client(pulseContract).collect();
    const row = (id: number) => app.ctx.db.prepare('SELECT checklist, checked_at FROM pulse_tokens WHERE id = ?').get(id) as { checklist: string | null; checked_at: string | null };
    expect(row(fine).checklist).not.toBeNull();
    expect(row(slow)).toMatchObject({ checklist: null });
    expect(row(slow).checked_at).not.toBeNull();
    expect((app.ctx.db.prepare('SELECT COUNT(*) AS n FROM pulse_checks WHERE token_id = ?').get(fine) as { n: number }).n).toBe(1);
  });
});

describe('admission: only what the history proved trades the demo', () => {
  const res = (over: Partial<StrategyResult> = {}): StrategyResult =>
    ({ id: 'x', baseline: false, signals: 60, stats: { expectancySol: 0.01 }, ...over }) as unknown as StrategyResult;
  const many = (n: number, v: number) => Array.from({ length: n }, () => v);
  it('admits a strategy in plus on old coins and on fresh ones, better than chance; refuses the rest with the reason', () => {
    expect(verdictOf(res(), many(42, 8), many(18, 4), 1).ok).toBe(true);
    expect(verdictOf(res({ signals: 10 }), many(7, 8), many(3, 4), 1).text).toMatch(/мало данных/);
    expect(verdictOf(res(), many(42, 2), many(18, 4), 1).text).toBe('не лучше случайного входа');
    expect(verdictOf(res(), many(42, 8), many(18, -3), 1).text).toBe('не подтвердилась на свежих монетах');
    expect(verdictOf(res({ stats: { expectancySol: -0.01 } as StrategyResult['stats'] }), many(42, 8), many(18, 4), 1).text).toMatch(/правилами риска/);
    expect(verdictOf(res({ baseline: true }), many(42, 8), many(18, 4), 1).ok).toBe(false);
  });
  it('the live entry holds only when every part of the strategy holds now', () => {
    const s = strategyById('em-m30-tp80-sl15')!;
    const coin = (over: Partial<LiveCoin> = {}): LiveCoin => ({ id: 1, symbol: 'A', ageMin: 30, volH1: 9_000, mcapUsd: 40_000, score: null, rules: [], checked: false, rugged: false, move: () => 45, ...over });
    expect(liveSignal(s, coin())).toBeNull();
    expect(liveSignal(s, coin({ move: () => 10 }))).toMatch(/вне/);
    expect(liveSignal(s, coin({ move: () => null }))).toMatch(/нет цены/);
    expect(liveSignal(s, coin({ ageMin: 200 }))).toMatch(/возраст/);
    expect(liveSignal(s, coin({ volH1: 100 }))).toMatch(/объём/);
    expect(liveSignal(STRATEGIES.find((x) => x.id === 'random')!, coin())).toMatch(/эталон/);
    expect(VARIANTS.length).toBeGreaterThan(10);
  });
});
