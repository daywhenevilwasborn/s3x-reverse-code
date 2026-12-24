import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { painPass } from './pain-steps';
import { changeProblem, diffProblem, FORBIDDEN_PATH, nightWindow, parseFix, parseReview, repairable, Repairs } from './repair';
import { repairPass, reviewsFolder } from './repair-steps';
import { realWorld, type RepairWorld } from './repair-world';

let app: TestApp;
afterEach(() => app?.close());

const hours = (n: number) => app.clock.advanceMinutes(n * 60);
const SHA = 'a'.repeat(40);
const SHA2 = 'b'.repeat(40);

/** A made-up world: every outside step answers as told and is written down. */
function fakeWorld(o: { fix?: string; files?: string[]; lines?: number; checks?: boolean; review?: string; head?: string; mainReady?: boolean } = {}) {
  const did: string[] = [];
  const w: RepairWorld = {
    prepare: async (id) => (did.push(`prepare ${id}`), { dir: `D:/x/${id}`, branch: `repair/${id}`, base: SHA }),
    fix: async () => (did.push('fix'), o.fix ?? 'правлю…\n{"fixed": true, "cause": "таймаут 5 с мал для медленного ответа", "summary": "таймаут 20 с + тест", "owner": ""}'),
    changes: async () => ({ files: o.files ?? ['src/modules/leads/site-work.ts', 'src/modules/leads/site-work.test.ts'], lines: o.lines ?? 24, diff: '+ timeout: 20_000' }),
    check: async () => (did.push('check'), { ok: o.checks ?? true, report: 'типы: ок; линтер: ок; тесты: ок (1200 passed)' }),
    commit: async () => (did.push('commit'), SHA2),
    review: async () => (did.push('review'), o.review ?? '{"verdict": "ok", "note": "чинит причину, тест ловит"}'),
    main: async () => ({ ready: o.mainReady ?? true, head: o.head ?? SHA, why: o.mainReady === false ? 'чужая работа' : '' }),
    rebase: async () => (did.push('rebase'), true),
    merge: async () => (did.push('merge'), SHA2),
    revert: async (sha) => (did.push(`revert ${sha.slice(0, 3)}`), 'c'.repeat(40)),
    install: () => void did.push('install'),
    cleanup: async (dir) => void did.push(`cleanup ${dir}`),
    notify: (line) => void did.push(`notify ${line}`),
  };
  return { w, did };
}

/** a code trouble that hangs long enough: broken, searched by the system, 5 hours later */
function codeTrouble(): void {
  app.ctx.health.fail('leads.screening', 'проверка сайтов лидов', { error: 'TypeError: cannot read properties of undefined (reading "url")', hint: '' });
  hours(3);
  painPass(app.ctx, false);
  hours(2);
}

const status = (id = 1) => new Repairs(app.ctx.db, () => app.ctx.clock.now()).get(id);

