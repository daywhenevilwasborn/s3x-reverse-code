import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../testing/harness';
import { LeadsService } from '../../modules/leads/service';
import type { SiteReport } from '../../modules/leads/site-check';

describe('the pulse of background jobs (2026-11-05: nothing breaks silently)', () => {
  let app: TestApp;
  afterEach(() => app?.close());

  it('a break shouts once, reminds after 12 hours, and says when it works again', () => {
    app = createTestApp({ now: '2026-11-05T10:00:00' });
    const h = app.ctx.health;
    h.ok('job', 'работа');
    expect(app.notifier.shown).toHaveLength(0);
    expect(h.fail('job', 'работа', { error: 'ключ не принят', hint: 'Настройки → секреты' })).toBe(true);
    expect(app.notifier.shown.at(-1)?.title).toBe('Не работает: работа');
    expect(app.notifier.shown.at(-1)?.body).toBe('ключ не принят · Настройки → секреты');
    h.fail('job', 'работа', { error: 'ключ не принят' });
    h.fail('job', 'работа', { error: 'ключ не принят' });
    expect(app.notifier.shown).toHaveLength(1); // no spam every minute
    expect(h.broken().map((j) => j.job)).toEqual(['job']);
    app.clock.set('2026-11-05T22:30:00');
    h.fail('job', 'работа', { error: 'ключ не принят' });
    expect(app.notifier.shown).toHaveLength(2); // the reminder
    h.ok('job', 'работа');
    expect(app.notifier.shown.at(-1)?.title).toBe('Снова работает: работа');
    expect(h.broken()).toHaveLength(0);
    const kinds = app.ctx.activity.list(10).map((e) => e.kind);
    expect(kinds).toContain('job.failed');
    expect(kinds).toContain('job.recovered');
  });

  it('a confirmed refusal from the other side is watched, not «сломано»; after two weeks it is ours to decide (27.12)', () => {
    app = createTestApp({ now: '2026-12-22T20:00:00' });
    const h = app.ctx.health;
    const shut = { error: 'сервер штата: «no available virtual roots»', hint: 'проверяю раз в сутки', outside: true };
    h.fail('state', 'файлы штата', { error: 'сервер штата: timeout' });
    expect(h.broken().map((j) => j.job)).toEqual(['state']);
    h.fail('state', 'файлы штата', shut);
    expect([h.broken().length, h.outside().map((j) => j.job)]).toEqual([0, ['state']]);
    app.clock.set('2026-12-26T20:00:00');
    h.fail('state', 'файлы штата', shut);
    expect(app.notifier.shown).toHaveLength(1); // no reminder every 12 hours about what nobody here can repair
    // our own fault behind it shows at once
    h.fail('state', 'файлы штата', { error: 'нет пароля' });
    expect(app.notifier.shown.at(-1)?.title).toBe('Не работает: файлы штата');
    expect(h.broken()).toHaveLength(1);
    h.fail('state', 'файлы штата', shut);
    expect(h.broken()).toHaveLength(0);
    app.clock.set('2027-01-06T20:00:00');
    h.fail('state', 'файлы штата', shut);
    expect([h.broken().length, h.outside().length, app.notifier.shown.length]).toEqual([1, 0, 3]);
    h.ok('state', 'файлы штата');
    expect(h.list()[0]).toMatchObject({ ok: true, outside: false });
  });

  it('no internet is one alarm, not one per job; the first job that works again ends it (29.12)', () => {
    app = createTestApp({ now: '2026-12-29T10:00:00' });
    const h = app.ctx.health;
    h.ok('b', 'цены');
    expect(h.fail('a', 'пулы', { error: 'net::ERR_NAME_NOT_RESOLVED' })).toBe(false); // alone: maybe a blip
    expect(app.notifier.shown).toHaveLength(0);
    for (let i = 0; i < 6; i++) {
      h.fail('b', 'цены', { error: 'getaddrinfo ENOTFOUND api.test' });
      h.fail('a', 'пулы', { error: 'net::ERR_NAME_NOT_RESOLVED' });
      app.clock.advanceMinutes(5);
    }
    expect(app.notifier.shown.map((n) => n.title)).toEqual(['Нет интернета']);
    expect([h.broken().length, h.outside().map((j) => j.job)]).toEqual([0, ['net']]); // nobody goes to repair the jobs
    h.ok('backup', 'копия базы'); // needs no network: says nothing about the connection
    expect(h.outside()).toHaveLength(1);
    h.ok('b', 'цены');
    expect(app.notifier.shown.at(-1)?.title).toBe('Снова работает: интернет на этом компьютере');
    h.ok('a', 'пулы');
    expect([app.notifier.shown.length, h.outside().length]).toEqual([2, 0]);
  });

  it('one address that is gone while the rest works is still that job’s trouble', () => {
    app = createTestApp({ now: '2026-12-29T10:00:00' });
    const h = app.ctx.health;
    for (let i = 0; i < 2; i++) h.fail('a', 'пулы', { error: 'net::ERR_NAME_NOT_RESOLVED' });
    expect(app.notifier.shown).toHaveLength(0);
    expect(h.fail('a', 'пулы', { error: 'net::ERR_NAME_NOT_RESOLVED' })).toBe(true);
    expect(app.notifier.shown.at(-1)?.title).toBe('Не работает: пулы');
  });

  it('a blip below the threshold stays quiet; a new kind of error shouts again', () => {
    app = createTestApp({ now: '2026-11-05T10:00:00' });
    const h = app.ctx.health;
    h.fail('net', 'сеть', { error: 'timeout', after: 3 });
    h.fail('net', 'сеть', { error: 'timeout', after: 3 });
    expect(app.notifier.shown).toHaveLength(0);
    expect(h.broken()).toHaveLength(0);
    h.ok('net', 'сеть');
    h.fail('net', 'сеть', { error: 'timeout', after: 3 });
    h.fail('net', 'сеть', { error: 'timeout', after: 3 });
    h.fail('net', 'сеть', { error: 'timeout', after: 3 });
    expect(app.notifier.shown).toHaveLength(1);
    h.fail('net', 'сеть', { error: 'DNS не найден', after: 3 });
    expect(app.notifier.shown).toHaveLength(2);
  });

  it('a refused PageSpeed key stops the measuring loudly; a dead lead page does not block the queue', async () => {
    app = createTestApp({ now: '2026-11-05T10:00:00', modules: ['leads', 'templates'] });
    const weak = async (url: string): Promise<SiteReport> => ({ url, problems: ['dated'], builder: null, year: 2018, finding: 'noticed that x.' });
    const svc = new LeadsService(app.ctx, undefined, weak);
    const dead = svc.create({ name: 'Dead', channel: 'email', url: 'https://dead.example', contact: 'a@dead.example', niche: 'hair salon' });
    const ok = svc.create({ name: 'Ok', channel: 'email', url: 'https://ok.example', contact: 'a@ok.example', niche: 'hair salon' });
    await svc.site.analyzeSite(dead.id);
    await svc.site.analyzeSite(ok.id);
    app.ctx.secrets.set('pagespeed.key', 'bad');
    app.http.handler = () => Response.json({ error: { code: 400, message: 'API key not valid' } }, { status: 400 });
    expect(await svc.site.speedBatch()).toEqual({ checked: 0, slow: 0 });
    expect(app.notifier.shown.at(-1)?.title).toBe('Не работает: замер скорости сайтов (PageSpeed)');
    expect(app.notifier.shown.at(-1)?.body).toContain('Google не принял ключ (400): API key not valid');
    // seen live: Google says 400 also when it cannot open the lead's page; that is not a broken key
    app.http.handler = () => Response.json({ error: { code: 400, message: 'Lighthouse returned error: ERRORED_DOCUMENT_REQUEST. Lighthouse was unable to reliably load the page you requested.' } }, { status: 400 });
    const shown = app.notifier.shown.length;
    expect(await svc.site.speedBatch(1)).toEqual({ checked: 1, slow: 0 });
    expect(app.notifier.shown.at(-1)?.title).toBe('Снова работает: замер скорости сайтов (PageSpeed)');
    expect(app.notifier.shown.length).toBe(shown + 1);
    app.http.handler = (url) =>
      url.includes('dead.example')
        ? Response.json({ error: { code: 500, message: 'Lighthouse returned error: FAILED_DOCUMENT_REQUEST' } }, { status: 500 })
        : Response.json({ lighthouseResult: { categories: { performance: { score: 0.9 } }, audits: { 'largest-contentful-paint': { numericValue: 1500 } } } });
    expect(await svc.site.speedBatch()).toEqual({ checked: 1, slow: 0 });
    expect(await svc.site.speedBatch()).toEqual({ checked: 0, slow: 0 }); // the dead page is remembered, not asked again
  });
});
