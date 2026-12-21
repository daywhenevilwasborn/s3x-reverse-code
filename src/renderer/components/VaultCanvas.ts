import { bounds, createSim, reheat, stepSim, type Sim } from '@shared/force';
import { tr } from '@renderer/i18n/language';

export interface CanvasNode {
  id: string;
  label: string;
  /** colour group (folder / tag / type) */
  group: string;
  ghost: boolean;
  degree: number;
  /** a search hit or a direction match */
  hot: boolean;
  /** constellation star: drawn larger, with its note count as label */
  star?: boolean;
}

export interface CanvasEdge {
  a: string;
  b: string;
  weight?: number;
}

export interface CanvasHandlers {
  onHover(id: string | null, at: { x: number; y: number } | null): void;
  onSelect(id: string): void;
}

export interface CanvasPalette {
  groups: string[];
  ghost: string;
  line: string;
  text: string;
  dim: string;
  select: string;
}

/**
 * The vault graph on a 2D canvas: force layout, node size by degree, colour by group, drag (and
 * pin), pan, wheel zoom, hover. Draws only while something moves or changes, and never while the
 * window is hidden.
 */
export class VaultCanvas {
  private readonly ctx: CanvasRenderingContext2D;
  private sim: Sim = createSim([], []);
  private nodes = new Map<string, CanvasNode>();
  private edges: CanvasEdge[] = [];
  private selected: string | null = null;
  private hover: string | null = null;
  private groupColor = new Map<string, string>();
  private view = { x: 0, y: 0, k: 1 };
  private size = { w: 1, h: 1, dpr: 1 };
  private raf = 0;
  private dirty = true;
  private drag: { id: string | null; px: number; py: number; moved: boolean } | null = null;
  private fitted = false;
  private settledFit = false;
  private userView = false;
  private readonly onVisibility = (): void => (document.hidden ? this.halt() : this.kick());
  private reduced = false;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private palette: CanvasPalette,
    private readonly handlers: CanvasHandlers,
  ) {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('canvas 2d is not available');
    this.ctx = ctx;
    canvas.addEventListener('pointerdown', this.onDown);
    canvas.addEventListener('pointermove', this.onMove);
    canvas.addEventListener('pointerup', this.onUp);
    canvas.addEventListener('pointerleave', this.onLeave);
    canvas.addEventListener('wheel', this.onWheel, { passive: false });
    canvas.addEventListener('dblclick', this.onDouble);
    document.addEventListener('visibilitychange', this.onVisibility);
  }

  setReduced(reduced: boolean): void {
    this.reduced = reduced;
  }

  setPalette(palette: CanvasPalette): void {
    this.palette = palette;
    this.groupColor.clear();
    this.dirty = true;
    this.kick();
  }

  /** Replaces the graph; positions of nodes that stay are kept so the picture does not jump. */
  setGraph(nodes: readonly CanvasNode[], edges: readonly CanvasEdge[], seed: string): void {
    const old = new Map(this.sim.nodes.map((n) => [n.id, n]));
    this.nodes = new Map(nodes.map((n) => [n.id, n]));
    this.edges = [...edges];
    const sim = createSim(
      nodes.map((n) => {
        const prev = old.get(n.id);
        return { id: n.id, r: this.radius(n), ...(prev ? { x: prev.x, y: prev.y } : {}) };
      }),
      edges,
      seed,
      nodes.some((n) => n.star) ? 120 : 64,
    );
    for (const n of sim.nodes) {
      const prev = old.get(n.id);
      if (prev) n.pinned = prev.pinned;
    }
    sim.alpha = old.size > 0 ? 0.55 : 1;
    this.sim = sim;
    this.fitted = false;
    this.settledFit = false;
    this.userView = false;
    if (this.reduced) {
      for (let i = 0; i < 400 && stepSim(this.sim); i += 1);
      this.fit();
    }
    this.dirty = true;
    this.kick();
  }

  setSelected(id: string | null): void {
    this.selected = id;
    this.dirty = true;
    this.kick();
  }

  resize(): void {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = this.canvas.clientWidth || 1;
    const h = this.canvas.clientHeight || 1;
    this.size = { w, h, dpr };
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
    this.dirty = true;
    this.kick();
  }

  private radius(n: CanvasNode): number {
    return n.star ? 10 + Math.sqrt(n.degree) * 3.2 : 3.5 + Math.sqrt(Math.max(0, n.degree)) * 2;
  }

  private colorOf(n: CanvasNode): string {
    if (n.ghost) return this.palette.ghost;
    let c = this.groupColor.get(n.group);
    if (!c) {
      c = this.palette.groups[this.groupColor.size % Math.max(1, this.palette.groups.length)] ?? this.palette.text;
      this.groupColor.set(n.group, c);
    }
    return c;
  }

  private fit(): void {
    const b = bounds(this.sim);
    const w = Math.max(40, b.maxX - b.minX);
    const h = Math.max(40, b.maxY - b.minY);
    const k = Math.min(1.6, Math.min((this.size.w - 80) / w, (this.size.h - 80) / h));
    this.view = { k, x: this.size.w / 2 - ((b.minX + b.maxX) / 2) * k, y: this.size.h / 2 - ((b.minY + b.maxY) / 2) * k };
    this.fitted = true;
  }

  private toWorld(px: number, py: number): { x: number; y: number } {
    return { x: (px - this.view.x) / this.view.k, y: (py - this.view.y) / this.view.k };
  }

  private pick(px: number, py: number): string | null {
    const p = this.toWorld(px, py);
    let best: string | null = null;
    let bestD = Infinity;
    for (const n of this.sim.nodes) {
      const d = Math.hypot(n.x - p.x, n.y - p.y);
      if (d <= n.r + 4 / this.view.k && d < bestD) {
        best = n.id;
        bestD = d;
      }
    }
    return best;
  }

  private local(e: PointerEvent): { x: number; y: number } {
    const r = this.canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  private readonly onDown = (e: PointerEvent): void => {
    const p = this.local(e);
    this.drag = { id: this.pick(p.x, p.y), px: p.x, py: p.y, moved: false };
    this.canvas.setPointerCapture(e.pointerId);
  };

  private readonly onMove = (e: PointerEvent): void => {
    const p = this.local(e);
    const d = this.drag;
    if (d) {
      const dx = p.x - d.px;
      const dy = p.y - d.py;
      if (Math.abs(dx) + Math.abs(dy) > 3) d.moved = true;
      if (d.moved) {
        if (d.id) {
          const node = this.sim.nodes[this.sim.index.get(d.id) ?? -1];
          if (node) {
            const w = this.toWorld(p.x, p.y);
            node.x = w.x;
            node.y = w.y;
            node.pinned = true;
            reheat(this.sim, 0.35);
          }
        } else {
          this.view.x += dx;
          this.view.y += dy;
          this.userView = true;
        }
        d.px = p.x;
        d.py = p.y;
        this.dirty = true;
        this.kick();
      }
      return;
    }
    const id = this.pick(p.x, p.y);
    if (id !== this.hover) {
      this.hover = id;
      this.canvas.style.cursor = id ? 'pointer' : '';
      this.dirty = true;
      this.kick();
    }
    this.handlers.onHover(id, id ? p : null);
  };

  private readonly onUp = (e: PointerEvent): void => {
    const d = this.drag;
    this.drag = null;
    if (this.canvas.hasPointerCapture(e.pointerId)) this.canvas.releasePointerCapture(e.pointerId);
    if (d && !d.moved && d.id) this.handlers.onSelect(d.id);
  };

  private readonly onLeave = (): void => {
    if (this.drag) return;
    this.hover = null;
    this.canvas.style.cursor = '';
    this.handlers.onHover(null, null);
    this.dirty = true;
    this.kick();
  };

  /** Double click: unpin a pinned node. */
  private readonly onDouble = (e: MouseEvent): void => {
    const r = this.canvas.getBoundingClientRect();
    const id = this.pick(e.clientX - r.left, e.clientY - r.top);
    const node = id ? this.sim.nodes[this.sim.index.get(id) ?? -1] : undefined;
    if (node?.pinned) {
      node.pinned = false;
      reheat(this.sim, 0.4);
      this.kick();
    }
  };

  private readonly onWheel = (e: WheelEvent): void => {
    e.preventDefault();
    const r = this.canvas.getBoundingClientRect();
    const px = e.clientX - r.left;
    const py = e.clientY - r.top;
    const k = Math.max(0.15, Math.min(4, this.view.k * Math.exp(-e.deltaY * 0.0012)));
    const w = this.toWorld(px, py);
    this.view = { k, x: px - w.x * k, y: py - w.y * k };
    this.userView = true;
    this.dirty = true;
    this.kick();
  };

  /** Pinned node ids (kept by the sim) — shown with a small mark. */
  isPinned(id: string): boolean {
    return this.sim.nodes[this.sim.index.get(id) ?? -1]?.pinned ?? false;
  }

  private kick(): void {
    if (this.raf || document.hidden) return;
    this.raf = requestAnimationFrame(this.frame);
  }

  private halt(): void {
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  private readonly frame = (): void => {
    this.raf = 0;
    const moving = this.reduced ? false : stepSim(this.sim, 1);
    if (!this.fitted && (this.sim.alpha < 0.55 || this.reduced)) this.fit();
    // once the layout has settled, frame it again (unless the user already moved the view)
    if (!this.settledFit && !this.userView && this.sim.alpha < 0.06) {
      this.fit();
      this.settledFit = true;
      this.dirty = true;
    }
    if (moving || this.dirty) {
      this.draw();
      this.dirty = false;
    }
    if (moving || this.dirty) this.kick();
  };

  private draw(): void {
    const { ctx, size, view, palette } = this;
    ctx.setTransform(size.dpr, 0, 0, size.dpr, 0, 0);
    ctx.clearRect(0, 0, size.w, size.h);
    const searching = [...this.nodes.values()].some((n) => n.hot);
    const active = this.hover ?? this.selected;
    const near = new Set<string>();
    if (active) {
      near.add(active);
      for (const e of this.edges) {
        if (e.a === active) near.add(e.b);
        else if (e.b === active) near.add(e.a);
      }
    }
    ctx.save();
    ctx.translate(view.x, view.y);
    ctx.scale(view.k, view.k);
    ctx.lineWidth = 1 / view.k;
    for (const e of this.edges) {
      const a = this.sim.nodes[this.sim.index.get(e.a) ?? -1];
      const b = this.sim.nodes[this.sim.index.get(e.b) ?? -1];
      if (!a || !b) continue;
      const lit = active !== null && (e.a === active || e.b === active);
      ctx.globalAlpha = lit ? 0.9 : active ? 0.12 : 0.32;
      ctx.strokeStyle = lit ? palette.text : palette.line;
      ctx.lineWidth = ((e.weight ? 0.6 + Math.log2(1 + e.weight) : 1) * (lit ? 1.4 : 1)) / view.k;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    const labels: { x: number; y: number; text: string; strong: boolean }[] = [];
    for (const p of this.sim.nodes) {
      const n = this.nodes.get(p.id);
      if (!n) continue;
      const color = this.colorOf(n);
      const faded = (searching && !n.hot) || (active !== null && !near.has(n.id));
      ctx.globalAlpha = faded ? 0.22 : 1;
      ctx.beginPath();
      if (n.ghost) {
        ctx.setLineDash([2.5 / view.k, 2.5 / view.k]);
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.2 / view.k;
        ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
      } else {
        ctx.fillStyle = color;
        ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
        ctx.fill();
        if (n.star) {
          ctx.strokeStyle = palette.line;
          ctx.lineWidth = 1 / view.k;
          ctx.beginPath();
          ctx.arc(p.x, p.y, p.r + 4, 0, Math.PI * 2);
          ctx.stroke();
        }
      }
      if (p.pinned) {
        ctx.fillStyle = palette.text;
        ctx.fillRect(p.x - 1 / view.k, p.y - p.r - 5 / view.k, 2 / view.k, 3 / view.k);
      }
      if (n.id === this.selected || n.hot) {
        ctx.globalAlpha = 1;
        ctx.strokeStyle = n.hot && n.id !== this.selected ? color : palette.select;
        ctx.lineWidth = 1.5 / view.k;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r + 3.5, 0, Math.PI * 2);
        ctx.stroke();
      }
      const showLabel = n.star || n.id === this.selected || n.id === this.hover || n.hot || (this.nodes.size <= 28 && !faded) || (near.has(n.id) && active !== null && this.nodes.size <= 80);
      if (showLabel) labels.push({ x: p.x, y: p.y + p.r + 11 / view.k, text: n.star ? `${tr(n.label)} · ${n.degree}` : tr(n.label), strong: n.id === this.selected || n.id === this.hover });
    }
    ctx.restore();
    ctx.globalAlpha = 1;
    ctx.font = '10px "Geist Mono", ui-monospace, monospace';
    ctx.textAlign = 'center';
    for (const l of labels) {
      ctx.fillStyle = l.strong ? palette.text : palette.dim;
      const text = l.text.length > 26 ? `${l.text.slice(0, 25)}…` : l.text;
      ctx.fillText(text, l.x * view.k + view.x, l.y * view.k + view.y);
    }
  }

  dispose(): void {
    this.halt();
    this.canvas.removeEventListener('pointerdown', this.onDown);
    this.canvas.removeEventListener('pointermove', this.onMove);
    this.canvas.removeEventListener('pointerup', this.onUp);
    this.canvas.removeEventListener('pointerleave', this.onLeave);
    this.canvas.removeEventListener('wheel', this.onWheel);
    this.canvas.removeEventListener('dblclick', this.onDouble);
    document.removeEventListener('visibilitychange', this.onVisibility);
  }
}
