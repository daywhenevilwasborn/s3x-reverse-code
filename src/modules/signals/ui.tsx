import { useRef, useState } from 'react';
import { shellContract } from '@shared/contracts/core';
import { SIGNAL_SOURCES, type SignalSource } from '@shared/domain';
import { clearFinishedActions, PendingList } from '@renderer/components/PendingList';
import { Badge, Button, Chip, Empty, Panel, ScreenHeader, Tabs, Textarea, Toggle } from '@renderer/components/ui';
import { ru } from '@renderer/i18n/ru';
import { api } from '@renderer/lib/api';
import { cx } from '@renderer/lib/cx';
import { errorText } from '@renderer/lib/errors';
import { formatDateTime } from '@renderer/lib/format';
import { useQuery } from '@renderer/lib/use-query';
import { useSwapIn } from '@renderer/lib/swap';
import { defineUi, type ScreenProps } from '@renderer/module-types';
import { useApp } from '@renderer/store/app';
import { useNav } from '@renderer/store/nav';
import { notify } from '@renderer/store/ui';
import { signalsContract } from './contract';
import { SignalLog } from './SignalLog';
import { useArrival } from '@renderer/lib/use-changed';
import { tr } from '@renderer/i18n/language';

const signals = api(signalsContract);
const shell = api(shellContract);

type Tab = 'inbox' | 'log' | 'pending' | 'sources' | 'discord';
const TABS: Tab[] = ['inbox', 'log', 'pending', 'sources', 'discord'];

const run = (fn: () => Promise<unknown>) => void fn().catch((e: unknown) => notify(errorText(e), 'warn'));

