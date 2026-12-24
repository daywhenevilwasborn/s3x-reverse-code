import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { runTool } from '@main/testing/tools';
import { agentsService } from '../services';
import { applyReview, authorOf, codeReviewTick, DIFF_CAP, notesOnly, queueReview, readVerdict, REVIEW_SLUG, reviewRecipe, reviewStats, syncCommits, type Commit, type Git } from './code-review';
import { dayReflection, reflectionText } from '../cardinal/reflection';

let app: TestApp;
afterEach(() => app?.close());

const sha = (n: number): string => n.toString(16).padStart(4, '0').padEnd(40, 'a');

/** A repository in memory: commits newest first, each with its files and diff. */
function fakeGit(): Git & { add(n: number, subject: string, files: string[], diff?: string, coauthors?: string): void } {
  const list: (Commit & { files: string[]; diff: string })[] = [];
  return {
    add(n, subject, files, diff = `diff --git a/${files[0]} b/${files[0]}\n+const x = 1;`, coauthors = 'Claude Opus 5.5 <noreply@anthropic.com>') {
      list.unshift({ sha: sha(n), at: `2026-12-12T0${Math.min(9, n % 10)}:00:00+01:00`, author: 'Lelouch', subject, coauthors, files, diff });
    },
    log: async (limit) => list.slice(0, limit),
    files: async (s) => list.find((c) => c.sha === s)?.files ?? [],
    show: async (s) => list.find((c) => c.sha === s)?.diff ?? '',
  };
}

const reviewerTask = (app: TestApp) =>
  app.ctx.db.prepare("SELECT t.id, t.title, t.kind, t.status FROM agent_tasks t JOIN agents a ON a.id = t.agent_id WHERE a.slug = ? ORDER BY t.id").all(REVIEW_SLUG) as { id: number; title: string; kind: string; status: string }[];

