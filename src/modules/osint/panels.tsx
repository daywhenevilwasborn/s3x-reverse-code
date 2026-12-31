import { shellContract } from '@shared/contracts/core';
import { Button } from '@renderer/components/ui';
import { ru } from '@renderer/i18n/ru';
import { uiLocale } from '@renderer/i18n/language';
import { api } from '@renderer/lib/api';
import { cx } from '@renderer/lib/cx';
import { errorText } from '@renderer/lib/errors';
import { useNow } from '@renderer/lib/use-now';
import { notify } from '@renderer/store/ui';
import { CameraScreen } from './cams/CameraScreen';
import type { useWalk } from './cams/use-walk';
import type { NowItem } from './contract';
import { LAYER_GROUPS, layerDef, LAYERS, type LayerId } from './layers';
import type { Near, Picked } from './map/engine';
import type { LayersNow } from './map/feeder';
import { colorOf } from './map/icons';
import { ago, coordinates, distance, factWord, kindWord } from './words';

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
                <span>
                  {t.layers[l.id]}
                  {t.seen[l.id] && <small>{t.seen[l.id]}</small>}
                </span>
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

export function PointCard({ picked, walk, onWatch, onClose, onCloser, onInvestigate, onCase }: { picked: Picked; walk: ReturnType<typeof useWalk>; onWatch: () => void; onClose: () => void; onCloser: () => void; onInvestigate: (query: string) => void; onCase: (id: number) => void }) {
  const now = useNow(15_000);
  const { layer, point } = picked;
  const def = layerDef(layer);
  // the owner of a camera, a mast or a data centre is a firm one may want to look up
  const owner = layer === 'radars' || ['road', 'case', 'case-bad'].includes(point.kind) ? '' : (point.facts.find(([label]) => label === 'operator')?.[1] ?? '');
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
      {(point.image || point.video) && (
        <>
          <CameraScreen point={point} className="is-card" />
          <div className="osint-card__walk">
            <Button small disabled={!walk.back} onClick={() => walk.back?.()}>
              ‹ {t.cams.back}
            </Button>
            <Button small disabled={!walk.next} onClick={() => walk.next?.()}>
              {t.cams.next} ›
            </Button>
            <Button small onClick={onWatch}>
              {t.cams.big}
            </Button>
          </div>
        </>
      )}
      {(layer === 'cams' || (layer === 'webcams' && !point.image)) && (
        <>
          {layer === 'cams' && <p className="osint-card__place">{t.cams.placeOnly}</p>}
          <div className="osint-card__walk">
            {walk.back && (
              <Button small onClick={walk.back}>
                ‹ {t.cams.back}
              </Button>
            )}
            <Button small disabled={!walk.next} onClick={() => walk.next?.()}>
              {walk.looking ? t.cams.looking : `${t.cams.nearest} ›`}
            </Button>
          </div>
        </>
      )}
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
            {layer === 'unrest' ? t.card.article : layer === 'webcams' ? (point.image ? t.cams.site : t.cams.inBrowser) : t.card.check} ↗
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
