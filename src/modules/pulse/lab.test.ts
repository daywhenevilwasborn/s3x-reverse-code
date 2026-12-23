import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { cleanCandles, exitOf, flatPcts, liqPoints, LIQ_UNKNOWN, forwardTrades, liqAsOf, loadStories, mulberry32, signalOf, withLastTrade, type Story, type Strategy } from './backtest';
import { LAB, labAdmitted, labBoard, labForward, labRejudge, labStep, luckBar, pctStats } from './lab';
import { cross, genomeId, mutate, P, randomGenome, toStrategy, type Genome } from './lab-genome';
import { liveSignal, type LiveCoin } from './live';
import { liquidityPulled, markShadow, openShadow, shadowExit } from './shadow';
import type { Candle } from './sources';
import { inSession, solTrendAt } from './regime';

let app: TestApp;
afterEach(() => app?.close());

const T0 = Date.parse('2026-11-28T10:00:00Z');
const STEP = 5 * 60_000;
const FR = { feePct: 1, haircutPct: 1.5, prioritySol: 0.0005 };
function path(closes: number[], vol = 5_000): Candle[] {
  let prev = closes[0]!;
  return closes.map((c, i) => {
    const o = i ? prev : c;
    prev = c;
    return { t: T0 + i * STEP, o, h: Math.max(o, c) * 1.01, l: Math.min(o, c) * 0.99, c, v: vol };
  });
}
const story = (candles: Candle[]): Story => ({ id: 1, symbol: 'S', born: T0, coversTo: T0 + 24 * 3_600_000, candles, supply: 1e9, checks: [], liqAt: () => 50_000 });

describe('the search', () => {
  it('makes valid strategies from the building blocks, the same genome always the same id', () => {
    const rnd = mulberry32(1);
    const inRange = (g: Genome) =>
      g.age < P.age.length && g.vol < P.vol.length && g.tp < P.tp.length && g.sl < P.sl.length && g.hold < P.hold.length && g.trail < P.trail.length && g.arm < P.arm.length && (g.mcap === null || g.mcap < P.mcap.length);
    for (let i = 0; i < 300; i++) {
      const g = randomGenome(rnd);
      const m = mutate(g, rnd);
      const c = cross(g, m);
      for (const x of [g, m, c]) {
        expect(inRange(x)).toBe(true);
        const s = toStrategy(x);
        expect(s.id).toBe(genomeId(x));
        expect(s.entry.minAgeMin).toBeLessThan(s.entry.maxAgeMin);
        expect(s.name.length).toBeGreaterThan(5);
      }
    }
    const g = randomGenome(mulberry32(5));
    expect(toStrategy({ ...g }).id).toBe(toStrategy(g).id);
    // a trailing stop and no take: the description says it plainly
    const moon = toStrategy({ ...g, tp: P.tp.length - 1, trail: 2, arm: 2 });
    expect(moon.about).toContain('без тейка');
    expect(moon.about).toContain('трейлинг −25% от лучшей цены после +100%');
  });

  it('a few jackpots do not make a strategy, and more tries raise the bar', () => {
    const lottery = [...Array(98).fill(-10), 3000, 3000];
    const st = pctStats(lottery);
    expect(st.mean).toBeGreaterThan(0);
    // without the best 2% it is what it is: a loss
    expect(st.robust).toBeLessThan(0);
    expect(pctStats([5, 6, 4, 5, 7, 5]).z).toBeGreaterThan(5);
    expect(luckBar(2)).toBe(LAB.admit.zMin);
    expect(luckBar(30)).toBeGreaterThan(luckBar(5));
    expect(luckBar(1e9)).toBe(LAB.admit.zMax);
  });

  it('starts from the hand-made strategies and waits for the history', async () => {
    app = createTestApp({ now: '2026-11-29T10:00:00', modules: ['pulse'] });
    const r = await labStep(app.ctx, FR, 150, mulberry32(2));
    expect(r).toEqual({ tried: 0, shadow: 0, coins: 0 });
    const seeds = (app.ctx.db.prepare("SELECT COUNT(*) AS n FROM pulse_lab WHERE family = 'seed'").get() as { n: number }).n;
    expect(seeds).toBeGreaterThan(20);
    expect(labBoard(app.ctx, 'чек-лист', 'all', 'all').rows.length).toBeGreaterThan(0);
    expect(labBoard(app.ctx, 'нет-такого-слова', 'all', 'all').rows).toHaveLength(0);
  });
});

