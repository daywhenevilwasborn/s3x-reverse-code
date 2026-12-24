#!/usr/bin/env node
// reverse-mcp.mjs — the MCP door of REVERSE for Claude Code (StarNet mcp/serve.js).
//
// Claude Code starts it over stdio:  claude mcp add --scope user reverse -- node "%APPDATA%\S3X DESK\bridge\reverse-mcp.mjs"
// It speaks newline-delimited JSON-RPC 2.0 on stdin/stdout (logs only to stderr) and passes every tool to the RUNNING
// REVERSE over 127.0.0.1 with the token REVERSE writes to <userData>/mcp.json at each start. It never opens the database
// itself (one owner per database). The tools are the modules' read-only ones plus propose_action, which only queues a
// proposal for the owner's click. With REVERSE closed it still answers and says so instead of failing.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const DESCRIPTOR = join(process.env.APPDATA ?? '', 'S3X DESK', 'mcp.json');
const VERSION = '1.0.0';

function door() {
  try {
    const d = JSON.parse(readFileSync(DESCRIPTOR, 'utf8'));
    return typeof d.port === 'number' && typeof d.token === 'string' ? d : null;
  } catch {
    return null;
  }
}

async function call(path, body) {
  const d = door();
  if (!d) throw new Error('REVERSE не запущен (нет mcp.json): открой программу');
  let res;
  try {
    res = await fetch(`http://127.0.0.1:${d.port}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-reverse-token': d.token },
      body: JSON.stringify(body ?? {}),
      signal: AbortSignal.timeout(120_000),
    });
  } catch (e) {
    throw new Error(`REVERSE не отвечает (${e?.cause?.code ?? e?.message ?? e}): открой программу`, { cause: e });
  }
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
  return json;
}

const write = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);

async function dispatch(m) {
  switch (m.method) {
    case 'initialize':
      return {
        protocolVersion: m.params?.protocolVersion ?? '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'reverse', version: VERSION },
        instructions:
          'REVERSE (S3X): read-only tools over the running app (leads, outreach, the office, notes, bids, gigs, signals, away_report, reverse_health). Changes only through propose_action: it queues a proposal that runs after the owner clicks confirm in REVERSE.',
      };
    case 'ping':
      return {};
    case 'tools/list':
      try {
        const { tools } = await call('/tools');
        return { tools: tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.parameters ?? { type: 'object', properties: {} } })) };
      } catch (e) {
        return { tools: [{ name: 'reverse_offline', description: `REVERSE недоступен: ${e.message}`, inputSchema: { type: 'object', properties: {} } }] };
      }
    case 'tools/call': {
      const name = m.params?.name;
      if (name === 'reverse_offline') return { content: [{ type: 'text', text: 'REVERSE закрыт: открой программу и спроси снова.' }], isError: true };
      try {
        const r = await call('/call', { name, arguments: m.params?.arguments ?? {} });
        const text = typeof r.result === 'string' ? r.result : JSON.stringify(r.result, null, 1);
        return { content: [{ type: 'text', text }], isError: r.isError === true };
      } catch (e) {
        return { content: [{ type: 'text', text: `REVERSE: ${e.message}` }], isError: true };
      }
    }
    default: {
      const err = new Error(`method not found: ${m.method}`);
      err.code = -32601;
      throw err;
    }
  }
}

const rl = createInterface({ input: process.stdin });
rl.on('line', (line) => {
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  if (msg === null || typeof msg !== 'object' || msg.id === undefined) return; // a notification: nothing to answer
  dispatch(msg)
    .then((result) => write({ jsonrpc: '2.0', id: msg.id, result }))
    .catch((e) => write({ jsonrpc: '2.0', id: msg.id, error: { code: e.code ?? -32000, message: String(e.message ?? e) } }));
});
rl.on('close', () => process.exit(0));
process.on('uncaughtException', (e) => process.stderr.write(`reverse-mcp: ${e?.stack ?? e}\n`));
