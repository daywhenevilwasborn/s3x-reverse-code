import type { AppContext } from '@main/core/context';
import { CHOKEPOINTS } from './chokepoints';

/**
 * The live map of «Мир», with the ships. What the fund's screen showed, from what is open to anyone:
 *
 * - the picture of the Earth: Sentinel-2 cloudless (EOX, the 2016 mosaic, CC BY 4.0) by day and NASA's Black Marble
 *   (VIIRS, the night lights) — tiles fetched here, in the main process (the window's policy lets no page reach out),
 *   kept in memory while REVERSE runs;
 * - ships right now: the Finnish open AIS (Digitraffic, the Baltic, no key), and the whole world's straits through
 *   aisstream.io once the owner puts in its free key (a WebSocket, open only while the map is looked at);
 * - aircraft: every airborne one of the last OpenSky snapshot (every 16 minutes; the map moves each along its heading
 *   at its speed between snapshots, so the sky is alive, and says how old the snapshot is).
 */

const UA = 'S3X-REVERSE/0.1 (desktop app)';

// ── tiles ───────────────────────────────────────────────────────────────────

export type TileSrc = 'day' | 'night';
/** the deepest zoom each source draws */
export const TILE_MAX: Record<TileSrc, number> = { day: 13, night: 8 };
const tileUrl = (src: TileSrc, z: number, x: number, y: number) =>
  src === 'day'
    ? `https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless_3857/default/g/${z}/${y}/${x}.jpg`
    : `https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/VIIRS_Black_Marble/default/2016-01-01/GoogleMapsCompatible_Level8/${z}/${y}/${x}.png`;

const TILE_KEEP = 500;
const tiles = new Map<string, { data: string; type: string }>();
const tileWait = new Map<string, Promise<{ data: string; type: string } | null>>();

/** One map tile as base64, or null when there is none (out of range, or the source said no). */
export async function worldTile(ctx: AppContext, src: TileSrc, z: number, x: number, y: number): Promise<{ data: string; type: string } | null> {
  const n = 2 ** z;
  if (!Number.isInteger(z) || z < 0 || z > TILE_MAX[src] || !Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= n || y >= n) return null;
  const key = `${src}/${z}/${x}/${y}`;
  const hit = tiles.get(key);
  if (hit) {
    tiles.delete(key);
    tiles.set(key, hit);
    return hit;
  }
  const busy = tileWait.get(key);
  if (busy) return busy;
  const job = (async () => {
    try {
      const res = await ctx.http(tileUrl(src, z, x, y), {
        headers: { 'user-agent': UA },
        signal: AbortSignal.timeout(20_000),
      });
      if (!res.ok) return null;
      const got = {
        data: Buffer.from(await res.arrayBuffer()).toString('base64'),
        type: res.headers.get('content-type') ?? (src === 'day' ? 'image/jpeg' : 'image/png'),
      };
      tiles.set(key, got);
      while (tiles.size > TILE_KEEP) tiles.delete(tiles.keys().next().value!);
      return got;
    } catch {
      return null;
    } finally {
      tileWait.delete(key);
    }
  })();
  tileWait.set(key, job);
  return job;
}

// ── ships ───────────────────────────────────────────────────────────────────

interface Vessel {
  lon: number;
  lat: number;
  /** knots */
  sog: number;
  /** degrees from north */
  cog: number;
  /** when the position was heard, epoch ms */
  at: number;
}
const vessels = new Map<number, Vessel>();
/** AIS ship type and name by MMSI */
const shipMeta = new Map<number, { type: number; name: string }>();
let balticAt = 0;
let balticMetaAt = 0;
let balticBusy = false;
const VESSEL_KEEP_MS = 30 * 60_000;

/** The kind of a vessel by its AIS type code, as the map colours it. */
export function vesselKind(type: number): 'tanker' | 'cargo' | 'passenger' | 'fishing' | 'other' {
  if (type >= 80 && type <= 89) return 'tanker';
  if (type >= 70 && type <= 79) return 'cargo';
  if (type >= 60 && type <= 69) return 'passenger';
  if (type === 30) return 'fishing';
  return 'other';
}
const KIND_CODE = {
  tanker: 1,
  cargo: 2,
  passenger: 3,
  fishing: 4,
  other: 0,
} as const;

