import { useRef, useState } from 'react';
import { TASK_REPEATS, type TaskPriority, type TaskRepeat } from '@shared/domain';
import { Badge, Button, ConfirmButton, DateInput, Drawer, Empty, Field, Input, ScreenHeader, Select, Tabs, Textarea, TimeInput } from '@renderer/components/ui';
import { ru } from '@renderer/i18n/ru';
import { api } from '@renderer/lib/api';
import { cx } from '@renderer/lib/cx';
import { errorText } from '@renderer/lib/errors';
import { formatDay, isOverdue, relativeDay, todayKey } from '@renderer/lib/format';
import { useForm } from '@renderer/lib/form';
import { useQuery } from '@renderer/lib/use-query';
import { useSwapIn } from '@renderer/lib/swap';
import { defineUi, type ScreenProps } from '@renderer/module-types';
import { useApp } from '@renderer/store/app';
import { useNav } from '@renderer/store/nav';
import { notify, useUi } from '@renderer/store/ui';
import { projectsContract } from '@modules/projects/contract';
import { TASK_VIEWS, tasksContract, type Task, type TaskView } from './contract';
import { parseQuickTask } from './quick-add';
import { useArrival, useChanged } from '@renderer/lib/use-changed';

const tasks = api(tasksContract);
const projects = api(projectsContract);

interface TaskForm {
  title: string;
  notes: string;
  dueOn: string | null;
  dueTime: string | null;
  priority: TaskPriority;
  projectId: number | null;
  repeat: TaskRepeat;
}

const EMPTY: TaskForm = { title: '', notes: '', dueOn: null, dueTime: null, priority: 2, projectId: null, repeat: 'none' };

const toForm = (t: Task): TaskForm => ({ title: t.title, notes: t.notes, dueOn: t.dueOn, dueTime: t.dueTime, priority: t.priority, projectId: t.projectId, repeat: t.repeat });