describe('code reviews: the Eye looks at every commit (2026-12-12, plan 04 §3.1)', () => {
  it('is off by default: commits go into the journal as baseline and no task is made', async () => {
    app = createTestApp({ now: '2026-12-12T10:00:00', modules: ['agents'] });
    const svc = agentsService(app.ctx);
    const git = fakeGit();
    git.add(1, 'before', ['src/a.ts']);
    expect(await codeReviewTick(app.ctx, svc, git)).toBeNull();
    git.add(2, 'after', ['src/b.ts']);
    expect(await codeReviewTick(app.ctx, svc, git)).toBeNull();
    expect(app.ctx.db.prepare("SELECT COUNT(*) AS n FROM code_reviews WHERE status = 'baseline'").get()).toEqual({ n: 2 });
    expect(reviewerTask(app)).toEqual([]);
  });

  it('starts from now: the commits already there are baseline, the next ones wait for a review', async () => {
    app = createTestApp({ now: '2026-12-12T10:00:00', modules: ['agents'] });
    const git = fakeGit();
    git.add(1, 'old work', ['src/a.ts']);
    git.add(2, 'old notes', ['HANDOFF.md']);
    expect(await syncCommits(app.ctx.db, git, app.clock.now())).toBe(0);
    git.add(3, 'new check', ['src/b.ts'], undefined, '');
    expect(await syncCommits(app.ctx.db, git, app.clock.now())).toBe(1);
    expect(await syncCommits(app.ctx.db, git, app.clock.now())).toBe(0); // seen once
    const rows = app.ctx.db.prepare('SELECT sha, status, author FROM code_reviews ORDER BY committed_at').all() as { sha: string; status: string; author: string }[];
    expect(rows.map((r) => r.status)).toEqual(['baseline', 'baseline', 'new']);
    expect(rows[2]?.author).toBe('Lelouch'); // no Claude co-author: the owner's own commit
    expect(authorOf({ author: 'Lelouch', coauthors: 'Claude Opus 5.5 <noreply@anthropic.com>' })).toBe('Лливель');
    expect(notesOnly(['HANDOFF.md', 'docs/x.MD'])).toBe(true);
    expect(notesOnly(['HANDOFF.md', 'src/a.ts'])).toBe(false);
    expect(notesOnly([])).toBe(false);
  });

  it('gives the reviewer one commit at a time, skips notes-only commits, and leaves a commit after three failed tasks', async () => {
    app = createTestApp({ now: '2026-12-12T10:00:00', modules: ['agents'] });
    const svc = agentsService(app.ctx);
    app.ctx.settings.update('reverse', { codeReview: true });
    const git = fakeGit();
    git.add(1, 'before', ['src/a.ts']);
    await syncCommits(app.ctx.db, git, app.clock.now());
    git.add(2, 'HANDOFF line', ['HANDOFF.md']);
    git.add(3, 'Checks quote the sentence', ['src/modules/leads/presend.ts']);
    git.add(4, 'Second change', ['src/b.ts']);
    const first = await codeReviewTick(app.ctx, svc, git);
    expect(first).not.toBeNull();
    expect(reviewerTask(app)).toMatchObject([{ title: `Проверка коммита ${sha(3).slice(0, 7)}: Checks quote the sentence`, kind: 'code', status: 'queued' }]);
    expect(app.ctx.db.prepare('SELECT status FROM code_reviews WHERE sha = ?').get(sha(2))).toEqual({ status: 'skipped' });
    expect(await queueReview(app.ctx, svc, git)).toBeNull(); // one waits already
    // the task fails three times: the commit is left as unclear and the next one goes
    for (let i = 0; i < 2; i += 1) {
      app.ctx.db.prepare("UPDATE agent_tasks SET status = 'failed'").run();
      expect(await queueReview(app.ctx, svc, git)).not.toBeNull();
    }
    app.ctx.db.prepare("UPDATE agent_tasks SET status = 'failed'").run();
    await queueReview(app.ctx, svc, git);
    expect(app.ctx.db.prepare('SELECT status, summary FROM code_reviews WHERE sha = ?').get(sha(3))).toEqual({ status: 'unclear', summary: 'проверка не удалась 3 раза подряд' });
    expect(reviewerTask(app).at(-1)?.title).toContain(sha(4).slice(0, 7));
    // switched off by the owner: nothing more
    app.ctx.settings.update('reverse', { codeReview: false });
    git.add(5, 'Third', ['src/c.ts']);
    expect(await codeReviewTick(app.ctx, svc, git)).toBeNull();
    expect(app.ctx.db.prepare('SELECT status FROM code_reviews WHERE sha = ?').get(sha(5))).toEqual({ status: 'baseline' }); // no backlog when switched on again
  });

  it('shows the reviewer the diff (cut when huge) and asks for a strict verdict', async () => {
    app = createTestApp({ now: '2026-12-12T10:00:00', modules: ['agents'] });
    const svc = agentsService(app.ctx);
    app.ctx.settings.update('reverse', { codeReview: true });
    const git = fakeGit();
    git.add(9, 'before the journal', ['src/z.ts']);
    await syncCommits(app.ctx.db, git, app.clock.now());
    git.add(1, 'Huge', ['src/a.ts'], `diff --git a/src/a.ts\n${'+x\n'.repeat(DIFF_CAP)}`);
    await codeReviewTick(app.ctx, svc, git);
    const task = reviewerTask(app)[0]!;
    const notes: string[] = [];
    const r = await reviewRecipe(app.ctx, task.title, git, (_k, t) => notes.push(t));
    expect(r.ask).toMatch(/verdict/);
    expect(r.ask).toMatch(/Не пиши о стиле/);
    expect(r.evidence).toContain(`КОММИТ ${sha(1)}`);
    expect(r.evidence).toContain('дальше обрезано');
    expect(r.evidence.length).toBeLessThan(DIFF_CAP + 2000);
    expect(notes[0]).toMatch(/обрезано/);
    expect((await reviewRecipe(app.ctx, task.title, null, () => {})).final).toMatch(/нет папки/);
    expect((await reviewRecipe(app.ctx, 'Проверка коммита 0000000: x', git, () => {})).final).toMatch(/не нашла/);
  });

  it('reads the verdict strictly: ok only without findings, findings make it issues, anything else is unclear', () => {
    expect(readVerdict('```json\n{"verdict": "ok", "findings": [], "summary": "чисто"}\n```')).toEqual({ status: 'ok', findings: [], summary: 'чисто' });
    const v = readVerdict('Вот: {"verdict": "ok", "findings": [{"file": "src/a.ts", "line": "12", "severity": "bug", "problem": "условие перевёрнуто"}, {"file": "x", "problem": ""}]}');
    expect(v.status).toBe('issues'); // «ok» with a finding is not ok
    expect(v.findings).toEqual([{ file: 'src/a.ts', line: 12, severity: 'bug', problem: 'условие перевёрнуто' }]);
    expect(readVerdict('{"verdict": "issues", "findings": []}').status).toBe('unclear');
    expect(readVerdict('не знаю').status).toBe('unclear');
  });

  it('writes the verdict, queues the next commit, and the morning summary and MCP tell what was found', async () => {
    app = createTestApp({ now: '2026-12-12T10:00:00', modules: ['agents'] });
    const svc = agentsService(app.ctx);
    app.ctx.settings.update('reverse', { codeReview: true });
    const git = fakeGit();
    git.add(9, 'before the journal', ['src/z.ts']);
    await syncCommits(app.ctx.db, git, app.clock.now());
    git.add(1, 'First', ['src/a.ts']);
    git.add(2, 'Second', ['src/b.ts']);
    await codeReviewTick(app.ctx, svc, git);
    const t1 = reviewerTask(app)[0]!;
    app.ctx.db.prepare("UPDATE agent_tasks SET status = 'done' WHERE id = ?").run(t1.id);
    const lines = await applyReview(app.ctx, svc, t1.id, t1.title, '```json\n{"verdict": "issues", "findings": [{"file": "src/a.ts", "line": 3, "severity": "bug", "problem": "\\\\b рядом с кириллицей не срабатывает"}], "summary": "регулярка"}\n```', git);
    expect(lines[0]).toMatch(/замечаний 1 \(точно сломано: 1\)/);
    expect(lines[1]).toMatch(/следующий коммит — задача #\d+/);
    const t2 = reviewerTask(app)[1]!;
    expect(t2.title).toContain(sha(2).slice(0, 7));
    app.ctx.db.prepare("UPDATE agent_tasks SET status = 'done' WHERE id = ?").run(t2.id);
    await applyReview(app.ctx, svc, t2.id, t2.title, '{"verdict": "ok", "findings": [], "summary": "ок"}', git);

    expect(reviewStats(app.ctx.db, '2026-12-11T00:00:00')).toMatchObject({ reviewed: 2, issues: 1, bugs: 1, unclear: 0, waiting: 0, latest: [{ sha: sha(1).slice(0, 7), n: 1 }] });
    expect(app.ctx.db.prepare("SELECT COUNT(*) AS n FROM activity WHERE kind = 'code.issues'").get()).toEqual({ n: 1 });
    const text = reflectionText(dayReflection(app.ctx, svc, new Date('2026-12-12T12:00:00')), '2026-12-12T12:00:00');
    expect(text).toMatch(/Глаз проверил 2 коммита REVERSE: с замечаниями 1 \(50%\), точно сломано в 1/);
    expect(text).toMatch(/замечания Глаза ждут терминала/);

    const mcp = runTool(app.ctx, 'code_reviews', { status: 'issues' }) as { counts: Record<string, number>; commits: { sha: string; verdict: string; findings: { line: number }[] }[] };
    expect(mcp.counts).toMatchObject({ ок: 1, замечания: 1 });
    expect(mcp.commits).toMatchObject([{ sha: sha(1).slice(0, 7), verdict: 'замечания', findings: [{ line: 3 }] }]);
  });
});
