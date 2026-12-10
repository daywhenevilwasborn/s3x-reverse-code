import { randomBytes, timingSafeEqual } from 'node:crypto';
import { rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import { toDayKey } from '@shared/dates';
import type { AppContext } from './core/context';
import { parseToolArguments, truncateToolResult } from './system/guardrails';
import { moduleTools, PROPOSE_ACTION, proposeActionSpec, ProposeArgsSchema, toolSpec } from './system/tools';
import type { ToolSpec } from './system/provider';

/**
 * The door for Claude Code (22.11; StarNet mcp/serve.js): Llivel's and the Eye's sessions read REVERSE through the same
 * read-only tools the assistant has, instead of reading desk.db with scripts and changing it by hand. Writes do not exist
 * here: `propose_action` only puts a proposal in the pending list, and it runs after the owner's click, as everything else.
 *
 * The door: 127.0.0.1 only, a random port and a random token per start, written to `<userData>/mcp.json` (the bridge's
 * `reverse-mcp.mjs` reads it). A request must carry the token in `x-reverse-token`, must not come from a browser (an Origin
 * header is refused, so no web page can knock, even by DNS tricks) and must name the loopback host.
 */

export const DESCRIPTOR = 'mcp.json';
const MAX_BODY = 256 * 1024;
const RESULT_BUDGET = 24_000;

export interface LocalApi {
  port: number;
  token: string;
  close(): void;
}

/** What Claude Code sees: the modules' read-only tools and the proposal path. */
export function localTools(ctx: AppContext): { specs: ToolSpec[]; call(name: string, args: unknown): Promise<{ result: unknown; isError: boolean }> } {
  const tools = moduleTools(ctx);
  const byName = new Map(tools.map((t) => [t.name, t]));
  const kinds = ctx.actions.definitions().filter((k) => k.assistant);
  const specs = [...tools.map(toolSpec), ...(kinds.length ? [proposeActionSpec(kinds)] : [])];
  return {
    specs,
    call: async (name, args) => {
      const raw = JSON.stringify(args ?? {});
      if (name === PROPOSE_ACTION) {
        const parsed = parseToolArguments(ProposeArgsSchema, raw);
        if (!parsed.ok) return { result: { proposed: false, error: parsed.error }, isError: true };
        try {
          const action = ctx.actions.propose({ kind: parsed.args.kind, payload: parsed.args.payload, source: 'assistant', note: `Claude Code: ${parsed.args.reason ?? ''}` });
          // a change the autonomy level lets through runs at once: its result (e.g. «цель #123 …») tells the terminal where to look
          const done = action.status === 'done';
          return { result: { proposed: true, action_id: action.id, title: action.title, status: done ? 'done_automatically' : 'pending_user_confirmation', ...(done && action.result ? { result: action.result } : {}) }, isError: false };
        } catch (e) {
          return { result: { proposed: false, error: e instanceof Error ? e.message : String(e) }, isError: true };
        }
      }
      const tool = byName.get(name);
      if (!tool) return { result: { error: `unknown tool "${name}"` }, isError: true };
      const parsed = parseToolArguments(tool.args, raw);
      if (!parsed.ok) return { result: { error: parsed.error }, isError: true };
      const now = ctx.clock.now();
      try {
        const out = await tool.run(parsed.args, { db: ctx.readDb, now, today: toDayKey(now), settings: ctx.settings.get(), userText: '' });
        return { result: JSON.parse(truncateToolResult(out, RESULT_BUDGET).json) as unknown, isError: false };
      } catch (e) {
        return { result: { error: e instanceof Error ? e.message : String(e) }, isError: true };
      }
    },
  };
}

const json = (res: ServerResponse, status: number, body: unknown): void => {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
};

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new Error('too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

/** One request through the door (exported for tests: the checks, not the socket). */
export async function handleLocal(ctx: AppContext, token: string, req: { method?: string; url?: string; headers: Record<string, string | string[] | undefined> }, body: string): Promise<{ status: number; body: unknown }> {
  if (req.method !== 'POST') return { status: 405, body: { error: 'POST only' } };
  if (req.headers['origin'] !== undefined) return { status: 403, body: { error: 'not for browsers' } };
  const host = String(req.headers['host'] ?? '');
  if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host)) return { status: 403, body: { error: 'loopback only' } };
  const given = Buffer.from(String(req.headers['x-reverse-token'] ?? ''));
  const want = Buffer.from(token);
  if (given.length !== want.length || !timingSafeEqual(given, want)) return { status: 401, body: { error: 'bad token' } };
  let input: { name?: unknown; arguments?: unknown } = {};
  try {
    input = body.trim() ? (JSON.parse(body) as typeof input) : {};
  } catch {
    return { status: 400, body: { error: 'body is not JSON' } };
  }
  const tools = localTools(ctx);
  if (req.url === '/tools') return { status: 200, body: { tools: tools.specs } };
  if (req.url === '/call') {
    if (typeof input.name !== 'string') return { status: 400, body: { error: 'name is required' } };
    ctx.activity.add('core', 'mcp.call', { tool: input.name });
    return { status: 200, body: await tools.call(input.name, input.arguments) };
  }
  return { status: 404, body: { error: 'no such path' } };
}

/** Opens the door on a random loopback port and writes where it is; `close()` shuts it and removes the note. */
export function startLocalApi(ctx: AppContext): Promise<LocalApi> {
  const token = randomBytes(24).toString('hex');
  const file = join(ctx.paths.userData, DESCRIPTOR);
  const server: Server = createServer((req, res) => {
    void readBody(req)
      .then((body) => handleLocal(ctx, token, req, body))
      .then((r) => json(res, r.status, r.body))
      .catch((e: unknown) => json(res, 400, { error: e instanceof Error ? e.message : String(e) }));
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      writeFileSync(file, JSON.stringify({ port, token, pid: process.pid, at: new Date().toISOString() }), 'utf8');
      resolve({
        port,
        token,
        close: () => {
          server.close();
          try {
            rmSync(file, { force: true });
          } catch {
            /* gone already */
          }
        },
      });
    });
  });
}
