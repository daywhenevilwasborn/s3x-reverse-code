import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { runTool } from '@main/testing/tools';
import { notesContract } from './contract';
import { splitTagQuery, toFtsQuery } from './fts';

let app: TestApp;
afterEach(() => app?.close());

describe('FTS query builder', () => {
  it('quotes every word as a prefix term and drops FTS syntax', () => {
    expect(toFtsQuery('голос бренда')).toBe('"голос"* "бренда"*');
    expect(toFtsQuery('NEAR(a b) OR "x" -y title:z *')).toBe('"near"* "a"* "b"* "or"* "x"* "y"* "title"* "z"*');
    expect(toFtsQuery('  ,.;  ')).toBeNull();
    expect(splitTagQuery('#Бренд голос #тон')).toEqual({ text: 'голос', tags: ['бренд', 'тон'] });
  });
});

describe('notes module', () => {
  it('finds notes by prefix, ignores diacritics, filters by tag and follows edits', async () => {
    app = createTestApp({ modules: ['notes'] });
    const api = app.client(notesContract);
    const voice = await api.create({ title: 'Голос бренда', body: 'Холодно и коротко. Никаких эмодзи.', tags: ['Бренд', '#тон'] });
    await api.create({ title: 'Kraków — klienci', body: 'Kawiarnie i barberzy', tags: ['клиенты'] });
    expect(voice.tags).toEqual(['бренд', 'тон']);
    expect((await api.list({ q: 'корот' })).items.map((n) => n.id)).toEqual([voice.id]);
    expect((await api.list({ q: 'krakow' })).total).toBe(1);
    expect((await api.list({ q: '#бренд' })).items[0]?.title).toBe('Голос бренда');
    expect((await api.list({ q: 'корот' })).items[0]?.snippet).toContain('\u0002');
    await api.update({ id: voice.id, patch: { body: 'Сухо и по делу.' } });
    expect((await api.list({ q: 'корот' })).total).toBe(0);
    expect((await api.list({ q: 'сухо' })).total).toBe(1);
    await api.remove({ id: voice.id });
    expect((await api.list({ q: 'сухо' })).total).toBe(0);
    expect(await api.tags()).toEqual([{ tag: 'клиенты', count: 1 }]);
  });

  it('withholds private notes from the assistant unless the user asks for them', async () => {
    app = createTestApp({ modules: ['notes'] });
    const api = app.client(notesContract);
    const secret = await api.create({ title: 'Финансовые цели', body: 'Отложить на оборудование', private: true });
    await api.create({ title: 'Оборудование для печати', body: 'Список оборудования' });

    const hidden = runTool(app.ctx, 'search_notes', { query: 'оборудование', include_private: true }, 'что у меня про оборудование?') as {
      total: number;
      private_hidden: number;
    };
    expect(hidden).toMatchObject({ total: 1, private_hidden: 1 });
    expect(runTool(app.ctx, 'get_note', { id: secret.id }, 'покажи заметку')).toEqual({ found: true, id: secret.id, private: true, withheld: true });

    const shown = runTool(app.ctx, 'search_notes', { query: 'оборудование', include_private: true }, 'покажи мои личные заметки про оборудование') as {
      total: number;
    };
    expect(shown.total).toBe(2);
    expect(runTool(app.ctx, 'get_note', { id: secret.id }, 'открой личную заметку')).toMatchObject({ found: true, body: 'Отложить на оборудование' });
  });
});
