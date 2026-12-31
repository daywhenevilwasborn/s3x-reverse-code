import { useEffect, useState } from 'react';
import { shellContract } from '@shared/contracts/core';
import { Button, Empty, Input, Toggle } from '@renderer/components/ui';
import { uiLocale } from '@renderer/i18n/language';
import { ru } from '@renderer/i18n/ru';
import { api } from '@renderer/lib/api';
import { cx } from '@renderer/lib/cx';
import { errorText } from '@renderer/lib/errors';
import { useLatest } from '@renderer/lib/use-latest';
import { useQuery } from '@renderer/lib/use-query';
import { notify } from '@renderer/store/ui';
import { osintContract, type CameraGroup } from '../contract';
import { coordinates, factWord } from '../words';
import { CameraScreen } from './CameraScreen';
import { useWalk, type Camera } from './use-walk';

const osint = api(osintContract);
const shell = api(shellContract);
const t = ru.osint.cams;
/** screens on the wall at once */
const PAGE = 12;
/** … and those that take the place of a silent one */
const SPARE = 8;
const SIDE = 6;
/** the neighbours begin after the large screen has */
const SIDE_MS = 4000;
const TYPING_MS = 300;
/** the lists are still on their way: look again */
const WAIT_MS = 4000;
const number = (n: number): string => n.toLocaleString(uiLocale());

const placeOf = (c: Camera): string => c.point.facts.find(([label]) => label === 'city')?.[1] ?? coordinates(c.point.lat, c.point.lon);

/** The cameras of a page, each in its own place; where one is silent, the next spare one stands. */
function standing(items: Camera[], silent: ReadonlySet<string>): Camera[] {
  const spare = items.slice(PAGE).filter((c) => !silent.has(c.point.id));
  return items.slice(0, PAGE).map((c) => (silent.has(c.point.id) ? (spare.shift() ?? c) : c));
}

function Tile({ camera, after, onOpen, onSilent }: { camera: Camera; after?: number; onOpen: (c: Camera) => void; onSilent?: () => void }) {
  return (
    <button type="button" className="osint-tile" onClick={() => onOpen(camera)}>
      <CameraScreen point={camera.point} {...(after ? { after } : {})} {...(onSilent ? { onSilent } : {})} />
      <b data-no-translate>{camera.point.title || coordinates(camera.point.lat, camera.point.lon)}</b>
      <small>{placeOf(camera)}</small>
    </button>
  );
}

