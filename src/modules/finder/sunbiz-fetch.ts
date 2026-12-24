import { existsSync, mkdirSync, renameSync, statSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { Client, type SFTPWrapper } from 'ssh2';
import type { AppContext } from '@main/core/context';
import { FIRMS, firmsFolder } from './new-firms';

/**
 * The state's daily files fetched by REVERSE itself (17.12), nobody downloads them by hand. Florida puts each work
 * day's new companies on its public SFTP server as doc/cor/yyyymmddc.txt; the login is the one the state prints for
 * everyone on its data page, kept here as the owner's secret 'sunbiz.pass' (never in the code). A few times a day the
 * files of the last days not yet here are downloaded into import\sunbiz, where new-firms.ts reads each once.
 */
export const SUNBIZ = {
  host: 'sftp.floridados.gov',
  user: 'Public',
  dir: 'doc/cor',
  /** files of the last this many days are fetched (a few days off still catch up) */
  days: 10,
  /** the server is asked at most this often */
  everyMs: 6 * 3_600_000,
  timeoutMs: 120_000,
} as const;

const LABEL = 'новые фирмы Флориды: файлы штата';
const DAY_FILE = /^(\d{8})c\.txt$/i;

/** The daily files worth taking from a listing: the last days' ones that are not here and were not read before. */
export function filesToFetch(listing: readonly { name: string; size: number }[], have: ReadonlySet<string>, now: Date): string[] {
  const oldest = new Date(now.getTime() - SUNBIZ.days * 86_400_000).toISOString().slice(0, 10).replace(/-/g, '');
  return listing
    .filter((f) => {
      const m = DAY_FILE.exec(f.name);
      return !!m && (m[1] ?? '') >= oldest && !have.has(f.name) && f.size > 0 && f.size <= FIRMS.maxFileMb * 1024 * 1024;
    })
    .map((f) => f.name)
    .sort();
}

/** One SFTP session: list the folder, hand back the listing and a downloader; closed when done. */
type Session = { list: () => Promise<{ name: string; size: number }[]>; get: (name: string, to: string) => Promise<void> };
export type Opener = (password: string, use: (s: Session) => Promise<void>, trace?: string[]) => Promise<void>;

/** How the talk with the server went, the last lines only: its own words when it ends the session. The library never writes the password there. */
export function keepTrace(trace: string[], line: string): void {
  if (!/remote ident|channel|subsystem|sftp|disconnect|userauth_(?:success|failure|banner)|global_request|socket/i.test(line)) return;
  trace.push(line.slice(0, 200));
  if (trace.length > 30) trace.shift();
}

export const openSftp: Opener = (password, use, trace) =>
  new Promise<void>((resolve, reject) => {
    const conn = new Client();
    const timer = setTimeout(() => {
      conn.end();
      reject(new Error('сервер штата не ответил за 2 минуты'));
    }, SUNBIZ.timeoutMs);
    const done = (error?: unknown) => {
      clearTimeout(timer);
      conn.end();
      if (error) reject(error instanceof Error ? error : new Error(String(error)));
      else resolve();
    };
    conn
      .on('ready', () =>
        conn.sftp((err: Error | undefined, sftp: SFTPWrapper) => {
          if (err) return done(err);
          const session: Session = {
            list: () =>
              new Promise((ok, fail) =>
                sftp.readdir(SUNBIZ.dir, (e, items) => (e ? fail(e) : ok(items.map((i) => ({ name: i.filename, size: i.attrs.size }))))),
              ),
            get: (name, to) => new Promise((ok, fail) => sftp.fastGet(`${SUNBIZ.dir}/${name}`, to, (e) => (e ? fail(e) : ok()))),
          };
          use(session).then(() => done(), done);
        }),
      )
      .on('error', done)
      .connect({
        host: SUNBIZ.host,
        port: 22,
        username: SUNBIZ.user,
        password,
        readyTimeout: 30_000,
        ...(trace ? { debug: (line: string) => keepTrace(trace, line) } : {}),
      });
  });

/**
 * Fetches the new daily files when it is time. No password yet: one quiet line in the pulse, so the owner sees what
 * is missing. Returns how many files came, or null when it was not time.
 */
export async function fetchDailyFiles(ctx: AppContext, open: Opener = openSftp): Promise<number | null> {
  const now = ctx.clock.now();
  // the moment of the last attempt that ENDED (a REVERSE closed mid-download asks again at once, not 6 hours later)
  const last = Number(ctx.state.get('finder.firms.fetchDoneAt') ?? 0);
  if (now.getTime() - last < SUNBIZ.everyMs) return null;
  const password = ctx.secrets.get('sunbiz.pass');
  if (!password) {
    ctx.health.fail('sunbiz.fetch', LABEL, {
      error: 'нет пароля сервера штата',
      hint: 'Настройки → Секреты → «Пароль сервера файлов Флориды» (общий, напечатан на странице штата Daily Data)',
    });
    return null;
  }
  const dir = firmsFolder(ctx);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  const have = new Set<string>(JSON.parse(ctx.state.get('finder.firms.files') ?? '[]') as string[]);
  let got = 0;
  // where the session broke (23.12: «unexpected SFTP session termination» for a day, the server answering and taking
  // the password): at the login, at the listing or at one file — the next attempt says which
  let step = 'вход';
  const trace: string[] = [];
  try {
    await open(password, async (s) => {
      step = 'список файлов';
      const listing = await s.list();
      for (const f of listing) if (existsSync(join(dir, f.name))) have.add(f.name);
      for (const name of filesToFetch(listing, have, now)) {
        const part = join(dir, `${name}.part`);
        step = `файл ${name}`;
        await s.get(name, part);
        if (statSync(part).size === 0) {
          unlinkSync(part);
          continue;
        }
        renameSync(part, join(dir, name));
        got++;
      }
    }, trace);
  } catch (error) {
    ctx.state.set('finder.firms.fetchDoneAt', String(now.getTime()));
    // the talk itself, for whoever repairs it (finder.firms.trace): «session termination» alone does not say who hung up
    ctx.state.set('finder.firms.trace', JSON.stringify({ at: now.toISOString(), step, trace }));
    const msg = error instanceof Error ? error.message : String(error);
    const login = /auth|password|permission/i.test(msg);
    ctx.health.fail('sunbiz.fetch', LABEL, {
      error: login ? 'сервер штата не принял пароль' : `сервер штата (${step}): ${msg.slice(0, 160)}`,
      hint: login ? 'штат сменил общий пароль — впиши новый: Настройки → Секреты' : 'повторит сам через 6 часов',
      after: login ? 1 : 2,
    });
    return 0;
  }
  ctx.state.set('finder.firms.fetchDoneAt', String(now.getTime()));
  ctx.health.ok('sunbiz.fetch', LABEL);
  if (got) ctx.activity.add('finder', 'finder.firms.fetched', { files: got });
  return got;
}
