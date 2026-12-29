import type { AppContext } from '@main/core/context';
import type { SecretKey } from '@shared/secrets';
import { DeskError } from '@shared/ipc';
import { truncate, onDomain } from '@shared/text';
import { checkBaseUrl, OpenAICompatibleProvider } from '@main/system/openai-compatible';
import { ProviderError, type ChatMessage, type ChatResponse, type ToolSpec } from '@main/system/provider';
import type { AgentInfo, TraceMeta } from '../contract';
import { type RosterEntry } from './roster';
import type { AgentsService } from '../service';
import { CLI_MODELS, ClaudeCliProvider, isCli } from './claude-cli';
import { kindOf, OPUS_DAY_CAP, qualityBySlot, route, type Route } from './dispatch';
import { KeyPool, resolveKey, splitKeys } from '@main/core/keypool';
import { isContextOverflow, isTransient, retryDelayMs, roomAfterRefusal, SHRINK_STEPS, shrinkMessages } from './guards';
import type { AgentRunner } from './runner';
import { TRIAL_META, tryModel, type TrialModel, type TrialReport } from './engine-trial';

const keyOf = (slot: number): SecretKey => `agents.key.${slot}` as SecretKey;

/** Local servers (Ollama, LM Studio) need no key. */
const isLocal = (baseUrl: string): boolean => /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])/.test(baseUrl);

/** How long to leave an engine alone after it refused, from what it said. */
export function cooldownMinutes(error: string): number {
  const m = /HTTP (\d{3})/.exec(error);
  const code = m ? Number(m[1]) : 0;
  if (code === 429) {
    if (/per day|daily|quota|exhaust|billing/i.test(error)) return 360;
    const wait = retryAfterSeconds(error);
    return wait === null ? 10 : Math.max(1, Math.ceil(wait / 60) + 1);
  }
  // a model the plan does not include will not appear tomorrow: ask again in a week, not every day
  if (code === 403 && /tier_not_allowed|not available in your subscription/i.test(error)) return 10080;
  if (code === 401 || code === 402 || code === 403) return 1440;
  if (code === 400 && /tool call validation|failed_generation|thought_signature/i.test(error)) return 1;
  if (code >= 400 && code < 500) return 60;
  return 5;
}

/**
 * A refusal that waiting will not heal: the service wants payment, or does not accept the key. A
 * rate or daily limit (429, even when it mentions billing) is a rest, not a decision; a moderation refusal is about one
 * request, not the account.
 */
export function needsPayOrKey(error: string): boolean {
  const code = Number(/HTTP (\d{3})/.exec(error)?.[1] ?? 0);
  if (code === 429 || /moderation|flagged/i.test(error)) return false;
  if (code === 401 || code === 402 || code === 403) return true;
  return /payment required|insufficient (?:credits?|balance|funds)|(?:invalid|incorrect)[^a-z]*(?:api[^a-z]*)?key|pass a valid api key|api key not valid|unauthori[sz]ed|account (?:is )?(?:disabled|suspended|deactivated)|need a subscription/i.test(error);
}

/** "Please try again in 21.05s" / "in 850ms" from a rate-limit message, in seconds; null when absent. */
export function retryAfterSeconds(error: string): number | null {
  const m = /try again in ([\d.]+)\s*(ms|s|m)(?![a-z])/i.exec(error);
  if (!m) return null;
  const n = Number(m[1]);
  return m[2]!.toLowerCase() === 'ms' ? n / 1000 : m[2]!.toLowerCase() === 'm' ? n * 60 : n;
}


/**
 * Providers whose free plan may train on what we send. They only ever see client work (letters, public site
 * screening): never the brand, its lore and plans, and never the owner's chat.
 */
const TRAINING_HOSTS = ['api.mistral.ai'];

export function clientOnlyEngine(baseUrl: string): boolean {
  try {
    return TRAINING_HOSTS.includes(new URL(baseUrl).hostname.toLowerCase());
  } catch {
    return false;
  }
}

