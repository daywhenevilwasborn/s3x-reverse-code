import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { agentsContract } from '../contract';
import { leadsContract } from '../../leads/contract';
import { leadsService } from '../../leads/main';
import { agentsService } from '../main';
import { declinesOf } from './letter-text';
import { OutboxService } from './outbox';
import { setMailerFactory } from './mailer';

let app: TestApp;
afterEach(() => {
  app?.close();
  setMailerFactory(null);
  vi.restoreAllMocks();
});

const NOW = '2026-12-11T14:00:00Z'; // Friday 15:00 in Warsaw

async function setup() {
  app = createTestApp({ now: NOW, modules: ['agents', 'leads', 'templates'] });
  const api = app.client(agentsContract);
  const leads = app.client(leadsContract);
  setMailerFactory(() => ({ verify: async () => {}, sendMail: async () => {} }));
  await api.mailboxSave({ region: 'us', preset: 'proton', host: '127.0.0.1', port: 1025, secure: false, user: 'me@proton.me', fromName: 'Lulu', fromEmail: 'me@proton.me', perDay: 5, enabled: true, password: 'app pass word' });
  await api.mailboxVerify({ region: 'us' });
  const lead = async (name: string, url = '') => {
    const l = await leads.create({ name, channel: 'email', contact: `${name.toLowerCase().replace(/\W+/g, '')}@example.com`, city: 'Austin, TX', niche: 'gym', language: 'en', url });
    await leads.enqueue({ ids: [l.id] });
    return l.id;
  };
  const svc = agentsService(app.ctx);
  const writer = (await api.overview()).find((a) => a.slug === 'letters')!;
  const outbox = new OutboxService(app.ctx, svc);
  const status = (id: number) => leadsService(app.ctx).get(id);
  return { api, svc, writer, outbox, lead, status };
}

const letter = (id: number, name: string) =>
  `## Лид #${id}: ${name}\n**Канал:** email\n**Тема:** booking on ${name.toLowerCase().replace(/\W+/g, '')}.example\n**Текст:**\nHi,\n\nThe booking page on ${name.toLowerCase().replace(/\W+/g, '')}.example opens a "Page not found" error.\n\nShall I take care of it?`;

