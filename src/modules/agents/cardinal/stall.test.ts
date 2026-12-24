import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { agentsContract } from '../contract';
import { agentsService } from '../services';
import { stallCheck } from '../background';
import { judgeSeries, seriesKey, type SeriesRun } from './stall';
import { runSchedulerTick } from '@main/scheduler';
import { isSilent } from '@main/core/silence';

let app: TestApp;
afterEach(() => app?.close());

const NOW = new Date('2026-11-22T08:00:00Z');
let nextId = 1;
const run = (title: string, status: string, result: string, daysAgo: number, agent = 'letters-us2'): SeriesRun => ({
  id: nextId++,
  agent,
  agentName: 'Автор писем · США 2',
  title,
  status,
  result,
  updatedAt: new Date(NOW.getTime() - daysAgo * 86_400_000).toISOString(),
});

describe('the stall guard across runs (22.11)', () => {
  it('one series per agent and title, whatever the numbers in it', () => {
    expect(seriesKey({ agent: 'a', title: 'Письма США · партия 3 (ежедневно)' })).toBe(seriesKey({ agent: 'a', title: 'Письма США · партия 12 (ежедневно)' }));
    expect(seriesKey({ agent: 'a', title: 'x' })).not.toBe(seriesKey({ agent: 'b', title: 'x' }));
  });

  it('three runs in a row that did nothing are a stall; the newest line that says why is quoted', () => {
    const t = 'Письма следующим лидам США · утро (ежедневно)';
    const { stalls } = judgeSeries(
      [
        run(t, 'waiting', '## Лид #1: Cafe', 5),
        run(t, 'done', '**Письма США**\nСегодня писем не готовлю: в очереди нет подходящих лидов.', 3),
        run(t, 'done', '**Письма США**\nСегодня писем не готовлю: лиды не выбраны.', 2),
        run(t, 'failed', 'все движки заняты', 1),
      ],
      NOW,
    );
    expect(stalls).toHaveLength(1);
    expect(stalls[0]!.runs).toBe(3);
    expect(stalls[0]!.label).toBe('Автор писем · США 2: Письма следующим лидам США · утро');
    expect(stalls[0]!.excerpt).toBe('все движки заняты');
  });

  it('a run that produced breaks the streak and marks the series fine', () => {
    const t = 'Круг фронт-офиса: новые компании для звонков';
    const { stalls, fine } = judgeSeries(
      [run(t, 'done', '- autorepair / Orlando: не вышло — niche: Invalid option', 3, 'fo-hunter'), run(t, 'done', 'не вышло', 2, 'fo-hunter'), run(t, 'done', '- electrician / Orlando: добавлено 4', 1, 'fo-hunter')],
      NOW,
    );
    expect(stalls).toHaveLength(0);
    expect(fine).toHaveLength(1);
  });

  it('ordinary reports with «error» in them, old series and pipeline summaries are not stalls', () => {
    const report = 'Движки\n- №2 Groq: last error HTTP 429, отдыхает 10 мин';
    const old = 'Подготовить письма трём следующим лидам США';
    const summary = 'Итог конвейера «Фронт-офис: круг»';
    const { stalls } = judgeSeries(
      [
        run('Отчёт по движкам (ежедневно)', 'done', report, 3, 'dispatcher'),
        run('Отчёт по движкам (ежедневно)', 'done', report, 2, 'dispatcher'),
        run('Отчёт по движкам (ежедневно)', 'done', report, 1, 'dispatcher'),
        run(old, 'done', 'ящик не подключён', 9, 'letters'),
        run(old, 'done', 'ящик не подключён', 8, 'letters'),
        run(old, 'done', 'ящик не подключён', 7, 'letters'),
        run(summary, 'done', 'не вышло', 3, 'llivel'),
        run(summary, 'done', 'не вышло', 2, 'llivel'),
        run(summary, 'done', 'не вышло', 1, 'llivel'),
      ],
      NOW,
    );
    expect(stalls).toHaveLength(0);
  });

  it('a report that only retells another job\'s stall is not a stall itself (the tester, 30.11–09.12)', () => {
    const quote = '## Испытание\n\n- застой: Автор писем · США 2: Письма следующим лидам США · партия 6: НЕ РАБОТАЕТ с 2026-12-06 17:10: 8 раза подряд без толку: «Сегодня писем не готовлю: в очереди нет подходящих лидов.»\n- Офис отвечает, задачи идут';
    const runs = [1, 2, 3].map((d) => run('Испытание офиса как пользователем', 'done', quote, d, 'dogfood'));
    expect(judgeSeries(runs, NOW).stalls).toEqual([]);
    // its own words still count: a tester that itself could do nothing is a stall
    const own = [1, 2, 3].map((d) => run('Испытание офиса как пользователем', 'done', 'Испытание не удалось: окно не открылось', d, 'dogfood'));
    expect(judgeSeries(own, NOW).stalls).toHaveLength(1);
  });

  it('reaches the pulse of background jobs and heals when the job produces again', async () => {
    app = createTestApp({ modules: ['agents'] });
    const agent = (await app.client(agentsContract).overview()).find((a) => a.slug === 'hunter')!;
    const svc = agentsService(app.ctx);
    const finish = (result: string, at: string) => {
      const t = svc.createTask(agent.id, 'Свежие заказы (ежедневно)', '');
      app.ctx.db.prepare("UPDATE agent_tasks SET status = 'done', result = ?, updated_at = ? WHERE id = ?").run(result, at, t.id);
    };
    const now = app.ctx.clock.now();
    const day = (n: number) => new Date(now.getTime() - n * 86_400_000).toISOString();
    finish('Свежие заказы: не удалось прочитать ленту', day(3));
    finish('Свежие заказы: не удалось прочитать ленту', day(2));
    finish('Свежие заказы: не удалось прочитать ленту', day(1));
    expect(stallCheck(app.ctx, now).stalls).toBe(1);
    const broken = app.ctx.health.broken();
    expect(broken.some((b) => b.label.startsWith('застой:') && b.lastError.includes('3 раза подряд'))).toBe(true);
    finish('- [9] WordPress fix · Acme', new Date(now.getTime() - 60_000).toISOString());
    expect(stallCheck(app.ctx, now).stalls).toBe(0);
    expect(app.ctx.health.broken().some((b) => b.label.startsWith('застой:'))).toBe(false);
  });

  it('a writer held by the balance is no stall: its mailbox cannot send from this computer (11.12)', async () => {
    app = createTestApp({ modules: ['agents'] });
    const writer = (await app.client(agentsContract).overview()).find((a) => a.slug === 'letters')!;
    const svc = agentsService(app.ctx);
    const now = app.ctx.clock.now();
    for (const n of [3, 2, 1]) {
      const t = svc.createTask(writer.id, 'Письма следующим лидам США · утро (ежедневно)', '');
      app.ctx.db.prepare("UPDATE agent_tasks SET status = 'done', result = ?, updated_at = ? WHERE id = ?").run('Сегодня писем не готовлю: в очереди нет подходящих лидов.', new Date(now.getTime() - n * 86_400_000).toISOString(), t.id);
    }
    // the stall was raised while the mailbox could still send (at home)
    app.ctx.db.prepare("INSERT INTO agent_mailboxes (id, region, preset, host, port, secure, per_day, enabled, verified_at) VALUES ('us', 'us', 'proton', '127.0.0.1', 1025, 0, 5, 1, ?)").run(now.toISOString());
    const runs = app.ctx.db
      .prepare("SELECT t.id, a.slug AS agent, a.name AS agentName, t.title, t.status, t.result, t.updated_at AS updatedAt FROM agent_tasks t JOIN agents a ON a.id = t.agent_id")
      .all() as Parameters<typeof judgeSeries>[0][number][];
    const [stall] = judgeSeries(runs, now).stalls;
    app.ctx.health.fail(stall!.job, `застой: ${stall!.label}`, { error: '3 раза подряд без толку' });
    expect(app.ctx.health.broken()).toHaveLength(1);
    // here the password reads back empty (saved on another computer): the writer is held on purpose, not stalled
    stallCheck(app.ctx, now);
    expect(app.ctx.health.broken().some((b) => b.label.startsWith('застой: Автор писем'))).toBe(false);
  });

  it('takes an engine switched off out of the pulse quietly, without «снова работает» (2026-12-09)', async () => {
    app = createTestApp({ modules: ['agents'] });
    const api = app.client(agentsContract);
    await api.engineSave({ slot: 1, name: 'One', baseUrl: 'https://one.test/v1', model: 'm', priority: 10, enabled: true, apiKey: 'key-one-1' });
    app.ctx.health.fail('engine.1', 'движок One', { error: 'HTTP 402: You need a subscription', hint: 'ключ или аккаунт движка не принят' });
    expect(app.ctx.health.broken().some((b) => b.job === 'engine.1')).toBe(true);
    // still on: a broken key stays in the pulse until someone fixes it
    stallCheck(app.ctx, app.ctx.clock.now());
    expect(app.ctx.health.broken().some((b) => b.job === 'engine.1')).toBe(true);
    app.ctx.db.prepare('UPDATE agent_engines SET enabled = 0 WHERE slot = 1').run();
    const toasts = app.notifier.shown.length;
    stallCheck(app.ctx, app.ctx.clock.now());
    expect(app.ctx.health.broken().some((b) => b.job === 'engine.1')).toBe(false);
    expect(app.notifier.shown.slice(toasts).some((n) => n.title.startsWith('Снова работает'))).toBe(false);
  });
});

