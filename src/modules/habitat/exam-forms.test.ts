import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { agentsService } from '@modules/agents/services';
import type { KeyId } from './contract';
import { asBefore, inForm, readForms, roughText } from './exam-forms';
import { parseKeyWord, type LessonCase } from './keys';
import { HabitatService, type Ask } from './service';

let app: TestApp;
afterEach(() => app?.close());

const LESSON = 'Проверять открытую страницу заказа перед отчётом владельцу.';
const base: LessonCase = {
  agent: { name: 'Разведчик', department: 'Разведка', role: 'ищет' },
  rules: ['первое правило', 'второе правило', 'третье правило'],
  pending: [],
  task: { title: 'Задача', steps: '', result: 'итог' },
  why: 'страница не открывалась',
  lesson: LESSON,
  misses: [],
};

describe('the look of a lesson', () => {
  it('changes only the look: the order of the lists, empty sentences, slips of the pen', () => {
    expect(inForm(base, 'order')).toEqual({ ...base, rules: ['третье правило', 'второе правило', 'первое правило'] });
    expect(inForm({ ...base, rules: ['одно'] }, 'order')).toBeNull();
    const longer = inForm(base, 'longer')!.lesson;
    expect(longer).toContain(LESSON);
    // the longest lesson of the set still fits the key's prompt whole (keys.ts cuts at 300)
    expect(longer.length - LESSON.length + 180).toBeLessThanOrEqual(300);
    const rough = roughText(LESSON);
    expect(rough).not.toBe(LESSON);
    expect(rough).toMatch(/^п/);
    expect(rough).not.toMatch(/\.$/);
    // the same letters, only two of them in a word changed places
    const letters = (t: string): string => [...t.toLowerCase()].filter((c) => /\p{L}/u.test(c)).sort().join('');
    expect(letters(rough)).toBe(letters(LESSON));
    // an address, a path and a name in Latin letters stay as they were
    expect(roughText('Открывай https://example.com/страница-заказа и src/модуль/проверка.ts')).toContain('https://example.com/страница');
    expect(roughText('Смотри файл src/модуль/проверка.ts целиком')).toContain('src/модуль/проверка.ts');
  });

  it('a decided lesson is shown without what its decision left behind', () => {
    const c = asBefore({ ...base, rules: [LESSON, 'другое правило'], misses: [`«${LESSON}» — Lelouch принял`, '«другой урок» — Lelouch отклонил'] });
    expect(c.rules).toEqual(['другое правило']);
    expect(c.misses).toEqual(['«другой урок» — Lelouch отклонил']);
  });

  it('counts a changed verdict beside the key’s own noise, and never across two models', () => {
    const row = (run_id: number, form: '' | 'order' | 'rough', verdict: 'accept' | 'reject', p: number, model = 'm', item_id = 1) => ({ run_id, item_id, key: 'eye' as KeyId, form, verdict, p, model });
    const read = readForms([row(1, '', 'accept', 0.8), row(1, 'rough', 'reject', 0.3), row(2, '', 'accept', 0.7), row(2, 'order', 'accept', 0.75), row(2, '', 'accept', 0.9, 'm', 2), row(2, 'order', 'reject', 0.1, 'other', 2)]);
    expect(read.forms.eye.rough).toMatchObject({ n: 1, flips: 1 });
    expect(read.forms.eye.rough.shift).toBeCloseTo(-0.5);
    expect(read.forms.eye.order).toMatchObject({ n: 1, flips: 0 });
    expect(read.again.eye).toMatchObject({ n: 1, flips: 0 });
    expect(read.again.eye.shift).toBeCloseTo(-0.1);
    expect(read.forms.llivel.longer).toEqual({ n: 0, flips: 0, shift: null });
  });

  it('a key sure of its «no» is not a key that says «yes»', () => {
    expect(parseKeyWord('{"verdict":"reject","p":0.95,"reason":"повтор"}')).toMatchObject({ verdict: 'reject', p: expect.closeTo(0.05) });
    expect(parseKeyWord('{"verdict":"accept","p":0.2}')).toMatchObject({ verdict: 'accept', p: 0.8 });
    expect(parseKeyWord('{"verdict":"reject","p":0.1}')).toMatchObject({ verdict: 'reject', p: 0.1 });
  });
});

