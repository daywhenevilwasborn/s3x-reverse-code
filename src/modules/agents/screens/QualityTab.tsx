import { useEffect, useRef, useState } from 'react';
import { Empty, Panel, Tabs } from '@renderer/components/ui';
import { cx } from '@renderer/lib/cx';
import { errorText } from '@renderer/lib/errors';
import { useQuery } from '@renderer/lib/use-query';
import { useSwapIn } from '@renderer/lib/swap';
import { agents } from './office-parts';
import { ChecksPanel, ExamPanel, MissesPanel } from './EvalsPanels';
import './quality.css';
import { Kpis, ByDay, EngineGrid } from './QualityCharts';
import { AgentsTable, Catches, Corrections } from './QualityTables';
import { Learning } from './QualityLearning';

/**
 * The quality screen. One question per block: did the office's work
 * come to something (by day), which engine is good at which kind of work (the dispatcher's own score), who has trouble,
 * what the checks caught, where the owner corrected, what the system learned. Every number is a count of real rows,
 * judged the way the dispatcher judges a task (quality.ts). Colours: the three outcomes in REVERSE's own tokens, the
 * green lifted to pass the colour-blind checks (dataviz validator: chroma 0.074 → 0.10); one blue for magnitude.
 */

type PeriodId = '7' | '14' | '30';
const PERIODS = [
  { id: '7' as const, label: '7 дней' },
  { id: '14' as const, label: '14 дней' },
  { id: '30' as const, label: '30 дней' },
];
const PERIOD_KEY = 'reverse.quality.days';

function readPeriod(): PeriodId {
  try {
    const v = localStorage.getItem(PERIOD_KEY);
    return v === '7' || v === '30' ? v : '14';
  } catch {
    return '14';
  }
}

export function QualityTab({ onOpenAgent }: { onOpenAgent: (id: number) => void }) {
  const [period, setPeriod] = useState<PeriodId>(readPeriod);
  const pick = (p: PeriodId) => {
    setPeriod(p);
    try {
      localStorage.setItem(PERIOD_KEY, p);
    } catch {
      /* private storage: the choice lasts this session */
    }
  };
  // not on every office event (a running task logs several a minute): once a minute while open, and at once on a switch
  const report = useQuery(() => agents.quality({ days: Number(period) as 7 | 14 | 30 }), [period]);
  const { reload } = report;
  useEffect(() => {
    const t = setInterval(reload, 60_000);
    return () => clearInterval(t);
  }, [reload]);
  const r = report.data;
  const stale = r !== undefined && String(r.days) !== period;
  // a new period's numbers come in from the side its tab lies on; a refetch holds the frame, dimmed (no skeleton)
  const body = useRef<HTMLDivElement>(null);
  useSwapIn(body, String(r?.days ?? period), ['7', '14', '30']);
  return (
    <div className="quality">
      <div className="quality__bar">
        <Tabs tabs={PERIODS} value={period} onChange={pick} className="quality__period" />
        <span className="quality__note mono">считаю, как распределитель: только задачи, где отвечала модель</span>
      </div>
      {report.error && !r ? (
        <Empty>{errorText(report.error)}</Empty>
      ) : !r ? (
        <Empty>собираю…</Empty>
      ) : (
        <div ref={body} className={cx('quality__body', stale && 'is-loading')}>
          <div key={`kpi-${r.days}`} className="q-card q-card--kpi">
            <Kpis r={r} />
          </div>
          <div key={`grid-${r.days}`} className="q-grid">
            <ByDay r={r} />
            <div className="q-card">
              <Panel title="движки × вид работы">
                <EngineGrid r={r} />
              </Panel>
            </div>
            <div className="q-card q-card--wide">
              <Panel title="агенты · сначала те, у кого больше проблем">
                <AgentsTable r={r} onOpenAgent={onOpenAgent} />
              </Panel>
            </div>
            <div className="q-card q-card--wide">
              <Panel title="оценка судей · экзамен ключей на одних и тех же вопросах">
                <ExamPanel e={r.evals} />
              </Panel>
            </div>
            <div className="q-card">
              <Panel title="где ключи ошиблись · последний экзамен">
                <MissesPanel e={r.evals} />
              </Panel>
            </div>
            <div className="q-card">
              <Panel title="точность проверок писем">
                <ChecksPanel e={r.evals} />
              </Panel>
            </div>
            <div className="q-card">
              <Panel title="поймала проверка">
                <Catches r={r} />
              </Panel>
            </div>
            <div className="q-card">
              <Panel title="поправил ты">
                <Corrections r={r} />
              </Panel>
            </div>
            <div className="q-card q-card--wide">
              <Panel title="S3X://SYSTEM учится">
                <Learning r={r} onChanged={reload} />
              </Panel>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
