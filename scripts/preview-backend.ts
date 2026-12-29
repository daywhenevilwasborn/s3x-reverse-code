import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { DeskEvent } from '@shared/events';
import type { Envelope } from '@shared/ipc';
import type { NavTarget } from '@shared/types';
import { boot } from '@main/core/bootstrap';
import type { AppContext } from '@main/core/context';
import { systemClock } from '@main/core/clock';
import { silentLogger } from '@main/core/logger';
import { fakeCipher } from '@main/core/secrets';
import { openDatabase, openMemoryDatabase } from '@main/db/connection';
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
 *
 * PREVIEW_DB=<file> opens a COPY of a real database instead (e.g. to record a demo video on real
 * numbers): still no network, no secrets and no scheduler, so nothing can leave the computer.
 * The app's own live database is refused: only a copy, never the original.
 */
export interface PreviewBackend {
  dispatch(channel: unknown, input: unknown): Promise<Envelope<unknown>>;
  onEvent(listener: (event: DeskEvent) => void): () => void;
  tick(): void;
  close(): void;
}

export function startPreviewBackend(options: { demo?: boolean } = {}): PreviewBackend {
  const dir = mkdtempSync(join(tmpdir(), 's3x-preview-'));
  const copy = process.env['PREVIEW_DB'];
  const db = copy ? openDatabase(guardCopy(copy)) : openMemoryDatabase();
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
    // no network unless asked for (PREVIEW_NET=1, e.g. to see the live map with real tiles and ships); PREVIEW_NET=market
    // lets out only the exchange's open data: the one kind that is safe on a copy of a real database (no letter leaves)
    http: async (url, init) =>
      process.env['PREVIEW_NET'] === '1' || (process.env['PREVIEW_NET'] === 'market' && new URL(String(url)).hostname === 'data-api.binance.vision')
        ? fetch(url, init)
        : new Response('preview: no network', { status: 503 }),
    platform: new StubPlatform(),
    modules: loadMainModules(),
  });
  booted.ctx.events.addSink(emit);
  if (options.demo && !copy) {
    loadDemoData(booted.ctx);
    waitingLetter(booted.ctx);
  }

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

/** The preview may open a copy of the app's database, never the live file the app itself writes to. */
function guardCopy(file: string): string {
  const full = realpathSync(resolve(file)).toLowerCase();
  const live = process.env['APPDATA'] ? join(process.env['APPDATA'], 'S3X DESK').toLowerCase() : '';
  if (live && full.startsWith(live)) throw new Error(`PREVIEW_DB must be a copy outside ${live}, not the live database`);
  return full;
}

/** One letter held for a yes (Altar, Mail); PREVIEW_PHOTO = a JPEG to stand in for the picture of its fault. */
function waitingLetter(ctx: AppContext): void {
  const lead = ctx.db.prepare("SELECT id, contact FROM leads WHERE channel = 'email' ORDER BY id LIMIT 1").get() as { id: number; contact: string } | undefined;
  if (!lead) return;
  const at = ctx.clock.now().toISOString();
  ctx.db
    .prepare("INSERT INTO agent_outbox (region, lead_id, to_addr, subject, body, status, issues, created_at) VALUES ('us', ?, ?, ?, ?, 'held', '', ?)")
    .run(lead.id, lead.contact, 'gallery page on studio.example', 'Hi,\n\nThe "Gallery" link on studio.example opens an error page.\n\nSomeone choosing a studio by its photos clicks it and has nothing to look at.\n\nI\'m Lulu; I fix and build websites for local shops and studios. I can fix that link and check the rest of the website for others like it, for $49, usually in 1–2 days.\n\nShall I take care of it?', at);
  const picture = process.env['PREVIEW_PHOTO'];
  if (!picture) return;
  const dir = join(ctx.paths.dataDir, 'proofs');
  mkdirSync(dir, { recursive: true });
  copyFileSync(picture, join(dir, `${lead.id}.jpg`));
  writeFileSync(join(dir, `${lead.id}.json`), JSON.stringify({ caption: 'ссылка «Gallery» ведёт сюда: /gallery', at }), 'utf8');
}
