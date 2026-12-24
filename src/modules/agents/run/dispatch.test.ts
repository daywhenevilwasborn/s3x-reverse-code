import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { runTool } from '@main/testing/tools';
import { localTools } from '@main/local-api';
import { agentsContract } from '../contract';
import { agentsService } from '../services';
import { backfillEngines, engineClass, kindOf, OPUS_DAY_CAP, qualityBySlot, route, type EngineLike, type SlotQuality } from './dispatch';

let app: TestApp;
afterEach(() => app?.close());

const CLI: EngineLike = { slot: 6, name: 'Claude · Глаз (Pro)', base_url: 'claude-cli://local?config=D:\\claude-eye', model: 'sonnet' };
const BIG: EngineLike = { slot: 2, name: 'Groq', base_url: 'https://api.groq.com/openai/v1', model: 'openai/gpt-oss-120b' };
const FAST: EngineLike = { slot: 7, name: 'Groq · 20b', base_url: 'https://api.groq.com/openai/v1', model: 'openai/gpt-oss-20b' };
const LOCAL: EngineLike = { slot: 3, name: 'Ollama (локально)', base_url: 'http://127.0.0.1:11434/v1', model: 'qwen3-office' };
const LETTERS: EngineLike = { slot: 9, name: 'Mistral · Large (письма)', base_url: 'https://api.mistral.ai/v1', model: 'mistral-large-2512' };
const none = new Map<number, SlotQuality>();
const order = (r: { order: number[] }) => r.order;

