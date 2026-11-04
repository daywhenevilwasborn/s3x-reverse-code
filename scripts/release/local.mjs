#!/usr/bin/env node
/**
 * The builder of updates: the main computer builds and publishes every new main (CI only runs the tests, its
 * Windows minutes are too few for dozens of merges a day). Any other computer with release.env can do it too.
 *
 * Builds only from a clean copy of origin/main in its own folder (never from the working copy, where someone may be
 * half-way through a change), keeps the build and the Electron caches on that folder's disk, and does nothing when the
 * feed already has this version: whoever builds first wins, the other one skips.
 *
 *   npm run release:local            build main if the feed does not have it yet
 *
 * Secrets come from `%APPDATA%\S3X DESK\release.env` (KEY=VALUE lines, see publish.mjs) and are never stored in git.
 */
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const here = resolve(dirname(new URL(import.meta.url).pathname.replace(/^\/(\w:)/, '$1')), '..', '..');
const now = process.argv.includes('--now');
const envFile = join(process.env.APPDATA ?? '', 'S3X DESK', 'release.env');
if (existsSync(envFile)) {
  for (const line of readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}
const feed = process.env.UPDATE_FEED_URL;
const dir = process.env.RELEASE_BUILD_DIR || join(dirname(here), 's3x-reverse-build');
const run = (cmd, args, cwd = dir, extra = {}) => execFileSync(cmd, args, { cwd, stdio: 'inherit', shell: process.platform === 'win32', env: { ...process.env, ...extra } });
const out = (cmd, args, cwd = dir) => execFileSync(cmd, args, { cwd, encoding: 'utf8' }).trim();

// 1. a clean copy of origin/main
const origin = out('git', ['remote', 'get-url', 'origin'], here);
if (!existsSync(join(dir, '.git'))) run('git', ['clone', '--no-tags', origin, dir], here);
run('git', ['fetch', '-q', 'origin', 'main']);
run('git', ['reset', '-q', '--hard', 'origin/main']);
run('git', ['clean', '-q', '-fdx', '-e', 'node_modules', '-e', '.cache']);

// 2. is there anything to build?
const count = Number(out('git', ['rev-list', '--count', 'HEAD']));
const want = `0.2.${count}`;
const committedAt = Number(out('git', ['log', '-1', '--format=%ct'])) * 1000;
if (feed) {
  try {
    const res = await fetch(`${feed.replace(/\/$/, '')}/latest.yml`, { cache: 'no-store' });
    const have = res.ok ? /version:\s*([\d.]+)/.exec(await res.text())?.[1] : null;
    const newer = (a, b) => a.split('.').map(Number).reduce((r, x, i) => r || Math.sign(x - (b.split('.').map(Number)[i] ?? 0)), 0);
    if (have && newer(have, want) >= 0) {
      console.log(`the feed already has ${have}: nothing to build`);
      process.exit(0);
    }
  } catch {
    console.log('feed not reachable: building anyway');
  }
}
// (--now is still accepted from older habits; there is no waiting for CI any more)
void now;
void committedAt;

// 3. dependencies: reuse this computer's node_modules when the lock file is the same, else install
const cache = join(dir, '.cache');
mkdirSync(cache, { recursive: true });
const cacheEnv = { ELECTRON_BUILDER_CACHE: join(cache, 'electron-builder'), electron_config_cache: join(cache, 'electron'), npm_config_cache: join(cache, 'npm') };
const sameLock = existsSync(join(here, 'node_modules')) && readFileSync(join(here, 'package-lock.json'), 'utf8') === readFileSync(join(dir, 'package-lock.json'), 'utf8');
if (!existsSync(join(dir, 'node_modules'))) {
  if (sameLock) cpSync(join(here, 'node_modules'), join(dir, 'node_modules'), { recursive: true });
  else run('npm', ['ci'], dir, cacheEnv);
}

// 4. test, build, publish
run('npm', ['run', 'typecheck']);
run('npx', ['vitest', 'run']);
run('node', ['scripts/release/stamp-version.mjs']);
run('npm', ['run', 'build']);
run('npx', ['electron-builder', '--win', 'nsis', '--x64', '--publish', 'never'], dir, cacheEnv);
run('node', ['scripts/release/publish.mjs']);
