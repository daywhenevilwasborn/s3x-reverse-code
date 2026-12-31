import { useEffect, useState } from 'react';
import { shellContract } from '@shared/contracts/core';
import { Button } from '@renderer/components/ui';
import { ru } from '@renderer/i18n/ru';
import { uiLocale } from '@renderer/i18n/language';
import { api } from '@renderer/lib/api';
import { cx } from '@renderer/lib/cx';
import { errorText } from '@renderer/lib/errors';
import { formatTime } from '@renderer/lib/format';
import { useNow } from '@renderer/lib/use-now';
import { notify } from '@renderer/store/ui';
import { osintContract, type NowItem } from './contract';
import { LAYER_GROUPS, layerDef, LAYERS, type LayerId } from './layers';
import type { Near, Picked } from './map/engine';
import type { LayersNow } from './map/feeder';
import { colorOf } from './map/icons';
import { ago, coordinates, distance, factWord, kindWord } from './words';

const osint = api(osintContract);
const shell = api(shellContract);
const t = ru.osint;
const number = (n: number): string => n.toLocaleString(uiLocale());
const open = (url: string) => void shell.openExternal({ url }).catch((e: unknown) => notify(errorText(e), 'warn'));

/** The switches of the layers, by group; the number is how many points the layer has given. */
export function LayerList({ on, now, onToggle }: { on: readonly LayerId[]; now: LayersNow; onToggle: (id: LayerId) => void }) {
  return (
    <div className="osint-layers">
      {LAYER_GROUPS.map((group) => (
        <section key={group}>
          <h4>{t.groups[group]}</h4>
          {LAYERS.filter((l) => l.group === group).map((l) => {
            const lit = on.includes(l.id);
            const state = now[l.id];
            const side = !lit || !state ? '' : state.state === 'ok' ? number(state.count ?? 0) : t.state[state.state];
            return (
              <button key={l.id} type="button" className={cx('osint-layer', lit && 'is-on', state?.state === 'error' && lit && 'is-silent')} aria-pressed={lit} title={t.about[l.id]} onClick={() => onToggle(l.id)}>
                <i style={{ background: l.color }} />
                <span>{t.layers[l.id]}</span>
                <b className={cx(state?.state === 'ok' && 'mono')} title={state?.partial ? t.state.partial : undefined}>
                  {side}
                  {lit && state?.state === 'ok' && state.partial ? '+' : ''}
                </b>
              </button>
            );
          })}
        </section>
      ))}
    </div>
  );
}

function Row({ item, now, metres, onPick }: { item: Picked; now: number; metres?: number; onPick: (p: Picked) => void }) {
  const { layer, point } = item;
  const kind = kindWord(point.kind);
  return (
    <button type="button" className="osint-row" onClick={() => onPick(item)}>
      <i style={{ background: colorOf(layer, point.kind) }} />
      <span>
        <b>{point.title || kind}</b>
        <em>
          {[point.title ? kind : point.facts.find(([label]) => label === 'operator' || label === 'maker')?.[1], metres !== undefined && distance(metres), metres === undefined && point.at && ago(point.at, now)].filter(Boolean).join(' · ')}
        </em>
      </span>
    </button>
  );
}

export function NowList({ items, onPick }: { items: NowItem[] | undefined; onPick: (p: Picked) => void }) {
  const now = useNow(30_000);
  if (!items) return <p className="osint-note">{ru.common.loading}</p>;
  if (!items.length) return <p className="osint-note">{t.nowEmpty}</p>;
  return items.map((i) => <Row key={`${i.layer} ${i.point.id}`} item={i} now={now} onPick={onPick} />);
}

export function InViewList({ view, onPick }: { view: { counts: Partial<Record<LayerId, number>>; near: Near[] }; onPick: (p: Picked) => void }) {
  const now = useNow(30_000);
  if (!view.near.length) return <p className="osint-note">{t.inViewEmpty}</p>;
  return (
    <>
      <div className="osint-counts">
        {LAYERS.filter((l) => view.counts[l.id]).map((l) => (
          <span key={l.id}>
            <i style={{ background: l.color }} />
            {t.layers[l.id]} <b className="mono">{number(view.counts[l.id]!)}</b>
          </span>
        ))}
      </div>
      {view.near.map((p) => (
        <Row key={`${p.layer} ${p.point.id}`} item={p} now={now} metres={p.metres} onPick={onPick} />
      ))}
    </>
  );
}

