import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { leadsContract } from '@modules/leads/contract';
import { agentsContract } from './contract';
import { pinLead, unsupportedLinks } from './run/runner';
import { clientOnlyEngine, cooldownMinutes, flattenToolHistory, needsPayOrKey, retryAfterSeconds, stripThinking } from './run/runner-engines';
import { setMailerFactory } from './mail/mailer';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { codeMetrics, DEMO_MAP } from './run/recipes/code-checks';
import { parseRecentInterface } from './run/recipes/references';
import { agentRunner, agentsService } from './services';
import { createProvider, providerProblem } from '@main/system/factory';
import { runTool } from '@main/testing/tools';
import { voiceText } from '@main/system/assistant';
import { allowedPath, resolveCode } from './run/tools';
import { FOLLOW_UP_TASKS, INITIAL_TASKS, ROSTER } from './run/roster';

let app: TestApp;
const api0 = (a: TestApp) => a.client(agentsContract);
afterEach(() => {
  setMailerFactory(null);
  app?.close();
});

/** A verified mailbox for the region: without one the letter writers rest. */
async function mailbox(api: unknown, region: 'us' | 'pl'): Promise<void> {
  setMailerFactory(() => ({ verify: async () => {}, sendMail: async () => {} }));
  const a = api as unknown as { mailboxSave: (x: unknown) => Promise<unknown>; mailboxVerify: (x: unknown) => Promise<unknown> };
  await a.mailboxSave({ region, preset: 'proton', host: '127.0.0.1', port: 1025, secure: false, user: 'me@proton.me', fromName: 'Lulu', fromEmail: 'me@proton.me', perDay: 5, enabled: true, password: 'p' });
  await a.mailboxVerify({ region });
}

