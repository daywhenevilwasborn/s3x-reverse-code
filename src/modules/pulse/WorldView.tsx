import { useEffect, useRef, useState } from 'react';
import { Empty } from '@renderer/components/ui';
import { uiLocale } from '@renderer/i18n/language';
import { ru } from '@renderer/i18n/ru';
import { api } from '@renderer/lib/api';
import { cx } from '@renderer/lib/cx';
import { errorText } from '@renderer/lib/errors';
import { useQuery } from '@renderer/lib/use-query';
import { pulseContract } from './contract';
import type { WorldBoard } from './world';
import { createWorldScene, type SatLabel, type WorldScene } from './worldScene';
import { WorldMapView } from './WorldMapView';

const pulse = api(pulseContract);
const t = ru.pulse.world;

const fmt = (n: number | null | undefined, d = 0): string => (n === null || n === undefined ? '—' : n.toLocaleString(uiLocale(), { maximumFractionDigits: d }));
const signed = (n: number | null | undefined, unit = '%'): string => (n === null || n === undefined ? '—' : `${n > 0 ? '+' : ''}${fmt(n, 1)}${unit}`);
const tone = (n: number | null | undefined) => (n === null || n === undefined ? '' : n > 0 ? 'pulse__up' : n < 0 ? 'pulse__down' : '');

/** a tiny line of the last values */
function Spark({ v, w = 90, h = 22 }: { v: number[]; w?: number; h?: number }) {
  if (v.length < 2) return <svg className="pulse-world__spark" width={w} height={h} aria-hidden />;
  const lo = Math.min(...v);
  const hi = Math.max(...v);
  const pts = v.map((x, i) => `${((i / (v.length - 1)) * w).toFixed(1)},${(h - 2 - ((x - lo) / Math.max(1e-9, hi - lo)) * (h - 4)).toFixed(1)}`).join(' ');
  return (
    <svg className="pulse-world__spark" width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-hidden>
      <polyline points={pts} />
    </svg>
  );
}

/** The map: the scene lives in a canvas; the satellites' names follow them in HTML. */
function WorldMap({ board }: { board: WorldBoard | undefined }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const scene = useRef<WorldScene | null>(null);
  const [labels, setLabels] = useState<SatLabel[]>([]);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const c = canvas.current;
    const w = wrap.current;
    if (!c || !w) return;
    let s: WorldScene;
    try {
      s = createWorldScene(c);
    } catch {
      // oxlint-disable-next-line react/set-state-in-effect -- the GPU is an external system: only building the scene tells whether it works
      setFailed(true);
      return;
    }
    scene.current = s;
    const fit = () => s.resize(w.clientWidth, w.clientHeight);
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(w);
    const move = (e: PointerEvent) => {
      const r = w.getBoundingClientRect();
      s.pointer(((e.clientX - r.left) / r.width) * 2 - 1, ((e.clientY - r.top) / r.height) * 2 - 1);
    };
    w.addEventListener('pointermove', move);
    const timer = window.setInterval(() => setLabels(s.labels()), 120);
    return () => {
      window.clearInterval(timer);
      w.removeEventListener('pointermove', move);
      ro.disconnect();
      s.dispose();
      scene.current = null;
    };
  }, []);

  useEffect(() => {
    if (board && scene.current) scene.current.setData(board);
  }, [board]);

  // the live sky over the map: every airborne aircraft of the last snapshot, each flying on along its heading
  useEffect(() => {
    let alive = true;
    let since = 0;
    const tick = async () => {
      try {
        const l = await pulse.worldLive({ since });
        if (alive && l.planes.list.length && scene.current) {
          scene.current.setPlanes(l.planes.list, l.planes.at);
          since = l.planes.at;
        }
      } catch {
        // the next minute tries again
      }
    };
    void tick();
    const id = window.setInterval(() => void tick(), 60_000);
    return () => {
      alive = false;
      window.clearInterval(id);
    };
  }, []);

  return (
    <div ref={wrap} className="pulse-world__map">
      <canvas ref={canvas} />
      {failed && <p className="pulse__dim pulse-world__nogl">{t.noWebgl}</p>}
      {labels.map((l) =>
        l.visible ? (
          <span key={l.id} className="pulse-world__sat" style={{ transform: `translate(${l.x}px, ${l.y}px)` }}>
            <i>{t.sats[l.id]}</i>
          </span>
        ) : null,
      )}
    </div>
  );
}

