import { AmbientField } from './components/AmbientField';
import { setUiLanguage } from '@renderer/lib/live-translate';
import { useEffect, useState } from 'react';
import { settingsContract } from '@modules/settings/contract';
import { CommandPalette } from './components/CommandPalette';
import { eyeDriver } from './components/Eye/driver';
import { EyeDock } from './components/EyeDock';
import { ReportStage } from './components/ReportStage';
import { PresenceLayer } from './components/PresenceLayer';
import { BrowserPanel } from './components/BrowserPanel';
import { VoiceHud } from './components/VoiceHud';
import { JobsTray } from './components/JobsTray';
import { SessionDock } from './components/SessionDock';
import { Notices } from './components/Notices';
import { PendingDrawer } from './components/PendingDrawer';
import { ScreenBoundary } from './components/ScreenBoundary';
import { QuickAdd } from './components/QuickAdd';
import { ARCHIVED_SCREENS, SideNav } from './components/SideNav';
import { Frame, StatusBar } from './components/StatusBar';
import { Titlebar } from './components/Titlebar';
import { ru } from './i18n/ru';
import { api, bridgeAvailable } from './lib/api';
import { runBoot } from './lib/boot';
import { startDemoPulses } from './lib/demo-pulses';
import { cx } from './lib/cx';
import { useDeskEvent } from './lib/events';
import { ModuleSigil } from './lib/module-context';
import { applyTheme, setReducedMotion } from './lib/theme';
import { pulseFor } from './lib/pulses';
import { transitionDirection, type TransitionDirection } from './lib/transition';
import { uiModule, uiModules } from './modules';
import { useApp } from './store/app';
import { useDock } from './store/dock';
import { useNav } from './store/nav';
import { useEye } from './store/eye';
import { syslog } from './store/syslog';
import { notify, useUi } from './store/ui';
import { emitPulse, useUniverse } from './store/universe';

const settingsApi = api(settingsContract);

async function loadTheme(): Promise<void> {
  try {
    applyTheme(await settingsApi.theme());
  } catch {
    applyTheme({});
  }
}

let universeTimer: ReturnType<typeof setTimeout> | null = null;
/** The graph reloads shortly after data changed (many changes arrive in bursts). */
function scheduleUniverseLoad(): void {
  if (universeTimer) clearTimeout(universeTimer);
  universeTimer = setTimeout(() => void useUniverse.getState().load(), 250);
}

/** The Eye turns to alert while an anomaly exists, and says so once per anomaly. */
function useAnomalyWatch(): void {
  const graph = useUniverse((s) => s.graph);
  const ready = useApp((s) => s.ready);
  useEffect(() => {
    if (!ready || !graph) return;
    const anomalies = graph.nodes.filter((n) => n.anomaly);
    const eye = useEye.getState();
    if (anomalies.length > 0) {
      if (eye.state === 'idle') eye.setState('alert');
      const key = anomalies.map((n) => n.id).join(',');
      if (key !== lastAnomalyKey) {
        lastAnomalyKey = key;
        const first = anomalies[0]!;
        syslog(`anomaly: ${first.anomaly} · ${first.code}`, 'glitch');
      }
    } else {
      lastAnomalyKey = '';
      if (eye.state === 'alert') eye.setState('idle');
    }
  }, [graph, ready]);
}
let lastAnomalyKey = '';

/** Main-process events → stores. */
function useGlobalEvents(): void {
  useDeskEvent((event) => {
    const app = useApp.getState();
    switch (event.type) {
      case 'actions:changed':
        if (event.pending > app.pending) useDock.getState().markUnread();
        useApp.setState({ pending: event.pending });
        break;
      case 'signals:received':
        app.signalArrived();
        syslog(event.count > 1 ? `${ru.log.signal} · ${event.count}` : ru.log.signal, 'hot');
        void app.refreshCounts();
        break;
      case 'activity:added': {
        if (event.kind === 'eye.did') {
          syslog(ru.dock.did(String(event.params['title'] ?? '')), 'hot');
          useDock.getState().markUnread();
        }
        const graph = useUniverse.getState().graph;
        const pulse = graph ? pulseFor(graph, event) : null;
        if (pulse) {
          syslog(pulse.text, pulse.tone === 'plain' ? 'plain' : pulse.tone);
          emitPulse(pulse);
        }
        break;
      }
      case 'data:changed':
        if (['leads', 'projects', 'tasks', 'signals', 'dashboard', 'activity'].includes(event.namespace)) scheduleUniverseLoad();
        if (['leads', 'signals', 'settings', 'actions'].includes(event.namespace)) void app.refreshCounts();
        if (event.namespace === 'settings') {
          void app.reloadSettings();
          void app.reloadProvider();
        }
        break;
      case 'nav:goto':
        if (event.target.screen === 'pending') useUi.getState().setPending(true);
        else
          useNav.getState().go(event.target.screen, {
            ...(event.target.id !== undefined ? { id: event.target.id } : {}),
            ...(event.target.tab ? { tab: event.target.tab } : {}),
          });
        break;
      case 'window:state':
        app.setMaximized(event.maximized);
        break;
      case 'theme:changed':
        void loadTheme();
        break;
      case 'app:notice':
        notify(event.text, event.tone);
        break;
    }
  });
}

