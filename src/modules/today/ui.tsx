import { shellContract } from '@shared/contracts/core';
import { Badge, Button, Empty, Panel, ScreenHeader } from '@renderer/components/ui';
import { ru } from '@renderer/i18n/ru';
import { api } from '@renderer/lib/api';
import { errorText } from '@renderer/lib/errors';
import { formatDay, relativeDay } from '@renderer/lib/format';
import { tr } from '@renderer/i18n/language';
import { toDayKey } from '@shared/dates';
import { useQuery } from '@renderer/lib/use-query';
import { defineUi } from '@renderer/module-types';
import { useNav } from '@renderer/store/nav';
import { notify } from '@renderer/store/ui';
import { leadsContract } from '@modules/leads/contract';
import { todayContract } from './contract';
import { tasksContract } from '@modules/tasks/contract';
import { useState } from 'react';

const today = api(todayContract);
const shell = api(shellContract);
const leads = api(leadsContract);
const tasks = api(tasksContract);

/** Tasks live here now: the separate screen left the menu; one line adds «позвонить завтра 14:00 !1 #проект». */
function TaskAdd({ onAdded }: { onAdded: () => void }) {
  const [text, setText] = useState('');
  const add = () => {
    const t = text.trim();
    if (!t) return;
    void tasks
      .quickAdd({ text: t })
      .then(() => {
        setText('');
        onAdded();
      })
      .catch((e: unknown) => notify(errorText(e), 'warn'));
  };
  return (
    <input
      className="today__taskadd mono"
      value={text}
      placeholder="> новая задача: позвонить завтра 14:00 !1 #проект"
      onChange={(e) => setText(e.target.value)}
      onKeyDown={(e) => e.key === 'Enter' && add()}
    />
  );
}
const go = (screen: string, params: Record<string, unknown> = {}) => useNav.getState().go(screen, params as never);

function Row({ children, onClick, hint }: { children: React.ReactNode; onClick: () => void; hint?: React.ReactNode }) {
  return (
    <div className="row row--wrap" style={{ justifyContent: 'space-between', padding: '7px 0', borderBottom: '1px solid var(--hair-color, #222)', cursor: 'pointer' }} onClick={onClick}>
      <span>{children}</span>
      {hint && <span className="mono dim">{hint}</span>}
    </div>
  );
}

