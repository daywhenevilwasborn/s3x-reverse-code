import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Badge, Button, Empty, Field, Input, Modal, Panel, ScreenHeader, Tabs, Textarea, Toggle } from '@renderer/components/ui';
import { ru } from '@renderer/i18n/ru';
import { api } from '@renderer/lib/api';
import { cx } from '@renderer/lib/cx';
import { errorText } from '@renderer/lib/errors';
import { formatDateTime } from '@renderer/lib/format';
import { useQuery } from '@renderer/lib/use-query';
import { defineUi } from '@renderer/module-types';
import { notify } from '@renderer/store/ui';
import { useNav } from '@renderer/store/nav';
import { openTarget } from '@renderer/lib/navigate';
import { useSwapIn } from '@renderer/lib/swap';
import type { ScreenProps } from '@renderer/module-types';
import { LlivelOrb } from '@renderer/components/LlivelOrb';
import { LlivelScreen } from './LlivelScreen';
import { Cathedral } from './cathedral/Cathedral';
import './agents.css';
import { ARCHETYPE_TEXT, archetypeOf, LAYERS, levelOf, XP_EVENTS } from './levels';
import { agentsContract, TASK_STATUSES, type MailboxInfo, type OutboxItem, type AgentEngine, type AgentEvent, type AgentInfo, type AgentTask, type AgentTaskStatus, type Department } from './contract';
import { QualityTab } from './QualityTab';
import { TaskTrace } from './TaskTrace';
import { DEPARTMENT_INFO } from './roster';

const agents = api(agentsContract);

const STATUS_LABEL: Record<AgentTaskStatus, string> = {
  queued: 'в очереди',
  running: 'в работе',
  waiting: 'ждёт «да»',
  done: 'готово',
  failed: 'сбой',
};

const SCOPE_LABEL = { brand: 'мир бренда', client: 'клиентские работы', shared: 'нейтрально' } as const;

/** The loop, in order. «core» sits in the middle, «guard» runs along the bottom like a perimeter. */
const LOOP: Department[] = ['research', 'content', 'creative', 'build', 'clients', 'analytics'];
const W = 1200;
const H = 900;
const CX = W / 2;
const CY = 372;
const ROOM_W = 330;
const ROOM_H = 176;
const STEP = 80;

const roomCenter = (dep: Department): { x: number; y: number; w: number; h: number } => {
  if (dep === 'core') return { x: CX, y: CY, w: 372, h: 190 };
  // the perimeter along the bottom: mailing USA on the left, guard in the middle, mailing Poland on the right
  if (dep === 'guard') return { x: CX, y: H - 95, w: 400, h: 170 };
  if (dep === 'mail-us') return { x: 165, y: H - 95, w: 310, h: 170 };
  if (dep === 'mail-pl') return { x: W - 165, y: H - 95, w: 310, h: 170 };
  // the US front office: its own room in the top left corner, above the loop
  if (dep === 'frontoffice') return { x: 165, y: 82, w: 310, h: 150 };
  // Pulse, the memecoin market (28.11): the top right corner, across from the front office
  if (dep === 'pulse') return { x: W - 165, y: 82, w: 310, h: 150 };
  const i = LOOP.indexOf(dep);
  const angle = ((-150 + i * 60) * Math.PI) / 180;
  return { x: CX + Math.cos(angle) * 430, y: CY + Math.sin(angle) * 240, w: ROOM_W, h: ROOM_H };
};

/** Absolute position of every agent on the map, so links can be drawn between rooms. */
function layout(list: AgentInfo[]): Map<string, { x: number; y: number }> {
  const out = new Map<string, { x: number; y: number }>();
  const deps = [...LOOP, 'core', 'guard', 'mail-us', 'mail-pl', 'frontoffice', 'pulse'] as Department[];
  for (const dep of deps) {
    const room = roomCenter(dep);
    const members = list.filter((a) => a.department === dep);
    const perRow = dep === 'core' ? 4 : 4;
    members.forEach((a, i) => {
      const row = Math.floor(i / perRow);
      const col = i % perRow;
      const inRow = Math.min(perRow, members.length - row * perRow);
      out.set(a.slug, { x: room.x + (col - (inRow - 1) / 2) * STEP, y: room.y - room.h / 2 + 64 + row * 56 });
    });
  }
  return out;
}

/** Short lines for the map: the role in 3 lines of about 15 characters. */
const wrapRole = (text: string): string[] => {
  const lines: string[] = [];
  let cur = '';
  for (const word of text.split(/\s+/)) {
    if ((cur + ' ' + word).trim().length > 15 && cur) {
      lines.push(cur);
      cur = word;
    } else cur = (cur + ' ' + word).trim();
    if (lines.length === 3) break;
  }
  if (lines.length < 3 && cur) lines.push(cur);
  const out = lines.slice(0, 3);
  if (text.length > out.join(' ').length + 2) out[out.length - 1] = `${out[out.length - 1]!.replace(/[.,;:]$/, '')}…`;
  return out;
};

const isLocalUrl = (url: string): boolean => /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])/.test(url);
/** the Claude Code subscription: signs in by its own account, no API key */
const isCliUrl = (url: string): boolean => url.startsWith('claude-cli://');
const keyFree = (url: string): boolean => isLocalUrl(url) || isCliUrl(url);

const mark = (name: string): string => [...name][0]?.toUpperCase() ?? '·';

const KIND_MARK: Record<string, string> = { start: '▶', step: '·', engine: '◆', tool: '⚙', say: '✎', wait: '⏳', handoff: '→', result: '✓', error: '!' };

const clock = (iso: string): string => new Date(iso).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

/** Latest event per agent that is working right now: what it is doing. */
function doingNow(list: AgentInfo[], feed: AgentEvent[]): Map<number, AgentEvent> {
  const out = new Map<number, AgentEvent>();
  for (const e of feed) {
    const a = list.find((x) => x.id === e.agentId);
    if (a && a.running > 0 && !out.has(a.id) && e.kind !== 'handoff') out.set(a.id, e);
  }
  return out;
}

/** Handoffs of the last minutes: the links that are alive. */
function liveLinks(list: AgentInfo[], feed: AgentEvent[]): Set<string> {
  const out = new Set<string>();
  const since = Date.now() - 5 * 60_000;
  for (const e of feed) {
    if (e.kind !== 'handoff' || e.peerId === null || new Date(e.at).getTime() < since) continue;
    const from = list.find((x) => x.id === e.agentId);
    const to = list.find((x) => x.id === e.peerId);
    if (from && to) out.add(`${from.slug}>${to.slug}`);
  }
  return out;
}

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

