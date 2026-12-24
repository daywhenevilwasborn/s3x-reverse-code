import { afterEach, describe, expect, it } from 'vitest';
import type { ChatMessage } from '@main/system/provider';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { agentsContract } from '../contract';
import { agentsService } from '../services';
import { SHRINK_STEPS, shrinkMessages } from './guards';

let app: TestApp;
afterEach(() => app?.close());

/** 14 000 characters: the figure the task asks for stands far beyond the first paragraph. */
const words = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => `line ${from + i} of the study`).join('. ');
const PAGE = `<html><head><title>Study</title></head><body><p>${words(0, 300)}</p><p>THE ANSWER IS 42 PERCENT</p><p>${words(300, 600)}</p><p>LAST LINE</p></body></html>`;
const ADDRESS = 'http://93.184.216.34/study';

describe('an agent reads pages, not their first paragraph (24.12)', () => {
  it('a part comes whole, and the next one by its offset', async () => {
    app = createTestApp({ modules: ['agents'] });
    const api = app.client(agentsContract);
    await api.engineSave({ slot: 1, name: 'one', baseUrl: 'https://one.test/v1', model: 'm', priority: 10, enabled: true, apiKey: 'key-one-1' });
    const seen: { text: string; offset: number; total: number; more: boolean; cite_as: string }[] = [];
    const calls = [{ url: ADDRESS }, { url: ADDRESS, offset: 5000 }, { url: ADDRESS, offset: 10_000 }];
    app.http.handler = (url, init) => {
      if (url.startsWith('http://93.')) return new Response(PAGE, { headers: { 'content-type': 'text/html' } });
      const body = JSON.parse(String(init?.body)) as { messages: { role: string; content: string }[] };
      const last = body.messages.at(-1)!;
      if (last.role === 'tool') seen.push(JSON.parse(last.content) as (typeof seen)[number]);
      const args = calls[seen.length];
      return Response.json({
        model: 'm',
        choices: [{ message: args ? { content: '', tool_calls: [{ id: `c${seen.length}`, type: 'function', function: { name: 'web_read', arguments: JSON.stringify(args) } }] } : { content: 'Ответ: 42 процента [1].' } }],
      });
    };
    const who = (await api.overview()).find((a) => a.slug === 'researcher')!;
    const done = await api.run({ id: (await api.taskCreate({ agentId: who.id, title: 'Найти долю', brief: '' })).id });
    expect(done.status).not.toBe('failed');
    expect(seen.map((s) => [s.offset, s.more, s.cite_as])).toEqual([
      [0, true, '[1]'],
      [5000, true, '[1]'],
      [10_000, false, '[1]'],
    ]);
    expect(seen[0]!.text).toHaveLength(5000);
    expect(seen.map((s) => s.text).join('')).toContain('THE ANSWER IS 42 PERCENT');
    expect(seen.map((s) => s.text).join('').length).toBe(seen[0]!.total);
    expect(seen[2]!.text).toContain('LAST LINE');
  });

  it('a talk too long for an engine loses its old pages in two steps, not at once', () => {
    const page = (n: number): ChatMessage => ({ role: 'tool', toolCallId: `t${n}`, name: 'web_read', content: 'x'.repeat(5000) });
    const talk: ChatMessage[] = [{ role: 'user', content: 'задача' }, page(1), page(2), page(3)];
    const first = shrinkMessages(talk, SHRINK_STEPS[0]);
    expect(first.map((m) => m.content.length > 1700)).toEqual([false, true, true, true]);
    expect(first[1]!.content.length).toBeLessThan(1900);
    expect(first[3]!.content).toHaveLength(5000);
    const second = shrinkMessages(first, SHRINK_STEPS[1]);
    expect(second[1]!.content.length).toBeLessThan(600);
    expect(shrinkMessages(second, SHRINK_STEPS[1])).toBe(second);
  });

  it('a later stage of a plan is given what every stage before it found', () => {
    app = createTestApp({ modules: ['agents'] });
    const svc = agentsService(app.ctx);
    const goal = svc.createTask(svc.bySlug('llivel')!.id, 'Цель', '');
    const steps = ['researcher', 'hunter', 'strategist'].map((agent, i) => ({ agent, title: `Шаг ${i + 1}`, brief: 'б' }));
    const run = svc.startPlan(goal.id, 'понять причину', steps);
    const stage = (n: number) => app.ctx.db.prepare('SELECT id, brief FROM agent_tasks WHERE run_id = ? AND stage = ?').get(run, n) as { id: number; brief: string };
    for (const [n, text] of ['норма 3,4 %', 'второй факт'].entries()) {
      svc.setTaskState(stage(n).id, 'done', text);
      if (!app.ctx.db.prepare('SELECT 1 FROM agent_tasks WHERE run_id = ? AND stage = ?').get(run, n + 1)) svc.advancePipeline(stage(n).id);
    }
    expect(stage(1).brief).not.toContain('Результат стадии');
    expect(stage(2).brief).toContain('Результат стадии 1 («Шаг 1»):\nнорма 3,4 %');
    expect(stage(2).brief).toContain('Результат предыдущей стадии:\nвторой факт');
  });
});
