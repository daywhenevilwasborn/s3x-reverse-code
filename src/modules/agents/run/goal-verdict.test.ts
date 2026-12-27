import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { agentsService } from '../services';
import { honestZero, ledger, outcomeOf, qualityBySlot } from './dispatch';
import { goalVerdict } from './goal-verdict';
import { isCodeOnly, pickRecipe } from './recipes';
import type { Ctx } from './recipes/recipe';

let app: TestApp;
afterEach(() => app?.close());

describe('how a goal ended (27.12)', () => {
  it('reads the verdict from the first line in any dress; a summary without one has none', () => {
    expect(goalVerdict('ЦЕЛЬ: достигнута — письма разобраны')).toEqual({ verdict: 'reached', why: 'письма разобраны' });
    expect(goalVerdict('**ЦЕЛЬ: частично** — нет открытий')).toEqual({ verdict: 'partly', why: 'нет открытий' });
    expect(goalVerdict('## Цель: не достигнута. Данных нет')).toMatchObject({ verdict: 'missed' });
    expect(goalVerdict('Всё внутреннее, ничего не ждёт.')).toBeNull();
    expect(goalVerdict('Моя цель: понять, достигнута ли она')).toBeNull();
  });

  it('the summary of a goal is written by a model from whole results and names the hollow stages; other conveyors stay with code', async () => {
    app = createTestApp({ now: '2026-12-27T10:00:00Z', modules: ['agents', 'leads', 'templates'] });
    const svc = agentsService(app.ctx);
    const task = svc.createTask(svc.bySlug('llivel')!.id, 'Цель: почему нет ответов', '');
    const run = svc.startPlan(task.id, 'почему нет ответов. Готово, когда: названа причина', [
      { agent: 'researcher', title: 'Найти', brief: '' },
      { agent: 'strategist', title: 'Решить', brief: '' },
    ]);
    const last = () => app.ctx.db.prepare('SELECT id, title, brief FROM agent_tasks WHERE run_id = ? ORDER BY stage DESC LIMIT 1').get(run) as { id: number; title: string; brief: string };
    svc.setTaskState(last().id, 'done', 'Ответа нет: в данных ничего про письма');
    svc.setTaskState(last().id, 'done', `Причина в доставке. ${'x'.repeat(900)} конец вывода`);
    const end = last();
    expect(end.title).toMatch(/^Итог конвейера «Цель:/);
    expect(isCodeOnly('llivel', end.title, end.brief)).toBe(false);
    expect(isCodeOnly('llivel', 'Итог конвейера «Недельный круг»', '')).toBe(true);
    const r = await pickRecipe('llivel', { ctx: app.ctx, svc, taskTitle: end.title, taskBrief: end.brief, hasKey: () => true, emit: () => undefined, box: {} } as unknown as Ctx);
    expect(r?.ask).toContain('ЦЕЛЬ: не достигнута');
    expect(r?.evidence).toContain('Готово, когда: названа причина');
    expect(r?.evidence).toContain('БЕЗ РЕЗУЛЬТАТА (проверено кодом): стадии 1');
    expect(r?.evidence).toContain('конец вывода');
  });
});

describe('an honest zero (27.12)', () => {
  it('is empty on the screen, not useful', () => {
    for (const r of ['ответа нет: в данных нет ничего про лимиты', 'Новых находок нет. Общие слова.', 'Новых находок по памяти и правилам нет: всё о другом', 'Посмотрела.\n```json\n[]\n```']) {
      expect(outcomeOf('done', r)).toBe('empty');
      expect(honestZero('done', r)).toBe(true);
    }
    expect(outcomeOf('done', 'ЦЕЛЬ: не достигнута — не посчитано')).toBe('empty');
    expect(outcomeOf('done', 'Нашла 2 находки.\n```json\n[{"title":"x"}]\n```')).toBe('useful');
    expect(outcomeOf('done', 'Стратегия готова; ответа нет только от одного лида')).toBe('useful');
    // the engine did not do its work: that is a fault, not a zero
    expect([outcomeOf('done', 'Не удалось открыть'), honestZero('done', 'Не удалось открыть')]).toEqual(['empty', false]);
  });

  it('does not count against the engine: one punished for «не нашла» learns to invent', () => {
    const row = (status: string, result: string) => ({ kind: 'research', slot: 1, model: 'm', status, result, good: 0, bad: 0, sent: 0, skipped: 0 });
    const rows = ledger(() => [row('done', 'ответа нет: пусто'), row('done', 'ответа нет: пусто'), row('done', 'нашла факт'), row('failed', '')], '');
    expect(rows[0]).toMatchObject({ runs: 4, useful: 1, empty: 2, zero: 2, failed: 1, score: 0.5 });
    expect(qualityBySlot(rows, 'research').get(1)).toEqual({ runs: 2, score: 0.5 });
  });
});