/** Digitraffic's answer of where every vessel is. */
export function parseBaltic(j: unknown, now: number): [number, Vessel][] {
  const feats =
    (
      j as {
        features?: {
          mmsi?: number;
          geometry?: { coordinates?: number[] };
          properties?: Record<string, unknown>;
        }[];
      }
    )?.features ?? [];
  const out: [number, Vessel][] = [];
  for (const f of feats) {
    const mmsi = Number(f.mmsi ?? f.properties?.['mmsi']);
    const [lon, lat] = f.geometry?.coordinates ?? [];
    if (!Number.isFinite(mmsi) || typeof lon !== 'number' || typeof lat !== 'number' || Math.abs(lat) > 85) continue;
    const p = f.properties ?? {};
    const at = Number(p['timestampExternal']);
    const sog = Number(p['sog']);
    const cog = Number(p['cog']);
    out.push([
      mmsi,
      {
        lon,
        lat,
        sog: Number.isFinite(sog) && sog <= 50 ? sog : 0,
        cog: Number.isFinite(cog) && cog < 360 ? cog : 0,
        at: Number.isFinite(at) ? Math.min(at, now) : now,
      },
    ]);
  }
  return out;
}

async function refreshBaltic(ctx: AppContext): Promise<void> {
  const now = ctx.clock.now().getTime();
  if (balticBusy || now - balticAt < 60_000) return;
  balticBusy = true;
  const headers = {
    accept: 'application/json',
    'user-agent': UA,
    'digitraffic-user': 'S3X-REVERSE',
  };
  try {
    if (now - balticMetaAt > 6 * 3_600_000) {
      const res = await ctx.http('https://meri.digitraffic.fi/api/ais/v1/vessels', { headers, signal: AbortSignal.timeout(30_000) });
      if (res.ok) {
        for (const v of (await res.json()) as {
          mmsi?: number;
          shipType?: number;
          name?: string;
        }[])
          if (typeof v.mmsi === 'number')
            shipMeta.set(v.mmsi, {
              type: Number(v.shipType) || 0,
              name: String(v.name ?? '').trim(),
            });
        balticMetaAt = now;
      }
    }
    const res = await ctx.http('https://meri.digitraffic.fi/api/ais/v1/locations', { headers, signal: AbortSignal.timeout(30_000) });
    if (res.ok) {
      for (const [mmsi, v] of parseBaltic(await res.json(), now)) vessels.set(mmsi, v);
      balticAt = now;
    }
  } catch (e) {
    ctx.log.warn(`pulse: Балтика AIS — ${(e as Error).message}`);
  } finally {
    balticBusy = false;
  }
}

/*
 * aisstream.io: the world's coastal receivers in one WebSocket. Only the straits are asked for (a box round each of
 * the 28 chokepoints), so the stream stays small; it is open only while the map is being looked at.
 */
let stream: WebSocket | null = null;
/** what the stream said since it opened: messages taken, the service's own error, how it closed */
const aisSeen = { messages: 0, error: '', closed: '' };
let watchedUntil = 0;
let streamTimer: ReturnType<typeof setInterval> | null = null;

/** One aisstream message into the vessel table. */
export function takeAisMessage(m: unknown, now: number): void {
  const msg = m as {
    MessageType?: string;
    MetaData?: {
      MMSI?: number;
      ShipName?: string;
      latitude?: number;
      longitude?: number;
    };
    Message?: Record<string, Record<string, unknown>>;
  };
  const mmsi = Number(msg.MetaData?.MMSI);
  if (!Number.isFinite(mmsi)) return;
  if (msg.MessageType === 'PositionReport') {
    const p = msg.Message?.['PositionReport'] ?? {};
    const lat = Number(p['Latitude'] ?? msg.MetaData?.latitude);
    const lon = Number(p['Longitude'] ?? msg.MetaData?.longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 85) return;
    const sog = Number(p['Sog']);
    const cog = Number(p['Cog']);
    vessels.set(mmsi, {
      lon,
      lat,
      sog: Number.isFinite(sog) && sog <= 50 ? sog : 0,
      cog: Number.isFinite(cog) && cog < 360 ? cog : 0,
      at: now,
    });
  } else if (msg.MessageType === 'ShipStaticData') {
    const s = msg.Message?.['ShipStaticData'] ?? {};
    shipMeta.set(mmsi, {
      type: Number(s['Type']) || 0,
      name: String(s['Name'] ?? msg.MetaData?.ShipName ?? '').trim(),
    });
  }
}