describe('the history, cleaner', () => {
  it('ends a story at a print nobody could trade at', () => {
    const cs = path([1, 1.2, 1.4, 1.5, 1.6]);
    cs.push({ t: T0 + 5 * STEP, o: 1.6, h: 5000, l: 1.6, c: 4000, v: 30 });
    cs.push({ t: T0 + 6 * STEP, o: 4000, h: 4000, l: 3000, c: 3000, v: 10 });
    expect(cleanCandles(cs)).toHaveLength(5);
    // a real pump on volume stays, and so does a crash
    const real = path([1, 3, 6, 0.1], 50_000);
    expect(cleanCandles(real)).toHaveLength(4);
  });

  it('a coin that died in its first minutes is in the history, and a buy at its last price is lost (23.12)', () => {
    // two candles, then nothing for the rest of the day: the coin died ten minutes after the launch
    const dead = path([1, 1.4]);
    const end = T0 + 24 * 3_600_000;
    const cs = withLastTrade(dead, end);
    expect(cs).toHaveLength(3);
    expect(cs[2]).toEqual({ t: T0 + 2 * STEP, o: 1.4, h: 1.4, l: 1.4, c: 1.4, v: 0 });
    // a coin that traded to the end of its data gets nothing more
    expect(withLastTrade(dead, T0 + 2 * STEP + 10 * 60_000)).toHaveLength(2);
    expect(withLastTrade([], end)).toEqual([]);
    // an early entry fires on its last real candle and buys at that price; the pool drained: the whole stake is gone
    const early: Strategy = { id: 'e', name: 'e', about: '', entry: { minAgeMin: 8, maxAgeMin: 15 }, tp: 50, sl: 30, holdMin: 60 };
    const st: Story = { ...story(cs), pulled: true };
    expect(signalOf(early, story(dead))).toBeNull();
    expect(signalOf(early, st)).toBe(1);
    expect(exitOf(early, st, 2)).toMatchObject({ mult: 0, reason: 'слив пула' });
    expect(flatPcts(early, [st], 150, { feePct: 1, haircutPct: 1.5, prioritySol: 0.0005 })[0]).toBeLessThan(-99);
    // not drained, only silent: the last price
    expect(exitOf(early, { ...st, pulled: false }, 2).mult).toBeCloseTo(1, 5);
  });

  it('the history never reads a coin\'s liquidity of today: the snapshots, the launch value, or a flat unknown (23.12)', () => {
    const born = '2026-11-28T10:00:00.000Z';
    // no snapshot: the launch liquidity from the moment the coin was found
    const p = liqPoints([], 80_000, born);
    expect(liqAsOf(p, T0 + 30 * 60_000, LIQ_UNKNOWN)).toBe(80_000);
    // with snapshots, the last one known at the moment: the launch value until the first, never a later one
    const q = liqPoints([{ t: T0 + 20 * 60_000, v: 5_000 }], 80_000, born);
    expect(liqAsOf(q, T0 + 2 * 60_000, LIQ_UNKNOWN)).toBe(80_000);
    expect(liqAsOf(q, T0 + 19 * 60_000, LIQ_UNKNOWN)).toBe(80_000);
    expect(liqAsOf(q, T0 + 25 * 60_000, LIQ_UNKNOWN)).toBe(5_000);
    // nothing known: the same flat value for a coin alive today and a dead one
    expect(liqAsOf(liqPoints([], null, born), T0, LIQ_UNKNOWN)).toBe(LIQ_UNKNOWN);
  });

  it('an entry filter on liquidity does not pass a pool nobody had read yet, as the learning trades do not (23.12)', () => {
    const cs: Candle[] = Array.from({ length: 6 }, (_, i) => ({ t: T0 + i * STEP, o: 1, h: 1, l: 1, c: 1, v: 1_000 }));
    const s: Strategy = { id: 'l', name: 'l', about: '', entry: { minAgeMin: 4, maxAgeMin: 30, liq: { from: 10_000, to: 30_000 } }, tp: 50, sl: 30, holdMin: 60 };
    // the flat estimate (20k) sits inside the window: it must not let the coin in
    expect(signalOf(s, { ...story(cs), liqAt: () => LIQ_UNKNOWN, liqSeen: () => Number.NaN })).toBeNull();
    expect(signalOf(s, { ...story(cs), liqAt: () => LIQ_UNKNOWN, liqSeen: () => 15_000 })).toBe(0);
  });

  it('a filter that reads the check enters in the candle the check came in, not one later (23.12: fast rugs)', () => {
    const cs: Candle[] = Array.from({ length: 6 }, (_, i) => ({ t: T0 + i * STEP, o: 1, h: 1, l: 1, c: 1, v: 1_000 }));
    const s: Strategy = { id: 'c', name: 'c', about: '', entry: { minAgeMin: 0, maxAgeMin: 30, check: { minScore: 50, noHardFlags: false } }, tp: 50, sl: 30, holdMin: 60 };
    const at = (min: number): Story => ({ ...story(cs), checks: [{ at: T0 + min * 60_000, score: 80, rules: [], rugged: false }] });
    // the check at minute 4: inside the first fill candle (minutes 5–10)? no — before its close: the candle after the first
    expect(signalOf(s, at(4))).toBe(0);
    // the check at minute 7: inside the fill candle of the signal at minute 5 → that fill, as a live trade buys at minute 7
    expect(signalOf(s, at(7))).toBe(0);
    // the check at minute 10: after that fill candle — the next one
    expect(signalOf(s, at(10))).toBe(1);
  });

  it('the ladder counts the learning trades and the forward test on the coins they missed, once each (23.12)', () => {
    app = createTestApp({ now: '2026-12-23T12:00:00Z', modules: ['pulse'] });
    const db = app.ctx.db;
    const s: Strategy = { id: 'fw', name: 'fw', about: '', entry: { minAgeMin: 4, maxAgeMin: 30 }, tp: 50, sl: 30, holdMin: 20 };
    db.prepare("INSERT INTO pulse_lab (id, family, name, about, strategy, born_at, status, status_at, fwd_from) VALUES ('fw', 'early', 'fw', '', ?, '2026-12-20', 'shadow', '2026-12-20', '2026-12-20')").run(JSON.stringify(s));
    db.prepare("INSERT INTO pulse_shadow (strategy, token_id, opened_at, entry_price, tp, sl, hold_until, status, pnl_pct) VALUES ('fw', 7, '2026-12-21T00:00:00Z', 1, 50, 30, '2026-12-21T00:20:00Z', 'closed', -40)").run();
    const sim = db.prepare('INSERT INTO pulse_lab_fwd (strategy, token_id, pct, reason) VALUES (?, ?, ?, ?)');
    sim.run('fw', 7, 10, 'тейк'); // the same coin: the learning trade's own result counts, not the simulator's
    sim.run('fw', 8, 20, 'тейк');
    sim.run('fw', 9, -5, 'стоп');
    labForward(app.ctx);
    const r = db.prepare("SELECT fwd_n, fwd_mean, fwd_sim FROM pulse_lab WHERE id = 'fw'").get() as { fwd_n: number; fwd_mean: number; fwd_sim: number };
    expect(r).toEqual({ fwd_n: 3, fwd_mean: -8.3, fwd_sim: 2 });
  });

  it('the forward test plays every new coin whose launch liquidity and end are known (23.12)', () => {
    const cs = (n: number): Candle[] => Array.from({ length: n }, (_, i) => ({ t: T0 + i * STEP, o: 1, h: 1, l: 1, c: 1, v: 1_000 }));
    const s: Strategy = { id: 'f', name: 'f', about: '', entry: { minAgeMin: 4, maxAgeMin: 30 }, tp: 50, sl: 30, holdMin: 20 };
    const fr = { feePct: 1, haircutPct: 1.5, prioritySol: 0.0005 };
    const mk = (id: number, born: number, o: Partial<Story>): Story => ({ ...story(cs(12)), id, born, ...o });
    const stories = [
      mk(1, T0 - 86_400_000, { launchLiq: true, fateKnown: true }), // launched before the strategy was fixed
      mk(2, T0, { launchLiq: true, fateKnown: true }),
      mk(3, T0, { launchLiq: false, fateKnown: true }), // no launch liquidity: the filters would see a blank
      mk(4, T0, { launchLiq: true, fateKnown: false, candles: cs(3) }), // outlived its trading, the pool's fate not asked yet
      mk(5, T0, { launchLiq: true, fateKnown: false, pulled: true, candles: cs(3) }), // drained: a known end
    ];
    const got = forwardTrades(s, stories, T0, 150, fr);
    expect(got.map((x) => x.id)).toEqual([2, 5]);
    expect(got[1]!.pct).toBeLessThan(-99);
  });

  it('a learning strategy the honest history no longer holds, and that loses forward, is dropped (23.12)', async () => {
    app = createTestApp({ now: '2026-11-29T12:00:00Z', modules: ['pulse'] });
    const db = app.ctx.db;
    // 60 flat coins: any entry loses its costs, so the history holds no strategy
    for (let i = 0; i < 60; i++) {
      const id = Number(
        db
          .prepare("INSERT INTO pulse_tokens (mint, symbol, pool, dex, stage, found_via, created_at, first_seen_at, updated_at, liquidity_usd) VALUES (?, ?, 'P', 'pumpswap', 'migrated', 'new-pools', ?, ?, ?, 50000)")
          .run(`M${i}`, `M${i}`, '2026-11-28T10:00:00.000Z', '2026-11-28T10:00:00.000Z', '2026-11-29T10:00:00.000Z').lastInsertRowid,
      );
      db.prepare("INSERT INTO pulse_candles (token_id, fetched_at, born_at, covers_h, step_min, p0, supply, data, candles, fate) VALUES (?, '2026-11-29T10:00:00.000Z', ?, 24, 5, 1, 1e9, ?, 4, 'alive')").run(
        id,
        new Date(T0 + i * 60_000).toISOString(),
        '[[0,1,1,1,1,9000],[5,1,1,1,1,9000],[10,1,1,1,1,9000],[15,1,1,1,1,9000]]',
      );
    }
    const flat: Strategy = { id: 'flat', name: 'flat', about: '', entry: { minAgeMin: 0, maxAgeMin: 60 }, tp: 50, sl: 20, holdMin: 10 };
    const put = (id: string, fwdN: number, fwdMean: number) =>
      db.prepare("INSERT INTO pulse_lab (id, family, name, about, strategy, born_at, gen, status, status_at, fwd_n, fwd_mean) VALUES (?, 'early', ?, '', ?, '2026-11-28T00:00:00.000Z', 1, 'shadow', '2026-11-28T00:00:00.000Z', ?, ?)").run(id, id, JSON.stringify({ ...flat, id }), fwdN, fwdMean);
    put('loser', 24, -11.9);
    put('winner', 24, 9.3);
    await labRejudge(app.ctx, FR, 150);
    const st = (id: string) => db.prepare('SELECT status, status_why AS why FROM pulse_lab WHERE id = ?').get(id) as { status: string; why: string };
    expect(st('loser')).toMatchObject({ status: 'dropped' });
    expect(st('loser').why).toMatch(/история изменилась .* и вперёд в минус: 24 сделок/);
    // forward in plus: the forward decides, not the history
    expect(st('winner').status).toBe('shadow');
  });

  it('loads the dead coins and keeps today\'s liquidity out (23.12)', () => {
    app = createTestApp({ now: '2026-11-29T12:00:00Z', modules: ['pulse'] });
    const db = app.ctx.db;
    const add = (mint: string, liq: number, liq0: number | null, rugged: number, candles: string, n: number, fate: string | null) => {
      const id = Number(
        db
          .prepare("INSERT INTO pulse_tokens (mint, symbol, pool, dex, stage, found_via, created_at, first_seen_at, updated_at, liquidity_usd, liq0, rugged) VALUES (?, ?, 'P', 'pumpswap', 'migrated', 'new-pools', ?, ?, ?, ?, ?, ?)")
          .run(mint, mint, '2026-11-28T10:00:00.000Z', '2026-11-28T10:00:00.000Z', '2026-11-29T10:00:00.000Z', liq, liq0, rugged).lastInsertRowid,
      );
      db.prepare("INSERT INTO pulse_candles (token_id, fetched_at, born_at, covers_h, step_min, p0, supply, data, candles, fate) VALUES (?, '2026-11-29T10:00:00.000Z', '2026-11-28T10:00:00.000Z', 24, 5, 1, 1e9, ?, ?, ?)").run(id, candles, n, fate);
      return id;
    };
    // one candle and dead (the learning trades saw the pool drained); a living coin with a big pool today but unknown then
    const dead = add('DEAD', 0, null, 1, '[[0,1,1.2,0.9,1.1,9000]]', 1, null);
    const alive = add('ALIVE', 900_000, null, 0, '[[0,1,1.2,0.9,1.1,9000],[5,1.1,1.3,1,1.2,9000],[10,1.2,1.3,1.1,1.2,9000]]', 3, 'alive');
    const launched = add('LAUNCH', 900_000, 60_000, 0, '[[0,1,1.2,0.9,1.1,9000],[5,1.1,1.3,1,1.2,9000],[10,1.2,1.3,1.1,1.2,9000]]', 3, 'alive');
    const stories = new Map(loadStories(db).map((x) => [x.id, x]));
    expect(stories.get(dead)).toMatchObject({ pulled: true });
    expect(stories.get(dead)!.candles).toHaveLength(2);
    expect(stories.get(alive)!.liqAt(T0 + 10 * 60_000)).toBe(LIQ_UNKNOWN);
    expect(stories.get(launched)!.liqAt(T0 + 10 * 60_000)).toBe(60_000);
  });

  it('a trailing stop keeps most of a winner; a dip entry waits for the fall from the peak', () => {
    const trail: Strategy = { id: 't', name: 't', about: '', entry: { minAgeMin: 0, maxAgeMin: 10_000 }, tp: 100_000, sl: 30, holdMin: 600, trail: 25, trailArm: 50 };
    // up to ×3, then down: the trailing stop sells around ×2.25 (25% below the best), not at the end
    const st = story(path([1, 1, 1.5, 2, 3, 2.8, 2.1, 1.2, 0.5]));
    const x = exitOf(trail, st, 1);
    expect(x.reason).toBe('трейлинг');
    expect(x.mult).toBeGreaterThan(2);
    expect(x.mult).toBeLessThan(2.4);

    const dip: Strategy = { id: 'd', name: 'd', about: '', entry: { minAgeMin: 0, maxAgeMin: 10_000, dip: { fromPct: 40, toPct: 60 } }, tp: 50, sl: 20, holdMin: 120 };
    const k = signalOf(dip, story(path([1, 2, 4, 3, 2, 1.8, 2.5])));
    // the first close 40–60% below the high of ×4 (×1.01 wick): the candle that closed at 2
    expect(k).toBe(4);
  });

  it('the live twin knows the dip too', () => {
    const dip: Strategy = { id: 'd', name: 'd', about: '', entry: { minAgeMin: 0, maxAgeMin: 10_000, dip: { fromPct: 40, toPct: 60 } }, tp: 50, sl: 20, holdMin: 120 };
    const coin = (fromPeak: number | null): LiveCoin => ({ id: 1, symbol: 'X', ageMin: 30, volH1: 9_000, mcapUsd: 30_000, score: 80, rules: [], checked: true, rugged: false, move: () => 0, fromPeak: () => fromPeak });
    expect(liveSignal(dip, coin(50))).toBeNull();
    expect(liveSignal(dip, coin(10))).toContain('от пика');
    expect(liveSignal(dip, coin(null))).toContain('пик');
  });

  it('a strategy can ask for a deep pool: on the history by the liquidity then, live by the liquidity now (30.11)', () => {
    const g: Genome = { ...randomGenome(mulberry32(5)), move: null, dip: null, mcap: null, score: null, liq: 1 };
    delete g.session;
    delete g.sol;
    const s = toStrategy(g);
    expect(s.entry.liq).toEqual({ from: 25_000, to: 1e12 });
    expect(s.name).toContain('ликв ≥$25k');
    // an old genome without the gene keeps its id
    const old: Genome = { ...g };
    delete old.liq;
    expect(genomeId(old)).not.toBe(genomeId(g));
    expect(JSON.stringify(old)).not.toContain('liq');
    const coin = (liqUsd: number | null): LiveCoin => ({ id: 1, symbol: 'X', ageMin: (P.age[g.age]![0] + P.age[g.age]![1]) / 2, volH1: 1e7, liqUsd, mcapUsd: 30_000, score: 80, rules: [], checked: true, rugged: false, move: () => 0, fromPeak: () => 0 });
    expect(liveSignal(s, coin(9_000))).toBe('ликвидность вне окна');
    expect(liveSignal(s, coin(null))).toBe('ликвидность вне окна');
    expect(liveSignal(s, coin(40_000))).toBeNull();
    // on the history: the same coin enters only while its pool was deep enough
    const cs: Candle[] = Array.from({ length: 40 }, (_, i) => ({ t: i * 60_000, o: 1, h: 1, l: 1, c: 1, v: 1e9 }));
    const story = (liq: number): Story => ({ id: 1, symbol: 'X', born: 0, coversTo: 40 * 60_000, candles: cs, supply: 1e9, checks: [], liqAt: () => liq });
    const wide: Strategy = { ...s, entry: { minAgeMin: 0, maxAgeMin: 30, liq: { from: 25_000, to: 1e12 } } };
    expect(signalOf(wide, story(10_000))).toBeNull();
    expect(signalOf(wide, story(30_000))).not.toBeNull();
  });

  it('the anti-rug guard: the top 10 holding too much keep a strategy out, on the history and live (30.11 night)', () => {
    const g: Genome = { ...randomGenome(mulberry32(9)), move: null, dip: null, mcap: null, score: null, guard: 1 };
    delete g.session;
    delete g.sol;
    delete g.liq;
    const s = toStrategy(g);
    expect(s.entry.guard).toEqual({ top10Max: 25 });
    expect(s.name).toContain('топ10≤25%');
    const rules = (top10: number | null) => [{ id: 'top10' as const, value: top10, state: 'ok' as const }];
    const cs: Candle[] = Array.from({ length: 40 }, (_, i) => ({ t: i * 60_000, o: 1, h: 1, l: 1, c: 1, v: 1e9 }));
    const story = (top10: number | null): Story => ({ id: 1, symbol: 'X', born: 0, coversTo: 40 * 60_000, candles: cs, supply: 1e9, checks: [{ at: 0, score: 80, rules: rules(top10), rugged: false }], liqAt: () => 1e6 });
    const any: Strategy = { ...s, entry: { minAgeMin: 0, maxAgeMin: 30, guard: { top10Max: 25 } } };
    expect(signalOf(any, story(47.6))).toBeNull();
    expect(signalOf(any, story(null))).toBeNull();
    expect(signalOf(any, story(12.8))).not.toBeNull();
    const coin = (top10: number | null): LiveCoin => ({ id: 1, symbol: 'X', ageMin: 10, volH1: 1e7, liqUsd: 1e6, mcapUsd: 30_000, score: 80, rules: rules(top10), checked: true, rugged: false, move: () => 0, fromPeak: () => 0 });
    expect(liveSignal(any, coin(47.6))).toContain('антираг');
    expect(liveSignal(any, coin(12.8))).toBeNull();
  });
});