/** One camera on the whole screen, and the way from it to its neighbours. */
function Viewer({ camera, live, onOpen, onClose, onMap }: { camera: Camera; live: boolean; onOpen: (c: Camera) => void; onClose: () => void; onMap: (c: Camera) => void }) {
  const walk = useWalk(camera, live, onOpen);
  const { point } = camera;
  const keys = useLatest((e: KeyboardEvent) => {
    if (e.target instanceof HTMLInputElement || e.ctrlKey || e.altKey || e.metaKey) return;
    const act = e.key === 'ArrowRight' ? walk.next : e.key === 'ArrowLeft' ? walk.back : e.key === 'Escape' ? onClose : null;
    if (!act) return;
    e.preventDefault();
    act();
  });
  useEffect(() => {
    const on = (e: KeyboardEvent) => keys.current(e);
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, [keys]);
  return (
    <article className="osint-viewer">
      <header>
        <div>
          <h2 data-no-translate>{point.title || coordinates(point.lat, point.lon)}</h2>
          <span>
            {[placeOf(camera), ...point.facts.filter(([label]) => label === 'direction' || label === 'operator').map(([label, value]) => factWord(label, value))].join(' · ')}
          </span>
        </div>
        <div className="row">
          <Button small onClick={onClose}>
            {t.wall}
          </Button>
          <Button small onClick={() => onMap(camera)}>
            {t.onMap}
          </Button>
          {point.url && (
            <Button small onClick={() => void shell.openExternal({ url: point.url }).catch((e: unknown) => notify(errorText(e), 'warn'))}>
              {t.site} ↗
            </Button>
          )}
        </div>
      </header>
      <div className="osint-viewer__screen">
        <CameraScreen key={point.id} point={point} className="is-big" />
        <button type="button" className="osint-step is-back" disabled={!walk.back} title={t.back} aria-label={t.back} onClick={() => walk.back?.()}>
          ‹
        </button>
        <button type="button" className="osint-step is-next" disabled={!walk.next} title={t.next} aria-label={t.next} onClick={() => walk.next?.()}>
          ›
        </button>
      </div>
      <h4>{t.near}</h4>
      <div className="osint-wall is-strip">
        {walk.near.slice(0, SIDE).map((c, i) => (
          <Tile key={c.point.id} camera={c} after={SIDE_MS + i * 500} onOpen={walk.step} />
        ))}
      </div>
    </article>
  );
}

/** «Камеры»: a wall of screens from all over the world, one of them large when it is picked. */
export function CameraWall({ open, onOpen, onMap }: { open: Camera | null; onOpen: (c: Camera | null) => void; onMap: (c: Camera) => void }) {
  const [group, setGroup] = useState<CameraGroup | null>(null);
  const [live, setLive] = useState(true);
  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  const [from, setFrom] = useState(0);
  const [silent, setSilent] = useState<ReadonlySet<string>>(new Set());
  const page = useQuery(() => osint.cameras({ group, live, q, near: null, from, count: PAGE + SPARE }), [group, live, q, from]);
  const { data, reload } = page;
  useEffect(() => {
    const id = window.setTimeout(() => {
      setQ(text.trim());
      setFrom(0);
    }, TYPING_MS);
    return () => window.clearTimeout(id);
  }, [text]);
  useEffect(() => {
    if (!data?.waiting && !page.error) return;
    const id = window.setTimeout(reload, WAIT_MS);
    return () => window.clearTimeout(id);
  }, [data, page.error, reload]);

  const choose = (g: CameraGroup | null) => {
    setGroup(g);
    // a place without video would open an empty wall
    if (g && live && data?.groups.find((x) => x.id === g)?.live === 0) setLive(false);
    setFrom(0);
    onOpen(null);
  };
  const groups = data?.groups ?? [];
  const count = (g: { count: number; live: number }) => (live ? g.live : g.count);
  const last = data ? Math.min(data.total, from + PAGE) : 0;

  return (
    <div className="osint-dossier">
      <aside>
        <Input
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            onOpen(null);
          }}
          placeholder={t.search}
        />
        <div className="osint-cams__live">
          <Toggle
            checked={live}
            onChange={(v) => {
              setLive(v);
              setFrom(0);
            }}
            label={t.live}
          />
        </div>
        <div className="osint-layers">
          <button type="button" className={cx('osint-layer is-plain', !group && 'is-on')} aria-pressed={!group} onClick={() => choose(null)}>
            <span>{t.all}</span>
            <b className="mono">{number(groups.reduce((sum, g) => sum + count(g), 0))}</b>
          </button>
          {groups.map((g) => (
            <button key={g.id} type="button" className={cx('osint-layer is-plain', group === g.id && 'is-on')} aria-pressed={group === g.id} onClick={() => choose(g.id)}>
              <span>{t.groups[g.id]}</span>
              <b className="mono">{count(g) ? number(count(g)) : t.picturesOnly}</b>
            </button>
          ))}
          <p className="osint-note">{t.about}</p>
        </div>
      </aside>
      <main>
        {open ? (
          <Viewer camera={open} live={live && !!open.point.video} onOpen={onOpen} onClose={() => onOpen(null)} onMap={onMap} />
        ) : !data ? (
          <Empty>{page.error ? t.listsSilent : t.gathering}</Empty>
        ) : !data.items.length ? (
          <Empty>{data.waiting ? t.gathering : t.none}</Empty>
        ) : (
          <>
            <div className="osint-wall" key={`${group} ${live} ${q} ${from}`}>
              {standing(data.items, silent).map((c) => (
                <Tile key={c.point.id} camera={c} onOpen={onOpen} onSilent={() => setSilent((old) => new Set(old).add(c.point.id))} />
              ))}
            </div>
            <footer className="osint-pager">
              <Button small disabled={!from} onClick={() => setFrom(Math.max(0, from - PAGE))}>
                {t.before}
              </Button>
              <span className="mono">{t.range(number(from + 1), number(last), number(data.total))}</span>
              <Button small disabled={last >= data.total} onClick={() => setFrom(from + PAGE)}>
                {t.after}
              </Button>
            </footer>
          </>
        )}
      </main>
    </div>
  );
}
