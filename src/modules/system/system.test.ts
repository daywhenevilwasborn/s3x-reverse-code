import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { actionsContract } from '@shared/contracts/core';
import type { ChatProvider, ChatRequest, ChatResponse } from '@main/system/provider';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { settingsContract } from '@modules/settings/contract';
import { systemContract } from './contract';
import { overrideProvider } from './main';

let app: TestApp;
afterEach(() => app?.close());

const CONV = 'test-conversation';

async function bootWithDemo() {
  app = createTestApp({ now: '2026-10-15T10:00:00' });
  await app.client(settingsContract).loadDemo();
  return app.client(systemContract);
}

/** Replays scripted responses; records what the loop sent. */
class ScriptedProvider implements ChatProvider {
  readonly id = 'scripted';
  readonly name = 'scripted';
  readonly model = 'script-1';
  readonly requests: ChatRequest[] = [];
  constructor(private readonly script: ChatResponse['message'][]) {}
  async chat(request: ChatRequest): Promise<ChatResponse> {
    this.requests.push(structuredClone(request));
    return { message: this.script.shift() ?? { content: '> конец', toolCalls: [] } };
  }
}

describe('system voice (mock provider)', () => {
  it('answers from tool results only, log-style, with verified citations', async () => {
    const system = await bootWithDemo();
    const answer = await system.ask({ conversation: CONV, text: 'Кому сегодня нужно отправить follow-up?' });
    expect(answer.role).toBe('assistant');
    expect(answer.content.split('\n').every((line) => line.startsWith('>'))).toBe(true);
    expect(answer.meta?.trace.map((t) => t.tool)).toEqual(['find_leads']);
    expect(answer.meta?.citations.length).toBeGreaterThan(0);
    expect(answer.meta?.unverified).toEqual([]);
    expect(answer.content).toContain('Fotograf Nowak');
  });

  it('says "не знаю" when the database has nothing', async () => {
    const system = await bootWithDemo();
    const answer = await system.ask({ conversation: CONV, text: 'Какой был мой доход в 2019 году?' });
    expect(answer.content).toBe('> не знаю. в базе нет данных.');
    expect(answer.meta?.trace).toEqual([]);
  });

  it('can only propose: the Discord post waits for the user', async () => {
    const system = await bootWithDemo();
    app.ctx.secrets.set('discord.webhookUrl', 'https://discord.com/api/webhooks/1/abc');
    const answer = await system.ask({ conversation: CONV, text: 'Отправь в Discord: > сигнал 43: показ бирок в пятницу' });
    const [actionId] = answer.meta!.proposals;
    expect(answer.content).toContain(`[action:${actionId}]`);
    expect(app.http.calls).toHaveLength(0);
    const pending = await app.client(actionsContract).list({ statuses: ['pending'] });
    expect(pending.map((a) => [a.id, a.kind, a.source])).toEqual([[actionId, 'discord.post', 'assistant']]);
  });

  it('records wrong answers and appends the rule to persona.md', async () => {
    const system = await bootWithDemo();
    const answer = await system.ask({ conversation: CONV, text: 'Какие задачи на сегодня?' });
    const entry = await system.markWrong({ messageId: answer.id, comment: 'не показал время', rule: 'Для задач всегда указывай время, если оно есть.' });
    expect(entry).toMatchObject({ ruleApplied: true, question: 'Какие задачи на сегодня?' });
    expect(readFileSync(app.paths.personaFile, 'utf8')).toContain(`- [E${entry.id}] Для задач всегда указывай время, если оно есть.`);
    expect((await system.history({ conversation: CONV })).find((m) => m.id === answer.id)?.wrong).toBe(true);
    expect(await system.errorLog()).toHaveLength(1);
    await expect(system.markWrong({ messageId: answer.id - 1 })).rejects.toMatchObject({ code: 'VALIDATION' });
  });
});

describe('system voice guardrails (scripted provider)', () => {
  it('survives unknown tools, bad arguments and forbidden proposals; flags invented citations', async () => {
    const system = await bootWithDemo();
    const provider = new ScriptedProvider([
      {
        content: '',
        toolCalls: [
          { id: '1', name: 'drop_database', arguments: '{}' },
          { id: '2', name: 'find_leads', arguments: '{"limit":"many"}' },
          { id: '3', name: 'propose_action', arguments: '{"kind":"action.confirm","payload":{"id":1}}' },
          { id: '4', name: 'find_leads', arguments: '{"status":"queued"}' },
        ],
      },
      { content: '> [lead:1] в очереди 🙂\n> [lead:9999] тоже', toolCalls: [] },
    ]);
    overrideProvider(app.ctx, provider);
    const answer = await system.ask({ conversation: CONV, text: 'лиды в очереди?' });
    const trace = answer.meta!.trace;
    expect(trace.map((t) => [t.tool, t.ok])).toEqual([
      ['drop_database', false],
      ['find_leads', false],
      ['propose_action', false],
      ['find_leads', true],
    ]);
    expect(trace[2]?.error).toContain('unknown action kind');
    expect(answer.content).not.toContain('🙂');
    expect(answer.meta?.unverified).toEqual(['lead:9999']);
    expect(await app.client(actionsContract).pendingCount()).toBe(0);
    const toolMessages = provider.requests[1]!.messages.filter((m) => m.role === 'tool');
    expect(toolMessages).toHaveLength(4);
  });

  it('cuts tool results to the budget and forces an answer when steps run out', async () => {
    const system = await bootWithDemo();
    await app.client(settingsContract).update({ section: 'assistant', patch: { toolResultBudget: 500, maxSteps: 2 } });
    const loop = { content: '', toolCalls: [{ id: 'x', name: 'find_leads', arguments: '{"limit":50}' }] };
    const provider = new ScriptedProvider([loop, loop, { content: '> итог', toolCalls: [] }]);
    overrideProvider(app.ctx, provider);
    const answer = await system.ask({ conversation: CONV, text: 'все лиды' });
    expect(answer.meta?.steps).toBe(2);
    expect(answer.meta?.trace.every((t) => t.chars <= 500 && t.truncated)).toBe(true);
    expect(answer.content).toBe('> итог');
    expect(provider.requests[2]?.tools).toBeUndefined();
  });

  it('keeps a window of history and summarises older messages', async () => {
    const system = await bootWithDemo();
    await app.client(settingsContract).update({ section: 'assistant', patch: { historyMessages: 2 } });
    const provider = new ScriptedProvider([]);
    overrideProvider(app.ctx, provider);
    for (const q of ['первый вопрос', 'второй вопрос', 'третий вопрос']) await system.ask({ conversation: CONV, text: q });
    const last = provider.requests.at(-1)!;
    expect(last.messages.map((m) => m.role)).toEqual(['system', 'user', 'assistant', 'user']);
    expect(last.messages[0]?.content).toContain('questions asked: первый вопрос');
  });

  it('reports provider failures as a log line instead of throwing', async () => {
    const system = await bootWithDemo();
    overrideProvider(app.ctx, { id: 'broken', name: 'broken', model: null, chat: async () => Promise.reject(new Error('HTTP 401: invalid key')) });
    const answer = await system.ask({ conversation: CONV, text: 'лиды?' });
    expect(answer.content).toBe('> ошибка провайдера: HTTP 401: invalid key');
    expect(answer.meta?.error).toBe('HTTP 401: invalid key');
  });
});
