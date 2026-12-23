import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button, Input } from '@renderer/components/ui';
import { cx } from '@renderer/lib/cx';
import { levelOf } from '../cardinal/levels';
import { type AgentEvent, type AgentInfo, type Department } from '../contract';
import { DEPARTMENT_INFO } from '../run/roster';
import { useLatest } from '@renderer/lib/use-latest';
import { mark, KIND_MARK } from './office-parts';
import { tr } from '@renderer/i18n/language';

// The flat map of the office: one room per department along the loop, agents as dots, live hand-offs as links; pan and zoom.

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
  // Pulse, the memecoin market: the top right corner, across from the front office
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

/** Latest event per agent that is working right now: what it is doing. */
export function doingNow(list: AgentInfo[], feed: AgentEvent[]): Map<number, AgentEvent> {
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

function AgentDot({ agent, x, y, selected, onPick, doing }: { agent: AgentInfo; x: number; y: number; selected: boolean; onPick: () => void; doing?: AgentEvent | undefined }) {
  const queued = agent.open - agent.waiting - agent.running;
  const state = agent.running > 0 ? 'running' : agent.waitingOwner > 0 ? 'waiting' : queued > 0 ? 'queued' : 'idle';
  const lv = levelOf(agent);
  const name = tr(agent.name);
  return (
    <g className={cx('agent', `agent--${state}`, selected && 'agent--selected')} transform={`translate(${x} ${y})`} onClick={onPick}>
      <title>{`${agent.name}: ${agent.role} · ⟡${lv.layer.code} ${lv.title} · ${lv.xp} XP`}</title>
      <circle className="agent__dot" r={17} />
      <circle className="agent__xp" r={21} pathLength={100} strokeDasharray={`${Math.round((lv.into / lv.span) * 100)} 100`} transform="rotate(-90)" />
      <text className="agent__mark">{mark(agent.name)}</text>
      <text className="agent__lv" x={15} y={-13}>{lv.level}</text>
      <text className="agent__name" y={32}>
        {name.length > 13 ? `${name.slice(0, 12)}…` : name}
      </text>
      {doing && (
        <text className="agent__doing" y={44}>
          {`${KIND_MARK[doing.kind] ?? '·'} ${tr(doing.text).slice(0, 26)}`}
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
export const frame = (cx: number, cy: number, width: number, height: number): View => {
  const w = Math.max(MIN_W, Math.max(width, (height / H) * W) * 1.18);
  return clampView({ w, h: (w / W) * H, x: cx - w / 2, y: cy - ((w / W) * H) / 2 });
};

export function OfficeMap({ list, feed, selected, onPick }: { list: AgentInfo[]; feed: AgentEvent[]; selected: number | null; onPick: (id: number) => void }) {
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
  const viewRef = useLatest(view);
  const anim = useRef(0);
  const drag = useRef<{ x: number; y: number; vx: number; vy: number; moved: boolean } | null>(null);
  const [dragging, setDragging] = useState(false);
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
  }, [viewRef]);

  const zoomAt = useCallback((factor: number, px = 0.5, py = 0.5) => {
    const v = viewRef.current;
    const w = Math.min(W, Math.max(MIN_W, v.w * factor));
    const h = (w / W) * H;
    setView(clampView({ w, h, x: v.x + (v.w - w) * px, y: v.y + (v.h - h) * py }));
  }, [viewRef]);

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
    if (!d.moved && Math.abs(e.clientX - d.x) + Math.abs(e.clientY - d.y) > 3) {
      d.moved = true;
      setDragging(true);
    }
    if (d.moved) setView(clampView({ ...v, x: d.vx - dx, y: d.vy - dy }));
  };
  const onPointerUp = () => {
    drag.current = null;
    setDragging(false);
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
        className={cx('officemap', dragging && 'officemap--drag')}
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

