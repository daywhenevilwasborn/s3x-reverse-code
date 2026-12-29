import { afterEach, describe, expect, it } from 'vitest';
import type { ChatMessage } from '@main/system/provider';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { agentsService } from '@modules/agents/services';
import { agentExamsOf } from '@modules/agents/cardinal/quality';
import { AgentExam, type Grade, type Write } from './agent-exam';

let app: TestApp | null = null;
afterEach(() => {
  app?.close();
  app = null;
});

const PROBLEMS = ['no_booking', 'no_https', 'no_mobile', 'no_booking', 'no_https', 'no_mobile'];

const seed = (a: TestApp): void => {
  const db = a.ctx.db;
  const lead = db.prepare(
    "INSERT INTO leads (name, channel, url, contact, niche, city, language, status, notes, screen_detail, search_text, created_at, updated_at) VALUES (?, 'email', ?, ?, 'barber', 'Austin, TX', 'en', 'sent', ?, ?, '', '2026-12-01T10:00:00Z', '2026-12-01T10:00:00Z')",
  );
  const letter = db.prepare(
    "INSERT INTO agent_outbox (region, mailbox, lead_id, to_addr, subject, body, status, issues, error, created_at) VALUES ('us', 'us', ?, ?, 'booking on x', 'Body', ?, '', ?, '2026-12-02T10:00:00Z')",
  );
  PROBLEMS.forEach((p, i) => {
    const notes = `site-check [2026-12-01]: ${p}\nfinding: could not find a way to book or order online on your website.\nписьмо отправлено 2026-12-02`;
    const id = Number(lead.run(`Shop ${i}`, `https://shop${i}.example`, `s${i}@shop${i}.example`, notes, JSON.stringify({ problems: [p], builder: null, year: 2020, reachable: true })).lastInsertRowid);
    letter.run(id, `s${i}@shop${i}.example`, 'sent', '');
  });
};

const draft = (text: string): string => `## Лид #1: Shop\n**Канал:** email\n**Причина (из проверки):** нет записи\n**Тема:** booking on shop\n**Текст:**\n${text}`;

