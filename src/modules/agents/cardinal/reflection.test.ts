import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { agentsContract } from '../contract';
import { agentsService } from '../services';
import { dayReflection, reflectionText } from './reflection';

let app: TestApp;
afterEach(() => app?.close());

const NOW = '2026-12-12T07:30:00Z';

describe('the day told in Llivel’s voice (11.12, plan 04 §3.8)', () => {
  it('says what it noticed, where the balance is off, what it did and what it proposes — every line from a record', async () => {
    app = createTestApp({ now: NOW, modules: ['agents', 'leads', 'finder'] });
    const db = app.ctx.db;
    const svc = agentsService(app.ctx);
    const writer = (await app.client(agentsContract).overview()).find((a) => a.slug === 'letters')!;
    // a mailbox saved on another computer: on and checked, its password reads back empty here
    db.prepare("INSERT INTO agent_mailboxes (id, region, preset, host, port, secure, per_day, enabled, verified_at) VALUES ('us.2', 'us', 'proton', '127.0.0.1', 1025, 0, 5, 1, ?)").run(NOW);
    const lead = db.prepare(
      "INSERT INTO leads (name, channel, contact, city, language, status, screen_state, screen_detail, notes, email_state, search_text, created_at, updated_at) VALUES (?, 'email', ?, 'Austin, TX', 'en', ?, ?, ?, ?, 'ok', '', ?, ?)",
    );
    // each letter has its own lead (one letter per lead), already written to: not part of the stock
    const letter = db.prepare("INSERT INTO agent_outbox (region, mailbox, lead_id, to_addr, subject, body, status, issues, created_at, sent_at) VALUES ('us', 'us.2', ?, ?, 's', 'b', ?, '', ?, ?)");
    for (const [i, [status, sentAt]] of ([['ready', null], ['ready', null], ['held', null], ['sent', '2026-12-11T18:00:00Z']] as const).entries()) {
      const to = `l${i}@letter.example`;
      const id = Number(lead.run(`Letter ${i}`, to, 'sent', '', '{}', '', NOW, NOW).lastInsertRowid);
      letter.run(id, to, status, NOW, sentAt);
    }
    lead.run('Gym One', 'one@gym.example', 'queued', 'strong', '{}', '', NOW, NOW);
    for (let i = 0; i < 60; i += 1) lead.run(`Shop ${i}`, `s${i}@shop.example`, 'new', 'weak', '{"builder":"Squarespace"}', '', NOW, NOW);
    lead.run('Gym Two', 'two@gym.example', 'new', 'strong', '{}', '[автор писем 11.12, задача #5] письма нет: сайт не живой', NOW, NOW);
    lead.run('Gym Three', 'three@gym.example', 'new', 'strong', '{}', '[автор писем 12.12, задача #6] письма нет: страница филиала', NOW, NOW);
    db.prepare("INSERT INTO finder_auto (cell, at) VALUES ('Chicago, IL|gift', '2026-12-08T19:06:51Z')").run();
    db.prepare("INSERT OR REPLACE INTO agent_engines (slot, name, base_url, model, priority, enabled, req_cap) VALUES (6, 'Claude · Глаз (Pro)', 'claude-cli', 'sonnet', 30, 1, 120)").run();
    db.prepare("INSERT INTO agent_engine_days (day, slot, req, tokens) VALUES ('2026-12-11', 6, 83, 500000)").run();
    // the habitat's keys answered on the same Claude (a minimal stand-in for its table)
    db.prepare('CREATE TABLE habitat_exam_answers (at TEXT NOT NULL, model TEXT NOT NULL)').run();
    for (let i = 0; i < 48; i += 1) db.prepare("INSERT INTO habitat_exam_answers (at, model) VALUES ('2026-12-11T04:11:00Z', 'sonnet')").run();
    app.ctx.health.fail('leads.crux', 'трафик сайтов лидов (Google CrUX)', { error: 'Google не пускает ключ (403)', hint: 'включи «Chrome UX Report API» для ключа PageSpeed' });
    svc.ownerDesk.decide('routine', 'skip', null, null, 'не ставлю, прошлый результат ещё ждёт тебя: Сценарист (#1006)');
    const reply = svc.createTask(writer.id, 'Ответ лиду #77: Cafe One', '');

    const text = reflectionText(dayReflection(app.ctx, svc, new Date(NOW)), NOW);
    expect(text).toContain('**Сводка Лливель · 12.12**');
    expect(text).toContain(`ответили лиды: #77: Cafe One (черновик ответа — задача #${reply.id})`);
    expect(text).toContain('за сутки ушло 1 письмо');
    expect(text).toContain('на проверке 1 письмо');
    expect(text).toContain('Claude · Глаз (Pro) 11.12: 83 из 120 запросов; ключи «Среды» 48 (экзамен 48)');
    expect(text).toContain('2 письма готовы к отправке из ящика us.2, но с этого компьютера не уйдут');
    expect(text).toContain('для первых писем США в очереди 1 лид при пороге 20; поиск новых мест последний раз 08.12 (Chicago, IL, gift)');
    expect(text).toContain('трафик сайтов лидов (Google CrUX): Google не пускает ключ (403)');
    expect(text).toContain('убрала из очереди 2 лида, которым автор писем сам отказал');
    expect(text).toContain('не ставлю, прошлый результат ещё ждёт тебя: Сценарист (#1006)');
    expect(text).toContain('60 лидов США на конструкторах');
    expect(text).toContain('на главном компьютере свести базу');
    expect(text).toContain('включи «Chrome UX Report API» для ключа PageSpeed');
    // the order of the parts
    const at = (s: string) => text.indexOf(s);
    expect(at('Что я заметила:') < at('Где перекос:') && at('Где перекос:') < at('Что сделала сама:') && at('Что сделала сама:') < at('Что предлагаю:')).toBe(true);
  });

  it('a quiet day says so instead of inventing something', () => {
    app = createTestApp({ now: NOW, modules: ['agents'] });
    const text = reflectionText(dayReflection(app.ctx, agentsService(app.ctx), new Date(NOW)), NOW);
    expect(text).toContain('Ничего заметного: всё идёт своим ходом.');
  });

  it('says when the quests of S3X://SYSTEM wait for the owner longer than a week', () => {
    app = createTestApp({ now: NOW, modules: ['agents'] });
    const db = app.ctx.db;
    const agent = (db.prepare('SELECT id FROM agents LIMIT 1').get() as { id: number }).id;
    let n = 0;
    const quest = (who: string, at: string) => {
      const id = Number(db.prepare("INSERT INTO agent_proposals (fingerprint, agent_id, title, brief, why, status, created_at) VALUES (?, ?, 'q', '', '', 'proposed', ?)").run(`fp-${n++}`, agent, at).lastInsertRowid);
      db.prepare('INSERT INTO archive_quests (proposal_id, who, created_at) VALUES (?, ?, ?)').run(id, who, at);
    };
    quest('terminal', '2026-12-01T10:00:00Z');
    quest('office', '2026-12-03T10:00:00Z');
    quest('terminal', '2026-12-11T10:00:00Z'); // not a week yet
    quest('lesson', '2026-12-01T10:00:00Z'); // a lesson is the keys' and the guard's, not a quest
    const r = dayReflection(app.ctx, agentsService(app.ctx), new Date(NOW));
    expect(r.skew.find((l) => l.startsWith('квестов S3X://SYSTEM'))).toBe(
      'квестов S3X://SYSTEM ждут твоего «да» дольше недели: 2 (старший с 01.12) — пока квест не решён и не сделан, штаб не сдаёт свой экзамен (карта → «Самопроверка»)',
    );
  });
});

