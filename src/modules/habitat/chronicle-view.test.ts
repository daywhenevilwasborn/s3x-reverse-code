import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { agentsService } from '@modules/agents/services';
import { chronicleRecord, chronicleView, headlineOf } from './chronicle-view';

let app: TestApp | null = null;
afterEach(() => {
  app?.close();
  app = null;
});

describe('the chronicle in the habitat: chapters by week and the record behind a line (13.12)', () => {
  it('a week is headed by its own summary, else its exam, else the count of what happened', () => {
    expect(headlineOf([{ kind: 'rule', text: 'правило на пробе' }, { kind: 'week', text: 'за неделю: 2 правила на пробе, 1 знание', ref: 'habitat_log#9' }])).toEqual({ text: '2 правила на пробе, 1 знание', ref: 'habitat_log#9' });
    expect(headlineOf([{ kind: 'rule', text: 'a' }, { kind: 'exam', text: 'экзамен ключей: пара угадала 88 % из 17' }]).text).toBe('экзамен ключей: пара угадала 88 % из 17');
    expect(headlineOf([{ kind: 'knowledge', text: 'a' }, { kind: 'knowledge', text: 'b' }, { kind: 'rule', text: 'c' }])).toEqual({ text: '2 знания, 1 правило', ref: null });
  });

  it('builds the chapters with the memory of the agents’ exam and the biggest deficit', () => {
    app = createTestApp({ now: '2026-12-13T07:30:00Z', modules: ['agents', 'habitat'] });
    const db = app.ctx.db;
    const writer = agentsService(app.ctx).overview().find((x) => x.slug === 'letters')!;
    db.prepare("INSERT INTO habitat_log (at, kind, text, agent_id, ref) VALUES ('2026-12-11T15:00:00Z', 'trial', 'правило на пробе: «Бери цифры со страницы»', NULL, 'rule:1')").run();
    db.prepare("INSERT INTO habitat_agent_exam_runs (agent_id, started_at, finished_at, status, summary) VALUES (?, '2026-12-12T01:00:00Z', '2026-12-12T01:30:00Z', 'done', ?)").run(
      writer.id,
      JSON.stringify({ writer: 'Автор писем', models: ['m'], items: 6, memory: { n: 6, p: 0.7, pass: 0.8, checks: 0.5, declined: 0 }, bare: { n: 6, p: 0.55, pass: 0.5, checks: 1.2, declined: 0 } }),
    );
    db.prepare("INSERT INTO system_drives (day, drive, deficit, value) VALUES ('2026-12-13', 'outcome', 1, '0 %'), ('2026-12-13', 'coherence', 0.67, '2'), ('2026-12-13', 'energy', 1, 'x')").run();
    const v = chronicleView(db, app.clock.now());
    expect(v.chapters).toHaveLength(1);
    const ch = v.chapters[0]!;
    expect(ch.week).toBe('2026-12-07');
    expect(ch.memory).toBe(15);
    expect(ch.deficit).toEqual({ title: 'отдача мира', value: 1 });
    expect(ch.headline).toContain('экзамен агентов');
    expect(ch.headlineRef).toMatch(/^habitat_agent_exam_runs#\d+$/);
    expect(ch.events.map((e) => e.kind)).toEqual(['exam', 'rule']);
  });

  it('reads the record behind a line, and refuses tables it does not show', () => {
    app = createTestApp({ now: '2026-12-13T07:30:00Z', modules: ['agents', 'habitat'] });
    const db = app.ctx.db;
    const id = Number(
      db.prepare("INSERT INTO archive_items (layer, title, summary, benefit, url, fingerprint, created_at, updated_at) VALUES ('knowledge', 'Как включить CrUX API', 'Включить API в консоли', 'починит crux', 'https://developers.google.com/x', 'f', '2026-12-12T09:00:00Z', '2026-12-12T09:00:00Z')").run()
        .lastInsertRowid,
    );
    const r = chronicleRecord(db, `archive_items#${id}`);
    expect(r).toMatchObject({ title: 'Как включить CrUX API', url: 'https://developers.google.com/x' });
    expect(r.lines.find((l) => l.label === 'суть')?.text).toBe('Включить API в консоли');
    expect(() => chronicleRecord(db, 'settings#1')).toThrow(/не найдена/);
    expect(() => chronicleRecord(db, 'archive_items#99999')).toThrow(/не хранится/);
  });
});