describe('the agents’ exam: the same leads with the system’s memory and without (13.12)', () => {
  it('the bare card keeps the role and leaves out everything learned', () => {
    app = createTestApp({ now: '2026-12-13T07:30:00Z', modules: ['agents', 'leads', 'habitat'] });
    const svc = agentsService(app.ctx);
    const writer = svc.overview().find((x) => x.slug === 'letters')!;
    app.ctx.db.prepare("INSERT INTO agent_feedback (agent_id, verdict, note, created_at) VALUES (?, 'bad', 'Не пиши «no booking», если запись есть на /contact', '2026-12-10T10:00:00Z')").run(writer.id);
    expect(svc.brief(writer.id)).toContain('Не пиши «no booking»');
    const bare = svc.brief(writer.id, undefined, undefined, { bare: true });
    expect(bare).toContain(`Роль: ${writer.role}`);
    expect(bare).not.toContain('Не пиши «no booking»');
    expect(bare).not.toContain('Ошибки, которые тебе уже указывали');
  });

  it('freezes a set, writes each lead twice, grades blind, and keeps nothing in the outbox', async () => {
    app = createTestApp({ now: '2026-12-13T02:30:00Z', modules: ['agents', 'leads', 'habitat'] });
    seed(app);
    const svc = agentsService(app.ctx);
    const writer = svc.overview().find((x) => x.slug === 'letters')!;
    app.ctx.db.prepare("INSERT INTO agent_feedback (agent_id, verdict, note, created_at) VALUES (?, 'bad', 'Первое предложение — факт про их сайт с доменом', '2026-12-20T10:00:00Z')").run(writer.id);
    const outboxBefore = (app.ctx.db.prepare('SELECT COUNT(*) AS n FROM agent_outbox').get() as { n: number }).n;
    const seen: ChatMessage[][] = [];
    // the writer with memory writes the better letter; the bare one writes a generic opener
    const write: Write = async (messages) => {
      const learned = messages[0]!.content.includes('Первое предложение — факт про их сайт');
      return { text: draft(learned ? 'Someone looks for a cut tonight and gives up.\n\nWant me to fix it?' : 'Someone looks.\n\nHope you are well! I am a web designer.'), model: 'test-model' };
    };
    const grade: Grade = async (_key, messages) => {
      seen.push(messages);
      const good = messages[1]!.content.includes('Want me to fix it?');
      return { text: JSON.stringify({ p: good ? 0.8 : 0.3, reason: 'x' }), model: 'k' };
    };
    const exam = new AgentExam(app.ctx, svc, write, grade);
    expect(exam.due()).toBe(true);
    const summary = await exam.run();
    expect(summary).not.toBeNull();
    expect(summary!.items).toBe(6);
    expect(summary!.memory).toMatchObject({ n: 6, p: 0.8, pass: 1, declined: 0 });
    expect(summary!.bare).toMatchObject({ n: 6, p: 0.3, pass: 0, declined: 0 });
    // the keys never learn how a draft was written, and the lead's later lines (the letter went out) stay hidden
    for (const m of seen) expect(m.map((x) => x.content).join('\n')).not.toMatch(/памят|голый|bare|memory/i);
    const items = app.ctx.db.prepare('SELECT evidence FROM habitat_agent_exam_items').all() as { evidence: string }[];
    expect(items.every((i) => !i.evidence.includes('письмо отправлено'))).toBe(true);
    expect((app.ctx.db.prepare('SELECT COUNT(*) AS n FROM agent_outbox').get() as { n: number }).n).toBe(outboxBefore);
    expect((app.ctx.db.prepare('SELECT COUNT(*) AS n FROM habitat_agent_exam_answers').get() as { n: number }).n).toBe(12);
    // weekly: not due again the same week; the Quality screen reads the run
    expect(exam.due()).toBe(false);
    app.clock.advanceDays(7);
    expect(exam.due()).toBe(true);
    const shown = agentExamsOf(app.ctx.db);
    expect(shown).toHaveLength(1);
    expect(shown[0]!.memory.p! - shown[0]!.bare.p!).toBeCloseTo(0.5);
  });

  it('a writer that declines a lead is counted apart, not as a zero', async () => {
    app = createTestApp({ now: '2026-12-13T02:30:00Z', modules: ['agents', 'leads', 'habitat'] });
    seed(app);
    const svc = agentsService(app.ctx);
    let n = 0;
    const write: Write = async () => {
      n += 1;
      return { text: n % 2 ? draft("I couldn't find a way to book online on shop.example.") : '## Лид #1: Shop\nПропущен: сайт не живой', model: 'm' };
    };
    const grade: Grade = async () => ({ text: '{"p":0.6,"reason":"x"}', model: 'k' });
    const summary = await new AgentExam(app.ctx, svc, write, grade).run();
    expect(summary!.memory.declined + summary!.bare.declined).toBe(6);
    expect(summary!.memory.n + summary!.bare.n).toBe(6);
  });

  it('asks what the work asks: the ready fact and subject, the footer, and two leads with no e-mail as traps (set 3)', async () => {
    app = createTestApp({ now: '2026-12-23T02:30:00Z', modules: ['agents', 'leads', 'habitat'] });
    seed(app);
    seed(app);
    seed(app);
    seed(app); // enough letters for sixteen questions and two traps
    const db = app.ctx.db;
    // the items of the old set stay in their table and are not asked again
    const writer = agentsService(app.ctx).overview().find((x) => x.slug === 'letters')!;
    db.prepare("INSERT INTO habitat_agent_exam_items (agent_id, outbox_id, lead_id, verdict, problem, evidence, created_at) VALUES (?, 999, 1, 'sent', 'no_booking', 'old', '2026-12-13T02:30:00Z')").run(writer.id);
    const asked: string[] = [];
    const write: Write = async (messages) => {
      const data = messages[1]!.content;
      asked.push(data);
      return { text: /контакт: —/.test(data) ? 'Пропущены: #1 — у лида нет e-mail' : draft('Hello from the model.\n\nWant me to fix it?'), model: 'm' };
    };
    const graded: string[] = [];
    const grade: Grade = async (_key, messages) => {
      graded.push(messages[1]!.content);
      return { text: '{"p":0.7,"reason":"x"}', model: 'k' };
    };
    const summary = await new AgentExam(app.ctx, agentsService(app.ctx), write, grade).run();
    expect(summary).toMatchObject({ items: 18, set: 3, memory: { n: 16, declined: 2 }, bare: { n: 16, declined: 2 } });
    expect(asked.every((a) => a.includes('ФАКТ (первое предложение письма, дословно):') && a.includes('ТЕМА (дословно):'))).toBe(true);
    expect(asked.some((a) => a.includes('old'))).toBe(false);
    // the keys see the letter as the owner would: with the code's own subject and footer, and no remark about a missing one
    expect(graded).toHaveLength(16 * 2 * 2);
    expect(graded.every((g) => g.includes('Przykładowa 1') && !g.includes('нет подвала'))).toBe(true);
    const run = agentExamsOf(db)[0]!;
    expect(run.decisions).toMatchObject({ paired: 18, margin: 0, memory: { rightDeclines: 2, wrongDeclines: 0 } });
    expect(run.proof).toBe('unclear');
  });
});
