import { useEffect, useState } from 'react';
import { formatSignalNumber, MODEL_SIGN, SIGNAL_LOG_STATUSES, SIGNAL_MODELS, SIGNAL_PLATFORMS, type LintIssue, type SignalLogStatus, type SignalModel, type SignalPlatform, type SignalSign } from '@shared/signal-log';
import { systemContract } from '@modules/system/contract';
import { Button, ConfirmButton, Drawer, Empty, Field, Input, Select, Textarea } from '@renderer/components/ui';
import { ru } from '@renderer/i18n/ru';
import { api } from '@renderer/lib/api';
import { cx } from '@renderer/lib/cx';
import { errorText } from '@renderer/lib/errors';
import { useQuery } from '@renderer/lib/use-query';
import { useDock } from '@renderer/store/dock';
import { notify } from '@renderer/store/ui';
import { signalsContract, type SignalLogEntry } from './contract';

const signals = api(signalsContract);
const system = api(systemContract);

const run = (fn: () => Promise<unknown>) => void fn().catch((e: unknown) => notify(errorText(e), 'warn'));

interface Draft {
  platform: SignalPlatform;
  thread: string;
  model: SignalModel;
  sign: SignalSign;
  text: string;
  photoPath: string;
  status: SignalLogStatus;
}

const platformOptions = SIGNAL_PLATFORMS.map((value) => ({ value, label: ru.signalLog.platforms[value] ?? value }));
const modelOptions = SIGNAL_MODELS.map((value) => ({ value, label: `${MODEL_SIGN[value]} ${value}` }));
const statusOptions = SIGNAL_LOG_STATUSES.map((value) => ({ value, label: ru.signalLog.statuses[value] ?? value }));

