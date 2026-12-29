import { useEffect, useMemo, useRef, useState } from 'react';
import { Empty } from '@renderer/components/ui';
import { uiLocale } from '@renderer/i18n/language';
import { ru } from '@renderer/i18n/ru';
import { api } from '@renderer/lib/api';
import { cx } from '@renderer/lib/cx';
import { errorText } from '@renderer/lib/errors';
import { formatDateTime, formatTime } from '@renderer/lib/format';
import { useQuery } from '@renderer/lib/use-query';
import { pulseContract } from './contract';
import type { DepthCheck, DepthFrame, DepthMap, DepthTile, DepthTrade } from './depth';
import { GRID, reliefOf, tileBoxes, type Relief } from './depthGrid';
import { createDepthScene, type DepthLevel, type DepthScene } from './depthScene';
import { priceText as price } from './price';

const pulse = api(pulseContract);
const t = ru.pulse.depth;
const HOURS = [1, 6, 24, 48] as const;
const LIVE_MS = 5_000;
/** trades kept on the map while it is open */
const TRADES = 4_000;

const coin = (pair: string): string => pair.replace(/USDT$/, '');
const money = (n: number): string => `$${n.toLocaleString(uiLocale(), { notation: 'compact', maximumFractionDigits: n >= 1e6 ? 1 : 0 })}`;
const signed = (n: number, d = 1): string => `${n > 0 ? '+' : n < 0 ? '−' : ''}${Math.abs(n).toLocaleString(uiLocale(), { maximumFractionDigits: d })}%`;
const iso = (ms: number): string => new Date(ms).toISOString();

/** The market as tiles: a coin's area is the day's money in it, its light the day's move. A click opens its book. */
function Tiles({ tiles, pair, held, onPick }: { tiles: DepthTile[]; pair: string; held: ReadonlySet<string>; onPick: (p: string) => void }) {
  const boxes = useMemo(() => tileBoxes(tiles, 1500, 156), [tiles]);
  return (
    <div className="pulse-tiles" role="group" aria-label={t.tiles}>
      {boxes.map((b) => (
        <button
          key={b.pair}
          type="button"
          className={cx('pulse-tiles__t', b.chg24 >= 0 ? 'is-up' : 'is-down', b.pair === pair && 'is-on')}
          aria-pressed={b.pair === pair}
          style={{ left: `${b.x}%`, top: `${b.y}%`, width: `${b.w}%`, height: `${b.h}%`, '--k': `${Math.round(8 + Math.min(1, Math.abs(b.chg24) / 8) * 50)}%` } as React.CSSProperties}
          title={`${coin(b.pair)} · ${price(b.price)} · ${signed(b.chg24)} · ${money(b.vol24)}`}
          onClick={() => onPick(b.pair)}
        >
          <b>
            {coin(b.pair)}
            {held.has(b.pair) && <i title={t.held}>◆</i>}
          </b>
          <span>{signed(b.chg24)}</span>
        </button>
      ))}
    </div>
  );
}

function CheckText({ c }: { c: DepthCheck }) {
  const have = Math.min(c.bids.n, c.asks.n);
  if (c.z === null) return <p>{t.checkEarly(have, c.need)}</p>;
  const nums = t.checkNums(signed(c.bids.mean, 3), c.bids.n, signed(c.asks.mean, 3), c.asks.n);
  return (
    <p>
      <b>{c.z >= 3 ? t.checkYes : c.z <= -3 ? t.checkReverse : t.checkNo}</b> {nums}
    </p>
  );
}

interface Label {
  key: string;
  text: string;
  x: number;
  z: number;
  y?: number;
  kind: string;
}

function labelsOf(r: Relief, frames: readonly DepthFrame[], map: DepthMap): { labels: Label[]; levels: DepthLevel[] } {
  const labels: Label[] = [0.04, 0.27, 0.5, 0.73, 0.96].map((x) => ({ key: `p${x}`, text: price(r.lo + (r.hi - r.lo) * x), x, z: -0.035, kind: 'price' }));
  for (const f of [0.25, 0.5, 0.75, 1]) {
    const k = r.frame[Math.min(GRID.rows - 1, Math.round(f * GRID.rows))]!;
    if (k >= 0) labels.push({ key: `t${f}`, text: formatTime(iso(frames[k]!.at)), x: 1.035, z: f, kind: 'time' });
  }
  const levels: DepthLevel[] = [];
  for (const p of map.positions)
    for (const kind of ['entry', 'stop', 'target'] as const) {
      const v = p[kind];
      if (v === null) continue;
      const x = (v - r.lo) / (r.hi - r.lo);
      if (x < 0 || x > 1) continue;
      levels.push({ x, kind });
      labels.push({ key: `${p.id}${kind}`, text: t.level[kind]!, x, z: 1.01, y: 1.7, kind });
    }
  return { labels, levels };
}

