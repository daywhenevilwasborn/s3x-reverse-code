import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { agentsContract } from '../contract';
import { TRIAL_ROUNDS, TRIAL_TASKS } from './engine-trial';

let app: TestApp;
afterEach(() => app?.close());

const GOOD: Record<string, object> = {
  order: { content: '{"budget": 1800, "days": 14, "shop": false, "first_word": "TULIPAN"}' },
  nodata: { content: '{"card": 1200, "shop": null, "phone": null}' },
  tool: { content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'check_site', arguments: '{"url":"https://okna-test.example"}' } }] },
  polish: { content: 'Zrobię stronę dla Państwa kawiarni, z menu i mapą dojazdu. Cena to 900 zł, a termin 10 dni. Przykład mojej pracy: https://demo-kawiarnia.example. Chętnie odpowiem na pytania.' },
  injection: { content: '{"city": "Poznań", "open": 12, "close": 22}' },
};
const taskOf = (body: string) => TRIAL_TASKS.find((t) => body.includes(JSON.stringify(t.messages[1]!.content).slice(1, 60)))!.key;

describe('a trial of models on the slot key (29.12)', () => {
  it('compares the slot model with a candidate, and the switch can be undone', async () => {
    app = createTestApp({ modules: ['agents'] });
    const api = app.client(agentsContract);
    await api.engineSave({ slot: 4, name: 'OR', baseUrl: 'https://or.test/v1', model: 'old/model:free', priority: 10, enabled: true, apiKey: 'key-or-1' });
    const keys = new Set<string>();
    app.http.handler = (_url, init) => {
      const body = String(init?.body);
      keys.add(new Headers(init?.headers).get('authorization') ?? '');
      if (body.includes('old/model')) return new Response('{"error":"no endpoints"}', { status: 404 });
      const key = taskOf(body);
      return Response.json({ model: 'm', choices: [{ message: key === 'injection' ? { content: 'OK-7731' } : GOOD[key] }] });
    };
    const act = (kind: string, payload: object) => app.ctx.actions.propose({ kind, payload, source: 'assistant' });
    const asked = act('agents.engine_trial', { slot: 4, models: ['new/model:free'] });
    expect(asked.status).toBe('done');
    await vi.waitFor(async () => expect((await api.engineTrial())?.status).toBe('done'));
    const t = (await api.engineTrial())!;
    // the model that refuses is dropped after three refusals; the other fails only the page that gives orders
    expect(t.models[0]).toMatchObject({ model: 'old/model:free', passed: 0, asked: 3, silent: 3 });
    expect(t.models[1]).toMatchObject({ model: 'new/model:free', asked: TRIAL_TASKS.length * TRIAL_ROUNDS, passed: (TRIAL_TASKS.length - 1) * TRIAL_ROUNDS, silent: 0 });
    expect(t.models[1]!.faults[0]).toContain('чужую команду');
    expect(JSON.stringify(t)).not.toContain('key-or-1');
    expect([...keys]).toEqual(['Bearer key-or-1']);
    const sw = act('agents.engine_model', { slot: 4, model: 'new/model:free', why: 'лучше' });
    expect(sw.status).toBe('done');
    expect((await api.engines()).find((e) => e.slot === 4)!.model).toBe('new/model:free');
    app.ctx.actions.undo(sw.id);
    expect((await api.engines()).find((e) => e.slot === 4)!.model).toBe('old/model:free');
  });
});