const PICTURE_MS = 60_000;

/** The road camera's newest picture, asked again every minute while its card is open. */
function CameraPicture({ url }: { url: string }) {
  const [shot, setShot] = useState<{ src: string; at: string | undefined } | null>(null);
  const [silent, setSilent] = useState(false);
  useEffect(() => {
    let alive = true;
    const ask = () =>
      osint
        .picture({ url })
        .then((p) => {
          if (!alive) return;
          setSilent(!p);
          if (p) setShot({ src: `data:${p.type};base64,${p.data}`, at: p.at });
        })
        .catch(() => alive && setSilent(true));
    void ask();
    const id = window.setInterval(() => void ask(), PICTURE_MS);
    return () => {
      alive = false;
      window.clearInterval(id);
    };
  }, [url]);
  return (
    <figure className="osint-card__picture">
      {shot ? <img src={shot.src} alt={t.card.picture} /> : <p>{silent ? t.card.noPicture : ru.common.loading}</p>}
      {shot?.at && <figcaption>{t.card.pictureAt(formatTime(shot.at))}</figcaption>}
    </figure>
  );
}

export function PointCard({ picked, onClose, onCloser, onInvestigate, onCase }: { picked: Picked; onClose: () => void; onCloser: () => void; onInvestigate: (query: string) => void; onCase: (id: number) => void }) {
  const now = useNow(15_000);
  const { layer, point } = picked;
  const def = layerDef(layer);
  // the owner of a camera, a mast or a data centre is a firm one may want to look up
  const owner = ['road', 'case', 'case-bad'].includes(point.kind) ? '' : (point.facts.find(([label]) => label === 'operator')?.[1] ?? '');
  const caseId = layer === 'cases' ? Number(point.id.slice('case-'.length)) : null;
  const copy = () =>
    void shell
      .copyText({ text: coordinates(point.lat, point.lon) })
      .then(() => notify(t.card.copied, 'ok'))
      .catch((e: unknown) => notify(errorText(e), 'warn'));
  return (
    <div className="osint-card" key={point.id}>
      <header>
        <span>
          <i style={{ background: colorOf(layer, point.kind) }} />
          {point.title ? kindWord(point.kind) : t.layers[layer]}
        </span>
        <h3>{point.title || kindWord(point.kind)}</h3>
        <button type="button" className="osint-x" aria-label={ru.common.close} onClick={onClose}>
          ×
        </button>
      </header>
      {point.image && <CameraPicture url={point.image} />}
      <dl>
        {point.facts.map(([label, value]) => (
          <div key={label}>
            <dt>{t.labels[label]}</dt>
            <dd>{factWord(label, value)}</dd>
          </div>
        ))}
        {point.at && (
          <div>
            <dt>{t.card.heard}</dt>
            <dd>{ago(point.at, now)}</dd>
          </div>
        )}
        <div>
          <dt>{t.card.where}</dt>
          <dd>
            <button type="button" className="osint-link mono" title={t.card.copy} onClick={copy}>
              {coordinates(point.lat, point.lon)}
            </button>
          </dd>
        </div>
      </dl>
      <div className="osint-card__acts">
        <Button small onClick={onCloser}>
          {t.card.closer}
        </Button>
        {point.url && (
          <Button small onClick={() => open(point.url)}>
            {layer === 'unrest' ? t.card.article : layer === 'webcams' ? t.card.watch : t.card.check} ↗
          </Button>
        )}
        {owner && (
          <Button small onClick={() => onInvestigate(owner)}>
            {t.card.firm}
          </Button>
        )}
        {caseId !== null && (
          <Button small variant="primary" onClick={() => onCase(caseId)}>
            {t.card.openCase}
          </Button>
        )}
      </div>
      <p className="osint-note">
        {t.about[layer]}{' '}
        {def.link ? (
          <button type="button" className="osint-link" onClick={() => open(def.link)}>
            {t.card.source}: {def.source}
          </button>
        ) : null}
      </p>
    </div>
  );
}
