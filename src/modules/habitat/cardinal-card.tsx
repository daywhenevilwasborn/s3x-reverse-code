import type { ReactNode } from 'react';
import { cx } from '@renderer/lib/cx';
import { formatDateTime, formatDay } from '@renderer/lib/format';
import type { CardinalMapArea, CardinalMapView, PainView } from './contract';

// What both looks of the Cardinal's map share (the tree and the orbit): a part's card, its line by day, and the words
// and steps of the pain ladder.

export type Band = 'high' | 'mid' | 'low' | 'none';
export const bandOf = (d: number | null): Band => (d === null ? 'none' : d === 0 ? 'high' : d < 0.5 ? 'mid' : 'low');
export const pct = (v: number): string => `${Math.round(v * 100)}`;
export const BAND_WORD: Record<Band, string> = { high: 'в норме', mid: 'отстаёт', low: 'сильно отстаёт', none: 'нет данных' };

export const PAIN_RANK: Record<PainView['level'], number> = { job: 0, system: 1, owner: 2 };
/** how far up the line (from the part, 1, toward the core, 0) the signal of a trouble has gone */
export const PAIN_REACH: readonly [number, number, number] = [0.72, 0.4, 0];
export const PAIN_WORD = ['часть чинит сама', 'система ищет починку', 'дошло до тебя'] as const;

export interface AreaPain {
  list: PainView[];
  /** the highest step of the ladder among the part's troubles (0 job · 1 system · 2 owner) */
  top: number;
  heavy: boolean;
}

export function painByArea(pain: PainView[]): Map<string, AreaPain> {
  const by = new Map<string, AreaPain>();
  for (const p of pain) {
    const cur = by.get(p.area) ?? { list: [], top: 0, heavy: false };
    cur.list.push(p);
    cur.top = Math.max(cur.top, p.heavy ? PAIN_RANK.owner : PAIN_RANK[p.level]);
    cur.heavy ||= p.heavy;
    by.set(p.area, cur);
  }
  return by;
}

/** A thin readiness line over days: 0 at the bottom, the target (100 %) at the top. */
export function Spark({ points, tall }: { points: { day: string; readiness: number | null }[]; tall?: boolean }) {
  const pts = points.filter((p): p is { day: string; readiness: number } => p.readiness !== null);
  const h = tall ? 34 : 26;
  if (pts.length === 0) return <div className="hab-cmap__spark is-empty mono">ИСТОРИИ ПОКА НЕТ</div>;
  const n = points.length;
  const x = (i: number): number => (n <= 1 ? 50 : 3 + (i * 94) / (n - 1));
  const y = (r: number): number => h - 3 - r * (h - 7);
  const at = points.map((p, i) => (p.readiness === null ? null : { x: x(i), y: y(p.readiness), day: p.day, r: p.readiness }));
  const drawn = at.filter((p): p is { x: number; y: number; day: string; r: number } => p !== null);
  const first = drawn[0]!;
  const last = drawn[drawn.length - 1]!;
  return (
    <div className={cx('hab-cmap__spark', tall && 'is-tall')}>
      <svg viewBox={`0 0 100 ${h}`} preserveAspectRatio="none" aria-hidden="true">
        <line className="hab-cmap__sparktarget" x1="0" x2="100" y1={y(1)} y2={y(1)} />
        <line className="hab-cmap__sparkbase" x1="0" x2="100" y1={y(0)} y2={y(0)} />
        {drawn.length > 1 && <polyline className="hab-cmap__sparkline" points={drawn.map((p) => `${p.x},${p.y}`).join(' ')} />}
        {drawn.map((p) => (
          <line key={p.day} className="hab-cmap__sparkdot" x1={p.x} x2={p.x} y1={p.y} y2={p.y} />
        ))}
      </svg>
      <div className="hab-cmap__sparklegend mono">
        <span>{formatDay(first.day).toUpperCase()}</span>
        <span>
          {drawn.length === 1
            ? `ПЕРВАЯ ТОЧКА · ${pct(last.r)} %`
            : `${pct(first.r)} % → ${pct(last.r)} % (${last.r - first.r >= 0 ? '+' : ''}${Math.round((last.r - first.r) * 100)} П.П.)`}
        </span>
        <span>{formatDay(last.day).toUpperCase()}</span>
      </div>
    </div>
  );
}

export function AreaCard({ a, scout, hurt, branches, works }: { a: CardinalMapArea; scout: CardinalMapView['scout']; hurt?: AreaPain | undefined; branches?: ReactNode; works?: ReactNode }) {
  const band = bandOf(a.deficit);
  const here = scout.busy === a.name;
  return (
    <aside className={cx('hab-cmap__card', `is-${band}`)} key={a.key} aria-live="polite">
      <div className="hab-cmap__cardhead">
        <span className="hab-cmap__name">{a.name}</span>
        <span className={cx('hab-cmap__chip', `is-${band}`)}>
          {a.deficit === null ? BAND_WORD.none : a.deficit === 0 ? BAND_WORD.high : `отставание ${pct(a.deficit)} %`}
        </span>
      </div>
      <div className="hab-cmap__metric">{a.value}</div>
      <div className="hab-cmap__target mono">ЦЕЛЬ: {a.target.toUpperCase()}</div>
      <Spark points={a.history} />
      {hurt && (
        <div className="hab-cmap__hurt">
          <div className="mono">БОЛИТ · {hurt.list.length}</div>
          <ul>
            {hurt.list.map((p) => (
              <li key={p.id}>
                {p.label} <span className="mono dim">· {p.hours} Ч · {PAIN_WORD[p.heavy ? PAIN_RANK.owner : PAIN_RANK[p.level]] ?? ''}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      <dl className="hab-cmap__facts">
        <div>
          <dt className="mono">ЗАЧЕМ</dt>
          <dd>{a.why}</dd>
        </div>
        <div>
          <dt className="mono">КАК УСТРОЕНО</dt>
          <dd>{a.now}</dd>
        </div>
        <div>
          <dt className="mono">КУДА РАСТИ</dt>
          <dd>
            {branches ?? (
              <ul className="hab-cmap__grow">
                {a.grow.map((g) => (
                  <li key={g}>{g}</li>
                ))}
              </ul>
            )}
          </dd>
        </div>
        {works && (
          <div>
            <dt className="mono">ЧТО ЗДЕСЬ СТОИТ</dt>
            <dd>{works}</dd>
          </div>
        )}
        <div>
          <dt className="mono">РАЗВЕДКА</dt>
          <dd>
            {here ? 'разведчик сейчас здесь' : a.scoutedAt ? `была ${formatDateTime(a.scoutedAt)}` : 'разведчик сюда ещё не ходил'}
            {a.finds > 0 && ` · находок ${a.finds}, стали знанием ${a.knowledge}`}
            {a.latest.length > 0 && (
              <ul className="hab-cmap__finds">
                {a.latest.map((f) => (
                  <li key={`${f.at}-${f.title}`} className={cx(`is-${f.layer}`)}>
                    <span className="mono">{f.layer === 'knowledge' || f.layer === 'rule' ? '✦' : f.layer === 'dropped' ? '×' : '·'}</span> {f.title}
                  </li>
                ))}
              </ul>
            )}
          </dd>
        </div>
      </dl>
    </aside>
  );
}
