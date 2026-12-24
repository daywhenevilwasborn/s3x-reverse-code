import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { checklist, scoreOf } from './checklist';
import { pulseContract } from './contract';
import { parseDexPairs, parseGeckoPools, parseRss, parseRugcheck, stageOf } from './sources';

let app: TestApp;
afterEach(() => app?.close());

const MINT_A = 'Ae43oB2ho5hivbW9uLBs9YC7HLJJky9nxoy18A9fpump';
const MINT_B = 'GXjSWDoMQkDEbhon9ALxz8chUUsVKg3x8V3NajjDpump';

const geckoPage = (mint: string, dex: string, mcap: string, created = '2026-11-28T09:55:00Z') => ({
  data: [
    {
      id: `solana_pool_${mint.slice(0, 6)}`,
      type: 'pool',
      attributes: {
        address: `Pool${mint.slice(0, 20)}`,
        name: 'Fox / SOL',
        pool_created_at: created,
        base_token_price_usd: '0.00000034',
        fdv_usd: mcap,
        market_cap_usd: null,
        reserve_in_usd: '12000.5',
        price_change_percentage: { m5: '-5', h1: '12.5', h24: '40' },
        volume_usd: { m5: '200', h1: '8000', h24: '9000' },
        transactions: { h1: { buys: 60, sells: 40, buyers: 30, sellers: 20 } },
      },
      relationships: { base_token: { data: { id: `solana_${mint}`, type: 'token' } }, dex: { data: { id: dex, type: 'dex' } } },
    },
    { id: 'broken', type: 'pool', attributes: {}, relationships: {} },
  ],
  included: [{ id: `solana_${mint}`, type: 'token', attributes: { address: mint, name: 'Megan Fox', symbol: 'Fox', image_url: 'https://assets.example/fox.png' } }],
});

const rugReport = (over: Record<string, unknown> = {}) => ({
  token: { supply: 1_000_000_000, decimals: 6, mintAuthority: null, freezeAuthority: null },
  creatorBalance: 20_000_000,
  totalHolders: 420,
  rugged: false,
  knownAccounts: { PoolOwner111: { name: 'Pump Fun', type: 'AMM' } },
  topHolders: [
    { address: 'curve', owner: 'PoolOwner111', pct: 60, insider: false },
    { address: 'h1', owner: 'w1', pct: 3.5, insider: false },
    { address: 'h2', owner: 'w2', pct: 3.1, insider: true },
    { address: 'h3', owner: 'w3', pct: 2, insider: false },
  ],
  insiderNetworks: [{ id: 'net', size: 4, currentHolding: 15_000_000 }],
  risks: [{ name: 'Low Liquidity', level: 'warn' }],
  launchpad: { name: 'Pump.Fun' },
  ...over,
});

