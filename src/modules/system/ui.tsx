import { useEffect, useRef, useState, type ReactNode } from 'react';
import { PendingList } from '@renderer/components/PendingList';
import { Badge, Button, Chip, ConfirmButton, Empty, Field, Modal, Panel, ScreenHeader, Tabs, Textarea } from '@renderer/components/ui';
import { ru } from '@renderer/i18n/ru';
import { api } from '@renderer/lib/api';
import { cx } from '@renderer/lib/cx';
import { errorText } from '@renderer/lib/errors';
import { formatDateTime } from '@renderer/lib/format';
import { openCitation } from '@renderer/lib/navigate';
import { useQuery } from '@renderer/lib/use-query';
import { useSwapIn } from '@renderer/lib/swap';
import { defineUi, type ScreenProps } from '@renderer/module-types';
import { useNav } from '@renderer/store/nav';
import { notify } from '@renderer/store/ui';
import { systemContract, type ChatEntry } from './contract';
import { useArrival } from '@renderer/lib/use-changed';

const system = api(systemContract);
const CITE = /\[(lead|task|project|note|post|signal|template|action|client):(\d+)\]/g;

const newConversationId = (): string => {
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  return `c-${Date.now().toString(36)}-${[...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
};

/** Answer text with [type:id] citations turned into links to the records. */
function AnswerText({ text }: { text: string }) {
  const parts: ReactNode[] = [];
  let last = 0;
  for (const m of text.matchAll(CITE)) {
    parts.push(text.slice(last, m.index));
    const type = m[1]!;
    const id = Number(m[2]);
    parts.push(
      <button key={`${m.index}`} type="button" className="cite" title={`${ru.records[type] ?? type} #${id}`} onClick={() => openCitation(type, id)}>
        {m[0]}
      </button>,
    );
    last = (m.index ?? 0) + m[0].length;
  }
  parts.push(text.slice(last));
  return <div className="msg-system__text">{parts}</div>;
}

function Answer({ entry, onWrong }: { entry: ChatEntry; onWrong: (entry: ChatEntry) => void }) {
  const [showTrace, setShowTrace] = useState(false);
  const meta = entry.meta;
  return (
    <div className="msg-system">
      <AnswerText text={entry.content} />
      <div className="msg-system__meta">
        <span>{formatDateTime(entry.createdAt)}</span>
        {meta && <span>· {ru.system.providerLine(meta.provider, meta.model)}</span>}
        {meta && meta.trace.length > 0 && (
          <Button small variant="ghost" onClick={() => setShowTrace((v) => !v)}>
            {ru.system.trace(meta.trace.length)} {showTrace ? '▴' : '▾'}
          </Button>
        )}
        {entry.wrong ? (
          <Badge tone="warn">{ru.system.markedWrong}</Badge>
        ) : (
          <Button small variant="ghost" onClick={() => onWrong(entry)}>
            {ru.system.wrong}
          </Button>
        )}
      </div>
      {showTrace && meta && (
        <div className="trace">
          {meta.trace.map((t, i) => (
            <div key={i} className={cx(!t.ok && 'warn')}>
              &gt; {t.tool} {JSON.stringify(t.args)} → {t.ok ? `ok · ${t.chars}` : t.error}
              {t.truncated ? ` · ${ru.system.truncated}` : ''}
              {t.records.length > 0 ? ` · ${t.records.slice(0, 6).join(' ')}` : ''}
            </div>
          ))}
        </div>
      )}
      {meta && meta.unverified.length > 0 && <div className="warn mono">{ru.system.unverified(meta.unverified.map((c) => `[${c}]`).join(' '))}</div>}
      {meta && meta.proposals.length > 0 && (
        <div className="stack stack--tight">
          <span className="caps dim">{ru.system.proposals}</span>
          <PendingList statuses={['pending', 'failed', 'done', 'rejected', 'executing']} ids={meta.proposals} emptyText={ru.pending.empty} />
        </div>
      )}
    </div>
  );
}

