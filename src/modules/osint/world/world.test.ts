import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { StyleSpecification } from 'maplibre-gl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { core } from '@main/native/core';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { CELL, osintContract } from '../contract';
import { csvLine } from '../feeds/lists';
import type { Box } from '../layers';
import { MapTiles } from '../tiles';
import { openField, type Columns } from './field';
import { LISTS } from './lists';
import { levelOf, WorldLists } from './service';
import { flyerKind, SkyFeed } from './sky';
import { lightStreet, STREET_SPEC } from './street';
import { TwinField } from './twin';

const WORLD: Box = [-180, -85, 180, 85];
const bytes = (s: string) => new TextEncoder().encode(s);
let app: TestApp | null = null;
afterEach(() => {
  app?.close();
  app = null;
});
type Answer = (url: string, init?: RequestInit) => Response | null;
const boot = (answer: Answer) => {
  app = createTestApp({ now: '2026-12-31T12:00:00.000Z' });
  app.http.handler = (async (url: string, init?: RequestInit) => answer(url, init) ?? new Response('', { status: 404 })) as never;
  return app.client(osintContract);
};
/** what is written without being waited for */
const until = async (ready: () => boolean) => {
  for (let i = 0; i < 200 && !ready(); i++) await new Promise((r) => setTimeout(r, 5));
};

/** a repeatable run of numbers from 0 to 1 */
function dice(seed: number): () => number {
  let s = seed;
  return () => {
    s = (Math.imul(s, 1_103_515_245) + 12_345) >>> 0;
    return s / 4_294_967_296;
  };
}

describe('osint world: the marks of a long list', () => {
  const next = dice(7);
  const units = ['MW', 'kW', 'W', 'GW', ' MWp', 'kWh', '', ' m'];
  const text = bytes(Array.from({ length: 4000 }, (_, i) => `node|${i}|${(next() * 160 - 80).toFixed(6)}|${(next() * 360 - 180).toFixed(6)}|${Math.floor(next() * 50)}${units[i % units.length]}|x|Żółw`).join('\n') + '\nbroken\nnode|1||5|\n');
  const half = text.lastIndexOf(10, text.length / 2) + 1;

  it('the Rust core and its twin give the same marks', () => {
    expect(core()?.geo_view).toBeTypeOf('function');
    for (const cols of [{ lat: 2, lon: 3, weight: 4, watts: true }, { lat: 2, lon: 3, weight: 4 }, { lat: 2, lon: 3, weight: -1 }] satisfies Columns[]) {
      const both = [openField(31, cols), new TwinField(cols)];
      for (const f of both) {
        f.feed(text.subarray(0, half), 0);
        f.feed(text.subarray(half), half);
        expect(f.end()).toBe(4000);
      }
      for (const [box, level] of [[WORLD, 4], [WORLD, 7], [[-10, 35, 40, 60], 9], [[0, 0, 90, 60], null]] as [Box, number | null][]) {
        const [a, b] = both.map((f) => {
          const { total, marks } = f.view(box, level);
          const rows = Array.from({ length: marks.length / 5 }, (_, i) => [...marks.subarray(i * 5, i * 5 + 5)]).sort((x, y) => x[3]! - y[3]!);
          return { total, rows: rows.map((r) => r.map((v) => Math.round(v * 1e6) / 1e6)) };
        });
        expect(a!.total).toBeGreaterThan(0);
        expect(a).toEqual(b);
      }
      both[0]!.drop();
    }
  });

  it('closer means smaller squares', () => {
    expect([levelOf(0), levelOf(2), levelOf(10), levelOf(24)]).toEqual([6, 8, 16, 30]);
  });

  it('every list has places of its own in the core', () => {
    const slots = Object.values(LISTS).map((l) => l.slot);
    expect(new Set(slots).size).toBe(slots.length);
    expect(Math.max(...slots)).toBeLessThan(16);
  });
});

