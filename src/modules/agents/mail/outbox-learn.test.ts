import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { agentsService } from '../services';
import { OutboxService } from './outbox';

let app: TestApp | null = null;
afterEach(() => {
  app?.close();
  app = null;
});

describe('learning from what worked (13.12)', () => {
  it('a letter a lead answered becomes the writer’s «what worked», once; a silent one does not', () => {
    app = createTestApp({ now: '2026-12-16T10:00:00', modules: ['agents', 'leads'] });
    const db = app.ctx.db;
    const agents = agentsService(app.ctx);
    const outbox = new OutboxService(app.ctx, agents);
    const lead = db.prepare("INSERT INTO leads (name, channel, contact, language, status, notes, search_text, created_at, updated_at) VALUES (?, 'email', ?, 'en', ?, '', '', ?, ?)");
    const letter = db.prepare("INSERT INTO agent_outbox (region, mailbox, lead_id, to_addr, subject, body, status, issues, created_at, sent_at) VALUES ('us', 'us', ?, ?, ?, ?, 'sent', '', ?, ?)");
    const at = '2026-12-15T15:00:00Z';
    const answered = Number(lead.run('Cafe One', 'a@cafe.example', 'replied', at, at).lastInsertRowid);
    letter.run(answered, 'a@cafe.example', 'cafeone.com on a phone', 'Hi Ana, I opened cafeone.com on my phone and the menu button does nothing.', at, at);
    const silent = Number(lead.run('Gym Two', 'b@gym.example', 'sent', at, at).lastInsertRowid);
    letter.run(silent, 'b@gym.example', 'a security warning on gymtwo.com', 'Hi, Chrome warns visitors before gymtwo.com opens.', at, at);
    outbox.awardOutcomes();
    outbox.awardOutcomes();
    const good = db.prepare("SELECT agent_id, note FROM agent_feedback WHERE verdict = 'good'").all() as { agent_id: number; note: string }[];
    expect(good).toHaveLength(1);
    expect(good[0]!.note).toContain(`[ответ лида #${answered}]`);
    expect(good[0]!.note).toContain('«cafeone.com on a phone» (тема: сайт на телефоне)');
    expect(agents.brief(good[0]!.agent_id)).toContain('Что получилось хорошо');
  });
});
