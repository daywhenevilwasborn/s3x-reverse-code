#!/usr/bin/env node
/**
 * Publishes a built installer as an update.
 *
 * 1. Uploads `latest.yml`, the installer and its blockmap to the update feed: a Cloudflare R2 bucket
 *    (free tier, no download fees; the installer is ~100 MB, too big for Pages). The bucket's public address
 *    is what every REVERSE checks (Settings → Обновления → адрес).
 * 2. Writes one row into the shared database (`app_release`), so every running REVERSE learns about the version
 *    within seconds instead of at its next check.
 *
 * Environment (CI secrets, or `%APPDATA%\S3X DESK\release.env` for a local build; never in the repo):
 *   UPDATE_FEED_TOKEN    Cloudflare API token with R2 write access
 *   UPDATE_FEED_ACCOUNT  Cloudflare account id
 *   UPDATE_FEED_PROJECT  R2 bucket name
 *   RELEASE_SIGNAL_URL   https://<db>.turso.io (optional)
 *   RELEASE_SIGNAL_TOKEN database token (optional)
 */
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const need = (k) => {
  const v = process.env[k];
  if (!v) throw new Error(`${k} is not set`);
  return v;
};
const token = need('UPDATE_FEED_TOKEN');
const account = need('UPDATE_FEED_ACCOUNT');
const bucket = need('UPDATE_FEED_PROJECT');
const version = JSON.parse(readFileSync('package.json', 'utf8')).version;

// electron-builder writes to release/<version>/
const dir = join('release', version);
const files = readdirSync(dir).filter((f) => f === 'latest.yml' || /-setup\.exe(\.blockmap)?$/.test(f));
if (!files.includes('latest.yml') || !files.some((f) => f.endsWith('.exe'))) throw new Error(`nothing to publish in ${dir}`);

const env = { ...process.env, CLOUDFLARE_API_TOKEN: token, CLOUDFLARE_ACCOUNT_ID: account };
// wrangler sometimes dies on Windows with a native crash (0xC0000409) on a small upload; a second try goes through
const r2 = (args) => {
  for (let attempt = 1; ; attempt++) {
    try {
      return execFileSync('npx', ['--yes', 'wrangler@4', 'r2', 'object', ...args, '--remote'], { env, stdio: 'inherit', shell: process.platform === 'win32' });
    } catch (error) {
      if (attempt >= 3) throw error;
      console.log(`wrangler failed (attempt ${attempt}), trying again`);
    }
  }
};

// which installer the feed offers now: it is removed after the new one is up, so the bucket holds one build
// (~150 MB) instead of one per merge, which would fill the free 10 GB in days
let previous = null;
const feedUrl = process.env.UPDATE_FEED_URL;
if (feedUrl) {
  try {
    const res = await fetch(`${feedUrl.replace(/\/$/, '')}/latest.yml`, { cache: 'no-store' });
    if (res.ok) previous = /^path:\s*(\S+-setup\.exe)\s*$/m.exec(await res.text())?.[1] ?? null;
  } catch {
    // the feed is not reachable: nothing is removed this time
  }
}
// the installer first, the pointer (latest.yml) last: nobody is offered a file that is not there yet
for (const f of [...files.filter((x) => x !== 'latest.yml'), 'latest.yml']) {
  const size = (statSync(join(dir, f)).size / 1024 / 1024).toFixed(1);
  console.log(`upload ${f} (${size} MB)`);
  r2(['put', `${bucket}/${f}`, '--file', join(dir, f)]);
}

// the old installer goes only after latest.yml points at the new one; an app that was half-way through downloading
// it simply tries again at its next check. Its blockmap (~0.1 MB) stays: with it an app downloads only the changed
// blocks of the new installer instead of all ~120 MB
if (previous && !files.includes(previous)) {
  for (const old of [previous]) {
    try {
      r2(['delete', `${bucket}/${old}`]);
    } catch {
      console.log(`could not remove ${old} (it stays in the bucket)`);
    }
  }
}

const url = process.env.RELEASE_SIGNAL_URL;
const dbToken = process.env.RELEASE_SIGNAL_TOKEN;
if (url && dbToken) {
  const commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
  const subject = execFileSync('git', ['log', '-1', '--format=%s'], { encoding: 'utf8' }).trim().slice(0, 200);
  const res = await fetch(`${url.replace(/^libsql:/, 'https:')}/v2/pipeline`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${dbToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      requests: [
        {
          type: 'execute',
          stmt: {
            sql: 'INSERT INTO app_release (version, commit_sha, summary, published_at) VALUES (?, ?, ?, ?) ON CONFLICT (version) DO NOTHING',
            args: [
              { type: 'text', value: version },
              { type: 'text', value: commit },
              { type: 'text', value: subject },
              { type: 'text', value: new Date().toISOString() },
            ],
          },
        },
        { type: 'close' },
      ],
    }),
  });
  console.log(res.ok ? `signal: version ${version} announced` : `signal failed: HTTP ${res.status} (the apps will still find it on their next check)`);
}
console.log(`published ${version}`);
