import { join } from 'node:path';
import type { AppContext } from '@main/core/context';
import { Breather } from '@main/core/breathe';
import type { LayerData, LayerItem, OsintPoint } from '../contract';
import { Throttled } from '../feeds/common';
import { csvLine } from '../feeds/lists';
import { osmFacts, OsmLists, osmTags } from '../feeds/osm';
import { layerDef, type Box } from '../layers';
import { readStored, writeStored } from './files';
import { openField, STRIDE, type Field } from './field';
import { isList, LISTS, onOsm, stretchOf, type ListId } from './lists';

/** the second place of every list in the core */
const SECOND = 16;
const PIECE = 2_000_000;
/** A list nobody has looked at for this long is let out of the memory; it stays on the disk. */
const FORGET_MS = 15 * 60_000;
/** After a source failed it is left alone for this long, or an open map would knock on it at every move. */
const REST_MS = 60_000;
const THROTTLED_MS = 30 * 60_000;
/** From here on every place is drawn by itself, with its picture: by the zoom, how many the view may hold. */
const ALONE: [zoom: number, most: number][] = [
  [14, 4000],
  [10, 1500],
  [0, 250],
];
const MARKS_MAX = 7000;

interface Open {
  text: Buffer;
  field: Field;
  slot: number;
  count: number;
  at: number;
}

/** A square of this level is about eight points of the screen wide at this zoom. */
export const levelOf = (zoom: number): number => Math.max(4, Math.min(30, Math.round(zoom) + 6));

