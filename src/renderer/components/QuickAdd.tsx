import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { leadsContract } from '@modules/leads/contract';
import { detectChannel } from '@modules/leads/ui-api';
import { notesContract } from '@modules/notes/contract';
import { tasksContract } from '@modules/tasks/contract';
import { parseQuickTask } from '@modules/tasks/ui-api';
import { isHttpUrl } from '@shared/text';
import { ru } from '../i18n/ru';
import { api } from '../lib/api';
import { errorText } from '../lib/errors';
import { formatDay, todayKey } from '../lib/format';
import { useApp } from '../store/app';
import { useUi, type QuickAddKind } from '../store/ui';
import { Badge, Button, Field, Input, Modal, Tabs, Textarea } from './ui';
import { swapIn } from '../lib/swap';
import { transitionDirection } from '../lib/transition';
import { useChanged } from '../lib/use-changed';

const tasks = api(tasksContract);
const leads = api(leadsContract);
const notes = api(notesContract);

const MODULE_OF: Record<QuickAddKind, string> = { task: 'tasks', lead: 'leads', note: 'notes' };

/** Ctrl+N: one-line task (natural language), a lead, or a note — without leaving the current screen. */
export function QuickAdd() {
  const kind = useUi((s) => s.quickAdd);
  const setKind = useUi((s) => s.setQuickAdd);
  const notify = useUi((s) => s.notify);
  const modules = useApp((s) => s.modules);
  const [text, setText] = useState('');
  const [url, setUrl] = useState('');
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  const firstRef = useRef<HTMLInputElement>(null);
  // the fields of the chosen kind come in from the side of its tab (lib/swap.ts)
  const fieldsRef = useRef<HTMLDivElement>(null);
  const shownKind = useRef(kind);
  useLayoutEffect(() => {
    const prev = shownKind.current;
    shownKind.current = kind;
    if (prev && kind && prev !== kind && fieldsRef.current) swapIn([fieldsRef.current], transitionDirection(['task', 'lead', 'note'], prev, kind));
  }, [kind]);

  // each kind opens with empty fields and the first one focused
  if (useChanged(kind) && kind) {
    setText('');
    setUrl('');
    setBody('');
  }
  useEffect(() => {
    if (kind) setTimeout(() => firstRef.current?.focus(), 0);
  }, [kind]);

  if (!kind) return null;
  const kinds = (['task', 'lead', 'note'] as const).filter((k) => modules.includes(MODULE_OF[k]));
  const parsed = kind === 'task' && text.trim() ? parseQuickTask(text, todayKey()) : null;
  const channel = detectChannel(url);

  const submit = async () => {
    if (!text.trim()) return;
    setBusy(true);
    try {
      if (kind === 'task') await tasks.quickAdd({ text });
      else if (kind === 'lead') await leads.create({ name: text.trim(), url: isHttpUrl(url.trim()) ? url.trim() : '', channel });
      else await notes.create({ title: text.trim(), body });
      notify(ru.quickAdd.added, 'ok');
      setKind(null);
    } catch (error) {
      notify(errorText(error), 'warn');
    } finally {
      setBusy(false);
    }
  };

  const onEnter = (e: KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void submit();
    }
  };

  return (
    <Modal
      open
      title={ru.quickAdd.title}
      onClose={() => setKind(null)}
      footer={
        <>
          <span className="dim mono">{ru.quickAdd.enterHint}</span>
          <Button variant="primary" busy={busy} style={{ marginLeft: 'auto' }} onClick={() => void submit()}>
            {ru.quickAdd.add}
          </Button>
        </>
      }
    >
      <Tabs tabs={kinds.map((k) => ({ id: k, label: ru.quickAdd.kinds[k] ?? k }))} value={kind} onChange={(k) => setKind(k)} />
      <div key={kind} ref={fieldsRef} className="stack">
      {kind === 'task' && (
        <>
          <Input ref={firstRef} mono value={text} placeholder={ru.quickAdd.taskPlaceholder} onChange={(e) => setText(e.target.value)} onKeyDown={onEnter} />
          <div className="dim mono">{ru.quickAdd.taskHint}</div>
          {parsed && (
            <div className="row row--wrap">
              <Badge tone="accent">{parsed.title || '…'}</Badge>
              {parsed.dueOn && <Badge>{ru.quickAdd.parsedDue(formatDay(parsed.dueOn))}</Badge>}
              {parsed.dueTime && <Badge>{ru.quickAdd.parsedTime(parsed.dueTime)}</Badge>}
              {parsed.priority !== 2 && <Badge tone={parsed.priority === 1 ? 'warn' : 'default'}>{ru.quickAdd.parsedPriority(parsed.priority)}</Badge>}
              {parsed.repeat !== 'none' && <Badge>{ru.quickAdd.parsedRepeat(ru.enums.taskRepeat[parsed.repeat] ?? parsed.repeat)}</Badge>}
              {parsed.projectHint && <Badge>{ru.quickAdd.parsedProject(parsed.projectHint)}</Badge>}
            </div>
          )}
        </>
      )}
      {kind === 'lead' && (
        <>
          <Field label={ru.quickAdd.leadName}>
            <Input ref={firstRef} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={onEnter} />
          </Field>
          <Field label={ru.quickAdd.leadUrl} hint={ru.quickAdd.leadChannel(ru.enums.leadChannel[channel] ?? channel)}>
            <Input mono value={url} placeholder="https://" onChange={(e) => setUrl(e.target.value)} onKeyDown={onEnter} />
          </Field>
        </>
      )}
      {kind === 'note' && (
        <>
          <Field label={ru.quickAdd.noteTitle}>
            <Input ref={firstRef} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={onEnter} />
          </Field>
          <Field label={ru.quickAdd.noteBody}>
            <Textarea mono rows={6} value={body} onChange={(e) => setBody(e.target.value)} />
          </Field>
        </>
      )}
      </div>
    </Modal>
  );
}
