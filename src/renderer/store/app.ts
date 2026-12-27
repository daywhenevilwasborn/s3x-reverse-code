import { create } from 'zustand';
import { actionsContract, appContract } from '@shared/contracts/core';
import type { Settings } from '@shared/settings';
import type { AppInfo } from '@shared/types';
import { altarContract } from '@modules/altar/contract';
import { leadsContract } from '@modules/leads/contract';
import { settingsContract } from '@modules/settings/contract';
import { signalsContract } from '@modules/signals/contract';
import { systemContract } from '@modules/system/contract';
import { api } from '../lib/api';
import { loadUiLanguage } from '../i18n/language';

const appApi = api(appContract);
const actionsApi = api(actionsContract);
const settingsApi = api(settingsContract);
const altarApi = api(altarContract);
const leadsApi = api(leadsContract);
const signalsApi = api(signalsContract);
const systemApi = api(systemContract);

interface AppState {
  ready: boolean;
  bridgeError: boolean;
  /** module ids active in the main process */
  modules: string[];
  info: AppInfo | null;
  settings: Settings | null;
  pending: number;
  unread: number;
  /** everything on the Altar that waits for the owner's word */
  waiting: number;
  contactable: number;
  /** today's outreach usage over all channels (the cycle bar) */
  cycle: { sent: number; limit: number };
  /** short provider label for the spec lines: `mock` or the model id */
  provider: string;
  lastSignalAt: number;
  maximized: boolean;
  restartRequired: boolean;
  init: () => Promise<void>;
  refreshCounts: () => Promise<void>;
  reloadSettings: () => Promise<void>;
  reloadProvider: () => Promise<void>;
  setSettings: (settings: Settings) => void;
  setMaximized: (maximized: boolean) => void;
  signalArrived: () => void;
  requireRestart: () => void;
}

export const useApp = create<AppState>((set, get) => ({
  ready: false,
  bridgeError: false,
  modules: [],
  info: null,
  settings: null,
  pending: 0,
  unread: 0,
  waiting: 0,
  contactable: 0,
  cycle: { sent: 0, limit: 0 },
  provider: '',
  lastSignalAt: 0,
  maximized: false,
  restartRequired: false,

  init: async () => {
    try {
      const [info, modules] = await Promise.all([appApi.info(), appApi.modules()]);
      set({ info, modules });
      if (modules.includes('settings')) {
        const settings = await settingsApi.get();
        // the words come first: the screens write their dates and numbers in this language
        await loadUiLanguage(settings.app.uiLanguage).catch(() => false);
        set({ settings });
      }
      await Promise.all([get().refreshCounts(), get().reloadProvider()]);
      set({ ready: true });
    } catch {
      set({ bridgeError: true, ready: true });
    }
  },

  refreshCounts: async () => {
    const { modules } = get();
    const [pending, unread, outreach, waiting] = await Promise.all([
      actionsApi.pendingCount().catch(() => 0),
      modules.includes('signals') ? signalsApi.list({ unreadOnly: true, limit: 1 }).then((r) => r.unread).catch(() => 0) : Promise.resolve(0),
      modules.includes('leads') ? leadsApi.outreach().catch(() => null) : Promise.resolve(null),
      modules.includes('altar') ? altarApi.board().then((b) => b.counts.altar + b.counts.letter + b.counts.proposal + b.counts.action).catch(() => 0) : Promise.resolve(0),
    ]);
    const cycle = (outreach?.meters ?? []).reduce((acc, m) => ({ sent: acc.sent + m.sent, limit: acc.limit + m.limit }), { sent: 0, limit: 0 });
    set({ pending, unread, waiting, contactable: outreach?.contactable ?? 0, cycle });
  },

  reloadProvider: async () => {
    if (!get().modules.includes('system')) return;
    const info = await systemApi.provider().catch(() => null);
    if (info) set({ provider: info.id === 'mock' ? 'mock' : info.model || info.id });
  },

  reloadSettings: async () => {
    if (get().modules.includes('settings')) set({ settings: await settingsApi.get() });
  },

  setSettings: (settings) => set({ settings }),
  setMaximized: (maximized) => set({ maximized }),
  signalArrived: () => set({ lastSignalAt: Date.now() }),
  requireRestart: () => set({ restartRequired: true }),
}));

