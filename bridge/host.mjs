// S3X REVERSE · session bridge.
//
// Keeps the Claude Code sessions (Llivel and the Eye) alive in real terminals (ConPTY) outside the app, so that a
// restart of REVERSE — every install restarts it — never cuts a conversation. REVERSE attaches over a WebSocket on
// 127.0.0.1 and gets the whole screen back. Only loopback, and every request carries the token from bridge.json
// (the file sits in the user's own app-data folder).
//
// Run: node host.mjs   (REVERSE starts it detached when it is not running; one instance per user)

import { createServer } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, renameSync, appendFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import pty from '@lydell/node-pty';
import { WebSocketServer } from 'ws';

export const VERSION = 2;
const HERE = dirname(fileURLToPath(import.meta.url));
const STATE = join(HERE, 'bridge.json');
const LOG = join(HERE, 'bridge.log');
/** How much of each terminal's output is kept for a client that attaches later (a restarted REVERSE). */
const KEEP_BYTES = 2_000_000;

const log = (...a) => {
  try {
    appendFileSync(LOG, `${new Date().toISOString()} ${a.join(' ')}\n`);
  } catch {
    /* logging must never stop the bridge */
  }
};

/** Who lives here. sessions.json next to this file may override cwd or add env; nothing else is configurable. */
function sessionConfig() {
  const base = {
    llivel: { title: 'Лливель', cwd: homedir(), env: {} },
    eye: { title: 'Глаз', cwd: homedir(), env: { CLAUDE_CONFIG_DIR: 'D:\\claude-eye' } },
  };
  try {
    const extra = JSON.parse(readFileSync(join(HERE, 'sessions.json'), 'utf8'));
    for (const id of Object.keys(base)) {
      const e = extra?.[id];
      if (e && typeof e.cwd === 'string') base[id].cwd = e.cwd;
      if (e && e.env && typeof e.env === 'object') for (const [k, v] of Object.entries(e.env)) if (typeof v === 'string') base[id].env[k] = v;
    }
  } catch {
    /* no overrides */
  }
  return base;
}

/**
 * A session must start as a top-level Claude Code, never as someone's child: markers inherited from whatever
 * started the bridge (another Claude session's shell, for one) switch transcript saving off — then `--continue`
 * finds nothing — and point messaging at a socket that is not ours.
 */
export function cleanEnv(env) {
  const out = {};
  for (const [k, v] of Object.entries(env)) {
    if (/^(CLAUDECODE|CLAUDE_CODE_.*|CLAUDE_PID|CLAUDE_EFFORT|AI_AGENT|CLAUDE_CONFIG_DIR)$/i.test(k)) continue;
    out[k] = v;
  }
  return out;
}

// ---------- one instance ----------

async function alreadyRunning() {
  if (!existsSync(STATE)) return false;
  try {
    const s = JSON.parse(readFileSync(STATE, 'utf8'));
    const r = await fetch(`http://127.0.0.1:${s.port}/ping`, { headers: { 'x-bridge-token': s.token }, signal: AbortSignal.timeout(1500) });
    return r.ok;
  } catch {
    return false;
  }
}

// ---------- sessions ----------

/** @type {Map<string, {id:string,title:string,proc:any,buf:string[],bytes:number,cols:number,rows:number,startedAt:string,lastOutputAt:number,exitCode:number|null,clients:Set<any>}>} */
const sessions = new Map();

function summary(s) {
  return {
    id: s.id,
    title: s.title,
    running: !!s.proc,
    pid: s.proc?.pid ?? null,
    startedAt: s.startedAt,
    lastOutputAt: s.lastOutputAt ? new Date(s.lastOutputAt).toISOString() : null,
    exitCode: s.exitCode,
    cols: s.cols,
    rows: s.rows,
    clients: s.clients.size,
  };
}

function sessionOf(id) {
  const cfg = sessionConfig()[id];
  if (!cfg) return null;
  let s = sessions.get(id);
  if (!s) {
    s = { id, title: cfg.title, proc: null, buf: [], bytes: 0, cols: 120, rows: 34, startedAt: '', lastOutputAt: 0, exitCode: null, clients: new Set() };
    sessions.set(id, s);
  }
  return s;
}

function broadcast(s, msg) {
  const text = JSON.stringify(msg);
  for (const c of s.clients) if (c.readyState === 1) c.send(text);
}

