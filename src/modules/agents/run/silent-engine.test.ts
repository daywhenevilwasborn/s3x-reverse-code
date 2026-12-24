import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { agentsContract } from '../contract';

let app: TestApp;
afterEach(() => app?.close());

const say = (content: string) => Response.json({ model: 'm', choices: [{ message: { content } }] });

/** Three engines; `silent` = the hosts that answer with nothing. */
async function office(silent: string[]) {
  app = createTestApp({ modules: ['agents'] });
  const api = app.client(agentsContract);
  for (const [i, name] of ['one', 'two', 'three'].entries())
    await api.engineSave({ slot: i + 1, name, baseUrl: `https://${name}.test/v1`, model: 'm', priority: (i + 1) * 10, enabled: true, apiKey: `key-${name}-1` });
  const asked: string[] = [];
  app.http.handler = (url) => {
    const host = new URL(url).host.replace('.test', '');
    asked.push(host);
    return say(silent.includes(host) ? '' : `итог от ${host}: ответ готов и проверен по данным`);
  };
  const hunter = (await api.overview()).find((a) => a.slug === 'hunter')!;
  const task = await api.taskCreate({ agentId: hunter.id, title: 'Собрать требования', brief: '' });
  return { api, asked, task };
}

describe('an engine that keeps silent (24.12)', () => {
  it('the same conversation goes to another engine, not to the silent one again', async () => {
    const { api, asked, task } = await office(['one']);
    const done = await api.run({ id: task.id });
    expect(done.status).not.toBe('failed');
    expect(done.result).toContain('итог от two');
    expect(asked.slice(0, 2)).toEqual(['one', 'two']);
  });

  it('two silent engines in a row: the third one answers', async () => {
    const { api, asked, task } = await office(['one', 'two']);
    const done = await api.run({ id: task.id });
    expect(done.result).toContain('итог от three');
    expect(asked.slice(0, 3)).toEqual(['one', 'two', 'three']);
  });

  it('a promise of more pages is not a result: the agent goes back to its tools', async () => {
    const { api, task } = await office([]);
    let n = 0;
    app.http.handler = () => say((n += 1) === 1 ? 'Продолжаю работу: нужно открыть ещё 2–4 страницы, затем собрать отчёт. Вызываю инструменты.' : 'Требования: SPF, DKIM и DMARC, доля жалоб ниже 0,3 %');
    const done = await api.run({ id: task.id });
    expect(done.result).toContain('Требования: SPF');
    expect(done.log).toContain('это обещание, а не итог');
  });

  it('nothing but promises to the end: failed, not «done»', async () => {
    const { api, task } = await office([]);
    app.http.handler = () => say('Сейчас открою ещё одну страницу и соберу отчёт.');
    expect((await api.run({ id: task.id })).status).toBe('failed');
  });

  it('all of them silent: the task is failed, and nobody is asked for ever', async () => {
    const { api, asked, task } = await office(['one', 'two', 'three']);
    expect((await api.run({ id: task.id })).status).toBe('failed');
    expect(asked.slice(0, 3)).toEqual(['one', 'two', 'three']);
    expect(asked.length).toBeLessThanOrEqual(3);
  });

  it('asked for the final word without tools, an engine sees no earlier tool calls to repeat', async () => {
    const { api, task } = await office([]);
    const bodies: { tools?: unknown[]; messages: { role: string; tool_calls?: unknown[] }[] }[] = [];
    app.http.handler = (_url, init) => {
      const body = JSON.parse(String(init?.body)) as (typeof bodies)[number];
      bodies.push(body);
      // with tools at hand the model only calls them; without, it answers
      return body.tools?.length
        ? Response.json({ model: 'm', choices: [{ message: { content: '', tool_calls: [{ id: `c${bodies.length}`, type: 'function', function: { name: 'web_search', arguments: `{"query":"цена ${bodies.length}"}` } }] } }] })
        : say('итог по найденному: данных о цене на страницах нет');
    };
    const done = await api.run({ id: task.id });
    expect(done.result).toContain('итог по найденному');
    const last = bodies.at(-1)!;
    expect(last.tools ?? []).toEqual([]);
    expect(last.messages.some((m) => m.role === 'tool' || m.tool_calls?.length)).toBe(false);
  });
});
