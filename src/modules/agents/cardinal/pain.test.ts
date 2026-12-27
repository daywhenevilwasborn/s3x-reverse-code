import { afterEach, describe, expect, it } from 'vitest';
import { actionsContract } from '@shared/contracts/core';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { settingsContract } from '@modules/settings/contract';
import { ownerCard, painQuestion, painSearch, painStep, PAIN } from './pain';
import { painPass, painSignals } from './pain-steps';

let app: TestApp;
afterEach(() => app?.close());

const toasts = () => {
  const seen: { title: string; body: string }[] = [];
  app.ctx.notifier.tap?.((n) => seen.push({ title: n.title, body: n.body }));
  return seen;
};
const questions = () => app.ctx.db.prepare('SELECT id, question, status FROM system_questions ORDER BY id').all() as { id: number; question: string; status: string }[];
const breakJob = (job: string, label: string) => app.ctx.health.fail(job, label, { error: 'ключ не принят (403): Permission denied on the service', hint: 'включи API для ключа' });
const hours = (n: number) => app.clock.advanceMinutes(n * 60);

describe('pain ladder: a trouble nobody fixed climbs one level at a time', () => {
  it('the job first, the system after 3 hours, the owner after a day — once — and it closes when the job works', () => {
    app = createTestApp();
    const seen = toasts();
    breakJob('crux', 'трафик сайтов лидов');
    const shoutedByPulse = seen.length;
    expect(painPass(app.ctx, false)).toBe(0);
    expect(painSignals(app.ctx)).toMatchObject([{ job: 'crux', level: 'job' }]);

    hours(PAIN.askAfterH);
    breakJob('crux', 'трафик сайтов лидов');
    expect(painPass(app.ctx, false)).toBe(1);
    expect(questions()).toMatchObject([{ question: 'Как починить: трафик сайтов лидов — ключ не принят (403): Permission denied on the service', status: 'open' }]);
    expect(painSignals(app.ctx)[0]!.level).toBe('system');

    hours(PAIN.ownerAfterH);
    expect(painPass(app.ctx, false)).toBe(1);
    const card = seen.slice(shoutedByPulse).find((t) => t.title.startsWith('Висит'));
    expect(card?.title).toBe('Висит 27 ч: трафик сайтов лидов');
    expect(card?.body).toContain('система ищет починку');
    expect(card?.body).toContain('нужно: включи API для ключа');
    expect(painPass(app.ctx, false)).toBe(0);

    app.ctx.health.ok('crux', 'трафик сайтов лидов');
    painPass(app.ctx, false);
    expect(painSignals(app.ctx)).toEqual([]);
  });

  it('a heavy trouble (backups, sending mail) goes to the owner at once', () => {
    app = createTestApp();
    const seen = toasts();
    breakJob('backup', 'резервная копия');
    expect(painPass(app.ctx, false)).toBe(1);
    expect(seen.some((t) => t.title === 'Срочно: резервная копия')).toBe(true);
  });

  it('off or in «Тишина» it only watches; switched on over an old trouble it sends at most two cards in one pass', async () => {
    app = createTestApp();
    await app.client(settingsContract).update({ section: 'reverse', patch: { mechanics: { painLadder: false } } });
    for (const job of ['a', 'b', 'c']) breakJob(`feeds.${job}`, `лента ${job}`);
    hours(48);
    for (const job of ['a', 'b', 'c']) breakJob(`feeds.${job}`, `лента ${job}`);
    expect(painPass(app.ctx, false)).toBe(0);
    await app.client(settingsContract).update({ section: 'reverse', patch: { mechanics: { painLadder: true } } });
    expect(painPass(app.ctx, true)).toBe(0);
    expect(painPass(app.ctx, false)).toBe(3); // three searches first
    expect(painPass(app.ctx, false)).toBe(2); // then two cards
    expect(painPass(app.ctx, false)).toBe(1); // and the third
  });

  it('every step is in the journal; «откатить всё» takes the question and the card back and they are not repeated', async () => {
    app = createTestApp();
    breakJob('crux', 'трафик');
    hours(30);
    breakJob('crux', 'трафик');
    painPass(app.ctx, false);
    painPass(app.ctx, false);
    expect((await app.client(actionsContract).journal()).map((e) => e.kind)).toEqual(['mech.pain.owner', 'mech.pain.ask']);
    expect(await app.client(actionsContract).undoMechanic({ id: 'painLadder' })).toEqual({ undone: 2, failed: 0 });
    expect(questions()[0]!.status).toBe('unanswered');
    expect(painSignals(app.ctx)[0]).toMatchObject({ level: 'job', ownerAt: null });
    hours(PAIN.ownerAgainH + 1);
    breakJob('crux', 'трафик');
    expect(painPass(app.ctx, false)).toBe(0);
  });
});

