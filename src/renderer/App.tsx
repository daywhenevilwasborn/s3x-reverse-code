import { windowContract } from '@shared/contracts/core';
import { WindowEdges } from './components/WindowEdges';
import { startGlint } from './lib/glint';
import { AmbientField } from './components/AmbientField';
import { CosmosField } from './components/CosmosField';
import { TitleGate } from './components/Title/TitleGate';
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
import { setLiveControlsMotion } from './lib/live-controls';
import { startLiveGlass } from './lib/live-glass';
import { startScrollingFlag } from './lib/scrolling';
import { useLiveControlsOn } from './lib/use-live-control';
import { pulseFor } from './lib/pulses';
import { setChromeScrollbars } from './lib/chrome-scrollbars';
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
  // F11: full screen, as in programs and games (27.11)
  useEffect(() => {
    const f11 = (e: KeyboardEvent) => {
      if (e.key !== 'F11' || e.repeat) return;
      e.preventDefault();
      void api(windowContract)
        .toggleFullScreen()
        .then((m) => useApp.getState().setMaximized(m))
        .catch(() => undefined);
    };
    window.addEventListener('keydown', f11);
    return () => window.removeEventListener('keydown', f11);
  }, []);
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
  const maximized = useApp((s) => s.maximized);
  const plates = useApp((s) => s.settings?.app.plates ?? 'live');
  const controls = useApp((s) => s.settings?.app.controls ?? 'live');

  useEffect(() => {
    if (!bridgeAvailable()) return;
    void useApp.getState().init();
    void loadTheme();
  }, []);
  const screen = useNav((s) => s.screen);
  const accent = uiModule(screen)?.sigil ?? 'spade';
  const dockOpen = useDock((s) => s.open);

  // the glass inside the conversation panels and the pickers, drawn live with the live controls on (lib/live-glass.ts)
  useEffect(() => startScrollingFlag(), []);
  const liveControlsOn = useLiveControlsOn();
  useEffect(() => (liveControlsOn ? startLiveGlass() : undefined), [liveControlsOn]);
  useEffect(() => {
    setReducedMotion(reducedMotion);
    setLiveControlsMotion(() => reducedMotion);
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
    setChromeScrollbars(skin !== 'classic');
  }, [skin]);
  useEffect(() => (skin === 'classic' ? undefined : startGlint()), [skin]);
  // in the background (another window has the focus) the decoration rests: looping animations pause
  // and the orb draws less often (PresenceOrb); back in REVERSE everything moves again
  useEffect(() => {
    const root = document.documentElement;
    // only the endless loops rest: a one-off animation (a screen coming in, a panel opening) runs to its end, else a
    // screen switched while REVERSE was in the background stayed invisible until it got the focus back (26.11)
    const rest = () => {
      for (const a of document.getAnimations()) if (a.effect?.getTiming().iterations === Infinity && a.playState === 'running') a.pause();
    };
    let tick = 0;
    const set = () => {
      const on = document.hasFocus();
      root.dataset.focus = on ? 'on' : 'off';
      clearInterval(tick);
      if (on) {
        for (const a of document.getAnimations()) if (a.playState === 'paused' && a.effect?.getTiming().iterations === Infinity) a.play();
      } else {
        rest();
        // loops that start while in the background rest too
        tick = window.setInterval(rest, 2000);
      }
    };
    set();
    window.addEventListener('focus', set);
    window.addEventListener('blur', set);
    return () => {
      clearInterval(tick);
      window.removeEventListener('focus', set);
      window.removeEventListener('blur', set);
    };
  }, []);
  useEffect(() => {
    document.documentElement.dataset.plates = plates;
  }, [plates]);
  useEffect(() => {
    document.documentElement.dataset.controls = controls;
  }, [controls]);
  // maximized, the chrome-thin panel drops its margin and fills the screen edge to edge
  useEffect(() => {
    if (maximized) document.documentElement.dataset.max = '';
    else delete document.documentElement.dataset.max;
  }, [maximized]);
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
  // the title screen (27.11): over everything from the first frame, its bar filling with the real start
  if (!ready) return <TitleGate ready={false} />;
  return (
    <div className={cx('shell', dockOpen && 'shell--dock')} data-accent={accent}>
      {/* inside the shell's own stacking, so the window's chrome frame can lie over it (title.css) */}
      <TitleGate ready />
      {/* one world (26.11): living space under the whole window, menu, bars and screens alike */}
      {skin !== 'classic' && <CosmosField />}
      <Titlebar />
      <SideNav />
      <main className="main">
        {/* the classic skin keeps the silver dust; the chrome skin's space lies under the whole window (below) */}
        {skin === 'classic' && <AmbientField />}
        <ActiveScreen />
      </main>
      <StatusBar />
      {skin === 'chrome-thin' && !maximized && <WindowEdges />}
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