describe('pulse sources', () => {
  it('reads GeckoTerminal pools defensively and skips broken rows', () => {
    const pools = parseGeckoPools(geckoPage(MINT_A, 'pump-fun', '308.8'));
    expect(pools).toHaveLength(1);
    expect(pools[0]).toMatchObject({ mint: MINT_A, symbol: 'Fox', dex: 'pump-fun', mcapUsd: 308.8, volH1: 8000, chgH1: 12.5, buysH1: 60, buyersH1: 30, image: 'https://assets.example/fox.png' });
  });

  it('keeps the most liquid DexScreener pair per token, Solana only', () => {
    const pools = parseDexPairs([
      { chainId: 'solana', dexId: 'pumpfun', pairAddress: 'p1', baseToken: { address: MINT_B, symbol: 'MB', name: 'MoonBoy' }, liquidity: { usd: 100 }, marketCap: 5000, priceUsd: '0.1' },
      { chainId: 'solana', dexId: 'pumpswap', pairAddress: 'p2', baseToken: { address: MINT_B, symbol: 'MB', name: 'MoonBoy' }, liquidity: { usd: 84000 }, marketCap: 730000, txns: { h1: { buys: 818, sells: 535 } }, volume: { h1: 90735 } },
      { chainId: 'base', dexId: 'uni', baseToken: { address: '0x2a2791927af5877723Be6026e6FB0966d3df0147' } },
    ]);
    expect(pools).toHaveLength(1);
    expect(pools[0]).toMatchObject({ pool: 'p2', dex: 'pumpswap', mcapUsd: 730000, buysH1: 818 });
  });

  it('splits the life of a coin the way Axiom does', () => {
    expect(stageOf('pump-fun', 300)).toBe('new');
    expect(stageOf('pumpfun', 45_000)).toBe('final');
    expect(stageOf('pumpswap', 730_000)).toBe('migrated');
    expect(stageOf('raydium', 10)).toBe('migrated');
  });

  it('reads the safety report without the pools, with the dev share and the linked wallets', () => {
    const r = parseRugcheck(rugReport())!;
    expect(r.top1Pct).toBe(3.5);
    expect(r.top2Pct).toBe(3.1);
    expect(r.top10Pct).toBe(8.6);
    expect(r.devPct).toBe(2);
    expect(r.insiderPct).toBe(3.1);
    expect(r.linkedPct).toBe(1.5);
    expect(r.mintAuthority).toBe(false);
    expect(parseRugcheck({})).toBeNull();
  });

  it('reads an RSS feed, only http links', () => {
    const items = parseRss('<rss><channel><item><title><![CDATA[SOL &amp; memes]]></title><link>https://x.test/a</link><guid>a1</guid><pubDate>Fri, 28 Nov 2026 09:00:00 GMT</pubDate><description>&lt;p&gt;Body&lt;/p&gt;</description></item><item><title>bad</title><link>javascript:alert(1)</link></item></channel></rss>');
    expect(items).toEqual([{ extId: 'a1', title: 'SOL & memes', url: 'https://x.test/a', summary: 'Body', postedAt: '2026-11-28T09:00:00.000Z' }]);
  });
});

describe('pulse checklist', () => {
  it('applies the Axiom limits and never guesses what it cannot see', () => {
    const rules = checklist({ safety: parseRugcheck(rugReport()), dexPaid: true, buysH1: 60, sellsH1: 40 });
    const state = Object.fromEntries(rules.map((r) => [r.id, r.state]));
    expect(state).toMatchObject({ top10: 'ok', top2: 'ok', dev: 'warn', insiders: 'ok', linked: 'ok', snipers: 'unknown', bundlers: 'unknown', authority: 'ok', dexPaid: 'ok', flow: 'ok' });
    expect(scoreOf(rules, false)).toBeGreaterThan(80);
  });

  it('a whale, a big dev bag or linked wallets are red flags; rugged or live mint authority scores 0', () => {
    const bad = checklist({ safety: parseRugcheck(rugReport({ creatorBalance: 120_000_000, topHolders: [{ address: 'w', owner: 'w', pct: 41 }], insiderNetworks: [{ id: 'n', currentHolding: 300_000_000 }] })), dexPaid: false, buysH1: 10, sellsH1: 40 });
    const state = Object.fromEntries(bad.map((r) => [r.id, r.state]));
    expect(state).toMatchObject({ top10: 'bad', top2: 'bad', dev: 'bad', linked: 'bad', flow: 'bad' });
    expect(scoreOf(bad, false)!).toBeLessThan(30);
    const good = checklist({ safety: parseRugcheck(rugReport()), dexPaid: true, buysH1: 60, sellsH1: 40 });
    expect(scoreOf(good, true)).toBe(0);
    const mintable = checklist({ safety: parseRugcheck(rugReport({ token: { supply: 1e9, mintAuthority: 'Auth111' } })), dexPaid: true, buysH1: 60, sellsH1: 40 });
    expect(scoreOf(mintable, false)).toBe(0);
    expect(scoreOf(checklist({ safety: null, dexPaid: false, buysH1: null, sellsH1: null }), false)).toBeNull();
  });
});

