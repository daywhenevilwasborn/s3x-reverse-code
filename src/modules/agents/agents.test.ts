import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { leadsContract } from '@modules/leads/contract';
import { agentsContract } from './contract';
import { cooldownMinutes, flattenToolHistory, retryAfterSeconds, stripThinking, unsupportedLinks } from './runner';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { codeMetrics, DEMO_MAP } from './recipes';
import { agentRunner, agentsService } from './main';
import { createProvider, providerProblem } from '@main/system/factory';
import { runTool } from '@main/testing/tools';
import { voiceText } from '@main/system/assistant';
import { allowedPath, resolveCode } from './tools';
import { FOLLOW_UP_TASKS, INITIAL_TASKS, ROSTER } from './roster';

let app: TestApp;
const api0 = (a: TestApp) => a.client(agentsContract);
afterEach(() => app?.close());

describe('agents module', () => {
  it('seeds the roster once, one department per agent', async () => {
    app = createTestApp({ modules: ['agents'] });
    const list = await app.client(agentsContract).overview();
    expect(list).toHaveLength(ROSTER.length);
    expect(new Set(list.map((a) => a.slug)).size).toBe(ROSTER.length);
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
    expect(handoff.peerName).toBe('Автор писем');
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
    expect(done2.result).toContain('Сводка офиса');
    expect(app.http.calls).toHaveLength(0);
  });

  it('prepares letters for the next leads from the real queue and leaves them as drafts waiting for a human', async () => {
    app = createTestApp({ now: '2026-10-15T10:00:00', modules: ['agents', 'leads', 'templates'] });
    const api = app.client(agentsContract);
    const lead = await app.client(leadsContract).create({ name: 'Barber Nowak', channel: 'email', contact: 'nowak@example.com', city: 'Wrocław', niche: 'barber', language: 'pl' });
    await app.client(leadsContract).enqueue({ ids: [lead.id] });
    await api.engineSave({ slot: 1, name: 'One', baseUrl: 'https://one.test/v1', model: 'm', priority: 10, enabled: true, apiKey: 'key-one-1' });
    let prompt = '';
    app.http.handler = (_url, init) => {
      prompt = String(init?.body ?? '');
      return Response.json({ model: 'm', choices: [{ message: { content: 'Temat: Hej, Tekst' } }] });
    };
    const letters = (await api.overview()).find((a) => a.slug === 'letters')!;
    const task = await api.taskCreate({ agentId: letters.id, title: 'Письма лидам', brief: '' });
    const done = await api.run({ id: task.id });
    expect(prompt).toContain('Barber Nowak');
    expect(done.status).toBe('waiting');
    expect((await api.feed({})).some((e) => e.kind === 'tool' && e.text.includes('следующий лид'))).toBe(true);
    expect((await app.client(leadsContract).get({ id: lead.id })).lead.status).not.toBe('contacted');
  });

  it('queues the daily routine once, only while autorun is on, and finishes code-only jobs even when no engine is ready', async () => {
    app = createTestApp({ now: '2026-10-15T10:00:00', modules: ['agents'] });
    const api = app.client(agentsContract);
    const svc = agentsService(app.ctx);
    const before = (await api.tasks({})).length;
    expect(svc.dailyRoutines()).toBe(0); // autorun is off
    await api.autorunSet({ on: true });
    expect(svc.dailyRoutines()).toBe(8);
    expect(svc.dailyRoutines()).toBe(0); // once per day
    expect((await api.tasks({})).length).toBe(before + 8);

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
  });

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
    expect(svc.away()).toBeNull();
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
});
