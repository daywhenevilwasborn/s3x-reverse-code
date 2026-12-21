import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Button, Input } from '@renderer/components/ui';
import { uiLocale } from '@renderer/i18n/language';
import { ru } from '@renderer/i18n/ru';
import { api } from '@renderer/lib/api';
import { cx } from '@renderer/lib/cx';
import { pulseContract } from './contract';
import type { ShipType, WorldBoard } from './world';
import { createLiveMap, type InView, type LiveMapHandle, type MapItem, type MapMode } from './liveMap';
import { useChanged } from '@renderer/lib/use-changed';
import { useNow } from '@renderer/lib/use-now';

const pulse = api(pulseContract);
const t = ru.pulse.world.map;

const fmt = (n: number | null | undefined, d = 0): string => (n === null || n === undefined ? '—' : n.toLocaleString(uiLocale(), { maximumFractionDigits: d }));
const signed = (n: number | null | undefined): string => (n === null || n === undefined ? '—' : `${n > 0 ? '+' : n < 0 ? '−' : ''}${fmt(Math.abs(n), 1)}%`);
const tone = (n: number | null | undefined) => (n === null || n === undefined ? '' : n > 0 ? 'pulse__up' : n < 0 ? 'pulse__down' : '');
const ago = (s: number) => (s < 90 ? `${Math.round(s)} с` : s < 5400 ? `${Math.round(s / 60)} мин` : `${Math.round(s / 3600)} ч`);

function Spark({ v, w = 70, h = 18 }: { v: number[]; w?: number; h?: number }) {
  if (v.length < 2) return <svg className="pulse-world__spark" width={w} height={h} aria-hidden />;
  const lo = Math.min(...v),
    hi = Math.max(...v);
  const pts = v.map((x, i) => `${((i / (v.length - 1)) * w).toFixed(1)},${(h - 2 - ((x - lo) / Math.max(1e-9, hi - lo)) * (h - 4)).toFixed(1)}`).join(' ');
  return (
    <svg className="pulse-world__spark" width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-hidden>
      <polyline points={pts} />
    </svg>
  );
}

/** Places whose night lights are worth a look (the lights are NASA's Black Marble). */
const NIGHT_PLACES = [
  { id: 'gulf', lat: 26.3, lon: 51.5, z: 6.2 },
  { id: 'dubai', lat: 25.15, lon: 55.25, z: 8.6 },
  { id: 'nile', lat: 30.4, lon: 31.2, z: 6.4 },
  { id: 'prd', lat: 22.7, lon: 113.6, z: 7.4 },
  { id: 'shanghai', lat: 31.2, lon: 121.4, z: 7.4 },
  { id: 'tokyo', lat: 35.68, lon: 139.7, z: 7.4 },
  { id: 'mumbai', lat: 19.07, lon: 72.9, z: 7.6 },
  { id: 'moscow', lat: 55.75, lon: 37.6, z: 7.2 },
  { id: 'europe', lat: 50, lon: 10, z: 4.3 },
  { id: 'newyork', lat: 40.7, lon: -74, z: 7.4 },
  { id: 'lagos', lat: 6.5, lon: 3.4, z: 7.6 },
] as const;

const TYPE_ORDER: ShipType[] = ['tanker', 'container', 'bulk', 'cargo', 'roro'];
/** the map's kind codes, in the order of the filters */
const SHIP_KINDS = [
  { code: 1, key: 'tanker' },
  { code: 2, key: 'cargo' },
  { code: 3, key: 'passenger' },
  { code: 4, key: 'fishing' },
  { code: 0, key: 'other' },
] as const;
const PLANE_KINDS = [
  { code: 1, key: 'private' },
  { code: 0, key: 'airline' },
] as const;

