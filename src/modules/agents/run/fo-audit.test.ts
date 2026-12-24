import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { agentsService } from '../services';
import { pickRecipe } from './recipes';

let app: TestApp;
afterEach(() => app?.close());

describe('the weekly look at what AI assistants recommend', () => {
  it('names who came and who left, and says when another assistant answered this time', async () => {
    app = createTestApp({ now: '2026-12-21T10:00:00', modules: ['agents', 'frontoffice'] });
    const put = app.ctx.db.prepare("INSERT INTO fo_answers (niche, city, prompt, engine, answer, names, sources, at) VALUES (?, 'Tampa', 'q', ?, '', ?, '[]', ?)");
    put.run('carpet', 'mistral-web/m', '["Old Rugs","Same Day"]', '2026-11-23T05:00:00.000Z');
    put.run('hvac', 'gemini-search/g', '["Cool Air"]', '2026-11-24T05:00:00.000Z');
    const box = {
      call: async (_tool: string, args: string) => {
        const { niche } = JSON.parse(args) as { niche: string };
        put.run(niche, 'gemini-search/g', niche === 'carpet' ? '["Same Day","New Rugs"]' : '["Cool Air"]', '2026-12-21T09:00:00.000Z');
        return { ok: true, result: {} };
      },
    };
    const run = async (taskBrief: string) =>
      (await pickRecipe('fo-auditor', { ctx: app.ctx, svc: agentsService(app.ctx), hasKey: () => false, taskTitle: 'Ревизор ИИ', taskBrief, box: box as never, emit: () => undefined }))!.final!.split('\n').slice(2);
    const [carpet, hvac] = await run('');
    expect(carpet).toBe('- carpet / Tampa: вошли New Rugs; выпали Old Rugs (раньше отвечал mistral-web/m, теперь gemini-search/g: разница может быть в ассистенте, а не в рынке)');
    expect(hvac).toBe('- hvac / Tampa: вошли никто; выпали никто');

    // both were asked just now: nothing is old enough, unless the task names the market
    expect(await run('')).toEqual(['- все рынки спрошены меньше недели назад: менять нечего']);
    app.clock.advanceMinutes(1);
    expect(await run('перепроверить hvac / Tampa')).toEqual(['- hvac / Tampa: вошли никто; выпали никто']);
  });
});
