import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Button, Input } from '@renderer/components/ui';
import { uiLanguage } from '@renderer/i18n/language';
import { ru } from '@renderer/i18n/ru';
import { api } from '@renderer/lib/api';
import { cx } from '@renderer/lib/cx';
import { errorText } from '@renderer/lib/errors';
import { useLatest } from '@renderer/lib/use-latest';
import { useQuery } from '@renderer/lib/use-query';
import { notify } from '@renderer/store/ui';
import { SiteScreen } from './cams/SiteScreen';
import { useWalk, type Camera } from './cams/use-walk';
import { cameraGroup, osintContract, type Place } from './contract';
import { recognise } from './dossier/recognise';
import { LAYERS, type LayerId } from './layers';
import { OsintMap, type Picked, type View } from './map/engine';
import { Feeder, type LayersNow } from './map/feeder';
import { LOOKS, type Look } from './map/style';
import { InViewList, LayerList, NowList, PointCard } from './panels';
import { coordinates, kindWord } from './words';

const osint = api(osintContract);
const t = ru.osint;

/** what the owner left the map with: the same view, layers and look when he comes back, also after a restart */
interface Kept {
  on: LayerId[];
  look: Look;
  buildings: boolean;
  radar: boolean;
  lon: number;
  lat: number;
  zoom: number;
}
/** the 2: the world lists came (31.12.2026), and a map left with the few old layers would hide them */
const KEEP = 'osint.map.2';
const FIRST: Kept = { on: LAYERS.filter((l) => l.on).map((l) => l.id), look: 'dark', buildings: true, radar: false, lon: 16, lat: 38, zoom: 1.9 };

function recall(): Kept {
  try {
    const k = JSON.parse(localStorage.getItem(KEEP) ?? '{}') as Partial<Kept>;
    const known = LAYERS.map((l) => l.id);
    return { ...FIRST, ...k, on: Array.isArray(k.on) ? k.on.filter((id) => known.includes(id)) : FIRST.on, look: k.look && LOOKS.includes(k.look) ? k.look : FIRST.look };
  } catch {
    return FIRST;
  }
}
function keep(part: Partial<Kept>): void {
  try {
    localStorage.setItem(KEEP, JSON.stringify({ ...recall(), ...part }));
  } catch {
    // a full or closed storage only means the map opens as the first time
  }
}

export interface Target {
  lon: number;
  lat: number;
  zoom: number;
  /** the dossier the map was opened from: its mark is picked at once */
  caseId?: number;
  /** … or the camera */
  camera?: Camera;
}

const layerOf = (c: Camera): LayerId => c.layer ?? (c.group === 'web' ? 'webcams' : 'roadcams');
const CAMERAS: readonly LayerId[] = ['roadcams', 'webcams', 'cams'];
const needed = (target: Target | null): LayerId[] => (target?.camera ? [layerOf(target.camera)] : target?.caseId ? ['cases'] : []);