/** The world lists: read once in days, kept on the disk, and shown by the view from any height. */
export class WorldLists {
  private readonly open = new Map<ListId, Open>();
  private readonly opening = new Map<ListId, Promise<Open>>();
  private readonly fetching = new Map<ListId, Promise<Open>>();
  private readonly failed = new Map<ListId, { at: number; error: Error }>();
  private readonly used = new Map<ListId, number>();
  private readonly items = new Map<string, OsintPoint>();
  /** goes out of the memory together with its list */
  private readonly whole = new WeakMap<Open, { at: string; points: OsintPoint[] }>();
  private readonly osm: OsmLists;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly ctx: AppContext) {
    this.osm = new OsmLists(ctx);
  }

  async view(id: ListId, box: Box, zoom: number): Promise<LayerData> {
    const list = await this.ready(id);
    const def = LISTS[id];
    let marks = list.field.view(box, levelOf(zoom));
    const alone = marks.total <= ALONE.find(([z]) => zoom >= z)![1];
    for (let level = levelOf(zoom) - 1; !alone && marks.marks.length / STRIDE > MARKS_MAX && level > 3; level--) marks = list.field.view(box, level);
    const data: LayerData = { id, at: new Date(list.at).toISOString(), points: [], lines: [], partial: false, cells: [], kinds: [], total: marks.total, all: list.count };
    if (alone) {
      const each = list.field.view(box, null).marks;
      for (let i = 0; i < each.length; i += STRIDE) {
        const p = this.point(id, list, each[i + 3]!);
        if (p) data.points.push(p);
      }
      return data;
    }
    const kinds = new Map<string, number>();
    const heavy: { ref: number; weight: number }[] = [];
    for (let i = 0; i < marks.marks.length; i += STRIDE) {
      const [lon, lat, n, ref, weight] = marks.marks.subarray(i, i + STRIDE) as unknown as [number, number, number, number, number];
      const kind = def.kind(this.line(list, ref));
      if (!kinds.has(kind)) kinds.set(kind, kinds.size);
      data.cells!.push(Math.round(lon * 1e5) / 1e5, Math.round(lat * 1e5) / 1e5, n, ref, kinds.get(kind)!);
      if (def.top && weight > 0) heavy.push({ ref, weight });
    }
    data.kinds = [...kinds.keys()];
    heavy.sort((a, b) => b.weight - a.weight);
    data.points = heavy.slice(0, def.top).flatMap((h) => this.point(id, list, h.ref) ?? []);
    return data;
  }

  /** Every place of a list, for a list short enough to be looked through. */
  async every(id: ListId): Promise<{ at: string; points: OsintPoint[] }> {
    const list = await this.ready(id);
    const known = this.whole.get(list);
    if (known) return known;
    const { marks } = list.field.view([-180, -90, 180, 90], null);
    const points: OsintPoint[] = [];
    for (let i = 3; i < marks.length; i += STRIDE) {
      const p = this.point(id, list, marks[i]!);
      if (p) points.push(p);
    }
    const whole = { at: new Date(list.at).toISOString(), points };
    this.whole.set(list, whole);
    return whole;
  }

  /** One place with everything its source says of it; null when the list has been read anew since the mark was drawn. */
  async item(id: ListId, ref: number, of: string): Promise<LayerItem | null> {
    const list = await this.ready(id);
    if (new Date(list.at).toISOString() !== of || ref >= list.text.length) return null;
    const key = `${id} ${ref} ${of}`;
    const known = this.items.get(key);
    const path = stretchOf(id, this.line(list, ref));
    if (known) return { point: known, path };
    const point = this.point(id, list, ref);
    if (!point) return null;
    const tags = onOsm(id) ? await osmTags(this.ctx, point.id) : null;
    if (tags && onOsm(id)) {
      const more = osmFacts(id, tags).flatMap(([label, value]) => (value && !point.facts.some(([l]) => l === label) ? [[label, String(value).slice(0, 300)] as OsintPoint['facts'][number]] : []));
      point.facts = [...more, ...point.facts];
      if (!point.title && tags['name']) point.title = tags['name'].slice(0, 200);
    }
    this.items.set(key, point);
    if (this.items.size > 400) this.items.delete(this.items.keys().next().value!);
    return { point, path };
  }

  private line(list: Open, ref: number): string[] {
    const end = list.text.indexOf(10, ref);
    return csvLine(list.text.toString('utf8', ref, end < 0 ? list.text.length : end), '|');
  }

  private point(id: ListId, list: Open, ref: number): OsintPoint | null {
    const p = LISTS[id].point(this.line(list, ref));
    return p ? { ...p, ref } : null;
  }

  // ── from the source to the memory ─────────────────────────────────────────

  private path(id: ListId): string {
    return join(this.ctx.paths.dataDir, 'osint', `${id}.txt`);
  }

  /** The list in memory: from there, from the disk, or from its source. An old one answers while the new one is on its way. */
  private async ready(id: ListId): Promise<Open> {
    const now = this.ctx.clock.now().getTime();
    this.used.set(id, now);
    this.letGo();
    const list = this.open.get(id) ?? (await this.once(this.opening, id, () => this.fromDisk(id)));
    if (now - list.at > layerDef(id).ttl * 1000 && !this.resting(id, now)) void this.once(this.fetching, id, () => this.fetch(id)).catch(() => undefined);
    return list;
  }

  private resting(id: ListId, now: number): Error | null {
    const f = this.failed.get(id);
    return f && now - f.at < (f.error instanceof Throttled ? THROTTLED_MS : REST_MS) ? f.error : null;
  }

  private once(jobs: Map<ListId, Promise<Open>>, id: ListId, job: () => Promise<Open>): Promise<Open> {
    const busy = jobs.get(id);
    if (busy) return busy;
    const run = job().finally(() => jobs.delete(id));
    jobs.set(id, run);
    return run;
  }

  private async fromDisk(id: ListId): Promise<Open> {
    const kept = await readStored(this.path(id));
    if (kept) return this.take(id, kept.bytes, kept.at);
    const rest = this.resting(id, this.ctx.clock.now().getTime());
    if (rest) throw rest;
    return this.once(this.fetching, id, () => this.fetch(id));
  }

  private async fetch(id: ListId): Promise<Open> {
    try {
      const text = Buffer.from(await LISTS[id].read(this.ctx, this.osm));
      const at = this.ctx.clock.now().getTime();
      const list = await this.take(id, text, at);
      this.failed.delete(id);
      await writeStored(this.path(id), text, at).catch((e: unknown) => this.ctx.log.warn(`osint: ${id} not kept`, e));
      return list;
    } catch (e) {
      const error = e instanceof Error ? e : new Error(String(e));
      this.failed.set(id, { at: this.ctx.clock.now().getTime(), error });
      throw error;
    }
  }

  private async take(id: ListId, text: Buffer, at: number): Promise<Open> {
    const def = LISTS[id];
    const old = this.open.get(id);
    const slot = old?.slot === def.slot ? def.slot + SECOND : def.slot;
    const field = openField(slot, def.columns);
    const rest = new Breather();
    for (let from = 0; from < text.length; ) {
      let end = Math.min(text.length, from + PIECE);
      if (end < text.length) end = text.lastIndexOf(10, end) + 1 || text.length;
      field.feed(text.subarray(from, end), from);
      from = end;
      await rest.breathe();
    }
    const count = field.end();
    if (count < def.least) {
      field.drop();
      throw new Error(`osint: the list of ${id} has only ${count} places`);
    }
    const list: Open = { text, field, slot, count, at };
    this.open.set(id, list);
    old?.field.drop();
    return list;
  }

  /** Lists nobody looks at leave the memory. */
  private letGo(): void {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      const now = this.ctx.clock.now().getTime();
      for (const [id, list] of this.open) {
        if (now - (this.used.get(id) ?? 0) < FORGET_MS) continue;
        list.field.drop();
        this.open.delete(id);
      }
      if (this.open.size) this.letGo();
    }, FORGET_MS / 3);
    this.timer.unref();
  }
}

export { isList };
