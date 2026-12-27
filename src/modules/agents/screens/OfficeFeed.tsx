import { useEffect, useState } from 'react';
import { Button, Empty, Input, Panel } from '@renderer/components/ui';
import { cx } from '@renderer/lib/cx';
import { formatDateTime } from '@renderer/lib/format';
import { useQuery } from '@renderer/lib/use-query';
import { openTarget } from '@renderer/lib/navigate';
import { LlivelOrb } from '@renderer/components/LlivelOrb';
import { type AgentEvent, type AgentInfo } from '../contract';
import { VERDICT_TEXT } from '../run/goal-verdict';
import { useNow } from '@renderer/lib/use-now';
import { agents, STATUS_LABEL, keyFree, KIND_MARK, clock, SOURCE_RE, truncateText, run } from './office-parts';
import { tr } from '@renderer/i18n/language';
import { readableResult } from '@shared/text';

// What the office is doing: the live strip, engine meters, the Twitch column, the away card, pipelines, the report wall and the event feed.

function FeedRow({ e, showAgent }: { e: AgentEvent; showAgent?: boolean }) {
  return (
    <div className={cx('feed__row', `feed__row--${e.kind}`)}>
      <span className="feed__time mono">{clock(e.at)}</span>
      <span className="feed__mark">{KIND_MARK[e.kind] ?? '·'}</span>
      <span className="feed__text">
        {showAgent && <b>{e.agentName}</b>}
        {showAgent && ' '}
        {e.kind === 'handoff' && e.peerName ? <i>→ {e.peerName}: </i> : null}
        {e.text}
      </span>
    </div>
  );
}

export function EngineMeters() {
  const now = useNow(30_000);
  const engines = useQuery(() => agents.engines(), [], ['agents']);
  const list = (engines.data ?? []).filter((e) => e.enabled);
  if (list.length === 0) return null;
  return (
    <div className="meters">
      {list.map((e) => {
        const resting = e.cooldownUntil && new Date(e.cooldownUntil).getTime() > now;
        const used = e.reqCap ? e.dayReq / e.reqCap : e.tokenCap ? e.dayTokens / e.tokenCap : 0;
        const full = (e.reqCap && e.dayReq >= e.reqCap) || (e.tokenCap && e.dayTokens >= e.tokenCap);
        const keyless = !e.hasKey && !keyFree(e.baseUrl);
        return (
          <div key={e.slot} className={cx('meter', (resting || full || keyless) && 'meter--off')} title={`${e.model}\n${e.dayReq} запросов · ${e.dayTokens} токенов сегодня${e.lastError ? `\n${e.lastError.slice(0, 160)}` : ''}`}>
            <span className="meter__name">{e.name}</span>
            <span className="meter__bar">
              <span style={{ width: `${Math.min(100, Math.round(used * 100))}%` }} />
            </span>
            <span className="meter__state mono">{keyless ? 'нет ключа' : full ? 'лимит дня' : resting ? 'отдыхает' : 'готов'}</span>
          </div>
        );
      })}
    </div>
  );
}

/** Counts for a task's card, taken from its own events: steps (model answers), tools used, distinct sources touched. */
function taskFacts(taskId: number, feed: AgentEvent[]): { steps: number; tools: number; sources: number; last: string } {
  const mine = feed.filter((e) => e.taskId === taskId);
  const sources = new Set<string>();
  for (const e of mine) if (e.kind === 'tool') for (const m of e.text.matchAll(SOURCE_RE)) sources.add(m[0]);
  const last = mine.find((e) => e.kind !== 'handoff')?.text ?? 'начинает';
  return { steps: mine.filter((e) => e.kind === 'engine').length, tools: mine.filter((e) => e.kind === 'tool').length, sources: sources.size, last };
}

