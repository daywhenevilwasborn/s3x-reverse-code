import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { leadsService } from '@modules/leads/api';
import { agentsContract } from '../contract';
import { lettersCount, rateCeiling, zeroOdds } from './letters-count';
import { isCodeOnly } from './recipes';

let app: TestApp;
afterEach(() => app?.close());

function office(letters: { to: string; body?: string; status?: string }[]) {
  app = createTestApp({ now: '2026-12-24T10:00:00Z', modules: ['agents', 'leads', 'templates', 'bids'] });
  letters.forEach((l, i) => {
    const lead = leadsService(app.ctx).create({ name: `Firm ${i}`, contact: l.to, channel: 'email', language: 'en' });
    if (l.status) leadsService(app.ctx).update(lead.id, { status: l.status as never });
    app.ctx.db
      .prepare("INSERT INTO agent_outbox (region, lead_id, to_addr, subject, body, status, issues, created_at, sent_at, mailbox) VALUES ('us', ?, ?, 'gallery page on x.com', ?, 'sent', '', ?, ?, 'us')")
      .run(lead.id, l.to, l.body ?? 'Hi', '2026-12-01T10:00:00Z', '2026-12-01T10:00:00Z');
  });
  return app.client(agentsContract);
}

describe('what the sent letters can tell (24.12)', () => {
  it('the odds of a zero and the ceiling of the rate', () => {
    expect(zeroOdds(200, 0.01)).toBeCloseTo(0.134, 3);
    expect(zeroOdds(200, 0.03)).toBeCloseTo(0.0023, 4);
    expect(rateCeiling(200)).toBeCloseTo(0.0149, 4);
    expect(rateCeiling(0)).toBe(1);
  });

  it('counts groups, and says of a small one that its zero proves nothing', () => {
    office([{ to: 'info@one.com', body: 'see https://x.com' }, { to: 'ann@gmail.com' }, { to: 'bob@firm.com' }]);
    const text = lettersCount(app.ctx.db);
    expect(text).toContain('отправлено 3');
    expect(text).toMatch(/общий ящик фирмы.*: 1 писем, ответов 0 \(мало/);
    expect(text).toMatch(/со ссылкой: 1 писем/);
    expect(text).toContain('ниже 63 %');
  });

  it('with an answer it gives the rate, not the odds of a zero', () => {
    office([{ to: 'info@one.com', status: 'replied' }, { to: 'info@two.com' }, { to: 'info@three.com' }, { to: 'info@four.com' }]);
    const text = lettersCount(app.ctx.db);
    expect(text).toContain('Доля живых ответов: 25 % (1 из 4)');
    expect(text).not.toContain('Насколько странен ноль');
  });

  it('the Analyst answers the question asked: letters, the week, or anything else with his tools', async () => {
    const api = office([{ to: 'info@one.com' }]);
    const analyst = (await api.overview()).find((a) => a.slug === 'analyst')!;
    const run = async (title: string) => (await api.run({ id: (await api.taskCreate({ agentId: analyst.id, title, brief: '' })).id })).result;
    expect(await run('Разбор писем: учёт, доставка, группы')).toContain('**Разбор писем');
    expect(await run('Цифры недели')).toContain('**Цифры недели**');
    expect(isCodeOnly('analyst', 'Сравнить цены оферт по нишам', '')).toBe(false);
    expect(isCodeOnly('analyst', 'Цифры недели', '')).toBe(true);
  });

  it('the Strategist in a plan is asked the plan’s question; his weekly memo stays as it was', async () => {
    const api = office([{ to: 'info@one.com' }]);
    await api.engineSave({ slot: 1, name: 'One', baseUrl: 'https://one.test/v1', model: 'm', priority: 10, enabled: true, apiKey: 'key-one-1' });
    let prompt = '';
    app.http.handler = (_url, init) => {
      prompt = JSON.stringify((JSON.parse(String(init?.body)) as { messages: unknown }).messages);
      return Response.json({ model: 'm', choices: [{ message: { content: 'Ответ: первым проверить папку, куда попадают письма.' } }] });
    };
    const who = (await api.overview()).find((a) => a.slug === 'strategist')!;
    await api.run({ id: (await api.taskCreate({ agentId: who.id, title: 'Ранжированные гипотезы и что чинить первым', brief: 'что говорят цифры рассылки' })).id });
    expect(prompt).toContain('записку недели не пиши');
    expect(prompt).toContain('Насколько странен ноль');
    await api.run({ id: (await api.taskCreate({ agentId: who.id, title: 'Записка стратега на неделю', brief: '' })).id });
    expect(prompt).not.toContain('записку недели не пиши');
  });
});
