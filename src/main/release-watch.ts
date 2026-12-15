/**
 * The builder of updates on the main computer. Every few minutes: is there a newer `main` on GitHub than the version
 * in the update feed? Then `npm run release:local` builds it and publishes it (scripts/release/local.mjs), so a merge
 * made by anyone reaches both computers without a person starting the build. CI only runs the tests: its Windows
 * minutes are too few for dozens of merges a day.
 *
 * It also keeps an eye on the free R2 tier (10 GB stored): the bucket's size from the Cloudflare API, and how many
 * publishes were made this month (each is ~5 write operations of the free million). Nothing here is shared: it is
 * this computer's own job, its state lives in `release-watch.json` next to the data.
 *
 * Off when there is no `release.env` (the keys and the repository folder live only there, never in the database).
 */
import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import type { ReleaseStatus } from '@shared/contracts/core';
import type { HttpFetch } from './core/context';

export interface ReleaseEnv {
  token: string;
  account: string;
  bucket: string;
  feedUrl: string;
  /** the folder of the repository on this computer (RELEASE_REPO) */
  repo: string;
}

export const R2_FREE_BYTES = 10 * 1024 ** 3;
/** above this share of the free storage a warning goes out (once a day) */
const WARN_SHARE = 0.8;
const BUILD_TIMEOUT_MS = 45 * 60_000;
const USAGE_EVERY_MS = 30 * 60_000;

/** KEY=VALUE lines; null when the file or one of the needed keys is missing. */
export function readReleaseEnv(text: string | null): ReleaseEnv | null {
  if (!text) return null;
  const kv: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m) kv[m[1]!] = m[2]!.replace(/^["']|["']$/g, '');
  }
  const env = { token: kv['UPDATE_FEED_TOKEN'] ?? '', account: kv['UPDATE_FEED_ACCOUNT'] ?? '', bucket: kv['UPDATE_FEED_PROJECT'] ?? '', feedUrl: kv['UPDATE_FEED_URL'] ?? '', repo: kv['RELEASE_REPO'] ?? '' };
  return Object.values(env).every((v) => v !== '') ? env : null;
}

/** 1 when a is newer than b, -1 when older, 0 when the same ("0.2.173" style). */
export function compareVersions(a: string, b: string): number {
  const x = a.split('.').map(Number);
  const y = b.split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d !== 0) return Math.sign(d);
  }
  return 0;
}

export interface RunResult {
  code: number;
  out: string;
}

export interface ReleaseWatchDeps {
  envFile: string;
  stateFile: string;
  logFile: string;
  now: () => Date;
  http: HttpFetch;
  /** short commands (git); the long build goes through build() */
  run: (cmd: string, args: string[], cwd: string) => Promise<RunResult>;
  build: (cwd: string, logFile: string) => Promise<number>;
  log: { info(m: string): void; warn(m: string, e?: unknown): void };
  notify: (title: string, body: string) => void;
  everyMs?: number;
}

interface Saved {
  month: string;
  publishes: number;
  lastBuiltVersion: string | null;
  lastBuildAt: string | null;
  lastError: string | null;
  usage: { bytes: number; objects: number; checkedAt: string } | null;
  warnedOn: string | null;
}

const EMPTY: Saved = { month: '', publishes: 0, lastBuiltVersion: null, lastBuildAt: null, lastError: null, usage: null, warnedOn: null };

export class ReleaseWatch {
  private timer: ReturnType<typeof setInterval> | null = null;
  private building: { version: string; since: number } | null = null;
  private busy = false;
  private lastCheckAt: string | null = null;
  private feedVersion: string | null = null;
  private mainVersion: string | null = null;
  private lastUsageAt = 0;
  private saved: Saved;

  constructor(private readonly deps: ReleaseWatchDeps) {
    this.saved = this.load();
  }

  private env(): ReleaseEnv | null {
    return readReleaseEnv(existsSync(this.deps.envFile) ? readFileSync(this.deps.envFile, 'utf8') : null);
  }

  private load(): Saved {
    try {
      return { ...EMPTY, ...(JSON.parse(readFileSync(this.deps.stateFile, 'utf8')) as Partial<Saved>) };
    } catch {
      return { ...EMPTY };
    }
  }

  private save(): void {
    try {
      writeFileSync(this.deps.stateFile, JSON.stringify(this.saved, null, 2));
    } catch (e) {
      this.deps.log.warn('release watch: could not save its state', e);
    }
  }