function watchStream(ctx: AppContext): void {
  const key = ctx.secrets.get('pulse.aisstream');
  watchedUntil = Date.now() + 90_000;
  if (!key || stream || typeof WebSocket === 'undefined') return;
  const boxes = Object.values(CHOKEPOINTS).map((c) => [
    [c.lat - 2, c.lon - 2.5],
    [c.lat + 2, c.lon + 2.5],
  ]);
  aisSeen.messages = 0;
  aisSeen.error = '';
  aisSeen.closed = '';
  const ws = new WebSocket('wss://stream.aisstream.io/v0/stream');
  ws.binaryType = 'arraybuffer';
  stream = ws;
  const text = new TextDecoder();
  ws.onopen = () =>
    ws.send(
      JSON.stringify({
        APIKey: key,
        BoundingBoxes: boxes,
        FilterMessageTypes: ['PositionReport', 'ShipStaticData'],
      }),
    );
  ws.onmessage = (ev) => {
    try {
      const m = JSON.parse(typeof ev.data === 'string' ? ev.data : text.decode(ev.data as ArrayBuffer)) as { error?: string };
      if (typeof m.error === 'string') aisSeen.error = m.error;
      else {
        aisSeen.messages += 1;
        takeAisMessage(m, Date.now());
      }
    } catch {
      // a broken message is skipped
    }
  };
  // a socket we closed ourselves may still report an error on its way out: that is no trouble
  ws.onerror = () => {
    if (stream !== ws) return;
    ctx.log.warn(aisSeen.messages > 0 ? 'pulse: aisstream — соединение оборвалось' : 'pulse: aisstream — соединение не удалось (ключ?)');
  };
  ws.onclose = (ev) => {
    aisSeen.closed = `${ev.code}${ev.reason ? ` ${ev.reason}` : ''}`;
    if (stream === ws) stream = null;
  };
  streamTimer ??= setInterval(() => {
    if (stream && Date.now() > watchedUntil) {
      const ours = stream;
      stream = null;
      ours.close();
    }
    if (!stream && streamTimer) {
      clearInterval(streamTimer);
      streamTimer = null;
    }
  }, 30_000);
  streamTimer.unref?.();
}

/**
 * The key checks itself: a little after the start, when a key is there, the
 * stream is opened for 40 seconds; what came is written to the log and kept (state 'pulse.ais.check') for a look.
 */
export function aisSelfCheck(ctx: AppContext): void {
  if (!ctx.secrets.get('pulse.aisstream')) return;
  watchStream(ctx);
  watchedUntil = Date.now() + 40_000;
  const t = setTimeout(() => {
    const verdict = aisSeen.messages > 0 ? `работает: за 40 с пришло ${aisSeen.messages} сообщений о судах в проливах` : aisSeen.error ? `сервис ответил ошибкой: ${aisSeen.error}` : `сообщений не пришло${aisSeen.closed ? ` (закрыто: ${aisSeen.closed})` : ''}`;
    ctx.state.set('pulse.ais.check', JSON.stringify({ at: new Date().toISOString(), messages: aisSeen.messages, error: aisSeen.error, closed: aisSeen.closed, vessels: vessels.size }));
    if (aisSeen.messages > 0) ctx.log.info(`pulse: aisstream — ${verdict}`);
    else ctx.log.warn(`pulse: aisstream — ${verdict}`);
  }, 45_000);
  t.unref?.();
}

// ── aircraft ────────────────────────────────────────────────────────────────

/** A callsign that is the aircraft's own registration (N123AB, GABCD, DIEXY): a private or business flight. */
export const isPrivateCallsign = (cs: string): boolean => /^N\d[0-9A-Z]{0,4}$/.test(cs) || /^[A-Z]{5,6}$/.test(cs);

/** flat per aircraft: lon, lat, heading°, speed m/s, altitude m, private 0/1; and their callsigns in the same order */
let sky: { at: number; list: number[]; calls: string[] } = { at: 0, list: [], calls: [] };

