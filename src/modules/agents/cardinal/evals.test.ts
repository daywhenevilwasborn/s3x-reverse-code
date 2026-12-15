import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { agentsContract } from '../contract';
import { calibrationBins, qualityEvals } from './evals';

let app: TestApp;
afterEach(() => app?.close());

const at = (local: string): string => new Date(local).toISOString();

describe('the quality screen: «Оценка» (2026-12-13)', () => {
  it('puts each probability in its fifth and keeps empty fifths for the scale', () => {
    const bins = calibrationBins([
      { p: 0.05, truth: 0 },
      { p: 0.1, truth: 1 },
      { p: 0.75, truth: 1 },
      { p: 1, truth: 1 },
    ]);
    expect(bins).toHaveLength(5);
    expect(bins[0]).toMatchObject({ n: 2, was: 0.5 });
    expect(bins[0]!.said).toBeCloseTo(0.075);
    expect(bins[2]!.n).toBe(0);
    expect(bins[3]).toMatchObject({ n: 1, said: 0.75, was: 1 });
    expect(bins[4]).toMatchObject({ n: 1, was: 1 }); // p = 1 lands in the last fifth, not past it
  });

  it('is empty, not broken, on a base without the habitat and without reviews', () => {
    app = createTestApp({ now: '2026-12-13T12:00:00', modules: ['agents'] });
    const e = qualityEvals(app.ctx.db, at('2026-11-30T00:00:00'));
    expect(e.exams).toEqual([]);
    expect(e.calibration).toBeNull();
    expect(e.misses).toEqual([]);
    expect(e.checks).toEqual([]);
    expect(e.reviews).toBeNull();
    expect(e.gate.pair).toBe(0.8);
  });

  it('scores every exam run like the habitat, finds the newest run’s misses with the key’s reason, and each check’s precision', async () => {
    app = createTestApp({ now: '2026-12-13T12:00:00', modules: ['agents', 'habitat'] });
    const db = app.ctx.db;
    const item = db.prepare("INSERT INTO habitat_exam_items (domain, ref_id, truth, created_at, set_no) VALUES ('letter', ?, ?, ?, 2) RETURNING id");
    const ids = [1, 2, 3, 4].map((ref, i) => (item.get(ref, i < 2 ? 1 : 0, at('2026-12-11T00:00:00')) as { id: number }).id);
    const run = db.prepare("INSERT INTO habitat_exam_runs (started_at, finished_at, status, total, done, set_no) VALUES (?, ?, 'done', 8, 8, 2) RETURNING id");
    const answer = db.prepare('INSERT INTO habitat_exam_answers (run_id, item_id, key, p, reason, model, at) VALUES (?, ?, ?, ?, ?, ?, ?)');
    const first = (run.get(at('2026-12-05T01:00:00'), at('2026-12-05T01:30:00')) as { id: number }).id;
    const second = (run.get(at('2026-12-12T01:00:00'), at('2026-12-12T01:30:00')) as { id: number }).id;
    // first run: the pair right on 2 of 4
    for (const [i, p] of [0.8, 0.2, 0.7, 0.3].entries()) {
      answer.run(first, ids[i], 'llivel', p, '', 'm', at('2026-12-05T01:10:00'));
      answer.run(first, ids[i], 'eye', p, '', 'm', at('2026-12-05T01:10:00'));
    }
    // second run: right on 3 of 4, the miss is item 3 (truth «нет», both said «да»); one key stayed silent on item 4
    answer.run(second, ids[0], 'llivel', 0.9, '', 'm', at('2026-12-12T01:10:00'));
    answer.run(second, ids[0], 'eye', 0.8, '', 'm', at('2026-12-12T01:10:00'));
    answer.run(second, ids[1], 'llivel', 0.7, '', 'm', at('2026-12-12T01:10:00'));
    answer.run(second, ids[1], 'eye', 0.6, '', 'm', at('2026-12-12T01:10:00'));
    answer.run(second, ids[2], 'llivel', 0.6, 'тон спокойный', 'm', at('2026-12-12T01:10:00'));
    answer.run(second, ids[2], 'eye', 0.9, 'письмо   конкретное,\nцифры на месте', 'm', at('2026-12-12T01:10:00'));
    answer.run(second, ids[3], 'llivel', 0.1, '', 'm', at('2026-12-12T01:10:00'));
    answer.run(second, ids[3], 'eye', null, '', '', at('2026-12-12T01:10:00'));

    // letter checks: «почти копия» upheld twice (taken off by a reviewer) and overruled once (released over it)
    const letter = db.prepare("INSERT INTO agent_outbox (region, lead_id, to_addr, subject, body, status, issues, error, overridden, created_at) VALUES ('us', ?, ?, 's', 'b', ?, ?, ?, ?, ?)");
    letter.run(1, 'a@example.com', 'skipped', 'почти копия письма #2 (85 % совпадает)', 'снято Лливель: копия', '', at('2026-12-10T10:00:00'));
    letter.run(2, 'b@example.com', 'skipped', 'почти копия письма #5 (90 % совпадает)', '', '', at('2026-12-10T11:00:00'));
    letter.run(3, 'c@example.com', 'sent', '', '', 'почти копия письма #7 (81 % совпадает)', at('2026-12-10T12:00:00'));
    letter.run(4, 'd@example.com', 'skipped', 'не стоит письма: только «нет онлайн-записи»', 'unsubscribed', '', at('2026-12-10T13:00:00')); // the system’s own skip

    const e = qualityEvals(db, at('2026-11-30T00:00:00'));
    expect(e.exams.map((x) => x.run)).toEqual([first, second]); // oldest first, for the line
    expect(e.exams[0]).toMatchObject({ set: 2, n: 4, pair: 0.5, silent: 0, asked: 4 });
    expect(e.exams[1]).toMatchObject({ n: 3, silent: 1, asked: 4, eye: 2 / 3, llivel: 3 / 4 });
    expect(e.exams[1]!.pair).toBeCloseTo(2 / 3); // items 1, 2 right, item 3 wrong; item 4 not both
    expect(e.calibration?.run).toBe(second);
    expect(e.calibration?.n).toBe(3);
    expect(e.misses).toHaveLength(1);
    expect(e.misses[0]).toMatchObject({ domain: 'letter', truth: 0, reason: 'письмо конкретное, цифры на месте' });
    expect(e.misses[0]!.p).toBeCloseTo(0.75);

    const copy = e.checks.find((c) => c.kind.startsWith('почти копия'))!;
    expect(copy).toMatchObject({ upheld: 2, overruled: 1, doubtful: false });
    expect(copy.precision).toBeCloseTo(2 / 3);
    expect(e.checks.some((c) => c.kind.startsWith('не стоит письма'))).toBe(false); // skipped by the system, not a reviewer

    // a run with the habitat's own summary: its numbers win, so «Среда» and this screen agree
    const own = JSON.stringify({ pair: { n: 24, agree: 0.83, brier: 0.14 }, keys: { llivel: { n: 24, agree: 0.79, brier: 0.17 }, eye: { n: 24, agree: 0.88, brier: 0.12 } }, domains: {}, models: {} });
    db.prepare("INSERT INTO habitat_exam_runs (started_at, finished_at, status, total, done, set_no, summary) VALUES (?, ?, 'done', 48, 48, 2, ?)").run(at('2026-12-13T01:00:00'), at('2026-12-13T01:30:00'), own);
    const later = qualityEvals(db, at('2026-11-30T00:00:00'));
    expect(later.exams.at(-1)).toMatchObject({ n: 24, pair: 0.83, brier: 0.14, llivel: 0.79, eye: 0.88, asked: 24, silent: 0 });
    expect(later.calibration?.run).toBe(second); // calibration needs the answers: the newest run that has them

    // and the screen gets it with the rest of the report
    const report = await app.client(agentsContract).quality({ days: 14 });
    expect(report.evals.exams).toHaveLength(3);
  });
});