/** Gemini wants a "thought signature" on every replayed function call, which other engines never produce: for it, tool steps are retold as plain text. */
export function flattenToolHistory(messages: ChatMessage[]): ChatMessage[] {
  const out: ChatMessage[] = [];
  const names = new Map<string, { name: string; args: string }>();
  for (const m of messages) {
    if (m.role === 'assistant' && m.toolCalls?.length) {
      for (const c of m.toolCalls) names.set(c.id, { name: c.name, args: c.arguments });
      if (m.content.trim()) out.push({ role: 'assistant', content: m.content });
    } else if (m.role === 'tool') {
      const call = names.get(m.toolCallId ?? '');
      out.push({ role: 'user', content: `Результат инструмента ${call?.name ?? m.name ?? '?'}(${call?.args ?? ''}):
${m.content}` });
    } else {
      out.push(m);
    }
  }
  return out;
}

const isGemini = (baseUrl: string): boolean => onDomain(baseUrl, 'generativelanguage.googleapis.com');

/** Reasoning models (Qwen, DeepSeek) may put their thinking into the answer: only the answer is kept. */
export const stripThinking = (text: string): string => text.replace(/<think>[\s\S]*?<\/think>/g, '').replace(/^[\s\S]*?<\/think>/, '').trim();

/** Local small models answer faster and more steadily without the thinking phase (Qwen3 switch). */
const quiet = (messages: ChatMessage[], baseUrl: string): ChatMessage[] =>
  isLocal(baseUrl) ? messages.map((m, i) => (i === 0 && m.role === 'system' ? { ...m, content: `/no_think\n${m.content}` } : m)) : messages;

/**
 * The model engines as the runner uses them: which are ready (a key, not resting, budget left), the key pool, the
 * probe and the model lists, and chat() itself — the dispatcher's route, failover to the next engine or key, retries
 * after a network blip or a per-minute limit, a too long context cut down.
 */
export class RunnerEngines {
  constructor(
    private readonly runner: AgentRunner,
    private readonly ctx: AppContext,
    private readonly svc: AgentsService,
  ) {}

  private readonly pool = new KeyPool();

  /** The longest request an engine took, learned from its refusals (slot and model → characters); forgotten at a restart. */
  private readonly longest = new Map<string, number>();

  /** Is there an engine that can answer right now (a key, not resting, budget left)? */
  anyReady(): boolean {
    return this.ready().length > 0;
  }

  /**
   * The engines that can answer right now, in priority order, as a caller outside a task sees them (no client-only
   * engine): the habitat's two review keys pick engines of different families from it.
   */
  readyEngines(): { slot: number; name: string; model: string; cli: boolean; local: boolean }[] {
    return this.ready()
      .filter((e) => !clientOnlyEngine(e.base_url))
      .map((e) => ({ slot: e.slot, name: e.name, model: e.model, cli: isCli(e.base_url), local: isLocal(e.base_url) }));
  }

  /** The slot's own secret, or the one of another slot of the same provider (see resolveKey). */
  private rawKey(slot: number): string | null {
    return resolveKey(slot, this.svc.engineBook.engineRows(), (s) => this.ctx.secrets.get(keyOf(s)));
  }

  /** A local engine and the Claude Code subscription need no key: for them «has a key» is always true. */
  hasKey(slot: number): boolean {
    const e = this.svc.engineBook.engineRows().find((x) => x.slot === slot);
    if (e && (isLocal(e.base_url) || isCli(e.base_url))) return true;
    return this.rawKey(slot) !== null;
  }

  /** The keys of one engine (several may be stored, separated by a comma). */
  private keysOf(slot: number): string[] {
    return splitKeys(this.rawKey(slot));
  }

