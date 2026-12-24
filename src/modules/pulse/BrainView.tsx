import { useEffect, useRef, useState } from 'react';
import { createBrain, type Brain, type BrainLabel } from './brain';
import type { PulseBoard } from './contract';

/*
 * The brain on the Pulse screen. Like the title stage, three draws on an OffscreenCanvas that is never in the page and
 * hands each frame over as an ImageBitmap: a WebGL canvas made or removed in the transparent window flashes white.
 * 30 frames a second while visible, nothing while the window is hidden; one still frame with reduced motion.
 */
// Where the data comes from, one tag per giver: the collector has 27 jobs, and 27 tags lay on top of each other.
const GIVERS: { id: string; label: string; jobs: string[] }[] = [
  { id: 'gecko', label: 'GeckoTerminal · пулы и свечи', jobs: ['gt-new', 'gt-trending', 'history', 'fate', 'new-pools', 'trending'] },
  { id: 'dex', label: 'DexScreener · цены и профили', jobs: ['dex-listed', 'dex-refresh', 'dexscreener'] },
  { id: 'rugcheck', label: 'Rugcheck · проверки', jobs: ['rugcheck', 'dev-fill'] },
  { id: 'helius', label: 'Helius · кошельки', jobs: ['clusters', 'wallets', 'wallets-find'] },
  { id: 'jupiter', label: 'Jupiter · демо-счёт', jobs: ['paper'] },
  { id: 'binance', label: 'Binance · крипта', jobs: ['crypto-candles', 'crypto-funding', 'crypto-demo'] },
  { id: 'macro', label: 'Рынок · страх/жадность', jobs: ['macro'] },
  { id: 'news', label: 'Новости · RSS', jobs: ['news'] },
  { id: 'world', label: 'Мир · небо, суда, ставки', jobs: ['world-bets', 'world-sky', 'world-attention', 'world-ships'] },
  { id: 'lab', label: 'Лаборатория · наш поиск', jobs: ['backtest', 'lab', 'shadow', 'crypto-lab', 'crypto-shadow'] },
];
const giverOf = (job: string): string => GIVERS.find((g) => g.jobs.includes(job))?.id ?? job;