describe('agents module', () => {
  it('seeds the roster once, one department per agent', async () => {
    app = createTestApp({ modules: ['agents'] });
    const list = await app.client(agentsContract).overview();
    // the writers of extra mailboxes are hired only with their mailbox
    const stock = ROSTER.filter((a) => !a.mailbox || a.mailbox === 'us' || a.mailbox === 'pl').length;
    expect(list).toHaveLength(stock);
    expect(new Set(list.map((a) => a.slug)).size).toBe(stock);
    const slugs = new Set(list.map((a) => a.slug));
    for (const a of list) for (const to of a.feeds) expect(slugs.has(to), `${a.slug} → ${to}`).toBe(true);
    expect((await api0(app).tasks({})).length).toBe(INITIAL_TASKS.length + FOLLOW_UP_TASKS.length);
  });

  it('keeps client work and the brand world apart', async () => {
    app = createTestApp({ modules: ['agents'] });
    const api = app.client(agentsContract);
    const list = await api.overview();
    const web = list.find((a) => a.slug === 'web')!;
    const voice = list.find((a) => a.slug === 'voice')!;
    expect(web.files.some((f) => f.includes('lore'))).toBe(false);
    expect(voice.files.some((f) => f.includes('lore'))).toBe(true);
    expect(await api.brief({ agentId: web.id })).toContain('клиентская/демо работа');
    expect(await api.brief({ agentId: voice.id })).toContain('мир бренда');
  });

  it('hands a task to the next engine when one runs out, and parks outbound drafts for a human', async () => {
    app = createTestApp({ modules: ['agents'] });
    const api = app.client(agentsContract);
    const hunter = (await api.overview()).find((a) => a.slug === 'hunter')!;
    const task = await api.taskCreate({ agentId: hunter.id, title: 'Заказы', brief: '' });
    const waitingForKeys = await api.run({ id: task.id }); // Gemini and Groq are seeded but have no keys yet
    expect(waitingForKeys.status).toBe('queued');
    expect(waitingForKeys.log).toContain('вернулась в очередь');

    await api.engineSave({ slot: 1, name: 'One', baseUrl: 'https://one.test/v1', model: 'm', priority: 10, enabled: true, apiKey: 'key-one-1' });
    await api.engineSave({ slot: 2, name: 'Two', baseUrl: 'https://two.test/v1', model: 'm', priority: 20, enabled: true, apiKey: 'key-two-2' });
    app.http.handler = (url) =>
      url.startsWith('https://one.test')
        ? new Response('quota exceeded per day', { status: 429 })
        : Response.json({ model: 'm', choices: [{ message: { content: 'готово: три заказа' } }] });

    const done = await api.run({ id: task.id });
    expect(done.status).toBe('done');
    expect(done.result).toContain('три заказа');
    expect(done.log).toContain('One');
    expect(done.log).toContain('Two (m): ответ');
    const engines = await api.engines();
    expect(engines.find((e) => e.slot === 1)?.cooldownUntil).not.toBeNull();
    expect(engines.find((e) => e.slot === 2)?.ok).toBe(1);
    expect(JSON.stringify(engines)).not.toContain('key-one-1');

    const letters = (await api.overview()).find((a) => a.slug === 'letters')!;
    const draft = await api.taskCreate({ agentId: letters.id, title: 'Письмо', brief: '' });
    expect((await api.run({ id: draft.id })).status).toBe('waiting');
  });

  it('passes a request too long for an engine on, remembers the size, and leaves the engine to shorter work', async () => {
    app = createTestApp({ modules: ['agents'] });
    const api = app.client(agentsContract);
    await api.engineSave({ slot: 1, name: 'Small', baseUrl: 'https://small.test/v1', model: 'm', priority: 10, enabled: true, apiKey: 'key-one-1' });
    await api.engineSave({ slot: 2, name: 'Big', baseUrl: 'https://big.test/v1', model: 'm', priority: 20, enabled: true, apiKey: 'key-two-2' });
    const asked: string[] = [];
    app.http.handler = (url, init) => {
      const small = url.startsWith('https://small.test');
      asked.push(small ? 'small' : 'big');
      if (small && String(init?.body).length > 20_000) return new Response('Request too large on tokens per minute (TPM): Limit 8000, Requested 9431', { status: 413 });
      return Response.json({ model: 'm', choices: [{ message: { content: 'готово' } }] });
    };
    const chat = (text: string) => agentRunner(app.ctx).engines.chat(null, [{ role: 'user', content: text }], []);
    await chat('длинный '.repeat(4000));
    expect(asked).toEqual(['small', 'big']);
    // the same length again: the small one is not asked for nothing
    await chat('длинный '.repeat(4000));
    expect(asked).toEqual(['small', 'big', 'big']);
    // and it did not go to rest for an hour: short work is still its own
    await chat('коротко');
    expect(asked).toEqual(['small', 'big', 'big', 'small']);
    expect((await api.engines()).find((e) => e.slot === 1)?.cooldownUntil).toBeNull();
  });

  it('queues a task, keeps outbound agents behind «ждёт да» and puts feedback into the brief', async () => {
    app = createTestApp({ modules: ['agents'] });
    const api = app.client(agentsContract);
    const letters = (await api.overview()).find((a) => a.slug === 'letters')!;
    const task = await api.taskCreate({ agentId: letters.id, title: 'Письмо барберу', brief: '' });
    await expect(api.taskSet({ id: task.id, status: 'done' })).rejects.toThrow();
    await api.taskSet({ id: task.id, status: 'waiting' });
    expect((await api.taskSet({ id: task.id, status: 'done' })).status).toBe('done');

    await api.feedbackAdd({ agentId: letters.id, verdict: 'bad', note: 'Не слать напоминания' });
    const brief = await api.brief({ agentId: letters.id, taskId: task.id });
    expect(brief).toContain('Не слать напоминания');
    expect(brief).toContain('Письмо барберу');
    expect(brief).toContain('только черновик');
  });

  it('does not remake an idea that was rejected', async () => {
    app = createTestApp({ modules: ['agents'] });
    const api = app.client(agentsContract);
    const letters = (await api.overview()).find((a) => a.slug === 'letters')!;
    const task = await api.taskCreate({ agentId: letters.id, title: 'Напоминание лиду', brief: '' });
    await api.feedbackAdd({ agentId: letters.id, taskId: task.id, verdict: 'bad', note: 'Не нужно' });
    const again = await api.taskCreate({ agentId: letters.id, title: 'напоминание  лиду!', brief: '' });
    expect(again.id).toBe(task.id);
    const other = await api.taskCreate({ agentId: letters.id, title: 'Другое письмо', brief: '' });
    expect(other.id).not.toBe(task.id);
  });

  it('lets a non-outbound agent finish directly', async () => {
    app = createTestApp({ modules: ['agents'] });
    const api = app.client(agentsContract);
    const hunter = (await api.overview()).find((a) => a.slug === 'hunter')!;
    const task = await api.taskCreate({ agentId: hunter.id, title: 'Заказы на сегодня', brief: '' });
    expect((await api.taskSet({ id: task.id, status: 'done', result: 'ok' })).result).toBe('ok');
    expect((await api.detail({ id: hunter.id })).tasks).toHaveLength(1);
  });

  it('lets an agent use tools, continues on the next engine mid-conversation and stays inside the daily budget', async () => {
    app = createTestApp({ modules: ['agents'] });
    const api = app.client(agentsContract);
    const list = await api.overview();
    const hunter = list.find((a) => a.slug === 'hunter')!;
    const analyst = list.find((a) => a.slug === 'letters')!;
    await api.engineSave({ slot: 1, name: 'One', baseUrl: 'https://one.test/v1', model: 'm', priority: 10, enabled: true, reqCap: 1, apiKey: 'key-one-1' });
    await api.engineSave({ slot: 2, name: 'Two', baseUrl: 'https://two.test/v1', model: 'm', priority: 20, enabled: true, apiKey: 'key-two-2' });
    const call = (name: string, args: object) => ({ model: 'm', choices: [{ message: { content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name, arguments: JSON.stringify(args) } }] } }], usage: { prompt_tokens: 10, completion_tokens: 5 } });
    let hits = 0;
    app.http.handler = (url) => {
      hits += 1;
      if (url.startsWith('https://one.test')) return hits === 1 ? Response.json(call('office_handoff', { agent: 'letters', title: 'Разбор недели' })) : new Response('rate', { status: 500 });
      return Response.json({ model: 'm', choices: [{ message: { content: 'передала Аналитику' } }] });
    };
    const task = await api.taskCreate({ agentId: hunter.id, title: 'Найти заказы и передать', brief: '' });
    const done = await api.run({ id: task.id });
    expect(done.status).toBe('done');
    expect(done.result).toBe('передала Аналитику');
    expect(done.log).toContain('office_handoff(');
    expect((await api.detail({ id: analyst.id })).tasks.map((t) => t.title)).toContain('Разбор недели');
    const one = (await api.engines()).find((e) => e.slot === 1)!;
    expect(one.dayReq).toBe(1);
    expect(one.dayTokens).toBe(15);
  });

  it('a model that falls silent after its work is done has done it; one that only fell silent has failed', async () => {
    app = createTestApp({ modules: ['agents'] });
    const api = app.client(agentsContract);
    const hunter = (await api.overview()).find((a) => a.slug === 'hunter')!;
    await api.engineSave({ slot: 1, name: 'One', baseUrl: 'https://one.test/v1', model: 'm', priority: 10, enabled: true, apiKey: 'key-one-1' });
    const say = (message: object) => Response.json({ model: 'm', choices: [{ message }] });
    const handoff = { content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'office_handoff', arguments: JSON.stringify({ agent: 'letters', title: 'Разбор недели' }) } }] };
    let hits = 0;
    app.http.handler = () => (hits++ === 0 ? say(handoff) : say({ content: '' }));
    const worked = await api.run({ id: (await api.taskCreate({ agentId: hunter.id, title: 'Передать', brief: '' })).id });
    expect(worked.status).not.toBe('failed');
    expect(worked.result).toContain('задачи другим агентам: 1');
    app.http.handler = () => say({ content: '' });
    expect((await api.run({ id: (await api.taskCreate({ agentId: hunter.id, title: 'Подумать', brief: '' })).id })).status).toBe('failed');
  });

  it('keeps brand notes away from client-work agents', () => {
    expect(allowedPath({ scope: 'client' }, '⚡Llivel/projects/s3x-lore.md')).toBe(false);
    expect(allowedPath({ scope: 'client' }, '⚡Llivel/inspo/design-craft.md')).toBe(true);
    expect(allowedPath({ scope: 'brand' }, '⚡Llivel/projects/s3x-lore.md')).toBe(true);
  });

  it('reads how long a rate limit asks to wait, and lists models with the stored key only inside the main process', async () => {
    expect(retryAfterSeconds('Limit 8000, Used 6997. Please try again in 21.05s.')).toBeCloseTo(21.05);
    expect(retryAfterSeconds('try again in 850ms')).toBeCloseTo(0.85);
    expect(retryAfterSeconds('HTTP 500')).toBeNull();
    expect(cooldownMinutes('HTTP 429: tokens per minute, try again in 21s')).toBe(2);
    expect(cooldownMinutes('HTTP 429: quota exceeded per day')).toBe(360);
    expect(cooldownMinutes('HTTP 403: {"message":"This model is not available in your subscription tier","type":"tier_not_allowed"}')).toBe(10080);
    expect(cooldownMinutes('HTTP 403: forbidden')).toBe(1440);

    app = createTestApp({ modules: ['agents'] });
    const api = app.client(agentsContract);
    await api.engineSave({ slot: 1, name: 'One', baseUrl: 'https://one.test/v1', model: 'm', priority: 10, enabled: true, apiKey: 'key-one-1' });
    app.http.handler = (_url, init) => {
      expect(JSON.stringify(init?.headers)).toContain('key-one-1');
      return Response.json({ data: [{ id: 'models/gemini-b' }, { id: 'models/gemini-a' }] });
    };
    expect(await api.engineModels({ slot: 1 })).toEqual(['gemini-a', 'gemini-b']);
  });

  it('flags links the agent never read', () => {
    const evidence = 'tool result: https://real.example/page and more';
    expect(unsupportedLinks('Смотри https://real.example/page, а ещё (https://made-up.example/x).', evidence)).toEqual(['https://made-up.example/x']);
    expect(unsupportedLinks('без ссылок', evidence)).toEqual([]);
    // code quoted by an audit is not a link: no host, or a host made at run time
    expect(unsupportedLinks("строка `url.startsWith('http://')`, затем `http://${start.hostname}/`.", evidence)).toEqual([]);
    expect(unsupportedLinks('см. `https://made-up.example/a`.', evidence)).toEqual(['https://made-up.example/a']);
  });

  it('retells tool steps as plain text for engines that cannot replay foreign function calls', () => {
    const flat = flattenToolHistory([
      { role: 'system', content: 's' },
      { role: 'assistant', content: '', toolCalls: [{ id: 'a', name: 'vault_find', arguments: '{"query":"x"}' }] },
      { role: 'tool', toolCallId: 'a', name: 'vault_find', content: '[{"path":"p.md"}]' },
    ]);
    expect(flat.map((m) => m.role)).toEqual(['system', 'user']);
    expect(flat[1]?.content).toContain('vault_find({"query":"x"})');
    expect(flat[1]?.content).toContain('p.md');
  });

  it('lets agents read code but only inside the allowed roots, never secrets, and not the brand site for client work', () => {
    const security = { scope: 'shared' } as const;
    const client = { scope: 'client' } as const;
    expect(resolveCode(security, 'reverse/modules/agents/roster.ts')?.rel).toBe('reverse/modules/agents/roster.ts');
    expect(resolveCode(security, 'reverse/../../Windows/win.ini')).toBeNull();
    expect(resolveCode(security, 'demos/demo-perfume/node_modules/x/index.js')).toBeNull();
    expect(resolveCode(security, 'demos/demo-perfume/.env')).toBeNull();
    expect(resolveCode(security, 'demos/secrets.json')).toBeNull();
    expect(resolveCode(client, 'site/app/page.tsx')).toBeNull();
    expect(resolveCode(security, 'site/app/page.tsx')?.rel).toBe('site/app/page.tsx');
    expect(resolveCode(security, 'unknown/x')).toBeNull();
  });

  it('writes a live feed: what the agent did and whom it handed work to', async () => {
    app = createTestApp({ modules: ['agents'] });
    const api = app.client(agentsContract);
    const hunter = (await api.overview()).find((a) => a.slug === 'hunter')!;
    await api.engineSave({ slot: 1, name: 'One', baseUrl: 'https://one.test/v1', model: 'm', priority: 10, enabled: true, apiKey: 'key-one-1' });
    const call = { model: 'm', choices: [{ message: { content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'office_handoff', arguments: JSON.stringify({ agent: 'letters', title: 'Разбор' }) } }] } }] };
    let n = 0;
    app.http.handler = () => (n++ === 0 ? Response.json(call) : Response.json({ model: 'm', choices: [{ message: { content: 'готово' } }] }));
    const task = await api.taskCreate({ agentId: hunter.id, title: 'Заказы', brief: '' });
    await api.run({ id: task.id });
    const feed = await api.feed({});
    const kinds = feed.map((e) => e.kind);
    expect(kinds).toEqual(expect.arrayContaining(['start', 'engine', 'handoff', 'tool', 'result']));
    const handoff = feed.find((e) => e.kind === 'handoff')!;
    expect(handoff.agentName).toBe('Охотник');
    expect(handoff.peerName).toBe('Автор писем · США');
    expect((await api.feed({ agentId: handoff.peerId! })).some((e) => e.kind === 'handoff')).toBe(true);
  });

  it('knows which folder each demo lives in', () => {
    expect(DEMO_MAP.MIRRA).toBe('demo-perfume');
    expect(Object.keys(DEMO_MAP)).toHaveLength(11);
  });

  it('answers the engine report and the morning summary with code only, no model call', async () => {
    app = createTestApp({ modules: ['agents'] });
    const api = app.client(agentsContract);
    const list = await api.overview();
    app.http.handler = () => {
      throw new Error('the model must not be called');
    };
    const dispatcher = list.find((a) => a.slug === 'dispatcher')!;
    const t1 = await api.taskCreate({ agentId: dispatcher.id, title: 'Проверить движки', brief: '' });
    const done1 = await api.run({ id: t1.id });
    expect(done1.status).toBe('done');
    expect(done1.result).toContain('Gemini');
    const llivel = list.find((a) => a.slug === 'llivel')!;
    const t2 = await api.taskCreate({ agentId: llivel.id, title: 'Утренняя сводка', brief: '' });
    const done2 = await api.run({ id: t2.id });
    expect(done2.status).toBe('done');
    expect(done2.result).toContain('Сводка Лливель'); // the day told from the records, the counters below it
    expect(done2.result).toContain('Офис: в очереди');
    expect(app.http.calls).toHaveLength(0);
  });

  it('prepares letters for the next leads from the real queue and leaves them as drafts waiting for a human', async () => {
    app = createTestApp({ now: '2026-10-15T10:00:00', modules: ['agents', 'leads', 'templates'] });
    const api = app.client(agentsContract);
    const lead = await app.client(leadsContract).create({ name: 'Barber Nowak', channel: 'email', contact: 'nowak@example.com', city: 'Boston', niche: 'barber', language: 'en' });
    await app.client(leadsContract).enqueue({ ids: [lead.id] });
    await api.engineSave({ slot: 1, name: 'One', baseUrl: 'https://one.test/v1', model: 'm', priority: 10, enabled: true, apiKey: 'key-one-1' });
    await mailbox(api, 'us');
    const second = await app.client(leadsContract).create({ name: 'Cafe Second', channel: 'email', contact: 'second@example.com', city: 'Boston', niche: 'cafe', language: 'en' });
    await app.client(leadsContract).enqueue({ ids: [second.id] });
    const prompts: string[] = [];
    app.http.handler = (_url, init) => {
      prompts.push(String(init?.body ?? ''));
      return Response.json({ model: 'm', choices: [{ message: { content: '## Лид #999: Wrong\n**Тема:** Hi\n**Текст:** Hello' } }] });
    };
    const letters = (await api.overview()).find((a) => a.slug === 'letters')!;
    const task = await api.taskCreate({ agentId: letters.id, title: 'Письма лидам', brief: '' });
    const done = await api.run({ id: task.id });
    // one call per lead, and each call sees only its own lead
    expect(prompts).toHaveLength(2);
    expect(prompts[0]).toContain('Barber Nowak');
    expect(prompts[0]).not.toContain('Cafe Second');
    expect(prompts[1]).toContain('Cafe Second');
    expect(prompts[1]).not.toContain('Barber Nowak');
    // the heading carries the real lead, whatever the model typed
    expect(done.result).toContain(`## Лид #${lead.id}: Barber Nowak`);
    expect(done.result).not.toContain('#999');
    expect(done.status).toBe('waiting');
    expect((await api.feed({})).some((e) => e.kind === 'tool' && e.text.includes('следующий лид'))).toBe(true);
    expect((await app.client(leadsContract).get({ id: lead.id })).lead.status).not.toBe('contacted');
  });

  it('the Polish letter writer takes only leads that invite offers and skips the rest without calling a model', async () => {
    app = createTestApp({ now: '2026-10-15T10:00:00', modules: ['agents', 'leads', 'templates'] });
    const api = app.client(agentsContract);
    const leads = app.client(leadsContract);
    const quiet = await leads.create({ name: 'Cicha Pracownia', channel: 'email', contact: 'a@example.com', city: 'Wrocław', niche: 'tatuaże', language: 'pl' });
    const open = await leads.create({ name: 'Otwarta Pracownia', channel: 'email', contact: 'b@example.com', city: 'Wrocław', niche: 'tatuaże', language: 'pl', notes: 'W bio: zapraszam do współpracy' });
    await leads.enqueue({ ids: [quiet.id, open.id] });
    await api.engineSave({ slot: 1, name: 'One', baseUrl: 'https://one.test/v1', model: 'm', priority: 10, enabled: true, apiKey: 'key-one-1' });
    let prompt = '';
    app.http.handler = (_url, init) => {
      prompt = String(init?.body ?? '');
      return Response.json({ model: 'm', choices: [{ message: { content: 'Temat: Hej' } }] });
    };
    const pl = (await api.overview()).find((a) => a.slug === 'letters-pl')!;
    // no Polish mailbox yet: the writer rests and calls no model
    const rest = await api.run({ id: (await api.taskCreate({ agentId: pl.id, title: 'Письма лидам Польши', brief: '' })).id });
    expect(rest.result).toMatch(/писем не готовлю: ящик/);
    expect(prompt).toBe('');
    await mailbox(api, 'pl');
    const task = await api.taskCreate({ agentId: pl.id, title: 'Письма лидам Польши', brief: '' });
    const done = await api.run({ id: task.id });
    expect(done.status).toBe('waiting');
    expect(prompt).toContain('Otwarta Pracownia');
    expect(prompt).not.toContain('Cicha Pracownia');
    expect(done.result).toContain('Cicha Pracownia: нет приглашения');
  });

  it('keeps a daily leash on its own starts, writes every refusal to the ledger, and runs different agents side by side', async () => {
    app = createTestApp({ now: '2026-10-15T10:00:00', modules: ['agents'] });
    const api = app.client(agentsContract);
    const svc = agentsService(app.ctx);
    const runner = agentRunner(app.ctx);
    const list = await api.overview();
    // only the tasks made here
    for (const t of await api.tasks({ status: 'queued' })) await api.taskSet({ id: t.id, status: 'failed' });
    await api.engineSave({ slot: 1, name: 'One', baseUrl: 'https://one.test/v1', model: 'm', priority: 10, enabled: true, apiKey: 'key-one-1' });
    let calls = 0;
    app.http.handler = async () => {
      calls += 1;
      await new Promise((r) => setTimeout(r, 30));
      return Response.json({ model: 'm', choices: [{ message: { content: 'готово' } }] });
    };
    const a = list.find((x) => x.slug === 'hunter')!;
    const b = list.find((x) => x.slug === 'memory')!;
    await api.taskCreate({ agentId: a.id, title: 'Первая', brief: '' });
    await api.taskCreate({ agentId: a.id, title: 'Вторая того же агента', brief: '' });
    await api.taskCreate({ agentId: b.id, title: 'Третья', brief: '' });

    // two different agents at once, the same agent never twice
    expect(svc.engineBook.parallel()).toBe(8);
    svc.setMeta('parallel', '99');
    expect(svc.engineBook.parallel()).toBe(16);
    svc.setMeta('parallel', '2');
    expect(svc.engineBook.parallel()).toBe(2);
    expect(await runner.runWave()).toBe(2);
    expect(calls).toBeGreaterThanOrEqual(2);
    expect((await api.tasks({ status: 'queued' })).map((t) => t.title)).toEqual(['Вторая того же агента']);

    // the leash: one start allowed per day, the next is put off and says why
    await api.leashSet({ cap: svc.engineBook.leash().used + 1 });
    expect(await runner.runWave()).toBe(1);
    await api.taskCreate({ agentId: b.id, title: 'Четвёртая', brief: '' });
    expect(await runner.runWave()).toBe(0);
    const log = await api.decisions({ limit: 20 });
    expect(log.some((d) => d.kind === 'defer' && d.source === 'leash' && d.reason.includes('суточный предел'))).toBe(true);
    expect(log.some((d) => d.kind === 'fire')).toBe(true);
    // repeating the same refusal is written once
    await runner.runWave();
    await runner.runWave();
    expect((await api.decisions({ limit: 50 })).filter((d) => d.source === 'leash').length).toBe(1);

    // the next local day starts a fresh allowance
    expect(svc.engineBook.leash().used).toBeGreaterThan(0);
  });

  it('scout stages ideas from what the person liked or what failed, with the reason, and never repeats a dismissed one', async () => {
    app = createTestApp({ now: '2026-10-15T10:00:00', modules: ['agents'] });
    const api = app.client(agentsContract);
    const svc = agentsService(app.ctx);
    for (const t of await api.tasks({ status: 'queued' })) await api.taskSet({ id: t.id, status: 'waiting', result: 'x' });
    const hunter = (await api.overview()).find((a) => a.slug === 'hunter')!;
    const liked = await api.taskCreate({ agentId: hunter.id, title: 'Подборка заказов', brief: '' });
    await api.taskSet({ id: liked.id, status: 'done', result: 'три заказа' });
    await api.feedbackAdd({ agentId: hunter.id, taskId: liked.id, verdict: 'good', note: 'вот так и надо' });
    const broke = await api.taskCreate({ agentId: hunter.id, title: 'Сломанная', brief: 'б' });
    await api.taskSet({ id: broke.id, status: 'failed' });
    expect(svc.officeDay.scout()).toBe(2);
    expect(svc.officeDay.scout()).toBe(0); // once
    const list = await api.proposals();
    expect(list.map((p) => p.title).sort()).toEqual(['Ещё раз: Сломанная', 'Развить: Подборка заказов']);
    expect(list.every((p) => p.why.length > 10)).toBe(true);
    const idea = list.find((p) => p.title.startsWith('Развить'))!;
    await api.proposalAct({ id: idea.id, approve: true });
    const other = list.find((p) => p.title.startsWith('Ещё раз'))!;
    await api.proposalAct({ id: other.id, approve: false });
    expect((await api.tasks({ status: 'queued' })).some((t) => t.title === 'Развить: Подборка заказов')).toBe(true);
    expect(svc.officeDay.scout()).toBe(0); // the dismissed one is not proposed again
    expect(await api.proposals()).toHaveLength(0);
  });

  it('«again» goes from the Altar once the failed work is done after all', async () => {
    app = createTestApp({ now: '2026-10-15T10:00:00', modules: ['agents'] });
    const api = app.client(agentsContract);
    const svc = agentsService(app.ctx);
    for (const t of await api.tasks({ status: 'queued' })) await api.taskSet({ id: t.id, status: 'waiting', result: 'x' });
    const hunter = (await api.overview()).find((a) => a.slug === 'hunter')!;
    const task = async (title: string) => {
      const { id } = await api.taskCreate({ agentId: hunter.id, title, brief: 'б' });
      await api.taskSet({ id, status: 'failed' });
      return id;
    };
    const fixed = await task('Сломанная');
    const still = await task('Так и лежит');
    svc.officeDay.scout();
    expect((await api.proposals()).map((p) => p.title).sort()).toEqual(['Ещё раз: Сломанная', 'Ещё раз: Так и лежит']);
    await api.taskSet({ id: fixed, status: 'done', result: 'сделано' });
    svc.officeDay.scout();
    expect((await api.proposals()).map((p) => p.title)).toEqual(['Ещё раз: Так и лежит']);
    // the plan it belonged to reached the end another way
    const plan = Number(app.ctx.db.prepare("INSERT INTO agent_runs (pipeline_id, input, status, created_at, updated_at) VALUES (1, 'x', 'done', '2026-10-15T10:00:00Z', '2026-10-15T10:00:00Z')").run().lastInsertRowid);
    app.ctx.db.prepare('UPDATE agent_tasks SET run_id = ? WHERE id = ?').run(plan, still);
    svc.officeDay.scout();
    expect(await api.proposals()).toHaveLength(0);
  });

  it('scout leaves out lessons on serial work and keeps an unanswered idea on the Altar however old it is', async () => {
    app = createTestApp({ now: '2026-10-15T10:00:00', modules: ['agents'] });
    const api = app.client(agentsContract);
    const svc = agentsService(app.ctx);
    for (const t of await api.tasks({ status: 'queued' })) await api.taskSet({ id: t.id, status: 'waiting', result: 'x' });
    const hunter = (await api.overview()).find((a) => a.slug === 'hunter')!;
    for (const n of [1, 2]) {
      const t = await api.taskCreate({ agentId: hunter.id, title: `Учебные письма · тренировка ${n}`, brief: '' });
      await api.taskSet({ id: t.id, status: 'done', result: 'ок' });
      await api.feedbackAdd({ agentId: hunter.id, taskId: t.id, verdict: 'good', note: 'так и держать' });
    }
    const lesson = await api.taskCreate({ agentId: hunter.id, title: 'Разовый разбор', brief: '' });
    await api.taskSet({ id: lesson.id, status: 'done', result: 'ок' });
    await api.feedbackAdd({ agentId: hunter.id, taskId: lesson.id, verdict: 'good', note: '[урок] пиши короче' });
    expect(svc.officeDay.scout()).toBe(0);
    app.ctx.db.prepare("INSERT INTO agent_proposals (fingerprint, agent_id, title, brief, why, created_at) VALUES ('old', ?, 'Развить: старое', '', 'давно', '2026-10-01T00:00:00Z')").run(hunter.id);
    svc.officeDay.scout();
    expect((await api.proposals()).map((p) => p.title)).toEqual(['Развить: старое']);
  });

  it('skill ladder: a job done three times without complaint is offered as a daily routine, never for outbound agents', async () => {
    app = createTestApp({ now: '2026-10-15T10:00:00', modules: ['agents'] });
    const api = app.client(agentsContract);
    const svc = agentsService(app.ctx);
    for (const t of await api.tasks({ status: 'queued' })) await api.taskSet({ id: t.id, status: 'waiting', result: 'x' });
    const list = await api.overview();
    const memory = list.find((a) => a.slug === 'memory')!;
    const letters = list.find((a) => a.slug === 'letters')!;
    for (let i = 0; i < 3; i += 1) {
      const t = await api.taskCreate({ agentId: memory.id, title: 'Разобрать входящие заметки', brief: 'б' });
      await api.taskSet({ id: t.id, status: 'done', result: 'ок' });
      const l = await api.taskCreate({ agentId: letters.id, title: 'Письмо лиду', brief: 'б' });
      await api.taskSet({ id: l.id, status: 'waiting', result: 'ок' });
      // a job a schedule already runs (the Pulse's rhythm): the copies made before the mark go with it
      const s = svc.createTask(memory.id, 'Сводка новостей рынка', 'б', i === 0 ? { origin: 'rhythm:pulse' } : {});
      await api.taskSet({ id: s.id, status: 'done', result: 'ок' });
    }
    svc.officeDay.scout();
    const offers = (await api.proposals()).filter((p) => p.title.startsWith('Сделать рутиной'));
    expect(offers.map((p) => p.title)).toEqual(['Сделать рутиной: Разобрать входящие заметки']);
    await api.proposalAct({ id: offers[0]!.id, approve: true });
    expect(await api.routines()).toHaveLength(1);
    expect(svc.officeDay.scout()).toBe(0); // already a routine
    await api.routineOff({ id: (await api.routines())[0]!.id });
    expect(await api.routines()).toHaveLength(0);
  });

  it('hand edits of an agent win over the roster, show up in its next brief at once, and can be reset; web and letters carry the business brief', async () => {
    app = createTestApp({ modules: ['agents'] });
    const api = app.client(agentsContract);
    const web = (await api.overview()).find((a) => a.slug === 'web')!;
    const stock = ROSTER.find((r) => r.slug === 'web')!;
    const tuned = await api.agentTune({ id: web.id, goal: 'ЦЕЛЬ-ПРАВКА', rules: 'ПРАВИЛО-ПРАВКА' });
    expect(tuned.goal).toBe('ЦЕЛЬ-ПРАВКА');
    const brief = await api.brief({ agentId: web.id });
    expect(brief).toContain('ЦЕЛЬ-ПРАВКА');
    expect(brief).toContain('ПРАВИЛО-ПРАВКА');
    expect(brief).toContain('чем клиент зарабатывает'); // the business brief comes first for a site task
    const back = await api.agentTune({ id: web.id, reset: true });
    expect(back.goal).toBe(stock.goal);
    expect(ROSTER.find((r) => r.slug === 'letters')!.playbooks).toContain('business-brief');
  });

  it('sends an agent to its favourite engine first and keeps the others as fallback', async () => {
    app = createTestApp({ modules: ['agents'] });
    const api = app.client(agentsContract);
    const hunter = (await api.overview()).find((a) => a.slug === 'hunter')!;
    await api.engineSave({ slot: 1, name: 'One', baseUrl: 'https://one.test/v1', model: 'm', priority: 10, enabled: true, apiKey: 'key-one-1' });
    await api.engineSave({ slot: 2, name: 'Two', baseUrl: 'https://two.test/v1', model: 'm', priority: 20, enabled: true, apiKey: 'key-two-2' });
    const asked: string[] = [];
    app.http.handler = (url) => {
      asked.push(url.slice(0, 20));
      return url.startsWith('https://two.test') ? new Response('quota exceeded per day', { status: 429 }) : Response.json({ model: 'm', choices: [{ message: { content: 'готово: три заказа' } }] });
    };
    expect((await api.agentPrefer({ id: hunter.id, slot: 2 })).preferSlot).toBe(2);
    const t1 = await api.taskCreate({ agentId: hunter.id, title: 'Любимый движок', brief: '' });
    await api.run({ id: t1.id });
    expect(asked[0]).toContain('two.test'); // the favourite is asked first
    expect(asked.some((u) => u.includes('one.test'))).toBe(true); // it was resting, so the work went on to the next
  });

  it('starts no letters work for a mailbox whose password this computer cannot read (2026-12-09)', async () => {
    app = createTestApp({ now: '2026-10-15T10:00:00', modules: ['agents'] });
    const api = app.client(agentsContract);
    const svc = agentsService(app.ctx);
    // on and checked, but saved on another computer: its password reads back empty here
    app.ctx.db.prepare("INSERT INTO agent_mailboxes (id, region, preset, host, port, secure, per_day, enabled, verified_at) VALUES ('us', 'us', 'proton', '127.0.0.1', 1025, 0, 5, 1, '2026-10-15T09:00:00Z')").run();
    const writer = (await api.overview()).find((a) => a.slug === 'letters')!;
    app.ctx.db.prepare('INSERT INTO agent_routines (agent_id, title, brief, on_, created_at) VALUES (?, ?, ?, 1, ?)').run(writer.id, 'Письма следующим лидам США · утро', '', '2026-10-15T09:00:00Z');
    await api.autorunSet({ on: true });
    // the same Thursday as below gives 10 with a mailbox that can send: here neither the conveyor nor the writer's routine starts
    // (the scout of S3X://SYSTEM is one of the morning's jobs)
    expect(svc.officeDay.dailyRoutines()).toBe(8);
    const titles = (await api.tasks({})).map((t) => t.title);
    expect(titles.some((t) => t.startsWith('Письма следующим лидам США'))).toBe(false);
    expect(app.ctx.db.prepare("SELECT COUNT(*) AS n FROM agent_runs r JOIN agent_pipelines p ON p.id = r.pipeline_id WHERE p.slug = 'letters'").get()).toEqual({ n: 0 });
  });

  it('orders no letters for a mailbox that is full: six tasks a day only said so (29.12)', async () => {
    app = createTestApp({ now: '2026-10-15T10:00:00', modules: ['agents'] });
    const api = app.client(agentsContract);
    const svc = agentsService(app.ctx);
    app.ctx.db.prepare("INSERT INTO agent_mailboxes (id, region, preset, host, port, secure, per_day, enabled, verified_at) VALUES ('us', 'us', 'proton', '127.0.0.1', 1025, 0, 5, 1, '2026-10-15T09:00:00Z')").run();
    app.ctx.secrets.set('mail.pass.us', 'p');
    const writer = (await api.overview()).find((a) => a.slug === 'letters')!;
    app.ctx.db.prepare('INSERT INTO agent_routines (agent_id, title, brief, on_, created_at) VALUES (?, ?, ?, 1, ?)').run(writer.id, 'Письма следующим лидам США · утро', '', '2026-10-15T09:00:00Z');
    await api.autorunSet({ on: true });
    svc.officeDay.dailyRoutines(() => ({ room: 0, reason: 'ящик на сегодня занят: ждут 72' }));
    expect((await api.tasks({})).some((t) => t.title.startsWith('Письма следующим лидам США'))).toBe(false);
    expect(app.ctx.db.prepare("SELECT COUNT(*) AS n FROM agent_runs r JOIN agent_pipelines p ON p.id = r.pipeline_id WHERE p.slug = 'letters'").get()).toEqual({ n: 0 });
    // room again the next day: the same routine is ordered
    app.clock.set('2026-10-16T10:00:00');
    svc.officeDay.dailyRoutines(() => ({ room: 3, reason: '' }));
    expect((await api.tasks({})).some((t) => t.title.startsWith('Письма следующим лидам США'))).toBe(true);
  });

  it('queues the daily routine once, only while autorun is on, and finishes code-only jobs even when no engine is ready', async () => {
    app = createTestApp({ now: '2026-10-15T10:00:00', modules: ['agents'] });
    const api = app.client(agentsContract);
    const svc = agentsService(app.ctx);
    const before = (await api.tasks({})).length;
    expect(svc.officeDay.dailyRoutines()).toBe(0); // autorun is off
    // the US mailbox is on and checked, the Polish one is not: only the US letters conveyor starts
    app.ctx.db.prepare("INSERT INTO agent_mailboxes (id, region, preset, host, port, secure, per_day, enabled, verified_at) VALUES ('us', 'us', 'proton', '127.0.0.1', 1025, 0, 5, 1, '2026-10-15T09:00:00Z')").run();
    // a mailbox can send only with a password this computer can read (mail-reach.ts)
    app.ctx.secrets.set('mail.pass.us', 'p');
    await api.autorunSet({ on: true });
    expect(svc.officeDay.dailyRoutines()).toBe(9); // a Thursday: the security audit is weekly (Thursday), the demo review Sunday; no Polish mailbox, so no Polish letters task; the system's scout runs by the Cardinal's map, not in the morning circle
    expect(svc.officeDay.dailyRoutines()).toBe(0); // once per day
    expect((await api.tasks({})).length).toBe(before + 9);
    expect((await api.tasks({})).some((t) => t.title.startsWith('Аудит кода REVERSE'))).toBe(true);
    expect((await api.tasks({})).some((t) => t.title.includes('Польши'))).toBe(false);

    // no engine has a key: the model tasks wait, the code-only ones still run
    app.http.handler = () => {
      throw new Error('no model call expected');
    };
    // the project check would really start tsc here; the tests skip it
    for (const t of await api.tasks({ status: 'queued' })) if (/typecheck/i.test(t.title)) await api.taskSet({ id: t.id, status: 'failed' });
    const runner = agentRunner(app.ctx);
    const done: string[] = [];
    for (let i = 0; i < 12; i += 1) {
      await runner.runNext();
      const finished = (await api.tasks({ status: 'done' })).map((t) => t.title);
      if (finished.length === done.length) break;
      done.splice(0, done.length, ...finished);
    }
    expect(done.some((t) => t.includes('Отчёт по движкам'))).toBe(true);
    expect(done.some((t) => t.includes('Утренняя сводка по офису (ежедневно)'))).toBe(true);
    expect((await api.tasks({ status: 'queued' })).some((t) => t.title.includes('письма трём'))).toBe(true);
  });

  it('switches off an engine that wants payment or a new key, and leaves it to the owner (11.12, plan 04 §3.6)', async () => {
    expect(needsPayOrKey('HTTP 402: {"message":"You need a subscription to access this API"}')).toBe(true);
    expect(needsPayOrKey('HTTP 400: [{ "error": { "code": 400, "message": "Please pass a valid API key" } }]')).toBe(true);
    expect(needsPayOrKey('HTTP 401: invalid key')).toBe(true);
    // a limit is a rest, not a decision, even when it mentions billing; a moderation refusal is about one request
    expect(needsPayOrKey('HTTP 429: You exceeded your current quota, please check your plan and billing details')).toBe(false);
    expect(needsPayOrKey('HTTP 403: {"error":{"message":"Your input was flagged by moderation"}}')).toBe(false);
    expect(needsPayOrKey('HTTP 503: This model is currently experiencing high demand')).toBe(false);

    app = createTestApp({ modules: ['agents'] });
    const api = app.client(agentsContract);
    const hunter = (await api.overview()).find((a) => a.slug === 'hunter')!;
    await api.engineSave({ slot: 1, name: 'Paid', baseUrl: 'https://paid.test/v1', model: 'm', priority: 10, enabled: true, apiKey: 'key-paid-1' });
    await api.engineSave({ slot: 2, name: 'Twin', baseUrl: 'https://twin.test/v1', model: 'm', priority: 15, enabled: true, apiKey: 'key-twin-1,key-twin-2' });
    await api.engineSave({ slot: 3, name: 'Free', baseUrl: 'https://free.test/v1', model: 'm', priority: 20, enabled: true, apiKey: 'key-free-3' });
    app.http.handler = (url, init) => {
      if (url.startsWith('https://paid.test')) return new Response('{"message":"You need a subscription to access this API"}', { status: 402 });
      // one key of two refused: the other may still work tomorrow, the engine stays on
      if (url.startsWith('https://twin.test')) return new Response('{"error":"invalid key"}', { status: (init?.headers as Record<string, string> | undefined)?.['Authorization'] === 'Bearer key-twin-1' ? 401 : 429 });
      return Response.json({ model: 'm', choices: [{ message: { content: 'готово' } }] });
    };
    const task = await api.taskCreate({ agentId: hunter.id, title: 'Заказы', brief: '' });
    expect((await api.run({ id: task.id })).status).toBe('done');
    const engines = await api.engines();
    const paid = engines.find((e) => e.slot === 1)!;
    expect(paid.enabled).toBe(false);
    expect(paid.lastError).toMatch(/^нужна оплата или ключ — выключен \d\d\.\d\d, ждёт твоего решения: HTTP 402/);
    expect(engines.find((e) => e.slot === 2)!.enabled).toBe(true);
    // no 12-hour reminders about an engine that waits for a decision; the morning summary names it once
    expect(app.ctx.health.broken().map((h) => h.job)).not.toContain('engine.1');
    const said = app.ctx.db.prepare("SELECT params FROM activity WHERE kind = 'engine.off'").all() as { params: string }[];
    expect(said.map((r) => JSON.parse(r.params).name)).toEqual(['Paid']);
    // the next task does not knock on it again
    const calls: string[] = [];
    app.http.handler = (url) => {
      calls.push(url);
      return Response.json({ model: 'm', choices: [{ message: { content: 'готово' } }] });
    };
    await api.run({ id: (await api.taskCreate({ agentId: hunter.id, title: 'Ещё', brief: '' })).id });
    expect(calls.some((u) => u.startsWith('https://paid.test'))).toBe(false);
  });

  it('lets the Eye chat run on the office engines with the same switching and budgets', async () => {
    app = createTestApp({ modules: ['agents'] });
    const api = app.client(agentsContract);
    app.ctx.settings.update('assistant', { provider: 'office' });
    expect(providerProblem(app.ctx)).toBeNull(); // with no engine the Eye falls back to the offline mock
    expect((await createProvider(app.ctx).chat({ messages: [{ role: 'user', content: 'ping' }] })).message.content).not.toBe('');
    await api.engineSave({ slot: 1, name: 'One', baseUrl: 'https://one.test/v1', model: 'm', priority: 10, enabled: true, apiKey: 'key-one-1' });
    await api.engineSave({ slot: 2, name: 'Two', baseUrl: 'https://two.test/v1', model: 'm', priority: 20, enabled: true, apiKey: 'key-two-2' });
    expect(providerProblem(app.ctx)).toBeNull();
    app.http.handler = (url) => (url.startsWith('https://one.test') ? new Response('quota exceeded per day', { status: 429 }) : Response.json({ model: 'm', choices: [{ message: { content: '> ok' } }] }));
    const answer = await createProvider(app.ctx).chat({ messages: [{ role: 'user', content: 'ping' }] });
    expect(answer.message.content).toBe('> ok');
    expect((await api.engines()).find((e) => e.slot === 1)?.cooldownUntil).not.toBeNull();
  });

  it('lets the chat ask its chosen engine first, with the usual order as fallback', async () => {
    app = createTestApp({ modules: ['agents'] });
    const api = app.client(agentsContract);
    await api.engineSave({ slot: 1, name: 'One', baseUrl: 'https://one.test/v1', model: 'm', priority: 10, enabled: true, apiKey: 'key-one-1' });
    await api.engineSave({ slot: 2, name: 'Two', baseUrl: 'https://two.test/v1', model: 'm', priority: 20, enabled: true, apiKey: 'key-two-2' });
    const asked: string[] = [];
    let twoDown = false;
    app.http.handler = (url) => {
      asked.push(url.slice(0, 20));
      if (twoDown && url.startsWith('https://two.test')) return new Response('quota exceeded per day', { status: 429 });
      return Response.json({ model: 'm', choices: [{ message: { content: url.startsWith('https://two.test') ? '> two' : '> one' } }] });
    };
    const ping = () => createProvider(app.ctx).chat({ messages: [{ role: 'user', content: 'ping' }] });
    expect(app.ctx.settings.get().assistant.engineSlot).toBe(6); // by default the chat goes to the Eye's own slot
    app.ctx.settings.update('assistant', { provider: 'office', engineSlot: 2 });
    expect((await ping()).message.content).toBe('> two'); // the chosen engine answers although it is later in the queue
    app.ctx.settings.update('assistant', { engineSlot: 0 });
    expect((await ping()).message.content).toBe('> one'); // 0 = the usual order
    app.ctx.settings.update('assistant', { engineSlot: 2 });
    twoDown = true;
    asked.length = 0;
    expect((await ping()).message.content).toBe('> one'); // the chosen one is out of quota: the next takes over
    expect(asked[0]).toContain('two.test');
  });

  it('keeps only the answer of a reasoning model', () => {
    expect(stripThinking('<think>hmm\nlong</think>\nГотово.')).toBe('Готово.');
    expect(stripThinking('Просто ответ')).toBe('Просто ответ');
  });

  it('sends quality-critical work to the cloud engines first and keeps the local one for the rest', async () => {
    app = createTestApp({ modules: ['agents'] });
    const api = app.client(agentsContract);
    await api.engineSave({ slot: 3, name: 'Local', baseUrl: 'http://127.0.0.1:11434/v1', model: 'q', priority: 5, enabled: true });
    await api.engineSave({ slot: 1, name: 'Cloud', baseUrl: 'https://one.test/v1', model: 'big', priority: 10, enabled: true, apiKey: 'key-one-1' });
    const asked: string[] = [];
    app.http.handler = (url) => {
      asked.push(url);
      return Response.json({ model: 'm', choices: [{ message: { content: 'ok' } }] });
    };
    const list = await api.overview();
    const heavy = list.find((a) => a.slug === 'security')!;
    const light = list.find((a) => a.slug === 'hunter')!;
    await api.run({ id: (await api.taskCreate({ agentId: heavy.id, title: 'Задача', brief: 'без рецепта' })).id });
    await api.run({ id: (await api.taskCreate({ agentId: light.id, title: 'Задача', brief: '' })).id });
    expect(asked[0]).toContain('one.test');
    expect(asked[1]).toContain('127.0.0.1');
  });

  it('reads facts about a demo from its source: mobile habits, accessibility, weight', () => {
    const dir = mkdtempSync(join(tmpdir(), 's3x-demo-'));
    mkdirSync(join(dir, 'src'));
    writeFileSync(join(dir, 'index.html'), '<html lang="pl"><head><meta name="viewport" content="width=device-width"><title>x</title></head><body><h1>a</h1><img src="a.png"><img src="b.png" alt="b"></body></html>');
    writeFileSync(join(dir, 'src', 'a.css'), '.hero{height:100vh} @media (max-width:600px){.hero{height:80svh}}');
    writeFileSync(join(dir, 'src', 'a.js'), "console.log(1); window.addEventListener('scroll', f); el.innerHTML = x;");
    const f = codeMetrics(dir);
    const text = f.checks.join(' | ');
    expect(text).toContain('viewport есть');
    expect(text).toContain('description НЕТ');
    expect(text).toContain('без alt: 1');
    expect(text).toContain('100vh ×1, svh/dvh ×1');
    expect(text).toContain('console.log ×1');
    expect(text).toContain('слушатели scroll/wheel/touchmove: 1, из них passive: 0');
  });

  it('continues a task from its saved step, stops on pause and keeps hand-offs on the lanes', async () => {
    app = createTestApp({ modules: ['agents'] });
    const api = app.client(agentsContract);
    const svc = agentsService(app.ctx);
    const runner = agentRunner(app.ctx);
    const hunter = (await api.overview()).find((a) => a.slug === 'hunter')!;
    await api.engineSave({ slot: 1, name: 'One', baseUrl: 'https://one.test/v1', model: 'm', priority: 10, enabled: true, apiKey: 'key-one-1' });
    let body = '';
    app.http.handler = (_u, init) => {
      body = String(init?.body ?? '');
      return Response.json({ model: 'm', choices: [{ message: { content: 'итог' } }] });
    };
    const task = await api.taskCreate({ agentId: hunter.id, title: 'Долгая задача', brief: '' });
    svc.saveCheckpoint(task.id, JSON.stringify({ messages: [{ role: 'system', content: 's' }, { role: 'user', content: 'u' }, { role: 'assistant', content: 'СОХРАНЁННЫЙ-ШАГ' }] }));
    await api.run({ id: task.id });
    expect(body).toContain('СОХРАНЁННЫЙ-ШАГ');
    expect(svc.checkpoint(task.id)).toBe('');

    await api.autorunSet({ on: true });
    await api.pauseSet({ paused: true });
    const later = await api.taskCreate({ agentId: hunter.id, title: 'Ещё задача', brief: '' });
    await runner.runNext();
    expect((await api.tasks({ status: 'queued' })).some((t) => t.id === later.id)).toBe(true);
    await api.pauseSet({ paused: false });
    // the seeded first jobs wait in front of it: the office takes them one by one
    for (let i = 0; i < 40 && (await api.tasks({ status: 'queued' })).some((t) => t.id === later.id); i += 1) {
      const queued = await api.tasks({ status: 'queued' });
      // skip what would really run the project checks
      for (const t of queued) if (/typecheck|тест/i.test(t.title + t.brief)) await api.taskSet({ id: t.id, status: 'failed' });
      await runner.runNext();
    }
    expect((await api.tasks({ status: 'queued' })).some((t) => t.id === later.id)).toBe(false);

    // a hand-off outside the lanes is refused
    let n = 0;
    app.http.handler = () =>
      n++ === 0
        ? Response.json({ model: 'm', choices: [{ message: { content: '', tool_calls: [{ id: 'c', type: 'function', function: { name: 'office_handoff', arguments: JSON.stringify({ agent: 'critic', title: 'x' }) } }] } }] })
        : Response.json({ model: 'm', choices: [{ message: { content: 'ок' } }] });
    const t3 = await api.taskCreate({ agentId: hunter.id, title: 'Передать не туда', brief: '' });
    const done = await api.run({ id: t3.id });
    expect(done.log).toContain('no hand-off lane');
  }, 20_000); // several timed steps: on a busy computer (the local release build) 5 s is not enough

  it('audits the office against its own database without a model', async () => {
    app = createTestApp({ now: '2026-10-15T10:00:00', modules: ['agents'] });
    const api = app.client(agentsContract);
    const list = await api.overview();
    const hunter = list.find((a) => a.slug === 'hunter')!;
    const auditor = list.find((a) => a.slug === 'auditor')!;
    const t = await api.taskCreate({ agentId: hunter.id, title: 'Зависшая', brief: '' });
    await api.taskSet({ id: t.id, status: 'running' });
    app.ctx.db.prepare("UPDATE agent_tasks SET updated_at = '2020-01-01T00:00:00.000Z' WHERE id = ?").run(t.id);
    app.http.handler = () => {
      throw new Error('no model call expected');
    };
    const audit = await api.taskCreate({ agentId: auditor.id, title: 'Аудит правды офиса', brief: '' });
    const done = await api.run({ id: audit.id });
    expect(done.status).toBe('done');
    expect(done.result).toContain('зависшие задачи');
    expect(done.result).toContain('Зависшая');
  });

  it('gives the chat voice (Лливель) eyes on the office and a way to queue work for confirmation', async () => {
    app = createTestApp({ modules: ['agents'] });
    const api = app.client(agentsContract);
    const hunter = (await api.overview()).find((a) => a.slug === 'hunter')!;
    const task = await api.taskCreate({ agentId: hunter.id, title: 'Для чата', brief: '' });
    const status = runTool(app.ctx, 'office_status', {}) as { tasks: Record<string, number>; engines: unknown[] };
    expect(status.tasks['queued']).toBeGreaterThan(0);
    expect(status.engines.length).toBeGreaterThan(0);
    const feed = runTool(app.ctx, 'office_feed', { limit: 5 }) as unknown[];
    expect(Array.isArray(feed)).toBe(true);
    expect((runTool(app.ctx, 'office_result', { task_id: task.id }) as { title: string }).title).toBe('Для чата');

    const kinds = app.ctx.actions.definitions().filter((k) => k.assistant).map((k) => k.kind);
    expect(kinds).toContain('agent.task');
    const proposed = app.ctx.actions.propose({ kind: 'agent.task', payload: { agent: 'scout', title: 'Найти конкурентов', brief: '' }, source: 'assistant', note: 'test' });
    expect(['pending', 'done']).toContain(proposed.status);
    // a proposal named the agent as people see it, not by its slug — that is the same agent
    const def = app.ctx.actions.definition('agent.task')!;
    expect(String(await def.execute({ agent: 'Разведчик', title: 'По имени', brief: '' } as never))).toContain('«Разведчик»');

    expect(voiceText('llivel', '# S3X SYSTEM ## Rules from the error log / Правила из журнала ошибок - [E1] правило')).toContain('Лливель');
    expect(voiceText('llivel', '# S3X SYSTEM ## Rules from the error log / Правила из журнала ошибок - [E1] правило')).toContain('[E1] правило');
    expect(voiceText('system', 'SYSTEM TEXT')).toBe('SYSTEM TEXT');
  });

  it('carries the right playbook into the brief and tells what happened while the person was away', async () => {
    app = createTestApp({ now: '2026-10-15T10:00:00', modules: ['agents'] });
    const api = app.client(agentsContract);
    const svc = agentsService(app.ctx);
    const list = await api.overview();
    const letters = list.find((a) => a.slug === 'letters')!;
    const task = await api.taskCreate({ agentId: letters.id, title: 'Письма лидам', brief: '' });
    const brief = await api.brief({ agentId: letters.id, taskId: task.id });
    expect(brief).toContain('Плейбук «cold-email»');
    expect(brief).not.toContain('Плейбук «threat-model»');

    expect(await api.away()).toBeNull(); // the first look only marks the moment
    app.clock.advanceMinutes(30);
    const dispatcher = list.find((a) => a.slug === 'dispatcher')!;
    const t = await api.taskCreate({ agentId: dispatcher.id, title: 'Отчёт по движкам', brief: '' });
    await api.run({ id: t.id });
    const away = await api.away();
    expect(away?.done).toBeGreaterThan(0);
    expect(away?.top.some((x) => x.title === 'Отчёт по движкам')).toBe(true);
    await api.awaySeen();
    expect(svc.officeDay.away()).toBeNull();
  });

  it('the tester and the janitor report on the office itself, without a model', async () => {
    app = createTestApp({ now: '2026-10-15T10:00:00', modules: ['agents'] });
    const api = app.client(agentsContract);
    const list = await api.overview();
    app.http.handler = () => {
      throw new Error('no model call expected');
    };
    const dogfood = await api.run({ id: (await api.taskCreate({ agentId: list.find((a) => a.slug === 'dogfood')!.id, title: 'Испытание офиса', brief: '' })).id });
    expect(dogfood.status).toBe('done');
    expect(dogfood.result).toContain('карта офиса');
    expect(dogfood.result).toContain('падает 0');
    const janitor = await api.run({ id: (await api.taskCreate({ agentId: list.find((a) => a.slug === 'janitor')!.id, title: 'Уборка', brief: '' })).id });
    expect(janitor.result).toContain('событий в ленте');
  });

  it('runs a conveyor: each stage starts by itself with the result of the previous one, and the last one summarises', async () => {
    app = createTestApp({ now: '2026-10-15T10:00:00', modules: ['agents'] });
    const api = app.client(agentsContract);
    const svc = agentsService(app.ctx);
    const runner = agentRunner(app.ctx);
    app.http.handler = () => {
      throw new Error('no model call expected: the health conveyor is code only');
    };
    await api.autorunSet({ on: true });
    // clear the seeded first jobs so only the conveyor is in the queue
    for (const t of await api.tasks({ status: 'queued' })) await api.taskSet({ id: t.id, status: 'failed' });
    const runId = svc.startPipeline('health', 'проверка');
    for (let i = 0; i < 10; i += 1) {
      await runner.runNext();
      if (svc.pipelines().find((p) => p.slug === 'health')?.runStatus === 'done') break;
    }
    const health = svc.pipelines().find((p) => p.slug === 'health')!;
    expect(health.runId).toBe(runId);
    expect(health.runStatus).toBe('done');
    expect(health.stages.map((x) => x.status)).toEqual(['done', 'done', 'done']);
    const last = (await api.tasks({})).find((t) => t.title.startsWith('Итог конвейера'))!;
    expect(last.result).toContain('Итог конвейера');
    expect(last.result).toContain('Испытатель');
    expect(last.result).toContain('Аудитор правды');
  });

  it('gives the idle agents real routines from the data of the other modules, without a model', async () => {
    app = createTestApp({ now: '2026-10-15T10:00:00', modules: ['agents', 'leads', 'templates', 'gigs', 'bids'] });
    const api = app.client(agentsContract);
    app.http.handler = () => {
      throw new Error('no model call expected');
    };
    const list = await api.overview();
    const go = async (slug: string, title: string) => api.run({ id: (await api.taskCreate({ agentId: list.find((a) => a.slug === slug)!.id, title, brief: '' })).id });
    const ledger = await go('ledger', 'Учёт отправок');
    expect(ledger.status).toBe('done');
    expect(ledger.result).toContain('Учёт отправок');
    const analyst = await go('analyst', 'Цифры недели');
    expect(analyst.status).toBe('done');
    expect(analyst.result).toContain('отправлено за последние 7 дней');
    const hunter = await go('hunter', 'Свежие заказы');
    expect(hunter.status).toBe('done');
    expect(hunter.result).toContain('Свежие заказы');
  });

  it('lights the galaxy by results in the world, not by reports: a sent letter shines, a report alone is dim', async () => {
    app = createTestApp({ now: '2026-10-15T10:00:00', modules: ['agents'] });
    const api = app.client(agentsContract);
    const svc = agentsService(app.ctx);
    const list = await api.overview();
    const writer = list.find((a) => a.slug === 'letters')!.id;
    const ledger = list.find((a) => a.slug === 'ledger')!.id;
    svc.addXp(writer, 5, 'письмо отправлено: Comet Coffee', 'sent:1');
    svc.addXp(writer, 5, 'старое письмо', 'sent:0');
    app.ctx.db.prepare("UPDATE agent_xp SET at = '2026-10-01T10:00:00Z' WHERE ekey = 'sent:0'").run(); // older than a week: no light
    const t = await api.taskCreate({ agentId: ledger, title: 'Учёт отправок', brief: '' });
    await api.taskSet({ id: t.id, status: 'done' });
    const g = await api.galaxy();
    const star = (id: number) => g.stars.find((s) => s.id === id)!;
    expect(star(writer)).toMatchObject({ light: 5, deeds: ['письмо отправлено: Comet Coffee'] });
    expect(star(ledger)).toMatchObject({ light: 0, done: 1 });
    expect(g.stars).toHaveLength(list.length);
    expect(g.totals.light).toBe(5);
  });

  it('puts the strong fresh Useme orders on the Altar for a yes, once each, and leaves the weak ones in the report', async () => {
    app = createTestApp({ now: '2026-10-15T10:00:00', modules: ['agents', 'gigs', 'altar'] });
    const api = app.client(agentsContract);
    app.http.handler = () => {
      throw new Error('no model call expected');
    };
    const gig = app.ctx.db.prepare("INSERT INTO gigs (source, ext_id, title, company, url, budget, summary, kind, score, status, posted_at, fetched_at, offers, category) VALUES ('useme', ?, ?, 'Firma', ?, '', 'Strona z animacjami', 'request', ?, 'new', '2026-10-15T08:00:00Z', '2026-10-15T09:00:00Z', 3, 'Strony internetowe')");
    gig.run('1', 'Landing z animacjami', 'https://useme.com/pl/jobs/a,1/', 8);
    gig.run('2', 'Przepisanie tekstów', 'https://useme.com/pl/jobs/b,2/', 2);
    const list = await api.overview();
    const hunterId = list.find((a) => a.slug === 'hunter')!.id;
    const go = async () => api.run({ id: (await api.taskCreate({ agentId: hunterId, title: 'Свежие заказы', brief: '' })).id });
    expect((await go()).result).toMatch(/На Алтарь на «да» положено: 1/);
    await go(); // the next morning the same order is not put up twice
    const items = app.ctx.db.prepare('SELECT title, pipeline, agent_id FROM altar_items').all() as { title: string; pipeline: string; agent_id: number }[];
    expect(items).toEqual([{ title: 'Оферта на Useme: Landing z animacjami', pipeline: 'useme', agent_id: hunterId }]);
  });
  it('cancels a task that is not running, and has two letter writers: USA with a footer rule, Poland without one', async () => {
    app = createTestApp({ modules: ['agents'] });
    const api = app.client(agentsContract);
    const list = await api.overview();
    const us = list.find((a) => a.slug === 'letters')!;
    const pl = list.find((a) => a.slug === 'letters-pl')!;
    expect(us.name).toContain('США');
    expect(pl.name).toContain('Польша');
    expect(us.rules).toContain('language=en');
    expect(pl.rules).toContain('language=pl');
    expect(pl.rules).toContain('НЕ добавлять: подвал CAN-SPAM');
    expect(us.outbound && pl.outbound).toBe(true);
    const task = await api.taskCreate({ agentId: us.id, title: 'Письмо на отмену', brief: '' });
    expect((await api.taskRemove({ id: task.id })).removed).toBe(true);
    expect((await api.tasks({})).some((t) => t.id === task.id)).toBe(false);
  });

  it('engines that may train on requests are client-only', () => {
    expect(clientOnlyEngine('https://api.mistral.ai/v1')).toBe(true);
    expect(clientOnlyEngine('https://api.groq.com/openai/v1')).toBe(false);
    expect(clientOnlyEngine('claude-cli://local?config=D:\\claude-eye')).toBe(false);
    expect(clientOnlyEngine('nonsense')).toBe(false);
  });
});

