import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { agentsService } from '../services';
import { questDeficits, snapshotDrives, systemDrives } from './drives';
import { questRecipe } from './system-learning';

let app: TestApp | null = null;
afterEach(() => {
  app?.close();
  app = null;
});

const seed = (a: TestApp): void => {
  const db = a.ctx.db;
  const lead = db.prepare("INSERT INTO leads (name, channel, contact, language, status, notes, search_text, created_at, updated_at) VALUES (?, 'email', ?, 'en', 'sent', '', '', ?, ?)");
  const letter = db.prepare("INSERT INTO agent_outbox (region, mailbox, lead_id, to_addr, subject, body, status, issues, created_at, sent_at) VALUES ('us', 'us', ?, ?, 's', 'b', ?, ?, '2026-12-01T10:00:00Z', ?)");
  // 40 sent with no answer, 10 taken off by the reviewer: 80 % let go, outcome 0 of 40
  for (let i = 0; i < 50; i += 1) {
    const id = Number(lead.run(`L${i}`, `l${i}@x.example`, '2026-12-01T10:00:00Z', '2026-12-01T10:00:00Z').lastInsertRowid);
    letter.run(id, `l${i}@x.example`, i < 40 ? 'sent' : 'skipped', i < 40 ? '' : 'ЛОЖЬ: сайт не открывается', i < 40 ? '2026-12-02T15:00:00Z' : null);
  }
  a.ctx.health.fail('crux', 'трафик сайтов лидов (Google CrUX)', { error: 'Google не пускает ключ (403)' });
};

describe('the state of S3X://SYSTEM as deficits (13.12)', () => {
  it('reads every drive from the records and names the biggest deficits, energy left out', () => {
    app = createTestApp({ now: '2026-12-13T07:30:00Z', modules: ['agents', 'leads'] });
    seed(app);
    const drives = new Map(systemDrives(app.ctx.db, app.clock.now()).map((d) => [d.id, d]));
    expect(drives.get('competence')).toMatchObject({ value: '80\u202f% (40 из 50)', deficit: 0 });
    expect(drives.get('outcome')).toMatchObject({ value: '0\u202f% (0 из 40)', deficit: 1 });
    expect(drives.get('curiosity')!.deficit).toBe(1);
    expect(drives.get('coherence')!.note).toContain('сломанных задач 1');
    const aims = questDeficits([...drives.values()]);
    expect(aims.map((d) => d.id)).toEqual(['outcome', 'curiosity', 'coherence']);
    expect(aims.some((d) => d.id === 'energy')).toBe(false);
  });

  it('keeps one snapshot a day and shows the week before', () => {
    app = createTestApp({ now: '2026-12-06T07:30:00Z', modules: ['agents', 'leads'] });
    seed(app);
    snapshotDrives(app.ctx.db, app.clock.now(), systemDrives(app.ctx.db, app.clock.now()));
    snapshotDrives(app.ctx.db, app.clock.now(), systemDrives(app.ctx.db, app.clock.now()));
    expect((app.ctx.db.prepare('SELECT COUNT(*) AS n FROM system_drives').get() as { n: number }).n).toBe(5); // no habitat here: no calibration
    app.clock.advanceDays(7);
    expect(systemDrives(app.ctx.db, app.clock.now()).find((d) => d.id === 'outcome')!.before).toBe(1);
  });

  it('the quests of the headquarters are told the deficits and asked to aim at them', async () => {
    app = createTestApp({ now: '2026-12-13T07:30:00Z', modules: ['agents', 'leads'] });
    seed(app);
    const recipe = questRecipe(app.ctx, agentsService(app.ctx), new Set(), () => undefined);
    expect(recipe.ask).toContain('САМЫЕ БОЛЬШИЕ ДЕФИЦИТЫ');
    expect(recipe.evidence).toContain('СОСТОЯНИЕ СИСТЕМЫ');
    expect(recipe.evidence).toContain('отдача мира — выяснить, почему не отвечают');
  });

  it('the headquarters sees what each agent already holds, so a lesson does not repeat it (23.12)', () => {
    app = createTestApp({ now: '2026-12-13T07:30:00Z', modules: ['agents', 'leads', 'habitat'] });
    seed(app);
    const svc = agentsService(app.ctx);
    const writer = svc.overview().find((a) => a.slug === 'letters')!;
    app.ctx.db.prepare("INSERT INTO agent_feedback (agent_id, verdict, note, created_at) VALUES (?, 'bad', 'Сцена письма — про то, что бизнес реально продаёт', '2026-12-10T00:00:00Z')").run(writer.id);
    app.ctx.db.prepare("INSERT INTO habitat_rules (agent_id, text, why, status, source, trial_from, created_at, updated_at) VALUES (?, 'Бери цифры только дословно со страницы', '', 'trial', 'keys', '2026-12-10T00:00:00Z', '2026-12-10T00:00:00Z', '2026-12-10T00:00:00Z')").run(writer.id);
    const recipe = questRecipe(app.ctx, svc, new Set(), () => undefined);
    const line = recipe.evidence.split('\n').findIndex((l) => l.startsWith('- letters — '));
    const holds = recipe.evidence.split('\n')[line + 1] ?? '';
    expect(holds).toContain('уже действует:');
    expect(holds).toContain('«Сцена письма — про то, что бизнес реально продаёт»');
    expect(holds).toContain('«Бери цифры только дословно со страницы»');
    expect(recipe.ask).toContain('Урок не повторяет то, что у агента «уже действует»');
  });
});