/** «Карта»: the Earth from orbit with the ships, the aircraft and the night lights on it, live. */
export function WorldMapView({ board }: { board: WorldBoard }) {
  const now = useNow(30_000);
  const [mode, setMode] = useState<MapMode>('ships');
  const [side, setSide] = useState<'list' | 'view'>('list');
  const [sel, setSel] = useState<string | null>(null);
  const [item, setItem] = useState<MapItem | null>(null);
  const [tip, setTip] = useState<{ it: MapItem; x: number; y: number } | null>(null);
  const [view, setView] = useState<InView | null>(null);
  const [masks, setMasks] = useState<{ ships: boolean[]; planes: boolean[] }>({ ships: [true, true, true, true, true], planes: [true, true, true, true, true] });
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<MapItem[]>([]);
  const [counts, setCounts] = useState<{ ships: number; world: boolean; aisKey: boolean; planes: number; priv: number; skyAt: number } | null>(null);
  const [key, setKey] = useState('');
  const canvas = useRef<HTMLCanvasElement>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const ring = useRef<HTMLSpanElement>(null);
  const map = useRef<LiveMapHandle | null>(null);
  const planesAt = useRef(0);
  const labelEls = useRef(new Map<string, HTMLElement>());
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const c = canvas.current,
      w = wrap.current;
    if (!c || !w) return;
    let m: LiveMapHandle;
    try {
      m = createLiveMap(c, (src, z, x, y) => pulse.worldTile({ src, z, x, y }));
    } catch {
      // oxlint-disable-next-line react/set-state-in-effect -- the GPU is an external system: only building the scene tells whether it works
      setFailed(true);
      return;
    }
    map.current = m;
    const fit = () => m.resize(w.clientWidth, w.clientHeight);
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(w);
    m.setRing(ring.current);
    m.onPick((id) => {
      setItem(null);
      setSel(id);
    });
    m.onHover((it, x, y) => setTip(it ? { it, x, y } : null));
    m.onSelect((it) => {
      setSel(null);
      setItem(it);
    });
    // what is in the frame, twice a second (counts, the list)
    const id = window.setInterval(() => setView(m.inView()), 500);
    return () => {
      window.clearInterval(id);
      ro.disconnect();
      m.dispose();
      map.current = null;
    };
  }, []);

  // ships and aircraft, every 20 seconds (the aircraft only when OpenSky has a new snapshot)
  useEffect(() => {
    let alive = true;
    let priv = 0,
      planes = 0;
    const tick = async () => {
      try {
        const l = await pulse.worldLive({ since: planesAt.current });
        if (!alive) return;
        map.current?.setShips(l.ships, l.now, l.shipNames);
        if (l.planes.list.length) {
          map.current?.setPlanes(l.planes.list, l.planes.at, l.planes.calls);
          planesAt.current = l.planes.at;
          planes = l.planes.list.length / 6;
          priv = 0;
          for (let i = 5; i < l.planes.list.length; i += 6) priv += l.planes.list[i]!;
        }
        setCounts({ ships: l.ships.length / 6, world: l.shipsFrom.world, aisKey: l.aisKey, planes, priv, skyAt: l.planes.at });
      } catch {
        // the next tick tries again
      }
    };
    void tick();
    const id = window.setInterval(() => void tick(), 20_000);
    return () => {
      alive = false;
      window.clearInterval(id);
    };
  }, []);

  // another mode: the tip and the search of the old one go away
  if (useChanged(mode)) {
    setTip(null);
    setFound([]);
    setQuery('');
  }
  useEffect(() => {
    map.current?.setMode(mode);
  }, [mode]);
  useEffect(() => {
    map.current?.setMask('ships', masks.ships);
    map.current?.setMask('planes', masks.planes);
  }, [masks]);

  const ships = useMemo(() => board.ships.filter((s) => s.n !== null), [board]);
  const maxAvg = useMemo(() => Math.max(1, ...ships.map((s) => s.avgYear ?? s.avg ?? 0)), [ships]);
  useEffect(() => {
    map.current?.setMarks(
      ships.map((s) => ({ id: s.id, lon: s.lon, lat: s.lat, tone: Math.max(-1, Math.min(1, ((s.pctYear ?? s.pct ?? 0) as number) / 30)), size: Math.sqrt((s.avgYear ?? s.avg ?? 0) / maxAvg) })),
      sel,
    );
  }, [ships, maxAvg, sel]);

  const shown = useMemo(() => (mode === 'ships' ? [...ships].sort((a, b) => (b.avgYear ?? b.avg ?? 0) - (a.avgYear ?? a.avg ?? 0)).slice(0, 14) : []), [mode, ships]);
  useLayoutEffect(() => {
    const items = shown.flatMap((s) => {
      const el = labelEls.current.get(s.id);
      return el ? [{ el, lon: s.lon, lat: s.lat }] : [];
    });
    map.current?.setLabels(items);
  }, [shown]);

  const fly = (lon: number, lat: number, z: number) => map.current?.flyTo(lon, lat, z);
  const pickShip = (id: string) => {
    const s = ships.find((x) => x.id === id);
    if (!s) return;
    setItem(null);
    setSel(id);
  };
  // a newly chosen ship is flown to once; fresh boards do not pull the camera back
  const flyToShip = useEffectEvent((id: string) => {
    const s = ships.find((x) => x.id === id);
    if (s) fly(s.lon, s.lat, 7.2);
  });
  useEffect(() => {
    if (sel) flyToShip(sel);
  }, [sel]);
  const goTo = (it: MapItem) => {
    setSel(null);
    setItem(it);
    map.current?.follow(it);
    fly(it.lon, it.lat, Math.max(view?.zoom ?? 0, it.layer === 'ships' ? 9 : 7));
  };
  const layer = mode === 'ships' ? 'ships' : 'planes';
  const kinds = mode === 'ships' ? SHIP_KINDS : mode === 'sky' ? PLANE_KINDS : [];
  const toggle = (code: number) =>
    setMasks((m) => {
      const cur = [...m[layer]];
      cur[code] = !cur[code];
      return { ...m, [layer]: cur };
    });
  const search = (text: string) => {
    setQuery(text);
    setFound(text.trim().length >= 2 && map.current ? map.current.find(layer, text) : []);
  };
  const chosen = ships.find((s) => s.id === sel) ?? null;
  const skyMin = counts?.skyAt ? Math.max(0, Math.round((now - counts.skyAt) / 60_000)) : null;
  const kindName = (it: MapItem) => (it.layer === 'ships' ? t.vessel[SHIP_KINDS.find((k) => k.code === it.kind)?.key ?? 'other'] : t.plane[it.kind === 1 ? 'private' : 'airline']);
  const vc = view?.counts ?? [0, 0, 0, 0, 0];
  const moving = view?.items.filter((x) => (x.layer === 'ships' ? x.speed > 0.5 : x.speed > 40)).length ?? 0;

  const itemRow = (it: MapItem) => (
    <button key={`${it.layer}-${it.i}`} type="button" className={cx(item?.name === it.name && 'is-sel')} onClick={() => goTo(it)}>
      <span>
        <i className={cx('pulse-world-map__dot', `is-${it.layer === 'ships' ? (SHIP_KINDS.find((k) => k.code === it.kind)?.key ?? 'other') : it.kind === 1 ? 'private' : 'airline'}`)} />
        {it.name}
      </span>
      <b className="mono">{it.layer === 'ships' ? `${fmt(it.speed, 1)} уз` : `${fmt(it.speed * 3.6)} км/ч`}</b>
    </button>
  );

  return (
    <div className="pulse-world-map">
      <div className="pulse-world-map__bar">
        <div className="pulse-world-map__modes" role="tablist">
          {(['ships', 'sky', 'night'] as const).map((m) => (
            <button key={m} type="button" role="tab" aria-selected={mode === m} className={cx(mode === m && 'is-on')} onClick={() => setMode(m)}>
              {t.modes[m]}
            </button>
          ))}
        </div>
        {mode !== 'night' && (
          <div className="pulse-world-map__stats">
            <span>
              <em>{t.live.inFrame}</em>
              <b className="mono">{fmt(view?.total ?? 0)}</b>
            </span>
            {mode === 'ships' ? (
              <>
                <span>
                  <em>{t.vessel.tanker}</em>
                  <b className="mono">{fmt(vc[1])}</b>
                </span>
                <span>
                  <em>{t.live.underWay}</em>
                  <b className="mono">{fmt(moving)}</b>
                </span>
                <span>
                  <em>{t.live.allLive}</em>
                  <b className="mono">{fmt(counts?.ships ?? 0)}</b>
                </span>
              </>
            ) : (
              <>
                <span>
                  <em>{t.plane.private}</em>
                  <b className="mono">{fmt(vc[1])}</b>
                </span>
                <span>
                  <em>{t.live.inAir}</em>
                  <b className="mono">{fmt(counts?.planes ?? 0)}</b>
                </span>
                <span>
                  <em>{t.live.snapshot}</em>
                  <b className="mono">{skyMin === null ? '—' : `${skyMin} мин`}</b>
                </span>
              </>
            )}
          </div>
        )}
        <span className="pulse__dim pulse-world-map__hint">{mode === 'ships' ? t.shipsNow(counts?.ships ?? 0, counts?.world ?? false) : mode === 'sky' ? t.skyNow(counts?.planes ?? 0, counts?.priv ?? 0, skyMin) : t.nightNote}</span>
      </div>

      <div className="pulse-world-map__body">
        <aside className="pulse-world-map__side">
          {mode !== 'night' && (
            <>
              <div className="pulse-world-map__filters">
                {kinds.map((k) => (
                  <button key={k.key} type="button" className={cx(`is-${k.key}`, masks[layer][k.code] === false && 'is-off')} aria-pressed={masks[layer][k.code] !== false} onClick={() => toggle(k.code)}>
                    <i />
                    {mode === 'ships' ? t.vessel[k.key as keyof typeof t.vessel] : t.plane[k.key as keyof typeof t.plane]}
                    <b className="mono">{fmt(vc[k.code])}</b>
                  </button>
                ))}
              </div>
              <Input value={query} onChange={(e) => search(e.target.value)} placeholder={mode === 'ships' ? t.live.findShip : t.live.findPlane} />
              {found.length > 0 && <div className="pulse-world__list pulse-world-map__list pulse-world-map__found">{found.map(itemRow)}</div>}
              <div className="pulse-world-map__modes pulse-world-map__tabs" role="tablist">
                {(['list', 'view'] as const).map((s) => (
                  <button key={s} type="button" role="tab" aria-selected={side === s} className={cx(side === s && 'is-on')} onClick={() => setSide(s)}>
                    {s === 'list' ? (mode === 'ships' ? t.chokepoints : t.regions) : t.live.inView}
                  </button>
                ))}
              </div>
            </>
          )}
          {mode !== 'night' && side === 'view' && (
            <div className="pulse-world__list pulse-world-map__list pulse-world-map__pane" key={`view-${mode}`}>
              {view?.items.length ? view.items.map(itemRow) : <p className="pulse__dim">{t.live.noneInView}</p>}
            </div>
          )}
          {mode === 'ships' && side === 'list' && (
            <div className="pulse-world-map__pane" key="list-ships">
              <div className="pulse-world__list pulse-world-map__list">
                <button type="button" onClick={() => fly(21.5, 59.6, 6.4)}>
                  <span>{t.balticLive}</span>
                  <b className="mono">{fmt(counts?.ships ?? null)}</b>
                </button>
                {[...ships]
                  .sort((a, b) => (b.avgYear ?? b.avg ?? 0) - (a.avgYear ?? a.avg ?? 0))
                  .map((s) => (
                    <button key={s.id} type="button" className={cx(sel === s.id && 'is-sel')} onClick={() => pickShip(s.id)}>
                      <span>{s.name}</span>
                      <b className="mono">{fmt(s.n)}</b>
                      <em className={cx('mono', tone(s.pctYear ?? s.pct))}>{signed(s.pctYear ?? s.pct)}</em>
                      <Spark v={s.year.slice(-90)} w={60} h={16} />
                    </button>
                  ))}
              </div>
              <p className="pulse__dim pulse-world-map__note">{t.chokeNote}</p>
              {counts && !counts.aisKey && (
                <div className="pulse-world-map__key">
                  <p className="pulse__dim">{t.aisAsk}</p>
                  <div>
                    <Input value={key} onChange={(e) => setKey(e.target.value)} placeholder={t.aisPlaceholder} type="password" />
                    <Button small disabled={!key.trim()} onClick={() => void pulse.worldAisKey({ key: key.trim() }).then(() => setKey(''))}>
                      {t.aisSave}
                    </Button>
                  </div>
                </div>
              )}
            </div>
          )}
          {mode === 'sky' && side === 'list' && (
            <div className="pulse-world-map__pane" key="list-sky">
              <div className="pulse-world__list pulse-world-map__list">
                {board.sky.regions.map((r) => (
                  <button key={r.id} type="button" onClick={() => fly(r.lon, r.lat, 4.2)}>
                    <span>{r.name}</span>
                    <b className="mono">{fmt(r.n)}</b>
                  </button>
                ))}
              </div>
              <p className="pulse__dim pulse-world-map__note">{t.skyNote}</p>
            </div>
          )}
          {mode === 'night' && (
            <div className="pulse-world-map__pane" key="night">
              <h4 className="pulse__h">{t.nightTitle}</h4>
              <div className="pulse-world__list pulse-world-map__list">
                {NIGHT_PLACES.map((p) => (
                  <button key={p.id} type="button" onClick={() => fly(p.lon, p.lat, p.z)}>
                    <span>{t.places[p.id]}</span>
                  </button>
                ))}
              </div>
              <p className="pulse__dim pulse-world-map__note">{t.nightHonest}</p>
            </div>
          )}
        </aside>

        <div ref={wrap} className="pulse-world-map__map">
          <canvas ref={canvas} />
          {failed && <p className="pulse__dim pulse-world__nogl">{ru.pulse.world.noWebgl}</p>}
          {shown.map((s) => (
            <span
              key={s.id}
              ref={(el) => {
                if (el) labelEls.current.set(s.id, el);
                else labelEls.current.delete(s.id);
              }}
              className={cx('pulse-world-map__label', sel === s.id && 'is-sel')}
            >
              <i>{s.name}</i>
              <em className={tone(s.pctYear ?? s.pct)}>{signed(s.pctYear ?? s.pct)}</em>
            </span>
          ))}
          <span ref={ring} className="pulse-world-map__ring" aria-hidden />
          {tip && (
            <div className="pulse-world-map__tip" style={{ transform: `translate(${tip.x + 14}px, ${tip.y + 12}px)` }}>
              <b>{tip.it.name}</b>
              <span>
                {kindName(tip.it)} · {tip.it.layer === 'ships' ? `${fmt(tip.it.speed, 1)} уз` : `${fmt(tip.it.speed * 3.6)} км/ч · ${fmt(tip.it.alt ?? 0)} м`}
              </span>
            </div>
          )}
          <div className="pulse-world-map__legend">
            {mode === 'ships' && SHIP_KINDS.map((k) => <span key={k.key} className={`is-${k.key}`}>{t.vessel[k.key]}</span>)}
            {mode === 'sky' && PLANE_KINDS.map((k) => <span key={k.key} className={`is-${k.key}`}>{t.plane[k.key]}</span>)}
          </div>
          <div className="pulse-world-map__zoom">
            <button type="button" aria-label={t.live.zoomIn} onClick={() => map.current?.zoomBy(1)}>
              +
            </button>
            <button type="button" aria-label={t.live.zoomOut} onClick={() => map.current?.zoomBy(-1)}>
              −
            </button>
          </div>
          <small className="pulse-world-map__scale">{t.live.zoom(view?.zoom ?? 0)}</small>
          <small className="pulse-world-map__credit">{t.credit}</small>
        </div>

        {mode === 'ships' && chosen && (
          <aside className="pulse-world-map__detail" key={chosen.id}>
            <header>
              <span className="pulse__dim">{t.chokepoint}</span>
              <h3>{chosen.name}</h3>
              <button type="button" className="pulse-world-map__close" aria-label={t.close} onClick={() => setSel(null)}>
                ×
              </button>
            </header>
            <div className="pulse-world-map__big">
              <b className={tone(chosen.pctYear)}>{signed(chosen.pctYear)}</b>
              <span className="pulse__dim">{t.bigCaption}</span>
            </div>
            <dl>
              <div>
                <dt>{t.lastDay(chosen.day)}</dt>
                <dd className="mono">{fmt(chosen.n)}</dd>
              </div>
              <div>
                <dt>{t.avg7}</dt>
                <dd className="mono">{fmt(chosen.avg7, 1)}</dd>
              </div>
              <div>
                <dt>{t.avgYear}</dt>
                <dd className="mono">{fmt(chosen.avgYear, 1)}</dd>
              </div>
              <div>
                <dt>{t.tankers}</dt>
                <dd className={cx('mono', tone(chosen.tankerPct))}>{signed(chosen.tankerPct)}</dd>
              </div>
            </dl>
            <Spark v={chosen.year} w={260} h={54} />
            <h4 className="pulse__h">{t.byType}</h4>
            <div className="pulse-world-map__types">
              {TYPE_ORDER.filter((k) => chosen.types7[k] !== undefined).map((k) => (
                <div key={k}>
                  <span>{t.types[k]}</span>
                  <i style={{ width: `${chosen.types7[k]}%` }} className={`is-${k}`} />
                  <b className="mono">{chosen.types7[k]}%</b>
                </div>
              ))}
            </div>
            <p className="pulse__dim">{t.detailNote}</p>
          </aside>
        )}
        {item && !chosen && (
          <aside className="pulse-world-map__detail" key={`${item.layer}-${item.name}`}>
            <header>
              <span className="pulse__dim">{kindName(item)}</span>
              <h3>{item.name}</h3>
              <button
                type="button"
                className="pulse-world-map__close"
                aria-label={t.close}
                onClick={() => {
                  setItem(null);
                  map.current?.follow(null);
                }}
              >
                ×
              </button>
            </header>
            <dl>
              <div>
                <dt>{t.live.speed}</dt>
                <dd className="mono">{item.layer === 'ships' ? `${fmt(item.speed, 1)} уз` : `${fmt(item.speed * 3.6)} км/ч`}</dd>
              </div>
              <div>
                <dt>{t.live.course}</dt>
                <dd className="mono">{fmt(item.course)}°</dd>
              </div>
              {item.layer === 'planes' && (
                <div>
                  <dt>{t.live.altitude}</dt>
                  <dd className="mono">{fmt(item.alt ?? 0)} м</dd>
                </div>
              )}
              <div>
                <dt>{t.live.heard}</dt>
                <dd className="mono">{ago(item.age)}</dd>
              </div>
              <div>
                <dt>{t.live.where}</dt>
                <dd className="mono">
                  {fmt(item.lat, 2)}°, {fmt(item.lon, 2)}°
                </dd>
              </div>
            </dl>
            <p className="pulse__dim">{item.layer === 'ships' ? t.live.shipNote : t.live.planeNote}</p>
          </aside>
        )}
      </div>
    </div>
  );
}