/** Ctrl+K palette, Ctrl+N quick add, Ctrl+1…9 screens. */
function useHotkeys(): void {
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const key = e.key.toLowerCase();
      const ui = useUi.getState();
      if (key === 'k' || key === 'л') {
        e.preventDefault();
        ui.setPalette(!ui.palette);
      } else if (key === 'j' || key === 'о') {
        e.preventDefault();
        useDock.getState().toggle();
      } else if (key === 'n' || key === 'т') {
        e.preventDefault();
        ui.setQuickAdd(ui.quickAdd ? null : 'task');
      } else if (/^[1-9]$/.test(e.key)) {
        const hidden = useApp.getState().settings?.reverse.hiddenModules ?? [];
        const module = uiModules.filter((m) => !hidden.includes(m.id) && !ARCHIVED_SCREENS.includes(m.id))[Number(e.key) - 1];
        if (module) {
          e.preventDefault();
          useNav.getState().go(module.id);
        }
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);
  // a step back like in a browser: Alt+← or the mouse's side button (not while typing in a field)
  useEffect(() => {
    const typing = (t: EventTarget | null) => t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
    const onKey = (e: KeyboardEvent) => {
      if (e.altKey && e.key === 'ArrowLeft' && !typing(e.target)) {
        e.preventDefault();
        useNav.getState().back();
      }
    };
    const onMouse = (e: MouseEvent) => {
      if (e.button === 3) {
        e.preventDefault();
        useNav.getState().back();
      }
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('mouseup', onMouse);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('mouseup', onMouse);
    };
  }, []);
}

const ORDER = uiModules.map((m) => m.id);

/** The active screen; entering it slides from its place in the nav order (deeper = from the right). */
function ActiveScreen() {
  const screen = useNav((s) => s.screen);
  const params = useNav((s) => s.params);
  const [stage, setStage] = useState<{ shown: string; direction: TransitionDirection }>({ shown: screen, direction: 'none' });
  if (stage.shown !== screen) setStage({ shown: screen, direction: transitionDirection(ORDER, stage.shown, screen) });
  useEffect(() => {
    if (screen === 'pending') {
      useUi.getState().setPending(true);
      useNav.getState().go('dashboard');
    }
  }, [screen]);
  const module = uiModule(screen) ?? uiModules[0];
  if (!module) return null;
  const Screen = module.Screen;
  return (
    <div key={module.id} className={cx('stage', `stage--${stage.direction}`)}>
      <ModuleSigil.Provider value={module.sigil}>
        <ScreenBoundary resetKey={module.id}>
          <Screen params={params} />
        </ScreenBoundary>
      </ModuleSigil.Provider>
      {stage.direction !== 'none' && <span className="stage__sweep" aria-hidden="true" />}
    </div>
  );
}

export function App() {
  const ready = useApp((s) => s.ready);
  const bridgeError = useApp((s) => s.bridgeError);
  const reducedMotion = useApp((s) => s.settings?.app.reducedMotion ?? false);
  const skin = useApp((s) => s.settings?.app.skin ?? 'chrome');
  const uiLang = useApp((s) => s.settings?.app.uiLanguage ?? 'ru');

  useEffect(() => {
    if (!bridgeAvailable()) return;
    void useApp.getState().init();
    void loadTheme();
  }, []);
  const screen = useNav((s) => s.screen);
  const accent = uiModule(screen)?.sigil ?? 'spade';
  const dockOpen = useDock((s) => s.open);

  useEffect(() => {
    setReducedMotion(reducedMotion);
    eyeDriver.refreshMotion();
  }, [reducedMotion]);
  useEffect(() => (ready ? runBoot() : undefined), [ready]);
  // the chrome skin is a stylesheet scoped to this attribute, so switching it back is one attribute away
  useEffect(() => {
    const root = document.documentElement;
    if (skin === 'classic') {
      delete root.dataset.skin;
      delete root.dataset.frame;
    } else {
      root.dataset.skin = 'chrome';
      root.dataset.frame = skin === 'chrome-thin' ? 'thin' : 'object';
    }
  }, [skin]);
  useEffect(() => setUiLanguage(uiLang), [uiLang, ready]);
  useEffect(() => {
    if (!ready) return;
    void useUniverse.getState().load();
    return startDemoPulses();
  }, [ready]);
  useAnomalyWatch();
  useGlobalEvents();
  useHotkeys();

  if (!bridgeAvailable() || bridgeError) return <div className="fatal">{ru.shell.noBridge}</div>;
  if (!ready) return <div className="fatal">{ru.common.loading}</div>;
  return (
    <div className={cx('shell', dockOpen && 'shell--dock')} data-accent={accent}>
      <Titlebar />
      <SideNav />
      <main className="main">
        <AmbientField />
        <ActiveScreen />
      </main>
      <StatusBar />
      <EyeDock />
      <VoiceHud />
      <ReportStage />
      <BrowserPanel />
      <PresenceLayer />
      <Frame />
      <CommandPalette />
      <QuickAdd />
      <PendingDrawer />
      <JobsTray />
      <SessionDock />
      <Notices />
    </div>
  );
}
