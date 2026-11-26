import { useRef, useState } from 'react';
import { ru } from '../i18n/ru';
import { useUi } from '../store/ui';
import { clearFinishedActions, PendingList } from './PendingList';
import { Button, Tabs } from './ui';
import { useSwapIn } from '../lib/swap';

/** Global drawer with everything waiting for a confirmation click (opened from the titlebar). */
export function PendingDrawer() {
  const open = useUi((s) => s.pending);
  const setPending = useUi((s) => s.setPending);
  const [tab, setTab] = useState<'pending' | 'history'>('pending');
  const swapRef = useRef<HTMLDivElement>(null);
  useSwapIn(swapRef, tab, ['pending', 'history']);
  if (!open) return null;
  return (
    <div className="overlay overlay--side" onMouseDown={(e) => e.target === e.currentTarget && setPending(false)}>
      <aside className="drawer drawer--global" onKeyDown={(e) => e.key === 'Escape' && setPending(false)}>
        <div className="drawer__head">
          <span className="drawer__title">{ru.pending.title}</span>
          <Button variant="ghost" small style={{ marginLeft: 'auto' }} onClick={() => setPending(false)}>
            ✕
          </Button>
        </div>
        <div className="drawer__body" ref={swapRef}>
          <div className="dim mono">&gt; {ru.pending.note}</div>
          <Tabs
            tabs={[
              { id: 'pending', label: ru.pending.title },
              { id: 'history', label: ru.pending.history },
            ]}
            value={tab}
            onChange={setTab}
          />
          {tab === 'pending' ? (
            <PendingList />
          ) : (
            <>
              <div className="row">
                <Button small onClick={() => void clearFinishedActions()}>
                  {ru.pending.clearFinished}
                </Button>
              </div>
              <PendingList statuses={['done', 'rejected', 'executing']} emptyText={ru.pending.noHistory} />
            </>
          )}
        </div>
      </aside>
    </div>
  );
}
