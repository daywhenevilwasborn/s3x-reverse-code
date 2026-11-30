import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DeskEvent } from '@shared/events';
import type { Envelope } from '@shared/ipc';
import type { NavTarget } from '@shared/types';
import { boot } from '@main/core/bootstrap';
import { systemClock } from '@main/core/clock';
import { silentLogger } from '@main/core/logger';
import { fakeCipher } from '@main/core/secrets';
import { openMemoryDatabase } from '@main/db/connection';
import { loadMainModules } from '@main/modules';
import { dataPaths } from '@main/paths';
import { runSchedulerTick } from '@main/scheduler';
import { StubPlatform } from '@main/testing/harness';
import { loadDemoData } from '@modules/settings/main';

/**
 * Web preview backend (dev only, never bundled into the app).
 *
 * Boots the real core and every registered module against an in-memory SQLite database in plain
 * Node, so the renderer can run in a browser (Vite dev server) with a `window.desk` shim that
 * forwards `invoke` here and receives main-process events. Used to check visuals with Playwright:
 * the Electron GUI is not needed. Outbound HTTP always fails (503), secrets use a fake cipher.
 */
export interface PreviewBackend {
  dispatch(channel: unknown, input: unknown): Promise<Envelope<unknown>>;
  onEvent(listener: (event: DeskEvent) => void): () => void;
  tick(): void;
  close(): void;
}

export function startPreviewBackend(options: { demo?: boolean } = {}): PreviewBackend {
  const dir = mkdtempSync(join(tmpdir(), 's3x-preview-'));
  const db = openMemoryDatabase();
  const listeners = new Set<(event: DeskEvent) => void>();
  const emit = (event: DeskEvent) => {
    for (const listener of listeners) listener(event);
  };
  const booted = boot({
    db,
    clock: systemClock,
    paths: dataPaths(dir, dir),
    cipher: fakeCipher,
    log: silentLogger,
    // the custom toast window does not exist in a browser: toasts become in-page notices
    notifier: {
      show: (n: { title: string; body: string; target?: NavTarget }) => emit({ type: 'app:notice', tone: 'default', text: `${n.title} · ${n.body}` }),
    },
    // no network unless asked for (PREVIEW_NET=1, e.g. to see the live map with real tiles and ships)
    http: process.env['PREVIEW_NET'] === '1' ? (url, init) => fetch(url, init) : async () => new Response('preview: no network', { status: 503 }),
    platform: new StubPlatform(),
    modules: loadMainModules(),
  });
  booted.ctx.events.addSink(emit);
  if (options.demo) loadDemoData(booted.ctx);

  return {
    dispatch: (channel, input) => booted.router.dispatch(channel, input),
    onEvent: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    tick: () => runSchedulerTick(booted.ctx),
    close: () => {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
