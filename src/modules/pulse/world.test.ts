import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { RATE_LIMITED } from './service';
import { collectAttention, collectBets, collectShips, collectSky, matchNarratives, parseAttention, parseBets, parseShips, parseSky, worldBoard } from './world';

let app: TestApp;
afterEach(() => app?.close());

const dayBack = (d: number): string => new Date(Date.parse('2026-11-22T00:00:00Z') - d * 86_400_000).toISOString().slice(0, 10);
const SHIPS = (days: number, hormuz: (d: number) => number) => ({
  features: Array.from({ length: days }, (_, d) => [
    { attributes: { date: dayBack(d), portid: 'chokepoint1', n_total: 40, capacity: 1 } },
    { attributes: { date: dayBack(d), portid: 'chokepoint6', n_total: hormuz(d), capacity: 0 } },
  ]).flat(),
});
const SKY = { time: 1, states: [[0, 'A', 'US', 0, 0, -100, 40, 1, false], [0, 'B', 'DE', 0, 0, 10, 50, 1, false], [0, 'C', 'DE', 0, 0, 11, 50, 1, true], [0, 'D', 'JP', 0, 0, 139, 35, 1, false]] };
const BETS = [
  {
    title: 'What price will Bitcoin hit in December?',
    volume24hr: 900000,
    markets: [
      { id: '1', question: 'Will Bitcoin reach $150,000 in December?', outcomePrices: '["0.001","0.999"]', volume24hr: 5 },
      { id: '2', question: 'Will Bitcoin reach $80,000 in December?', outcomePrices: '["0.42","0.58"]', volume24hr: 400000, oneDayPriceChange: 0.07 },
    ],
  },
];
const WIKI = { items: [{ articles: [{ article: 'Main_Page', views: 5e6 }, { article: 'Bronson_Reed', views: 705423 }, { article: 'Special:Search', views: 6e5 }, { article: 'Pudgy_Penguins', views: 90000 }] }] };

describe('the world', () => {
  it('reads every source: ships by chokepoint, aircraft in the air by region, the live question of a bet, what people read', () => {
    expect(parseShips(SHIPS(1, () => 30))).toEqual([
      { day: '2026-11-22', id: 'chokepoint1', n: 40, capacity: 1 },
      { day: '2026-11-22', id: 'chokepoint6', n: 30, capacity: 0 },
    ]);
    const sky = parseSky(SKY);
    expect(sky.total).toBe(3);
    expect(sky.regions).toMatchObject({ na: 1, eu: 1, asia: 1 });
    // the market still in question (42%), not the settled one (0.1%)
    expect(parseBets(BETS, 'crypto')).toEqual([{ id: '2', question: 'Will Bitcoin reach $80,000 in December?', event: 'What price will Bitcoin hit in December?', prob: 42, change: 7, volume: 900000, topic: 'crypto' }]);
    expect(parseAttention(WIKI).map((a) => a.title)).toEqual(['Bronson Reed', 'Pudgy Penguins']);
  });

  it('a coin named after the topic of the day is found; a word that means nothing is not', () => {
    const coins = [
      { id: 1, symbol: 'PENGU', name: 'Pudgy Penguins', volH1: 50_000 },
      { id: 2, symbol: 'REED', name: 'Bronson', volH1: 9_000 },
      { id: 3, symbol: 'MOON', name: 'the official coin', volH1: 99_000 },
    ];
    const m = matchNarratives(coins, [
      { word: 'penguins', title: 'Pudgy Penguins', source: 'wiki', weight: 90 },
      { word: 'reed', title: 'Bronson Reed', source: 'wiki', weight: 99 },
      { word: 'bronson', title: 'Bronson Reed', source: 'wiki', weight: 99 },
    ]);
    expect(m.map((x) => [x.symbol, x.topic])).toEqual([
      ['PENGU', 'Pudgy Penguins'],
      ['REED', 'Bronson Reed'],
    ]);
  });

  it('collects into the board and says what it means: a chokepoint that fell, the sky, bets that moved, a coin on a topic', async () => {
    app = createTestApp({ now: '2026-11-30T14:00:00Z', modules: ['pulse'] });
    const db = app.ctx.db;
    app.http.handler = (url) => {
      if (url.includes('arcgis')) {
        // answers its window of dates only, as PortWatch does
        const [, from, to] = decodeURIComponent(url).match(/DATE '([\d-]+)' AND date < DATE '([\d-]+)'/) ?? [];
        const all = SHIPS(31, (d) => (d === 0 ? 2 : 40));
        return Response.json({ features: all.features.filter((f) => f.attributes.date >= from! && f.attributes.date < to!) });
      }
      if (url.includes('opensky')) return Response.json(SKY);
      if (url.includes('polymarket')) return Response.json(BETS);
      if (url.includes('wikimedia')) return Response.json(WIKI);
      return new Response('nope', { status: 404 });
    };
    expect(await collectShips(app.ctx)).toBe(62);
    expect(await collectSky(app.ctx)).toBe(3);
    expect(await collectBets(app.ctx)).toBe(1);
    expect(await collectAttention(app.ctx)).toBe(2);
    const now = app.ctx.clock.now().toISOString();
    db.prepare("INSERT INTO pulse_tokens (mint, symbol, name, first_seen_at, updated_at, price_usd, vol_h1) VALUES ('MintP', 'PENGU', 'Pudgy Penguins', ?, ?, 1, 50000)").run(now, now);
    const b = worldBoard(app.ctx);
    const hormuz = b.ships.find((s) => s.id === 'chokepoint6')!;
    expect(hormuz).toMatchObject({ n: 2, avg: 40, pct: -95 });
    expect(b.sky.total).toBe(3);
    expect(b.bets[0]).toMatchObject({ prob: 42, change: 7 });
    expect(b.narratives.map((n) => n.symbol)).toEqual(['PENGU']);
    // 14:00 UTC: Europe and the US are both awake
    expect(b.sessions.filter((s) => s.open).map((s) => s.id)).toEqual(['europe', 'us']);
    const text = b.readings.join('\n');
    expect(text).toMatch(/Сейчас не спят: Европа, США/);
    expect(text).toMatch(/Ормузский пролив −95%/);
    expect(text).toMatch(/PENGU ↔ «Pudgy Penguins»/);
    expect(text).toMatch(/Ставки сдвинулись/);
  });
  it('stops asking PortWatch at its first «too many requests»: asking again in seconds only prolongs the limit', async () => {
    app = createTestApp({ now: '2026-11-30T14:00:00Z', modules: ['pulse'] });
    let asked = 0;
    app.http.handler = (url) => {
      if (!url.includes('arcgis')) return new Response('nope', { status: 404 });
      asked += 1;
      return Response.json({ error: { code: 400, message: 'Unable to perform query. Too many requests.' } });
    };
    await expect(collectShips(app.ctx)).rejects.toThrow(/Too many requests/);
    expect(asked).toBe(1);
    expect(RATE_LIMITED.test('PortWatch: 2026-12-01…2026-12-23: Unable to perform query. Too many requests.')).toBe(true);
  });
});