function TaskDrawer({ id, onClose }: { id: number | 'new' | null; onClose: () => void }) {
  const withProjects = useApp((s) => s.modules.includes('projects'));
  const detail = useQuery(() => (typeof id === 'number' ? tasks.get({ id }) : Promise.resolve(null)), [id], ['tasks']);
  const options = useQuery(() => (withProjects ? projects.options() : Promise.resolve([])), [withProjects], ['projects']);
  const form = useForm<TaskForm>(EMPTY);
  const task = detail.data;

  // a new task (due today), or a fresh copy of the saved one, fills the form (from the first render on)
  if (useChanged(`${id}|${task?.updatedAt ?? ''}`, true)) {
    if (id === 'new') form.reset({ ...EMPTY, dueOn: todayKey() });
    else if (task && task.id === id) form.reset(toForm(task));
  }

  if (id === null) return null;
  const v = form.values;
  const run = async (fn: () => Promise<unknown>, message: string = ru.common.saved, close = false) => {
    try {
      await fn();
      notify(message, 'ok');
      if (close) onClose();
    } catch (error) {
      form.fail(error);
      notify(errorText(error), 'warn');
    }
  };
  const projectOptions = [...(options.data ?? [])];
  if (task?.projectId && task.projectTitle && !projectOptions.some((p) => p.id === task.projectId)) projectOptions.push({ id: task.projectId, title: task.projectTitle });

  return (
    <Drawer
      open
      title={id === 'new' ? ru.tasks.newTask : ru.tasks.task(id)}
      meta={task ? <Badge tone={task.status === 'done' ? 'ok' : 'default'}>{ru.enums.taskStatus[task.status]}</Badge> : undefined}
      onClose={onClose}
      footer={
        <>
          <Button
            variant="primary"
            disabled={!form.dirty && id !== 'new'}
            onClick={() => void run(() => (id === 'new' ? tasks.create(v) : tasks.update({ id, patch: v })), ru.common.saved, id === 'new')}
          >
            {ru.common.save}
          </Button>
          {task?.status === 'open' && <Button onClick={() => void run(() => tasks.archive({ id: task.id }), ru.common.saved, true)}>{ru.tasks.archive}</Button>}
          {task && task.status !== 'open' && <Button onClick={() => void run(() => tasks.reopen({ id: task.id }))}>{ru.tasks.reopen}</Button>}
          <span className="grow" />
          {typeof id === 'number' && <ConfirmButton onConfirm={() => void run(() => tasks.remove({ id }), ru.common.deleted, true)}>{ru.common.delete}</ConfirmButton>}
        </>
      }
    >
      <Field label={ru.tasks.fields.title} error={form.errors['title']}>
        <Input value={v.title} onChange={(e) => form.set('title', e.target.value)} autoFocus={id === 'new'} />
      </Field>
      <div className="grid-2">
        <Field label={ru.tasks.fields.dueOn} error={form.errors['dueOn']}>
          <DateInput value={v.dueOn} onChange={(d) => form.set('dueOn', d || null)} />
        </Field>
        <Field label={ru.tasks.fields.dueTime} error={form.errors['dueTime']}>
          <TimeInput value={v.dueTime} onChange={(t) => form.set('dueTime', t || null)} />
        </Field>
      </div>
      <div className="grid-2">
        <Field label={ru.tasks.fields.priority}>
          <Select
            value={String(v.priority) as '1' | '2' | '3'}
            options={(['1', '2', '3'] as const).map((p) => ({ value: p, label: ru.enums.taskPriority[p] ?? p }))}
            onChange={(p) => form.set('priority', Number(p) as TaskPriority)}
          />
        </Field>
        <Field label={ru.tasks.fields.repeat}>
          <Select value={v.repeat} options={TASK_REPEATS.map((r) => ({ value: r, label: ru.enums.taskRepeat[r] ?? r }))} onChange={(r) => form.set('repeat', r)} />
        </Field>
      </div>
      {withProjects && (
        <Field label={ru.tasks.fields.project}>
          <Select
            value={v.projectId === null ? '' : String(v.projectId)}
            options={[{ value: '', label: ru.tasks.noProject }, ...projectOptions.map((p) => ({ value: String(p.id), label: p.title }))]}
            onChange={(value) => form.set('projectId', value ? Number(value) : null)}
          />
        </Field>
      )}
      <Field label={ru.tasks.fields.notes}>
        <Textarea rows={6} value={v.notes} onChange={(e) => form.set('notes', e.target.value)} />
      </Field>
    </Drawer>
  );
}

function TaskRow({ task, onOpen }: { task: Task; onOpen: () => void }) {
  const today = todayKey();
  const done = task.status !== 'open';
  const complete = async () => {
    try {
      if (done) await tasks.reopen({ id: task.id });
      else {
        const { next } = await tasks.complete({ id: task.id });
        notify(next?.dueOn ? ru.tasks.completedNext(formatDay(next.dueOn)) : ru.tasks.completed, 'ok');
      }
    } catch (error) {
      notify(errorText(error), 'warn');
    }
  };
  return (
    <div className={cx('task-row', done && 'task-row--done')} onClick={onOpen}>
      <input type="checkbox" className="check" checked={done} onClick={(e) => e.stopPropagation()} onChange={() => void complete()} />
      <div className="stack stack--tight" style={{ minWidth: 0 }}>
        <span className="task-row__title truncate">{task.title}</span>
        {task.notes && <span className="dim truncate" style={{ fontSize: 'var(--font-size-sm)' }}>{task.notes}</span>}
      </div>
      <div className="task-row__meta">
        {task.repeat !== 'none' && <span className="dim mono" title={ru.enums.taskRepeat[task.repeat]}>↻</span>}
        {task.priority === 1 && <Badge tone="warn">!1</Badge>}
        {task.projectTitle && <Badge>{task.projectTitle}</Badge>}
        {task.dueOn && (
          <span className={cx('mono', !done && isOverdue(task.dueOn, today) ? 'warn' : 'dim')}>
            {relativeDay(task.dueOn, today)}
            {task.dueTime ? ` ${task.dueTime}` : ''}
          </span>
        )}
      </div>
    </div>
  );
}