/** «Мир»: the world around the market and what it means for memecoins now. */
export function WorldView({ onOpenToken }: { onOpenToken: (id: number) => void }) {
  const q = useQuery(() => pulse.world(), [], ['pulse']);
  const b = q.data;
  const topBet = b?.bets.find((x) => x.topic === 'crypto') ?? b?.bets[0];
  const shipsDay = b?.ships.reduce((s, x) => s + (x.n ?? 0), 0) ?? null;
  const shipsAvg = b?.ships.reduce((s, x) => s + (x.avg ?? 0), 0) ?? null;
  const shipDay = b?.ships.find((x) => x.day)?.day ?? null;
  const awake = b?.sessions.filter((s) => s.open).map((s) => s.name) ?? [];
  const hasAny = b && (b.sky.total !== null || b.bets.length || b.attention.items.length || b.ships.some((s) => s.n !== null));
  const [view, setView] = useState<'overview' | 'map'>('overview');

  return (
    <div className="pulse-world">
      <p className="pulse__about">{t.about}</p>
      <div className="pulse-world-map__modes pulse-world__views" role="tablist">
        {(['overview', 'map'] as const).map((v) => (
          <button key={v} type="button" role="tab" aria-selected={view === v} className={cx(view === v && 'is-on')} onClick={() => setView(v)}>
            {t.views[v]}
          </button>
        ))}
      </div>
      {view === 'map' ? (
        <div className="pulse-world__pane" key="map">
          {b ? <WorldMapView board={b} /> : <Empty>{q.error ? errorText(q.error) : ru.common.loading}</Empty>}
        </div>
      ) : (
        <div className="pulse-world__pane" key="overview">
          <WorldMap board={b} />

          <div className="pulse-world__ticks">
            <div>
              <span>{t.tick.memes}</span>
              <b>{b ? fmt(b.heat.lastHour) : '—'}</b>
              <Spark v={b?.heat.spark ?? []} />
            </div>
            <div>
              <span>{t.tick.sol(b?.sol.hours ?? 6)}</span>
              <b className={tone(b?.sol.trend)}>{signed(b?.sol.trend)}</b>
              <em>{b?.sol.usd ? `$${b.sol.usd.toFixed(2)}` : ''}</em>
            </div>
            <div>
              <span>{t.tick.fear}</span>
              <b>{fmt(b?.fear.value)}</b>
              <em>{b?.fear.label ?? ''}</em>
            </div>
            <div>
              <span>{t.tick.session}</span>
              <b className="pulse-world__small">{!b ? '—' : awake.length ? awake.join(' · ') : t.quiet}</b>
            </div>
            <div>
              <span>{t.tick.ships}</span>
              <b>{shipsDay ? fmt(shipsDay) : '—'}</b>
              <em className={tone(shipsDay && shipsAvg ? shipsDay - shipsAvg : null)}>{shipsDay && shipsAvg ? signed(Math.round((shipsDay / shipsAvg - 1) * 1000) / 10) : ''}</em>
            </div>
            <div>
              <span>{t.tick.sky}</span>
              <b>{fmt(b?.sky.total)}</b>
              <Spark v={b?.sky.spark ?? []} />
            </div>
            <div>
              <span>{t.tick.bets}</span>
              <b>{topBet ? `${fmt(topBet.prob, 1)}%` : '—'}</b>
              <em title={topBet?.question}>{topBet?.question ?? ''}</em>
            </div>
            <div>
              <span>{t.tick.attention}</span>
              <b className="pulse-world__small">{b?.attention.items[0]?.title ?? '—'}</b>
              <em>{b?.attention.items[0] ? fmt(b.attention.items[0].views) : ''}</em>
            </div>
          </div>

          {!b ? (
            <Empty>{q.error ? errorText(q.error) : ru.common.loading}</Empty>
          ) : (
            <>
              <h4 className="pulse__h">{t.readingsTitle}</h4>
              <ul className="pulse-world__readings">
                {b.readings.map((r) => (
                  <li key={r}>{r}</li>
                ))}
              </ul>
              {!hasAny && <p className="pulse__dim">{t.empty}</p>}

              <h4 className="pulse__h">{t.narrativesTitle}</h4>
              {!b.narratives.length ? (
                <Empty>{t.narrativesEmpty}</Empty>
              ) : (
                <div className="pulse-world__narr">
                  {b.narratives.map((n) => (
                    <button key={n.tokenId} type="button" onClick={() => onOpenToken(n.tokenId)} title={n.name}>
                      <b>{n.symbol}</b>
                      <span className="pulse__dim">{n.name}</span>
                      <span>↔ «{n.topic}»</span>
                      <em className="pulse__dim">
                        {t.source[n.source]} · ${fmt(n.volH1)}/ч
                      </em>
                    </button>
                  ))}
                </div>
              )}
              <p className="pulse__dim">{t.narrativesHint}</p>

              <div className="pulse-world__cols">
                <section>
                  <h4 className="pulse__h">{t.shipsTitle}</h4>
                  <p className="pulse__dim">{t.shipsNote(shipDay)}</p>
                  <div className="pulse-world__list">
                    {[...b.ships]
                      .filter((s) => s.n !== null)
                      .sort((x, y) => (y.avg ?? 0) - (x.avg ?? 0))
                      .slice(0, 14)
                      .map((s) => (
                        <div key={s.id} className={cx(s.pct !== null && Math.abs(s.pct) >= 40 && (s.avg ?? 0) >= 5 && 'is-odd')}>
                          <span>{s.name}</span>
                          <b className="mono">{fmt(s.n)}</b>
                          <em className={cx('mono', tone(s.pct))}>{signed(s.pct)}</em>
                          <Spark v={s.spark} w={70} h={18} />
                        </div>
                      ))}
                  </div>
                </section>
                <section>
                  <h4 className="pulse__h">{t.betsTitle}</h4>
                  <div className="pulse-world__list">
                    {b.bets.map((x) => (
                      <div key={x.id} title={x.event}>
                        <span>{x.question}</span>
                        <b className="mono">{fmt(x.prob, 1)}%</b>
                        <em className={cx('mono', tone(x.change))}>{x.change === null ? '' : signed(x.change, '')}</em>
                      </div>
                    ))}
                  </div>
                  <h4 className="pulse__h">{t.attentionTitle(b.attention.day)}</h4>
                  <div className="pulse-world__list">
                    {b.attention.items.slice(0, 12).map((a) => (
                      <div key={a.title}>
                        <span>{a.title}</span>
                        <b className="mono">{fmt(a.views)}</b>
                      </div>
                    ))}
                  </div>
                </section>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