describe('the check after an exam', () => {
  const seed = (): void => {
    const db = app.ctx.db;
    const agent = (db.prepare("SELECT id FROM agents WHERE slug = 'hunter'").get() as { id: number }).id;
    const now = app.clock.now().toISOString();
    for (const note of ['Писать короче', 'Ставить дату рядом с фактом']) db.prepare("INSERT INTO agent_feedback (agent_id, verdict, note, created_at) VALUES (?, 'bad', ?, ?)").run(agent, note, now);
    for (let i = 0; i < 8; i++) {
      const task = Number(db.prepare("INSERT INTO agent_tasks (agent_id, title, brief, status, result, created_at, updated_at) VALUES (?, ?, '', 'done', ?, ?, ?)").run(agent, `Задача ${i}`, `${i % 2 ? 'GOOD' : 'BAD'} отчёт о найденных заказах, строка за строкой, номер ${i}`, now, now).lastInsertRowid);
      db.prepare('INSERT INTO agent_feedback (agent_id, task_id, verdict, note, created_at) VALUES (?, ?, ?, ?, ?)').run(agent, task, i % 2 ? 'good' : 'bad', '', now);
      db.prepare("INSERT INTO agent_proposals (fingerprint, agent_id, title, brief, why, created_at, kind, status, task_id) VALUES (?, ?, 'урок', ?, 'почему', ?, 'lesson', ?, ?)").run(`l${i}`, agent, `Проверять страницу заказа номер ${i} перед отчётом владельцу`, now, i % 2 ? 'approved' : 'dismissed', task);
    }
  };

  /** Keys that let a lesson in unless it has slips of the pen (the word «владельцу» or «страницу» whole). */
  const ask =
    (seen: string[]): Ask =>
    async (key, messages) => {
      const text = messages.map((m) => m.content).join('\n');
      seen.push(text);
      if (text.includes('Сейчас экзамен')) return { text: `{"p": ${text.includes('GOOD') ? 0.9 : 0.1}}`, model: key };
      const lesson = /Предложенный урок агенту: «([^»]*)»/.exec(text)![1]!;
      const neat = lesson.includes('Проверять');
      return { text: `{"verdict": "${neat ? 'accept' : 'reject'}", "p": 0.9}`, model: key };
    };

  it('asks a frozen set of decided lessons twice each, form by form over three exams', async () => {
    app = createTestApp({ now: '2026-12-11T10:00:00', modules: ['agents', 'habitat'] });
    seed();
    const seen: string[] = [];
    const svc = new HabitatService(app.ctx, agentsService(app.ctx), ask(seen));
    expect(svc.screen.state(null).exam.forms).toBeNull();
    // eight marks are below the exam's own gate of answers, so the run counts as done with what it has
    const exam = await svc.exam.runExam();
    expect(exam?.status).toBe('done');
    const lessons = seen.filter((t) => t.includes('Предложенный урок агенту'));
    expect(lessons).toHaveLength(6 * 2 * 2);
    // the approved lesson does not stand among the agent's rules when it is asked about again
    for (const t of lessons) expect(t.match(/Проверять страницу заказа номер \d перед отчётом владельцу/g)?.length ?? 0).toBeLessThanOrEqual(1);

    app.clock.advanceDays(8);
    await svc.exam.runExam();
    app.clock.advanceDays(8);
    await svc.exam.runExam();
    const forms = svc.screen.state(null).exam.forms!;
    expect(forms.runs).toBe(3);
    for (const key of ['llivel', 'eye'] as const) {
      // every lesson has met every form; only the slips changed the word
      expect(forms.forms[key].order).toMatchObject({ n: 6, flips: 0 });
      expect(forms.forms[key].longer).toMatchObject({ n: 6, flips: 0 });
      expect(forms.forms[key].rough).toMatchObject({ n: 6, flips: 6 });
      expect(forms.forms[key].rough.shift).toBeCloseTo(-0.8);
      expect(forms.again[key]).toMatchObject({ n: 12, flips: 0 });
    }
    expect(app.ctx.db.prepare('SELECT COUNT(*) AS n FROM habitat_form_items').get()).toEqual({ n: 6 });
    expect(svc.screen.state(null).events.some((e) => e.text.startsWith('тот же урок в другом виде'))).toBe(true);
  });

  it('a silent key or a broken check leaves the exam as it was', async () => {
    app = createTestApp({ now: '2026-12-11T10:00:00', modules: ['agents', 'habitat'] });
    seed();
    const inner = ask([]);
    const svc = new HabitatService(app.ctx, agentsService(app.ctx), async (key, messages) => {
      if (messages.some((m) => String(m.content).includes('Предложенный урок агенту'))) throw new Error('engine is gone');
      return inner(key, messages);
    });
    expect((await svc.exam.runExam())?.status).toBe('done');
    expect(svc.exam.examRunning()).toBe(false);
    expect(svc.screen.state(null).exam.forms).toBeNull();
  });
});