describe('S3X://SYSTEM dispatcher: kinds and engines (2026-12-09)', () => {
  it('reads the kind of work from the task, its agent and its title', () => {
    const plain = { department: 'research', outbound: false };
    expect(kindOf({ title: 'Цель: найти 30 лидов в Техасе' }, { slug: 'llivel', department: 'core', outbound: false })).toBe('plan');
    expect(kindOf({ title: 'Итог конвейера «Цель: x»' }, { slug: 'llivel', department: 'core', outbound: false })).toBe('write');
    expect(kindOf({ title: 'Аудит' }, { slug: 'security', ...plain }, { code: true })).toBe('code');
    expect(kindOf({ title: 'Отсортируй заявки по срокам' }, { slug: 'hunter', ...plain }, { web: true })).toBe('quick');
    expect(kindOf({ title: 'Свежие заказы' }, { slug: 'hunter', ...plain }, { web: true })).toBe('research');
    expect(kindOf({ title: 'Сценарий ролика' }, { slug: 'scriptwriter', department: 'content', outbound: false })).toBe('write');
    expect(kindOf({ title: 'Письма США' }, { slug: 'letters', department: 'mail-us', outbound: true })).toBe('write');
    expect(kindOf({ title: 'Что-то' }, { slug: 'curator', department: 'creative', outbound: false })).toBe('general');
    expect(kindOf({ title: 'Подбери теги к посту' }, { slug: 'curator', department: 'creative', outbound: false })).toBe('quick'); // a Cyrillic word whole
    expect(kindOf({ title: 'Стратегии конкурентов' }, { slug: 'curator', department: 'creative', outbound: false })).toBe('general'); // «теги» inside «стратегии» is not the word
    expect(kindOf({ title: 'Что-то', kind: 'code' }, { slug: 'curator', department: 'creative', outbound: false })).toBe('code'); // a given kind wins
  });

  it('tells engines apart by address and model, never by slot', () => {
    expect(engineClass(CLI)).toBe('cli');
    expect(engineClass(LOCAL)).toBe('local');
    expect(engineClass(FAST)).toBe('fast');
    expect(engineClass(BIG)).toBe('big');
    expect(engineClass({ base_url: 'https://openrouter.ai/api/v1', model: 'nvidia/nemotron-3-ultra-550b-a55b:free' })).toBe('big');
    expect(engineClass({ base_url: 'https://g.test', model: 'gemini-3.5-flash-lite' })).toBe('fast');
    expect(engineClass({ base_url: 'https://g.test', model: 'gemini-flash-latest' })).toBe('big');
    expect(engineClass({ base_url: 'https://api.groq.com', model: 'qwen/qwen3.8-27b' })).toBe('fast');
  });

  it('plans on Claude Opus while today allows it, then on the engine’s own model', () => {
    const engines = [BIG, FAST, LOCAL, CLI];
    const plan = route({ kind: 'plan', engines, favourite: 0, cliYoung: true, opusLeft: true, quality: none });
    expect(order(plan)[0]).toBe(CLI.slot);
    expect(plan.cliModel).toBe('opus');
    expect(plan.reason).toContain('Opus');
    const tired = route({ kind: 'plan', engines, favourite: 0, cliYoung: true, opusLeft: false, quality: none });
    expect(tired.cliModel).toBe('sonnet');
    expect(tired.reason).toContain(String(OPUS_DAY_CAP));
  });

  it('keeps the owner’s order for research and puts Claude last; sorting goes to the small and local models first', () => {
    const engines = [LOCAL, BIG, CLI, FAST];
    expect(order(route({ kind: 'research', engines, favourite: 0, cliYoung: true, opusLeft: true, quality: none }))).toEqual([LOCAL.slot, BIG.slot, FAST.slot, CLI.slot]);
    // whole pages do not fit a tight minute: a roomy engine goes before Groq, also when Groq is the agent's favourite
    const roomy = route({ kind: 'research', engines: [BIG, FAST, LETTERS, CLI], favourite: BIG.slot, cliYoung: true, opusLeft: true, quality: none });
    expect(order(roomy)).toEqual([LETTERS.slot, BIG.slot, FAST.slot, CLI.slot]);
    // other work keeps the favourite, and with no roomy engine the favourite stays
    expect(order(route({ kind: 'general', engines: [LETTERS, BIG], favourite: BIG.slot, cliYoung: true, opusLeft: true, quality: none }))[0]).toBe(BIG.slot);
    expect(order(route({ kind: 'research', engines: [FAST, BIG, CLI], favourite: BIG.slot, cliYoung: true, opusLeft: true, quality: none }))[0]).toBe(BIG.slot);
    const quick = route({ kind: 'quick', engines: [BIG, CLI, FAST, LOCAL], favourite: 0, cliYoung: true, opusLeft: true, quality: none });
    expect(order(quick)).toEqual([FAST.slot, LOCAL.slot, BIG.slot, CLI.slot]);
    expect(quick.cliModel).toBe('haiku');
  });

  it('lets Claude write while its day is young, honours the engine names and the agent’s favourite, and puts weak engines last', () => {
    const engines = [BIG, LETTERS, CLI];
    expect(order(route({ kind: 'write', engines, favourite: 0, cliYoung: true, opusLeft: true, quality: none }))[0]).toBe(CLI.slot);
    // code too takes Claude only while its day is young; past half, the owner's order and Claude where its priority puts it
    expect(order(route({ kind: 'code', engines, favourite: 0, cliYoung: true, opusLeft: true, quality: none }))[0]).toBe(CLI.slot);
    const lateCode = route({ kind: 'code', engines, favourite: 0, cliYoung: false, opusLeft: true, quality: none });
    expect(order(lateCode)).toEqual([BIG.slot, LETTERS.slot, CLI.slot]);
    expect(lateCode.reason).toContain('больше половины');
    const old = route({ kind: 'write', engines, favourite: 0, cliYoung: false, opusLeft: true, quality: none });
    expect(order(old)).toEqual([LETTERS.slot, BIG.slot, CLI.slot]); // «(письма)» in the name: meant for texts
    expect(old.reason).toContain('Mistral · Large (письма)');
    expect(order(route({ kind: 'plan', engines, favourite: BIG.slot, cliYoung: true, opusLeft: true, quality: none }))[0]).toBe(BIG.slot);
    const weak = new Map<number, SlotQuality>([[LETTERS.slot, { runs: 6, score: 0.2 }]]);
    const r = route({ kind: 'write', engines, favourite: 0, cliYoung: false, opusLeft: true, quality: weak });
    expect(order(r).at(-1)).toBe(LETTERS.slot);
    expect(r.reason).toContain('в конец по качеству');
  });
});

