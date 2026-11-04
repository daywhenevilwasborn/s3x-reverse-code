import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, watch, type FSWatcher } from 'node:fs';
import { join } from 'node:path';
import { parseAgentSignal } from '@shared/agent-signal';
import type { Notifier } from './core/context';
import type { Logger } from './core/logger';

const MAX_FILE_BYTES = 1024;
/** A signal left from before REVERSE started is old news: it is removed, not shown. */
const MAX_AGE_MS = 2 * 60 * 1000;

/**
 * Claude Code hooks drop a small JSON file here when a session finishes or needs an answer.
 * A folder instead of a port: no listener to protect, and the hook falls back to the Windows
 * notification by itself whenever REVERSE is closed. The folder existing tells the hook that this
 * version of the app can show the card.
 */
export class AgentSignalInbox {
  private watcher: FSWatcher | null = null;
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly dir: string,
    private readonly notifier: Notifier,
    private readonly log: Logger,
    private readonly now: () => number = Date.now,
  ) {}

  start(): void {
    try {
      mkdirSync(this.dir, { recursive: true });
      this.drain();
      this.watcher = watch(this.dir, () => this.schedule());
      this.watcher.on('error', (error) => this.log.warn('agent signal folder watch failed', error));
    } catch (error) {
      this.log.warn('agent signals are off', error);
    }
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.watcher?.close();
    this.watcher = null;
  }

  /** One folder change fires several events; a short pause reads them together. */
  private schedule(): void {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.drain();
    }, 100);
  }

  drain(): void {
    let names: string[];
    try {
      names = readdirSync(this.dir).filter((name) => name.endsWith('.json'));
    } catch (error) {
      this.log.warn('agent signal folder cannot be read', error);
      return;
    }
    for (const name of names) {
      const file = join(this.dir, name);
      try {
        const info = statSync(file);
        const fresh = this.now() - info.mtimeMs <= MAX_AGE_MS;
        const toast = fresh && info.size <= MAX_FILE_BYTES ? parseAgentSignal(readFileSync(file, 'utf8')) : null;
        rmSync(file, { force: true });
        if (toast) this.notifier.show(toast);
      } catch (error) {
        this.log.warn('agent signal skipped', error);
      }
    }
  }
}