describe('the Repairer: what it may take and keep', () => {
  it('takes code troubles only: no keys, passwords, guards, mail or backups', () => {
    const base = { job: 'leads.screening', error: 'TypeError', hint: '', level: 'system' as const, hours: 5, heavy: false };
    expect(repairable(base)).toBe(true);
    expect(repairable({ ...base, hours: 3 })).toBe(false);
    expect(repairable({ ...base, level: 'job' })).toBe(false);
    expect(repairable({ ...base, error: 'Google не пускает ключ (403)' })).toBe(false);
    expect(repairable({ ...base, error: 'Useme не пустил к страницам' })).toBe(false);
    expect(repairable({ ...base, error: 'ассистент упёрся в лимит (gemini-search: You exceeded your current quota)' })).toBe(false);
    expect(repairable({ ...base, job: 'mail.us' })).toBe(false);
    expect(repairable({ ...base, job: 'leads.supply.us' })).toBe(false);
    expect(repairable({ ...base, heavy: true })).toBe(false);
  });

  it('keeps a change small and away from the protections', () => {
    expect(changeProblem(['src/modules/leads/x.ts'], 20)).toBeNull();
    expect(changeProblem([], 0)).toContain('ничего');
    expect(changeProblem(['src/shared/secrets.ts'], 2)).toContain('запретные');
    expect(changeProblem(['package.json'], 2)).toContain('запретные');
    expect(changeProblem(['electron-builder.yml'], 2)).toContain('запретные');
    expect(changeProblem(['src/modules/agents/migrations/012_x.sql'], 2)).toContain('запретные');
    expect(changeProblem(['src/modules/agents/migrations/037_new.sql'], 2)).toBeNull();
    expect(changeProblem(['a.ts'], 900)).toContain('большая');
    // 23.12: the confirmations, the Altar, the trust ladder, the mail and the Repairer's own rules are off limits too
    for (const f of ['src/main/core/actions.ts', 'src/modules/agents/owner-desk.ts', 'src/modules/agents/cardinal/trust.ts', 'src/modules/agents/cardinal/repair.ts', 'src/modules/agents/mail/outbox.ts', 'src/modules/agents/mail/mailboxes.ts', 'src/modules/agents/proposals.ts', 'src/modules/leads/presend.ts', 'src/shared/settings.ts', 'src/main/index.ts'])
      expect(changeProblem([f], 2)).toContain('запретные');
  });

  it('reads the diff: a migration that exists, a test that shrinks, a line that names a protection (23.12)', () => {
    const file = (path: string, lines: string, created = false) =>
      `diff --git a/${path} b/${path}\n${created ? 'new file mode 100644\n' : ''}index 1..2 100644\n--- a/${path}\n+++ b/${path}\n@@ -1,3 +1,3 @@\n${lines}\n`;
    expect(diffProblem(file('src/modules/finder/search.ts', ' a\n-const x = 1;\n+const x = 2;'))).toBeNull();
    expect(diffProblem(file('src/modules/agents/migrations/040_x.sql', '-ALTER TABLE a;\n+ALTER TABLE b;'))).toContain('готовая миграция');
    expect(diffProblem(file('src/modules/agents/migrations/041_new.sql', '+CREATE TABLE c (id INTEGER);', true))).toBeNull();
    expect(diffProblem(file('src/modules/finder/search.test.ts', '-    expect(x).toBe(2);\n+    expect(x).toBeDefined();'))).toContain('из теста убраны строки');
    expect(diffProblem(file('src/modules/finder/search.test.ts', '+    expect(y).toBe(3);'))).toBeNull();
    expect(diffProblem(file('src/main/web/page.ts', '-  let current = await assertPublicUrl(raw, resolve);\n+  let current = new URL(raw);'))).toContain('assertPublicUrl');
    expect(changeProblem(['src/main/web/page.ts'], 2, file('src/main/web/page.ts', '-  outbound: true,\n+  outbound: false,'))).toContain('outbound');
    expect(diffProblem(file('src/modules/leads/site-check.ts', '-    if (literallyPrivate(target) && target.host !== home) {\n+    if (false) {'))).toContain('literallyPrivate');
    expect(diffProblem(file('src/main/web/page.ts', '-  const { res, url } = await openPublic(http, raw, headers);\n+  const res = await http(raw);'))).toContain('openPublic');
    // the rules themselves moved out of the agents' folder on 24.12 and stay out of a repair's reach
    for (const path of ['src/main/web/public-address.ts', 'src/main/web/public-fetch.ts', 'src/main/web/open.ts', 'src/main/web/within-time.ts', 'src/shared/fix-offers.ts', '.npmrc', '.github/workflows/ci.yml']) expect(FORBIDDEN_PATH.test(path), path).toBe(true);
    expect(FORBIDDEN_PATH.test('src/main/web/search.ts')).toBe(false);
  });

  it('reads the answers; a broken one never counts as fixed or ok', () => {
    expect(parseFix('…\n{"fixed": true, "cause": "c", "summary": "s", "owner": ""}')).toMatchObject({ fixed: true, cause: 'c' });
    expect(parseFix('не знаю').fixed).toBe(false);
    expect(parseReview('{"verdict": "ok", "note": "n"}').verdict).toBe('ok');
    expect(parseReview('выглядит нормально').verdict).toBe('bad');
    expect(nightWindow(new Date('2026-12-18T04:00:00'))).toBe(true);
    expect(nightWindow(new Date('2026-12-18T14:00:00'))).toBe(false);
  });
});

