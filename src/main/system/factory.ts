import { DeskError } from '@shared/ipc';
import type { AppContext } from '../core/context';
import { MockProvider } from './mock-provider';
import { checkBaseUrl, OpenAICompatibleProvider } from './openai-compatible';
import type { ChatProvider } from './provider';

/** Providers brought by modules (the agent office registers "office"): id → factory, plus why it cannot be used right now. */
const custom = new Map<string, { make: (ctx: AppContext) => ChatProvider; problem: (ctx: AppContext) => string | null }>();
export function registerProvider(id: string, entry: { make: (ctx: AppContext) => ChatProvider; problem: (ctx: AppContext) => string | null }): void {
  custom.set(id, entry);
}
export const isCustomProvider = (id: string): boolean => custom.has(id);

/** Why the configured provider cannot be used, or null when it is ready. */
export function providerProblem(ctx: AppContext): string | null {
  const s = ctx.settings.section('assistant');
  if (s.provider === 'mock') return null;
  const own = custom.get(s.provider);
  if (own) return own.problem(ctx);
  if (!s.baseUrl) return 'base URL is not set';
  if (!s.model) return 'model is not set';
  return checkBaseUrl(s.baseUrl);
}

/** Provider selected in Settings → Система. The API key comes from safeStorage. */
export function createProvider(ctx: AppContext): ChatProvider {
  const s = ctx.settings.section('assistant');
  if (s.provider === 'mock') return new MockProvider();
  const own = custom.get(s.provider);
  if (own) return own.make(ctx);
  const problem = providerProblem(ctx);
  if (problem) throw new DeskError('UNAVAILABLE', problem);
  return new OpenAICompatibleProvider({
    baseUrl: s.baseUrl,
    model: s.model,
    apiKey: ctx.secrets.get('assistant.apiKey'),
    temperature: s.temperature,
    timeoutMs: s.requestTimeoutSec * 1000,
    fetch: ctx.http,
  });
}