describe('S3X://SYSTEM: the quality ledger and the office (2026-12-09)', () => {
  it('counts useful, empty and failed answers per kind and engine, with the owner’s marks; reads old logs once', async () => {
    app = createTestApp({ now: '2026-12-09T12:00:00Z', modules: ['agents'] });
    const api = app.client(agentsContract);
    await api.engineSave({ slot: 1, name: 'One', baseUrl: 'https://one.test/v1', model: 'big-120b', priority: 10, enabled: true, apiKey: 'key-one-1' });
    const svc = agentsService(app.ctx);
    const hunter = (await api.overview()).find((a) => a.slug === 'hunter')!;
    const finish = (title: string, status: string, result: string, log = ''): number => {
      const t = svc.createTask(hunter.id, title, '');
      app.ctx.db.prepare('UPDATE agent_tasks SET status = ?, result = ?, log = ?, updated_at = ? WHERE id = ?').run(status, result, log, '2026-12-08T10:00:00.000Z', t.id);
      return t.id;
    };
    // before the ledger: only the runner's log line says who answered
    const old = finish('Свежие заказы', 'done', '- [1] Лендинг · 300 zł', 'старт\nOne (big-120b): ответ, 120 ток.\n');
    expect(backfillEngines(app.ctx.db, '2026-11-25T00:00:00.000Z', () => 'research')).toBe(1);
    expect(app.ctx.db.prepare('SELECT engine_slot, engine_model, kind FROM agent_tasks WHERE id = ?').get(old)).toEqual({ engine_slot: 1, engine_model: 'big-120b', kind: 'research' });
    for (const [status, result] of [['done', 'Сегодня писем не готовлю: нет подходящих'], ['failed', 'упало'], ['done', '- [2] Ещё заказ']] as const) {
      const id = finish('Свежие заказы', status, result);
      svc.markEngine(id, 1, 'big-120b');
      svc.setKind(id, 'research');
      if (result.startsWith('- [2]')) svc.addFeedback(hunter.id, id, 'bad', 'не то');
    }
    const rows = svc.engineBook.ledger(14).filter((r) => r.kind === 'research');
    expect(rows).toEqual([expect.objectContaining({ slot: 1, model: 'big-120b', runs: 4, useful: 2, empty: 1, failed: 1, bad: 1, score: 0.25 })]);
    expect(qualityBySlot(rows, 'research').get(1)).toEqual({ runs: 4, score: 0.25 });
    const tool = runTool(app.ctx, 'office_quality', { days: 14 }) as { rows: { kind: string; engine: string; runs: number }[] };
    expect(tool.rows.find((r) => r.kind === 'поиск')).toMatchObject({ engine: 'One', runs: 4 });
  });

  it('routes a sorting task to the small fast engine first, says why in the log and remembers who answered', async () => {
    app = createTestApp({ modules: ['agents'] });
    const api = app.client(agentsContract);
    await api.engineSave({ slot: 1, name: 'Big', baseUrl: 'https://big.test/v1', model: 'big-120b', priority: 10, enabled: true, apiKey: 'key-big-1' });
    await api.engineSave({ slot: 2, name: 'Fast', baseUrl: 'https://fast.test/v1', model: 'small-20b', priority: 20, enabled: true, apiKey: 'key-fast-1' });
    const asked: string[] = [];
    app.http.handler = (url) => {
      asked.push(url);
      return Response.json({ model: 'small-20b', choices: [{ message: { content: 'Разложила.' } }] });
    };
    const curator = (await api.overview()).find((a) => a.slug === 'curator')!;
    const task = await api.taskCreate({ agentId: curator.id, title: 'Отсортируй референсы по стилю', brief: '' });
    await api.run({ id: task.id });
    expect(asked[0]).toContain('fast.test');
    const row = app.ctx.db.prepare('SELECT kind, engine_slot, engine_model, log FROM agent_tasks WHERE id = ?').get(task.id) as { kind: string; engine_slot: number; engine_model: string; log: string };
    expect(row).toMatchObject({ kind: 'quick', engine_slot: 2, engine_model: 'small-20b' });
    expect(row.log).toContain('распределитель: вид «сортировка» → Fast');
  });

  it('takes work from a terminal: a goal without an agent goes to the headquarters, a ready plan runs as the same conveyor', () => {
    app = createTestApp({ modules: ['agents'] });
    const svc = agentsService(app.ctx);
    // a terminal's proposal through the MCP door: the default autonomy (2) lets internal work through at once
    const tools = localTools(app.ctx);
    return (async () => {
      const goal = await tools.call('propose_action', { kind: 'agent.task', payload: { title: 'Найти 10 кофеен в Остине', brief: 'для писем', from: 'llivel' }, reason: 'из терминала' });
      expect(goal.result).toMatchObject({ status: 'done_automatically' });
      const goalText = String((goal.result as { result?: string }).result);
      expect(goalText).toMatch(/цель #\d+/);
      const goalId = Number(/#(\d+)/.exec(goalText)![1]);
      const goalTask = app.ctx.db.prepare('SELECT title, kind, origin, status FROM agent_tasks WHERE id = ?').get(goalId);
      expect(goalTask).toEqual({ title: 'Цель: Найти 10 кофеен в Остине', kind: 'plan', origin: 'terminal:llivel', status: 'queued' });

      const plan = await tools.call('propose_action', {
        kind: 'agent.plan',
        payload: {
          goal: 'Конкуренты кофеен Остина',
          steps: [
            { agent: 'scout', title: 'Найти конкурентов', brief: '5 штук' },
            { agent: 'Исследователь', title: 'Сравнить их сайты', brief: '' },
            { agent: 'eye', title: 'Не должен попасть в план', brief: '' },
          ],
          from: 'eye',
        },
        reason: 'план из терминала',
      });
      const planText = String((plan.result as { result?: string }).result);
      expect(planText).toContain('убраны: eye');
      const jobId = Number(/цель #(\d+)/.exec(planText)![1]);
      const job = runTool(app.ctx, 'office_job', { task_id: jobId }) as { origin: string; conveyor: { status: string }; stages: { agent: string; status: string }[]; summary: string | null };
      expect(job.origin).toBe('terminal:eye');
      expect(job.conveyor.status).toBe('running');
      expect(job.stages.map((s) => s.status)).toEqual(['queued', 'pending', 'pending']); // two stages and the summary
      expect(job.summary).toBeNull();
      const jobs = runTool(app.ctx, 'office_jobs', { limit: 5 }) as { id: number; origin: string; conveyor: string }[];
      expect(jobs[0]).toMatchObject({ id: jobId, origin: 'terminal:eye', conveyor: 'running: 0/3' });

      // the journal's undo takes back a conveyor that has not started
      const entry = app.ctx.actions.journal(5).find((j) => j.kind === 'agent.plan')!;
      app.ctx.actions.undo(entry.id);
      expect(runTool(app.ctx, 'office_job', { task_id: jobId })).toMatchObject({ conveyor: { status: 'failed' } });
      expect(svc.pipelineTaskIds().size).toBe(0);
      const team = runTool(app.ctx, 'office_agents', {}) as { id: string; plannable: boolean }[];
      expect(team.find((a) => a.id === 'scout')?.plannable).toBe(true);
      expect(team.find((a) => a.id === 'eye')?.plannable).toBe(false);
    })();
  });
});