describe('the Repairer: its git', () => {
  it('sees the change and commits it, the linked node_modules stays out', async () => {
    const root = mkdtempSync(join(tmpdir(), 'repair-git-'));
    const repo = join(root, 'repo');
    const link = join(repo, 'node_modules');
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', windowsHide: true, stdio: 'pipe' }).trim();
    try {
      mkdirSync(repo);
      mkdirSync(join(root, 'deps', 'pkg'), { recursive: true });
      writeFileSync(join(root, 'deps', 'pkg', 'index.js'), 'x');
      git('init', '-q');
      git('config', 'user.name', 'test');
      git('config', 'user.email', 'test@example.com');
      writeFileSync(join(repo, '.gitignore'), 'node_modules/\n');
      writeFileSync(join(repo, 'a.ts'), 'one\n');
      git('add', '-A');
      git('commit', '-q', '-m', 'base');
      const base = git('rev-parse', 'HEAD');
      symlinkSync(join(root, 'deps'), link, 'junction');
      writeFileSync(join(repo, 'a.ts'), 'two\n');
      writeFileSync(join(repo, 'b.ts'), 'new\n');

      const w = realWorld(repo);
      expect(await w.changes(repo, base)).toMatchObject({ files: ['a.ts', 'b.ts'], lines: 3 });
      await w.commit(repo, 'fix');
      expect(git('show', '--name-only', '--format=', 'HEAD').split('\n')).toEqual(['a.ts', 'b.ts']);
    } finally {
      rmSync(link, { force: true, recursive: true });
      rmSync(root, { force: true, recursive: true });
    }
  }, 30_000); // a dozen real git processes: a second alone, over 5 s while both engines' suites run side by side
});

