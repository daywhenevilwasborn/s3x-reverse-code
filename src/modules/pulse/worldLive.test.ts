import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { aisSelfCheck, isPrivateCallsign, keepSky, parseBaltic, takeAisMessage, vesselKind, worldLive, worldTile } from './worldLive';

let app: TestApp;
afterEach(() => app?.close());

describe('the live map', () => {
  it('reads the Finnish AIS, tells vessel kinds and private flights apart', () => {
    const now = Date.parse('2026-11-30T12:00:00Z');
    const got = parseBaltic(
      {
        features: [
          { mmsi: 1, geometry: { coordinates: [25.0, 59.6] }, properties: { sog: 12.3, cog: 205.9, timestampExternal: now - 60_000 } },
          { mmsi: 2, geometry: { coordinates: [24.0, 91] }, properties: {} },
          { mmsi: 3, geometry: { coordinates: [21.0, 60.0] }, properties: { sog: 102.3, cog: 360 } },
        ],
      },
      now,
    );
    expect(got).toEqual([
      [1, { lon: 25, lat: 59.6, sog: 12.3, cog: 205.9, at: now - 60_000 }],
      [3, { lon: 21, lat: 60, sog: 0, cog: 0, at: now }],
    ]);
    expect([vesselKind(84), vesselKind(70), vesselKind(60), vesselKind(30), vesselKind(52)]).toEqual(['tanker', 'cargo', 'passenger', 'fishing', 'other']);
    expect(['N123AB', 'GABCD', 'DLH4AB', 'RYR12', 'BAW123'].map(isPrivateCallsign)).toEqual([true, true, false, false, false]);
  });

  it('keeps the sky snapshot for the map, gives it only when it is new, and finds it again after a restart', async () => {
    app = createTestApp({ now: '2026-11-30T12:00:00Z', modules: ['pulse'] });
    app.http.handler = () => new Response('no', { status: 503 });
    keepSky(app.ctx, { time: 1_796_040_000, states: [[0, 'N123AB  ', 'US', 0, 0, -80.1, 26.7, 9000, false, 220.4, 45.2], [0, 'DLH4AB', 'DE', 0, 0, 10, 50, 11000, false, 230, 90], [0, 'X', 'DE', 0, 0, 11, 50, 0, true, 0, 0]] });
    const a = await worldLive(app.ctx, 0);
    expect(a.planes.at).toBe(1_796_040_000_000);
    expect(a.planes.list).toEqual([-80.1, 26.7, 45, 220, 9000, 1, 10, 50, 90, 230, 11000, 0]);
    const b = await worldLive(app.ctx, a.planes.at);
    expect(b.planes.list).toEqual([]);
    const row = app.ctx.db.prepare("SELECT value FROM pulse_world WHERE kind = 'sky-snap' AND key = 'latest'").get() as { value: number };
    expect(row.value).toBe(1_796_040_000_000);
  });

  it('takes aisstream messages into the vessels, and refuses a tile out of range', async () => {
    app = createTestApp({ now: '2026-11-30T12:00:00Z', modules: ['pulse'] });
    app.http.handler = () => new Response('no', { status: 503 });
    const now = app.ctx.clock.now().getTime();
    takeAisMessage({ MessageType: 'ShipStaticData', MetaData: { MMSI: 777 }, Message: { ShipStaticData: { Type: 81, Name: 'TANKER ONE' } } }, now);
    takeAisMessage({ MessageType: 'PositionReport', MetaData: { MMSI: 777 }, Message: { PositionReport: { Latitude: 26.5, Longitude: 56.3, Sog: 11.5, Cog: 120 } } }, now);
    const l = await worldLive(app.ctx, 0);
    const i = l.ships.findIndex((_, k) => k % 6 === 0 && l.ships[k] === 56.3 && l.ships[k + 1] === 26.5);
    expect(i).toBeGreaterThanOrEqual(0);
    expect(l.ships.slice(i, i + 5)).toEqual([56.3, 26.5, 11.5, 120, 1]);
    expect(await worldTile(app.ctx, 'night', 9, 0, 0)).toBeNull();
    expect(await worldTile(app.ctx, 'day', 2, 4, 0)).toBeNull();
  });

  it('closes the ship stream nobody looks at without calling it a failure, and still reports a real one', () => {
    class Socket {
      static last: Socket;
      onopen?: () => void;
      onmessage?: (ev: { data: string }) => void;
      onerror?: () => void;
      onclose?: (ev: { code: number; reason: string }) => void;
      closed = 0;
      constructor() {
        Socket.last = this;
      }
      send(): void {}
      close(): void {
        this.closed += 1;
        this.fail();
      }
      fail(): void {
        this.onerror?.();
        this.onclose?.({ code: 1006, reason: '' });
      }
    }
    app = createTestApp({ now: '2026-11-30T12:00:00Z', modules: ['pulse'] });
    app.ctx.secrets.set('pulse.aisstream', 'test-key');
    const warn = vi.spyOn(app.ctx.log, 'warn');
    vi.useFakeTimers();
    vi.stubGlobal('WebSocket', Socket);
    try {
      aisSelfCheck(app.ctx);
      Socket.last.onmessage?.({ data: '{}' });
      vi.advanceTimersByTime(61_000);
      expect(Socket.last.closed).toBe(1);
      expect(warn).not.toHaveBeenCalled();

      aisSelfCheck(app.ctx);
      Socket.last.fail();
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });
});