function start(id, mode) {
  const s = sessionOf(id);
  if (!s) throw new Error('unknown session');
  if (s.proc) return summary(s);
  const cfg = sessionConfig()[id];
  // claude is a .cmd shim on Windows: run it through cmd so PATHEXT resolves it
  // the same permission mode the owner uses in his own terminal: a voice request cannot answer a permission question, so
  // without it a session stopped on the first tool and the spoken request failed («Interrupted»)
  const args = ['/d', '/s', '/c', mode === 'new' ? 'claude --permission-mode auto' : 'claude --continue --permission-mode auto'];
  const env = { ...cleanEnv(process.env), ...cfg.env, FORCE_COLOR: '1', COLORTERM: 'truecolor' };
  const proc = pty.spawn('cmd.exe', args, { name: 'xterm-256color', cols: s.cols, rows: s.rows, cwd: cfg.cwd, env, useConpty: true });
  s.proc = proc;
  s.exitCode = null;
  s.startedAt = new Date().toISOString();
  const banner = `\r\n\x1b[90m── ${s.title}: ${mode === 'new' ? 'новый разговор' : 'продолжаю последний разговор'} · ${new Date().toLocaleString('ru-RU')} ──\x1b[0m\r\n`;
  keep(s, banner);
  broadcast(s, { t: 'out', data: banner });
  proc.onData((data) => {
    s.lastOutputAt = Date.now();
    keep(s, data);
    broadcast(s, { t: 'out', data });
  });
  proc.onExit(({ exitCode }) => {
    s.proc = null;
    s.exitCode = exitCode;
    const line = `\r\n\x1b[90m── сессия закрыта (код ${exitCode}) ──\x1b[0m\r\n`;
    keep(s, line);
    broadcast(s, { t: 'out', data: line });
    broadcast(s, { t: 'state', session: summary(s) });
    log('exit', id, exitCode);
  });
  log('start', id, mode, proc.pid);
  broadcast(s, { t: 'state', session: summary(s) });
  return summary(s);
}

function keep(s, data) {
  s.buf.push(data);
  s.bytes += data.length;
  while (s.bytes > KEEP_BYTES && s.buf.length > 1) s.bytes -= s.buf.shift().length;
}

function stop(id) {
  const s = sessions.get(id);
  if (!s?.proc) return s ? summary(s) : null;
  try {
    s.proc.kill();
  } catch (e) {
    log('kill failed', id, e?.message);
  }
  return summary(s);
}

// ---------- server ----------

async function main() {
  if (await alreadyRunning()) {
    log('another bridge answers; this one exits');
    process.exit(0);
  }
  const token = randomBytes(24).toString('hex');
  const okToken = (t) => {
    if (typeof t !== 'string' || t.length !== token.length) return false;
    return timingSafeEqual(Buffer.from(t), Buffer.from(token));
  };
  const json = (res, code, body) => {
    res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(body));
  };
  const readBody = (req) =>
    new Promise((resolve) => {
      let raw = '';
      req.on('data', (c) => {
        raw += c;
        if (raw.length > 10_000) req.destroy();
      });
      req.on('end', () => {
        try {
          resolve(JSON.parse(raw || '{}'));
        } catch {
          resolve({});
        }
      });
    });

  const server = createServer(async (req, res) => {
    if (!okToken(req.headers['x-bridge-token'])) return json(res, 401, { error: 'token' });
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    try {
      if (req.method === 'GET' && url.pathname === '/ping') {
        for (const id of Object.keys(sessionConfig())) sessionOf(id);
        return json(res, 200, { ok: true, version: VERSION, pid: process.pid, sessions: [...sessions.values()].map(summary) });
      }
      if (req.method === 'POST' && url.pathname === '/start') {
        const b = await readBody(req);
        return json(res, 200, start(String(b.id), b.mode === 'new' ? 'new' : 'continue'));
      }
      if (req.method === 'POST' && url.pathname === '/stop') {
        const b = await readBody(req);
        return json(res, 200, stop(String(b.id)));
      }
      if (req.method === 'POST' && url.pathname === '/quit') {
        json(res, 200, { ok: true });
        for (const id of sessions.keys()) stop(id);
        setTimeout(() => process.exit(0), 300);
        return;
      }
      return json(res, 404, { error: 'not found' });
    } catch (e) {
      return json(res, 400, { error: String(e?.message ?? e) });
    }
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024 });
  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const s = url.pathname === '/attach' ? sessionOf(url.searchParams.get('id') ?? '') : null;
    if (!s || !okToken(url.searchParams.get('token'))) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      s.clients.add(ws);
      ws.send(JSON.stringify({ t: 'state', session: summary(s) }));
      ws.send(JSON.stringify({ t: 'buffer', data: s.buf.join('') }));
      ws.on('message', (raw) => {
        let m;
        try {
          m = JSON.parse(String(raw));
        } catch {
          return;
        }
        if (m.t === 'in' && typeof m.data === 'string' && s.proc) s.proc.write(m.data);
        if (m.t === 'resize' && Number.isInteger(m.cols) && Number.isInteger(m.rows) && m.cols > 10 && m.rows > 4 && m.cols < 500 && m.rows < 200) {
          s.cols = m.cols;
          s.rows = m.rows;
          try {
            s.proc?.resize(m.cols, m.rows);
          } catch {
            /* the process may be gone */
          }
        }
      });
      ws.on('close', () => s.clients.delete(ws));
    });
  });

  server.listen(0, '127.0.0.1', () => {
    const { port } = server.address();
    const tmp = STATE + '.tmp';
    writeFileSync(tmp, JSON.stringify({ port, token, pid: process.pid, version: VERSION, startedAt: new Date().toISOString() }));
    renameSync(tmp, STATE);
    log('listening', port, 'pid', process.pid);
  });
}

// run only when started as a program (node host.mjs), not when a check imports cleanEnv
const same = (a, b) => resolve(a).toLowerCase() === resolve(b).toLowerCase();
if (process.argv[1] && same(fileURLToPath(import.meta.url), process.argv[1])) {
  process.on('uncaughtException', (e) => log('uncaught', e?.stack ?? e));
  main();
}