describe('engine slots', () => {
  let app2: TestApp | null = null;
  afterEach(() => app2?.close());
  it('go up to 24, each with a key of its own (30.11: room for more free providers)', async () => {
    app2 = createTestApp({ modules: ['agents'] });
    const api = app2.client(agentsContract);
    const list = await api.engineSave({ slot: 24, name: 'Z.AI GLM', baseUrl: 'https://api.z.ai/api/paas/v4', model: 'glm-4.7-flash', priority: 18, enabled: true, reqCap: 300, apiKey: 'key-zai-24' });
    expect(list.find((e) => e.slot === 24)).toMatchObject({ name: 'Z.AI GLM', hasKey: true, model: 'glm-4.7-flash' });
    expect(app2.ctx.secrets.get('agents.key.24')).toBe('key-zai-24');
    await expect(api.engineSave({ slot: 25, name: 'x', baseUrl: 'https://x.test/v1', model: 'm', priority: 1, enabled: true })).rejects.toThrow();
  });

  it('a new engine checks itself: Cloudflare finds its account id by the token, a wrong key says so on its card (30.11)', async () => {
    app2 = createTestApp({ modules: ['agents'] });
    const api = app2.client(agentsContract);
    const seen: string[] = [];
    app2.http.handler = (url, init) => {
      seen.push(url);
      if (url === 'https://api.cloudflare.com/client/v4/accounts') return Response.json({ success: true, result: [{ id: '0123456789abcdef0123456789abcdef', name: 'me' }] });
      const auth = new Headers(init?.headers).get('authorization');
      if (url.startsWith('https://open.bigmodel.cn/') && auth === 'Bearer cn') return Response.json({ choices: [{ message: { role: 'assistant', content: 'ок' } }] });
      if (url.endsWith('/chat/completions')) return auth === 'Bearer good' ? Response.json({ choices: [{ message: { role: 'assistant', content: 'ок' } }] }) : new Response('{"error":"invalid key"}', { status: 401 });
      return new Response('no', { status: 404 });
    };
    await api.engineSave({ slot: 15, name: 'Cloudflare Workers AI', baseUrl: 'https://api.cloudflare.com/client/v4/accounts/ID_АККАУНТА/ai/v1', model: '@cf/meta/llama-3.3-70b-instruct-fp8-fast', priority: 25, enabled: true, apiKey: 'good' });
    await api.engineSave({ slot: 16, name: 'Z.AI GLM', baseUrl: 'https://api.z.ai/api/paas/v4', model: 'glm-4.7-flash', priority: 18, enabled: true, apiKey: 'bad' });
    // the checks run on their own after the save
    await new Promise((r) => setTimeout(r, 50));
    const list = await api.engines();
    expect(list.find((e) => e.slot === 15)).toMatchObject({ baseUrl: 'https://api.cloudflare.com/client/v4/accounts/0123456789abcdef0123456789abcdef/ai/v1', ok: 1, lastError: '' });
    expect(list.find((e) => e.slot === 16)!.lastError).toMatch(/^проверка: HTTP 401/);
    expect(seen).toContain('https://api.cloudflare.com/client/v4/accounts/0123456789abcdef0123456789abcdef/ai/v1/chat/completions');
    // a key from the Chinese Zhipu site: z.ai refuses it, bigmodel.cn takes it — the address switches by itself
    await api.engineSave({ slot: 17, name: 'Z.AI GLM', baseUrl: 'https://api.z.ai/api/paas/v4', model: 'glm-4.7-flash', priority: 18, enabled: true, apiKey: 'cn' });
    await new Promise((r) => setTimeout(r, 50));
    expect((await api.engines()).find((e) => e.slot === 17)).toMatchObject({ baseUrl: 'https://open.bigmodel.cn/api/paas/v4', ok: 1, lastError: '' });
  });

  it('an account id pasted into the wrong card finds its way home, and an address must be an address (30.11)', async () => {
    app2 = createTestApp({ modules: ['agents'] });
    const db = app2.ctx.db;
    const id = 'abcdef0123456789abcdef0123456789';
    db.prepare("INSERT OR REPLACE INTO agent_engines (slot, name, base_url, model, priority, enabled) VALUES (13, 'Gemini · Lite', ?, 'gemini-3.5-flash-lite', 19, 1)").run(id);
    db.prepare("INSERT OR REPLACE INTO agent_engines (slot, name, base_url, model, priority, enabled) VALUES (15, 'Cloudflare Workers AI', 'https://api.cloudflare.com/client/v4/accounts/ID_АККАУНТА/ai/v1', '@cf/x', 25, 1)").run();
    db.exec(readFileSync(join(__dirname, 'migrations', '023_account_id_home.sql'), 'utf8'));
    const row = (slot: number) => db.prepare('SELECT base_url, last_error FROM agent_engines WHERE slot = ?').get(slot) as { base_url: string; last_error: string };
    expect(row(15).base_url).toBe(`https://api.cloudflare.com/client/v4/accounts/${id}/ai/v1`);
    expect(row(15).last_error).toMatch(/^проверка:/);
    expect(row(13).base_url).toBe('https://generativelanguage.googleapis.com/v1beta/openai');
    const api = app2.client(agentsContract);
    await expect(api.engineSave({ slot: 13, name: 'Gemini · Lite', baseUrl: id, model: 'gemini-3.5-flash-lite', priority: 19, enabled: true })).rejects.toThrow();
  });
});

describe('pinLead', () => {
  it('puts the real lead into the heading and drops what the model wrote before it', () => {
    expect(pinLead('Sure!\n### 1. Лид #5: Other\n**Тема:** x', 7, 'Cafe')).toBe('## Лид #7: Cafe\n**Тема:** x');
    expect(pinLead('⚠ проверить: сайт ведёт на other.com', 7, 'Cafe')).toBe('## Лид #7: Cafe\n⚠ проверить: сайт ведёт на other.com');
  });
});

describe('the curator reads recent.design', () => {
  it('takes each interface work of the page once, newest first, with a readable title', () => {
    const html = '<a href="/i/1dnw3v5-liquid-glass-terminal">x</a><a href="/i/e58rcty-linear-ui-components"></a><a href="/i/1dnw3v5-liquid-glass-terminal"></a><a href="/websites"></a>';
    expect(parseRecentInterface(html)).toEqual([
      { id: '1dnw3v5-liquid-glass-terminal', title: 'liquid glass terminal' },
      { id: 'e58rcty-linear-ui-components', title: 'linear ui components' },
    ]);
    expect(parseRecentInterface('<html>nothing here</html>')).toEqual([]);
  });
});