describe('the Repairer: the whole way', () => {
  it('queues, fixes, checks, gets the second look and waits for the night; installs then', async () => {
    app = createTestApp({ now: '2026-12-17T08:00:00' });
    codeTrouble();
    const { w, did } = fakeWorld();
    await repairPass(app.ctx, false, 0, w);
    expect(status()).toMatchObject({ status: 'ready', commit_sha: SHA2, review_verdict: 'ok', cause: 'таймаут 5 с мал для медленного ответа' });
    expect(did.filter((d) => !d.startsWith('notify'))).toEqual(['prepare 1', 'fix', 'check', 'review', 'commit']);
    expect(did.some((d) => d.includes('готов'))).toBe(true);

    // day: nothing is installed
    await repairPass(app.ctx, false, 0, w);
    expect(status()?.status).toBe('ready');
    // night: main is where the repair started → merged and installed, no rebase
    app.clock.set('2026-12-18T03:30:00');
    await repairPass(app.ctx, false, 0, w);
    expect(status()?.status).toBe('installing');
    expect(did).toContain('merge');
    expect(did).toContain('install');
    expect(did).not.toContain('rebase');
    // REVERSE started again after the install → installed, waits for the terminal
    await repairPass(app.ctx, false, app.ctx.clock.now().getTime() + 60_000, w);
    expect(status()?.status).toBe('installed');
  });

  it('main moved during the day: the repair goes on top of it and is checked again', async () => {
    app = createTestApp({ now: '2026-12-17T08:00:00' });
    codeTrouble();
    const { w, did } = fakeWorld({ head: 'd'.repeat(40) });
    await repairPass(app.ctx, false, 0, w);
    app.clock.set('2026-12-18T03:30:00');
    await repairPass(app.ctx, false, 0, w);
    expect(did.filter((d) => ['rebase', 'check', 'merge'].includes(d))).toEqual(['check', 'rebase', 'check', 'merge']);
    expect(status()?.status).toBe('installing');
  });

  it('waits while somebody works in the main copy', async () => {
    app = createTestApp({ now: '2026-12-17T08:00:00' });
    codeTrouble();
    const { w, did } = fakeWorld({ mainReady: false });
    await repairPass(app.ctx, false, 0, w);
    app.clock.set('2026-12-18T03:30:00');
    await repairPass(app.ctx, false, 0, w);
    expect(status()?.status).toBe('ready');
    expect(did).not.toContain('merge');
  });

  it('stops at red checks, at the second look and when the cause is not in the code', async () => {
    app = createTestApp({ now: '2026-12-17T08:00:00' });
    codeTrouble();
    await repairPass(app.ctx, false, 0, fakeWorld({ checks: false }).w);
    expect(status()?.status).toBe('failed');

    app.close();
    app = createTestApp({ now: '2026-12-17T08:00:00' });
    codeTrouble();
    await repairPass(app.ctx, false, 0, fakeWorld({ review: '{"verdict": "bad", "note": "глушит исключение вместо причины"}' }).w);
    expect(status()?.status).toBe('rejected');
    expect(new Repairs(app.ctx.db, () => app.ctx.clock.now()).lessons()[0]).toContain('глушит исключение');

    app.close();
    app = createTestApp({ now: '2026-12-17T08:00:00' });
    codeTrouble();
    await repairPass(app.ctx, false, 0, fakeWorld({ fix: '{"fixed": false, "cause": "сайт сменил разметку", "summary": "", "owner": "нужен новый адрес ленты"}' }).w);
    expect(status()?.status).toBe('nofix');

    app.close();
    app = createTestApp({ now: '2026-12-17T08:00:00' });
    codeTrouble();
    await repairPass(app.ctx, false, 0, fakeWorld({ files: ['src/shared/secrets.ts'] }).w);
    expect(status()?.status).toBe('rejected');
  });

  it('the terminal says bad: an installed repair is reverted and the lesson kept', async () => {
    app = createTestApp({ now: '2026-12-17T08:00:00' });
    codeTrouble();
    const { w, did } = fakeWorld();
    await repairPass(app.ctx, false, 0, w);
    app.clock.set('2026-12-18T03:30:00');
    await repairPass(app.ctx, false, 0, w);
    await repairPass(app.ctx, false, app.ctx.clock.now().getTime() + 60_000, w);
    expect(status()?.status).toBe('installed');

    mkdirSync(reviewsFolder(app.ctx), { recursive: true });
    writeFileSync(join(reviewsFolder(app.ctx), '1-x.json'), JSON.stringify({ id: 1, verdict: 'bad', by: 'Лливель', note: 'таймаут спрятал медленный сайт', lesson: 'не лечить таймаутом то, что медленно по вине сайта' }));
    await repairPass(app.ctx, false, 0, w);
    expect(status()).toMatchObject({ status: 'reverted', eye_verdict: 'bad', eye_by: 'Лливель' });
    expect(did).toContain(`revert ${SHA2.slice(0, 3)}`);
    expect(new Repairs(app.ctx.db, () => app.ctx.clock.now()).lessons()).toContain('не лечить таймаутом то, что медленно по вине сайта');
  });

  it('no more than two a day, one at a time; off or in «Тишина» it takes nothing', async () => {
    app = createTestApp({ now: '2026-12-17T08:00:00' });
    codeTrouble();
    const { w } = fakeWorld();
    await repairPass(app.ctx, true, 0, w);
    expect(status()).toBeUndefined();
    const repairs = new Repairs(app.ctx.db, () => app.ctx.clock.now());
    repairs.queue({ id: 900, job: 'x', label: 'x', error: '' });
    repairs.queue({ id: 901, job: 'y', label: 'y', error: '' });
    repairs.set(1, { status: 'failed' });
    repairs.set(2, { status: 'failed' });
    await repairPass(app.ctx, false, 0, w);
    expect(status(3)).toBeUndefined();
  });
});