/** Keeps every airborne aircraft of an OpenSky answer for the map (and in the database, for after a restart). */
export function keepSky(ctx: AppContext, j: unknown): void {
  const states = (j as { time?: number; states?: unknown[][] })?.states ?? [];
  const list: number[] = [];
  const calls: string[] = [];
  for (const s of states) {
    const lon = s[5],
      lat = s[6];
    if (typeof lon !== 'number' || typeof lat !== 'number' || s[8] === true || Math.abs(lat) > 85) continue;
    // a transponder now and then says 1 300 m/s: faster than any airliner, so the speed is unknown and the glyph stands
    const v = typeof s[9] === 'number' && s[9] <= 330 ? s[9] : 0;
    const hdg = typeof s[10] === 'number' ? s[10] : 0;
    const alt = typeof s[7] === 'number' ? s[7] : typeof s[13] === 'number' ? s[13] : 0;
    const cs = typeof s[1] === 'string' ? s[1].trim() : '';
    list.push(Math.round(lon * 1e4) / 1e4, Math.round(lat * 1e4) / 1e4, Math.round(hdg), Math.round(v), Math.round(alt), isPrivateCallsign(cs) ? 1 : 0);
    calls.push(cs);
  }
  if (!list.length) return;
  const t = (j as { time?: number }).time;
  sky = {
    at: typeof t === 'number' ? t * 1000 : ctx.clock.now().getTime(),
    list,
    calls,
  };
  try {
    ctx.db.prepare("INSERT OR REPLACE INTO pulse_world (kind, key, at, value, label, extra) VALUES ('sky-snap', 'latest', 'latest', ?, ?, ?)").run(sky.at, 'снимок неба', JSON.stringify({ list, calls }));
  } catch (e) {
    ctx.log.warn(`pulse: снимок неба не сохранён — ${(e as Error).message}`);
  }
}

function skyNow(ctx: AppContext): typeof sky {
  if (sky.at) return sky;
  const row = ctx.db.prepare("SELECT value, extra FROM pulse_world WHERE kind = 'sky-snap' AND key = 'latest'").get() as { value: number; extra: string } | undefined;
  if (row) {
    try {
      const x = JSON.parse(row.extra) as number[] | { list: number[]; calls?: string[] };
      sky = Array.isArray(x) ? { at: row.value, list: x, calls: [] } : { at: row.value, list: x.list, calls: x.calls ?? [] };
    } catch {
      // a broken snapshot: the next one replaces it
    }
  }
  return sky;
}

// ── what the map asks for ───────────────────────────────────────────────────

export interface WorldLive {
  now: number;
  /** flat per vessel: lon, lat, speed kn, course°, kind (0 other, 1 tanker, 2 cargo, 3 passenger, 4 fishing), age s */
  ships: number[];
  /** the vessels' names in the same order (MMSI when the name is not known) */
  shipNames: string[];
  shipsFrom: { baltic: boolean; world: boolean };
  /** the aircraft snapshot and its callsigns; empty when the asker already has this one (`since`) */
  planes: { at: number; list: number[]; calls: string[] };
  aisKey: boolean;
}

export async function worldLive(ctx: AppContext, since = 0): Promise<WorldLive> {
  watchStream(ctx);
  await refreshBaltic(ctx);
  const now = ctx.clock.now().getTime();
  const ships: number[] = [];
  const shipNames: string[] = [];
  for (const [mmsi, v] of vessels) {
    if (now - v.at > VESSEL_KEEP_MS) {
      vessels.delete(mmsi);
      continue;
    }
    ships.push(
      Math.round(v.lon * 1e4) / 1e4,
      Math.round(v.lat * 1e4) / 1e4,
      Math.round(v.sog * 10) / 10,
      Math.round(v.cog),
      KIND_CODE[vesselKind(shipMeta.get(mmsi)?.type ?? 0)],
      Math.round((now - v.at) / 1000),
    );
    shipNames.push(shipMeta.get(mmsi)?.name || `MMSI ${mmsi}`);
  }
  const s = skyNow(ctx);
  return {
    now,
    ships,
    shipNames,
    shipsFrom: { baltic: balticAt > 0, world: stream !== null },
    planes: s.at && s.at > since ? s : { at: s.at, list: [], calls: [] },
    aisKey: ctx.secrets.get('pulse.aisstream') !== null,
  };
}