describe('osint world: a list from its source to the map', () => {
  const HEAD = 'ident,type,name,latitude_deg,longitude_deg,iso_country,municipality,iata_code\n';
  const airports = (n: number) => HEAD + 'BIG,large_airport,"Big, the first",51.1,17,PL,Town,BIG\n' + Array.from({ length: n - 1 }, (_, i) => `S${i},small_airport,Field ${i},${((i * 7) % 120) - 60},${((i * 13) % 340) - 170},US,,\n`).join('');
  const world = { id: 'airports' as const, box: [...WORLD] as [number, number, number, number], zoom: 1 };

  it('from afar: marks that stand for many, the great ones by name; near: each by itself, and a card', async () => {
    let asked = 0;
    const osint = boot((url) => (url.includes('ourairports') ? ((asked += 1), new Response(airports(30_001))) : null));
    const far = await osint.layer(world);
    expect(far).toMatchObject({ all: 30_001, total: 30_001 });
    const counts = Array.from({ length: far.cells!.length / CELL }, (_, i) => far.cells![i * CELL + 2]!);
    expect(counts.reduce((a, b) => a + b, 0)).toBe(30_001);
    expect(far.kinds).toContain('airport');
    expect(far.points.some((p) => p.title === 'Big, the first')).toBe(true);
    const near = await osint.layer({ id: 'airports', box: [16.99, 51.09, 17.01, 51.11], zoom: 12 });
    expect(near.cells).toEqual([]);
    expect(near.points.map((p) => [p.title, p.kind])).toEqual([['Big, the first', 'airport']]);
    const item = await osint.item({ id: 'airports', ref: near.points[0]!.ref!, of: near.at });
    expect(item!.point.facts).toContainEqual(['code', 'BIG']);
    expect(await osint.item({ id: 'airports', ref: near.points[0]!.ref!, of: '2020-01-01T00:00:00.000Z' })).toBeNull();
    expect(asked).toBe(1);
  });

  it('outlives a restart; an old one is shown while the new is read, and a cut answer does not replace it', async () => {
    let asked = 0;
    let length = 30_001;
    const osint = boot((url) => (url.includes('ourairports') ? ((asked += 1), new Response(airports(length))) : null));
    await osint.layer(world);
    const file = join(app!.ctx.paths.dataDir, 'osint', 'airports.txt');
    await until(() => existsSync(file));
    const again = new WorldLists(app!.ctx);
    expect((await again.view('airports', WORLD, 1)).all).toBe(30_001);
    expect(asked).toBe(1);
    app!.clock.advanceMinutes(40 * 24 * 60);
    length = 50;
    expect((await again.view('airports', WORLD, 1)).all).toBe(30_001);
    await until(() => asked === 2);
    await new Promise((r) => setTimeout(r, 20));
    expect((await again.view('airports', WORLD, 1)).all).toBe(30_001);
    expect(asked).toBe(2); // a source in trouble is not asked at every move of the map
  });

  it('a silent source is an error, not an empty map', async () => {
    const osint = boot(() => null);
    await expect(osint.layer({ id: 'fires', box: [...WORLD], zoom: 1 })).rejects.toThrow();
    expect((await osint.states()).find((s) => s.id === 'fires')!.error).toContain('HTTP 404');
  });
});

describe('osint world: a line of a list', () => {
  it('a name in quotes comes out without them', () => {
    expect(csvLine('node|1|2|3|base|"Unit ""North"", first | second"', '|')).toEqual(['node', '1', '2', '3', 'base', 'Unit "North", first | second']);
    expect(csvLine('way|1|2|3||Plant "A"', '|')).toEqual(['way', '1', '2', '3', '', 'Plant "A"']);
    expect(csvLine('a,"b, c",')).toEqual(['a', 'b, c', '']);
  });
});

describe('osint world: satellites', () => {
  const HEAD = 'OBJECT_NAME,OBJECT_ID,EPOCH,MEAN_MOTION,ECCENTRICITY,INCLINATION,RA_OF_ASC_NODE,ARG_OF_PERICENTER,MEAN_ANOMALY,EPHEMERIS_TYPE,CLASSIFICATION_TYPE,NORAD_CAT_ID,ELEMENT_SET_NO,REV_AT_EPOCH,BSTAR,MEAN_MOTION_DOT,MEAN_MOTION_DDOT\n';
  const row = (name: string, norad: number, laps: number, node: number) => `${name},1998-067A,2026-12-31T06:00:00.000000,${laps},.0005,51.6,${node},30,${node},0,U,${norad},999,1,.0001,.00001,0\n`;
  const list = HEAD + row('ISS (ZARYA)', 25_544, 15.5, 10) + row('GPS BIIF-1', 36_585, 2.005, 40) + Array.from({ length: 1000 }, (_, i) => row(`STARLINK-${i}`, 60_000 + i, 15.05, i % 360)).join('');

  it('stand where their orbits say, and one asked twice within the hours the source allows is asked once', async () => {
    let asked = 0;
    const osint = boot((url) => (url.includes('celestrak') ? ((asked += 1), new Response(list)) : null));
    const sats = await osint.layer({ id: 'sats', box: [...WORLD], zoom: 1 });
    expect(sats.all).toBe(1002);
    expect(sats.kinds).toEqual(expect.arrayContaining(['station', 'navigation', 'starlink']));
    const station = await osint.layer({ id: 'station' });
    expect(station.points.map((p) => p.title)).toEqual(['ISS']);
    const [, height] = station.points[0]!.facts.find(([l]) => l === 'orbit')!;
    expect(parseInt(height, 10)).toBeGreaterThan(380);
    expect(parseInt(height, 10)).toBeLessThan(440);
    const one = await osint.item({ id: 'sats', ref: 1, of: sats.at });
    expect(one!.point).toMatchObject({ title: 'GPS BIIF-1', kind: 'navigation' });
    expect(one!.path.flat().length).toBeGreaterThan(150);
    expect(asked).toBe(1);
  });

  it('without the orbits the ISS is still found by a second source, and the log hears of a silence once', async () => {
    let second = true;
    const osint = boot((url) => (url.includes('wheretheiss') && second ? new Response(JSON.stringify({ latitude: 27.2, longitude: 72.4, altitude: 421.4, velocity: 27_576, timestamp: 1_798_718_400 })) : null));
    const seen = await osint.layer({ id: 'station' });
    expect(seen).toMatchObject({ partial: true, lines: [], points: [{ title: 'ISS', lat: 27.2, kind: 'station', at: '2026-12-31T12:00:00.000Z' }] });
    second = false;
    const said: string[] = [];
    app!.ctx.log.warn = (m: string) => void said.push(m);
    app!.ctx.log.error = (m: string) => void said.push(m);
    for (let i = 0; i < 4; i++) {
      await expect(osint.layer({ id: 'sats', box: [...WORLD], zoom: 1 })).rejects.toMatchObject({ code: 'UNAVAILABLE' });
      app!.clock.advanceMinutes(1);
    }
    expect(said.filter((m) => m.includes('sats'))).toHaveLength(1);
    expect((await osint.layer({ id: 'station' })).points).toHaveLength(1); // the last place stays
  });

  it('a refusal is taken at its word: two hours of silence', async () => {
    let asked = 0;
    boot((url) => (url.includes('celestrak') ? ((asked += 1), new Response('not updated since', { status: 403 })) : null));
    const sky = new SkyFeed(app!.ctx);
    await expect(sky.view(WORLD)).rejects.toThrow();
    app!.clock.advanceMinutes(60);
    await expect(sky.view(WORLD)).rejects.toThrow();
    expect(asked).toBe(1);
    app!.clock.advanceMinutes(90);
    await expect(sky.view(WORLD)).rejects.toThrow();
    expect(asked).toBe(2);
  });

  it('are told apart by their names', () => {
    expect(['ISS (ZARYA)', 'COSMOS 2500 [GLONASS-M]', 'IRIDIUM 100', 'STARLINK-1', 'NOAA 20'].map(flyerKind)).toEqual(['station', 'navigation', 'network', 'starlink', 'satellite']);
  });
});

