import { useCallback, useState } from 'react';
import { toDayKey } from '@shared/dates';
import type { ViewNode } from '@shared/graph';
import type { DashboardCounter, DeadlineItem } from '@shared/types';
import { settingsContract } from '@modules/settings/contract';
import { ArchetypeIcon } from '@renderer/components/glyphs';
import { webglAvailable } from '@renderer/components/Eye/eye-mesh';
import { Breadcrumbs, Index, Scene, useUniverseKeys, useUniverseView, type UniverseApi } from '@renderer/components/Universe/Universe';
import { Button, Empty, LogLine, Meter, Panel, ScreenHeader } from '@renderer/components/ui';
import { ru } from '@renderer/i18n/ru';
import { api } from '@renderer/lib/api';
import { cx } from '@renderer/lib/cx';
import { formatDay, formatLongDay, formatTime, isOverdue, relativeDay, todayKey } from '@renderer/lib/format';
import { openTarget } from '@renderer/lib/navigate';
import { useQuery } from '@renderer/lib/use-query';
import { defineUi } from '@renderer/module-types';
import { useApp } from '@renderer/store/app';
import { useNav } from '@renderer/store/nav';
import { notify } from '@renderer/store/ui';
import { dashboardContract } from './contract';
import { useChanged } from '@renderer/lib/use-changed';

const dashboard = api(dashboardContract);
const settingsApi = api(settingsContract);

const ORDER = ['leads.writableUs', 'leads.toContact', 'leads.followUpsDue', 'actions.pending', 'tasks.open', 'signals.unread', 'gigs.fresh', 'site.newUsers'];

/** Counters as one quiet line of numbers; every one still opens its screen. */
function CounterLine({ counters }: { counters: DashboardCounter[] }) {
  return (
    <div className="counterline">
      {counters.map((c) => (
        <button key={c.id} type="button" className={cx('counterline__item', c.tone === 'warn' && c.value > 0 && 'is-warn')} onClick={() => c.target && openTarget(c.target)}>
          <b>{c.value}</b>
          <span>{ru.dashboard.counters[c.id] ?? c.id}</span>
        </button>
      ))}
    </div>
  );
}

function DeadlineRow({ item, today }: { item: DeadlineItem; today: string }) {
  return (
    <div className={cx('deadline', isOverdue(item.due, today) && 'deadline--overdue')} role="button" onClick={() => openTarget(item.target)}>
      <span className="deadline__day">{relativeDay(item.due, today)}</span>
      <span className="deadline__kind">{ru.dashboard.kinds[item.kind] ?? item.kind}</span>
      <span className="deadline__title">{item.title}</span>
      <span className="dim mono">{item.time ?? ''}</span>
    </div>
  );
}

/** Where an entity lives: opening it from the list jumps to its module. */
function openNode(node: ViewNode): void {
  const ref = Number(node.id.split(':')[1]);
  if (node.type === 'lead') useNav.getState().go('leads', { id: ref });
  else if (node.type === 'project') useNav.getState().go('projects', { id: ref });
  else if (node.type === 'task') useNav.getState().go('tasks', { id: ref });
  else if (node.type === 'signal') useNav.getState().go('signals', { tab: 'inbox' });
}