describe('the learning trades', () => {
  it('close by stop, trailing, take and time — and ignore nothing else', () => {
    const t = { tp: 100, sl: 20, trail: 25, trailArm: 50, holdUntil: T0 + 3_600_000, best: 1 };
    expect(shadowExit(t, 0.75, T0, false, false)).toEqual({ mult: 0.75, reason: 'стоп' });
    expect(shadowExit(t, 2.5, T0, false, false)).toEqual({ mult: 2, reason: 'тейк' });
    expect(shadowExit({ ...t, best: 1.8 }, 1.3, T0, false, false)).toEqual({ mult: 1.3, reason: 'трейлинг' });
    expect(shadowExit(t, 1.1, T0, false, false)).toBeNull();
    expect(shadowExit(t, 1.1, T0 + 3_600_000, false, false)).toEqual({ mult: 1.1, reason: 'время' });
    expect(shadowExit(t, 1.1, T0 + 3_600_000, true, false)?.reason).toBe('торги затихли');
    expect(shadowExit(t, 1.1, T0, false, true)?.reason).toContain('обвал');
    // a rug sells for nothing, as on the demo account; a drained pool is a rug even with a price still showing
    expect(shadowExit(t, 1.4, T0, false, true)?.mult).toBe(0);
    expect(liquidityPulled(60_000, 2.58)).toBe(true);
    expect(liquidityPulled(60_000, 2_000)).toBe(true);
    expect(liquidityPulled(60_000, 40_000)).toBe(false);
    expect(liquidityPulled(null, null)).toBe(false);
    // a refused print at the end: the last trusted price, never zero (13 trades were counted −100% on)
    expect(shadowExit({ ...t, last: 1.4 }, null, T0 + 3_600_000, false, false)).toEqual({ mult: 1.4, reason: 'время' });
    expect(shadowExit({ ...t, last: 1.4 }, null, T0 + 3_600_000, true, false)).toEqual({ mult: 0.7, reason: 'торги затихли' });
  });

  it('every live strategy trades forward, and enough trades in plus admit it to the demo account', () => {
    app = createTestApp({ now: '2026-11-29T10:00:00', modules: ['pulse'] });
    const db = app.ctx.db;
    const s: Strategy = { id: 'gtest', name: 'Тест', about: 'тест', entry: { minAgeMin: 5, maxAgeMin: 600, minVolUsd1h: 2_000 }, tp: 50, sl: 20, holdMin: 60 };
    db.prepare("INSERT INTO pulse_lab (id, family, name, about, strategy, born_at, status, score) VALUES (?, 'early', ?, ?, ?, ?, 'shadow', 3)").run(s.id, s.name, s.about, JSON.stringify(s), '2026-11-29T08:00:00Z');
    const now = () => app.ctx.clock.now().toISOString();
    const mk = (i: number) =>
      Number(
        db
          .prepare(`INSERT INTO pulse_tokens (mint, symbol, first_seen_at, updated_at, created_at, price_usd, vol_h1, liquidity_usd) VALUES (?, ?, ?, ?, ?, 1, 9000, 60000)`)
          .run(`Mint${i}${'A'.repeat(36)}`.slice(0, 40), `C${i}`, now(), now(), new Date(app.ctx.clock.now().getTime() - 20 * 60_000).toISOString()).lastInsertRowid,
      );
    const ids = Array.from({ length: 34 }, (_, i) => mk(i));
    expect(openShadow(app.ctx, [s])).toHaveLength(34);
    // a second minute opens nothing new: one learning trade per strategy and coin
    expect(openShadow(app.ctx, [s])).toHaveLength(0);
    // 30 of them hit the take, 4 the stop; a bogus ×1000 print on another is ignored
    app.clock.advanceMinutes(5);
    ids.forEach((id, i) => db.prepare('UPDATE pulse_tokens SET price_usd = ?, updated_at = ? WHERE id = ?').run(i < 30 ? 1.6 : 0.7, now(), id));
    expect(markShadow(app.ctx, FR, 150)).toBe(34);
    const out = labForward(app.ctx);
    expect(out[0]).toContain('допущена к демо-счёту');
    expect(labAdmitted(db).map((x) => x.id)).toEqual(['gtest']);
    const b = labBoard(app.ctx, '', 'live', 'all');
    expect(b.rows[0]).toMatchObject({ id: 'gtest', status: 'admitted', fwdN: 34 });
    expect(b.closedTrades).toBe(34);

    // and it goes back down when it stops holding: 40 more learning trades at the stop
    const more = Array.from({ length: 40 }, (_, i) => mk(100 + i));
    openShadow(app.ctx, [s]);
    app.clock.advanceMinutes(5);
    more.forEach((id) => db.prepare('UPDATE pulse_tokens SET price_usd = 0.7, updated_at = ? WHERE id = ?').run(now(), id));
    markShadow(app.ctx, FR, 150);
    expect(labForward(app.ctx)[0]).toContain('снята с демо-счёта');
    expect(labAdmitted(db)).toHaveLength(0);
  });

  it('a candidate that plainly loses, or could never reach the luck bar, makes room early (30.11: faster learning)', () => {
    app = createTestApp({ now: '2026-11-30T10:00:00', modules: ['pulse'] });
    const db = app.ctx.db;
    const add = (id: string, pnl: number[]) => {
      db.prepare("INSERT INTO pulse_lab (id, family, name, about, strategy, born_at, status, score) VALUES (?, 'early', ?, 'тест', '{}', '2026-11-29T08:00:00Z', 'shadow', 1)").run(id, id);
      pnl.forEach((p, i) =>
        db.prepare("INSERT INTO pulse_shadow (strategy, token_id, opened_at, entry_price, tp, sl, hold_until, status, pnl_pct) VALUES (?, ?, '2026-11-30T00:00:00Z', 1, 50, 20, '2026-11-30T01:00:00Z', 'closed', ?)").run(id, i + 1, p),
      );
    };
    add('loser', Array.from({ length: 16 }, (_, i) => (i % 4 ? -20 : 5)));
    add('weak', Array.from({ length: 64 }, (_, i) => (i % 2 ? 6 : -5.6)));
    add('young', Array.from({ length: 20 }, (_, i) => (i % 2 ? 6 : -5.6)));
    const out = labForward(app.ctx).join('\n');
    const status = (id: string) => (db.prepare('SELECT status FROM pulse_lab WHERE id = ?').get(id) as { status: string }).status;
    expect(status('loser')).toBe('dropped');
    expect(status('weak')).toBe('dropped');
    expect(status('young')).toBe('shadow');
    expect(out).toContain('отброшена: weak');
  });

  it('every strategy that passes trades the demo account at once, no places to wait for; minus in SOL on the demo drops it (04.12)', () => {
    app = createTestApp({ now: '2026-12-04T10:00:00', modules: ['pulse'] });
    const db = app.ctx.db;
    let tok = 1;
    const add = (id: string, status: string, n: number, win: number) => {
      db.prepare("INSERT INTO pulse_lab (id, family, name, about, strategy, born_at, status, score) VALUES (?, 'cap', ?, 'тест', ?, '2026-12-01T08:00:00Z', ?, 1)").run(id, id, JSON.stringify({ id }), status);
      for (let i = 0; i < n; i++)
        db.prepare("INSERT INTO pulse_shadow (strategy, token_id, opened_at, entry_price, tp, sl, hold_until, status, pnl_pct) VALUES (?, ?, '2026-12-04T00:00:00Z', 1, 50, 20, '2026-12-04T01:00:00Z', 'closed', ?)").run(id, tok++, i % 10 < win ? 20 : -5);
    };
    const demoTrades = (id: string, n: number, pnlSol: number) => {
      for (let i = 0; i < n; i++)
        db.prepare("INSERT INTO pulse_paper_trades (mint, symbol, reason, opened_at, cost_sol, size_sol, tokens_raw, status, closed_at, pnl_sol, pnl_pct, strategy) VALUES ('M', 'S', 'тест', '2026-12-04T00:00:00Z', 0.1, 0.1, '1', 'closed', '2026-12-04T01:00:00Z', ?, 0, ?)").run(pnlSol, id);
    };
    const status = (id: string) => (db.prepare('SELECT status FROM pulse_lab WHERE id = ?').get(id) as { status: string }).status;
    for (let i = 0; i < 5; i++) add(`old${i}`, 'admitted', 200, 5);
    for (let i = 0; i < 8; i++) add(`new${i}`, 'shadow', 200, 5);
    add('loserOnDemo', 'admitted', 200, 5);
    demoTrades('loserOnDemo', 20, -0.01);
    demoTrades('old1', 10, 0.02);
    const out = labForward(app.ctx).join('\n');
    for (let i = 0; i < 8; i++) expect(status(`new${i}`)).toBe('admitted');
    expect(status('loserOnDemo')).toBe('dropped');
    expect(out).toContain('снята с демо-счёта и отброшена: loserOnDemo');
    // the best on the demo account comes first
    expect(labAdmitted(db)[0]?.id).toBe('old1');
    expect(labAdmitted(db)).toHaveLength(13);
  });

  it('a price far above anything seen is not a price', () => {
    app = createTestApp({ now: '2026-11-29T10:00:00', modules: ['pulse'] });
    const db = app.ctx.db;
    const at = app.ctx.clock.now().toISOString();
    const id = Number(db.prepare("INSERT INTO pulse_tokens (mint, symbol, first_seen_at, updated_at, price_usd, vol_h1) VALUES ('MintBogus', 'B', ?, ?, 1000, 9000)").run(at, at).lastInsertRowid);
    db.prepare("INSERT INTO pulse_shadow (strategy, token_id, opened_at, entry_price, tp, sl, hold_until) VALUES ('x', ?, ?, 1, 100000, 100, '2026-11-30T00:00:00Z')").run(id, at);
    expect(markShadow(app.ctx, FR, 150)).toBe(0);
    expect((db.prepare('SELECT best_mult FROM pulse_shadow').get() as { best_mult: number }).best_mult).toBe(1);
  });
});