  /** Model ids the engine's service lists (OpenAI-style GET /models with the stored key). */
  async models(slot: number): Promise<string[]> {
    const e = this.svc.engineBook.engineRows().find((x) => x.slot === slot);
    if (!e) throw new DeskError('NOT_FOUND', 'движок не найден');
    if (isCli(e.base_url)) return CLI_MODELS;
    const problem = checkBaseUrl(e.base_url);
    if (problem) throw new DeskError('VALIDATION', problem);
    const key = this.keysOf(slot)[0] ?? null;
    const response = await this.ctx.http(`${e.base_url.replace(/\/+$/, '')}/models`, {
      headers: key ? { authorization: `Bearer ${key}` } : {},
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) throw new DeskError('UNAVAILABLE', `HTTP ${response.status}: ${truncate(await response.text(), 200)}`);
    const body = (await response.json()) as { data?: { id?: unknown }[] };
    return (body.data ?? [])
      .map((m) => (typeof m.id === 'string' ? m.id.replace(/^models\//, '') : ''))
      .filter(Boolean)
      .sort();
  }

  /**
   * A new engine checks itself: a key just saved, or an engine with a key that
   * has never answered, gets one tiny request (a few tokens of its free quota) and its card shows the answer — «ок» or
   * the provider's own words. Cloudflare's address needs the account's id: it is asked for with the token and put in.
   */
  async probe(slot: number): Promise<{ ok: boolean; text: string }> {
    let e = this.svc.engineBook.engineRows().find((x) => x.slot === slot);
    if (!e || isCli(e.base_url) || isLocal(e.base_url)) return { ok: true, text: 'без ключа — не проверяю' };
    const key = this.keysOf(slot)[0];
    if (!key) return { ok: false, text: 'нет ключа' };
    const fail = (text: string) => {
      this.svc.engineBook.engineResult(slot, false, `проверка: ${text}`, null);
      this.ctx.log.warn(`agents: проверка движка №${slot} ${e!.name} — ${text}`);
      return { ok: false, text };
    };
    if (e.base_url.includes('ID_АККАУНТА') || /\{account_id\}/i.test(e.base_url)) {
      try {
        const r = await this.ctx.http('https://api.cloudflare.com/client/v4/accounts', { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(20_000) });
        const j = (await r.json()) as { result?: { id?: string }[] };
        const ids = (j.result ?? []).map((a) => a.id ?? '').filter((id) => /^[0-9a-f]{32}$/i.test(id));
        if (!r.ok || ids.length !== 1) return fail(`Cloudflare не назвал ID аккаунта по этому токену (HTTP ${r.status}) — впиши Account ID в поле «Адрес» вместо ID_АККАУНТА (Workers AI → Use REST API) и нажми «применить»`);
        this.svc.engineBook.saveEngine({ slot, name: e.name, baseUrl: e.base_url.replace(/ID_АККАУНТА|\{account_id\}/i, ids[0]!), model: e.model, priority: e.priority, enabled: e.enabled === 1, reqCap: e.req_cap, tokenCap: e.token_cap });
        e = this.svc.engineBook.engineRows().find((x) => x.slot === slot)!;
        this.ctx.log.info(`agents: движок №${slot} ${e.name} — ID аккаунта Cloudflare найден по токену и вписан в адрес`);
      } catch (err) {
        return fail(`Cloudflare не ответил (${(err as Error).message})`);
      }
    }
    const problem = checkBaseUrl(e.base_url);
    if (problem) return fail(problem);
    const ask = (url: string) =>
      this.ctx.http(`${url.replace(/\/+$/, '')}/chat/completions`, {
        method: 'POST',
        headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
        body: JSON.stringify({ model: e!.model, messages: [{ role: 'user', content: 'Ответь одним словом: ок' }], max_tokens: 8 }),
        signal: AbortSignal.timeout(45_000),
      });
    try {
      let r = await ask(e.base_url);
      // a Zhipu key made on the Chinese site (bigmodel.cn) is refused by z.ai and the other way round: the other door is tried
      const zhipu: Record<string, string> = { 'https://api.z.ai/api/paas/v4': 'https://open.bigmodel.cn/api/paas/v4', 'https://open.bigmodel.cn/api/paas/v4': 'https://api.z.ai/api/paas/v4' };
      const other = zhipu[e.base_url.replace(/\/+$/, '')];
      if (r.status === 401 && other) {
        const r2 = await ask(other);
        if (r2.ok) {
          this.svc.engineBook.saveEngine({ slot, name: e.name, baseUrl: other, model: e.model, priority: e.priority, enabled: e.enabled === 1, reqCap: e.req_cap, tokenCap: e.token_cap });
          this.ctx.log.info(`agents: движок №${slot} ${e.name} — ключ с другой площадки Zhipu, адрес переключён на ${other}`);
          e = this.svc.engineBook.engineRows().find((x) => x.slot === slot)!;
          r = r2;
        }
      }
      if (!r.ok) return fail(`HTTP ${r.status}: ${truncate(await r.text(), 180)}${other && r.status === 401 ? ' — ключ не подошёл ни к z.ai, ни к bigmodel.cn: скопируй его заново целиком' : ''}`);
      const j = (await r.json()) as { choices?: { message?: { content?: unknown } }[] };
      if (!Array.isArray(j.choices)) return fail('ответ без choices — не похоже на OpenAI-совместимый адрес');
      this.svc.engineBook.engineResult(slot, true, '', null);
      this.ctx.log.info(`agents: проверка движка №${slot} ${e.name} (${e.model}) — отвечает`);
      return { ok: true, text: 'отвечает' };
    } catch (err) {
      return fail((err as Error).message);
    }
  }

  private trying = false;

  /** Runs the trial (engine-trial.ts) in the background: the slot's own model first, then the candidates, on its stored key. */
  trial(slot: number, candidates: readonly string[]): void {
    if (this.trying) throw new DeskError('CONFLICT', 'испытание уже идёт');
    const e = this.svc.engineBook.engineRows().find((x) => x.slot === slot);
    if (!e) throw new DeskError('NOT_FOUND', 'движок не найден');
    if (isCli(e.base_url) || isLocal(e.base_url)) throw new DeskError('VALIDATION', 'испытание — для облачных движков с ключом');
    const key = this.keysOf(slot)[0] ?? null;
    if (!key) throw new DeskError('VALIDATION', 'у движка нет ключа');
    this.trying = true;
    const models: TrialModel[] = [];
    const save = (status: TrialReport['status']): void => {
      const report: TrialReport = { at: this.ctx.clock.now().toISOString(), slot, status, models };
      this.svc.setMeta(TRIAL_META, JSON.stringify(report));
      this.ctx.events.emit({ type: 'data:changed', namespace: 'agents' });
    };
    save('running');
    void (async () => {
      for (const model of new Set([e.model, ...candidates])) {
        models.push(await tryModel(this.ctx, { baseUrl: e.base_url, key }, model));
        save('running');
      }
    })()
      .catch((error: unknown) => this.ctx.log.warn('agents: испытание движка сорвалось', error))
      .finally(() => {
        this.trying = false;
        save('done');
      });
  }

  /** Engines that can take a request right now, best first. */
  ready(heavy = false): ReturnType<AgentsService['engineBook']['engineRows']> {
    const now = this.ctx.clock.now().getTime();
    const rows = this.svc.engineBook.engineRows();
    // heavy work: cloud engines first, local ones last (the local small model is still better than nothing)
    const ordered = heavy ? [...rows.filter((e) => !isLocal(e.base_url)), ...rows.filter((e) => isLocal(e.base_url))] : rows;
    return ordered.filter((e) => {
      if (e.enabled !== 1) return false;
      if (e.cooldown_until && new Date(e.cooldown_until).getTime() > now) return false;
      if (!this.svc.engineBook.withinBudget(e)) return false;
      if (isLocal(e.base_url) || isCli(e.base_url)) return true;
      const keys = this.keysOf(e.slot);
      return keys.length > 0 && !this.pool.allResting(e.slot, keys.length, now);
    });
  }

  /**
   * The dispatcher's order of engines and Claude model for one task (dispatch.ts): its kind (given, or read from the agent
   * and title), how much of the Claude engine's day is used, today's Opus count and this kind's quality ledger.
   */
  routeFor(taskId: number, title: string, agent: AgentInfo, stock: RosterEntry | undefined): Route {
    const kind = kindOf({ title, kind: this.svc.taskMeta(taskId).kind }, { slug: agent.slug, department: agent.department, outbound: agent.outbound }, stock);
    this.svc.setKind(taskId, kind);
    // only the engines that can answer now, as chat() takes them: the reason in the log then names one that really answers
    const engines = this.ready(Boolean(stock?.heavy)).filter((e) => agent.scope === 'client' || !clientOnlyEngine(e.base_url));
    const cli = this.svc.engineBook.engineRows().find((e) => isCli(e.base_url));
    const used = cli && cli.day_key === this.svc.engineBook.dayKey() ? cli.day_req : 0;
    const cliYoung = cli ? (cli.req_cap > 0 ? used < cli.req_cap / 2 : used < 40) : false;
    // the owner's choice for the system's scout and sieve: Claude first on any PC, whatever slot it has there
    const favourite = agent.preferSlot || (stock?.claude ? (engines.find((e) => isCli(e.base_url))?.slot ?? 0) : 0);
    return route({ kind, engines, favourite, cliYoung, opusLeft: this.svc.engineBook.opusToday() < OPUS_DAY_CAP, quality: qualityBySlot(this.svc.engineBook.ledger(14), kind) });
  }

  /**
   * One model call; if the first engine refuses, the next takes the very same conversation. Returns null when nobody can
   * answer. `after` = engines that just kept silent on this very conversation: they are asked last.
   */
  async chat(taskId: number | null, messages: ChatMessage[], tools: ToolSpec[], heavy = false, signal?: AbortSignal, preferSlot = 0, after?: ReadonlySet<number>): Promise<ChatResponse | null> {
    const note = (text: string, kind: string, meta: TraceMeta | null = null): void => {
      if (taskId !== null) this.svc.appendLog(taskId, text, kind, null, meta);
    };
    // the agent's own favourite engine (or, outside a task, the caller's) goes first; the rest keep their order as fallback
    const agent = taskId !== null ? this.svc.agent(this.svc.task(taskId).agentId) : null;
    const favourite = agent ? agent.preferSlot : preferSlot;
    // an engine that may train on our requests takes client work only
    const order = this.ready(heavy).filter((e) => agent?.scope === 'client' || !clientOnlyEngine(e.base_url));
    // a task the dispatcher routed takes its order (the favourite is already first in it); other calls keep the old rule
    const routed = taskId !== null ? this.runner.routes.get(taskId) : undefined;
    if (routed) {
      const pos = new Map(routed.order.map((slot, i) => [slot, i]));
      order.sort((x, y) => (pos.get(x.slot) ?? Number.MAX_SAFE_INTEGER) - (pos.get(y.slot) ?? Number.MAX_SAFE_INTEGER));
    } else if (favourite) order.sort((x, y) => Number(y.slot === favourite) - Number(x.slot === favourite));
    if (after?.size) order.sort((x, y) => Number(after.has(x.slot)) - Number(after.has(y.slot)));
    const nowMs = (): number => this.ctx.clock.now().getTime();
    const size = messages.reduce((n, m) => n + m.content.length, tools.length ? JSON.stringify(tools).length : 0);
    for (const e of order) {
      // an engine whose minute holds less than this request would only refuse it again (each letter used to knock first)
      if (size > (this.longest.get(`${e.slot} ${e.model}`) ?? Infinity)) {
        note(`${e.name}: запрос для него длинный, беру следующий движок`, 'wait');
        continue;
      }
      const stored = this.keysOf(e.slot);
      // a local engine has no key; a cloud one tries each free key in turn before the engine as a whole is given up on
      const candidates: { key: string | null; index: number }[] = isLocal(e.base_url) || isCli(e.base_url) ? [{ key: null, index: -1 }] : this.pool.available(e.slot, stored, nowMs());
      let refused = 0; // keys of this engine that answered «pay» or «key not accepted» in this round
      for (const [attemptNo, cand] of candidates.entries()) {
        const began = performance.now();
        try {
          // the Claude subscription engine answers with the model the dispatcher chose for this kind of work
          const useModel = isCli(e.base_url) && routed ? routed.cliModel : e.model;
          const provider = isCli(e.base_url)
            ? new ClaudeCliProvider({ baseUrl: e.base_url, model: useModel })
            : new OpenAICompatibleProvider({
                baseUrl: e.base_url,
                model: e.model,
                apiKey: cand.key,
                temperature: 0.5,
                timeoutMs: 120_000,
                fetch: this.ctx.http,
              });
          const problem = isCli(e.base_url) ? null : checkBaseUrl(e.base_url);
          if (problem) throw new ProviderError(problem);
          // asked for the final word without tools, a model that sees its earlier calls makes one more, and Groq refuses the
          // whole answer («tool choice is none, but model called a tool»): the calls are retold as text then, as for Gemini
          const plain = isGemini(e.base_url) || tools.length === 0;
          let wire = quiet(plain ? flattenToolHistory(messages) : messages, e.base_url);
          const once = (): Promise<ChatResponse> => provider.chat({ messages: wire, ...(tools.length ? { tools } : {}), ...(signal ? { signal } : {}) });
          // a blip (5xx, timeout, dropped connection) gets a short jittered wait on the same key; an overlong prompt is cut back once
          const send = async (): Promise<ChatResponse> => {
            let blips = 0;
            const room: number[] = [...SHRINK_STEPS];
            for (;;) {
              try {
                return await once();
              } catch (err) {
                if (signal?.aborted) throw err;
                const text = err instanceof Error ? err.message : String(err);
                if (isContextOverflow(text)) {
                  let cut = wire;
                  while (cut === wire && room.length) cut = shrinkMessages(wire, room.shift()!);
                  if (cut !== wire) {
                    wire = cut;
                    note(`${e.name}: контекст слишком длинный — обрезала старые ответы инструментов, повторяю`, 'wait');
                    continue;
                  }
                }
                const delay = isTransient(text) ? retryDelayMs(blips, Math.random()) : null;
                if (delay === null) throw err;
                blips += 1;
                note(`${e.name}: сбой связи, повтор через ${(delay / 1000).toFixed(1)} с`, 'wait');
                await this.ctx.clock.wait(delay);
              }
            }
          };
          let response: ChatResponse;
          try {
            response = await send();
          } catch (first) {
            // a per-minute limit clears in seconds: wait for it instead of handing the work over (only when no other key is left to try)
            const wait = first instanceof Error && /HTTP 429/.test(first.message) ? retryAfterSeconds(first.message) : null;
            const spare = attemptNo < candidates.length - 1;
            if (wait === null || wait > 45 || spare) throw first;
            note(`${e.name}: лимит в минуту, жду ${Math.ceil(wait) + 1} с`, 'wait');
            await this.ctx.clock.wait((wait + 1) * 1000);
            response = await send();
          }
          response = { ...response, message: { ...response.message, content: stripThinking(response.message.content) } };
          if (cand.index >= 0) this.pool.used(e.slot, cand.index, stored.length);
          const spent = (response.usage?.promptTokens ?? 0) + (response.usage?.completionTokens ?? 0);
          this.svc.engineBook.spend(e.slot, spent);
          this.svc.engineBook.engineResult(e.slot, true, '', null);
          if (taskId !== null) this.svc.markEngine(taskId, e.slot, response.model ?? useModel);
          if (isCli(e.base_url) && useModel === 'opus') this.svc.engineBook.countOpus();
          this.ctx.health.ok(`engine.${e.slot}`, `движок ${e.name}`);
          this.ctx.health.ok('engines', 'движки агентов (хоть один отвечает)');
          note(`${e.name}${stored.length > 1 ? ` [ключ ${cand.index + 1}/${stored.length}]` : ''} (${response.model ?? e.model}): ответ, ${spent} ток.`, 'engine', {
            engine: e.name,
            model: response.model ?? useModel,
            tokens: spent,
            ms: performance.now() - began,
            ...(taskId !== null && this.runner.stepNo.has(taskId) ? { step: this.runner.stepNo.get(taskId)! } : {}),
          });
          return response;
        } catch (error) {
          if (signal?.aborted) throw error;
          const message = error instanceof Error ? error.message : String(error);
          // too long for this engine is about this request, not the engine: shorter work still goes to it at once. It
          // used to rest for an hour, so one long letter took the free engine away from everybody
          if (isContextOverflow(message)) {
            this.longest.set(`${e.slot} ${e.model}`, roomAfterRefusal(message, size));
            note(`${e.name}: запрос не помещается (${truncate(message, 120)}) → передаю следующему движку`, 'wait');
            break;
          }
          const until = new Date(nowMs() + cooldownMinutes(message) * 60_000);
          if (cand.index >= 0) this.pool.rest(e.slot, cand.index, until.getTime());
          const lastKey = attemptNo === candidates.length - 1;
          // the engine itself rests only when no key of it is left
          if (lastKey) this.svc.engineBook.engineResult(e.slot, false, message, until.toISOString());
          note(`${e.name}${stored.length > 1 ? ` [ключ ${cand.index + 1}]` : ''}: ${truncate(message, 160)} → ${lastKey ? 'передаю следующему движку' : 'беру следующий ключ'}`, 'error');
          this.ctx.log.warn(`agent engine ${e.name} failed`, error);
          // a refused key / ended account is broken until a person fixes it; a rate limit or a rest is normal for free engines.
          // (Once the codes here were never seen: the word boundaries around them had turned into backspace characters.)
          if (needsPayOrKey(message)) {
            refused += 1;
            // every key of a cloud engine refused, so waiting will not heal it. It is switched off and
            // left alone until the owner decides (a new key, payment, or back on by hand), instead of being knocked on
            // every day and shouting every 12 hours, as Mistral's «402» did for a week.
            if (lastKey && refused === stored.length && candidates.length === stored.length && !isLocal(e.base_url) && !isCli(e.base_url)) this.switchOff(e, message);
            else this.ctx.health.fail(`engine.${e.slot}`, `движок ${e.name}`, { error: truncate(message, 160), hint: 'ключ или аккаунт движка не принят: Офис → Движки (новый ключ или другой движок первым)' });
          }
        }
      }
    }
    return null;
  }

  /** An engine that wants payment or a new key: off, marked, one toast; back on only by the owner (Офис → Движки). */
  private switchOff(e: { slot: number; name: string }, message: string): void {
    const d = this.ctx.clock.now();
    const day = `${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')}`;
    this.svc.engineBook.switchOffEngine(e.slot, `нужна оплата или ключ — выключен ${day}, ждёт твоего решения: ${truncate(message, 200)}`);
    this.ctx.health.retire(`engine.${e.slot}`, 'выключен до решения: нужна оплата или ключ');
    this.ctx.activity.add('agents', 'engine.off', { name: e.name, error: truncate(message, 120) }, e.slot);
    this.ctx.notifier.show({ title: `Выключила движок: ${e.name}`, body: `Нужна оплата или ключ: ${truncate(message, 120)} · Включить: Офис → Движки`.slice(0, 240), kind: 'system', tone: 'new' });
  }
}