describe('the summary sees what stands still (13.12)', () => {
  it('letters ready for days, sent letters with no answer, an empty scout and a silent archive', async () => {
    app = createTestApp({ now: '2026-12-13T07:30:00Z', modules: ['agents', 'leads'] });
    const db = app.ctx.db;
    const svc = agentsService(app.ctx);
    const lead = db.prepare("INSERT INTO leads (name, channel, contact, language, status, notes, search_text, created_at, updated_at) VALUES (?, 'email', ?, 'en', 'sent', '', '', ?, ?)");
    const letter = db.prepare("INSERT INTO agent_outbox (region, mailbox, lead_id, to_addr, subject, body, status, issues, created_at, sent_at) VALUES ('us', 'us', ?, ?, 'x.com on a phone', 'b', ?, '', '2026-11-20T10:00:00Z', ?)");
    for (let i = 0; i < 32; i += 1) {
      const id = Number(lead.run(`Shop ${i}`, `s${i}@x.example`, '2026-11-20T10:00:00Z', '2026-11-20T10:00:00Z').lastInsertRowid);
      letter.run(id, `s${i}@x.example`, i < 30 ? 'sent' : 'ready', i < 30 ? '2026-12-01T14:46:40Z' : null);
    }
    const scout = svc.overview().find((a) => a.slug === 'sys-scout')!;
    const t = svc.createTask(scout.id, 'Разведка для S3X://SYSTEM (ежедневно)', '');
    db.prepare("UPDATE agent_tasks SET status = 'done', result = 'Находок нет: по теме «доставляемость» в ДАННЫХ ничего.', updated_at = '2026-12-13T05:02:53Z' WHERE id = ?").run(t.id);
    db.prepare("INSERT INTO archive_items (layer, title, summary, benefit, url, sources, source_date, topic, found_by, fingerprint, created_at, updated_at, expires_at) VALUES ('knowledge', 'x', '', '', 'https://a.example', '[]', '', 't', 'scout', 'fp', '2026-12-10T01:00:00Z', '2026-12-10T01:00:00Z', NULL)").run();
    // the mailbox can send from here (its password reads): the letters wait for its hours, not for another computer
    vi.spyOn(svc.officeDay, 'mailboxReady').mockReturnValue(true);
    const text = reflectionText(dayReflection(app.ctx, svc, new Date('2026-12-13T07:30:00Z')), '2026-12-13T07:30:00Z');
    expect(text).toContain('2 письма готовы, а последнее ушло 01.12 (11 дней назад)');
    expect(text).toContain('из 30 отправленных писем ни одного ответа');
    expect(text).toContain(`разведчик системы вернулся без находок (задача #${t.id})`);
    expect(text).toContain('архив S3X://SYSTEM молчит: последняя находка 10.12 (3 дня)');
  });

  it('says once when an agent climbs or falls on the trust ladder (22.12)', () => {
    app = createTestApp({ now: NOW, modules: ['agents'] });
    const db = app.ctx.db;
    const svc = agentsService(app.ctx);
    const market = svc.overview().find((a) => a.slug === 'market')!;
    const task = (status: string, result: string) =>
      db.prepare("INSERT INTO agent_tasks (agent_id, title, brief, status, result, engine_slot, created_at, updated_at) VALUES (?, 'дело', '', ?, ?, 1, ?, ?)").run(market.id, status, result, app.clock.now().toISOString(), app.clock.now().toISOString());
    const said = () => {
      const r = dayReflection(app.ctx, svc, app.clock.now());
      return [...r.noticed, ...r.skew].filter((l) => l.includes('лестниц'));
    };
    task('done', 'итог\n\n**Что сделал код:**\n- в архив: 1');
    expect(said()).toEqual([]);
    app.clock.advanceMinutes(5);
    for (let i = 0; i < 10; i += 1) task('done', 'итог\n\n**Что сделал код:**\n- в архив: 1');
    expect(said()).toEqual([`${market.name} поднялся по лестнице доверия: «черновики сам» — 11 дел подряд дошли до дела`]);
    expect(said()).toEqual([]);
    app.clock.advanceMinutes(5);
    task('failed', 'ошибка');
    expect(said()[0]).toMatch(new RegExp(`^${market.name} опустился по лестнице доверия до «под присмотром»: задача #\\d+ сорвалась$`));
  });
});
