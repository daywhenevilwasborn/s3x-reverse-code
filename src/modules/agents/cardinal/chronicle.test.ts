import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { agentsService } from '../services';
import { chronicle } from './chronicle';

let app: TestApp | null = null;
afterEach(() => {
  app?.close();
  app = null;
});

describe('the chronicle of S3X://SYSTEM: the week told from the records, every line with its record (13.12)', () => {
  it('groups the habitat, the archive and the trust breaks by week, newest first, and skips the noise', () => {
    app = createTestApp({ now: '2026-12-13T07:30:00Z', modules: ['agents', 'habitat'] });
    const db = app.ctx.db;
    const market = agentsService(app.ctx).overview().find((x) => x.slug === 'market')!;
    const log = db.prepare('INSERT INTO habitat_log (at, kind, text, agent_id, ref) VALUES (?, ?, ?, NULL, ?)');
    log.run('2026-12-11T15:52:00Z', 'trial', 'урок, который ты принял, на пробе: «Бери цифры только со страницы»', 'rule:2');
    log.run('2026-12-12T00:10:00Z', 'exam', 'экзамен ключей: совпали с тобой на 88 %', 'exam:2');
    log.run('2026-12-12T00:11:00Z', 'keys', 'ключ llivel: 0.7', 'lesson:3'); // noise: not in the chronicle
    log.run('2026-12-12T00:01:00Z', 'exam', 'экзамен ключей начат: 24 прошлых решения', 'exam:2'); // a step, not an event
    log.run('2026-12-03T10:00:00Z', 'trial', 'правило на пробе: «Проверяй ссылки»', 'rule:1');
    db.prepare("INSERT INTO archive_items (layer, title, summary, url, fingerprint, created_at, updated_at) VALUES ('knowledge', 'Как включить CrUX API', 's', 'https://developers.google.com/x', 'f1', '2026-12-12T09:00:00Z', '2026-12-12T09:00:00Z')").run();
    db.prepare("INSERT INTO agent_trust_breaks (agent_id, kind, why, at) VALUES (?, 'task.create', 'владелец отклонил «Задача»', '2026-12-10T12:00:00Z')").run(market.id);
    const weeks = chronicle(db, app.clock.now());
    expect(weeks.map((w) => w.week)).toEqual(['2026-12-07', '2026-11-30']);
    const texts = weeks[0]!.lines.map((l) => `${l.text} · ${l.ref}`);
    expect(texts[0]).toContain('экзамен ключей'); // the exams first
    expect(texts.join('\n')).toContain('новое знание: Как включить CrUX API (developers.google.com) · archive_items#');
    expect(texts.join('\n')).toContain('потерял доверие: владелец отклонил «Задача» · agent_trust_breaks#');
    expect(texts.join('\n')).not.toContain('ключ llivel');
    expect(texts.join('\n')).not.toContain('экзамен ключей начат');
    expect(weeks[1]!.lines[0]!.ref).toMatch(/^habitat_log#\d+$/);
  });
});
