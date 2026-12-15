import { useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { Badge, Button, Empty, Field, Input, Modal, Panel, Textarea } from '@renderer/components/ui';
import { errorText } from '@renderer/lib/errors';
import { formatDateTime } from '@renderer/lib/format';
import { useQuery } from '@renderer/lib/use-query';
import { notify } from '@renderer/store/ui';
import { useNav } from '@renderer/store/nav';
import { ARCHETYPE_TEXT, archetypeOf, LAYERS, levelOf, XP_EVENTS } from '../cardinal/levels';
import { TASK_STATUSES, type AgentInfo, type AgentTask, type AgentTaskStatus } from '../contract';
import { TaskTrace } from './TaskTrace';
import { DEPARTMENT_INFO } from '../run/roster';
import { agents, STATUS_LABEL, SCOPE_LABEL, run } from './office-parts';
import { AgentLive } from './OfficeFeed';

// An agent up close (panel, tuning, preferred engine) and the task board with its cards and the scout.

/** The engine this agent likes best; the others stay as fallback. */
function PreferPicker({ agent }: { agent: AgentInfo }) {
  const engines = useQuery(() => agents.engines(), [], ['agents']);
  const list = engines.data ?? [];
  if (list.length === 0) return null;
  return (
    <div className="tagrow" style={{ margin: '0 0 8px' }} title="Любимая модель агента; если она отдыхает, работа уйдёт на следующую">
      <span className="mono">модель</span>
      <Button small variant={agent.preferSlot === 0 ? 'primary' : 'ghost'} onClick={() => void run(() => agents.agentPrefer({ id: agent.id, slot: 0 }), '> обычный порядок')}>авто</Button>
      {list.map((e) => (
        <Button key={e.slot} small variant={agent.preferSlot === e.slot ? 'primary' : 'ghost'} onClick={() => void run(() => agents.agentPrefer({ id: agent.id, slot: e.slot }), `> ${agent.name}: ${e.name} первым`)}>{e.name}</Button>
      ))}
    </div>
  );
}

function TuneBox({ agent }: { agent: AgentInfo }) {
  const [open, setOpen] = useState(false);
  const [goal, setGoal] = useState(agent.goal);
  const [rules, setRules] = useState(agent.rules);
  if (!open)
    return (
      <>
        {agent.goal && <p className="dim" style={{ margin: '0 0 8px' }}>{agent.goal}</p>}
        {agent.rules && <p className="dim" style={{ margin: '0 0 8px' }}>⌁ {agent.rules}</p>}
        <PreferPicker agent={agent} />
        <Button small variant="ghost" onClick={() => setOpen(true)} title="Изменить цель и правила: подхватится со следующего запуска, без перезапуска">править</Button>
      </>
    );
  return (
    <div style={{ marginBottom: 8 }}>
      <Field label="Цель"><Textarea rows={2} value={goal} onChange={(e) => setGoal(e.target.value)} /></Field>
      <Field label="Правила"><Textarea rows={3} value={rules} onChange={(e) => setRules(e.target.value)} /></Field>
      <div className="tagrow">
        <Button small variant="primary" onClick={() => void run(() => agents.agentTune({ id: agent.id, goal, rules, reset: false }), '> сохранила: со следующего запуска')}>сохранить</Button>
        <Button small variant="ghost" onClick={() => void run(() => agents.agentTune({ id: agent.id, reset: true }), '> вернула заводской текст')}>как было</Button>
        <Button small variant="ghost" onClick={() => setOpen(false)}>отмена</Button>
      </div>
    </div>
  );
}

export function AgentPanel({ id }: { id: number }) {
  const detail = useQuery(() => agents.detail({ id }), [id], ['agents']);
  const [title, setTitle] = useState('');
  const [brief, setBrief] = useState('');
  const [note, setNote] = useState('');

  if (detail.loading && !detail.data) return <Panel>…</Panel>;
  if (!detail.data) return <Empty>{errorText(detail.error)}</Empty>;
  const { agent, tasks, feedback } = detail.data;

  const copyBrief = (taskId?: number) =>
    run(async () => {
      const text = await agents.brief(taskId === undefined ? { agentId: agent.id } : { agentId: agent.id, taskId });
      await navigator.clipboard.writeText(text);
    }, '> бриф скопирован — вставь его в Claude Code');

  return (
    <>
      <AgentLive agentId={agent.id} />
      <Panel
        title={`${agent.name} · ${DEPARTMENT_INFO[agent.department].title}`}
        actions={
          <Button small onClick={() => void copyBrief()}>
            бриф
          </Button>
        }
      >
        <p style={{ margin: '0 0 8px' }}>{agent.role}</p>
        {(() => {
          const lv = levelOf(agent);
          return (
            <div className="layerbox">
              <div className="lvbar" title={`${lv.xp} XP: сделано ${agent.done}, «+» ${agent.good}, «−» ${agent.bad}, сбоев ${agent.failed}, результаты мира ${agent.bonus >= 0 ? '+' : ''}${agent.bonus}`}>
                <span className="mono">{`⟡${lv.layer.code} ${lv.layer.name}`}</span>
                <span className="lvbar__track"><span className="lvbar__fill" style={{ width: `${Math.round((lv.into / lv.span) * 100)}%` }} /></span>
                <span className="mono">{lv.next ? `${lv.xp}/${lv.next.need}` : 'предел'}</span>
              </div>
              <p className="dim layerbox__text">
                {lv.layer.ru} · {ARCHETYPE_TEXT[archetypeOf(agent.department)]}
                {lv.permit !== null ? ` · допуск от тебя до ⟡0${lv.permit}` : ''}
              </p>
              <p className="dim layerbox__text">{lv.layer.gives}</p>
              {lv.next && <p className="dim layerbox__text">{`До ⟡${lv.next.layer.code} ${lv.next.layer.name}: ещё ${Math.max(0, lv.next.need - lv.xp)} XP. Опыт даёт сделанная работа и «+», а главное — реальный отклик: ответ лида +${XP_EVENTS.replied}, сделка +${XP_EVENTS.won}.`}</p>}
              <div className="tagrow">
                <span className="mono dim">допуск вручную:</span>
                {LAYERS.map((l) => (
                  <Button key={l.index} small variant={lv.permit === l.index ? 'primary' : 'ghost'} onClick={() => void run(() => agents.layerGrant({ id: agent.id, layer: l.index }), `> допуск ⟡${l.code} ${l.name} выдан`)}>{l.code}</Button>
                ))}
                {lv.permit !== null && <Button small variant="ghost" onClick={() => void run(() => agents.layerGrant({ id: agent.id, layer: null }), '> допуск снят')}>снять</Button>}
              </div>
            </div>
          );
        })()}
        <TuneBox key={`${agent.id}:${agent.goal}:${agent.rules}`} agent={agent} />
        <div className="tagrow">
          {agent.tools.map((t) => (
            <span key={t} className="mono">{t}</span>
          ))}
          {agent.skills.map((s) => (
            <span key={s} className="mono">/{s}</span>
          ))}
        </div>
        {agent.feeds.length > 0 && <p className="dim" style={{ margin: '8px 0 0' }}>→ передаёт: {agent.feeds.join(', ')}</p>}
        <div style={{ marginTop: 8, display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <Badge>{SCOPE_LABEL[agent.scope]}</Badge>
          {agent.outbound && <Badge tone="warn">только с твоим «да»</Badge>}
          <Badge>{`+${agent.good} / −${agent.bad}`}</Badge>
        </div>
        {agent.department === 'frontoffice' && (
          <div style={{ marginTop: 10 }}>
            <Button small onClick={() => useNav.getState().go('frontoffice')}>
              Открыть Фронт-офис США →
            </Button>
          </div>
        )}
        {agent.department === 'pulse' && (
          <div style={{ marginTop: 10 }}>
            <Button small onClick={() => useNav.getState().go('pulse' as never)}>
              Открыть Пульс →
            </Button>
          </div>
        )}
      </Panel>

      <Panel title="Поручить">
        <Field label="Задача">
          <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="что сделать" />
        </Field>
        <Field label="Подробности">
          <Textarea rows={3} value={brief} onChange={(e) => setBrief(e.target.value)} />
        </Field>
        <Button
          variant="primary"
          disabled={!title.trim()}
          onClick={() =>
            void run(async () => {
              await agents.taskCreate({ agentId: agent.id, title, brief });
              setTitle('');
              setBrief('');
            }, '> поставлено')
          }
        >
          Поставить в очередь
        </Button>
      </Panel>

      <Panel title={`Задачи · ${tasks.length}`}>
        {tasks.length === 0 ? <Empty>—</Empty> : tasks.slice(0, 8).map((t) => <TaskCard key={t.id} task={t} onBrief={() => void copyBrief(t.id)} compact />)}
      </Panel>

      <Panel title="Обратная связь">
        <Field label="Что неверно или что держать" hint="Попадёт в бриф: агент надёжнеет от поправок, а не от настроек.">
          <Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
        <div style={{ display: 'flex', gap: 6 }}>
          {(['bad', 'good'] as const).map((verdict) => (
            <Button
              key={verdict}
              small
              disabled={!note.trim()}
              onClick={() =>
                void run(async () => {
                  await agents.feedbackAdd({ agentId: agent.id, verdict, note });
                  setNote('');
                }, '> записано')
              }
            >
              {verdict === 'bad' ? '− ошибка' : '+ держать'}
            </Button>
          ))}
        </div>
        {feedback.slice(0, 6).map((f) => (
          <p key={f.id} className="dim" style={{ margin: '6px 0 0' }}>
            {f.verdict === 'bad' ? '−' : '+'} {f.note} <span className="mono">{formatDateTime(f.createdAt)}</span>
          </p>
        ))}
      </Panel>
    </>
  );
}

function TaskCard({ task, onBrief, compact }: { task: AgentTask; onBrief: () => void; compact?: boolean }) {
  const [open, setOpen] = useState(false);
  const [steps, setSteps] = useState(false);
  const [note, setNote] = useState('');
  const [returning, setReturning] = useState(false);
  const [busy, setBusy] = useState(false);
  const [moving, setMoving] = useState(false);
  // a word to the task while it runs (StarNet steer)
  const [steering, setSteering] = useState(false);
  const [hint, setHint] = useState('');
  const move = (status: AgentTaskStatus) => void run(() => agents.taskSet({ id: task.id, status }));
  const go = async () => {
    setBusy(true);
    await run(() => agents.run({ id: task.id }));
    setBusy(false);
  };
  const next = TASK_STATUSES.filter((s) => s !== task.status && s !== 'running');
  const canRun = task.status === 'queued' || task.status === 'failed';
  return (
    <div className="taskcard">
      <div>{task.title}</div>
      {!compact && <div className="taskcard__who">{task.agentName}</div>}
      {compact && <Badge tone={task.status === 'waiting' ? 'warn' : task.status === 'done' ? 'ok' : 'default'}>{STATUS_LABEL[task.status]}</Badge>}
      <div className="taskcard__actions">
        {canRun && (
          <Button small variant="primary" busy={busy || task.status === 'running'} onClick={() => void go()}>
            запустить
          </Button>
        )}
        <Button small variant="ghost" onClick={onBrief}>бриф</Button>
        {(task.result || task.log) && (
          <Button small variant="ghost" onClick={() => setOpen((v) => !v)}>{open ? 'скрыть' : 'результат'}</Button>
        )}
        {(task.log || task.status === 'running') && (
          <Button small variant="ghost" onClick={() => setSteps(true)} title="журнал шагов: что агент выбрал, вызвал и получил">шаги</Button>
        )}
        <Button small variant="ghost" onClick={() => setMoving((v) => !v)}>{moving ? 'не переносить' : 'перенести ▾'}</Button>
        {(task.status === 'running' || task.status === 'queued') && (
          <Button small variant="ghost" onClick={() => setSteering((v) => !v)}>
            {steering ? 'не дописывать' : 'дописать'}
          </Button>
        )}
      </div>
      {steering && (
        <div className="taskcard__review">
          <Textarea rows={2} value={hint} onChange={(e) => setHint(e.target.value)} placeholder="подсказка к задаче: идущая возьмёт её на следующем шаге, ждущая — в бриф" />
          <Button
            small
            variant="primary"
            disabled={!hint.trim()}
            onClick={() =>
              void run(async () => {
                const r = await agents.taskNote({ id: task.id, text: hint });
                setHint('');
                setSteering(false);
                notify(r.live ? '> возьмёт на следующем шаге' : '> дописано в бриф');
              })
            }
          >
            отправить
          </Button>
        </div>
      )}
      {moving && (
        <div className="taskcard__move">
          {next.map((s) => (
            <Button key={s} small variant="ghost" onClick={() => { setMoving(false); move(s); }}>
              → {STATUS_LABEL[s]}
            </Button>
          ))}
          {task.status !== 'waiting' && (
            <Button small variant="ghost" onClick={() => void run(() => agents.taskRemove({ id: task.id }), '> задача отменена')}>
              отменить
            </Button>
          )}
        </div>
      )}
      {task.status === 'waiting' && (
        <div className="taskcard__review">
          <Button small variant="primary" onClick={() => void run(() => agents.taskSet({ id: task.id, status: 'done' }), '> принято')}>
            одобрить
          </Button>
          <Button small variant="ghost" onClick={() => setReturning((v) => !v)}>
            вернуть с замечанием
          </Button>
          <Button small variant="ghost" onClick={() => void run(() => agents.taskRemove({ id: task.id }), '> задача отменена')}>
            отменить
          </Button>
        </div>
      )}
      {returning && (
        <div className="taskcard__review">
          <Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="что исправить: агент запомнит и вернётся к задаче" />
          <Button
            small
            variant="primary"
            disabled={!note.trim()}
            onClick={() =>
              void run(async () => {
                await agents.feedbackAdd({ agentId: task.agentId, taskId: task.id, verdict: 'bad', note });
                await agents.taskSet({ id: task.id, status: 'queued' });
                setNote('');
                setReturning(false);
              }, '> вернула в очередь с замечанием')
            }
          >
            вернуть
          </Button>
        </div>
      )}
      {/* the card sits in a transformed column: a fixed overlay inside it would stay in the card, so it goes to <body> */}
      {steps &&
        createPortal(
          <Modal open wide onClose={() => setSteps(false)} title={<>шаги · {task.title}<span className="trace__who"> · {task.agentName}</span></>}>
            <TaskTrace taskId={task.id} log={task.log} />
          </Modal>,
          document.body,
        )}
      {open && (
        <>
          {task.result && <pre className="taskcard__result">{task.result}</pre>}
          {!task.result && task.log && <pre className="taskcard__log">{task.log}</pre>}
        </>
      )}
    </div>
  );
}

function ScoutPanel() {
  const list = useQuery(() => agents.proposals(), [], ['agents']);
  const rows = list.data ?? [];
  const routines = useQuery(() => agents.routines(), [], ['agents']).data ?? [];
  const [more, setMore] = useState<number | null>(null);
  if (rows.length === 0 && routines.length === 0) return null;
  return (
    <div className="scoutbox">
    <Panel title={`Разведка предлагает · ${rows.length}`}>
      {routines.length > 0 && (
        <div className="dim routines">
          Рутины (сама каждый день):{' '}
          {routines.map((r) => (
            <Button key={r.id} small variant="ghost" onClick={() => void run(() => agents.routineOff({ id: r.id }), '> рутина выключена')}>{r.agent}: {r.title} ✕</Button>
          ))}
        </div>
      )}
      {rows.map((p) => (
        <div key={p.id} className="scout scout--card">
          <div className="scout__body">
            <b>{p.agent}</b> · {p.title}
            <div className="scout__what">{p.what}</div>
            {more === p.id && <pre className="scout__detail">{p.detail}</pre>}
          </div>
          <div className="tagrow">
            <Button small variant="primary" onClick={() => void run(() => agents.proposalAct({ id: p.id, approve: true }), '> поставила в очередь')}>да</Button>
            <Button small variant="ghost" onClick={() => void run(() => agents.proposalAct({ id: p.id, approve: false }), '> больше не предлагаю')}>нет</Button>
            <Button small variant="ghost" onClick={() => setMore(more === p.id ? null : p.id)}>{more === p.id ? 'скрыть' : 'подробнее'}</Button>
          </div>
        </div>
      ))}
    </Panel>
    </div>
  );
}

export function Board() {
  const tasks = useQuery(() => agents.tasks({}), [], ['agents']);
  const by = useMemo(() => {
    const map = new Map<AgentTaskStatus, AgentTask[]>(TASK_STATUSES.map((s) => [s, []]));
    for (const t of tasks.data ?? []) map.get(t.status)?.push(t);
    return map;
  }, [tasks.data]);
  const brief = (t: AgentTask) =>
    run(async () => {
      await navigator.clipboard.writeText(await agents.brief({ agentId: t.agentId, taskId: t.id }));
    }, '> бриф скопирован');
  return (
    <>
    <ScoutPanel />
    <div className="board">
      {TASK_STATUSES.map((s) => (
        <div key={s} className="board__col">
          <div className="board__head">
            {STATUS_LABEL[s]} · {by.get(s)?.length ?? 0}
          </div>
          {(by.get(s) ?? []).map((t) => (
            <TaskCard key={t.id} task={t} onBrief={() => void brief(t)} />
          ))}
        </div>
      ))}
    </div>
    </>
  );
}

