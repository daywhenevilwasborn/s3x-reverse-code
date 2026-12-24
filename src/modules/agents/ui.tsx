import { useMemo, useRef, useState } from 'react';
import { Button, Empty, ScreenHeader, Tabs } from '@renderer/components/ui';
import { ru } from '@renderer/i18n/ru';
import { cx } from '@renderer/lib/cx';
import { useQuery } from '@renderer/lib/use-query';
import { defineUi } from '@renderer/module-types';
import { useSwapIn } from '@renderer/lib/swap';
import type { ScreenProps } from '@renderer/module-types';
import { LlivelScreen } from './screens/LlivelScreen';
import { Cathedral } from './cathedral/Cathedral';
import './agents.css';
import { QualityTab } from './screens/QualityTab';
import { useArrival } from '@renderer/lib/use-changed';
import { agents, run } from './screens/office-parts';
import { doingNow, OfficeMap } from './screens/OfficeMap';
import { EngineMeters, LiveStrip, TwitchColumn, AwayCard, PipelinesTab, ReportWall, FeedTab } from './screens/OfficeFeed';
import { AgentPanel, Board } from './screens/AgentCards';
import { Engines } from './screens/EnginesTab';
import { Mail } from './screens/MailTab';

/** which picture of the office the owner looked at last: the flat map or the cathedral */
const OFFICE_VIEW_KEY = 'reverse.office.view';

function AgentsScreen({ params }: ScreenProps) {
  const [tab, setTab] = useState<'llivel' | 'office' | 'pipes' | 'wall' | 'feed' | 'board' | 'quality' | 'engines' | 'mail'>('llivel');
  const [selected, setSelected] = useState<number | null>(null);
  // another screen can open an agent here (the front office's «в офис →»): the office tab with that agent picked
  if (useArrival(params)) {
    if (params.id) {
      setTab('office');
      setSelected(params.id);
    } else if (params.tab === 'pipes' || params.tab === 'office' || params.tab === 'quality') setTab(params.tab);
  }
  const overview = useQuery(() => agents.overview(), [], ['agents']);
  const list = useMemo(() => overview.data ?? [], [overview.data]);
  const recent = useQuery(() => agents.feed({ limit: 120 }), [], ['agents']);
  const paused = useQuery(() => agents.paused(), [], ['agents']);
  const feedNow = useMemo(() => recent.data ?? [], [recent.data]);
  const waiting = list.reduce((n, a) => n + a.waitingOwner, 0);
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
  // map ⇄ cathedral: the other view comes in from its side too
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
