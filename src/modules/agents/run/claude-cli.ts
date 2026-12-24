import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { ProviderError, type ChatMessage, type ChatProvider, type ChatRequest, type ChatResponse, type ToolSpec } from '@main/system/provider';
import { textToolCalls } from './guards';

/**
 * An engine that runs on a Claude subscription instead of a paid API key: each call is one headless `claude -p`
 * (Claude Code, logged in by the owner), so it spends the plan's limits, not money. Address form:
 *   claude-cli://local                      — the account Claude Code is logged into on this PC
 *   claude-cli://local?config=D:\claude-eye — another account (its own CLAUDE_CONFIG_DIR), e.g. a second plan for the Eye
 * Claude Code's own tools are switched off (--tools ""), no MCP, no saved session; it only answers. The office's tools are
 * described in the prompt and called as `<tool_call>{json}</tool_call>`, which the runner already understands.
 */

export const isCli = (baseUrl: string): boolean => baseUrl.startsWith('claude-cli://');

/**
 * The model's name as it may stand in a command line. `claude` on Windows is a .cmd, which starts only through a shell,
 * and there a name like «sonnet & del …» would be a second command. The field is free text in Settings, so it is checked here.
 */
export function cliModel(name: string): string {
  const model = name.trim() || 'sonnet';
  if (!/^[a-z0-9][\w.:@/-]*(?:\[1m\])?$/i.test(model)) throw new ProviderError(`claude-cli: «${model.slice(0, 40)}» is not a model name`);
  return model;
}

export const CLI_MODELS = ['sonnet', 'opus', 'haiku'];

/**
 * The full id of the model that did the answering, from the CLI's `modelUsage` (the one that wrote the most), or null.
 * «sonnet» is an alias: on 21.12 the CLI's defaults moved, and an alias that starts pointing at another model leaves
 * no trace in a journal that keeps only the alias.
 */
export function servedOf(body: { modelUsage?: Record<string, { outputTokens?: number } | undefined> } | null): string | null {
  const usage = body?.modelUsage;
  if (!usage || typeof usage !== 'object') return null;
  const best = Object.entries(usage).sort((a, b) => (b[1]?.outputTokens ?? 0) - (a[1]?.outputTokens ?? 0))[0];
  return best?.[0] || null;
}

/** alias → the full id that answered under it last, in this run of the app */
const servedUnder = new Map<string, string>();

/** The full id that answered under this alias last (since the app started), or null when none has answered yet. */
export const servedModel = (alias: string): string | null => servedUnder.get(alias) ?? null;

/**
 * Whether the model behind `last` (a full id, or a bare alias written before 23.12) is no longer the one answering
 * under its alias. Unknown either way = no.
 */
export function modelShifted(last: string, served: (alias: string) => string | null = servedModel): boolean {
  const alias = CLI_MODELS.find((a) => last === a || last.toLowerCase().includes(a));
  if (!alias) return false;
  const now = served(alias);
  return !!now && now !== last;
}

function claudeBin(): string {
  const npm = process.env['APPDATA'] ? path.join(process.env['APPDATA'], 'npm', 'claude.cmd') : '';
  return npm && existsSync(npm) ? npm : 'claude';
}

const roleName: Record<string, string> = { user: 'USER', assistant: 'ASSISTANT', tool: 'TOOL RESULT', system: 'SYSTEM' };

/** The whole conversation as one prompt (the CLI takes a single message); the system part goes to --system-prompt. */
export function renderPrompt(messages: ChatMessage[], tools: ToolSpec[]): { system: string; prompt: string } {
  const system = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
  const turns = messages
    .filter((m) => m.role !== 'system')
    .map((m) => {
      const calls = m.toolCalls?.length ? `\n${m.toolCalls.map((c) => `<tool_call>{"name": ${JSON.stringify(c.name)}, "arguments": ${c.arguments || '{}'}}</tool_call>`).join('\n')}` : '';
      return `### ${roleName[m.role] ?? m.role}${m.name ? ` (${m.name})` : ''}\n${m.content}${calls}`;
    })
    .join('\n\n');
  const toolPart = tools.length
    ? [
        '## Tools you may call',
        ...tools.map((t) => `- ${t.name}: ${t.description}\n  arguments (JSON schema): ${JSON.stringify(t.parameters)}`),
        '',
        'To call tools, answer ONLY with one or more lines `<tool_call>{"name": "<tool>", "arguments": {...}}</tool_call>` and nothing else; the results come back in the next turn. When you have enough, answer normally without any tool_call.',
      ].join('\n')
    : '';
  return { system, prompt: [toolPart, turns, '### ASSISTANT'].filter(Boolean).join('\n\n') };
}

/** The CLI of this computer is older than the flag. */
export const unknownSafeMode = (error: string): boolean => /unknown option\W+--safe-mode/i.test(error);
export const unknownEffort = (error: string): boolean => /unknown option\W+--effort/i.test(error);

/**
 * The thinking effort of every call, set and not left to the CLI's default (23.12, quest #56): on 21.12 Claude Code
 * started every model at «medium» instead of what was kept before, and a rule tested at one effort may stop holding at
 * another without anyone seeing it. Medium is what the agents ran on since then; a change here is a model change for
 * the rule tests (habitat/rule-tests.ts reruns them when the served model moves).
 */
export const EFFORT = 'medium';

