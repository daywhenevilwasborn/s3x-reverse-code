import { useMemo, useState } from 'react';
import { Button } from '@renderer/components/ui';
import { api } from '@renderer/lib/api';
import { cx } from '@renderer/lib/cx';
import { useQuery } from '@renderer/lib/use-query';
import { notify } from '@renderer/store/ui';
import { pluralRu } from '@shared/text';
import { agentsContract, type AgentEvent } from '../contract';
import { summarize } from '../run/trace';
import { uiLocale } from '@renderer/i18n/language';

/**
 * The journal of one task: what the agent chose, called and got back, step by step.
 * One line per event; a tool line opens to its arguments and its answer, pretty-printed. The header counts what the
 * run cost: answers from engines, tool calls, failures, tokens, time. Old tasks show what their text
 * still holds; the raw log stays one click away.
 */

const agents = api(agentsContract);

type Filter = 'all' | 'tools' | 'problems';

const MARK: Record<string, string> = { start: '▶', step: '·', engine: '◆', tool: '⚙', say: '✎', wait: '⏳', handoff: '→', result: '✓', error: '!' };

function secs(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} мс`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0).replace('.', ',')} с`;
  const m = Math.floor(ms / 60_000);
  return `${m} мин ${Math.round((ms % 60_000) / 1000)} с`;
}

function time(iso: string): string {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
}

/** JSON reads better indented; anything else stays as it came. */
function pretty(raw: string | undefined): string {
  if (!raw) return '';
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}

/** The arguments in one short line: «query: "…", limit: 5». */
function argsLine(raw: string | undefined): string {
  if (!raw) return '';
  try {
    const v = JSON.parse(raw) as unknown;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const parts = Object.entries(v as Record<string, unknown>).map(([k, x]) => `${k}: ${typeof x === 'string' ? `«${x}»` : JSON.stringify(x)}`);
      const line = parts.join(', ');
      return line.length > 90 ? `${line.slice(0, 89)}…` : line;
    }
  } catch {
    // not JSON: shown as is
  }
  return raw.length > 90 ? `${raw.slice(0, 89)}…` : raw;
}

function copy(text: string): void {
  void navigator.clipboard.writeText(text).then(() => notify('> скопировано'));
}

function Row({ e }: { e: AgentEvent }) {
  const [open, setOpen] = useState(false);
  const m = e.meta ?? null;
  const failed = (e.kind === 'tool' && m?.ok === false) || e.kind === 'error';

  if (e.kind === 'tool' && m?.tool) {
    return (
      <div className={cx('trace__row', 'trace__row--tool', failed && 'trace__row--bad', open && 'trace__row--open')}>
        <button type="button" className="trace__head" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
          <span className="trace__time mono">{time(e.at)}</span>
          <span className="trace__mark">{MARK.tool}</span>
          <span className="trace__tool mono">{m.tool}</span>
          <span className="trace__args">{argsLine(m.args)}</span>
          <span className="trace__meta">
            {failed && <span className="trace__err">ошибка</span>}
            {typeof m.ms === 'number' && <span className="mono">{secs(m.ms)}</span>}
            <span className="trace__chev">{open ? '▴' : '▾'}</span>
          </span>
        </button>
        {open && (
          <div className="trace__body">
            <div className="trace__part">
              <div className="trace__label">
                аргументы <button type="button" className="trace__copy" onClick={() => copy(m.args ?? '')}>копировать</button>
              </div>
              <pre className="trace__pre">{pretty(m.args) || '—'}</pre>
            </div>
            <div className="trace__part">
              <div className="trace__label">
                ответ инструмента <button type="button" className="trace__copy" onClick={() => copy(m.result ?? '')}>копировать</button>
              </div>
              <pre className="trace__pre">{pretty(m.result) || '—'}</pre>
            </div>
          </div>
        )}
      </div>
    );
  }

  if (e.kind === 'engine' && m?.engine) {
    return (
      <div className="trace__row trace__row--engine">
        <div className="trace__head trace__head--flat">
          <span className="trace__time mono">{time(e.at)}</span>
          <span className="trace__mark">{MARK.engine}</span>
          <span className="trace__text">
            {m.step ? <b>шаг {m.step} · </b> : null}
            {m.engine}
            {m.model ? <span className="trace__dim"> · {m.model}</span> : null}
          </span>
          <span className="trace__meta">
            {typeof m.tokens === 'number' && <span className="mono">{m.tokens.toLocaleString(uiLocale())} ток.</span>}
            {typeof m.ms === 'number' && <span className="mono">{secs(m.ms)}</span>}
          </span>
        </div>
      </div>
    );
  }

  return (
    <div className={cx('trace__row', `trace__row--${e.kind}`, failed && 'trace__row--bad')}>
      <div className="trace__head trace__head--flat">
        <span className="trace__time mono">{time(e.at)}</span>
        <span className="trace__mark">{MARK[e.kind] ?? '·'}</span>
        <span className="trace__text">
          {e.kind === 'handoff' && e.peerName ? <i>→ {e.peerName}: </i> : null}
          {e.text}
        </span>
      </div>
    </div>
  );
}