/** The «what I am doing now» card: one per running task, in the style of the inner layer: a frame, a progress line, three counters. */
export function LiveStrip({ list, feed, onPick }: { list: AgentInfo[]; feed: AgentEvent[]; onPick: (id: number) => void }) {
  const running = useQuery(() => agents.tasks({ status: 'running' }), [], ['agents']);
  const queued = useQuery(() => agents.tasks({ status: 'queued' }), [], ['agents']);
  const waiting = useQuery(() => agents.tasks({ status: 'waiting' }), [], ['agents']);
  const tasks = running.data ?? [];
  if (tasks.length === 0) {
    const q = queued.data ?? [];
    const w = (waiting.data ?? []).length;
    return (
      <div className="live live--idle mono">
        <LlivelOrb size={38} showLabel />
        <span>
          {q.length > 0
            ? `в очереди ${q.length}: ${q.slice(0, 3).map((t) => `${tr(t.agentName)} · ${truncateText(tr(t.title), 40)}`).join(' / ')}${q.length > 3 ? ' …' : ''} — запустятся в течение минуты`
            : 'сейчас никто не работает, очередь пуста'}
          {w > 0 ? ` · ждут тебя: ${w}` : ''}
        </span>
      </div>
    );
  }
  return (
    <div className="live">
      <LlivelOrb size={38} showLabel />
      {tasks.map((t) => {
        const f = taskFacts(t.id, feed);
        const agent = list.find((a) => a.id === t.agentId);
        return (
          <button key={t.id} type="button" className="workcard" onClick={() => agent && onPick(agent.id)}>
            <span className="workcard__head mono">
              <span className="live__dot" /> {t.agentName} // {truncateText(tr(t.title), 44)}
            </span>
            <span className="workcard__now">{truncateText(tr(f.last), 120)}</span>
            <span className="workcard__bar">
              <span style={{ width: `${Math.min(100, Math.max(6, Math.round((f.steps / 5) * 100)))}%` }} />
            </span>
            <span className="workcard__stats mono">
              шагов {f.steps} · инструментов {f.tools} · источников {f.sources}
            </span>
          </button>
        );
      })}
    </div>
  );
}

/** «While you were away»: one card with what the office did since the last look. */
/**
 * The Twitch clip workers in their own column, left of the office map and in Twitch purple, so they never mix with
 * the office's own agents. They run outside REVERSE (D:\twitch-clips); this only shows them.
 */
export function TwitchColumn() {
  const q = useQuery(() => agents.twitch(), [], ['agents']);
  const { reload } = q;
  useEffect(() => {
    const id = window.setInterval(reload, 20_000);
    return () => window.clearInterval(id);
  }, [reload]);
  const t = q.data;
  if (!t) return null;
  return (
    <aside className="twitchcol" aria-label="Twitch: агенты клипов">
      <div className="twitchcol__head">
        <span className="twitchcol__mark" aria-hidden />
        <b>TWITCH · клипы</b>
        <span className={cx('twitchcol__state', t.running && 'is-on')}>{t.running ? 'работает' : 'ждёт'}</span>
      </div>
      <p className="twitchcol__sub mono">twitch.tv/{t.channel}</p>
      {t.workers.map((w) => (
        <div key={w.name} className="twitchcol__card">
          <div className="twitchcol__name">{w.name}</div>
          <div className="twitchcol__role">{w.role}</div>
          <div className="twitchcol__last">{truncateText(tr(w.last), 140)}</div>
          {w.lastAt && <div className="twitchcol__at mono">{w.lastAt}</div>}
        </div>
      ))}
      <dl className="twitchcol__nums">
        <dt>стримов</dt><dd>{t.streamsScanned}</dd>
        <dt>убийств в запасе</dt><dd>{t.killsFree}</dd>
        <dt>использовано</dt><dd>{t.killsUsed}</dd>
        <dt>эдитов</dt><dd>{t.edits.made}</dd>
        <dt>новых / выложено / пропущено</dt><dd>{t.edits.fresh} / {t.edits.posted} / {t.edits.skipped}</dd>
        <dt>чатов в боте</dt><dd>{t.chats}</dd>
      </dl>
    </aside>
  );
}

