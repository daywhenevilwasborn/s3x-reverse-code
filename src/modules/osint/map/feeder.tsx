import type { LayerData } from '../contract';
import { askBox, layerDef, type Box, type LayerId } from '../layers';
import type { View } from './engine';

/** How a switched-on layer stands on the screen. */
export interface LayerNow {
  state: 'loading' | 'ok' | 'error';
  count: number | null;
  partial: boolean;
}
export type LayersNow = Partial<Record<LayerId, LayerNow>>;

const TICK_MS = 2500;
/** nothing is asked more often than this, however short its answer lives */
const LEAST_S = 5;
/** a source that failed is tried again after this long, whatever its answer's life */
const AGAIN_MS = 50_000;
/** … and one that gave its last answer while it reads the new one: that asking waits for the new */
const STALE_MS = 1500;
/** the live sky follows the view from this zoom; a wider view is one snapshot of the world */
const AIR_ZOOM = 6;
/** a `field` layer is asked for this much more than the screen on every side, so a small move finds it drawn already */
const MARGIN = 0.35;
/** … and again once the map came closer or went away by this much: the marks have another size there */
const ZOOM_STEP = 0.5;

interface On {
  key: string | null;
  at: number;
  busy: boolean;
  now: LayerNow;
  /** what of the world a `field` layer was asked for */
  box: Box | null;
  zoom: number;
}

const holds = (a: Box, b: Box): boolean => a[0] <= b[0] && a[1] <= b[1] && a[2] >= b[2] && a[3] >= b[3];
export function wider(b: Box): Box {
  const [w, h] = [(b[2] - b[0]) * MARGIN, (b[3] - b[1]) * MARGIN];
  return [Math.max(-180, b[0] - w), Math.max(-90, b[1] - h), Math.min(180, b[2] + w), Math.min(90, b[3] + h)];
}

/**
 * Asks for the layers that are on: again when their answer is old, and for another part of the map when the view left
 * the one that was asked. One request per layer at a time; nothing while the window is hidden.
 */
export class Feeder {
  private readonly on = new Map<LayerId, On>();
  private readonly timer: number;
  private view: View | null = null;

  constructor(
    private readonly ask: (id: LayerId, box?: Box, zoom?: number) => Promise<LayerData>,
    private readonly give: (data: LayerData) => void,
    private readonly drop: (id: LayerId) => void,
    private readonly tell: (now: LayersNow) => void,
  ) {
    this.timer = window.setInterval(() => this.tick(), TICK_MS);
  }

  dispose(): void {
    window.clearInterval(this.timer);
    this.on.clear();
  }

  setOn(ids: readonly LayerId[]): void {
    for (const id of this.on.keys()) {
      if (ids.includes(id)) continue;
      this.on.delete(id);
      this.drop(id);
    }
    for (const id of ids) if (!this.on.has(id)) this.on.set(id, { key: null, at: 0, busy: false, now: { state: 'loading', count: null, partial: false }, box: null, zoom: 0 });
    this.tick();
    this.say();
  }

  setView(view: View): void {
    this.view = view;
    this.tick();
  }

  /** Asks a layer again at once (something of ours changed). */
  refresh(id: LayerId): void {
    const l = this.on.get(id);
    if (l) l.at = 0;
    this.tick();
  }

  private say(): void {
    this.tell(Object.fromEntries([...this.on].map(([id, l]) => [id, l.now])));
  }

  private tick(): void {
    if (document.hidden) return;
    for (const [id, l] of this.on) {
      if (l.busy) continue;
      const def = layerDef(id);
      const fresh = Date.now() - l.at < Math.max(LEAST_S, def.ttl) * 1000;
      if (def.scope === 'field') {
        if (!this.view) continue;
        const { box, zoom } = this.view;
        if (fresh && l.box && holds(l.box, box) && Math.abs(zoom - l.zoom) < ZOOM_STEP) continue;
        l.box = wider(box);
        l.zoom = zoom;
        void this.fetch(id, l, '', l.box, zoom);
        continue;
      }
      const box = id === 'air' && (this.view?.zoom ?? 0) >= AIR_ZOOM ? this.view!.box : undefined;
      const key = box ? askBox(box, 1).box.join() : '';
      if (key === l.key && fresh) continue;
      void this.fetch(id, l, key, box);
    }
  }

  private async fetch(id: LayerId, l: On, key: string, box?: Box, zoom?: number): Promise<void> {
    l.busy = true;
    let again = 0;
    const life = Math.max(LEAST_S, layerDef(id).ttl) * 1000;
    if (key !== l.key && l.now.state !== 'ok') {
      l.now = { ...l.now, state: 'loading' };
      this.say();
    }
    try {
      const data = await this.ask(id, box, zoom);
      if (this.on.get(id) !== l) return;
      this.give(data);
      l.now = { state: 'ok', count: data.all ?? (id === 'cables' ? data.lines.length : data.points.length), partial: data.partial };
      if (data.stale) again = Math.max(0, life - STALE_MS);
    } catch {
      if (this.on.get(id) !== l) return;
      l.now = { ...l.now, state: 'error' };
      again = Math.max(0, life - AGAIN_MS);
    } finally {
      l.busy = false;
      l.key = key;
      l.at = Date.now() - again;
    }
    this.say();
    // the map may have moved on while the answer was on its way
    if (layerDef(id).scope === 'field' && l.now.state === 'ok') this.tick();
  }
}