export function MapView({ target, onInvestigate, onCase, onWatch, onLayers }: { target: Target | null; onInvestigate: (query: string) => void; onCase: (id: number) => void; onWatch: (c: Camera) => void; onLayers: (count: number) => void }) {
  const [start] = useState(recall);
  const [on, setOn] = useState<LayerId[]>(() => [...new Set([...start.on, ...needed(target)])]);
  const [look, setLook] = useState(start.look);
  const [buildings, setBuildings] = useState(start.buildings);
  const [radar, setRadar] = useState(start.radar);
  const [now, setNow] = useState<LayersNow>({});
  const [view, setView] = useState<View | null>(null);
  const [picked, setPicked] = useState<Picked | null>(null);
  const [tip, setTip] = useState<{ p: Picked; x: number; y: number } | null>(null);
  const [side, setSide] = useState<'now' | 'view'>('now');
  const [leftOpen, setLeftOpen] = useState(true);
  const [failed, setFailed] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const [parts, setParts] = useState<{ map: OsintMap; feeder: Feeder; choose: (p: Picked | null) => void } | null>(null);
  const first = useLatest({ on, target });
  const news = useQuery(() => osint.now(), [], ['osint']);
  const { reload } = news;

  useEffect(() => {
    if (!box.current) return;
    let gone = false;
    let map: OsintMap;
    try {
      const at = first.current.target ?? start;
      map = new OsintMap(box.current, { tile: (kind, z, x, y) => osint.tile({ kind, z, x, y }), glyphs: (font, range) => osint.glyphs({ font, range }) }, uiLanguage(), at, {
        view: (v) => {
          setView(v);
          feeder.setView(v);
          keep({ lon: v.lon, lat: v.lat, zoom: v.zoom });
        },
        pick: (p) => choose(p),
        ask: (layer, ref, of) => void learn(layer, ref, of),
        hover: (p, x, y) => setTip(p ? { p, x, y } : null),
      });
    } catch {
      // oxlint-disable-next-line react/set-state-in-effect -- the GPU is an external system: only building the map tells whether it works
      setFailed(true);
      return;
    }
    let last = 0;
    /** A mark of a world list or a satellite: the card opens with what the map has, the rest is asked and comes after. */
    const learn = async (layer: LayerId, ref: number, of: string) => {
      const turn = ++last;
      const item = await osint.item({ id: layer, ref, of }).catch(() => null);
      if (gone || turn !== last || !item) return;
      setPicked({ layer, point: item.point, of });
      map.select({ layer, point: item.point, of }, item.path);
    };
    const choose = (p: Picked | null) => {
      last++;
      setPicked(p);
      map.select(p);
      if (p?.of && p.point.ref !== undefined) void learn(p.layer, p.point.ref, p.of);
    };
    const feeder = new Feeder(
      (id, area, zoom) => osint.layer({ id, ...(area ? { box: [...area] } : {}), ...(zoom === undefined ? {} : { zoom }) }),
      (data) => map.give(data),
      (id) => map.drop(id),
      setNow,
    );
    feeder.setOn(first.current.on);
    setParts({ map, feeder, choose });
    const seen = first.current.target?.camera;
    if (seen) choose({ layer: layerOf(seen), point: seen.point });
    const from = first.current.target?.caseId;
    if (from) {
      void osint.layer({ id: 'cases' }).then(({ points }) => {
        const point = points.find((p) => p.id === `case-${from}`);
        if (!point || gone) return;
        setPicked({ layer: 'cases', point });
        map.select({ layer: 'cases', point });
      }, () => undefined);
    }
    return () => {
      gone = true;
      feeder.dispose();
      map.dispose();
      setParts(null);
    };
  }, [first, start]);

  useEffect(() => {
    parts?.feeder.setOn(on);
    keep({ on });
    onLayers(on.length);
  }, [parts, on, onLayers]);
  useEffect(() => {
    parts?.map.setLook(look);
    keep({ look });
  }, [parts, look]);
  useEffect(() => {
    parts?.map.show('buildings', buildings);
    keep({ buildings });
  }, [parts, buildings]);
  useEffect(() => {
    parts?.map.show('radar', radar);
    keep({ radar });
  }, [parts, radar]);
  // «Сейчас» grows old in minutes
  useEffect(() => {
    const id = window.setInterval(() => !document.hidden && reload(), 5 * 60_000);
    return () => window.clearInterval(id);
  }, [reload]);

  const inView = useMemo(() => (side === 'view' && view && parts && now ? parts.map.inView() : { counts: {}, near: [] }), [side, view, parts, now]);

  const camera = useMemo((): Camera | null => (picked && CAMERAS.includes(picked.layer) ? { group: picked.layer === 'roadcams' ? cameraGroup(picked.point.id) : 'web', point: picked.point, layer: picked.layer } : null), [picked]);
  const [wide, setWide] = useState(false);
  const pick = (p: Picked) => {
    if (!on.includes(p.layer)) setOn([...on, p.layer]);
    parts?.choose(p);
    parts?.map.fly(p.point.lon, p.point.lat, Math.max(view?.zoom ?? 0, 5));
  };
  const walk = useWalk(camera, false, (c) => pick({ layer: layerOf(c), point: c.point }));
  // a webcam without a picture of its own is watched on its owner's page
  const site = picked?.layer === 'webcams' && picked.point.url && !picked.point.image ? picked.point : null;
  const close = () => parts?.choose(null);
  const toggle = (id: LayerId) => {
    if (picked?.layer === id) close();
    setOn(on.includes(id) ? on.filter((x) => x !== id) : [...on, id]);
  };

  return (
    <div className="osint-map">
      <div ref={box} className="osint-map__canvas" data-look={look} />
      {failed && <p className="osint-map__fail">{t.noGl}</p>}

      <aside className={cx('osint-panel osint-map__left', !leftOpen && 'is-shut')}>
        <Search onPlace={(p) => (p.box ? parts?.map.fit(p.box) : parts?.map.fly(p.lon, p.lat, 14))} onInvestigate={onInvestigate} />
        <div className="osint-panel__head">
          <h3>{t.layersTitle}</h3>
          {leftOpen && on.length > 0 && (
            <button type="button" className="osint-link" onClick={() => setOn([])}>
              {t.clear}
            </button>
          )}
          <button type="button" className="osint-link" aria-expanded={leftOpen} onClick={() => setLeftOpen(!leftOpen)}>
            {leftOpen ? t.hide : t.show}
          </button>
        </div>
        {leftOpen && <LayerList on={on} now={now} onToggle={toggle} />}
      </aside>

      <aside className={cx('osint-panel osint-map__right', wide && site && 'is-wide')}>
        {site && <SiteScreen key={site.url} point={site} wide={wide} onWide={() => setWide(!wide)} />}
        {picked ? (
          <PointCard key={`${picked.layer} ${picked.point.id}`} picked={picked} walk={walk} onWatch={() => camera && onWatch(camera)} onClose={close} onCloser={() => parts?.map.fly(picked.point.lon, picked.point.lat, Math.min(17, Math.max((view?.zoom ?? 0) + 3, 8)))} onInvestigate={onInvestigate} onCase={onCase} />
        ) : (
          <>
            <div className="osint-switch" role="tablist">
              {(['now', 'view'] as const).map((s) => (
                <button key={s} type="button" role="tab" aria-selected={side === s} className={cx(side === s && 'is-on')} onClick={() => setSide(s)}>
                  {s === 'now' ? t.now : t.inView}
                </button>
              ))}
            </div>
            <div className="osint-list" key={side}>
              {side === 'now' ? <NowList items={news.data} onPick={pick} /> : <InViewList view={inView} onPick={pick} />}
            </div>
          </>
        )}
      </aside>

      <div className="osint-map__foot">
        <small className="osint-map__credit" data-no-translate>
          © OpenStreetMap (ODbL) · OpenMapTiles · OpenFreeMap · Sentinel-2 cloudless © EOX · NASA Black Marble · Mapzen terrain · RainViewer
        </small>
        <div className="osint-map__bar osint-panel">
          <div className="osint-switch" role="group" aria-label={t.look}>
            {LOOKS.map((l) => (
              <button key={l} type="button" aria-pressed={look === l} className={cx(look === l && 'is-on')} onClick={() => setLook(l)}>
                {t.looks[l]}
              </button>
            ))}
          </div>
          <button type="button" className={cx('osint-tool', buildings && 'is-on')} aria-pressed={buildings} onClick={() => setBuildings(!buildings)}>
            {t.buildings}
          </button>
          <button type="button" className={cx('osint-tool', radar && 'is-on')} aria-pressed={radar} onClick={() => setRadar(!radar)}>
            {t.radar}
          </button>
          <span className="osint-map__sep" />
          <button type="button" className="osint-tool" aria-label={t.zoomOut} title={t.zoomOut} onClick={() => parts?.map.zoomBy(-1)}>
            −
          </button>
          <button type="button" className="osint-tool" aria-label={t.zoomIn} title={t.zoomIn} onClick={() => parts?.map.zoomBy(1)}>
            +
          </button>
          <button type="button" className="osint-tool" onClick={() => parts?.map.tilt()}>
            {t.tilt}
          </button>
          <button type="button" className="osint-tool" title={t.north} aria-label={t.north} onClick={() => parts?.map.level()}>
            N
          </button>
          <button type="button" className="osint-tool" onClick={() => parts?.map.fly(view?.lon ?? FIRST.lon, 25, FIRST.zoom)}>
            {t.world}
          </button>
          {view && (
            <span className="osint-map__where">
              <span className="mono">{coordinates(view.lat, view.lon)}</span> · {t.zoom(view.zoom)}
            </span>
          )}
        </div>
      </div>

      {tip && (
        <div className="osint-tip" style={{ transform: `translate(${tip.x + 14}px, ${tip.y + 14}px)` }}>
          <b>{tip.p.point.title || kindWord(tip.p.point.kind)}</b>
          {tip.p.point.title && <span>{kindWord(tip.p.point.kind)}</span>}
        </div>
      )}
    </div>
  );
}