  start(): void {
    if (this.timer) return;
    void this.tick();
    this.timer = setInterval(() => void this.tick(), this.deps.everyMs ?? 5 * 60_000);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  status(): ReleaseStatus {
    const env = this.env();
    const usage = this.saved.usage;
    return {
      state: !env ? 'off' : this.building ? 'building' : this.saved.lastError ? 'error' : 'idle',
      reason: env ? null : 'нет release.env с ключами R2 и RELEASE_REPO',
      building: this.building?.version ?? null,
      mainVersion: this.mainVersion,
      feedVersion: this.feedVersion,
      lastCheckAt: this.lastCheckAt,
      lastBuiltVersion: this.saved.lastBuiltVersion,
      lastBuildAt: this.saved.lastBuildAt,
      lastError: this.saved.lastError,
      r2: usage ? { bytes: usage.bytes, objects: usage.objects, checkedAt: usage.checkedAt, freeBytes: R2_FREE_BYTES } : null,
      publishesThisMonth: this.saved.month === this.monthKey() ? this.saved.publishes : 0,
    };
  }

  private monthKey(): string {
    return this.deps.now().toISOString().slice(0, 7);
  }

  /** One round: usage (every 30 min), then main against the feed, then a build when main is ahead. */
  async tick(): Promise<void> {
    if (this.busy) return;
    const env = this.env();
    if (!env) return;
    this.busy = true;
    try {
      await this.checkUsage(env);
      if (this.building) {
        // a build that hangs must not block every later one
        if (this.deps.now().getTime() - this.building.since > BUILD_TIMEOUT_MS) this.building = null;
        return;
      }
      this.lastCheckAt = this.deps.now().toISOString();
      const fetched = await this.deps.run('git', ['fetch', '-q', 'origin', 'main'], env.repo);
      if (fetched.code !== 0) throw new Error(`git fetch: ${fetched.out.slice(0, 200)}`);
      const count = await this.deps.run('git', ['rev-list', '--count', 'origin/main'], env.repo);
      const n = Number(count.out.trim());
      if (!Number.isFinite(n) || n <= 0) throw new Error('git rev-list gave no number');
      // the same numbering as scripts/release/stamp-version.mjs
      this.mainVersion = `0.2.${n}`;
      this.feedVersion = await this.feed(env);
      if (this.feedVersion && compareVersions(this.feedVersion, this.mainVersion) >= 0) return;
      void this.startBuild(env, this.mainVersion);
    } catch (e) {
      this.deps.log.warn('release watch: check failed', e);
    } finally {
      this.busy = false;
    }
  }

  private async feed(env: ReleaseEnv): Promise<string | null> {
    try {
      const res = await this.deps.http(`${env.feedUrl.replace(/\/$/, '')}/latest.yml`, { cache: 'no-store' });
      if (!res.ok) return null;
      return /version:\s*([\d.]+)/.exec(await res.text())?.[1] ?? null;
    } catch {
      return null;
    }
  }

  private async startBuild(env: ReleaseEnv, version: string): Promise<void> {
    this.building = { version, since: this.deps.now().getTime() };
    this.deps.log.info(`release watch: main is at ${version}, building the update`);
    try {
      appendFileSync(this.deps.logFile, `\n=== ${this.deps.now().toISOString()} build ${version}\n`);
    } catch {
      // the log file is a convenience
    }
    const code = await this.deps.build(env.repo, this.deps.logFile).catch(() => -1);
    const month = this.monthKey();
    if (this.saved.month !== month) {
      this.saved.month = month;
      this.saved.publishes = 0;
    }
    if (code === 0) {
      this.saved.lastBuiltVersion = version;
      this.saved.lastBuildAt = this.deps.now().toISOString();
      this.saved.lastError = null;
      this.saved.publishes += 1;
      this.deps.log.info(`release watch: ${version} published`);
    } else {
      this.saved.lastError = `сборка ${version} не удалась (код ${code}), подробности в release-build.log`;
      this.deps.log.warn(`release watch: build of ${version} failed with code ${code}`);
    }
    this.building = null;
    this.save();
  }

  private async checkUsage(env: ReleaseEnv): Promise<void> {
    const now = this.deps.now().getTime();
    if (now - this.lastUsageAt < USAGE_EVERY_MS) return;
    this.lastUsageAt = now;
    try {
      const res = await this.deps.http(`https://api.cloudflare.com/client/v4/accounts/${env.account}/r2/buckets/${env.bucket}/usage`, {
        headers: { Authorization: `Bearer ${env.token}` },
      });
      const body = (await res.json()) as { success?: boolean; result?: { payloadSize?: string; metadataSize?: string; objectCount?: string } };
      if (!res.ok || !body.success || !body.result) throw new Error(`HTTP ${res.status}`);
      const bytes = Number(body.result.payloadSize ?? 0) + Number(body.result.metadataSize ?? 0);
      this.saved.usage = { bytes, objects: Number(body.result.objectCount ?? 0), checkedAt: this.deps.now().toISOString() };
      const day = this.deps.now().toISOString().slice(0, 10);
      if (bytes >= R2_FREE_BYTES * WARN_SHARE && this.saved.warnedOn !== day) {
        this.saved.warnedOn = day;
        this.deps.notify('R2 почти заполнен', `${(bytes / 1024 ** 3).toFixed(1)} ГБ из 10 ГБ бесплатных. Проверь бакет s3x-reverse-updates.`);
      }
      this.save();
    } catch (e) {
      this.deps.log.warn('release watch: could not read the R2 usage', e);
    }
  }
}

/** The real commands: git through a short child process, the build with its output into release-build.log. */
export function nodeRunners(): Pick<ReleaseWatchDeps, 'run' | 'build'> {
  const win = process.platform === 'win32';
  return {
    run: (cmd, args, cwd) =>
      new Promise((resolve) => {
        const p = spawn(cmd, args, { cwd, windowsHide: true });
        let out = '';
        p.stdout.on('data', (d: Buffer) => (out += d.toString()));
        p.stderr.on('data', (d: Buffer) => (out += d.toString()));
        p.on('error', (e) => resolve({ code: -1, out: String(e) }));
        p.on('close', (code) => resolve({ code: code ?? -1, out }));
      }),
    build: (cwd, logFile) =>
      new Promise((resolve) => {
        // shell on Windows: npm is a .cmd; the arguments are fixed, nothing from outside goes into the command line
        const p = spawn('npm', ['run', 'release:local'], { cwd, windowsHide: true, shell: win });
        const write = (d: Buffer) => {
          try {
            appendFileSync(logFile, d);
          } catch {
            // ignore
          }
        };
        p.stdout.on('data', write);
        p.stderr.on('data', write);
        p.on('error', () => resolve(-1));
        p.on('close', (code) => resolve(code ?? -1));
      }),
  };
}