describe('the world the trade is made in', () => {
  it('sessions by the UTC hour (wrapping midnight), the way SOL went from the collected prices, in the history and live', () => {
    const at = (h: number) => Date.parse(`2026-11-30T${String(h).padStart(2, '0')}:30:00Z`);
    expect(inSession(at(14), { fromH: 13, toH: 21 })).toBe(true);
    expect(inSession(at(22), { fromH: 13, toH: 21 })).toBe(false);
    expect([at(21), at(1), at(3)].map((t) => inSession(t, { fromH: 20, toH: 2 }))).toEqual([true, true, false]);
    const sol = [0, 2, 4, 6].map((h) => ({ t: T0 + h * 3_600_000, p: 100 + h }));
    expect(solTrendAt(sol, T0 + 6 * 3_600_000)).toBeCloseTo(6, 5);
    // no price near the start of the window: unknown, and an entry that needs SOL's way does not fire
    expect(solTrendAt(sol, T0 + 3 * 3_600_000)).toBeNull();

    // the same story: only the US session lets the momentum entry in (T0 is 10:00 UTC, the move comes at 13:10)
    const closes = [...Array<number>(38).fill(1), 1.6, 1.7, 1.8, 1.8];
    const st = { ...story(path(closes)), solTrend: () => 3 };
    const base: Strategy = { id: 'm', name: 'm', about: '', entry: { minAgeMin: 0, maxAgeMin: 1440, move: { min: 15, fromPct: 30, toPct: 200 } }, tp: 50, sl: 30, holdMin: 60 };
    expect(signalOf(base, st)).not.toBeNull();
    expect(signalOf({ ...base, entry: { ...base.entry, session: { fromH: 0, toH: 8 } } }, st)).toBeNull();
    expect(signalOf({ ...base, entry: { ...base.entry, session: { fromH: 13, toH: 21 } } }, st)).not.toBeNull();
    expect(signalOf({ ...base, entry: { ...base.entry, sol: 'up' } }, st)).not.toBeNull();
    expect(signalOf({ ...base, entry: { ...base.entry, sol: 'down' } }, st)).toBeNull();
    // the genome carries it into the name, and the live twin checks it as well
    const g: Genome = { ...randomGenome(mulberry32(5)), session: 2, sol: 0 };
    const s = toStrategy(g);
    expect(s.name).toContain('· США · SOL↑');
    expect(s.entry.session).toEqual({ fromH: 13, toH: 21 });
    const live: LiveCoin = { id: 1, symbol: 'X', ageMin: 60, volH1: 1e6, mcapUsd: 1e9, score: 99, rules: [], checked: true, rugged: false, move: () => 1e4, fromPeak: () => 50, nowMs: at(3), solTrend: () => 5 };
    expect(liveSignal({ ...base, entry: { minAgeMin: 0, maxAgeMin: 1440, session: { fromH: 13, toH: 21 } } }, live)).toMatch(/сессия/);
    expect(liveSignal({ ...base, entry: { minAgeMin: 0, maxAgeMin: 1440, session: { fromH: 0, toH: 8 }, sol: 'up' } }, live)).toBeNull();
  });
});