describe('«Тишина» (22.11)', () => {
  it('holds the daily routines while on, and lets them through once lifted', () => {
    app = createTestApp({ modules: ['agents'], now: '2026-11-23T09:00:00Z' });
    const svc = agentsService(app.ctx);
    svc.setMeta('paused', '1'); // the runner itself stays out of this test: only the routines are watched
    svc.setMeta('autorun', '1');
    const routines = () => (app.ctx.db.prepare("SELECT COUNT(*) AS n FROM agent_tasks WHERE title LIKE '%(ежедневно)'").get() as { n: number }).n;
    app.ctx.settings.update('app', { silence: true });
    expect(isSilent(app.ctx)).toBe(true);
    runSchedulerTick(app.ctx);
    expect(routines()).toBe(0);
    app.ctx.settings.update('app', { silence: false });
    runSchedulerTick(app.ctx);
    expect(routines()).toBeGreaterThan(0);
  });
});

describe('a full mailbox day is waiting, not a stall (13.12)', () => {
  it('does not raise an alarm when the writer waits for its mailbox to send', () => {
    const t = 'Письма следующим лидам США · день (ежедневно)';
    const busy = '**Письма США**\n\nСегодня писем не готовлю: ящик на сегодня занят: отправлено 0, ждут 50, день 25.';
    const { stalls } = judgeSeries([run(t, 'done', busy, 3), run(t, 'done', busy, 2), run(t, 'done', busy, 1)], NOW);
    expect(stalls).toEqual([]);
    // no leads at all is still a stall
    const none = '**Письма США**\nСегодня писем не готовлю: в очереди нет подходящих лидов.';
    expect(judgeSeries([run(t, 'done', none, 3), run(t, 'done', none, 2), run(t, 'done', none, 1)], NOW).stalls).toHaveLength(1);
  });

  it('a series run in the last three days is live; one whose runs are gone or old is not (14.12)', () => {
    const t = 'Письма следующим лидам США · партия 6';
    const old = 'Новостник: утро';
    const { live, stalls } = judgeSeries([run(t, 'done', 'Сегодня писем не готовлю: ящик на сегодня занят', 1), run(old, 'done', 'итог', 5, 'news')], NOW);
    expect(live).toHaveLength(1);
    expect(stalls).toHaveLength(0);
    expect(judgeSeries([], NOW).live).toHaveLength(0);
  });
});
