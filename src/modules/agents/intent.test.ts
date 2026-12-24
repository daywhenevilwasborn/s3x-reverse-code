import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { agentsService } from './services';
import { closingLine, intentBlock, intentOf } from './intent';

let app: TestApp | null = null;
afterEach(() => {
  app?.close();
  app = null;
});

describe('the commander\'s intent of a task', () => {
  it('reads why, the sign of done and the line not to cross from the task\'s own lines', () => {
    expect(intentOf('Собрать 20 лидов\nЗачем: запас писем США кончается\nГотово, если: 20 новых с почтой\n- Граница: не писать никому')).toEqual({
      why: 'запас писем США кончается',
      success: '20 новых с почтой',
      limit: 'не писать никому',
    });
    expect(intentOf('Успех — отчёт на одну страницу')).toEqual({ why: '', success: 'отчёт на одну страницу', limit: '' });
    expect(intentOf('Просто сделай отчёт. Время: 10:00')).toBeNull();
  });

  it('leads the card with it and asks for the sign at the end; off, the card is as before', () => {
    app = createTestApp({ now: '2026-12-15T10:00:00Z', modules: ['agents'] });
    const svc = agentsService(app.ctx);
    const hunter = svc.overview()[0]!;
    const task = svc.createTask(hunter.id, 'Найти лидов', 'Флорида, барберы\nЗачем: запас писем кончается\nГотово, если: 10 новых с почтой');
    const card = svc.brief(hunter.id, task.id);
    expect(card.indexOf('Замысел задачи')).toBeGreaterThan(-1);
    expect(card.indexOf('Замысел задачи')).toBeLessThan(card.indexOf('Задача: Найти лидов'));
    expect(card).toContain('признак «10 новых с почтой» — выполнен или нет');
    const bare = svc.createTask(hunter.id, 'Без замысла', 'просто сделай');
    expect(svc.brief(hunter.id, bare.id)).toContain('Замысел не указан');
    app.ctx.settings.update('reverse', { mechanics: { ...app.ctx.settings.get().reverse.mechanics, intent: false } });
    expect(svc.brief(hunter.id, task.id)).not.toContain('Замысел');
    expect(closingLine(null)).toBe('В конце: что сделано, что осталось, что ждёт решения человека.');
    expect(intentBlock({ why: '', success: '', limit: 'не трогать базу' })).toContain('граница (не трогать): не трогать базу');
  });
});