function Inbox() {
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [source, setSource] = useState<SignalSource | null>(null);
  const list = useQuery(() => signals.list({ unreadOnly, ...(source ? { source } : {}) }), [unreadOnly, source], ['signals']);
  const items = list.data?.items ?? [];
  return (
    <div className="stack">
      <div className="row row--wrap">
        <div className="chips">
          <Chip active={source === null} onClick={() => setSource(null)}>
            {ru.signals.allSources}
          </Chip>
          {SIGNAL_SOURCES.map((s) => (
            <Chip key={s} active={source === s} onClick={() => setSource(s)}>
              {ru.enums.signalSource[s]}
            </Chip>
          ))}
        </div>
        <Toggle checked={unreadOnly} onChange={setUnreadOnly} label={ru.signals.unreadOnly} />
        <span className="grow" />
        <Button small onClick={() => run(() => signals.markRead({ all: true }))} disabled={!list.data?.unread}>
          {ru.signals.markAll}
        </Button>
        <Button small onClick={() => run(() => signals.clearRead())}>
          {ru.signals.clearRead}
        </Button>
      </div>
      {list.data && items.length === 0 ? (
        <Empty>{ru.signals.empty}</Empty>
      ) : (
        <div className="panel">
          {items.map((s) => (
            <div key={s.id} className={cx('signal-row', !s.read && 'signal-row--unread')}>
              <span className="mono dim">{formatDateTime(s.ts)}</span>
              <span>
                <Badge tone={s.read ? 'default' : 'accent'}>{ru.enums.signalSource[s.source]}</Badge>
              </span>
              <div className="stack stack--tight" style={{ minWidth: 0 }}>
                <span className="signal-row__title">
                  <span className="dim mono">{s.type} · </span>
                  {s.title}
                </span>
                {s.body && <span className="signal-row__body">{s.body}</span>}
              </div>
              <div className="row">
                {s.url && (
                  <Button small onClick={() => run(() => shell.openExternal({ url: s.url! }))}>
                    {ru.signals.open}
                  </Button>
                )}
                {!s.read && (
                  <Button small onClick={() => run(() => signals.markRead({ ids: [s.id] }))}>
                    {ru.signals.markRead}
                  </Button>
                )}
                <Button small variant="ghost" onClick={() => run(() => signals.remove({ id: s.id }))}>
                  ✕
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function Sources() {
  const status = useQuery(() => signals.status(), [], ['signals', 'settings']);
  const go = useNav((s) => s.go);
  const [polling, setPolling] = useState(false);
  const s = status.data;
  if (!s) return <Empty>{ru.common.loading}</Empty>;
  const poll = async () => {
    setPolling(true);
    try {
      const result = await signals.pollNow();
      notify(result.error ? ru.common.error(result.error) : ru.signals.polled(result.received), result.error ? 'warn' : 'ok');
    } finally {
      setPolling(false);
    }
  };
  const curl = ru.signals.curl(s.webhook.port);
  return (
    <div className="stack">
      <Panel
        title={ru.signals.feed}
        actions={
          <>
            <Button small busy={polling} disabled={!s.feed.urlSet} onClick={() => void poll()}>
              {ru.signals.pollNow}
            </Button>
            <Button small onClick={() => go('settings', { tab: 'feeds' })}>
              {ru.signals.configure}
            </Button>
          </>
        }
      >
        <div className="kv">
          <span>{ru.signals.enabled}</span>
          <span>{s.feed.enabled ? `${ru.common.yes} · ${ru.signals.interval(s.feed.intervalMin)}` : ru.common.no}</span>
          <span>{ru.signals.urlLabel}</span>
          <span>{s.feed.urlSet ? `${ru.signals.urlSet}${s.feed.origin ? ` · ${s.feed.origin}` : ''}` : ru.signals.urlNotSet}</span>
          <span>{ru.signals.lastPoll}</span>
          <span>{s.feed.lastPollAt ? formatDateTime(s.feed.lastPollAt) : ru.signals.never}</span>
          <span>{ru.signals.received}</span>
          <span>{s.feed.lastReceived}</span>
          {s.feed.lastError && (
            <>
              <span>{ru.signals.lastError}</span>
              <span className="warn">{s.feed.lastError}</span>
            </>
          )}
        </div>
        <div className="dim mono" style={{ marginTop: 'var(--space-3)' }}>
          &gt; {ru.signals.feedShape}
        </div>
      </Panel>
      <Panel title={ru.signals.webhook} actions={<Button small onClick={() => go('settings', { tab: 'feeds' })}>{ru.signals.configure}</Button>}>
        <div className="kv">
          <span>{ru.signals.enabled}</span>
          <span>{s.webhook.enabled ? ru.common.yes : ru.common.no}</span>
          <span>{ru.settings.feeds.webhookPort}</span>
          <span>{s.webhook.listening ? ru.signals.listening(s.webhook.port) : ru.signals.notListening}</span>
          <span>{ru.signals.secretLabel}</span>
          <span>{s.webhook.secretSet ? ru.signals.secretSet : ru.signals.secretNotSet}</span>
          {s.webhook.error && (
            <>
              <span>{ru.signals.lastError}</span>
              <span className="warn">{s.webhook.error}</span>
            </>
          )}
        </div>
        <div className="stack stack--tight" style={{ marginTop: 'var(--space-3)' }}>
          <span className="dim">{ru.signals.curlTitle}</span>
          <pre className="code-block">{curl.split('\n').map(tr).join('\n')}</pre>
        </div>
      </Panel>
    </div>
  );
}

function Discord() {
  const status = useQuery(() => signals.status(), [], ['signals', 'settings']);
  const [content, setContent] = useState('');
  const queue = async () => {
    try {
      await signals.queueDiscord({ content });
      setContent('');
      notify(ru.signals.queued, 'ok');
    } catch (error) {
      notify(errorText(error), 'warn');
    }
  };
  return (
    <div className="stack" style={{ maxWidth: 720 }}>
      {status.data && !status.data.discord.webhookSet && <div className="warn mono">{ru.signals.discordNotSet}</div>}
      <Textarea mono rows={6} placeholder={ru.signals.discordPlaceholder} value={content} maxLength={2000} onChange={(e) => setContent(e.target.value)} />
      <div className="row">
        <span className="dim mono">{content.length}/2000</span>
        <span className="grow" />
        <Button variant="primary" disabled={!content.trim()} onClick={() => void queue()}>
          {ru.signals.queue}
        </Button>
      </div>
      <div className="dim mono">&gt; {ru.signals.discordNote}</div>
    </div>
  );
}

function SignalsScreen({ params }: ScreenProps) {
  const [tab, setTab] = useState<Tab>('inbox');
  const pending = useApp((s) => s.pending);
  const unread = useApp((s) => s.unread);

  if (useArrival(params) && params.tab && (TABS as string[]).includes(params.tab)) setTab(params.tab as Tab);

  // the tab's content comes in from the side its tab lies on (lib/swap.ts)
  const swapRef = useRef<HTMLDivElement>(null);
  useSwapIn(swapRef, tab, TABS);
  return (
    <div className="screen" ref={swapRef}>
      <ScreenHeader title={ru.signals.title} />
      <div className="screen__toolbar">
        <Tabs
          tabs={TABS.map((id) => ({
            id,
            label: ru.signals.tabs[id] ?? id,
            ...(id === 'inbox' ? { count: unread } : id === 'pending' ? { count: pending } : {}),
          }))}
          value={tab}
          onChange={setTab}
        />
      </div>
      <div key={tab} className="screen__body">
        {tab === 'inbox' && <Inbox />}
        {tab === 'log' && <SignalLog />}
        {tab === 'pending' && (
          <div className="stack" style={{ maxWidth: 820 }}>
            <div className="row">
              <span className="dim mono">&gt; {ru.pending.note}</span>
              <span className="grow" />
              <Button small onClick={() => void clearFinishedActions()}>
                {ru.pending.clearFinished}
              </Button>
            </div>
            <PendingList />
          </div>
        )}
        {tab === 'sources' && <Sources />}
        {tab === 'discord' && <Discord />}
      </div>
    </div>
  );
}

export default defineUi({ id: 'signals', title: ru.nav.signals, sigil: 'ring', Screen: SignalsScreen });