describe('a restart or an update in the middle of learning trades', () => {
  it('a trade nobody watched does not count; after a wake it waits for a fresh price', () => {
    app = createTestApp({ now: '2026-11-29T10:00:00', modules: ['pulse'] });
    const db = app.ctx.db;
    const iso = (ms: number) => new Date(ms).toISOString();
    const now = app.ctx.clock.now().getTime();
    const tok = (sym: string, updated: number) =>
      Number(db.prepare('INSERT INTO pulse_tokens (mint, symbol, first_seen_at, updated_at, price_usd, vol_h1) VALUES (?, ?, ?, ?, 0.5, 9000)').run(`Mint${sym}`, sym, iso(now), iso(updated)).lastInsertRowid);
    const trade = (token: number, marked: number) =>
      db.prepare("INSERT INTO pulse_shadow (strategy, token_id, opened_at, entry_price, tp, sl, hold_until, marked_at) VALUES ('x', ?, ?, 1, 100000, 30, ?, ?)").run(token, iso(marked), iso(now + 3_600_000), iso(marked));
    // REVERSE slept 2 hours: the trade was not watched, its stop may have fired unseen
    trade(tok('SLEPT', now), now - 2 * 3_600_000);
    // a 3-minute update: the price on the coin is still from before the wake — wait, do not sell at the stop on it
    trade(tok('OLD', now - 4 * 60_000), now - 3 * 60_000);
    // a 3-minute update and a fresh price after the wake: judged as usual (−50% hits the 30% stop)
    trade(tok('FRESH', now + 1), now - 3 * 60_000);
    app.clock.advanceMinutes(1);
    expect(markShadow(app.ctx, FR, 150, now)).toBe(1);
    const rows = db.prepare('SELECT s.status, s.exit_reason, t.symbol FROM pulse_shadow s JOIN pulse_tokens t ON t.id = s.token_id ORDER BY s.id').all();
    expect(rows).toEqual([
      { status: 'void', exit_reason: 'REVERSE был выключен — сделка не считается', symbol: 'SLEPT' },
      { status: 'open', exit_reason: null, symbol: 'OLD' },
      { status: 'closed', exit_reason: 'стоп', symbol: 'FRESH' },
    ]);
  });
});

describe('the lab in the demo', () => {
  it('shows every step of the ladder, and removing the demo takes all of it away', () => {
    app = createTestApp({ now: '2026-11-29T10:00:00', modules: ['pulse'] });
    app.ctx.modules.find((m) => m.id === 'pulse')!.seedDemo!(app.ctx);
    const b = labBoard(app.ctx, '', 'all', 'all');
    expect(b.counts).toMatchObject({ admitted: 1, shadow: 2, tried: 1, dropped: 1 });
    expect(b.trades.length).toBeGreaterThan(5);
    expect(labBoard(app.ctx, 'откат', 'all', 'all').rows).toHaveLength(1);
    app.ctx.demo.removeAll();
    expect(labBoard(app.ctx, '', 'all', 'all').rows).toHaveLength(0);
    expect(labAdmitted(app.ctx.db)).toHaveLength(0);
    expect(labBoard(app.ctx, '', 'all', 'all').trades).toHaveLength(0);
  });
});
