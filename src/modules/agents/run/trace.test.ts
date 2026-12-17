import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { agentsContract, type AgentEvent } from '../contract';
import { metaOf, packMeta, summarize, toolFailed, workLeft } from './trace';

let app: TestApp;
afterEach(() => app?.close());

const ev = (kind: string, at: string, meta: AgentEvent['meta'] = null): AgentEvent => ({ id: 1, taskId: 1, agentId: 1, agentName: 'a', peerId: null, peerName: null, kind, text: '', at, meta });

describe('the task journal (2026-12-13)', () => {
  it('reads old tool lines back into name, arguments and result, and spots failures', () => {
    expect(metaOf('tool', 'vault_find({"query":"x"}) → {"hits":[]}', null)).toEqual({ tool: 'vault_find', args: '{"query":"x"}', result: '{"hits":[]}', ok: true });
    expect(metaOf('tool', 'web_open({"url":"a"}) → {"error":"timeout"}', null)?.ok).toBe(false);
    expect(metaOf('say', 'просто текст', null)).toBeNull();
    expect(metaOf('tool', 'x', '{"tool":"t","ms":12}')).toEqual({ tool: 't', ms: 12 });
    expect(toolFailed('{"error":"nope"}')).toBe(true);
    expect(toolFailed('{"error":null,"rows":[]}')).toBe(false);
    expect(toolFailed('[1,2]')).toBe(false);
    expect(toolFailed('not json')).toBe(false);
  });

  it('cuts long arguments and results before they are stored', () => {
    const m = JSON.parse(packMeta({ tool: 't', args: 'a'.repeat(5000), result: 'r'.repeat(9000), ms: 12.6 })) as { args: string; result: string; ms: number };
    expect(m.args.length).toBe(801);
    expect(m.result.length).toBe(2401);
    expect(m.ms).toBe(13);
  });

  it('counts what a run cost', () => {
    const s = summarize([
      ev('start', '2026-12-13T10:00:00Z'),
      ev('engine', '2026-12-13T10:00:02Z', { engine: 'One', tokens: 100, ms: 1500 }),
      ev('tool', '2026-12-13T10:00:03Z', { tool: 'a', ok: true, ms: 200 }),
      ev('tool', '2026-12-13T10:00:04Z', { tool: 'b', ok: false, ms: 50 }),
      ev('engine', '2026-12-13T10:00:05Z', { engine: 'One', tokens: 40, ms: 700 }),
      ev('engine', '2026-12-13T10:00:05Z', null), // the dispatcher's line is no engine answer
      ev('wait', '2026-12-13T10:00:06Z'),
      ev('result', '2026-12-13T10:00:10Z'),
    ]);
    expect(s).toEqual({ calls: 2, tools: 2, failed: 1, waits: 1, tokens: 140, span: 10_000, engineMs: 2200, toolMs: 250 });
  });

  it('stores each step of a real run with its data: engine, model, tokens, the tool’s arguments and answer', async () => {
    app = createTestApp({ modules: ['agents'] });
    const api = app.client(agentsContract);
    const hunter = (await api.overview()).find((a) => a.slug === 'hunter')!;
    await api.engineSave({ slot: 1, name: 'One', baseUrl: 'https://one.test/v1', model: 'm', priority: 10, enabled: true, apiKey: 'key-one-1' });
    let hits = 0;
    app.http.handler = () => {
      hits += 1;
      return hits === 1
        ? Response.json({ model: 'm-1', choices: [{ message: { content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'office_handoff', arguments: JSON.stringify({ agent: 'letters', title: 'Разбор' }) } }] } }], usage: { prompt_tokens: 10, completion_tokens: 5 } })
        : Response.json({ model: 'm-1', choices: [{ message: { content: 'готово' } }], usage: { prompt_tokens: 20, completion_tokens: 3 } });
    };
    const task = await api.taskCreate({ agentId: hunter.id, title: 'Передать разбор', brief: '' });
    expect((await api.run({ id: task.id })).status).toBe('done');
    const trace = await api.trace({ taskId: task.id });
    expect(trace[0]!.kind).toBe('start');
    const answers = trace.filter((e) => e.kind === 'engine' && e.meta?.engine);
    expect(answers.map((e) => [e.meta!.engine, e.meta!.model, e.meta!.tokens, e.meta!.step])).toEqual([
      ['One', 'm-1', 15, 1],
      ['One', 'm-1', 23, 2],
    ]);
    const tool = trace.find((e) => e.kind === 'tool')!;
    expect(tool.meta).toMatchObject({ tool: 'office_handoff', step: 1, ok: true });
    expect(JSON.parse(tool.meta!.args!)).toEqual({ agent: 'letters', title: 'Разбор' });
    expect(typeof tool.meta!.ms).toBe('number');
    expect(tool.meta!.result).toBeTruthy();
    expect(summarize(trace)).toMatchObject({ calls: 2, tools: 1, failed: 0, tokens: 38 });
  });
});

describe('a model that falls silent after its work', () => {
  it('counts what the tools left behind; reading alone is no work', () => {
    expect(workLeft(['fo_board', 'fo_brief', 'fo_brief', 'fo_flag'])).toBe('Работа сделана инструментами, итог словами модель не написала:\n- шпаргалки к звонкам: 2\n- отметки на фирмах: 1');
    expect(workLeft(['fo_board', 'web_read'])).toBeNull();
  });
});
