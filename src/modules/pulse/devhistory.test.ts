import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { mulberry32, signalOf, type Story, type Strategy } from './backtest';
import { checklist, devRule, scoreOf, type RuleResult } from './checklist';
import { pulseContract } from './contract';
import { cross, mutate, randomGenome, toStrategy, type Genome } from './lab';
import { liveSignal, type LiveCoin } from './live';
import { parseRugcheck } from './sources';
import type { Candle } from './sources';

/**
 * 05.12, werksiz («мемкоин стратегия ч.2»): look at the developer's stats before buying. RugCheck names the wallet that
 * launched the coin; its earlier coins are counted from Pulse's own base, as known at the moment of the check.
 */

let app: TestApp;
afterEach(() => app?.close());

const DEV = 'DevW1111111111111111111111111111111111111111';
const report = (creator: string) => ({
  token: { supply: 1_000_000_000, decimals: 6, mintAuthority: null, freezeAuthority: null },
  creator,
  creatorBalance: 0,
  totalHolders: 300,
  rugged: false,
  topHolders: [{ address: 'h1', owner: 'w1', pct: 3, insider: false }],
  insiderNetworks: [],
  risks: [],
  launchpad: { name: 'Pump.Fun' },
});

describe("the developer's past", () => {
  it('a rug before or a serial launcher is a red flag; a first coin is unknown, a migrated one is fine', () => {
    expect(devRule(null)).toEqual({ id: 'devHistory', value: null, state: 'unknown' });
    expect(devRule({ coins: 0, rugs: 0, migrated: 0 }).state).toBe('unknown');
    expect(devRule({ coins: 1, rugs: 1, migrated: 0 }).state).toBe('bad');
    expect(devRule({ coins: 5, rugs: 1, migrated: 2 }).state).toBe('bad');
    expect(devRule({ coins: 3, rugs: 0, migrated: 0 })).toEqual({ id: 'devHistory', value: 3, state: 'bad' });
    expect(devRule({ coins: 2, rugs: 0, migrated: 0 }).state).toBe('warn');
    expect(devRule({ coins: 4, rugs: 0, migrated: 1 }).state).toBe('ok');
    expect(parseRugcheck(report(DEV))!.creator).toBe(DEV);
  });

  it('an unknown past neither helps nor hurts the score; a bad one costs it', () => {
    const base = { safety: parseRugcheck(report(DEV)), dexPaid: true, buysH1: 60, sellsH1: 40 };
    const none = scoreOf(checklist(base), false)!;
    expect(scoreOf(checklist({ ...base, devHistory: { coins: 0, rugs: 0, migrated: 0 } }), false)).toBe(none);
    expect(scoreOf(checklist({ ...base, devHistory: { coins: 2, rugs: 1, migrated: 0 } }), false)!).toBeLessThan(none - 10);
  });

  it('the check keeps the developer and counts only his coins launched before this one', async () => {
    app = createTestApp({ now: '2026-12-05T13:00:00Z', modules: ['pulse'] });
    const pulse = app.client(pulseContract);
    const put = app.ctx.db.prepare(
      "INSERT INTO pulse_tokens (mint, symbol, stage, created_at, first_seen_at, updated_at, rugged, creator, checklist) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    );
    const t = (h: number) => `2026-12-05T${String(h).padStart(2, '0')}:00:00.000Z`;
    put.run('MintOld1', 'OLD1', 'new', t(8), t(8), t(8), 1, DEV, '[]');
    put.run('MintOld2', 'OLD2', 'migrated', t(9), t(9), t(9), 0, DEV, '[]');
    put.run('MintOther', 'OTH', 'new', t(9), t(9), t(9), 1, 'SomeoneElse111', '[]');
    const id = Number(put.run('MintNow', 'NOW', 'new', t(12), t(12), t(12), 0, null, null).lastInsertRowid);
    // a later coin of his is the future: it must not count
    put.run('MintLater', 'LAT', 'new', '2026-12-05T12:30:00.000Z', t(12), t(12), 1, DEV, '[]');
    app.http.handler = (url) => (url.includes('rugcheck') ? Response.json(report(DEV)) : new Response('nope', { status: 404 }));

    const tok = await pulse.check({ id });
    const rule = (tok.checklist as RuleResult[] | null)?.find((r) => r.id === 'devHistory');
    expect(rule).toEqual({ id: 'devHistory', value: 2, state: 'bad' });
    expect((app.ctx.db.prepare('SELECT creator FROM pulse_tokens WHERE id = ?').get(id) as { creator: string }).creator).toBe(DEV);
    // the kept check carries it, for the replay
    const kept = app.ctx.db.prepare('SELECT checklist FROM pulse_checks WHERE token_id = ?').get(id) as { checklist: string };
    expect(JSON.parse(kept.checklist).find((r: RuleResult) => r.id === 'devHistory').state).toBe('bad');
  });

  it('the developers of coins checked before are filled in gently, the old checks stay as they were', async () => {
    app = createTestApp({ now: '2026-12-05T13:00:00Z', modules: ['pulse'] });
    const now = '2026-12-05T12:00:00.000Z';
    const put = app.ctx.db.prepare("INSERT INTO pulse_tokens (mint, symbol, stage, first_seen_at, updated_at, checklist) VALUES (?, ?, 'new', ?, ?, ?)");
    for (let i = 0; i < 3; i++) put.run(`MintFill${i}`, `F${i}`, now, now, '[]');
    put.run('MintNever', 'NV', now, now, null);
    let asked = 0;
    app.http.handler = (url) => {
      asked++;
      return url.includes('MintFill2') ? new Response('nope', { status: 400 }) : Response.json(report(DEV));
    };
    const { pulseService } = await import('./main');
    const svc = pulseService(app.ctx) as unknown as { fillCreators(): Promise<number> };
    await svc.fillCreators();
    await svc.fillCreators();
    await svc.fillCreators();
    const rows = app.ctx.db.prepare('SELECT mint, creator, checklist FROM pulse_tokens ORDER BY mint').all() as { mint: string; creator: string | null; checklist: string | null }[];
    expect(rows.find((r) => r.mint === 'MintFill0')!.creator).toBe(DEV);
    // the checker could not say: '' and never asked again
    expect(rows.find((r) => r.mint === 'MintFill2')!.creator).toBe('');
    // a coin never checked is not the filler's business
    expect(rows.find((r) => r.mint === 'MintNever')!.creator).toBeNull();
    expect(rows.every((r) => r.mint === 'MintNever' || r.checklist === '[]')).toBe(true);
    expect(asked).toBe(3);
  });
});

const T0 = Date.parse('2026-12-05T10:00:00Z');
const STEP = 5 * 60_000;
const flat: Candle[] = Array.from({ length: 20 }, (_, i) => ({ t: T0 + i * STEP, o: 1, h: 1.01, l: 0.99, c: 1, v: 5_000 }));
const rules = (state: RuleResult['state']): RuleResult[] => [{ id: 'devHistory', value: 3, state }];
const story = (checks: Story['checks']): Story => ({ id: 1, symbol: 'S', born: T0, coversTo: T0 + 24 * 3_600_000, candles: flat, supply: 1e9, checks, liqAt: () => 50_000 });
const strat: Strategy = { id: 'x', name: 'x', about: 'x', tp: 100_000, sl: 30, holdMin: 600, entry: { minAgeMin: 0, maxAgeMin: 1_000, devClean: true } };

describe('«дев чист» in the replay, live and in the search', () => {
  it('the replay waits for the check and skips a developer with a bad past', () => {
    const at = T0 + 30 * 60_000;
    expect(signalOf(strat, story([]))).toBeNull();
    expect(signalOf(strat, story([{ at, score: 80, rules: rules('bad'), rugged: false }]))).toBeNull();
    const k = signalOf(strat, story([{ at, score: 80, rules: rules('warn'), rugged: false }]))!;
    // not before the check was known
    expect(flat[k]!.t + STEP).toBeGreaterThanOrEqual(at);
    // a check from before 05.12 has no such rule: it passes
    expect(signalOf(strat, story([{ at, score: 80, rules: [], rugged: false }]))).not.toBeNull();
  });

  it('live asks the same', () => {
    const coin = (r: RuleResult[], checked = true): LiveCoin => ({ id: 1, symbol: 'S', ageMin: 60, volH1: 5_000, mcapUsd: 30_000, score: 80, rules: r, checked, rugged: false, move: () => 0 });
    expect(liveSignal(strat, coin(rules('ok')))).toBeNull();
    expect(liveSignal(strat, coin(rules('bad')))).toMatch(/дев уже рагал/);
    expect(liveSignal(strat, coin([], false))).toMatch(/прошлое дева неизвестно/);
  });

  it('the search tries the gene; the strategies found before keep their ids', () => {
    const rnd = mulberry32(11);
    let dev = 0;
    for (let i = 0; i < 400; i++) {
      const g = randomGenome(rnd);
      for (const x of [g, mutate(g, rnd), cross(g, mutate(g, rnd))]) {
        const s = toStrategy(x);
        if (x.dev) {
          dev++;
          expect(s.entry.devClean).toBe(true);
          expect(s.name).toContain('дев чист');
        } else expect(s.entry.devClean).toBeUndefined();
      }
    }
    expect(dev).toBeGreaterThan(50);
    const g: Genome = { age: 2, vol: 1, move: [1, 2, 0], dip: null, mcap: null, score: null, tp: 3, sl: 2, hold: 2, trail: 0, arm: 0 };
    expect(toStrategy({ ...g, dev: 1 }).id).not.toBe(toStrategy(g).id);
  });
});