function Chat({ conversation, onConversation }: { conversation: string; onConversation: (id: string) => void }) {
  const history = useQuery(() => system.history({ conversation }), [conversation], ['system']);
  const provider = useQuery(() => system.provider(), [], ['settings']);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [wrong, setWrong] = useState<ChatEntry | null>(null);
  const [comment, setComment] = useState('');
  const [rule, setRule] = useState('');
  const logRef = useRef<HTMLDivElement>(null);
  const entries = history.data ?? [];

  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight });
  }, [entries.length, busy]);

  const ask = async (question: string) => {
    if (!question.trim() || busy) return;
    setBusy(true);
    setText('');
    try {
      await system.ask({ conversation, text: question.trim() });
      onConversation(conversation);
    } catch (error) {
      notify(errorText(error), 'warn');
      setText(question);
    } finally {
      setBusy(false);
    }
  };

  const saveWrong = async () => {
    if (!wrong) return;
    try {
      await system.markWrong({ messageId: wrong.id, comment, rule });
      notify(rule ? ru.activity['assistant.rule']?.({}) ?? ru.common.saved : ru.common.saved, 'ok');
      setWrong(null);
      setComment('');
      setRule('');
    } catch (error) {
      notify(errorText(error), 'warn');
    }
  };

  return (
    <div className="chat__main">
      <div className="screen__toolbar">
        {provider.data && (
          <span className={cx('mono', provider.data.ready ? 'dim' : 'warn')}>
            {provider.data.ready ? `> ${ru.system.providerLine(provider.data.name, provider.data.model)}` : ru.system.providerProblem(provider.data.problem ?? '')}
          </span>
        )}
      </div>
      <div className="chat__log" ref={logRef}>
        {entries.length === 0 && !busy && (
          <div className="stack">
            <Empty>{ru.system.emptyChat}</Empty>
            <div className="chips">
              {ru.system.examples.map((q) => (
                <Chip key={q} onClick={() => void ask(q)}>
                  {q}
                </Chip>
              ))}
            </div>
          </div>
        )}
        {entries.map((entry) =>
          entry.role === 'user' ? (
            <div key={entry.id} className="msg-user">
              {entry.content}
            </div>
          ) : (
            <Answer key={entry.id} entry={entry} onWrong={setWrong} />
          ),
        )}
        {busy && <div className="logline">{ru.system.thinking}</div>}
      </div>
      <div className="chat__input">
        <Textarea
          rows={2}
          value={text}
          placeholder={ru.system.placeholder}
          disabled={busy}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              void ask(text);
            }
          }}
        />
        <Button variant="primary" busy={busy} disabled={!text.trim()} onClick={() => void ask(text)}>
          {ru.system.send}
        </Button>
      </div>
      <Modal
        open={wrong !== null}
        title={ru.system.wrongTitle}
        onClose={() => setWrong(null)}
        footer={
          <Button variant="primary" style={{ marginLeft: 'auto' }} onClick={() => void saveWrong()}>
            {ru.system.wrongSave}
          </Button>
        }
      >
        {wrong && <pre className="code-block">{wrong.content}</pre>}
        <Field label={ru.system.wrongComment}>
          <Textarea rows={3} value={comment} onChange={(e) => setComment(e.target.value)} />
        </Field>
        <Field label={ru.system.wrongRule} hint={ru.system.wrongRuleHint}>
          <Textarea rows={2} mono value={rule} onChange={(e) => setRule(e.target.value)} />
        </Field>
      </Modal>
    </div>
  );
}

