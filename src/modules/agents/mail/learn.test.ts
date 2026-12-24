import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { AltarService } from '../../altar/service';
import { telegramService } from '../../telegram/main';
import { agentsContract } from '../contract';
import { agentsService } from '../services';
import { lengthIssue } from './letter-text';
import { agentToolbox } from '../run/tools';

let app: TestApp;
afterEach(() => app?.close());

async function office(modules: string[] = ['leads', 'agents', 'altar']) {
  app = createTestApp({ modules, now: '2026-11-22T10:00:00' });
  const list = await app.client(agentsContract).overview();
  const svc = agentsService(app.ctx);
  const researcher = list.find((a) => a.slug === 'researcher') ?? list[0]!;
  return { svc, agent: researcher };
}

describe('the office learns (StarNet parity, block 3, 22.11)', () => {
  it('a draft far from the length of the letters that went out is flagged, once there are five to compare with', () => {
    const sent = Array.from({ length: 6 }, (_, i) => 'word '.repeat(100 + i));
    expect(lengthIssue('word '.repeat(30), sent.slice(0, 4))).toBeNull();
    expect(lengthIssue('word '.repeat(150), sent)).toBeNull();
    expect(lengthIssue('word '.repeat(30), sent)).toBe('длина не как у ушедших писем: 30 слов, обычно около 103');
    expect(lengthIssue('word '.repeat(260), sent)).toContain('260 слов');
  });

  it('a lesson waits on the Altar; on «да» it becomes a correction in the agent’s brief; one a day', async () => {
    const { svc, agent } = await office();
    const task = svc.createTask(agent.id, 'Исследовать рынок', '');
    expect(svc.ownerDesk.proposeLesson(agent.id, task.id, 'Открывай страницы через web_read, прежде чем ссылаться на них', 'ссылки без источника: 2')).toBe(true);
    expect(svc.ownerDesk.proposeLesson(agent.id, task.id, 'Другой урок того же дня', 'x')).toBe(false);
    const entry = new AltarService(app.ctx).board().entries.find((e) => e.kind === 'lesson')!;
    expect(entry.title).toBe('Урок: Открывай страницы через web_read, прежде чем ссылаться на них');
    // a lesson is not an idea: the ideas list stays clean
    expect(svc.ownerDesk.proposals()).toHaveLength(0);
    svc.ownerDesk.proposalAct(entry.id, true);
    expect(svc.brief(agent.id)).toContain('- Открывай страницы через web_read, прежде чем ссылаться на них');
  });

  it('an agent asks instead of guessing: the task waits, the answer joins its conversation and it goes on', async () => {
    const { svc, agent } = await office();
    const task = svc.createTask(agent.id, 'Подобрать нишу', '');
    svc.setTaskState(task.id, 'running', '');
    svc.saveCheckpoint(task.id, JSON.stringify({ messages: [{ role: 'system', content: 's' }, { role: 'user', content: 'u' }] }));
    const box = agentToolbox(app.ctx, svc, svc.agent(agent.id), task.id);
    const out = await box.call('ask_owner', JSON.stringify({ question: 'Какой город брать первым?', options: ['Орландо', 'Тампа'], recommended: 'Орландо' }));
    expect(out!.ok).toBe(true);
    expect(box.asked!()).toBe(true);
    expect(svc.ownerDesk.openQuestion(task.id)).toBe('Какой город брать первым?');
    svc.ownerDesk.waitForAnswer(task.id, 'Вопрос к Lelouch');
    const q = new AltarService(app.ctx).board().entries.find((e) => e.kind === 'question')!;
    expect(q.options).toEqual(['Орландо', 'Тампа']);
    svc.ownerDesk.answerQuestion(q.id, 'Тампа');
    expect(svc.task(task.id).status).toBe('queued');
    const cp = JSON.parse(svc.checkpoint(task.id)) as { messages: { role: string; content: string }[] };
    expect(cp.messages.at(-1)!.content).toBe('Ответ Lelouch на твой вопрос «Какой город брать первым?»: Тампа. Продолжай задачу с этим.');
    expect(svc.ownerDesk.openQuestion(task.id)).toBeNull();
    // «да» without a choice = the agent's own recommendation; two questions per task at most; options must differ
    svc.ownerDesk.askOwner(agent.id, task.id, 'Сколько компаний?', ['10', '20'], '20');
    expect(() => svc.ownerDesk.askOwner(agent.id, task.id, 'Третий вопрос?', ['a', 'b'], '')).toThrow(/two questions/);
    expect(() => svc.ownerDesk.askOwner(agent.id, svc.createTask(agent.id, 'x', '').id, 'Один вариант?', ['a', 'a'], '')).toThrow(/2–3/);
    const second = new AltarService(app.ctx).board().entries.find((e) => e.kind === 'question')!;
    svc.ownerDesk.proposalAct(second.id, true);
    expect((JSON.parse(svc.checkpoint(task.id)) as { messages: { content: string }[] }).messages.at(-1)!.content).toContain(': 20.');
  });

  it('a word to a running task waits for its next step; a queued one gets it in the brief; a finished one takes nothing', async () => {
    const { svc, agent } = await office();
    const running = svc.createTask(agent.id, 'Идёт', '');
    svc.setTaskState(running.id, 'running', '');
    expect(svc.steer(running.id, 'бери только Флориду').live).toBe(true);
    expect(svc.drainSteer(running.id)).toEqual(['бери только Флориду']);
    expect(svc.drainSteer(running.id)).toEqual([]);
    const queued = svc.createTask(agent.id, 'Ждёт', 'исходный бриф');
    expect(svc.steer(queued.id, 'и коротко').live).toBe(false);
    expect(svc.task(queued.id).brief).toContain('Lelouch дописал к задаче: и коротко');
    svc.setTaskState(queued.id, 'done', 'итог');
    expect(() => svc.steer(queued.id, 'поздно')).toThrow(/закончена/);
  });

  it('the brief carries the work the owner rated good, as a sample', async () => {
    const { svc, agent } = await office();
    const task = svc.createTask(agent.id, 'Отчёт о нише', '');
    svc.setTaskState(task.id, 'done', 'Ниша: ремонт кондиционеров в Тампе, 14 компаний, 9 без записи онлайн.');
    await app.client(agentsContract).feedbackAdd({ agentId: agent.id, taskId: task.id, verdict: 'good', note: 'коротко и с цифрами' });
    const brief = svc.brief(agent.id);
    expect(brief).toContain('Образцы работы, которую Lelouch одобрил');
    expect(brief).toContain('Ниша: ремонт кондиционеров в Тампе');
  });

  it('a question reaches the phone with its options; a press answers it and the task goes on', async () => {
    const { svc, agent } = await office(['leads', 'agents', 'altar', 'telegram']);
    app.ctx.secrets.set('telegram.token', '123456789:AAbbCCddEEffGGhhIIjjKKllMMnnOOppQQ');
    const sent: Record<string, unknown>[] = [];
    app.http.handler = (url, init) => {
      if (url.endsWith('/sendMessage')) sent.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
      return Response.json({ ok: true, result: true });
    };
    const tg = telegramService(app.ctx);
    const { code } = tg.pairStart(app.ctx.clock.now());
    await tg.handle({ update_id: 1, message: { message_id: 1, chat: { id: 42, type: 'private' }, text: `/start ${code}` } }, app.ctx.clock.now());
    const task = svc.createTask(agent.id, 'Подобрать нишу', '');
    svc.ownerDesk.waitForAnswer(task.id, 'Вопрос к Lelouch');
    const { id } = svc.ownerDesk.askOwner(agent.id, task.id, 'Какой город брать первым?', ['Орландо', 'Тампа'], 'Орландо');
    expect(await tg.cards(app.ctx.clock.now())).toBe(1);
    expect(JSON.stringify(sent.at(-1)!['reply_markup'])).toContain(`Q:${id}:1`);
    await tg.handle({ update_id: 2, callback_query: { id: 'q', from: { id: 42 }, data: `Q:${id}:1`, message: { message_id: 5, chat: { id: 42 }, text: 'card' } } }, app.ctx.clock.now());
    expect(svc.task(task.id).status).toBe('queued');
    expect(svc.task(task.id).brief).toContain('Тампа');
  });
});
