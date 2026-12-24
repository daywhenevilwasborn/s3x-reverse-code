import { describe, expect, it } from 'vitest';
import { parsePlan } from './recipes/plan';
import { recentlyDrafted } from './recipes/letters';

describe('headquarters plan', () => {
  const known = new Set(['researcher', 'scout', 'scriptwriter', 'letters', 'llivel', 'auditor', 'web']);
  it('takes the stages from the json block, drops unknown and office-only agents', () => {
    const answer = 'Как будем: сначала факты, потом текст.\n```json\n[{"agent":"researcher","title":"Цены веб-студий во Вроцлаве","brief":"10+ источников"},{"agent":"ghost","title":"x"},{"agent":"auditor","title":"проверить"},{"agent":"scriptwriter","title":"Три поста","brief":"по отчёту"}]\n```';
    const { steps, dropped } = parsePlan(answer, known);
    expect(steps.map((s) => s.agent)).toEqual(['researcher', 'scriptwriter']);
    expect(dropped).toEqual(['ghost', 'auditor']);
  });

  it('reads a plain list too, and an object with steps', () => {
    expect(parsePlan('план: [{"agent":"scout","title":"Конкуренты"}]', known).steps).toHaveLength(1);
    expect(parsePlan('```json\n{"steps":[{"agent":"web","title":"Лендинг"}]}\n```', known).steps[0]!.agent).toBe('web');
    expect(parsePlan('без плана', known).steps).toEqual([]);
  });

  it('an agent whose result goes outside may only be the last stage', () => {
    const answer = '```json\n[{"agent":"letters","title":"Письма"},{"agent":"scriptwriter","title":"Посты по письмам"}]\n```';
    const { steps, dropped } = parsePlan(answer, known, new Set(['letters']));
    expect(steps.map((s) => s.agent)).toEqual(['letters']);
    expect(dropped[0]).toMatch(/scriptwriter/);
  });

  it('caps the plan at six stages', () => {
    const many = JSON.stringify(Array.from({ length: 9 }, (_, i) => ({ agent: 'researcher', title: `шаг ${i}` })));
    expect(parsePlan(many, known).steps).toHaveLength(6);
  });
});

describe('letters: no second draft for the same lead', () => {
  it('collects the leads drafted in the last 7 days by the letter writers', () => {
    const now = new Date('2026-11-02T20:00:00Z');
    const tasks = [
      { agentName: 'Автор писем · США', status: 'waiting', result: '## Лид #123: Tidemark\n## Лид #130: Ink', updatedAt: '2026-11-02T09:00:00Z' },
      { agentName: 'Автор писем · Польша', status: 'done', result: '## Лид #77: Salon', updatedAt: '2026-10-30T09:00:00Z' },
      { agentName: 'Автор писем · США', status: 'done', result: '## Лид #5: Old', updatedAt: '2026-10-20T09:00:00Z' },
      { agentName: 'Страж границ', status: 'done', result: '## Лид #999: copy of a draft', updatedAt: '2026-11-02T09:00:00Z' },
      { agentName: 'Автор писем · США', status: 'failed', result: '## Лид #41: broken', updatedAt: '2026-11-02T09:00:00Z' },
    ];
    expect([...recentlyDrafted(tasks, now)].sort((a, b) => a - b)).toEqual([77, 123, 130]);
  });
});