function ErrorLog() {
  const log = useQuery(() => system.errorLog(), [], ['system']);
  if (log.data && log.data.length === 0) return <Empty>{ru.system.errorsEmpty}</Empty>;
  return (
    <div className="stack" style={{ maxWidth: 860 }}>
      <div className="dim mono">{ru.system.evalHint}</div>
      {(log.data ?? []).map((e) => (
        <Panel
          key={e.id}
          title={`E${e.id} · ${formatDateTime(e.createdAt)}`}
          actions={<ConfirmButton onConfirm={() => void system.removeErrorEntry({ id: e.id }).catch((err: unknown) => notify(errorText(err), 'warn'))}>{ru.common.delete}</ConfirmButton>}
        >
          <div className="kv">
            <span>{ru.system.question}</span>
            <span>{e.question}</span>
            <span>{ru.system.answer}</span>
            <span style={{ whiteSpace: 'pre-wrap' }}>{e.answer}</span>
            {e.comment && (
              <>
                <span>{ru.system.comment}</span>
                <span>{e.comment}</span>
              </>
            )}
            {e.rule && (
              <>
                <span>{ru.system.rule}</span>
                <span>
                  {e.rule} {e.ruleApplied && <Badge tone="ok">{ru.system.ruleApplied}</Badge>}
                </span>
              </>
            )}
          </div>
        </Panel>
      ))}
    </div>
  );
}

function Tools() {
  const tools = useQuery(() => system.tools(), [], []);
  return (
    <div className="stack" style={{ maxWidth: 860 }}>
      <div className="dim mono">&gt; {ru.system.toolsIntro}</div>
      {(tools.data ?? []).map((t) => (
        <div key={t.name} className="action-card">
          <div className="row">
            <span className="mono">{t.name}</span>
            <Badge>{t.recordType}</Badge>
          </div>
          <div className="dim">{t.description}</div>
        </div>
      ))}
    </div>
  );
}

function SystemScreen({ params }: ScreenProps) {
  const [tab, setTab] = useState<'chat' | 'errors' | 'tools'>('chat');
  const conversations = useQuery(() => system.conversations(), [], ['system']);
  const [conversation, setConversation] = useState<string>(() => newConversationId());

  if (useArrival(params) && (params.tab === 'errors' || params.tab === 'tools' || params.tab === 'chat')) setTab(params.tab);

  // the tab's content comes in from the side its tab lies on (lib/swap.ts)
  const swapRef = useRef<HTMLDivElement>(null);
  useSwapIn(swapRef, tab, ['chat', 'errors', 'tools']);
  return (
    <div className="screen" ref={swapRef}>
      <ScreenHeader
        title={ru.system.title}
        actions={
          <Button
            onClick={() => {
              setConversation(newConversationId());
              setTab('chat');
            }}
          >
            + {ru.system.newChat}
          </Button>
        }
      />
      <div className="screen__toolbar">
        <Tabs
          tabs={(['chat', 'errors', 'tools'] as const).map((id) => ({ id, label: ru.system.tabs[id] ?? id }))}
          value={tab}
          onChange={setTab}
        />
      </div>
      <div key={tab} className={cx('screen__body', tab === 'chat' && 'screen__body--flush')}>
        {tab === 'chat' && (
          <div className="chat">
            <div className="chat__side">
              <div className="pane-group">{ru.system.conversations}</div>
              <ul className="list">
                {(conversations.data ?? []).map((c) => (
                  <li key={c.id} className={cx('listitem', c.id === conversation && 'listitem--active')} onClick={() => setConversation(c.id)}>
                    <span className="truncate">{c.title || c.id}</span>
                    <span className="row dim mono" style={{ fontSize: 'var(--font-size-sm)' }}>
                      {formatDateTime(c.updatedAt)} · {c.messages}
                      <span className="grow" />
                      {c.id === conversation && (
                        <Button
                          small
                          variant="ghost"
                          title={ru.system.deleteChat}
                          onClick={(e) => {
                            e.stopPropagation();
                            void system.deleteConversation({ conversation: c.id }).then(() => setConversation(newConversationId()));
                          }}
                        >
                          ✕
                        </Button>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
            <Chat conversation={conversation} onConversation={() => conversations.reload()} />
          </div>
        )}
        {tab === 'errors' && <ErrorLog />}
        {tab === 'tools' && <Tools />}
      </div>
    </div>
  );
}

export default defineUi({
  id: 'system',
  title: ru.nav.system,
  sigil: 'spade',
  Screen: SystemScreen,
  commands: () => [{ id: 'system:ask', title: ru.palette.askSystem, keywords: 'assistant ассистент вопрос', run: () => useNav.getState().go('system', { tab: 'chat' }) }],
});
