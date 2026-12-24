import { Badge, Button, Empty } from '@renderer/components/ui';
import { ru } from '@renderer/i18n/ru';
import { api } from '@renderer/lib/api';
import { errorText } from '@renderer/lib/errors';
import { formatDateTime } from '@renderer/lib/format';
import { useQuery } from '@renderer/lib/use-query';
import { useNav } from '@renderer/store/nav';
import { notify } from '@renderer/store/ui';
import type { EdgeReport, Outcome } from './analysis';
import { pulseContract } from './contract';

const pulse = api(pulseContract);
const t = ru.pulse.office;

function Cell({ o }: { o: Outcome }) {
  if (!o.n) return <td className="pulse__dim">—</td>;
  return (
    <td className="mono">
      <span className={(o.median ?? 0) >= 0 ? 'pulse__up' : 'pulse__down'}>{`${(o.median ?? 0) > 0 ? '+' : ''}${o.median}%`}</span>
      <span className="pulse__dim">
        {' '}
        · ×2 {o.doubled}% · †{o.died}% · n={o.n}
      </span>
    </td>
  );
}

function Edge({ title, r }: { title: string; r: EdgeReport }) {
  return (
    <div className="pulse-office__edge">
      <h4 className="pulse__h">{title}</h4>
      <table className="pulse-paper__table">
        <tbody>
          <tr>
            <td>{t.all}</td>
            <Cell o={r.all} />
          </tr>
          {r.byScore.map((b) => (
            <tr key={b.bucket}>
              <td>
                {t.score} {b.bucket}
              </td>
              <Cell o={b.outcome} />
            </tr>
          ))}
        </tbody>
      </table>
      <table className="pulse-paper__table">
        <thead>
          <tr>
            <th>{t.rule}</th>
            <th>{t.ok}</th>
            <th>{t.bad}</th>
          </tr>
        </thead>
        <tbody>
          {r.byRule
            .filter((x) => x.ok.n + x.bad.n > 0)
            .map((x) => (
              <tr key={x.rule}>
                <td>{ru.pulse.rules[x.rule] ?? x.rule}</td>
                <Cell o={x.ok} />
                <Cell o={x.bad} />
              </tr>
            ))}
        </tbody>
      </table>
    </div>
  );
}

export function OfficeView() {
  const q = useQuery(() => pulse.office(), [], ['pulse', 'agents']);
  const d = q.data;
  if (!d) return <Empty>{ru.common.loading}</Empty>;
  const toggle = async (id: number, active: boolean) => {
    try {
      await pulse.setLesson({ id, active });
      q.reload();
    } catch (e) {
      notify(errorText(e), 'warn');
    }
  };
  return (
    <div className="pulse-office">
      <p className="pulse__about">{t.about}</p>
      <div className="row row--wrap">
        <Button small onClick={() => useNav.getState().go('agents')}>
          {t.toOffice}
        </Button>
      </div>

      <h4 className="pulse__h">{t.byAgent}</h4>
      {!d.byAgent.length ? (
        <Empty>{t.noTrades}</Empty>
      ) : (
        <div className="pulse__macro">
          {d.byAgent.map((a) => (
            <span key={a.by}>
              {a.by === 'owner' ? t.owner : (a.name ?? a.by.replace('agent:pulse-trader', t.trader))} · {a.closed} · {t.wins} {a.closed ? Math.round((a.wins / a.closed) * 100) : 0}% ·{' '}
              <b className={a.pnlSol >= 0 ? 'pulse__up' : 'pulse__down'}>{`${a.pnlSol >= 0 ? '+' : ''}${a.pnlSol} SOL`}</b>
            </span>
          ))}
        </div>
      )}

      <h4 className="pulse__h">
        {t.lessons} <Badge>{d.lessons.filter((l) => l.active).length}</Badge>
      </h4>
      {!d.lessons.length ? (
        <Empty>{t.noLessons}</Empty>
      ) : (
        <div className="pulse-office__lessons">
          {d.lessons.map((l) => (
            <div key={l.id} className={`pulse-office__lesson${l.active ? '' : ' is-off'}`}>
              <span className="pulse__dim">
                #{l.id} · {formatDateTime(l.at)}
                {l.rule ? ` · ${ru.pulse.rules[l.rule] ?? l.rule}` : ''}
              </span>
              <span>{l.text}</span>
              <Button small variant="ghost" onClick={() => void toggle(l.id, !l.active)}>
                {l.active ? t.retire : t.restore}
              </Button>
            </div>
          ))}
        </div>
      )}

      <div className="pulse-office__edges">
        <Edge title={t.edge1} r={d.edge1} />
        <Edge title={t.edge6} r={d.edge6} />
      </div>
      <p className="pulse__dim">{t.edgeHint}</p>

      <h4 className="pulse__h">{t.tasks}</h4>
      {!d.tasks.length ? (
        <Empty>{t.noTasks}</Empty>
      ) : (
        <div className="pulse-office__tasks">
          {d.tasks.map((task) => (
            <details key={task.id} className="pulse-office__task">
              <summary>
                <b>{task.agent}</b> · {task.title} · <span className="pulse__dim">{t.status[task.status] ?? task.status} · {formatDateTime(task.updatedAt)}</span>
              </summary>
              <div className="pulse-office__result">{task.result || '—'}</div>
            </details>
          ))}
        </div>
      )}
    </div>
  );
}