/** The same data as the scene, dense: used when WebGL is missing, motion is reduced, or by choice. */
function ListView({ api: u }: { api: UniverseApi }) {
  const [cursor, setCursor] = useState(0);
  const nodes = u.view.nodes;
  if (useChanged(nodes.length)) setCursor(0);
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setCursor((c) => Math.min(nodes.length - 1, c + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setCursor((c) => Math.max(0, c - 1));
    } else if (e.key === 'Enter') {
      const n = nodes[cursor];
      if (n) (n.type === 'cluster' ? u.descend(n.id) : openNode(n));
    }
  };
  if (nodes.length === 0) return <Empty>{ru.universe.nothing}</Empty>;
  return (
    <table className="table table--keys" tabIndex={0} onKeyDown={onKey}>
      <thead>
        <tr>
          <th style={{ width: 70 }}>{ru.universe.columns.code}</th>
          <th>{ru.universe.columns.name}</th>
          <th style={{ width: 120 }}>{ru.universe.columns.state}</th>
          <th>{ru.universe.columns.anomaly}</th>
        </tr>
      </thead>
      <tbody>
        {nodes.map((n, i) => (
          <tr key={n.id} className={cx(i === cursor && 'is-cursor')} onClick={() => (n.type === 'cluster' ? u.descend(n.id) : openNode(n))} onDoubleClick={() => u.descend(n.id)}>
            <td className="mono">
              <ArchetypeIcon kind={n.kind} size={13} /> {n.code}
            </td>
            <td>{n.type === 'cluster' ? `${ru.universe.typesPlural[n.state] ?? n.state} · ${n.count}` : n.label}</td>
            <td className="mono dim">{n.state}</td>
            <td className={cx('mono', n.anomaly && 'glitch')}>{n.anomaly ?? ''}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function DashboardScreen() {
  const summary = useQuery(() => dashboard.summary(), [], ['*']);
  const settings = useApp((s) => s.settings);
  const direction = settings?.reverse.direction ?? '';
  const listSetting = settings?.reverse.listView ?? false;
  const [draft, setDraft] = useState(direction);
  const [hot, setHot] = useState<string | null>(null);
  const [glFailed, setGlFailed] = useState(false);
  const u = useUniverseView(direction);
  const reduced = typeof matchMedia === 'function' && (matchMedia('(prefers-reduced-motion: reduce)').matches || settings?.app.reducedMotion === true);
  const sceneOk = webglAvailable() && !reduced && !glFailed;
  const asList = listSetting || !sceneOk;

  if (useChanged(direction)) setDraft(direction);
  useUniverseKeys(u, u.graph, hot, setHot, !asList);

  const saveDirection = useCallback(async () => {
    if (draft.trim() === direction) return;
    try {
      const next = await settingsApi.update({ section: 'reverse', patch: { direction: draft.trim() } });
      useApp.getState().setSettings(next);
    } catch {
      notify(ru.common.error('direction'), 'warn');
    }
  }, [draft, direction]);

  const toggleList = async () => {
    try {
      useApp.getState().setSettings(await settingsApi.update({ section: 'reverse', patch: { listView: !listSetting } }));
    } catch {
      notify(ru.common.error('settings'), 'warn');
    }
  };

  const data = summary.data;
  const today = data?.today ?? todayKey();
  const counters = [...(data?.counters ?? [])].sort((a, b) => (ORDER.indexOf(a.id) < 0 ? 99 : ORDER.indexOf(a.id)) - (ORDER.indexOf(b.id) < 0 ? 99 : ORDER.indexOf(b.id)));
  const meters = (data?.meters ?? []).filter((m) => m.module === 'leads');
  const v = u.view;

  return (
    <div className="screen universe">
      <ScreenHeader
        title={ru.universe.title}
        meta={formatLongDay(today)}
        actions={
          <>
            <label className="dirline">
              <span>{ru.universe.directionLabel}</span>
              <input
                className="dirline__input"
                value={draft}
                placeholder={ru.universe.directionPlaceholder}
                title={ru.universe.directionHint}
                spellCheck={false}
                maxLength={120}
                onChange={(e) => setDraft(e.target.value)}
                onBlur={() => void saveDirection()}
                onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
              />
            </label>
            <Button small variant="ghost" onClick={() => void toggleList()} disabled={!sceneOk && !listSetting} title={sceneOk ? undefined : ru.universe.noWebgl}>
              {asList ? ru.universe.sceneView : ru.universe.listView}
            </Button>
          </>
        }
      />
      <div className="universe__top">
        <Breadcrumbs graph={u.graph} stack={u.stack} onTo={(depth) => { for (let i = u.stack.length; i > depth; i -= 1) u.up(); }} />
        <CounterLine counters={counters} />
      </div>
      {asList ? (
        <div className="universe__list">
          {!sceneOk && <div className="dim mono universe__note">{reduced ? ru.universe.reducedMotion : ru.universe.noWebgl}</div>}
          <div className="universe__listgrid">
            <div className="screen__body screen__body--flush">
              <ListView api={u} />
            </div>
            <div className="universe__side">
              {meters.length > 0 && (
                <Panel title={ru.dashboard.outreach}>
                  <div className="stack stack--tight">
                    {meters.map((m) => (
                      <Meter key={m.id} label={ru.enums.leadChannel[m.label] ?? m.label} value={m.value} max={m.max} />
                    ))}
                  </div>
                </Panel>
              )}
              <Panel title={ru.dashboard.deadlines}>
                {data?.deadlines.length ? data.deadlines.slice(0, 14).map((item) => <DeadlineRow key={`${item.module}:${item.kind}:${item.id}`} item={item} today={today} />) : <Empty>{ru.dashboard.noDeadlines}</Empty>}
              </Panel>
              <Panel
                title={ru.dashboard.activity}
                actions={
                  <Button small variant="ghost" onClick={() => useNav.getState().go('journal')}>
                    {ru.journal.all}
                  </Button>
                }
              >
                {data?.activity.length ? (
                  data.activity.slice(0, 12).map((entry) => {
                    const day = toDayKey(new Date(entry.at));
                    return (
                      <LogLine key={entry.id} time={day === today ? formatTime(entry.at) : formatDay(day)}>
                        &gt; {ru.activity[entry.kind]?.(entry.params) ?? entry.kind}
                      </LogLine>
                    );
                  })
                ) : (
                  <Empty>{ru.dashboard.noActivity}</Empty>
                )}
              </Panel>
            </div>
          </div>
        </div>
      ) : (
        <div className="universe__body">
          <Scene view={v} api={u} hot={hot} onHot={setHot} onFail={() => setGlFailed(true)} />
          <div className="readout-left">
            <div>
              {ru.universe.fragments}
              <b>{v.fragments}</b>
            </div>
            <div>
              {ru.universe.bound}
              <b>{v.bound}</b>
            </div>
            <div>
              {ru.universe.state}
              <b className={cx(v.fault && 'is-fault')}>{v.fault ? ru.universe.fault : ru.universe.stable}</b>
            </div>
          </div>
          <Index view={v} hot={hot} onHover={setHot} onPick={(id) => { u.descend(id); setHot(null); }} />
          {v.nodes.length === 0 && <div className="universe__empty">{ru.universe.nothing}</div>}
        </div>
      )}
    </div>
  );
}

export default defineUi({ id: 'dashboard', title: ru.nav.dashboard, sigil: 'spade', Screen: DashboardScreen });