function EntryDrawer({ entry, onClose }: { entry: SignalLogEntry | 'new'; onClose: () => void }) {
  const existing = entry === 'new' ? null : entry;
  const [draft, setDraft] = useState<Draft | null>(
    existing
      ? { platform: existing.platform, thread: existing.thread, model: existing.model, sign: existing.sign as SignalSign, text: existing.text, photoPath: existing.photoPath, status: existing.status }
      : null,
  );
  const [issues, setIssues] = useState<LintIssue[]>([]);
  const [busy, setBusy] = useState(false);

  // a new entry starts from what the rotation says comes next
  useEffect(() => {
    if (existing) return;
    void signals.logSuggest({ platform: 'telegram', thread: '' }).then((s) => setDraft({ platform: 'telegram', thread: '', model: s.model, sign: MODEL_SIGN[s.model], text: '', photoPath: '', status: 'draft' }));
  }, [existing]);

  // the checks depend on these four fields only, not on the text being typed
  const platform = draft?.platform;
  const thread = draft?.thread;
  const model = draft?.model;
  const sign = draft?.sign;
  useEffect(() => {
    if (platform === undefined || thread === undefined || model === undefined || sign === undefined) return;
    let live = true;
    void signals.logLint({ ...(existing ? { number: existing.number } : {}), platform, thread, model, sign }).then((r) => live && setIssues(r));
    return () => {
      live = false;
    };
  }, [platform, thread, model, sign, existing]);

  if (!draft) return null;
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft({ ...draft, [key]: value });
  const title = existing ? formatSignalNumber(existing.number) : ru.signalLog.add;

  const save = async () => {
    setBusy(true);
    try {
      if (existing) await signals.logUpdate({ id: existing.id, patch: draft });
      else await signals.logCreate(draft);
      onClose();
    } catch (error) {
      notify(errorText(error), 'warn');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Drawer
      open
      title={title}
      onClose={onClose}
      footer={
        <>
          {existing && (
            <ConfirmButton
              small
              onConfirm={() => {
                run(() => signals.logRemove({ id: existing.id }).then(onClose));
              }}
            >
              {ru.signalLog.delete}
            </ConfirmButton>
          )}
          <span className="grow" />
          <Button variant="primary" busy={busy} onClick={() => void save()}>
            {ru.common.save}
          </Button>
        </>
      }
    >
      <div className="stack">
        <div className="row">
          <Field label={ru.signalLog.fields.platform}>
            <Select value={draft.platform} options={platformOptions} onChange={(v) => set('platform', v)} />
          </Field>
          <Field label={ru.signalLog.fields.model}>
            <Select value={draft.model} options={modelOptions} onChange={(v) => setDraft({ ...draft, model: v, sign: MODEL_SIGN[v] })} />
          </Field>
          <Field label={ru.signalLog.fields.status}>
            <Select value={draft.status} options={statusOptions} onChange={(v) => set('status', v)} />
          </Field>
        </div>
        <Field label={ru.signalLog.fields.thread} hint={ru.signalLog.threadHint}>
          <Input mono value={draft.thread} maxLength={60} onChange={(e) => set('thread', e.target.value)} />
        </Field>
        <div className="siglog__lint mono">
          {issues.length === 0 ? <span className="dim">{ru.signalLog.lintOk}</span> : issues.map((i) => <div key={i.rule} className={cx(i.severity === 'error' ? 'siglog__bad' : 'siglog__warn')}>&gt; {i.message}</div>)}
        </div>
        <Field label={ru.signalLog.fields.text}>
          <Textarea mono rows={8} value={draft.text} maxLength={4000} onChange={(e) => set('text', e.target.value)} />
        </Field>
        <Field label={ru.signalLog.fields.photo}>
          <div className="row">
            <span className="mono dim grow" style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {draft.photoPath || ru.signalLog.photoNone}
            </span>
            <Button small onClick={() => run(async () => { const p = await signals.logPickPhoto(); if (p) set('photoPath', p); })}>
              {ru.signalLog.pick}
            </Button>
            {draft.photoPath && (
              <Button small variant="ghost" onClick={() => set('photoPath', '')}>
                {ru.signalLog.clearPhoto}
              </Button>
            )}
          </div>
        </Field>
      </div>
    </Drawer>
  );
}

export function SignalLog() {
  const list = useQuery(() => signals.logList(), [], ['signals']);
  const [open, setOpen] = useState<SignalLogEntry | 'new' | null>(null);
  const [asking, setAsking] = useState(false);
  const conversation = useDock((s) => s.conversation);
  const entries = list.data ?? [];

  const propose = async () => {
    setAsking(true);
    try {
      await system.ask({ conversation, text: ru.signalLog.question, context: { screen: 'signals' } });
      useDock.getState().setTab('proposals');
      useDock.getState().setOpen(true);
      notify(ru.signalLog.proposed);
    } catch (error) {
      notify(errorText(error), 'warn');
    } finally {
      setAsking(false);
    }
  };

  return (
    <div className="stack">
      <div className="row">
        <Button variant="primary" small onClick={() => setOpen('new')}>
          {ru.signalLog.add}
        </Button>
        <Button small busy={asking} onClick={() => void propose()}>
          {ru.signalLog.proposeNext}
        </Button>
      </div>
      {list.data && entries.length === 0 ? (
        <Empty>{ru.signalLog.empty}</Empty>
      ) : (
        <table className="table siglog">
          <thead>
            <tr>
              {(['number', 'platform', 'model', 'sign', 'text', 'status'] as const).map((c) => (
                <th key={c}>{ru.signalLog.columns[c]}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {entries.map((e) => (
              <tr key={e.id} className={cx('siglog__row', e.issues.some((i) => i.severity === 'error') ? 'siglog__row--bad' : e.issues.length > 0 && 'siglog__row--warn')} onClick={() => setOpen(e)}>
                <td className="mono">{formatSignalNumber(e.number)}</td>
                <td>{ru.signalLog.platforms[e.platform] ?? e.platform}</td>
                <td>{e.model}</td>
                <td className="siglog__sign">{e.sign}</td>
                <td className="dim">{e.text}</td>
                <td className="mono dim">{ru.signalLog.statuses[e.status] ?? e.status}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {open && <EntryDrawer key={open === 'new' ? 'new' : open.id} entry={open} onClose={() => setOpen(null)} />}
    </div>
  );
}