describe('a writer’s own «no» is kept (11.12)', () => {
  it('reads the leads the writer declined from its answer, and only those', () => {
    const text = [
      '## Лид #11: Gym One\nПропущены: #11 — сайт не живой: в данных нет признаков активности, а единственная проблема — нет онлайн-записи.',
      '## Лид #12: Gym Two\n⚠ проверить: сайт ведёт на other.example. Письмо не написано.',
      letter(13, 'Gym Three'),
      '## Лид #14: Gym Four\n**Канал:** email\n**Причина (из проверки):** the certificate is issued for a different address.\n\nПисьмо не написано. Единственная проблема невидима для клиента.',
      // the runner's line about an engine that answered nothing lands in the block above it: not the writer's judgment
      'Пропущены: #15 — движок вернул пустой ответ',
      '## Лид #16: Gym Six\nЧерновик ниже, формат сбился: Hi there, your site…',
      // the code's own list of skipped leads ends the answer: not a judgment of the last lead
      'Пропущено без письма:\n- Gym Seven: та же сеть, что Gym Eight (#8), которой уже писали; жду ответа оттуда',
    ].join('\n\n');
    expect(declinesOf(text)).toEqual([
      { leadId: 11, reason: 'сайт не живой: в данных нет признаков активности, а единственная проблема — нет онлайн-записи.' },
      { leadId: 12, reason: '⚠ проверить: сайт ведёт на other.example. Письмо не написано.' },
      { leadId: 14, reason: 'Письмо не написано. Единственная проблема невидима для клиента.' },
    ]);
    // a lead whose only words are the engine's silence is left for the next batch
    expect(declinesOf('## Лид #20: Gym\nПропущены: #20 — движок вернул пустой ответ')).toEqual([]);
  });

  it('takes a declined lead out of the queue with the reason in its notes; a written or practice lead stays', async () => {
    const { svc, writer, outbox, lead, status } = await setup();
    const [a, b, c, d] = [await lead('Gym One'), await lead('Gym Two'), await lead('Gym Three'), await lead('Gym Four')];
    // c already has a letter waiting: whatever the writer says now, it is not taken out
    app.ctx.db.prepare("INSERT INTO agent_outbox (region, mailbox, lead_id, to_addr, subject, body, status, issues, created_at) VALUES ('us', 'us', ?, 'c@example.com', 's', 'b', 'held', '', ?)").run(c, NOW);
    const task = svc.createTask(writer.id, 'Письма следующим лидам США', '');
    const text = [`## Лид #${a}: Gym One\nПропущены: #${a} — страница одного филиала сети: письмо прочтёт не владелец.`, letter(b, 'Gym Two'), `## Лид #${c}: Gym Three\nПропущены: #${c} — сайт на Squarespace.`].join('\n\n');
    expect(outbox.ingest(task.id, 'us', text, () => false)).toBe(1);
    expect(status(a).status).toBe('new');
    expect(status(a).notes).toBe(`[автор писем 11.12, задача #${task.id}] письма нет: страница одного филиала сети: письмо прочтёт не владелец.`);
    expect(status(b).status).toBe('queued');
    expect(status(c).status).toBe('queued');
    expect(svc.task(task.id).log).toContain(`из очереди убраны: #${a}`);
    // a practice run is training: its «no» changes nothing
    const practice = svc.createTask(writer.id, 'Учебные письма · тренировка 5', '');
    outbox.ingest(practice.id, 'us', `## Лид #${d}: Gym Four\nПропущены: #${d} — не стоит письма.`, () => false);
    expect(status(d).status).toBe('queued');
  });

  it('reads the declines of the last three weeks once, and never takes back a lead the owner put in the queue again', async () => {
    const { svc, writer, outbox, lead, status } = await setup();
    const [a, old] = [await lead('Gym One'), await lead('Gym Old')];
    const task = svc.createTask(writer.id, 'Письма следующим лидам (США · ящик 2)', '');
    svc.setTaskState(task.id, 'waiting', `## Лид #${a}: Gym One\nПропущены: #${a} — сайт не живой.`);
    const gone = svc.createTask(writer.id, 'Письма следующим лидам (США · ящик 2)', '');
    svc.setTaskState(gone.id, 'done', `## Лид #${old}: Gym Old\nПропущены: #${old} — сайт не живой.`);
    app.ctx.db.prepare('UPDATE agent_tasks SET updated_at = ? WHERE id = ?').run('2026-11-10T10:00:00Z', gone.id);
    const now = new Date(NOW);
    expect(outbox.settleOldDeclines(now)).toBe(1);
    expect(status(a).status).toBe('new');
    expect(status(old).status).toBe('queued'); // older than three weeks: left alone
    expect(outbox.settleOldDeclines(now)).toBe(0);
    // the owner disagrees and puts the lead back: the same old answer does not take it out again
    leadsService(app.ctx).update(a, { status: 'queued' });
    expect(outbox.settleOldDeclines(now)).toBe(0);
    expect(status(a).status).toBe('queued');
  });

  it('a lead the queue’s own rule would not offer is taken out by code, without a model call', async () => {
    const { svc, writer, lead, status } = await setup();
    const dead = await lead('Gym Quiet', 'https://gymquiet.example');
    const builder = await lead('Gym Squared', 'https://gymsquared.example');
    const detail = (problems: string[]) => JSON.stringify({ problems, reachable: true, signals: { words: 300 } });
    app.ctx.db.prepare('UPDATE leads SET screen_state = ?, screen_detail = ? WHERE id = ?').run('strong', detail(['no_booking']), dead);
    app.ctx.db.prepare('UPDATE leads SET screen_state = ?, screen_detail = ? WHERE id = ?').run('strong', detail(['outdated_cms']), builder);
    const leads = leadsService(app.ctx);
    type Analysis = Awaited<ReturnType<typeof leads.site.analyzeSite>>;
    vi.spyOn(leads.site, 'analyzeSite').mockImplementation(async (id: number) =>
      (id === dead
        ? { lead: leads.get(id), problems: ['no_booking'], builder: null, year: null, finding: 'no way to book online' }
        : { lead: leads.get(id), problems: ['outdated_cms'], builder: 'Squarespace', year: null, finding: 'old jQuery' }) as Analysis,
    );
    const task = svc.createTask(writer.id, 'Письма следующим лидам США', '');
    const { pickRecipe } = await import('../run/recipes');
    const recipe = await pickRecipe('letters', { ctx: app.ctx, svc, hasKey: () => false, taskTitle: task.title, taskBrief: '', box: {} as never, emit: () => {} });
    // nothing is left for the model: the recipe answers by itself
    expect(recipe?.ask).toBeNull();
    // and no letter came out: nothing waits for «да», the task is simply done
    expect(recipe?.nothing).toBe(true);
    expect(recipe?.final).toContain('Gym Quiet: только «нет онлайн-записи» у сайта без признаков жизни');
    expect(recipe?.final).toContain('Gym Squared: сайт на конструкторе Squarespace, старое ПО шаблона там в руках платформы');
    expect(status(dead).status).toBe('new');
    expect(status(builder).status).toBe('new');
  });
});