function TasksScreen({ params }: ScreenProps) {
  const [view, setView] = useState<TaskView>('today');
  const [text, setText] = useState('');
  const [openId, setOpenId] = useState<number | 'new' | null>(null);
  const list = useQuery(() => tasks.list({ view }), [view], ['tasks', 'projects']);
  const counts = useQuery(() => tasks.counts(), [], ['tasks']);
  const [landed, setLanded] = useState(false);

  // nothing due today but open tasks exist: land on all of them instead of an empty screen (once)
  if (!landed && counts.data) {
    setLanded(true);
    if (view === 'today' && !params.tab && counts.data.today === 0 && counts.data.all > 0) setView('all');
  }

  if (useArrival(params)) {
    if (params.tab && (TASK_VIEWS as readonly string[]).includes(params.tab)) setView(params.tab as TaskView);
    if (params.action === 'create') setOpenId('new');
    if (params.id !== undefined) setOpenId(params.id);
  }

  const parsed = text.trim() ? parseQuickTask(text, todayKey()) : null;
  const add = async () => {
    if (!text.trim()) return;
    try {
      await tasks.quickAdd({ text });
      setText('');
      notify(ru.quickAdd.added, 'ok');
    } catch (error) {
      notify(errorText(error), 'warn');
    }
  };

  // the tab's content comes in from the side its tab lies on (lib/swap.ts)
  const swapRef = useRef<HTMLDivElement>(null);
  useSwapIn(swapRef, view, TASK_VIEWS);
  return (
    <div className="screen" ref={swapRef}>
      <ScreenHeader title={ru.tasks.title} actions={<Button onClick={() => setOpenId('new')}>+ {ru.tasks.add}</Button>} />
      <div className="screen__toolbar" style={{ flexDirection: 'column', alignItems: 'stretch' }}>
        <Input className="quick-input" placeholder={ru.tasks.quickPlaceholder} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void add()} />
        {parsed && (
          <div className="row row--wrap">
            <Badge tone="accent">{parsed.title || '…'}</Badge>
            {parsed.dueOn && <Badge>{ru.quickAdd.parsedDue(formatDay(parsed.dueOn))}</Badge>}
            {parsed.dueTime && <Badge>{ru.quickAdd.parsedTime(parsed.dueTime)}</Badge>}
            {parsed.priority !== 2 && <Badge>{ru.quickAdd.parsedPriority(parsed.priority)}</Badge>}
            {parsed.repeat !== 'none' && <Badge>{ru.quickAdd.parsedRepeat(ru.enums.taskRepeat[parsed.repeat] ?? '')}</Badge>}
            {parsed.projectHint && <Badge>{ru.quickAdd.parsedProject(parsed.projectHint)}</Badge>}
          </div>
        )}
        <Tabs tabs={TASK_VIEWS.map((id) => ({ id, label: ru.tasks.views[id] ?? id, count: counts.data?.[id] ?? 0 }))} value={view} onChange={setView} />
      </div>
      <div key={view} className="screen__body screen__body--flush">
        {list.data && list.data.length === 0 ? (
          <div style={{ padding: 'var(--space-4) var(--space-5)' }}>
            <Empty>{ru.tasks.empty[view]}</Empty>
          </div>
        ) : (
          (list.data ?? []).map((task) => <TaskRow key={task.id} task={task} onOpen={() => setOpenId(task.id)} />)
        )}
      </div>
      <TaskDrawer id={openId} onClose={() => setOpenId(null)} />
    </div>
  );
}

export default defineUi({
  id: 'tasks',
  title: ru.nav.tasks,
  sigil: 'diamond',
  Screen: TasksScreen,
  commands: () => [
    { id: 'tasks:new', title: ru.palette.newTask, keywords: 'task задача', run: () => useUi.getState().setQuickAdd('task') },
    { id: 'tasks:today', title: `${ru.nav.tasks}: ${ru.tasks.views['today']}`, keywords: 'today', run: () => useNav.getState().go('tasks', { tab: 'today' }) },
  ],
});
