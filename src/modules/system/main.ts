import type { AppContext } from '@main/core/context';
import { perContext } from '@main/core/per-context';
import { migrationsFromFiles } from '@main/db/migrate';
import { implement } from '@main/ipc/router';
import { defineModule } from '@main/module-types';
import { askAssistant } from '@main/system/assistant';
import { createProvider, isCustomProvider, providerProblem } from '@main/system/factory';
import { PersonaStore } from '@main/system/persona';
import type { ChatProvider } from '@main/system/provider';
import { modelSummarizer } from '@main/system/summarize';
import { moduleTools, PROPOSE_ACTION } from '@main/system/tools';
import { systemContract, type ProviderInfo } from './contract';
import { ChatStore } from './store';

const migrations = migrationsFromFiles(import.meta.glob<string>('./migrations/*.sql', { query: '?raw', import: 'default', eager: true }));

export const chatStore = perContext((ctx: AppContext) => new ChatStore(ctx.db, ctx.clock));
export const personaStore = perContext((ctx: AppContext) => new PersonaStore(ctx.paths.personaFile));

/** Tests and evals may swap the provider for a context. */
const providerOverrides = new WeakMap<AppContext, ChatProvider>();
export function overrideProvider(ctx: AppContext, provider: ChatProvider): void {
  providerOverrides.set(ctx, provider);
}
const providerFor = (ctx: AppContext): ChatProvider => providerOverrides.get(ctx) ?? createProvider(ctx);

/** Questions in flight, by conversation: «стоп» aborts the request to the model. */
const inflight = new Map<string, AbortController>();

export function askSystem(ctx: AppContext, conversation: string, text: string, context?: { screen: string; id?: number | undefined }) {
  inflight.get(conversation)?.abort();
  const controller = new AbortController();
  inflight.set(conversation, controller);
  return askAssistant({ ctx, provider: providerFor(ctx), persona: personaStore(ctx), summarizer: modelSummarizer(providerFor(ctx)), store: chatStore(ctx) }, conversation, text, context, controller.signal).finally(() => {
    if (inflight.get(conversation) === controller) inflight.delete(conversation);
  });
}

export function cancelAsk(conversation: string): boolean {
  const c = inflight.get(conversation);
  if (!c) return false;
  c.abort();
  return true;
}

export default defineModule({
  id: 'system',
  migrations,

  init: (ctx) => {
    personaStore(ctx).read(); // seeds persona.md from resources/persona.default.md
  },

  ipc: (ctx) => {
    const store = chatStore(ctx);
    const persona = personaStore(ctx);
    const personaInfo = () => ({ ...persona.read(), path: ctx.paths.personaFile });
    return [
      implement(systemContract, {
        ask: ({ conversation, text, context }) => askSystem(ctx, conversation, text, context),
        cancel: ({ conversation }) => ({ cancelled: cancelAsk(conversation) }),
        history: ({ conversation }) => store.history(conversation),
        conversations: () => store.conversations(),
        deleteConversation: ({ conversation }) => store.deleteConversation(conversation),
        markWrong: ({ messageId, comment, rule }) => {
          const entry = store.logError(messageId, comment, rule);
          ctx.activity.add('system', 'assistant.wrong', { id: entry.id }, entry.id);
          if (rule) {
            persona.appendRule(rule, entry.id);
            store.markRuleApplied(entry.id);
            ctx.activity.add('system', 'assistant.rule', {}, entry.id);
          }
          return store.errorEntry(entry.id);
        },
        errorLog: () => store.errorLog(),
        removeErrorEntry: ({ id }) => store.removeErrorEntry(id),
        persona: personaInfo,
        savePersona: ({ text }) => {
          persona.save(text);
          return personaInfo();
        },
        resetPersona: () => {
          persona.reset();
          return personaInfo();
        },
        provider: (): ProviderInfo => {
          const override = providerOverrides.get(ctx);
          if (override) return { id: override.id, name: override.name, model: override.model, ready: true, problem: null };
          const s = ctx.settings.section('assistant');
          const problem = providerProblem(ctx);
          if (s.provider === 'mock') return { id: 'mock', name: 'Mock (offline)', model: null, ready: true, problem: null };
          if (isCustomProvider(s.provider)) return { id: s.provider, name: 'Движки офиса агентов', model: null, ready: problem === null, problem };
          return { id: s.provider, name: 'OpenAI-compatible', model: s.model || null, ready: problem === null, problem };
        },
        testProvider: async () => {
          const started = Date.now();
          try {
            const provider = providerFor(ctx);
            const response = await provider.chat({
              messages: [
                { role: 'system', content: 'Reply with exactly: > ok' },
                { role: 'user', content: 'ping' },
              ],
              temperature: 0,
            });
            return { ok: true, ms: Date.now() - started, model: response.model ?? provider.model, error: null };
          } catch (error) {
            return { ok: false, ms: Date.now() - started, model: null, error: error instanceof Error ? error.message : String(error) };
          }
        },
        tools: () => [
          ...moduleTools(ctx).map((t) => ({ name: t.name, description: t.description, recordType: t.recordType })),
          { name: PROPOSE_ACTION, description: 'Queues a write or an outbound message for user confirmation.', recordType: 'action' },
        ],
      }),
    ];
  },
});
