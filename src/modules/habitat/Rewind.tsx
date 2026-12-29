import { useEffect, useEffectEvent, useMemo, useState, type CSSProperties } from 'react';
import { Button } from '@renderer/components/ui';
import { api } from '@renderer/lib/api';
import { cx } from '@renderer/lib/cx';
import { errorText } from '@renderer/lib/errors';
import { formatDateTime } from '@renderer/lib/format';
import { useQuery } from '@renderer/lib/use-query';
import { habitatContract, type HabitatState, type HabitatUnit } from './contract';
import { BINS, momentOf, sleepRows, weekBins } from './rewind-view';
import type { Moment } from './World';

const habitat = api(habitatContract);
/** the whole week plays in this many seconds */
const PLAY_S = 28;

/** The week under the world: how much was done and when; pulled or played, the world above shows that very moment. */
export function Rewind({ units, onMoment }: { units: readonly HabitatUnit[]; onMoment: (m: Moment | null) => void }) {
  const q = useQuery(() => habitat.replay(), []);
  /** 0…1 of the week, null = now */
  const [at, setAt] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const r = q.data;
  const bins = useMemo(() => (r ? weekBins(r) : []), [r]);
  const names = useMemo(() => new Map(units.map((u) => [u.id, u.name])), [units]);
  const from = r ? Date.parse(r.from) : 0;
  const span = r ? Date.parse(r.to) - from : 1;
  const ms = at === null ? null : from + at * span;
  const now = useMemo(() => (r && ms !== null ? momentOf(r.events, ms) : null), [r, ms]);
  const top = Math.max(1, ...bins.map((b) => b.useful + b.empty + b.failed));

  const tell = useEffectEvent((m: Moment | null) => onMoment(m));
  useEffect(() => {
    tell(now && ms !== null ? { at: ms, lit: now.lit } : null);
  }, [now, ms]);
  useEffect(() => () => tell(null), []);
  // back to now: the next look starts from a fresh week
  const { reload } = q;
  const stop = (): void => {
    setPlaying(false);
    setAt(null);
    reload();
  };
  useEffect(() => {
    if (!playing) return;
    const id = window.setInterval(
      () =>
        setAt((v) => {
          const next = (v ?? 0) + 0.1 / PLAY_S;
          if (next < 1) return next;
          setPlaying(false);
          return null;
        }),
      100,
    );
    return () => window.clearInterval(id);
  }, [playing]);

  const last = now?.last;
  return (
    <section className="hab-rewind" aria-label="Перемотка недели">
      <button
        type="button"
        className="hab-rewind__play"
        disabled={!r?.events.length}
        aria-label={playing ? 'пауза' : 'проиграть неделю'}
        onClick={() => {
          if (!playing && at === null) setAt(0);
          setPlaying(!playing);
        }}
      >
        {playing ? '❚❚' : '▶'}
      </button>
      <div className="hab-rewind__track" style={{ '--at': `${(at ?? 1) * 100}%` } as CSSProperties}>
        <div className="hab-rewind__bins" aria-hidden="true">
          {bins.map((b, i) => (
            <span key={i} className={cx((at ?? 1) * BINS < i && 'is-ahead')}>
              {b.system && <u />}
              <i className="is-failed" style={{ height: `${(b.failed / top) * 100}%` }} />
              <i className="is-empty" style={{ height: `${(b.empty / top) * 100}%` }} />
              <i className="is-useful" style={{ height: `${(b.useful / top) * 100}%` }} />
            </span>
          ))}
        </div>
        <input
          type="range"
          min={0}
          max={1000}
          value={Math.round((at ?? 1) * 1000)}
          aria-label="Перемотка недели"
          aria-valuetext={ms === null ? 'сейчас' : formatDateTime(new Date(ms).toISOString())}
          onChange={(e) => {
            const v = Number(e.target.value);
            setPlaying(false);
            setAt(v >= 1000 ? null : v / 1000);
          }}
        />
      </div>
      <button type="button" className={cx('hab-rewind__now mono', at === null && 'is-on')} onClick={stop}>
        СЕЙЧАС
      </button>
      <p className="hab-rewind__text" aria-live="off">
        {q.error ? (
          <span className="hab-sec__hint">{errorText(q.error)}</span>
        ) : at === null ? (
          <span className="hab-sec__hint">неделя среды: высота — сколько задач закончено; нажми ▶, и мир покажет, кто когда работал</span>
        ) : last ? (
          <>
            <time className="mono">{formatDateTime(last.at)}</time>
            <b>{last.unit === null ? 'S3X://SYSTEM' : (names.get(last.unit) ?? '—')}</b>
            <span>{last.text}</span>
          </>
        ) : (
          <span className="hab-sec__hint">ещё ничего не случилось</span>
        )}
      </p>
    </section>
  );
}

/** What the system did in its last sleep, a row for each thing. */
export function Sleep({ sleep, busy, onSleep }: { sleep: HabitatState['sleep']; busy: boolean; onSleep: () => void }) {
  const rows = useMemo(() => sleepRows(sleep.lines), [sleep.lines]);
  return (
    <section className="hab-night" aria-label="Сон системы">
      <header className="hab-sec__head">
        <span className="hab-sec__title">☾ СОН</span>
        <span className="hab-sec__hint">{sleep.lastAt ? formatDateTime(sleep.lastAt) : 'ещё не было: первый сон после 3:00'}</span>
        <Button small variant="ghost" busy={busy} onClick={onSleep} title="ночная сводка сейчас: страж, склейка повторов, отложенные пробы">
          сон сейчас
        </Button>
      </header>
      {rows.length > 0 && (
        <dl className="hab-night__rows">
          {rows.map((r, i) => (
            <div key={i} className={cx(!r.name && 'is-plain')}>
              {r.name && <dt>{r.name}</dt>}
              <dd>{r.text}</dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  );
}