export function AwayCard() {
  const away = useQuery(() => agents.away(), [], ['agents']);
  const [open, setOpen] = useState(false);
  const a = away.data;
  if (!a) return null;
  // the office first, then the rest of REVERSE (away.ts): every number is a count of real rows
  const office = [a.done ? `офис: готово ${a.done}` : '', a.waiting ? `ждёт «да» ${a.waiting}` : '', a.failed ? `сбоев ${a.failed}` : '', a.resumed ? `продолжено после закрытия ${a.resumed}` : ''].filter(Boolean);
  const parts = [...office, ...a.sections.map((s) => s.title)];
  return (
    <div className="awaycard">
      <div className="awaycard__row">
        <span className="awaycard__head mono">пока тебя не было · с {formatDateTime(a.since)}</span>
        <span className="awaycard__line">{parts.join(' · ')}</span>
        <span className="grow" />
        <Button small variant="ghost" onClick={() => setOpen((v) => !v)}>
          {open ? 'свернуть' : 'подробнее'}
        </Button>
        <Button small variant="ghost" onClick={() => void run(() => agents.awaySeen())}>
          понятно
        </Button>
      </div>
      {open && (
        <div className="awaycard__more">
          {a.sections.map((s) => (
            <div key={s.key} className="awaycard__sec">
              <button type="button" className="awaycard__title" disabled={!s.target} onClick={() => s.target && openTarget(s.target)}>
                {s.title}
              </button>
              {s.lines.length > 0 && (
                <ul className="awaycard__list">
                  {s.lines.map((l, i) => (
                    <li key={i}>{l}</li>
                  ))}
                </ul>
              )}
            </div>
          ))}
          {a.top.length > 0 && (
            <div className="awaycard__sec">
              <span className="awaycard__title">офис</span>
              <ul className="awaycard__list">
                {a.top.slice(0, 6).map((t, i) => (
                  <li key={i}>
                    <b>{t.agent}</b> {truncateText(tr(t.title), 80)} <span className="mono dim">{STATUS_LABEL[t.status]}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** Conveyors: each stage is a real task; the chip shows what that task is doing. Nothing here moves on its own. */
export function PipelinesTab() {
  const pipes = useQuery(() => agents.pipelines(), [], ['agents']);
  const [input, setInput] = useState<Record<string, string>>({});
  const list = pipes.data ?? [];
  if (list.length === 0) return <Empty>конвейеров нет</Empty>;
  const mark = (status: string): string => (status === 'done' ? '✓' : status === 'running' ? '●' : status === 'waiting' ? '⏸' : status === 'failed' ? '✕' : status === 'queued' ? '…' : '○');
  return (
    <div className="pipes">
      {list.map((p) => (
        <section key={p.slug} className={cx('pipe', p.runStatus && `pipe--${p.runStatus}`)}>
          <header className="pipe__head">
            <h3>{p.name}</h3>
            <span className="mono dim">{p.runStatus ? `запуск #${p.runId}: ${p.runStatus === 'running' ? 'идёт' : p.runStatus === 'done' ? (p.verdict ? VERDICT_TEXT[p.verdict] : 'завершён') : 'сбой'}` : 'ещё не запускался'}</span>
          </header>
          <p className="dim" style={{ margin: 0 }}>{p.about}</p>
          <div className="pipe__line">
            {p.stages.map((st, i) => (
              <span key={i} className="pipe__stagewrap">
                <span className={cx('pipe__stage', `pipe__stage--${st.status}`)} title={st.title}>
                  <b>{mark(st.status)}</b> {st.agentName}
                  <small>{truncateText(tr(st.title), 34)}</small>
                </span>
                {i < p.stages.length - 1 && <span className="pipe__arrow">→</span>}
              </span>
            ))}
          </div>
          <div className="pipe__run">
            <Input value={input[p.slug] ?? ''} placeholder="вход (необязательно)" onChange={(e) => setInput((v) => ({ ...v, [p.slug]: e.target.value }))} />
            <Button small variant="primary" disabled={p.runStatus === 'running'} onClick={() => void run(() => agents.pipelineStart({ slug: p.slug, input: input[p.slug] ?? '' }), '> конвейер запущен')}>
              {p.runStatus === 'running' ? 'идёт' : 'запустить'}
            </Button>
          </div>
        </section>
      ))}
    </div>
  );
}

/** The report wall: the latest finished work laid out in blocks, each with its own count of sources. */
export function ReportWall({ onOpenAgent }: { onOpenAgent: (id: number) => void }) {
  const tasks = useQuery(() => agents.tasks({}), [], ['agents']);
  const [open, setOpen] = useState<number | null>(null);
  const blocks = (tasks.data ?? []).filter((t) => (t.status === 'done' || t.status === 'waiting') && readableResult(t.result).length >= 80).slice(0, 18);
  if (blocks.length === 0) return <Empty>витрина пуста: здесь появятся готовые отчёты</Empty>;
  return (
    <div className="wall">
      {blocks.map((t) => {
        const urls = new Set([...t.result.matchAll(SOURCE_RE)].map((m) => m[0]));
        const plain = t.result
          .replace(/```json[\s\S]*?(?:```|$)/g, '')
          .split(/\r?\n/)
          .map((l) => l.replace(/^\s*(#{1,6}|[-*>]|\d+[.)])\s+/, '').replace(/[*_`|]+/g, '').trim())
          .filter((l) => l && !/^-{3,}$/.test(l))
          .join(' · ');
        const expanded = open === t.id;
        return (
          <article key={t.id} className={cx('block', t.status === 'waiting' && 'block--wait', expanded && 'block--open')}>
            <header className="block__head mono">
              <span>{t.agentName}</span>
              <span>{STATUS_LABEL[t.status]}</span>
            </header>
            <h3 className="block__title">{t.title}</h3>
            {expanded ? <pre className="block__full">{t.result}</pre> : <p className="block__text">{truncateText(tr(plain), 260)}</p>}
            <footer className="block__foot mono">
              <span>{t.result.split('\n').length} строк · источников {urls.size}</span>
              <span className="block__actions">
                <Button small variant="ghost" onClick={() => setOpen(expanded ? null : t.id)}>
                  {expanded ? 'свернуть' : 'раскрыть'}
                </Button>
                <Button small variant="ghost" onClick={() => onOpenAgent(t.agentId)}>
                  агент
                </Button>
              </span>
            </footer>
          </article>
        );
      })}
    </div>
  );
}

export function AgentLive({ agentId }: { agentId: number }) {
  const feed = useQuery(() => agents.feed({ agentId, limit: 40 }), [agentId], ['agents']);
  const items = feed.data ?? [];
  return (
    <Panel title={`Что делает · ${items.length}`}>
      {items.length === 0 ? <Empty>пока тихо</Empty> : <div className="feed feed--panel">{items.slice(0, 25).map((e) => <FeedRow key={e.id} e={e} />)}</div>}
    </Panel>
  );
}

function DecisionLog() {
  const log = useQuery(() => agents.decisions({ limit: 40 }), [], ['agents']);
  const rows = log.data ?? [];
  if (rows.length === 0) return null;
  const MARK = { fire: '▶', skip: '✕', defer: '…' } as const;
  return (
    <Panel title="Журнал решений офиса">
      <div className="feed">
        {rows.map((d) => (
          <div key={d.id} className={cx('feed__row', `feed__row--${d.kind === 'fire' ? 'start' : 'wait'}`)}>
            <span className="feed__time mono">{clock(d.at)}</span>
            <span className="feed__mark">{MARK[d.kind]}</span>
            <span className="feed__text">
              {d.agent && <b>{d.agent} </b>}
              {d.reason}
            </span>
          </div>
        ))}
      </div>
    </Panel>
  );
}

export function FeedTab({ list }: { list: AgentInfo[] }) {
  const [who, setWho] = useState<number | null>(null);
  const feed = useQuery(() => agents.feed(who === null ? { limit: 200 } : { agentId: who, limit: 200 }), [who], ['agents']);
  return (
    <div className="feedtab">
      <DecisionLog />
      <div className="tagrow" style={{ marginBottom: 8 }}>
        <Button small variant={who === null ? 'primary' : 'ghost'} onClick={() => setWho(null)}>все</Button>
        {list.map((a) => (
          <Button key={a.id} small variant={who === a.id ? 'primary' : 'ghost'} onClick={() => setWho(a.id)}>{a.name}</Button>
        ))}
      </div>
      <div className="feed">{(feed.data ?? []).map((e) => <FeedRow key={e.id} e={e} showAgent />)}</div>
      {(feed.data ?? []).length === 0 && <Empty>лента пуста: поставь задачу и нажми «запустить»</Empty>}
    </div>
  );
}