export function TaskTrace({ taskId, log }: { taskId: number; log: string }) {
  const trace = useQuery(() => agents.trace({ taskId }), [taskId], ['agents']);
  const [filter, setFilter] = useState<Filter>('all');
  const [raw, setRaw] = useState(false);
  const events = useMemo(() => trace.data ?? [], [trace.data]);
  const sum = useMemo(() => summarize(events), [events]);
  const shown = useMemo(
    () =>
      events.filter((e) =>
        filter === 'tools' ? e.kind === 'tool' : filter === 'problems' ? e.kind === 'error' || e.kind === 'wait' || (e.kind === 'tool' && e.meta?.ok === false) : true,
      ),
    [events, filter],
  );

  if (events.length === 0) return log ? <pre className="taskcard__log">{log}</pre> : null;

  return (
    <div className="trace">
      <div className="trace__sum">
        <span>
          <b>{sum.calls}</b> {pluralRu(sum.calls, 'ответ движка', 'ответа движков', 'ответов движков')}
        </span>
        <span>
          <b>{sum.tools}</b> {pluralRu(sum.tools, 'вызов инструмента', 'вызова инструментов', 'вызовов инструментов')}
        </span>
        <span className={cx(sum.failed > 0 && 'trace__sum--bad')}>
          <b>{sum.failed}</b> {pluralRu(sum.failed, 'ошибка', 'ошибки', 'ошибок')}
        </span>
        {sum.tokens > 0 && (
          <span>
            <b>{sum.tokens.toLocaleString(uiLocale())}</b> {pluralRu(sum.tokens, 'токен', 'токена', 'токенов')}
          </span>
        )}
        {sum.span > 0 && (
          <span>
            <b>{secs(sum.span)}</b> всего
            {sum.engineMs + sum.toolMs > 0 && <span className="trace__dim"> · движки {secs(sum.engineMs)} · инструменты {secs(sum.toolMs)}</span>}
          </span>
        )}
      </div>
      <div className="trace__bar">
        <Button small variant={filter === 'all' ? 'primary' : 'ghost'} onClick={() => setFilter('all')}>все шаги</Button>
        <Button small variant={filter === 'tools' ? 'primary' : 'ghost'} onClick={() => setFilter('tools')}>инструменты</Button>
        <Button small variant={filter === 'problems' ? 'primary' : 'ghost'} onClick={() => setFilter('problems')}>сбои и ожидания</Button>
        <span className="trace__grow" />
        <Button small variant="ghost" onClick={() => setRaw((v) => !v)}>{raw ? 'журнал' : 'сырой лог'}</Button>
      </div>
      {raw ? (
        <pre className="taskcard__log">{log}</pre>
      ) : (
        <div className="trace__list">
          {shown.map((e) => (
            <Row key={e.id} e={e} />
          ))}
          {shown.length === 0 && <div className="trace__none">{filter === 'problems' ? 'сбоев не было' : 'инструментов в этой задаче не вызывали'}</div>}
        </div>
      )}
    </div>
  );
}
