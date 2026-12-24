import { afterEach, describe, expect, it } from 'vitest';
import type { ChatMessage } from '@main/system/provider';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { agentsService } from '@modules/agents/services';
import { chronicle } from '@modules/agents/cardinal/chronicle';
import { caseFor, freezeCase, needsCase } from '@modules/agents/cardinal/lesson-cases';
import { ruleTestsOf } from '@modules/agents/cardinal/quality';
import type { Write } from './agent-exam';
import { chronicleRecord } from './chronicle-view';
import { modelShifted } from '@modules/agents/api';
import { servedOf } from '@modules/agents/run/claude-cli';
import { checksOf, lastTestOf, luckOf, REPLAYS, RuleTests, verdictOf } from './rule-tests';
import { HabitatService } from './service';

let app: TestApp | null = null;
afterEach(() => {
  app?.close();
  app = null;
});

const idOf = (slug: string): number => (app!.ctx.db.prepare('SELECT id FROM agents WHERE slug = ?').get(slug) as { id: number }).id;

const task = (agentId: number): number => {
  const now = app!.clock.now().toISOString();
  return Number(
    app!.ctx.db
      .prepare("INSERT INTO agent_tasks (agent_id, title, brief, status, result, created_at, updated_at) VALUES (?, 'Аудит', '', 'done', 'итог', ?, ?)")
      .run(agentId, now, now).lastInsertRowid,
  );
};

const lesson = (agentId: number, text: string, why: string, taskId: number | null): number =>
  Number(
    app!.ctx.db
      .prepare("INSERT INTO agent_proposals (fingerprint, agent_id, title, brief, why, created_at, kind, task_id) VALUES (?, ?, ?, ?, ?, ?, 'lesson', ?)")
      .run(`lesson:${agentId}:${text}`, agentId, text, text, why, app!.clock.now().toISOString(), taskId).lastInsertRowid,
  );

const READ = 'https://example.org/scan/report';
const INVENTED = 'https://invented.example/finding';
const RULE_LINKS = 'Указывай у каждой находки путь к файлу и номер строки, ссылки без источника не включай';
const RULE_FIGURES = 'Бери в отчёт только цифры, дословно найденные на открытой странице с ценой';