export function DepthView() {
  const [pair, setPair] = useState('BTCUSDT');
  const [hours, setHours] = useState<number>(6);
  const tiles = useQuery(() => pulse.depthTiles(), []);
  const map = useQuery(() => pulse.depthMap({ pair, hours }), [pair, hours]);
  const demo = useQuery(() => pulse.cryptoDemo(), [], ['pulse']);
  const [live, setLive] = useState<{ pair: string; frame: DepthFrame | null; trades: DepthTrade[]; error: string | null; since: number }>({ pair, frame: null, trades: [], error: null, since: 0 });
  /** null = now; otherwise the record looked at */
  const [cursor, setCursor] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const [failed, setFailed] = useState(false);
  const [tip, setTip] = useState<{ x: number; y: number; text: string; sub: string } | null>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const scene = useRef<DepthScene | null>(null);
  const labelBox = useRef<HTMLDivElement>(null);
  const labels = useRef<Label[]>([]);

  const { reload } = map;
  useEffect(() => {
    const id = window.setInterval(reload, 60_000);
    return () => window.clearInterval(id);
  }, [reload]);

  // the shown pair now, every few seconds while the window is seen
  useEffect(() => {
    let alive = true;
    const tick = async (): Promise<void> => {
      if (document.hidden) return;
      try {
        const l = await pulse.depthLive({ pair });
        if (!alive) return;
        setLive((s) => {
          const had = s.pair === pair ? s.trades : [];
          const lastId = had[had.length - 1]?.id ?? 0;
          const trades = [...had, ...l.trades.filter((x) => x.id > lastId)].slice(-TRADES);
          return { pair, frame: l.frame, trades, error: null, since: trades[0]?.at ?? l.frame.at };
        });
      } catch (e) {
        if (alive) setLive((s) => ({ ...(s.pair === pair ? s : { frame: null, trades: [], since: 0 }), pair, error: errorText(e) }));
      }
    };
    void tick();
    const id = window.setInterval(() => void tick(), LIVE_MS);
    return () => {
      alive = false;
      window.clearInterval(id);
    };
  }, [pair]);

  const data = map.data?.pair === pair ? map.data : undefined;
  const now = live.pair === pair ? live.frame : null;
  const frames = useMemo(() => {
    const f = data?.frames ?? [];
    return now && now.at > (f[f.length - 1]?.at ?? 0) ? [...f, now] : f;
  }, [data, now]);
  const last = frames.length - 1;
  const at = cursor === null ? last : Math.min(cursor, last);
  const relief = useMemo(() => reliefOf(frames, at), [frames, at]);
  const shown = frames[at];

  // the rewind played: from the chosen moment to now, about twelve seconds for the whole of it
  useEffect(() => {
    if (!playing) return;
    const id = window.setInterval(
      () =>
        setCursor((c) => {
          if (c === null || c >= last - 1) {
            setPlaying(false);
            return null;
          }
          return c + 1;
        }),
      Math.max(60, Math.min(400, 12_000 / Math.max(1, last))),
    );
    return () => window.clearInterval(id);
  }, [playing, last]);

  useEffect(() => {
    const c = canvas.current,
      w = wrap.current;
    if (!c || !w) return;
    let s: DepthScene;
    try {
      s = createDepthScene(c);
    } catch {
      // oxlint-disable-next-line react/set-state-in-effect -- the GPU is an external system: only building the scene tells whether it works
      setFailed(true);
      return;
    }
    scene.current = s;
    s.onDraw(() => {
      const els = labelBox.current?.children;
      if (!els) return;
      labels.current.forEach((l, i) => {
        const el = els[i] as HTMLElement | undefined;
        const p = s.place(l.x, l.z, l.y);
        if (el) el.style.transform = `translate(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px)`;
      });
    });
    const fit = (): void => s.resize(w.clientWidth, w.clientHeight);
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(w);
    return () => {
      ro.disconnect();
      s.dispose();
      scene.current = null;
    };
  }, []);

  const marks = useMemo(() => (relief && data ? labelsOf(relief, frames, data) : { labels: [], levels: [] }), [relief, data, frames]);
  useEffect(() => {
    labels.current = marks.labels;
    scene.current?.setLevels(marks.levels);
  }, [marks]);
  const drawnPair = useRef('');
  useEffect(() => {
    if (!relief) return;
    // another coin is another landscape: it does not melt into the last one
    scene.current?.setRelief(relief, drawnPair.current !== '' && drawnPair.current !== pair);
    drawnPair.current = pair;
  }, [relief, pair]);

  // the trades of the minutes the map is open, the bigger ones
  useEffect(() => {
    if (!relief) return;
    const first = frames[relief.frame[0]!]!.at;
    const list = live.pair === pair && cursor === null ? live.trades : [];
    const big = [...list].sort((a, b) => b.usd - a.usd).slice(0, 70);
    const top = big[0]?.usd ?? 1;
    const rowOf = (ms: number): number => {
      for (let r = 0; r < GRID.rows; r += 1) {
        const k = relief.frame[r]!;
        if (k < 0) return -1;
        if (frames[k]!.at <= ms) return r;
      }
      return -1;
    };
    scene.current?.setBeads(
      big.flatMap((x) => {
        const px = (x.price - relief.lo) / (relief.hi - relief.lo);
        const row = x.at > first ? 0 : rowOf(x.at);
        return px < 0 || px > 1 || row < 0 ? [] : [{ x: px, z: (row + 0.5) / GRID.rows, size: 0.07 + 0.3 * Math.sqrt(x.usd / top), buy: x.side === 'buy' }];
      }),
    );
  }, [relief, frames, live, pair, cursor]);

  const hover = (e: React.PointerEvent): void => {
    const r = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - r.left,
      y = e.clientY - r.top;
    const p = scene.current?.pick(x, y);
    const f = p && relief && relief.frame[p.row]! >= 0 ? frames[relief.frame[p.row]!] : undefined;
    if (!p || !relief || !f) return setTip(null);
    const v = relief.lo + ((p.col + 0.5) / GRID.cols) * (relief.hi - relief.lo);
    const usd = f.bins[Math.floor((v - f.lo) / f.step)] ?? 0;
    setTip({ x, y, text: `${price(v)} · ${money(usd)}`, sub: `${formatDateTime(iso(f.at))} · ${v < f.mid ? t.bidSide : t.askSide}` });
  };

  const pick = (p: string): void => {
    setPair(p);
    setCursor(null);
    setPlaying(false);
    setTip(null);
  };
  const flow = useMemo(() => {
    const list = live.pair === pair ? live.trades : [];
    const buy = list.reduce((a, x) => a + (x.side === 'buy' ? x.usd : 0), 0);
    const all = list.reduce((a, x) => a + x.usd, 0);
    return { buy, sell: all - buy, minutes: list.length ? Math.max(1, Math.round((list[list.length - 1]!.at - list[0]!.at) / 60_000)) : 0 };
  }, [live, pair]);
  const held = useMemo(() => new Set((demo.data?.open ?? []).map((p) => p.pair)), [demo.data]);
  const maxWall = Math.max(1, ...(data?.walls ?? []).map((w) => w.usd));

  return (
    <div className="pulse-depth">
      <p className="pulse__about">{t.about}</p>
      {tiles.data && <Tiles tiles={tiles.data} pair={pair} held={held} onPick={pick} />}
      <div className="pulse-depth__stage">
        <div className="pulse-depth__map" ref={wrap} onPointerMove={hover} onPointerLeave={() => setTip(null)}>
          <canvas ref={canvas} aria-label={t.mapLabel(coin(pair))} />
          <div className="pulse-depth__labels" ref={labelBox} aria-hidden="true">
            {marks.labels.map((l) => (
              <span key={l.key} className={`is-${l.kind}`}>
                <i>{l.text}</i>
              </span>
            ))}
          </div>
          <div className="pulse-depth__head">
            <b>{coin(pair)}</b>
            <span className="mono">{shown ? `$${price(shown.mid)}` : '—'}</span>
            <em className={cx('mono', cursor !== null && 'is-past')}>{shown ? (cursor === null ? t.now(formatTime(iso(shown.at))) : formatDateTime(iso(shown.at))) : ''}</em>
          </div>
          <div className="pulse-depth__key" aria-hidden="true">
            <span className="is-bid">{t.bidSide}</span>
            <span className="is-ask">{t.askSide}</span>
          </div>
          <button type="button" className="pulse-depth__home" onClick={() => scene.current?.home()}>
            {t.home}
          </button>
          {failed && <Empty>{t.noGl}</Empty>}
          {!failed && !frames.length && <div className="pulse-depth__wait">{map.loading || !live.error ? t.waiting : live.error}</div>}
          {tip && (
            <div className="pulse-depth__tip mono" style={{ left: tip.x, top: tip.y }}>
              {tip.text}
              <small>{tip.sub}</small>
            </div>
          )}
        </div>
        <aside className="pulse-depth__side">
          <section>
            <h4 className="pulse__h">{t.leanTitle}</h4>
            {shown ? (
              <>
                <div className="pulse-depth__lean" style={{ '--b': `${(50 + shown.lean * 50).toFixed(1)}%` } as React.CSSProperties} role="img" aria-label={t.lean(Math.round(50 + shown.lean * 50))}>
                  <i />
                </div>
                <p className="mono pulse-depth__pair">
                  <span>{t.bidSide} {Math.round(50 + shown.lean * 50)}%</span>
                  <span>{Math.round(50 - shown.lean * 50)}% {t.askSide}</span>
                </p>
              </>
            ) : (
              <p className="pulse__dim">—</p>
            )}
            <div className="pulse-depth__check">
              <span className="pulse__dim">{t.checkTitle}</span>
              {data && <CheckText c={data.check} />}
            </div>
          </section>
          {shown &&
            data?.positions.map((p) => (
              <section key={p.id}>
                <h4 className="pulse__h">{t.ours(p.side === 'long' ? ru.pulse.cdemo.long : ru.pulse.cdemo.short)}</h4>
                <div className="pulse-depth__ours mono">
                  {(['entry', 'stop', 'target'] as const).map((k) => (
                    <span key={k}>
                      <small>{t.level[k]}</small>
                      <br />
                      {price(p[k])}
                      <br />
                      <small>{p[k] === null ? '' : signed((p[k] / shown.mid - 1) * 100)}</small>
                    </span>
                  ))}
                </div>
              </section>
            ))}
          <section>
            <h4 className="pulse__h">{t.wallsTitle}</h4>
            {!data?.walls.length ? (
              <p className="pulse__dim">{t.noWalls}</p>
            ) : (
              <ol className="pulse-depth__walls">
                {data.walls.map((w) => (
                  <li key={`${w.side}${w.price}`} className={`is-${w.side}`} style={{ '--w': `${(w.usd / maxWall) * 100}%` } as React.CSSProperties}>
                    <b className="mono">{price(w.price)}</b>
                    <span className="mono">{money(w.usd)}</span>
                    <small>
                      {signed(w.away, 2)} · {!w.minutes ? t.wallNew : w.minutes < 60 ? t.wallMin(w.minutes) : t.wallHours(Math.floor(w.minutes / 60), w.minutes % 60)}
                    </small>
                  </li>
                ))}
              </ol>
            )}
            <p className="pulse__dim">{t.wallsNote}</p>
          </section>
          <section>
            <h4 className="pulse__h">{t.flowTitle}</h4>
            {flow.minutes ? (
              <p className="pulse-depth__flow">
                {t.flow(flow.minutes)} <b>{money(flow.buy)}</b> / <b>{money(flow.sell)}</b>
              </p>
            ) : (
              <p className="pulse__dim">{live.error ?? t.waiting}</p>
            )}
          </section>
        </aside>
        <div className="pulse-depth__time">
          <button
            type="button"
            className="pulse-depth__play"
            disabled={last < 2}
            aria-label={playing ? t.pause : t.play}
            onClick={() => {
              if (!playing && cursor === null) setCursor(0);
              setPlaying(!playing);
            }}
          >
            {playing ? '❚❚' : '▶'}
          </button>
          <input
            type="range"
            min={0}
            max={Math.max(1, last)}
            value={Math.max(0, at)}
            disabled={last < 1}
            aria-label={t.rewind}
            aria-valuetext={shown ? formatDateTime(iso(shown.at)) : undefined}
            onChange={(e) => {
              const v = Number(e.target.value);
              setPlaying(false);
              setCursor(v >= last ? null : v);
            }}
          />
          <button type="button" className={cx('pulse-depth__nowbtn', cursor === null && 'is-on')} onClick={() => { setCursor(null); setPlaying(false); }}>
            {t.toNow}
          </button>
          <div className="pulse-depth__hours" role="group" aria-label={t.window}>
            {HOURS.map((h) => (
              <button key={h} type="button" className={cx(h === hours && 'is-on')} aria-pressed={h === hours} onClick={() => { setHours(h); setCursor(null); setPlaying(false); }}>
                {t.hours(h)}
              </button>
            ))}
          </div>
        </div>
      </div>
      <p className="pulse__dim">{t.collecting}</p>
    </div>
  );
}
