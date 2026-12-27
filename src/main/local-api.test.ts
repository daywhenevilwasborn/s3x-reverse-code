import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { DESCRIPTOR, handleLocal, startLocalApi } from './local-api';

let app: TestApp;
afterEach(() => app?.close());

const TOKEN = 'a'.repeat(48);
const good = (url: string) => ({ method: 'POST', url, headers: { host: '127.0.0.1:5555', 'x-reverse-token': TOKEN } });

describe('the door for Claude Code (22.11)', () => {
  it('lets in only a loopback POST with the token, never a browser', async () => {
    app = createTestApp({ modules: ['leads', 'tasks', 'agents'] });
    const ctx = app.ctx;
    expect((await handleLocal(ctx, TOKEN, { ...good('/tools'), method: 'GET' }, '')).status).toBe(405);
    expect((await handleLocal(ctx, TOKEN, { ...good('/tools'), headers: { ...good('/tools').headers, origin: 'https://evil.example' } }, '')).status).toBe(403);
    expect((await handleLocal(ctx, TOKEN, { ...good('/tools'), headers: { host: 'evil.example', 'x-reverse-token': TOKEN } }, '')).status).toBe(403);
    expect((await handleLocal(ctx, TOKEN, { ...good('/tools'), headers: { host: '127.0.0.1:5555', 'x-reverse-token': 'b'.repeat(48) } }, '')).status).toBe(401);
    expect((await handleLocal(ctx, TOKEN, { ...good('/tools'), headers: { host: '127.0.0.1:5555' } }, '')).status).toBe(401);
  });

  it('lists the read-only tools and the proposal path, runs a report, and a proposal only waits', async () => {
    app = createTestApp({ modules: ['leads', 'tasks', 'agents'] });
    const ctx = app.ctx;
    const list = await handleLocal(ctx, TOKEN, good('/tools'), '');
    const names = (list.body as { tools: { name: string }[] }).tools.map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(['find_leads', 'away_report', 'reverse_health', 'propose_action']));
    const report = await handleLocal(ctx, TOKEN, good('/call'), JSON.stringify({ name: 'reverse_health', arguments: {} }));
    expect(report.body).toEqual({ result: { silence: false, broken: [], shut_outside: [], jobs: [] }, isError: false });
    const unknown = await handleLocal(ctx, TOKEN, good('/call'), JSON.stringify({ name: 'drop_table', arguments: {} }));
    expect((unknown.body as { isError: boolean }).isError).toBe(true);
    // with the autonomy at zero every proposal waits for the owner's click
    ctx.settings.update('reverse', { autonomy: 0 });
    const propose = (title: string) => handleLocal(ctx, TOKEN, good('/call'), JSON.stringify({ name: 'propose_action', arguments: { kind: 'task.create', payload: { title }, reason: 'ответили' } }));
    const r = ((await propose('Позвонить Cafe One')).body as { result: { proposed: boolean; status: string } }).result;
    expect(r.proposed).toBe(true);
    expect(r.status).toBe('pending_user_confirmation');
    expect((ctx.db.prepare("SELECT COUNT(*) AS n FROM tasks WHERE title = 'Позвонить Cafe One'").get() as { n: number }).n).toBe(0);
    expect(ctx.actions.pendingCount()).toBe(1);
    // the owner's autonomy setting decides the same way as for the in-app assistant: a reversible internal change may go
    // by itself, into the decision journal with an Undo (never anything outbound)
    ctx.settings.update('reverse', { autonomy: 4 });
    const auto = ((await propose('Позвонить Cafe Two')).body as { result: { status: string } }).result;
    expect(auto.status).toBe('done_automatically');
  });

  it('opens on a random loopback port, says where in mcp.json, and removes the note on close', async () => {
    app = createTestApp({ modules: ['leads', 'agents'] });
    const door = await startLocalApi(app.ctx);
    const file = join(app.ctx.paths.userData, DESCRIPTOR);
    const note = JSON.parse(readFileSync(file, 'utf8')) as { port: number; token: string };
    expect(note.port).toBe(door.port);
    const res = await fetch(`http://127.0.0.1:${door.port}/tools`, { method: 'POST', headers: { 'x-reverse-token': note.token } });
    expect(res.status).toBe(200);
    const denied = await fetch(`http://127.0.0.1:${door.port}/tools`, { method: 'POST', headers: { 'x-reverse-token': 'nope' } });
    expect(denied.status).toBe(401);
    door.close();
    expect(existsSync(file)).toBe(false);
  });

  it('reverse-mcp.mjs speaks MCP over stdio and passes the tools to the running app', async () => {
    app = createTestApp({ modules: ['leads', 'agents'] });
    const door = await startLocalApi(app.ctx);
    const appData = mkdtempSync(join(tmpdir(), 'rmcp-'));
    mkdirSync(join(appData, 'S3X DESK'), { recursive: true });
    copyFileSync(join(app.ctx.paths.userData, DESCRIPTOR), join(appData, 'S3X DESK', DESCRIPTOR));
    const child = spawn(process.execPath, [join(process.cwd(), 'bridge', 'reverse-mcp.mjs')], { env: { ...process.env, APPDATA: appData }, stdio: ['pipe', 'pipe', 'pipe'] });
    const replies: Record<number, { result?: { tools?: { name: string }[]; content?: { text: string }[]; serverInfo?: { name: string } } }> = {};
    let buf = '';
    child.stdout.on('data', (d: Buffer) => {
      buf += d.toString('utf8');
      let i: number;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        const m = JSON.parse(line) as { id: number };
        replies[m.id] = m as never;
      }
    });
    const send = (o: unknown) => child.stdin.write(`${JSON.stringify(o)}\n`);
    send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 't', version: '1' } } });
    send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'reverse_health', arguments: {} } });
    const until = Date.now() + 15_000;
    while (!(replies[1] && replies[2] && replies[3]) && Date.now() < until) await new Promise((r) => setTimeout(r, 50));
    child.kill();
    door.close();
    rmSync(appData, { recursive: true, force: true });
    expect(replies[1]!.result!.serverInfo!.name).toBe('reverse');
    expect(replies[2]!.result!.tools!.map((t) => t.name)).toEqual(expect.arrayContaining(['away_report', 'reverse_health']));
    expect(JSON.parse(replies[3]!.result!.content![0]!.text)).toEqual({ silence: false, broken: [], shut_outside: [], jobs: [] });
  }, 30_000);
});