describe('pulse collector', () => {
  it('collects pools, checks a ripe token, writes the log, and keeps a stopped collector quiet', async () => {
    app = createTestApp({ now: '2026-11-28T13:00:00', modules: ['pulse'] });
    const pulse = app.client(pulseContract);
    app.http.handler = (url) => {
      if (url.includes('/new_pools')) return Response.json(geckoPage(MINT_A, 'pump-fun', '45000', '2026-11-28T09:30:00Z'));
      if (url.includes('/trending_pools')) return Response.json(geckoPage(MINT_B, 'pumpswap', '730000', '2026-11-27T20:00:00Z'));
      if (url.includes('rugcheck')) return Response.json(rugReport());
      if (url.includes('fng')) return Response.json({ data: [{ value: '10', value_classification: 'Extreme Fear' }] });
      if (url.includes('coingecko')) return Response.json({ data: { total_market_cap: { usd: 2.03e12 }, market_cap_change_percentage_24h_usd: -5.9, market_cap_percentage: { btc: 58.4 } } });
      if (url.includes('price/v3')) return Response.json({ So11111111111111111111111111111111111111112: { usdPrice: 70.6 } });
      if (url.includes('/rss')) return new Response('<rss><item><title>Solana memecoins heat up</title><link>https://news.test/1</link></item></rss>');
      if (url.includes('dexscreener')) return Response.json([]);
      return new Response('nope', { status: 404 });
    };
    await pulse.collect();
    const b = await pulse.board();
    expect(b.columns.final.map((x) => x.mint)).toEqual([MINT_A]);
    expect(b.columns.migrated.map((x) => x.mint)).toEqual([MINT_B]);
    expect(b.stats.checked).toBe(2);
    expect(b.columns.final[0]!.score).toBeGreaterThan(70);
    expect(b.macro).toMatchObject({ fearGreed: 10, solUsd: 70.6 });
    expect(b.news[0]?.title).toBe('Solana memecoins heat up');
    expect(b.events.some((e) => e.kind === 'check' && e.text.includes('/100'))).toBe(true);
    expect(b.sources.find((s) => s.id === 'gt-new')?.lastError).toBeNull();

    // only reading: no request ever leaves with a body or a method other than GET
    expect(app.http.calls.every((c) => !c.init?.method || c.init.method === 'GET')).toBe(true);

    await pulse.setRunning({ on: false });
    const before = app.http.calls.length;
    const { pulseService } = await import('./main');
    await pulseService(app.ctx).tick(new Date('2026-11-28T13:10:00Z'));
    expect(app.http.calls.length).toBe(before);
  });

  it('a source that says «too many requests» rests three minutes, then twice as long, not half a day (24.12)', async () => {
    const { limitRestMs } = await import('./service');
    expect([1, 2, 3].map((n) => limitRestMs(n) / 60_000)).toEqual([3, 6, 12]);
    expect(limitRestMs(40)).toBe(6 * 3_600_000);

    app = createTestApp({ now: '2026-12-24T13:00:00Z', modules: ['pulse'] });
    let asked = 0;
    let refuse = true;
    app.http.handler = (url) => {
      if (!url.includes('/new_pools')) return new Response('nope', { status: 404 });
      asked += 1;
      return refuse ? new Response('slow down', { status: 429 }) : Response.json({ data: [], included: [] });
    };
    const { pulseService } = await import('./main');
    const t0 = app.ctx.clock.now().getTime();
    const at = async (min: number): Promise<number> => {
      app.clock.set(new Date(t0 + min * 60_000));
      await pulseService(app.ctx).tick(app.ctx.clock.now());
      return asked;
    };
    expect(await at(0)).toBe(1);
    expect(await at(1)).toBe(1);
    expect(await at(4)).toBe(2);
    expect(await at(8)).toBe(2);
    refuse = false;
    expect(await at(11)).toBe(3);
    // it answered: back to every minute, and the next refusal starts from three minutes again
    refuse = true;
    expect(await at(12)).toBe(4);
    expect(await at(16)).toBe(5);
  }, 20_000);

  it('a source that fails is written down, not thrown', async () => {
    app = createTestApp({ now: '2026-11-28T13:00:00', modules: ['pulse'] });
    const pulse = app.client(pulseContract);
    await pulse.collect();
    const b = await pulse.board();
    expect(b.sources.find((s) => s.id === 'gt-new')?.lastError).toContain('503');
    expect(b.events.some((e) => e.kind === 'error')).toBe(true);
  });
});
