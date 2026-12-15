import { cx } from '@renderer/lib/cx';
import type { PainView } from './contract';

// The pain ladder under the Cardinal's map (agents/cardinal/pain.ts): every trouble that still hangs, how long, and how
// far up it went — the job retries, the system searches the fix, the owner was told. A found fix is shown with its source.

const STEPS = [
  { level: 'job', word: 'РАБОТА' },
  { level: 'system', word: 'СИСТЕМА' },
  { level: 'owner', word: 'ТЫ' },
] as const;

const rank = (level: PainView['level']): number => STEPS.findIndex((s) => s.level === level);

export function PainLadder({ pain = [] }: { pain?: PainView[] }) {
  return (
    <div className="hab-pain">
      <div className="hab-cmap__progresshead mono">
        <span>СИГНАЛ БОЛИ</span>
        <span>{pain.length ? `висит: ${pain.length}` : 'боли нет: всё, что ломалось, работает'}</span>
      </div>
      {pain.map((p) => (
        <div key={p.id} className={cx('hab-pain__row', `is-${p.level}`, p.heavy && 'is-heavy')}>
          <div className="hab-pain__head">
            <span className="hab-pain__label">{p.label}</span>
            <span className="mono dim">{p.heavy ? 'СРОЧНО · ' : ''}{p.hours} Ч</span>
          </div>
          <ol className="hab-pain__steps mono" aria-label={`уровень: ${STEPS[rank(p.level)]?.word ?? ''}`}>
            {STEPS.map((s, i) => (
              <li key={s.level} className={cx(i < rank(p.level) && 'is-past', i === rank(p.level) && 'is-now')}>
                {s.word}
              </li>
            ))}
          </ol>
          {p.error && <div className="hab-pain__line dim">{p.error}</div>}
          {p.fix ? (
            <div className="hab-pain__line">
              система нашла: {p.fix.title}
              {p.fix.url && <span className="mono dim"> · {p.fix.url}</span>}
            </div>
          ) : (
            p.hint && <div className="hab-pain__line dim">нужно: {p.hint}</div>
          )}
        </div>
      ))}
    </div>
  );
}
