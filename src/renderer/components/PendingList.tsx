import { useState } from 'react';
import { actionsContract } from '@shared/contracts/core';
import type { ActionStatus, PendingActionDto } from '@shared/types';
import { ru } from '../i18n/ru';
import { api } from '../lib/api';
import { errorText } from '../lib/errors';
import { formatDateTime } from '../lib/format';
import { useQuery } from '../lib/use-query';
import { notify } from '../store/ui';
import { Badge, Button, Empty } from './ui';

const actions = api(actionsContract);

function ActionCard({ action }: { action: PendingActionDto }) {
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<PendingActionDto>) => {
    setBusy(true);
    try {
      const result = await fn();
      if (result.status === 'done') notify(ru.pending.confirmed, 'ok');
      else if (result.status === 'rejected') notify(ru.pending.rejected);
      else if (result.status === 'failed') notify(ru.common.error(result.error ?? ''), 'warn');
    } catch (error) {
      notify(errorText(error), 'warn');
    } finally {
      setBusy(false);
    }
  };
  const open = action.status === 'pending' || action.status === 'failed';
  return (
    <div className="action-card">
      <div className="row row--wrap">
        <Badge tone={action.outbound ? 'warn' : 'default'}>{action.outbound ? ru.pending.outbound : ru.pending.local}</Badge>
        <Badge>{ru.actionKinds.labels[action.kind] ?? action.kind}</Badge>
        <Badge tone={action.status === 'done' ? 'ok' : action.status === 'failed' ? 'warn' : 'default'}>{ru.enums.actionStatus[action.status]}</Badge>
        <span className="dim mono" style={{ marginLeft: 'auto' }}>
          #{action.id} · {ru.pending.from(ru.enums.actionSource[action.source] ?? action.source)} · {formatDateTime(action.createdAt)}
        </span>
      </div>
      <div className="action-card__title">{action.title}</div>
      {action.preview && <pre className="action-card__preview selectable">{action.preview}</pre>}
      {action.note && <div className="dim mono">&gt; {action.note}</div>}
      {action.error && <div className="warn mono">&gt; {ru.pending.error}: {action.error}</div>}
      {action.result && <div className="ok mono">&gt; {ru.pending.result}: {action.result}</div>}
      {open && (
        <div className="row">
          <Button variant="primary" busy={busy} onClick={() => run(() => actions.confirm({ id: action.id }))}>
            {action.status === 'failed' ? ru.common.retry : ru.common.confirm}
          </Button>
          <Button busy={busy} onClick={() => run(() => actions.reject({ id: action.id }))}>
            {ru.common.reject}
          </Button>
        </div>
      )}
    </div>
  );
}

/** Pending (or historical) ConfirmedAction items with confirm / reject buttons. */
export function PendingList({ statuses = ['pending', 'failed'], ids, emptyText = ru.pending.empty }: { statuses?: ActionStatus[]; ids?: number[]; emptyText?: string }) {
  const { data } = useQuery(() => actions.list({ statuses, limit: 200 }), [statuses.join(',')], ['actions']);
  const items = (data ?? []).filter((a) => !ids || ids.includes(a.id));
  if (items.length === 0) return <Empty>{emptyText}</Empty>;
  return (
    <div className="stack">
      {items.map((action) => (
        <ActionCard key={action.id} action={action} />
      ))}
    </div>
  );
}

export async function clearFinishedActions(): Promise<void> {
  try {
    await actions.clearFinished();
  } catch (error) {
    notify(errorText(error), 'warn');
  }
}
