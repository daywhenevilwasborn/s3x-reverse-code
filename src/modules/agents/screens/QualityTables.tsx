import { Empty } from '@renderer/components/ui';
import { cx } from '@renderer/lib/cx';
import { formatDateTime } from '@renderer/lib/format';
// types only: quality.ts is main-process code (the archive reads node:crypto)
import type { QualityReport } from '../cardinal/quality';
import { SOURCE_TITLE, SOURCE_GLYPH, pct, pctText, department } from './quality-parts';

// The tables of the quality screen: agents with trouble, what the checks caught, where the owner corrected.

export function AgentsTable({ r, onOpenAgent }: { r: QualityReport; onOpenAgent: (id: number) => void }) {
  if (r.agents.length === 0) return <Empty>за этот период агенты не работали с моделью</Empty>;
  return (
    <div className="q-scroll">
      <table className="table q-agents">
        <thead>
          <tr>
            <th>агент</th>
            <th>задач</th>
            <th>с толком</th>
            <th>пусто</th>
            <th>сорвалось</th>
            <th>«плохо»</th>
            <th>уроки</th>
          </tr>
        </thead>
        <tbody>
          {r.agents.map((a) => {
            const share = pct(a.useful, a.runs) ?? 0;
            return (
              <tr key={a.id} className="q-agents__row" tabIndex={0} title="открыть в офисе" onClick={() => onOpenAgent(a.id)} onKeyDown={(e) => e.key === 'Enter' && onOpenAgent(a.id)}>
                <td title={`${a.name} · ${department(a.department)}`}>
                  <span className="q-agents__name">{a.name}</span>
                  <span className="q-agents__dep">{department(a.department)}</span>
                </td>
                <td className="mono">{a.runs}</td>
                <td>
                  <span className="q-share">
                    <span className="q-share__track">
                      <span style={{ width: `${share}%` }} />
                    </span>
                    <span className="mono">{pctText(share)}</span>
                  </span>
                </td>
                <td className={cx('mono', a.empty > 0 && 'q-warn')}>{a.empty}</td>
                <td className={cx('mono', a.failed > 0 && 'q-warn')}>{a.failed}</td>
                <td className={cx('mono', a.bad > 0 && 'q-warn')}>{a.bad}</td>
                <td className="mono" title={a.lessonsWaiting ? `${a.lessonsWaiting} ждут тебя на Алтаре` : undefined}>
                  {a.lessons}
                  {a.lessonsWaiting ? <span className="q-dim"> +{a.lessonsWaiting}</span> : null}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export function Catches({ r }: { r: QualityReport }) {
  if (r.checks.length === 0 && r.caught.length === 0) return <Empty>проверки за этот период ничего не поймали</Empty>;
  const max = Math.max(1, ...r.checks.map((c) => c.count));
  return (
    <>
      <div className="q-ranks">
        {r.checks.map((c) => (
          <div key={c.id} className="q-rank">
            <span className="q-rank__name" title={`${SOURCE_TITLE[c.source]}: ${c.title}`}>
              <span className="q-src" aria-label={SOURCE_TITLE[c.source]}>
                {SOURCE_GLYPH[c.source]}
              </span>
              {c.title}
            </span>
            <span className="q-rank__bar">
              <span style={{ width: `${Math.max(4, (c.count / max) * 100)}%` }} />
            </span>
            <b className="mono">{c.count}</b>
          </div>
        ))}
      </div>
      <div className="q-list">
        {r.caught.map((c, i) => (
          <div key={`${c.at}-${i}`} className="q-item">
            <span className="q-item__head mono">
              <span className="q-src">{SOURCE_GLYPH[c.source]}</span> {c.title}
              <span className="q-item__when">
                {c.agent ? `${c.agent} · ` : ''}
                {formatDateTime(c.at)}
              </span>
            </span>
            <span className="q-item__text">{c.detail}</span>
          </div>
        ))}
      </div>
    </>
  );
}

export function Corrections({ r }: { r: QualityReport }) {
  if (r.corrections.length === 0) return <Empty>за этот период ты не ставил оценок</Empty>;
  return (
    <div className="q-list">
      {r.corrections.map((c, i) => (
        <div key={`${c.at}-${i}`} className="q-item">
          <span className="q-item__head mono">
            <span className={cx('q-verdict', c.verdict === 'bad' ? 'is-bad' : 'is-good')}>{c.verdict === 'bad' ? '✕ плохо' : '✓ хорошо'}</span> {c.agent}
            <span className="q-item__when">{formatDateTime(c.at)}</span>
          </span>
          {c.note && <span className="q-item__text">{c.note}</span>}
          <span className="q-item__task">{c.task}</span>
        </div>
      ))}
    </div>
  );
}

