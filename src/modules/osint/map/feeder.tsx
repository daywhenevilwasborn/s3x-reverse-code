import type { LayerData } from '../contract';
import { askBox, layerDef, type Box, type LayerId } from '../layers';
import type { View } from './engine';

/** How a switched-on layer stands on the screen. `far` = the map has to come closer before its source may be asked. */
export interface LayerNow {
  state: 'loading' | 'ok' | 'far' | 'error';
  count: number | null;
  partial: boolean;
}
export type LayersNow = Partial<Record<LayerId, LayerNow>>;

const TICK_MS = 2500;
/** nothing is asked more often than this, however short its answer lives */
const LEAST_S = 10;
/** a source that failed is tried again after this long, whatever its answer's life */
const AGAIN_MS = 50_000;
/** the live sky follows the view from this zoom; a wider view is one snapshot of the world */
const AIR_ZOOM = 6;

/**
 * Asks for the layers that are on: again when their answer is old, and for another part of the map when the view left
 * the one that was asked. One request per layer at a time; nothing while the window is hidden.
 */
export class Feeder {
  private readonly on = new Map<LayerId, { key: string | null; at: number; busy: boolean; now: LayerNow }>();
  private readonly timer: number;
  private view: View | null = null;

  constructor(
    private readonly ask: (id: LayerId, box?: Box) => Promise<LayerData>,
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
    for (const id of ids) if (!this.on.has(id)) this.on.set(id, { key: null, at: 0, busy: false, now: { state: 'loading', count: null, partial: false } });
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
      const near = id === 'air' && (this.view?.zoom ?? 0) >= AIR_ZOOM;
      const view = def.scope === 'view' || near;
      if (view && !this.view) continue;
      if (def.scope === 'view' && this.view!.zoom < def.minZoom) {
        if (l.now.state !== 'far') {
          l.now = { state: 'far', count: null, partial: false };
          l.key = null;
          this.drop(id);
          this.say();
        }
        continue;
      }
      const box = view ? this.view!.box : undefined;
      const key = box ? askBox(box, def.cell || 1).box.join() : '';
      if (key === l.key && Date.now() - l.at < Math.max(LEAST_S, def.ttl) * 1000) continue;
      void this.fetch(id, l, key, box);
    }
  }

  private async fetch(id: LayerId, l: { key: string | null; at: number; busy: boolean; now: LayerNow }, key: string, box?: Box): Promise<void> {
    l.busy = true;
    let again = 0;
    if (key !== l.key && l.now.state !== 'ok') {
      l.now = { ...l.now, state: 'loading' };
      this.say();
    }
    try {
      const data = await this.ask(id, box);
      if (this.on.get(id) !== l) return;
      this.give(data);
      l.now = { state: 'ok', count: data.lines.length && id === 'cables' ? data.lines.length : data.points.length, partial: data.partial };
    } catch {
      if (this.on.get(id) !== l) return;
      l.now = { ...l.now, state: 'error' };
      again = Math.max(LEAST_S, layerDef(id).ttl) * 1000 - AGAIN_MS;
    } finally {
      l.busy = false;
      l.key = key;
      l.at = Date.now() - again;
    }
    this.say();
  }
}