describe('osint world: the tiles', () => {
  it('a light street tile keeps everything the map reads', async () => {
    // a file of the window's side: its types belong to another project of this repository
    const { mapStyle } = await vi.importActual<{ mapStyle: (language: string) => StyleSpecification }>('../map/style');
    const kept = new Map(STREET_SPEC.split(';').map((s) => [s.slice(0, s.indexOf(':')), s.slice(s.indexOf(':') + 1).split(',').map((k) => k.replace(/ /g, ''))] as const));
    // «name:ru» holds the separator itself: only the first one divides the layer from its properties
    const read = (e: unknown, into: Set<string>) => {
      if (!Array.isArray(e)) return;
      if ((e[0] === 'get' || e[0] === 'has') && typeof e[1] === 'string') into.add(e[1]);
      for (const part of e) read(part, into);
    };
    for (const language of ['ru', 'pl', 'en']) {
      for (const layer of mapStyle(language).layers) {
        if (!('source' in layer) || layer.source !== 'street') continue;
        const asked = new Set<string>();
        for (const part of [layer.filter, ...Object.values(layer.paint ?? {}), ...Object.values(layer.layout ?? {})]) read(part, asked);
        expect(kept.has(layer['source-layer']!), layer.id).toBe(true);
        expect(kept.get(layer['source-layer']!), layer.id).toEqual(expect.arrayContaining([...asked]));
      }
    }
  });

  it('a tile the core cannot read goes on as it came', () => {
    const odd = bytes('not a tile at all');
    expect(lightStreet(odd)).toBe(odd);
  });

  it('a tile seen once is on the disk; the rain is not, and the oldest leave when there are too many', async () => {
    const asked: string[] = [];
    boot((url) => {
      asked.push(url);
      if (url.includes('weather-maps')) return new Response(JSON.stringify({ host: 'https://tilecache.rainviewer.com', radar: { past: [{ path: '/v2/radar/1' }] } }));
      return new Response(new Uint8Array(1000));
    });
    await new MapTiles(app!.ctx).tile('day', 3, 1, 2);
    await new MapTiles(app!.ctx).tile('radar', 3, 1, 2);
    const folder = join(app!.ctx.paths.dataDir, 'osint', 'tiles');
    await until(() => existsSync(join(folder, 'day', '3', '1-2')));
    expect(existsSync(join(folder, 'radar'))).toBe(false);
    const later = new MapTiles(app!.ctx);
    const before = asked.length;
    expect((await later.tile('day', 3, 1, 2))!.type).toBe('image/jpeg');
    expect(asked).toHaveLength(before);
    app!.clock.advanceMinutes(10);
    await later.tile('day', 3, 1, 3);
    await until(() => existsSync(join(folder, 'day', '3', '1-3')));
    await later.tidy(1500);
    expect([existsSync(join(folder, 'day', '3', '1-2')), existsSync(join(folder, 'day', '3', '1-3'))]).toEqual([false, true]);
    expect(await later.tile('day', 3, 9, 2)).toBeNull();
  });
});