function TodayScreen() {
  const z = ru.today;
  const q = useQuery(() => today.get(), [], ['leads', 'bids', 'gigs', 'tasks', 'actions', 'agents', 'altar', 'settings']);
  const d = q.data;
  const email = d?.meters.find((m) => m.channel === 'email');

  return (
    <div className="screen">
      <ScreenHeader
        title={z.title}
        meta={d ? z.meta(d.screening.strong, d.silentBids.length, d.replies.length) : undefined}
        actions={
          <>
            <Button onClick={() => go('bids', { action: 'create' })}>+ {ru.bids.add}</Button>
            <Button variant="primary" onClick={() => go('leads', { action: 'next' })}>
              {ru.leads.next}
            </Button>
          </>
        }
      />
      <div className="screen__body">
        {!d ? (
          <Empty>{ru.common.loading}</Empty>
        ) : (
          <div className="grid-2" style={{ alignItems: 'start' }}>
            {d.altar.total > 0 && (
              <div style={{ gridColumn: '1 / -1' }}>
                <Panel title={z.altar(d.altar.total)} actions={<Button small variant="primary" onClick={() => go('altar')}>{z.decide}</Button>}>
                  {d.altar.top.map((e) => (
                    <Row key={e.key} onClick={() => go('altar')} hint={relativeDay(toDayKey(new Date(e.createdAt)))}>
                      {tr(e.title)}
                    </Row>
                  ))}
                </Panel>
              </div>
            )}

            {d.orders.total > 0 && (
              <div style={{ gridColumn: '1 / -1' }}>
                <Panel title={z.orders(d.orders.total)} actions={<Button small variant="primary" onClick={() => go('gigs', { tab: 'judged' })}>{z.decide}</Button>}>
                  {d.orders.top.map((o) => (
                    <Row key={o.id} onClick={() => go('gigs', { tab: 'judged' })} hint={o.price === null ? relativeDay(toDayKey(new Date(o.judgedAt))) : `${o.price} zł`}>
                      {o.title}
                    </Row>
                  ))}
                </Panel>
              </div>
            )}

            <Panel title={z.outreach} actions={<Button small onClick={() => go('leads', { tab: 'next' })}>{z.open}</Button>}>
              <div className="row row--wrap" style={{ gap: 10, marginBottom: 8 }}>
                {d.meters.map((m) => (
                  <Badge key={m.channel} tone={m.sent >= m.limit ? 'warn' : 'default'}>
                    {ru.enums.leadChannel[m.channel]} {m.sent}/{m.limit}
                  </Badge>
                ))}
              </div>
              <div className="dim mono">{z.canStill(d.contactable, d.queued)}</div>
              {d.mailRestsTill && <div className="mono">{z.mailRests(formatDay(toDayKey(new Date(d.mailRestsTill))))}</div>}
              {email && email.sent >= email.limit && <div className="warn mono">{z.emailFull}</div>}
            </Panel>

            <Panel title={z.strong(d.screening.strong)} actions={<Button small onClick={() => go('leads', { tab: 'next' })}>{z.open}</Button>}>
              {d.screening.top.length === 0 ? (
                <Empty>{z.noStrong}</Empty>
              ) : (
                d.screening.top.map((l) => (
                  <Row key={l.id} onClick={() => go('leads', { id: l.id })} hint={l.checkAlive ? z.checkAlive : `${l.score}`}>
                    {l.name} <span className="dim">· {l.city}</span>
                  </Row>
                ))
              )}
              <div className="dim mono" style={{ marginTop: 8 }}>
                {z.screening(d.screening.pending, d.screening.nosite, d.screening.checkAlive)}
              </div>
            </Panel>

            {d.followUpsOn && (
              <Panel title={z.followUps(d.followUps.length)}>
                {d.followUps.length === 0 ? (
                  <Empty>{z.noFollowUps}</Empty>
                ) : (
                  d.followUps.map((f) => (
                    <Row key={f.id} onClick={() => go('leads', { id: f.id })} hint={f.overdueDays > 0 ? z.overdue(f.overdueDays) : z.today}>
                      {f.name} <span className="dim">· {ru.enums.leadChannel[f.channel]}</span>
                    </Row>
                  ))
                )}
              </Panel>
            )}

            <Panel title={z.replies(d.replies.length)}>
              {d.replies.length === 0 ? (
                <Empty>{z.noReplies}</Empty>
              ) : (
                d.replies.map((r) => (
                  <Row key={r.id} onClick={() => go('leads', { id: r.id })} hint={r.lastContactOn ? relativeDay(r.lastContactOn) : undefined}>
                    {r.name} <span className="dim">· {ru.enums.leadStatus[r.status]}</span>
                  </Row>
                ))
              )}
            </Panel>

            {d.secondChannel.length > 0 && (
              <Panel title={z.second(d.secondChannel.length)}>
                <div className="dim" style={{ marginBottom: 8 }}>{z.secondHint}</div>
                {d.secondChannel.map((l) => {
                  const meter = d.meters.find((m) => m.channel === l.channel);
                  const left = meter ? Math.max(0, meter.limit - meter.sent) : 0;
                  return (
                    <div key={l.id} style={{ padding: '8px 0', borderBottom: '1px solid var(--hair-color, #222)' }}>
                      <div className="row row--wrap" style={{ justifyContent: 'space-between' }}>
                        <span style={{ cursor: 'pointer' }} onClick={() => go('leads', { id: l.id })}>
                          {l.name} <span className="dim">· {ru.enums.leadChannel[l.channel]}</span>
                        </span>
                        <span className="mono dim">{z.secondLeft(left)}</span>
                      </div>
                      <pre className="mono dim" style={{ whiteSpace: 'pre-wrap', margin: '6px 0', fontSize: 12 }}>{l.text}</pre>
                      <div className="row" style={{ gap: 8 }}>
                        {/* an e-mail second channel has no page to open: the address is in the lead */}
                        {l.channel !== 'email' && <Button small onClick={() => void shell.openExternal({ url: l.contact }).catch((e: unknown) => notify(errorText(e), 'warn'))}>{z.secondOpen}</Button>}
                        <Button small onClick={() => void shell.copyText({ text: l.text }).catch((e: unknown) => notify(errorText(e), 'warn'))}>{z.secondCopy}</Button>
                        <Button small variant="primary" disabled={left === 0} onClick={() => void leads.secondSent({ id: l.id }).then(() => q.reload()).catch((e: unknown) => notify(errorText(e), 'warn'))}>{z.secondSent}</Button>
                      </div>
                    </div>
                  );
                })}
              </Panel>
            )}

            <Panel title={z.bids(d.silentBids.length)} actions={<Button small onClick={() => go('bids')}>{z.open}</Button>}>
              {d.silentBids.length === 0 ? (
                <Empty>{z.noBids}</Empty>
              ) : (
                d.silentBids.map((b) => (
                  <Row key={b.id} onClick={() => go('bids', { id: b.id })} hint={z.waitingDays(b.waitingDays)}>
                    {b.title} <span className="dim mono">· {Math.round(b.price)} {b.currency}</span>
                  </Row>
                ))
              )}
            </Panel>

            <Panel title={z.gigs(d.gigs.fresh)} actions={<Button small onClick={() => go('gigs')}>{z.open}</Button>}>
              {d.gigs.top.length === 0 ? (
                <Empty>{z.noGigs}</Empty>
              ) : (
                d.gigs.top.map((g) => (
                  <Row key={g.id} onClick={() => void shell.openExternal({ url: g.url }).catch((e: unknown) => notify(errorText(e), 'warn'))} hint={g.budget || undefined}>
                    {g.title}
                  </Row>
                ))
              )}
            </Panel>

            <Panel title={z.tasks(d.tasks.length)} actions={<Button small onClick={() => go('tasks')}>{z.open}</Button>}>
              <TaskAdd onAdded={q.reload} />
              {d.tasks.length === 0 ? (
                <Empty>{z.noTasks}</Empty>
              ) : (
                d.tasks.map((t) => (
                  <Row key={t.id} onClick={() => go('tasks', { id: t.id })} hint={t.dueOn ? relativeDay(t.dueOn) : undefined}>
                    {t.title}
                  </Row>
                ))
              )}
              {d.pending > 0 && <div className="warn mono" style={{ marginTop: 10 }}>{z.pending(d.pending)}</div>}
            </Panel>
          </div>
        )}
      </div>
    </div>
  );
}

export default defineUi({ id: 'today', title: ru.nav.today, sigil: 'spade', Screen: TodayScreen });