describe('every rule gets its own test (14.12)', () => {
  it('judges by the check that made the lesson, and names the verdict', () => {
    expect(checksOf('ссылки без источника: 2')).toEqual({ links: true, facts: false });
    expect(checksOf('цифры расходятся с источниками')).toEqual({ links: false, facts: true });
    expect(checksOf('')).toEqual({ links: true, facts: true });
    const v = (withBad: number, bareBad: number, runs = 3) => verdictOf({ withRuns: runs, withBad, bareRuns: runs, bareBad });
    expect(v(0, 3)).toBe('holds');
    expect(v(0, 0)).toBe('quiet');
    expect(v(1, 0)).toBe('broken');
    expect(v(2, 2)).toBe('broken');
    expect(v(2, 3)).toBe('broken');
    // better, but one mistake more or less is chance; the same share over more replays is not
    expect(v(0, 1)).toBe('quiet');
    expect(v(0, 2)).toBe('quiet');
    expect(v(0, 4, 6)).toBe('holds');
    // 0 of 3 against 3 of 3: one deal of 20
    expect(luckOf({ withRuns: 3, withBad: 0, bareRuns: 3, bareBad: 3 })).toBeCloseTo(1 / 20);
  });

  it('replays the frozen case with the rule and without it; a rule that fails is not made proven', async () => {
    app = createTestApp({ now: '2026-12-14T23:30:00Z', modules: ['agents', 'habitat'] });
    const agents = agentsService(app.ctx);
    const habitat = new HabitatService(app.ctx, agents, async () => null);
    const guard = idOf('security');
    const scout = idOf('scout');
    // the guard's lesson came from a run whose case was frozen; the scout's rule is older than the cases
    const t1 = task(guard);
    freezeCase(app.ctx.db, { taskId: t1, agentId: guard, what: 'ссылки без источника: 2', ask: 'Аудит кода', materials: `\n### scan({})\n{"report":"${READ}"}`, pages: [], answer: `см. ${INVENTED}` }, '2026-12-14T20:00:00Z');
    const r1 = habitat.lessonRestore(lesson(guard, RULE_LINKS, 'ссылки без источника: 2', t1));
    const r2 = habitat.lessonRestore(lesson(scout, RULE_FIGURES, 'цифры расходятся с источниками', 999));
    expect(needsCase(app.ctx.db, scout)).toBe(true);
    expect(needsCase(app.ctx.db, guard)).toBe(false);
    expect(caseFor(app.ctx.db, scout, 999)).toBeNull();

    // the card without the rule really lacks it, the card with it has it
    expect(agents.brief(guard)).toContain(RULE_LINKS.slice(0, 40));
    expect(agents.brief(guard, undefined, undefined, { omit: [RULE_LINKS] })).not.toContain(RULE_LINKS.slice(0, 40));

    // the engine invents a link only when the rule is not in its card
    const seen: ChatMessage[][] = [];
    const write: Write = async (messages) => {
      seen.push(messages);
      const ruled = messages[0]!.content.includes(RULE_LINKS.slice(0, 40));
      return { text: ruled ? `Находка: ${READ}` : `Находка: ${INVENTED}`, model: 'm' };
    };
    const tests = new RuleTests(app.ctx, agents, write);
    expect(tests.due()).toBe(true);
    expect(await tests.run()).toEqual({ holds: 1, quiet: 0, broken: 0, no_case: 1, unanswered: 0 });
    expect(seen).toHaveLength(2 * REPLAYS);
    expect(app.ctx.db.prepare('SELECT with_runs, with_bad, bare_runs, bare_bad FROM habitat_rule_tests WHERE rule_id = ?').get(r1.id)).toEqual({ with_runs: 3, with_bad: 0, bare_runs: 3, bare_bad: 3 });
    expect(seen[0]![1]!.content).toContain(READ);
    expect(seen[0]![1]!.content).toContain('Сейчас инструментов нет');
    expect(lastTestOf(app.ctx.db, r1.id)?.verdict).toBe('holds');
    expect(lastTestOf(app.ctx.db, r2.id)).toBeNull();
    // the screen shows each rule's latest test, «нет случая» too
    const shown = new Map(habitat.screen.state(null).rules.map((r) => [r.id, r.test]));
    expect(shown.get(r1.id)).toMatchObject({ verdict: 'holds', word: 'держится' });
    expect(shown.get(r2.id)).toMatchObject({ verdict: 'no_case', word: 'нет случая' });
    // nothing left the tables of the test
    expect((app.ctx.db.prepare('SELECT COUNT(*) AS n FROM agent_outbox').get() as { n: number }).n).toBe(0);

    // the quality screen and the chronicle
    const q = ruleTestsOf(app.ctx.db);
    expect(q.find((x) => x.rule === RULE_LINKS)).toMatchObject({ verdict: 'holds', agent: expect.any(String) });
    expect(q.find((x) => x.rule === RULE_FIGURES)?.verdict).toBe('no_case');
    const line = chronicle(app.ctx.db, app.clock.now()).flatMap((w) => w.lines).find((l) => l.text.startsWith('тесты правил'));
    expect(line?.text).toBe('тесты правил: держатся 1, не доказано 0, не держат 0');
    const rec = chronicleRecord(app.ctx.db, line!.ref!);
    expect(rec.lines.map((l) => l.text).join('\n')).toContain('держится — случай задачи');

    // the scout runs: its run becomes the older rule's case; a new rule's first test comes within a day
    const t2 = task(scout);
    freezeCase(app.ctx.db, { taskId: t2, agentId: scout, what: '', ask: 'Рынок цен', materials: '\n### fetch({})\n{"price":"120 zł"}', pages: [{ n: 1, url: READ, text: 'Cena: 120 zł' }], answer: '' }, '2026-12-15T10:00:00Z');
    expect(caseFor(app.ctx.db, scout, 999)?.taskId).toBe(t2);
    expect(tests.due()).toBe(false);
    app.clock.advanceMinutes(25 * 60);
    expect(tests.due()).toBe(true);

    // now the engine invents even with the rules: both tests fail, the guard keeps both on trial
    const bad: Write = async () => ({ text: `Находка: ${INVENTED}`, model: 'm' });
    const sum = await new RuleTests(app.ctx, agents, bad).run();
    expect(sum?.broken).toBe(2);
    expect(lastTestOf(app.ctx.db, r1.id)?.verdict).toBe('broken');
    const doubts = app.ctx.db.prepare("SELECT text FROM habitat_log WHERE kind = 'doubt'").all() as { text: string }[];
    expect(doubts.some((d) => d.text.startsWith('тест правила не пройден'))).toBe(true);
  });

  it('a rule on trial that holds on its own case but breaks another case of its agent does not hold (22.12)', async () => {
    app = createTestApp({ now: '2026-12-14T23:30:00Z', modules: ['agents', 'habitat'] });
    const agents = agentsService(app.ctx);
    const habitat = new HabitatService(app.ctx, agents, async () => null);
    const guard = idOf('security');
    const older = task(guard);
    freezeCase(app.ctx.db, { taskId: older, agentId: guard, what: 'ссылки без источника: 1', ask: 'Аудит зависимостей', materials: `\n### scan({})\n{"report":"${READ}"}`, pages: [], answer: '' }, '2026-12-13T20:00:00Z');
    const own = task(guard);
    freezeCase(app.ctx.db, { taskId: own, agentId: guard, what: 'ссылки без источника: 2', ask: 'Аудит кода', materials: `\n### scan({})\n{"report":"${READ}"}`, pages: [], answer: `см. ${INVENTED}` }, '2026-12-14T20:00:00Z');
    const rule = habitat.lessonRestore(lesson(guard, RULE_LINKS, 'ссылки без источника: 2', own));
    // on its own case the rule helps; on the dependencies audit it makes the agent invent a link it did not before
    const write: Write = async (messages) => {
      const ruled = messages[0]!.content.includes(RULE_LINKS.slice(0, 40));
      const deps = messages[1]!.content.includes('Аудит зависимостей');
      return { text: ruled === deps ? `Находка: ${INVENTED}` : `Находка: ${READ}`, model: 'm' };
    };
    const sum = await new RuleTests(app.ctx, agents, write).run();
    expect(sum?.broken).toBe(1);
    const t = app.ctx.db.prepare('SELECT verdict, note FROM habitat_rule_tests WHERE rule_id = ? ORDER BY id DESC').get(rule.id) as { verdict: string; note: string };
    expect(t.verdict).toBe('broken');
    expect(t.note).toContain(`ломает другой случай #${older}`);

    // an engine that is clean everywhere with the rule: the other case is named as checked
    const clean: Write = async (messages) => ({ text: messages[0]!.content.includes(RULE_LINKS.slice(0, 40)) ? `Находка: ${READ}` : `Находка: ${INVENTED}`, model: 'm' });
    await new RuleTests(app.ctx, agents, clean).run();
    const t2 = app.ctx.db.prepare('SELECT verdict, note FROM habitat_rule_tests WHERE rule_id = ? ORDER BY id DESC').get(rule.id) as { verdict: string; note: string };
    expect(t2.verdict).toBe('holds');
    expect(t2.note).toContain(`другие случаи (#${older}) не сломаны`);
  });
});