export class ClaudeCliProvider implements ChatProvider {
  readonly id = 'claude-cli';
  readonly name = 'Claude (подписка)';
  readonly model: string;
  private readonly configDir: string | null;
  private readonly timeoutMs: number;

  constructor(options: { baseUrl: string; model: string; timeoutMs?: number }) {
    this.model = cliModel(options.model);
    this.timeoutMs = options.timeoutMs ?? 180_000;
    let config: string | null = null;
    try {
      config = new URL(options.baseUrl.replace(/^claude-cli:/, 'http:')).searchParams.get('config');
    } catch {
      /* no options */
    }
    this.configDir = config;
  }

  /**
   * Without `--safe-mode` every call carries the terminal's own CLAUDE.md, hooks and plugins: 2.5 thousand tokens of
   * somebody else's instructions before the task. An older CLI that does not know the flag is asked without it.
   */
  private static safeMode = true;
  /** an older CLI that does not know `--effort` is asked without it */
  private static effort = true;

  async chat(request: ChatRequest): Promise<ChatResponse> {
    try {
      return await this.askSafe(request);
    } catch (error) {
      if (!ClaudeCliProvider.effort || !unknownEffort(String(error))) throw error;
      ClaudeCliProvider.effort = false;
      return this.askSafe(request);
    }
  }

  private async askSafe(request: ChatRequest): Promise<ChatResponse> {
    if (!ClaudeCliProvider.safeMode) return this.ask(request, false);
    try {
      return await this.ask(request, true);
    } catch (error) {
      if (!unknownSafeMode(String(error))) throw error;
      ClaudeCliProvider.safeMode = false;
      return this.ask(request, false);
    }
  }

  private ask(request: ChatRequest, safeMode: boolean): Promise<ChatResponse> {
    const { system, prompt } = renderPrompt(request.messages, request.tools ?? []);
    const cwd = 'D:/Claude-work/eye-cli';
    try {
      mkdirSync(cwd, { recursive: true });
    } catch {
      /* the folder exists */
    }
    const args = ['-p', '--output-format', 'json', '--model', this.model, ...(ClaudeCliProvider.effort ? ['--effort', EFFORT] : []), '--tools', '""', '--strict-mcp-config', '--no-session-persistence', ...(safeMode ? ['--safe-mode'] : [])];
    if (system.trim()) args.push('--system-prompt-file', '-');
    const env = { ...process.env, ...(this.configDir ? { CLAUDE_CONFIG_DIR: this.configDir } : {}) };
    return new Promise((resolve, reject) => {
      // the system prompt can be long: it goes through a temp file, the conversation through stdin
      const sysFile = path.join(cwd, `sys-${process.pid}-${Date.now()}.txt`);
      const finalArgs = system.trim() ? args.map((a) => (a === '-' ? `"${sysFile}"` : a)) : args;
      if (system.trim()) {
        try {
          writeFileSync(sysFile, system, 'utf8');
        } catch (e) {
          reject(new ProviderError(`claude-cli: cannot write the system prompt (${String(e)})`));
          return;
        }
      }
      const child = spawn(`"${claudeBin()}"`, finalArgs, { cwd, env, shell: true, windowsHide: true });
      let out = '';
      let err = '';
      const timer = setTimeout(() => child.kill(), this.timeoutMs);
      const cleanup = () => {
        clearTimeout(timer);
        try {
          rmSync(sysFile, { force: true });
        } catch {
          /* already gone */
        }
      };
      request.signal?.addEventListener('abort', () => child.kill(), { once: true });
      child.stdout.on('data', (d: Buffer) => (out += d.toString('utf8')));
      child.stderr.on('data', (d: Buffer) => (err += d.toString('utf8')));
      child.on('error', (e) => {
        cleanup();
        reject(new ProviderError(`claude-cli: ${e.message}`));
      });
      child.on('close', (code) => {
        cleanup();
        let body: {
          result?: string;
          is_error?: boolean;
          usage?: { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number };
          stop_reason?: string;
          modelUsage?: Record<string, { outputTokens?: number } | undefined>;
        } | null = null;
        try {
          body = JSON.parse(out.trim().split('\n').filter(Boolean).pop() ?? '');
        } catch {
          body = null;
        }
        if (!body || body.is_error || code !== 0) {
          const text = body?.result || err || out;
          // a hit plan limit behaves like a 429, so the office moves to the next engine and lets this one rest
          reject(new ProviderError(/limit|usage|rate/i.test(text) ? `HTTP 429: ${text.slice(0, 300)}` : `claude-cli (${code}): ${text.slice(0, 300)}`));
          return;
        }
        const content = body.result ?? '';
        const names = new Set((request.tools ?? []).map((t) => t.name));
        const parsed = names.size ? textToolCalls(content, names) : { calls: [], rest: content };
        const u = body.usage ?? {};
        const served = servedOf(body);
        if (served) servedUnder.set(this.model, served);
        resolve({
          message: { content: parsed.calls.length ? parsed.rest : content, toolCalls: parsed.calls },
          model: this.model,
          ...(served ? { served } : {}),
          finishReason: body.stop_reason === 'max_tokens' ? 'length' : 'stop',
          usage: { promptTokens: (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0), completionTokens: u.output_tokens ?? 0 },
        });
      });
      child.stdin.write(prompt, 'utf8');
      child.stdin.end();
    });
  }
}