const usd = (n: number | null): string => (n === null ? '—' : n >= 1e6 ? `$${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `$${Math.round(n / 1e3)}k` : `$${Math.round(n)}`);

export function BrainView({ board, onPick }: { board: PulseBoard; onPick: (id: number) => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const brainRef = useRef<Brain | null>(null);
  const lastEvent = useRef<number | null>(null);
  const [labels, setLabels] = useState<BrainLabel[]>([]);
  const [hover, setHover] = useState<{ x: number; y: number; text: string } | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const canvas = ref.current;
    const view = canvas?.getContext('bitmaprenderer');
    if (!canvas || !view) return;
    const off = new OffscreenCanvas(16, 16);
    let brain: Brain;
    try {
      brain = createBrain(off);
    } catch {
      // oxlint-disable-next-line react/set-state-in-effect -- the GPU is an external system: only building the scene tells whether it works
      setFailed(true);
      return;
    }
    brainRef.current = brain;
    const still = () => document.documentElement.dataset.motion === 'reduced' || matchMedia('(prefers-reduced-motion: reduce)').matches;
    const size = () => {
      const density = Math.min(1.5, window.devicePixelRatio || 1);
      const w = Math.max(1, canvas.clientWidth), h = Math.max(1, canvas.clientHeight);
      off.width = Math.round(w * density);
      off.height = Math.round(h * density);
      canvas.width = off.width;
      canvas.height = off.height;
      brain.resize(w, h, density);
    };
    size();
    const ro = new ResizeObserver(size);
    ro.observe(canvas);
    const look = { x: 0, y: 0 }, aim = { x: 0, y: 0 };
    const onMove = (e: PointerEvent) => {
      const r = canvas.getBoundingClientRect();
      aim.x = (e.clientX - r.left) / r.width - 0.5;
      aim.y = (e.clientY - r.top) / r.height - 0.5;
    };
    canvas.addEventListener('pointermove', onMove);
    let raf = 0, prev = 0, clock = 0, lastDraw = 0, frames = 0;
    const frame = (t: number) => {
      raf = requestAnimationFrame(frame);
      if (document.hidden) return;
      const dt = prev ? Math.min(0.1, (t - prev) / 1000) : 0.016;
      prev = t;
      if (still() && frames > 0) return;
      if (t - lastDraw < 32) return;
      lastDraw = t;
      clock += dt;
      look.x += (aim.x - look.x) * 0.06;
      look.y += (aim.y - look.y) * 0.06;
      const ls = brain.render(still() ? 4 : clock, dt, look);
      view.transferFromImageBitmap(off.transferToImageBitmap());
      // the labels move with the picture; a React update ten times a second is enough for them
      if (frames++ % 3 === 0) setLabels(ls);
    };
    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      canvas.removeEventListener('pointermove', onMove);
      brain.dispose();
      brainRef.current = null;
    };
  }, []);

  // new data: the clouds and the source lines; new log lines: sparks
  useEffect(() => {
    const brain = brainRef.current;
    if (!brain) return;
    const now = Date.now();
    brain.setData(
      // a job without a giver of its own (a new one) still gets its tag
      [...GIVERS, ...board.sources.filter((s) => giverOf(s.id) === s.id && !GIVERS.some((g) => g.id === s.id)).map((s) => ({ id: s.id, label: s.label, jobs: [s.id] }))].map((g) => {
        const own = board.sources.filter((s) => g.jobs.includes(s.id));
        const last = Math.max(0, ...own.map((s) => (s.lastAt ? new Date(s.lastAt).getTime() : 0)));
        return { id: g.id, label: g.label, ageMs: last ? now - last : null, error: own.some((s) => !!s.lastError) };
      }),
      board.cloud,
    );
    const newest = board.events[0]?.id ?? 0;
    const fresh = lastEvent.current === null ? board.events.slice(0, 12) : board.events.filter((e) => e.id > lastEvent.current!);
    lastEvent.current = newest;
    brain.spark(fresh.reverse().map((e) => ({ id: e.id, source: giverOf(e.source), tokenId: e.tokenId, kind: e.kind })));
  }, [board]);

  const at = (e: React.PointerEvent | React.MouseEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  if (failed) return null;
  return (
    <div className="pulse-brain">
      <canvas
        ref={ref}
        className="pulse-brain__canvas"
        aria-hidden="true"
        onPointerMove={(e) => {
          const p = at(e);
          const hit = brainRef.current?.pick(p.x, p.y);
          setHover(hit ? { x: p.x, y: p.y, text: `${hit.symbol || '?'} · ${usd(hit.mcapUsd)} · ${hit.score === null ? 'не проверен' : `${hit.score}/100`}` } : null);
        }}
        onPointerLeave={() => setHover(null)}
        onClick={(e) => {
          const p = at(e);
          const hit = brainRef.current?.pick(p.x, p.y);
          if (hit) onPick(hit.id);
        }}
        style={{ cursor: hover ? 'pointer' : 'default' }}
      />
      {labels.map((l) => (
        <span
          key={l.key}
          className={`pulse-brain__tag pulse-brain__tag--${l.kind}${l.hot ? ' is-hot' : ''}${l.error ? ' is-error' : ''}`}
          style={{ transform: `translate(${Math.round(l.x)}px, ${Math.round(l.y)}px)` }}
        >
          {l.text}
          {l.sub !== undefined && <b>{l.sub}</b>}
        </span>
      ))}
      {hover && (
        <span className="pulse-brain__tip" style={{ transform: `translate(${Math.round(hover.x + 14)}px, ${Math.round(hover.y - 10)}px)` }}>
          {hover.text}
        </span>
      )}
    </div>
  );
}