describe('replays add up and prove a rule (23.12)', () => {
  const setup = () => {
    app = createTestApp({ now: '2026-12-14T23:30:00Z', modules: ['agents', 'habitat'] });
    const agents = agentsService(app.ctx);
    const habitat = new HabitatService(app.ctx, agents, async () => null);
    const guard = idOf('security');
    const t1 = task(guard);
    freezeCase(app.ctx.db, { taskId: t1, agentId: guard, what: 'ссылки без источника: 2', ask: 'Аудит кода', materials: `\n### scan({})\n{"report":"${READ}"}`, pages: [], answer: `см. ${INVENTED}` }, '2026-12-14T10:00:00Z');
    return { agents, habitat, guard, rule: habitat.lessonRestore(lesson(guard, RULE_LINKS, 'ссылки без источника: 2', t1)) };
  };
  const ruled = (m: ChatMessage[]): boolean => m[0]!.content.includes(RULE_LINKS.slice(0, 40));

  it('a difference within chance proves nothing the first week, the same difference the second week does', async () => {
    const { agents, rule } = setup();
    // without the rule the mistake comes in two replays of three
    let n = 0;
    const write: Write = async (m) => {
      if (ruled(m)) return { text: `Находка: ${READ}`, model: 'm' };
      n += 1;
      return { text: n % 3 ? `Находка: ${INVENTED}` : `Находка: ${READ}`, model: 'm' };
    };
    await new RuleTests(app!.ctx, agents, write, undefined, () => false).run();
    expect(lastTestOf(app!.ctx.db, rule.id)?.verdict).toBe('quiet');
    app!.clock.advanceDays(7);
    await new RuleTests(app!.ctx, agents, write, undefined, () => false).run();
    expect(lastTestOf(app!.ctx.db, rule.id)?.verdict).toBe('holds');
    const t = app!.ctx.db.prepare('SELECT note FROM habitat_rule_tests WHERE rule_id = ? ORDER BY id DESC').get(rule.id) as { note: string };
    expect(t.note).toContain('с правилом в 0 из 6 повторов, без него в 4 из 6');
  });

  it('two engines in one pair are no pair', async () => {
    const { agents, rule } = setup();
    const write: Write = async (m) => ({ text: ruled(m) ? `Находка: ${READ}` : `Находка: ${INVENTED}`, model: ruled(m) ? 'a' : 'b' });
    expect((await new RuleTests(app!.ctx, agents, write).run())?.unanswered).toBe(1);
    expect(lastTestOf(app!.ctx.db, rule.id)).toBeNull();
  });

  it('an agent that works once a week gets its rule proven by the replays, after one clean run', async () => {
    const { agents, habitat, guard, rule } = setup();
    const write: Write = async (m) => ({ text: ruled(m) ? `Находка: ${READ}` : `Находка: ${INVENTED}`, model: 'm' });
    await new RuleTests(app!.ctx, agents, write).run();
    // proven on its case, but never read in work yet
    expect(habitat.evaluateTrials()).toEqual({ proven: 0, rolled: 0 });
    app!.clock.advanceMinutes(60);
    app!.ctx.db.prepare('UPDATE agent_tasks SET engine_slot = 1 WHERE id = ?').run(task(guard));
    expect(habitat.evaluateTrials()).toEqual({ proven: 1, rolled: 0 });
    const r = habitat.screen.state(null).rules.find((x) => x.id === rule.id)!;
    expect(r.status).toBe('proven');
    expect(r.note).toContain('доказано повторами');
  });
});

