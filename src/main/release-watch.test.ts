import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { compareVersions, R2_FREE_BYTES, readReleaseEnv, ReleaseWatch, type ReleaseWatchDeps } from './release-watch';

const ENV = 'UPDATE_FEED_TOKEN=t\nUPDATE_FEED_ACCOUNT=acc\nUPDATE_FEED_PROJECT=bucket\nUPDATE_FEED_URL=https://pub.example\nRELEASE_REPO=C:/repo\n';

function setup(opts: { env?: string | null; mainCount?: number; feed?: string | null; usageBytes?: number; buildCode?: number } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'rw-'));
  const envFile = join(dir, 'release.env');
  if (opts.env !== null) writeFileSync(envFile, opts.env ?? ENV);
  const builds: string[] = [];
  const notes: string[] = [];
  let now = new Date('2026-11-04T10:00:00Z');
  const deps: ReleaseWatchDeps = {
    envFile,
    stateFile: join(dir, 'state.json'),
    logFile: join(dir, 'build.log'),
    now: () => now,
    fetch: async (url) => {
      if (url.endsWith('/latest.yml')) return opts.feed === null ? new Response('', { status: 404 }) : new Response(`version: ${opts.feed ?? '0.2.10'}\n`);
      return Response.json({ success: true, result: { payloadSize: String(opts.usageBytes ?? 125_000_000), metadataSize: '0', objectCount: '3' } });
    },
    run: async (_cmd, args) => (args[0] === 'rev-list' ? { code: 0, out: `${opts.mainCount ?? 10}\n` } : { code: 0, out: '' }),
    build: async (cwd) => {
      builds.push(cwd);
      return opts.buildCode ?? 0;
    },
    log: { info: () => undefined, warn: () => undefined },
    notify: (title) => notes.push(title),
  };
  return { watch: new ReleaseWatch(deps), builds, notes, deps, later: (ms: number) => (now = new Date(now.getTime() + ms)) };
}

const settle = () => new Promise((r) => setTimeout(r, 0));

describe('release watch', () => {
  it('reads release.env and compares versions', () => {
    expect(readReleaseEnv(ENV)).toEqual({ token: 't', account: 'acc', bucket: 'bucket', feedUrl: 'https://pub.example', repo: 'C:/repo' });
    expect(readReleaseEnv('UPDATE_FEED_TOKEN=t')).toBeNull();
    expect(readReleaseEnv(null)).toBeNull();
    expect(compareVersions('0.2.173', '0.2.99')).toBe(1);
    expect(compareVersions('0.2.5', '0.2.5')).toBe(0);
    expect(compareVersions('0.1.0', '0.2.1')).toBe(-1);
  });

  it('is off without release.env', async () => {
    const { watch, builds } = setup({ env: null });
    await watch.tick();
    expect(builds).toHaveLength(0);
    expect(watch.status()).toMatchObject({ state: 'off' });
  });

  it('does nothing when the feed already has main', async () => {
    const { watch, builds } = setup({ mainCount: 10, feed: '0.2.10' });
    await watch.tick();
    expect(builds).toHaveLength(0);
    expect(watch.status()).toMatchObject({ state: 'idle', mainVersion: '0.2.10', feedVersion: '0.2.10' });
  });

  it('builds when main is ahead of the feed (or the feed is empty) and counts the publish', async () => {
    const { watch, builds, deps } = setup({ mainCount: 12, feed: '0.2.10' });
    await watch.tick();
    await settle();
    expect(builds).toEqual(['C:/repo']);
    expect(watch.status()).toMatchObject({ state: 'idle', lastBuiltVersion: '0.2.12', publishesThisMonth: 1 });
    expect(JSON.parse(readFileSync(deps.stateFile, 'utf8')).publishes).toBe(1);

    const empty = setup({ mainCount: 3, feed: null });
    await empty.watch.tick();
    await settle();
    expect(empty.builds).toHaveLength(1);
  });

  it('a failed build is shown and does not count as a publish', async () => {
    const { watch } = setup({ mainCount: 12, feed: '0.2.10', buildCode: 1 });
    await watch.tick();
    await settle();
    expect(watch.status()).toMatchObject({ state: 'error', publishesThisMonth: 0 });
    expect(watch.status().lastError).toContain('0.2.12');
  });

  it('reads the R2 size and warns once a day above 80% of the free 10 GB', async () => {
    const small = setup();
    await small.watch.tick();
    expect(small.watch.status().r2).toMatchObject({ bytes: 125_000_000, objects: 3, freeBytes: R2_FREE_BYTES });
    expect(small.notes).toHaveLength(0);

    const big = setup({ usageBytes: Math.round(R2_FREE_BYTES * 0.85) });
    await big.watch.tick();
    expect(big.notes).toEqual(['R2 почти заполнен']);
    big.later(31 * 60_000);
    await big.watch.tick();
    expect(big.notes).toHaveLength(1);
  });
});
