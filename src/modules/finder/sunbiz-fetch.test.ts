import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Server, utils } from 'ssh2';
import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { firmsFolder } from './new-firms';
import { fetchDailyFiles, filesToFetch, keepTrace, sftpAt, type Opener } from './sunbiz-fetch';

let app: TestApp;
afterEach(() => app?.close());

/** A made-up server: the listing and the files' text. */
function server(files: Record<string, string>, opts: { fail?: Error } = {}): Opener & { asked: string[] } {
  const asked: string[] = [];
  const open = (async (_pass, use) => {
    if (opts.fail) throw opts.fail;
    await use({
      list: async () => Object.entries(files).map(([name, text]) => ({ name, size: text.length })),
      get: async (name, to) => {
        asked.push(name);
        writeFileSync(to, files[name] ?? '');
      },
    });
  }) as Opener & { asked: string[] };
  open.asked = asked;
  return open;
}

describe('new firms: the state files fetched by REVERSE', () => {
  it('takes only the last days’ daily files that are not here yet', () => {
    const now = new Date('2026-12-17T10:00:00Z');
    const listing = [
      { name: '20261216c.txt', size: 10 },
      { name: '20261215c.txt', size: 10 },
      { name: '20261101c.txt', size: 10 },
      { name: '20261216ce.txt', size: 10 },
      { name: 'cordata.zip', size: 10 },
      { name: '20261214c.txt', size: 0 },
    ];
    expect(filesToFetch(listing, new Set(['20261215c.txt']), now)).toEqual(['20261216c.txt']);
  });

  it('without the password asks for it in the pulse and fetches nothing', async () => {
    app = createTestApp({ now: '2026-12-17T10:00:00' });
    const open = server({ '20261216c.txt': 'x' });
    expect(await fetchDailyFiles(app.ctx, open)).toBeNull();
    expect(open.asked).toEqual([]);
    expect((app.ctx.db.prepare("SELECT last_error FROM job_health WHERE job = 'sunbiz.fetch'").get() as { last_error: string }).last_error).toContain('пароля');
  });

  it('downloads the new files into import\\sunbiz once, then waits six hours', async () => {
    app = createTestApp({ now: '2026-12-17T10:00:00' });
    app.ctx.secrets.set('sunbiz.pass', 'made-up-pass');
    const open = server({ '20261216c.txt': 'day one', '20261215c.txt': 'day two' });
    expect(await fetchDailyFiles(app.ctx, open)).toBe(2);
    expect(readFileSync(join(firmsFolder(app.ctx), '20261216c.txt'), 'utf8')).toBe('day one');
    expect(existsSync(join(firmsFolder(app.ctx), '20261216c.txt.part'))).toBe(false);
    expect(await fetchDailyFiles(app.ctx, open)).toBeNull();
    app.clock.advanceMinutes(6 * 60 + 1);
    expect(await fetchDailyFiles(app.ctx, open)).toBe(0);
    expect(open.asked).toHaveLength(2);
    expect((app.ctx.db.prepare("SELECT ok FROM job_health WHERE job = 'sunbiz.fetch'").get() as { ok: number }).ok).toBe(1);
  });

  it('a refused login says the state changed the password', async () => {
    app = createTestApp({ now: '2026-12-17T10:00:00' });
    app.ctx.secrets.set('sunbiz.pass', 'made-up-pass');
    expect(await fetchDailyFiles(app.ctx, server({}, { fail: new Error('All configured authentication methods failed') }))).toBe(0);
    const row = app.ctx.db.prepare("SELECT ok, last_error FROM job_health WHERE job = 'sunbiz.fetch'").get() as { ok: number; last_error: string };
    expect(row).toMatchObject({ ok: 0, last_error: 'сервер штата не принял пароль' });
  });

  it('a session that breaks says at which step: the next attempt shows where the server drops it', async () => {
    app = createTestApp({ now: '2026-12-17T10:00:00' });
    app.ctx.secrets.set('sunbiz.pass', 'made-up-pass');
    const breaks: Opener = async (_pass, run) =>
      run({
        list: async () => [{ name: '20261216c.txt', size: 10 }],
        get: async () => {
          throw new Error('Received unexpected SFTP session termination');
        },
      });
    expect(await fetchDailyFiles(app.ctx, breaks)).toBe(0);
    const row = app.ctx.db.prepare("SELECT last_error FROM job_health WHERE job = 'sunbiz.fetch'").get() as { last_error: string };
    expect(row.last_error).toBe('сервер штата (файл 20261216c.txt): Received unexpected SFTP session termination');
  });

  it('a server that takes the login and closes the file channel is quoted in its own words', async () => {
    app = createTestApp({ now: '2026-12-17T10:00:00' });
    app.ctx.secrets.set('sunbiz.pass', 'made-up-pass');
    // not ed25519: ssh2 writes about one such key in 230 broken, and the test then fails by chance
    const door = new Server({ hostKeys: [utils.generateKeyPairSync('ecdsa', { bits: 256 }).private] }, (client) => {
      client.on('error', () => undefined);
      client.on('authentication', (a) => a.accept());
      client.on('ready', () =>
        client.on('session', (accept) =>
          accept().on('subsystem', (take: () => { stderr: { write: (s: string) => void }; on: (e: string, f: () => void) => void; close: () => void }) => {
            const channel = take();
            channel.on('data', () => {
              channel.stderr.write('The user has no\r\n home folder on this server');
              channel.close();
            });
          }),
        ),
      );
    });
    const port = await new Promise<number>((ok) => door.listen(0, '127.0.0.1', () => ok((door.address() as { port: number }).port)));
    try {
      expect(await fetchDailyFiles(app.ctx, sftpAt('127.0.0.1', port))).toBe(0);
    } finally {
      door.close();
    }
    const row = app.ctx.db.prepare("SELECT last_error, hint FROM job_health WHERE job = 'sunbiz.fetch'").get() as { last_error: string; hint: string };
    expect(row.last_error).toContain('Сервер говорит: «The user has no home folder on this server»');
    expect(row.hint).toContain('на стороне штата');
  });

  it('keeps the last lines of the talk with the server when it hangs up, and nothing else', async () => {
    app = createTestApp({ now: '2026-12-17T10:00:00' });
    app.ctx.secrets.set('sunbiz.pass', 'made-up-pass');
    const hangsUp: Opener = async (_pass, _run, trace) => {
      for (const line of ["Remote ident: 'SSH-2.0-VShell_5_0_0_3938 VShell'", 'Handshake: (local) KEX method: x', 'Inbound: Received CHANNEL_CLOSE (r:0)']) keepTrace(trace!, line);
      throw new Error('Received unexpected SFTP session termination');
    };
    expect(await fetchDailyFiles(app.ctx, hangsUp)).toBe(0);
    const kept = JSON.parse(app.ctx.state.get('finder.firms.trace')!) as { step: string; trace: string[] };
    expect(kept.step).toBe('вход');
    expect(kept.trace).toEqual(["Remote ident: 'SSH-2.0-VShell_5_0_0_3938 VShell'", 'Inbound: Received CHANNEL_CLOSE (r:0)']);
    const long: string[] = [];
    for (let i = 0; i < 50; i += 1) keepTrace(long, `Inbound: CHANNEL_DATA ${i}`);
    expect(long).toHaveLength(30);
    expect(long.at(-1)).toContain('49');
  });
});