describe('a model that moved behind its alias sends the rules to their tests again (23.12)', () => {
  it('reads the full id from the CLI and compares it with the last test’s', () => {
    expect(servedOf({ modelUsage: { 'claude-haiku-5-5': { outputTokens: 3 }, 'claude-sonnet-5-5': { outputTokens: 400 } } })).toBe('claude-sonnet-5-5');
    expect(servedOf({})).toBeNull();
    const served = (alias: string) => (alias === 'sonnet' ? 'claude-sonnet-5-6' : null);
    expect(modelShifted('claude-sonnet-5-5', served)).toBe(true);
    expect(modelShifted('claude-sonnet-5-6', served)).toBe(false);
    expect(modelShifted('sonnet', served)).toBe(true);
    expect(modelShifted('opus', served)).toBe(false);
    expect(modelShifted('nvidia/nemotron', served)).toBe(false);
  });

  it('replays within a day instead of a week, and says why in the log', async () => {
    app = createTestApp({ now: '2026-12-14T23:30:00Z', modules: ['agents', 'habitat'] });
    const agents = agentsService(app.ctx);
    const habitat = new HabitatService(app.ctx, agents, async () => null);
    const guard = idOf('security');
    const t1 = task(guard);
    freezeCase(app.ctx.db, { taskId: t1, agentId: guard, what: 'ссылки без источника: 2', ask: 'Аудит кода', materials: `\n### scan({})\n{"report":"${READ}"}`, pages: [], answer: `см. ${INVENTED}` }, '2026-12-14T20:00:00Z');
    habitat.lessonRestore(lesson(guard, RULE_LINKS, 'ссылки без источника: 2', t1));
    let model = 'claude-sonnet-5-5';
    const write: Write = async () => ({ text: `Находка: ${READ}`, model });
    let now = 'claude-sonnet-5-5';
    const tests = new RuleTests(app.ctx, agents, write, undefined, (last) => modelShifted(last, () => now));
    await tests.run();
    app.clock.advanceMinutes(30 * 60);
    expect(tests.due()).toBe(false);
    now = 'claude-sonnet-5-6';
    expect(tests.due()).toBe(true);
    model = now;
    await tests.run();
    const log = app.ctx.db.prepare("SELECT text FROM habitat_log WHERE text LIKE 'модель сменилась%'").all() as { text: string }[];
    expect(log).toHaveLength(1);
    expect(log[0]!.text).toContain('claude-sonnet-5-5 → claude-sonnet-5-6');
    expect(tests.due()).toBe(false);
  });
});