/** One field for a place and for a firm: a site or a register number is sent to the dossiers, the rest is looked up on the map. */
function Search({ onPlace, onInvestigate }: { onPlace: (p: Place) => void; onInvestigate: (query: string) => void }) {
  const [text, setText] = useState('');
  const [found, setFound] = useState<{ q: string; places: Place[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const q = text.trim();
  const isFirm = q.length > 3 && recognise(q).kind !== 'name';
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (q.length < 2 || busy) return;
    if (isFirm) return onInvestigate(q);
    setBusy(true);
    try {
      const places = await osint.places({ q });
      setFound({ q, places });
      if (places[0]) onPlace(places[0]);
    } catch (err) {
      notify(errorText(err), 'warn');
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="osint-search" onSubmit={(e) => void submit(e)}>
      <div>
        <Input
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setFound(null);
          }}
          placeholder={t.search.placeholder}
        />
        <Button small type="submit" busy={busy} disabled={q.length < 2}>
          {t.search.go}
        </Button>
      </div>
      {found && (
        <div className="osint-list osint-search__found">
          {found.places.length === 0 && <p className="osint-note">{t.search.nothing}</p>}
          {found.places.map((p) => (
            <button key={`${p.lon} ${p.lat} ${p.title}`} type="button" className="osint-row" onClick={() => onPlace(p)}>
              <span>
                <b>{p.title.split(',')[0]}</b>
                <em>{p.title.split(',').slice(1, 5).join(',')}</em>
              </span>
            </button>
          ))}
          <button type="button" className="osint-row" onClick={() => onInvestigate(found.q)}>
            <span>
              <b>{t.search.investigate(found.q)}</b>
            </span>
          </button>
        </div>
      )}
    </form>
  );
}