describe('the agent’s «сейчас» (13.12)', () => {
  it('tells the writer its numbers, what the checks caught and the rules it broke again', () => {
    app = createTestApp({ now: '2026-12-13T07:30:00Z', modules: ['agents', 'leads', 'habitat'] });
    const db = app.ctx.db;
    const svc = agentsService(app.ctx);
    const writer = svc.overview().find((a) => a.slug === 'letters')!;
    const task = svc.createTask(writer.id, 'Письма США · партия 1', '');
    db.prepare("UPDATE agent_tasks SET status = 'done', result = 'Письма: 2 черновика', engine_slot = 1, updated_at = '2026-12-12T10:00:00Z' WHERE id = ?").run(task.id);
    const lead = db.prepare("INSERT INTO leads (name, channel, contact, language, status, notes, search_text, created_at, updated_at) VALUES (?, 'email', ?, 'en', 'sent', '', '', ?, ?)");
    const letter = db.prepare("INSERT INTO agent_outbox (region, mailbox, lead_id, task_id, to_addr, subject, body, status, issues, created_at) VALUES ('us', 'us', ?, ?, ?, 's', 'b', ?, ?, '2026-12-12T10:00:00Z')");
    letter.run(Number(lead.run('A', 'a@x.example', '2026-12-12T10:00:00Z', '2026-12-12T10:00:00Z').lastInsertRowid), task.id, 'a@x.example', 'skipped', 'ЛОЖЬ: сайт не открывается (#12)');
    letter.run(Number(lead.run('B', 'b@x.example', '2026-12-12T10:00:00Z', '2026-12-12T10:00:00Z').lastInsertRowid), task.id, 'b@x.example', 'ready', '');
    db.prepare("INSERT INTO habitat_rules (agent_id, text, why, status, source, trial_from, created_at, updated_at, repeats) VALUES (?, 'Проверяй, что сайт открывается, прежде чем писать про него', '', 'trial', 'keys', '2026-12-10T00:00:00Z', '2026-12-10T00:00:00Z', '2026-12-10T00:00:00Z', 1)").run(writer.id);
    const brief = svc.brief(writer.id);
    expect(brief).toContain('Сейчас (собрано системой из журнала');
    expect(brief).toContain('задач за 30 дней 1: с толком 1');
    expect(brief).toContain('твои письма за 30 дней: пропущено к отправке 1, снято 1; проверки ловили: «ложь» ×1');
    expect(brief).toContain('ошибка повторилась при правиле: «Проверяй, что сайт открывается');
  });

  it('says nothing for an agent with no record', () => {
    app = createTestApp({ now: '2026-12-13T07:30:00Z', modules: ['agents'] });
    const svc = agentsService(app.ctx);
    expect(svc.brief(svc.overview()[0]!.id)).not.toContain('Сейчас (собрано системой');
  });
});