describe('pain ladder, pure parts', () => {
  const base = { heavy: 0, asked_at: null, ask_undone: 0, owner_at: null, owner_undone: 0 };
  const at = (h: number) => new Date(Date.parse('2026-12-15T10:00:00Z') + h * 3_600_000);
  it('waits, asks, then reaches the owner, and reminds only after three days', () => {
    const since = '2026-12-15T10:00:00Z';
    expect(painStep({ ...base, since }, at(1))).toBeNull();
    expect(painStep({ ...base, since }, at(3))).toBe('ask');
    expect(painStep({ ...base, since, asked_at: since }, at(23))).toBeNull();
    expect(painStep({ ...base, since, asked_at: since }, at(24))).toBe('owner');
    expect(painStep({ ...base, since, asked_at: since, owner_at: at(24).toISOString() }, at(90))).toBeNull();
    expect(painStep({ ...base, since, asked_at: since, owner_at: at(24).toISOString() }, at(96))).toBe('owner');
  });

  it('an error the web cannot know skips the search and reaches the owner in its time', () => {
    const since = '2026-12-15T10:00:00Z';
    expect(painStep({ ...base, since }, at(3), false)).toBeNull();
    expect(painStep({ ...base, since }, at(24), false)).toBe('owner');
  });

  it('searches by the names and the error, not by our label; our own words are not searched at all (27.12)', () => {
    expect(painSearch(painQuestion('Мир · суда через проливы (IMF PortWatch)', 'PortWatch: 2026-11-24…2026-12-16: Unable to perform query. Too many requests.'))).toBe('IMF PortWatch Unable to perform query Too many requests');
    expect(painSearch('Как починить: трафик сайтов лидов (Google CrUX) — Google не пускает ключ к Chrome UX Report (403): Permission denied on the service.')).toBe('Google CrUX Chrome UX Report 403 Permission denied on the service');
    expect(painSearch('Как починить: новые фирмы Флориды: файлы штата — сервер штата: Received unexpected SFTP session termination')).toBe('Received unexpected SFTP session termination');
    for (const ours of ['чтение входящих · США — Command failed', 'запас лидов для писем США — можно написать первым письмом только 5 (порог 20)', 'лента заказов useme — HTTP 403', 'застой: Ревизор: перепроверить рынки — 3 раза подряд без толку: «You exceeded your current quota for this model»'])
      expect(painSearch(`Как починить: ${ours}`)).toBeNull();
  });

  it('the same trouble on other dates is the same question', () => {
    const q = (days: string) => painQuestion('суда', `PortWatch: ${days}: Too many requests.`);
    expect(q('2026-11-24…2026-12-16')).toBe(q('2026-12-01…2026-12-23'));
  });

  it('the card says what was found and where', () => {
    const card = ownerCard({ label: 'трафик', hours: 50, heavy: false, error: '403', hint: 'включи API', questionId: 4, fix: { title: 'Enable the CrUX API', summary: '', url: 'https://developers.google.com/web/tools/chrome-user-experience-report/api/guides/getting-started' } });
    expect(card.title).toBe('Висит 50 ч: трафик');
    expect(card.body).toContain('система нашла: Enable the CrUX API (https://developers.google.com/');
  });
});