function EngineMeters() {
  const engines = useQuery(() => agents.engines(), [], ['agents']);
  const list = (engines.data ?? []).filter((e) => e.enabled);
  if (list.length === 0) return null;
  return (
    <div className="meters">
      {list.map((e) => {
        const resting = e.cooldownUntil && new Date(e.cooldownUntil).getTime() > Date.now();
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

const SOURCE_RE = /https?:\/\/[^\s"')]+|(?:demos|reverse|site)\/[\w./-]+|⚡Llivel\/[\w ./-]+\.md/g;

/** Counts for a task's card, taken from its own events: steps (model answers), tools used, distinct sources touched. */
function taskFacts(taskId: number, feed: AgentEvent[]): { steps: number; tools: number; sources: number; last: string } {
  const mine = feed.filter((e) => e.taskId === taskId);
  const sources = new Set<string>();
  for (const e of mine) if (e.kind === 'tool') for (const m of e.text.matchAll(SOURCE_RE)) sources.add(m[0]);
  const last = mine.find((e) => e.kind !== 'handoff')?.text ?? 'начинает';
  return { steps: mine.filter((e) => e.kind === 'engine').length, tools: mine.filter((e) => e.kind === 'tool').length, sources: sources.size, last };
}

/** The «what I am doing now» card: one per running task, in the style of the inner layer: a frame, a progress line, three counters. */
function LiveStrip({ list, feed, onPick }: { list: AgentInfo[]; feed: AgentEvent[]; onPick: (id: number) => void }) {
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
            ? `в очереди ${q.length}: ${q.slice(0, 3).map((t) => `${t.agentName} · ${truncateText(t.title, 40)}`).join(' / ')}${q.length > 3 ? ' …' : ''} — запустятся в течение минуты`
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
              <span className="live__dot" /> {t.agentName} // {truncateText(t.title, 44)}
            </span>
            <span className="workcard__now">{truncateText(f.last, 120)}</span>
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

const truncateText = (text: string, n: number): string => (text.length > n ? `${text.slice(0, n - 1)}…` : text);

/** «While you were away»: one card with what the office did since the last look. */
/**
 * The Twitch clip workers in their own column, left of the office map and in Twitch purple, so they never mix with
 * the office's own agents (Lelouch, 06.11). They run outside REVERSE (D:\twitch-clips); this only shows them.
 */
function TwitchColumn() {
  const q = useQuery(() => agents.twitch(), [], ['agents']);
  useEffect(() => {
    const id = window.setInterval(() => q.reload(), 20_000);
    return () => window.clearInterval(id);
  }, [q.reload]);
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
          <div className="twitchcol__last">{truncateText(w.last, 140)}</div>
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

function AwayCard() {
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
                    <b>{t.agent}</b> {truncateText(t.title, 80)} <span className="mono dim">{STATUS_LABEL[t.status]}</span>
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
function PipelinesTab() {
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
            <span className="mono dim">{p.runStatus ? `запуск #${p.runId}: ${p.runStatus === 'running' ? 'идёт' : p.runStatus === 'done' ? 'завершён' : 'сбой'}` : 'ещё не запускался'}</span>
          </header>
          <p className="dim" style={{ margin: 0 }}>{p.about}</p>
          <div className="pipe__line">
            {p.stages.map((st, i) => (
              <span key={i} className="pipe__stagewrap">
                <span className={cx('pipe__stage', `pipe__stage--${st.status}`)} title={st.title}>
                  <b>{mark(st.status)}</b> {st.agentName}
                  <small>{truncateText(st.title, 34)}</small>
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
function ReportWall({ onOpenAgent }: { onOpenAgent: (id: number) => void }) {
  const tasks = useQuery(() => agents.tasks({}), [], ['agents']);
  const [open, setOpen] = useState<number | null>(null);
  const blocks = (tasks.data ?? []).filter((t) => (t.status === 'done' || t.status === 'waiting') && t.result.length >= 120).slice(0, 18);
  if (blocks.length === 0) return <Empty>витрина пуста: здесь появятся готовые отчёты</Empty>;
  return (
    <div className="wall">
      {blocks.map((t) => {
        const urls = new Set([...t.result.matchAll(SOURCE_RE)].map((m) => m[0]));
        const plain = t.result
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
            {expanded ? <pre className="block__full">{t.result}</pre> : <p className="block__text">{truncateText(plain, 260)}</p>}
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

function AgentLive({ agentId }: { agentId: number }) {
  const feed = useQuery(() => agents.feed({ agentId, limit: 40 }), [agentId], ['agents']);
  const items = feed.data ?? [];
  return (
    <Panel title={`Что делает · ${items.length}`}>
      {items.length === 0 ? <Empty>пока тихо</Empty> : <div className="feed feed--panel">{items.slice(0, 25).map((e) => <FeedRow key={e.id} e={e} />)}</div>}
    </Panel>
  );
}

function LeashPanel() {
  const leash = useQuery(() => agents.leash(), [], ['agents']);
  const cap = leash.data?.cap ?? 60;
  const used = leash.data?.used ?? 0;
  const parallel = leash.data?.parallel ?? 2;
  return (
    <Panel title="Поводок: сколько офис делает сам">
      <p className="dim" style={{ margin: '0 0 10px' }}>
        Самостоятельно, без твоей кнопки, офис запускает не больше задач в день, чем здесь стоит, и не больше выбранного числа агентов одновременно. Счёт идёт по твоему местному дню и не сбрасывается перезапуском. Каждое «не запускаю, потому что…» пишется в журнал решений (вкладка «Лента»).
      </p>
      <div className="leash">
        <span className="mono">сегодня {used} / {cap}</span>
        <span className="meter__bar"><span style={{ width: `${cap ? Math.min(100, Math.round((used / cap) * 100)) : 100}%` }} /></span>
        {[20, 60, 120, 300].map((n) => (
          <Button key={n} small variant={cap === n ? 'primary' : 'ghost'} onClick={() => void run(() => agents.leashSet({ cap: n }), `> предел в день: ${n}`)}>{n}</Button>
        ))}
      </div>
      <div className="leash" style={{ marginTop: 8 }}>
        <span className="mono">одновременно агентов</span>
        {[1, 2, 3, 4, 6, 8].map((n) => (
          <Button key={n} small variant={parallel === n ? 'primary' : 'ghost'} onClick={() => void run(() => agents.leashSet({ parallel: n }), `> одновременно: ${n}`)}>{n}</Button>
        ))}
      </div>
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

function FeedTab({ list }: { list: AgentInfo[] }) {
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

function AgentDot({ agent, x, y, selected, onPick, doing }: { agent: AgentInfo; x: number; y: number; selected: boolean; onPick: () => void; doing?: AgentEvent | undefined }) {
  const queued = agent.open - agent.waiting - agent.running;
  const state = agent.running > 0 ? 'running' : agent.waiting > 0 ? 'waiting' : queued > 0 ? 'queued' : 'idle';
  const lv = levelOf(agent);
  return (
    <g className={cx('agent', `agent--${state}`, selected && 'agent--selected')} transform={`translate(${x} ${y})`} onClick={onPick}>
      <title>{`${agent.name}: ${agent.role} · ⟡${lv.layer.code} ${lv.title} · ${lv.xp} XP`}</title>
      <circle className="agent__dot" r={17} />
      <circle className="agent__xp" r={21} pathLength={100} strokeDasharray={`${Math.round((lv.into / lv.span) * 100)} 100`} transform="rotate(-90)" />
      <text className="agent__mark">{mark(agent.name)}</text>
      <text className="agent__lv" x={15} y={-13}>{lv.level}</text>
      <text className="agent__name" y={32}>
        {agent.name.length > 13 ? `${agent.name.slice(0, 12)}…` : agent.name}
      </text>
      {doing && (
        <text className="agent__doing" y={44}>
          {`${KIND_MARK[doing.kind] ?? '·'} ${doing.text.slice(0, 26)}`}
        </text>
      )}
      {agent.open > 0 && (
        <text className="agent__count" y={-24}>
          {agent.open}
        </text>
      )}
    </g>
  );
}

interface View {
  x: number;
  y: number;
  w: number;
  h: number;
}
const FULL: View = { x: 0, y: 0, w: W, h: H };
const MIN_W = 220;

const clampView = (v: View): View => {
  const w = Math.min(W, Math.max(MIN_W, v.w));
  const h = (w / W) * H;
  return { w, h, x: Math.min(W - w, Math.max(0, v.x)), y: Math.min(H - h, Math.max(0, v.y)) };
};

/** A view that frames a rectangle of the map with some air around it. */
const frame = (cx: number, cy: number, width: number, height: number): View => {
  const w = Math.max(MIN_W, Math.max(width, (height / H) * W) * 1.18);
  return clampView({ w, h: (w / W) * H, x: cx - w / 2, y: cy - ((w / W) * H) / 2 });
};

function OfficeMap({ list, feed, selected, onPick }: { list: AgentInfo[]; feed: AgentEvent[]; selected: number | null; onPick: (id: number) => void }) {
  const now = doingNow(list, feed);
  const alive = liveLinks(list, feed);
  const pos = useMemo(() => layout(list), [list]);
  const loop = LOOP.map((dep, i) => ({ from: roomCenter(dep), to: roomCenter(LOOP[(i + 1) % LOOP.length]!), key: dep }));
  const picked = list.find((a) => a.id === selected);
  const links = list.flatMap((a) => a.feeds.map((to) => ({ from: a.slug, to })));
  const deps = [...LOOP, 'core', 'guard', 'mail-us', 'mail-pl', 'frontoffice', 'pulse'] as Department[];

  const [view, setView] = useState<View>(FULL);
  const [query, setQuery] = useState('');
  const svgRef = useRef<SVGSVGElement | null>(null);
  const viewRef = useRef(view);
  viewRef.current = view;
  const anim = useRef(0);
  const drag = useRef<{ x: number; y: number; vx: number; vy: number; moved: boolean } | null>(null);
  const zoomed = view.w < W * 0.62;

  /** Glide to a view (about a fifth of a second), instead of jumping. */
  const glide = useCallback((to: View) => {
    cancelAnimationFrame(anim.current);
    const from = viewRef.current;
    const target = clampView(to);
    const t0 = performance.now();
    const step = (t: number) => {
      const k = Math.min(1, (t - t0) / 220);
      const e = 1 - (1 - k) ** 3;
      setView({ x: from.x + (target.x - from.x) * e, y: from.y + (target.y - from.y) * e, w: from.w + (target.w - from.w) * e, h: from.h + (target.h - from.h) * e });
      if (k < 1) anim.current = requestAnimationFrame(step);
    };
    anim.current = requestAnimationFrame(step);
  }, []);

  const zoomAt = useCallback((factor: number, px = 0.5, py = 0.5) => {
    const v = viewRef.current;
    const w = Math.min(W, Math.max(MIN_W, v.w * factor));
    const h = (w / W) * H;
    setView(clampView({ w, h, x: v.x + (v.w - w) * px, y: v.y + (v.h - h) * py }));
  }, []);

  // Ctrl + wheel (and trackpad pinch) zooms around the pointer; a plain wheel scrolls the page as usual
  useEffect(() => {
    const el = svgRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const r = el.getBoundingClientRect();
      zoomAt(Math.exp(e.deltaY * 0.0022), (e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [zoomAt]);

  const roomView = (dep: Department): View => {
    const r = roomCenter(dep);
    return frame(r.x, r.y, r.w, r.h);
  };
  const agentView = (slug: string): View | null => {
    const p = pos.get(slug);
    return p ? frame(p.x, p.y + 30, 330, 190) : null;
  };

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? new Set(list.filter((a) => `${a.name} ${a.role} ${a.slug} ${a.tools.join(' ')}`.toLowerCase().includes(q)).map((a) => a.id)) : null;
  }, [query, list]);

  const jumpToFirstMatch = () => {
    const first = list.find((a) => matches?.has(a.id));
    if (!first) return;
    onPick(first.id);
    const v = agentView(first.slug);
    if (v) glide(v);
  };

  const onPointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if ((e.target as Element).closest('.agent')) return;
    drag.current = { x: e.clientX, y: e.clientY, vx: viewRef.current.x, vy: viewRef.current.y, moved: false };
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
  };
  const onPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const d = drag.current;
    if (!d) return;
    const r = e.currentTarget.getBoundingClientRect();
    const v = viewRef.current;
    const dx = ((e.clientX - d.x) / r.width) * v.w;
    const dy = ((e.clientY - d.y) / r.height) * v.h;
    if (Math.abs(e.clientX - d.x) + Math.abs(e.clientY - d.y) > 3) d.moved = true;
    if (d.moved) setView(clampView({ ...v, x: d.vx - dx, y: d.vy - dy }));
  };
  const onPointerUp = () => {
    drag.current = null;
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    const v = viewRef.current;
    const step = v.w * 0.12;
    if (e.key === '+' || e.key === '=') zoomAt(0.8);
    else if (e.key === '-' || e.key === '_') zoomAt(1.25);
    else if (e.key === '0') glide(FULL);
    else if (e.key === 'ArrowLeft') setView(clampView({ ...v, x: v.x - step }));
    else if (e.key === 'ArrowRight') setView(clampView({ ...v, x: v.x + step }));
    else if (e.key === 'ArrowUp') setView(clampView({ ...v, y: v.y - step }));
    else if (e.key === 'ArrowDown') setView(clampView({ ...v, y: v.y + step }));
    else return;
    e.preventDefault();
  };

  const pct = Math.round((W / view.w) * 100);
  return (
    <div className="mapwrap">
      <div className="maptools">
        <div className="maptools__row">
          <Button small variant="ghost" onClick={() => zoomAt(1.25)} title="Отдалить (клавиша −)">−</Button>
          <span className="mono maptools__pct">{pct}%</span>
          <Button small variant="ghost" onClick={() => zoomAt(0.8)} title="Приблизить (клавиша +, или Ctrl + колесо)">+</Button>
          <Button small variant="ghost" onClick={() => glide(FULL)} title="Весь офис (клавиша 0)">весь офис</Button>
          <Input
            className="maptools__search"
            value={query}
            placeholder="найти агента или инструмент"
            onChange={(ev) => setQuery(ev.target.value)}
            onKeyDown={(ev) => {
              if (ev.key === 'Enter') jumpToFirstMatch();
              if (ev.key === 'Escape') setQuery('');
            }}
          />
        </div>
        <div className="maptools__row maptools__deps">
          {deps.map((d) => (
            <Button key={d} small variant="ghost" onClick={() => glide(roomView(d))}>
              {DEPARTMENT_INFO[d].title}
            </Button>
          ))}
        </div>
      </div>
      <svg
        ref={svgRef}
        className={cx('officemap', drag.current?.moved && 'officemap--drag')}
        viewBox={`${view.x} ${view.y} ${view.w} ${view.h}`}
        preserveAspectRatio="xMidYMid meet"
        role="img"
        aria-label="Офис агентов"
        tabIndex={0}
        onKeyDown={onKeyDown}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onDoubleClick={(e) => {
          if ((e.target as Element).closest('.agent')) return;
          const el = (e.target as Element).closest('[data-dep]');
          const dep = el?.getAttribute('data-dep') as Department | null;
          glide(dep ? roomView(dep) : FULL);
        }}
      >
        {loop.map(({ from, to, key }, i) => (
          <g key={key}>
            <path className="loop-line" d={`M${from.x},${from.y} L${to.x},${to.y}`} />
            <circle className="loop-pulse" r={2.8}>
              <animateMotion dur={`${6 + (i % 3)}s`} begin={`${i * 1.1}s`} repeatCount="indefinite" path={`M${from.x},${from.y} L${to.x},${to.y}`} />
            </circle>
          </g>
        ))}
        {deps.map((dep) => {
          const r = roomCenter(dep);
          const info = DEPARTMENT_INFO[dep];
          return (
            <g key={dep} data-dep={dep} className={cx('room', dep === 'core' && 'room--core', dep === 'guard' && 'room--guard')} transform={`translate(${r.x - r.w / 2} ${r.y - r.h / 2})`}>
              <rect className="room__box" width={r.w} height={r.h} rx={2} />
              <text className="room__title" x={14} y={22}>
                {info.title}
              </text>
              <text className="room__about" x={14} y={r.h - 12}>
                {info.about}
              </text>
            </g>
          );
        })}
        {links.map(({ from, to }) => {
          const a = pos.get(from);
          const b = pos.get(to);
          if (!a || !b) return null;
          const hot = picked && (picked.slug === from || picked.slug === to);
          const mx = (a.x + b.x) / 2;
          const my = (a.y + b.y) / 2 - 24;
          return <path key={`${from}>${to}`} className={cx('link', hot && 'link--hot', alive.has(`${from}>${to}`) && 'link--live')} d={`M${a.x},${a.y} Q${mx},${my} ${b.x},${b.y}`} />;
        })}
        {list.map((a) => {
          const p = pos.get(a.slug);
          if (!p) return null;
          const dim = matches !== null && !matches.has(a.id);
          return (
            <g key={a.id} className={cx(dim && 'agent--dim', matches?.has(a.id) && 'agent--match')}>
              <AgentDot agent={a} x={p.x} y={p.y} selected={selected === a.id} onPick={() => onPick(a.id)} doing={now.get(a.id)} />
              {zoomed && (
                <text className="agent__role" x={p.x} y={p.y + 46}>
                  {wrapRole(a.role).map((line, i) => (
                    <tspan key={i} x={p.x} dy={i === 0 ? 0 : 10}>
                      {line}
                    </tspan>
                  ))}
                </text>
              )}
            </g>
          );
        })}
      </svg>
      <div className="maphint mono">Ctrl + колесо: масштаб · перетаскивание: сдвиг · двойной клик по отделу: приблизить · + − 0 и стрелки при фокусе</div>
    </div>
  );
}

const run = async (fn: () => Promise<unknown>, ok?: string) => {
  try {
    await fn();
    if (ok) notify(ok);
  } catch (e) {
    notify(errorText(e), 'warn');
  }
};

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

function AgentPanel({ id }: { id: number }) {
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
  // a word to the task while it runs (StarNet steer, 22.11)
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

function Board() {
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

// 30.11.2026 (checked against the providers' pages): what is free without a card, and what is not any more
const PRESETS: { name: string; baseUrl: string; model: string; hint: string; priority?: number; reqCap?: number }[] = [
  { name: 'Claude (подписка)', baseUrl: 'claude-cli://local', model: 'sonnet', hint: 'без ключа и денег: тратит лимиты подписки Claude, в которую вошёл Claude Code на этом ПК; модели sonnet / opus / haiku', priority: 1, reqCap: 40 },
  { name: 'Claude (Anthropic)', baseUrl: 'https://api.anthropic.com/v1', model: 'claude-sonnet-5-5', hint: 'ключ: platform.claude.com → API keys; платный, по балансу консоли; первый в очереди, 40 запросов в день', priority: 1, reqCap: 40 },
  { name: 'Ollama (локально)', baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen3:8b', hint: 'без ключа и лимитов, работает на твоей видеокарте; нужен Ollama' },
  { name: 'Gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-3.5-flash-lite', hint: 'ключ: aistudio.google.com, без карты; каждая модель со своим дневным лимитом, один ключ на все; бесплатные запросы Google может брать для обучения', reqCap: 400 },
  { name: 'Groq', baseUrl: 'https://api.groq.com/openai/v1', model: 'openai/gpt-oss-120b', hint: 'ключ: console.groq.com, без карты; 1000 запросов в день на модель, но не больше 8K токенов в минуту — длинный бриф не влезет' },
  { name: 'OpenRouter free', baseUrl: 'https://openrouter.ai/api/v1', model: 'nvidia/nemotron-3-ultra-550b-a55b:free', hint: 'ключ: openrouter.ai, без карты; 50 запросов в день на все бесплатные модели вместе (1000 — после разовой покупки кредитов на $10)', reqCap: 50 },
  { name: 'Z.AI GLM', baseUrl: 'https://api.z.ai/api/paas/v4', model: 'glm-4.7-flash', hint: 'ключ: z.ai, без карты; glm-4.7-flash и glm-4.5-flash бесплатны, контекст до 200K — для длинных брифов и разборов', priority: 18, reqCap: 300 },
  { name: 'SambaNova', baseUrl: 'https://api.sambanova.ai/v1', model: 'gpt-oss-120b', hint: 'ключ: cloud.sambanova.ai/apis; с ноября для бесплатного плана нужно привязать карту — по желанию; есть GLM-5.3 и gemma-4-31B-it', priority: 24, reqCap: 20 },
  { name: 'Cloudflare Workers AI', baseUrl: 'https://api.cloudflare.com/client/v4/accounts/ID_АККАУНТА/ai/v1', model: '@cf/meta/llama-3.3-70b-instruct-fp8-fast', hint: 'dash.cloudflare.com → Workers AI → «Use REST API»: там API-токен и Account ID; в «Адрес» вставь ID вместо ID_АККАУНТА; ~100 запросов 70B в день бесплатно, на обучение не берут', priority: 25, reqCap: 100 },
  { name: 'Mistral', baseUrl: 'https://api.mistral.ai/v1', model: 'mistral-small-latest', hint: 'с 05.11.2026 API только с оплатой (бесплатный план без API)' },
  { name: 'Cerebras', baseUrl: 'https://api.cerebras.ai/v1', model: 'gpt-oss-120b', hint: 'с ноября 2026 только пробные $5 на 30 дней и нужна карта' },
];

function EngineRow({ e }: { e: AgentEngine }) {
  const [key, setKey] = useState('');
  const [reqCap, setReqCap] = useState(String(e.reqCap));
  const [tokenCap, setTokenCap] = useState(String(e.tokenCap));
  const [model, setModel] = useState(e.model);
  const [baseUrl, setBaseUrl] = useState(e.baseUrl);
  const [models, setModels] = useState<string[] | null>(null);
  const resting = e.cooldownUntil && new Date(e.cooldownUntil).getTime() > Date.now();
  const save = (apiKey?: string) =>
    run(
      () =>
        agents.engineSave({
          slot: e.slot,
          name: e.name,
          // a bare Cloudflare account id typed into the address goes where the placeholder is
          baseUrl: /^[0-9a-f]{32}$/i.test(baseUrl.trim()) && e.baseUrl.includes('ID_АККАУНТА') ? e.baseUrl.replace('ID_АККАУНТА', baseUrl.trim().toLowerCase()) : baseUrl.trim() || e.baseUrl,
          model: model.trim() || e.model,
          priority: e.priority,
          enabled: e.enabled,
          reqCap: Math.max(0, Number(reqCap) || 0),
          tokenCap: Math.max(0, Number(tokenCap) || 0),
          ...(apiKey ? { apiKey } : {}),
        }),
      '> сохранено',
    );
  return (
    <Panel
      title={`№${e.slot} · ${e.name}`}
      actions={
        <Button small variant="ghost" onClick={() => void run(() => agents.engineRemove({ slot: e.slot }))}>
          убрать
        </Button>
      }
    >
      <p className="dim" style={{ margin: '0 0 6px' }}>{e.model} · приоритет {e.priority}</p>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 6 }}>
        <Badge tone={e.hasKey || keyFree(e.baseUrl) ? 'ok' : 'warn'}>{isLocalUrl(e.baseUrl) ? 'локально, ключ не нужен' : isCliUrl(e.baseUrl) ? 'подписка Claude, ключ не нужен' : e.hasKey ? 'ключ есть' : 'нет ключа'}</Badge>
        {resting && <Badge tone="warn">{`отдыхает до ${formatDateTime(e.cooldownUntil!)}`}</Badge>}
        <Badge>{`сегодня: ${e.dayReq} запр. · ${e.dayTokens} ток.`}</Badge>
        <Badge>{`всего ок ${e.ok} · сбой ${e.fail}`}</Badge>
      </div>
      {e.lastError && <p className="dim" style={{ margin: '0 0 6px' }}>{e.lastError}</p>}
      {!isCliUrl(e.baseUrl) && (
        <div style={{ display: 'flex', gap: 6, marginBottom: 6 }}>
          <Field label="Адрес">
            <Input value={baseUrl} onChange={(ev) => setBaseUrl(ev.target.value)} mono />
          </Field>
        </div>
      )}
      <div style={{ display: 'flex', gap: 6, marginBottom: 6, alignItems: 'flex-end' }}>
        <Field label="Модель">
          <Input value={model} onChange={(ev) => setModel(ev.target.value)} mono />
        </Field>
        <Button
          disabled={!e.hasKey}
          onClick={() =>
            void run(async () => {
              setModels(await agents.engineModels({ slot: e.slot }));
            })
          }
        >
          список моделей
        </Button>
      </div>
      {models && (
        <div className="tagrow" style={{ marginBottom: 6, maxHeight: 120, overflow: 'auto' }}>
          {models
            .filter((m) => !model.trim() || m.toLowerCase().includes(model.trim().toLowerCase()) || m === e.model)
            .slice(0, 60)
            .map((m) => (
              <Button key={m} small variant="ghost" onClick={() => setModel(m)}>
                {m}
              </Button>
            ))}
        </div>
      )}
      <div style={{ display: 'flex', gap: 6, marginBottom: 6 }}>
        <Field label="Лимит запросов в день (0 = без)">
          <Input value={reqCap} onChange={(ev) => setReqCap(ev.target.value)} inputMode="numeric" />
        </Field>
        <Field label="Лимит токенов в день (0 = без)">
          <Input value={tokenCap} onChange={(ev) => setTokenCap(ev.target.value)} inputMode="numeric" />
        </Field>
        <Button onClick={() => void save()}>применить</Button>
      </div>
      <div style={{ display: 'flex', gap: 6 }}>
        <Input value={key} onChange={(ev) => setKey(ev.target.value)} placeholder="вставить ключ (не показывается)" type="password" />
        <Button
          disabled={!key.trim()}
          onClick={() =>
            void save(key).then(() => setKey(''))
          }
        >
          сохранить ключ
        </Button>
      </div>
    </Panel>
  );
}


const MAIL_PRESETS: Record<string, { host: string; port: number; secure: boolean; note: string }> = {
  proton: { host: '127.0.0.1', port: 1025, secure: false, note: 'Proton Mail Bridge на этом компьютере (нужен платный план Proton и запущенный Bridge). Логин и пароль берутся из окна Bridge, а не от сайта Proton.' },
  outlook: { host: 'smtp-mail.outlook.com', port: 587, secure: false, note: 'Outlook.com: нужен пароль приложения (в аккаунте Microsoft включи двухэтапную проверку и создай пароль приложения).' },
  gmail: { host: 'smtp.gmail.com', port: 465, secure: true, note: 'Gmail: пароль приложения (двухэтапная проверка включена).' },
  wp: { host: 'smtp.wp.pl', port: 465, secure: true, note: 'WP Poczta: в настройках ящика включи доступ для программ (IMAP/SMTP); логин = полный адрес, пароль от ящика' },
  interia: { host: 'poczta.interia.pl', port: 465, secure: true, note: 'Interia: в настройках включи доступ по IMAP/SMTP; логин = полный адрес' },
  onet: { host: 'smtp.poczta.onet.pl', port: 465, secure: true, note: 'Onet Poczta: включи доступ для программ (IMAP/SMTP) в настройках ящика; логин = полный адрес' },
  gmx: { host: 'mail.gmx.com', port: 587, secure: false, note: 'GMX (gmx.com): в настройках ящика (Settings → POP3 & IMAP) включи доступ для программ; логин = полный адрес, пароль от ящика.' },
  aol: { host: 'smtp.aol.com', port: 465, secure: true, note: 'AOL: включи двухэтапную проверку и создай пароль приложения (Account Security → Generate app password); логин = полный адрес.' },
  yahoo: { host: 'smtp.mail.yahoo.com', port: 465, secure: true, note: 'Yahoo: нужен пароль приложения (Account Security → Generate app password); у новых аккаунтов его может не быть.' },
  custom: { host: '', port: 587, secure: false, note: 'Любой SMTP: хост, порт, логин, пароль.' },
};

const boxTitle = (box: MailboxInfo): string => {
  const n = box.id.split('.')[1];
  return `${box.region === 'us' ? 'США' : 'Польша'}${n ? ` · ящик ${n}` : ''}${box.fromEmail ? ` · ${box.fromEmail}` : ''}`;
};

const OUTBOX_LABEL: Record<string, string> = { ready: 'готово к отправке', held: 'держу: есть замечания', sent: 'отправлено', failed: 'не ушло', skipped: 'пропущено' };

function MailboxCard({ box }: { box: MailboxInfo }) {
  const title = boxTitle(box);
  const ref = { id: box.id };
  const [f, setF] = useState({ preset: box.preset, host: box.host, port: String(box.port), secure: box.secure, user: box.user, fromName: box.fromName, fromEmail: box.fromEmail, perDay: String(box.perDay), enabled: box.enabled });
  const [pass, setPass] = useState('');
  const [testTo, setTestTo] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((x) => ({ ...x, [k]: v }));
  const pick = (name: string) => {
    const p = MAIL_PRESETS[name]!;
    setF((x) => ({ ...x, preset: name, host: p.host || x.host, port: String(p.port), secure: p.secure }));
  };
  const save = () =>
    run(
      () => agents.mailboxSave({ id: box.id, preset: f.preset, host: f.host, port: Number(f.port) || 587, secure: f.secure, user: f.user, fromName: f.fromName, fromEmail: f.fromEmail, perDay: Math.max(0, Math.min(100, Number(f.perDay) || 0)), enabled: f.enabled, ...(pass ? { password: pass } : {}) }).then(() => setPass('')),
      '> ящик сохранён: соединение нужно проверить заново',
    );
  const act = async (name: string, fn: () => Promise<unknown>, ok: string) => {
    setBusy(name);
    await run(fn, ok);
    setBusy(null);
  };
  const preset = MAIL_PRESETS[f.preset] ?? MAIL_PRESETS['custom']!;
  return (
    <Panel title={`${title} · ${box.verifiedAt ? 'соединение проверено' : 'соединение не проверено'}`}>
      <div className="tagrow">
        {Object.keys(MAIL_PRESETS).map((k) => (
          <Button key={k} small variant={f.preset === k ? 'primary' : 'ghost'} onClick={() => pick(k)}>{k === 'custom' ? 'свой SMTP' : k}</Button>
        ))}
      </div>
      <p className="dim" style={{ margin: '8px 0' }}>{preset.note}</p>
      <div className="mailgrid">
        <Field label="Хост"><Input value={f.host} onChange={(e) => set('host', e.target.value)} /></Field>
        <Field label="Порт"><Input value={f.port} onChange={(e) => set('port', e.target.value)} /></Field>
        <Field label="Логин"><Input value={f.user} onChange={(e) => set('user', e.target.value)} /></Field>
        <Field label="Адрес отправителя"><Input value={f.fromEmail} onChange={(e) => set('fromEmail', e.target.value)} /></Field>
        <Field label="Имя отправителя"><Input value={f.fromName} onChange={(e) => set('fromName', e.target.value)} /></Field>
        <Field label="Писем в день (максимум)"><Input value={f.perDay} onChange={(e) => set('perDay', e.target.value)} /></Field>
      </div>
      <Input value={pass} onChange={(e) => setPass(e.target.value)} placeholder={box.hasPassword ? 'пароль сохранён (введи новый, чтобы заменить)' : 'пароль ящика (не показывается)'} type="password" />
      <div className="tagrow" style={{ marginTop: 8 }}>
        <Toggle checked={f.secure} onChange={(v) => set('secure', v)} label="SSL сразу (порт 465)" />
        <Toggle checked={f.enabled} onChange={(v) => set('enabled', v)} label="Ящик включён" />
      </div>
      <div className="tagrow" style={{ marginTop: 8 }}>
        <Button small variant="primary" onClick={() => void save()}>сохранить</Button>
        <Button small busy={busy === 'verify'} disabled={!box.hasPassword} onClick={() => void act('verify', () => agents.mailboxVerify(ref), '> соединение проверено')}>проверить соединение</Button>
        {box.hasPassword && <Button small variant="ghost" onClick={() => void run(() => agents.mailboxClearPassword(ref), '> пароль удалён')}>удалить пароль</Button>}
        {!box.main && <Button small variant="ghost" onClick={() => void run(() => agents.mailboxRemove(ref), '> ящик удалён')}>убрать ящик</Button>}
      </div>
      <div className="tagrow" style={{ marginTop: 8 }}>
        <Input value={testTo} onChange={(e) => setTestTo(e.target.value)} placeholder="тест на адрес (например, свой)" />
        <Button small busy={busy === 'test'} disabled={!box.verifiedAt || !testTo.includes('@')} onClick={() => void act('test', () => agents.mailboxTest({ ...ref, to: testTo }), '> тестовое письмо ушло')}>тест</Button>
      </div>
      <div style={{ marginTop: 10 }}>
        <Toggle
          checked={box.auto}
          disabled={!box.verifiedAt || !box.enabled}
          onChange={(on) => void run(() => agents.mailboxAuto({ ...ref, on }), on ? '> автоотправка включена' : '> автоотправка выключена')}
          label={`Автоотправка: ${box.window}`}
        />
        <p className="dim" style={{ margin: '6px 0 0' }}>
          Сегодня отправлено {box.sentToday} из {box.capToday} (разгон ящика: 6 в день первые 3 дня, 10 с 4-го, 15 со 2-й недели, 20 с 3-й, 25 с 4-й; не больше твоего максимума {box.perDay}). У этого ящика свой автор писем ({box.main ? (box.region === 'us' ? 'Автор писем · США' : 'Автор писем · Польша') : `Автор писем · ${box.region === 'us' ? 'США' : 'Польша'} ${box.id.split('.')[1]}`}, отдел «Рассылка {box.region === 'us' ? 'США' : 'Польша'}»): он пишет только для этого ящика, со своим уровнем и потолком. Ящики страны работают одновременно: каждый автор сразу бронирует лида, которого взял, поэтому два автора никогда не пишут одному бизнесу; каждый ящик отправляет свои письма с паузой 3–4 минуты. Уходят только письма без замечаний по стилю, одному лиду одно письмо, с паузой 3–4 минуты между письмами одного ящика; 3 сбоя подряд выключают автоотправку этого ящика.
        </p>
        {box.lastError && <p className="dim" style={{ margin: '6px 0 0', color: 'var(--glitch)' }}>последняя ошибка: {box.lastError}</p>}
      </div>
    </Panel>
  );
}

function OutboxRow({ it }: { it: OutboxItem }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const send = async () => {
    setBusy(true);
    await run(() => agents.outboxSend({ id: it.id }), '> письмо отправлено');
    setBusy(false);
  };
  const open_ = it.status === 'ready' || it.status === 'held' || it.status === 'failed';
  return (
    <div className="outrow">
      <div className="outrow__head">
        <Badge tone={it.status === 'sent' ? 'ok' : it.status === 'held' || it.status === 'failed' ? 'warn' : 'default'}>{OUTBOX_LABEL[it.status]}</Badge>
        <b>{it.leadName}</b>
        <span className="dim">{it.region === 'us' ? 'США' : 'Польша'}{it.mailbox?.includes('.') ? ` · ящик ${it.mailbox.split('.')[1]!.split('~')[0]}` : ''} · {it.to}</span>
      </div>
      <div>{it.subject}</div>
      {it.issues.length > 0 && <div className="dim">замечания: {it.issues.join('; ')}</div>}
      {it.error && <div className="dim" style={{ color: 'var(--glitch)' }}>{it.error}</div>}
      <div className="tagrow">
        <Button small variant="ghost" onClick={() => setOpen((v) => !v)}>{open ? 'скрыть' : 'прочитать'}</Button>
        <Button small variant="ghost" onClick={() => void navigator.clipboard.writeText(`${it.subject}

${it.body}`).then(() => notify('> скопировано: тема и текст', 'ok'))}>копировать</Button>
        {open_ && <Button small variant="primary" busy={busy} onClick={() => void send()}>отправить сейчас</Button>}
        {(it.status === 'held' || it.status === 'failed') && <Button small variant="ghost" onClick={() => void run(() => agents.outboxRelease({ id: it.id }), '> разрешила автоотправку этого письма')}>разрешить автоотправку</Button>}
        {open_ && <Button small variant="ghost" onClick={() => void run(() => agents.outboxSkip({ id: it.id }), '> письмо снято с очереди')}>не отправлять</Button>}
      </div>
      {open && <pre className="outrow__body">{it.body}</pre>}
    </div>
  );
}

function Mail() {
  const boxes = useQuery(() => agents.mailboxes(), [], ['agents']);
  const outbox = useQuery(() => agents.outbox(), [], ['agents']);
  const items = outbox.data ?? [];
  return (
    <div className="mailtab">
      <Panel title="Как это работает">
        <p className="dim" style={{ margin: 0 }}>
          У каждой страны до четырёх ящиков, и у каждого ящика свой автор писем (отделы «Рассылка США» и «Рассылка Польша» в офисе). Все ящики страны работают одновременно: авторы пишут параллельно и бронируют лидов, чтобы не писать одному бизнесу дважды, а ящики отправляют каждый своё с паузой 3–4 минуты между своими письмами. Польша работает так же в свои часы. Пароли вводишь только ты, они хранятся в зашифрованном виде и не показываются. Письмо уходит только с того ящика, для которого его написал автор. Письма с замечаниями по стилю уходят только когда ты нажмёшь «отправить сейчас» или «разрешить автоотправку».
        </p>
        <div className="tagrow" style={{ marginTop: 8 }}>
          {(['us', 'pl'] as const).map((r) => (
            <Button key={r} small disabled={(boxes.data ?? []).filter((b) => b.region === r).length >= 4} onClick={() => void run(() => agents.mailboxAdd({ region: r }), '> ящик добавлен: заполни его и проверь соединение')}>
              + ящик {r === 'us' ? 'США' : 'Польши'}
            </Button>
          ))}
        </div>
      </Panel>
      <div className="mailtab__boxes">{(boxes.data ?? []).map((b) => <MailboxCard key={`${b.id}-${b.verifiedAt ?? ''}-${b.hasPassword}`} box={b} />)}</div>
      <Panel title={`Очередь писем · ${items.filter((i) => i.status === 'ready' || i.status === 'held').length}`}>
        {items.some((i) => i.status === 'held' && i.issues.length === 0) && (
          <div style={{ marginBottom: 8 }}>
            <Button small onClick={() => void run(() => agents.outboxReleaseClean(), '> отпустила все чистые письма')}>
              отпустить чистые ({items.filter((i) => i.status === 'held' && i.issues.length === 0).length}): у проверок нет замечаний
            </Button>
          </div>
        )}
        {items.length === 0 ? <Empty>очередь пуста: письма появятся после работы авторов писем</Empty> : items.map((it) => <OutboxRow key={it.id} it={it} />)}
      </Panel>
    </div>
  );
}

function Engines() {
  const engines = useQuery(() => agents.engines(), [], ['agents']);
  const autorun = useQuery(() => agents.autorun(), [], ['agents']);
  const list = engines.data ?? [];
  const free = Array.from({ length: 24 }, (_, i) => i + 1).find((s) => !list.some((e) => e.slot === s));
  const add = (p: (typeof PRESETS)[number]) => {
    if (!free) return;
    void run(() => agents.engineSave({ slot: free, name: p.name, baseUrl: p.baseUrl, model: p.model, priority: p.priority ?? free * 10, enabled: true, reqCap: p.reqCap ?? 100, tokenCap: 0 }), `> ${p.name} добавлен — вставь ключ`);
  };
  return (
    <div className="engines">
      <div className="engines__wide"><Panel title="Как это работает">
        <p className="dim" style={{ margin: 0 }}>
          Задача уходит первому по приоритету движку. Если у него кончился лимит или он ответил ошибкой, он отдыхает, а задача с тем же брифом и сводкой «что уже сделано» уходит следующему.
          Свободные ключи получаешь сам на сайтах движков; подписка ChatGPT/Grok API не даёт.
        </p>
        <div style={{ marginTop: 10 }}>
          <Toggle
            checked={autorun.data?.on ?? false}
            onChange={(on) => void run(() => agents.autorunSet({ on }), on ? '> автозапуск включён' : '> автозапуск выключен')}
            label="Автозапуск: брать задачи из очереди каждую минуту"
          />
        </div>
      </Panel></div>
      <div className="engines__wide"><LeashPanel /></div>
      {list.map((e) => (
        <EngineRow key={e.slot} e={e} />
      ))}
      {free && (
        <div className="engines__wide"><Panel title="Добавить движок">
          <div className="tagrow">
            {PRESETS.map((p) => (
              <Button key={p.name} small onClick={() => add(p)} title={p.hint}>
                + {p.name}
              </Button>
            ))}
          </div>
        </Panel></div>
      )}
    </div>
  );
}

/** which picture of the office the owner looked at last: the flat map or the cathedral */
const OFFICE_VIEW_KEY = 'reverse.office.view';

function AgentsScreen({ params }: ScreenProps) {
  const [tab, setTab] = useState<'llivel' | 'office' | 'pipes' | 'wall' | 'feed' | 'board' | 'quality' | 'engines' | 'mail'>('llivel');
  const [selected, setSelected] = useState<number | null>(null);
  // another screen can open an agent here (the front office's «в офис →»): the office tab with that agent picked
  useEffect(() => {
    if (params.id) {
      setTab('office');
      setSelected(params.id);
    } else if (params.tab === 'pipes' || params.tab === 'office' || params.tab === 'quality') setTab(params.tab);
  }, [params.id, params.tab, params.nonce]);
  const overview = useQuery(() => agents.overview(), [], ['agents']);
  const list = overview.data ?? [];
  const recent = useQuery(() => agents.feed({ limit: 120 }), [], ['agents']);
  const paused = useQuery(() => agents.paused(), [], ['agents']);
  const feedNow = recent.data ?? [];
  const waiting = list.reduce((n, a) => n + a.waiting, 0);
  const busyIds = useMemo(() => new Set(doingNow(list, feedNow).keys()), [list, feedNow]);
  // who brought a result into the world this week (letters, companies, replies): the light the galaxy used to show
  const galaxy = useQuery(() => agents.galaxy(), [], ['agents']);
  const lit = (galaxy.data?.stars ?? []).filter((s) => s.light > 0).length;
  const [officeView, setOfficeView] = useState<'map' | 'cathedral'>(() => {
    try {
      return localStorage.getItem(OFFICE_VIEW_KEY) === 'cathedral' ? 'cathedral' : 'map';
    } catch {
      return 'map';
    }
  });
  const pickView = (v: 'map' | 'cathedral') => {
    setOfficeView(v);
    try {
      localStorage.setItem(OFFICE_VIEW_KEY, v);
    } catch {
      /* private storage: the choice lasts this session */
    }
  };

  // the tab's content comes in from the side its tab lies on (lib/swap.ts)
  const swapRef = useRef<HTMLDivElement>(null);
  useSwapIn(swapRef, tab, ['llivel', 'office', 'pipes', 'wall', 'feed', 'board', 'quality', 'engines', 'mail']);
  // КАРТА ⇄ СОБОР: the other view comes in from its side too
  const mapRef = useRef<HTMLDivElement>(null);
  useSwapIn(mapRef, officeView, ['map', 'cathedral']);
  return (
    <div className="screen" ref={swapRef}>
      <ScreenHeader
        title="Офис агентов"
        meta={paused.data?.paused ? 'пауза: всё остановлено на безопасном шаге' : `${list.length} агентов${lit ? ` · с результатом за неделю: ${lit}` : ''}${waiting ? ` · ${waiting} ждут «да»` : ''}`}
        actions={
          <Button small variant={paused.data?.paused ? 'primary' : 'default'} onClick={() => void run(() => agents.pauseSet({ paused: !paused.data?.paused }), paused.data?.paused ? '> продолжаю' : '> пауза: сохраню шаг и остановлюсь')}>
            {paused.data?.paused ? 'продолжить' : 'пауза'}
          </Button>
        }
      />
      <div className="screen__toolbar">
        <Tabs
          tabs={[
            { id: 'llivel' as const, label: 'Лливель' },
            { id: 'office' as const, label: 'Офис' },
            { id: 'pipes' as const, label: 'Конвейеры' },
            { id: 'wall' as const, label: 'Витрина' },
            { id: 'feed' as const, label: 'Лента' },
            { id: 'board' as const, label: 'Задачи' },
            { id: 'quality' as const, label: 'Качество' },
            { id: 'engines' as const, label: 'Движки' },
            { id: 'mail' as const, label: 'Почта' },
          ]}
          value={tab}
          onChange={setTab}
        />
      </div>
      {tab === 'llivel' && <LlivelScreen />}
      {tab === 'pipes' && <PipelinesTab />}
      {tab === 'wall' && (
        <div className="wallwrap">
          <ReportWall
            onOpenAgent={(id) => {
              setSelected(id);
              setTab('office');
            }}
          />
        </div>
      )}
      {tab === 'feed' && <FeedTab list={list} />}
      {tab === 'board' && <Board />}
      {tab === 'quality' && (
        <QualityTab
          onOpenAgent={(id) => {
            setSelected(id);
            setTab('office');
          }}
        />
      )}
      {tab === 'engines' && <Engines />}
      {tab === 'mail' && <Mail />}
      {tab === 'office' && (
        // the cathedral wants the width: the Twitch column stays with the flat map
        <div className={officeView === 'map' ? 'office office--twitch' : 'office'}>
          {officeView === 'map' && <TwitchColumn />}
          <div className="office__map" ref={mapRef}>
            <div className="office__mode" role="group" aria-label="Вид офиса">
              <button type="button" className={cx(officeView === 'map' && 'is-on')} onClick={() => pickView('map')}>
                КАРТА
              </button>
              <button type="button" className={cx(officeView === 'cathedral' && 'is-on')} onClick={() => pickView('cathedral')}>
                СОБОР
              </button>
            </div>
            {list.length === 0 ? (
              <Empty>—</Empty>
            ) : officeView === 'cathedral' ? (
              <Cathedral list={list} busy={busyIds} selected={selected} paused={!!paused.data?.paused} onPick={setSelected} />
            ) : (
              <OfficeMap list={list} feed={feedNow} selected={selected} onPick={setSelected} />
            )}
          </div>
          <div className="office__side">
            {selected !== null && <AgentPanel key={selected} id={selected} />}
            <AwayCard />
            <EngineMeters />
            <LiveStrip list={list} feed={feedNow} onPick={setSelected} />
            {selected === null && <Empty>выбери агента на карте</Empty>}
          </div>
        </div>
      )}
    </div>
  );
}

export default defineUi({
  id: 'agents',
  title: ru.nav.agents,
  sigil: 'spade',
  Screen: AgentsScreen,
});
