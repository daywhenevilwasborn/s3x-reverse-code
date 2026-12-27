import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { altarContract } from '@modules/altar/contract';
import { agentsService } from '@modules/agents/services';
import { modelFree, NO_MODEL_LOG } from '@modules/agents/api';
import { loadDemoData, removeDemoData } from '@modules/settings/main';
import { habitatContract, type KeyId } from './contract';
import { bandOf, classCode, hash32, pixelSigil, unitCode } from './glyph';
import { agreement, autonomy, brier, cutForKey, GATE, LETTER_TAKEN_APART, letterFacts, pairOf, parseKeyWord, parseP, ruleLikeness, sides } from './keys';
import { examWindow } from './main';
import { HabitatService, type Ask } from './service';
import { EXAM_SET, TRIAL_RUNS } from './numbers';

let app: TestApp;
afterEach(() => app?.close());

const idOf = (slug: string): number => {
  const row = app.ctx.db.prepare('SELECT id FROM agents WHERE slug = ?').get(slug) as { id: number } | undefined;
  if (!row) throw new Error(`no agent ${slug}`);
  return row.id;
};

let seq = 0;
/** A finished model run of the agent (engine slot 1), «useful» unless the result says nothing was done. */
const run = (agentId: number, status: 'done' | 'failed', result: string): number => {
  const now = app.clock.now().toISOString();
  seq += 1;
  return Number(
    app.ctx.db
      .prepare("INSERT INTO agent_tasks (agent_id, title, brief, status, result, created_at, updated_at, engine_slot, engine_model) VALUES (?, ?, '', ?, ?, ?, ?, 1, 'test-model')")
      .run(agentId, `Задача ${seq}`, status, result, now, now).lastInsertRowid,
  );
};

const lesson = (agentId: number, text: string, why: string, taskId: number | null = null): number =>
  Number(
    app.ctx.db
      .prepare("INSERT INTO agent_proposals (fingerprint, agent_id, title, brief, why, created_at, kind, task_id) VALUES (?, ?, ?, ?, ?, ?, 'lesson', ?)")
      .run(`lesson:${agentId}:${text}`, agentId, text, text, why, app.clock.now().toISOString(), taskId).lastInsertRowid,
  );

const statusOf = (proposalId: number): string => (app.ctx.db.prepare('SELECT status FROM agent_proposals WHERE id = ?').get(proposalId) as { status: string }).status;

/**
 * Keys that answer by markers in what they are shown: a lesson with «урок-да» / «урок-нет» (or «урок-спор»: the keys
 * part), an exam question with GOOD or BAD in it. `silent` keeps one key quiet.
 */
const keys = (silent: KeyId | null = null): { ask: Ask; calls: { key: KeyId; text: string }[] } => {
  const calls: { key: KeyId; text: string }[] = [];
  const ask: Ask = async (key, messages) => {
    const text = messages.map((m) => m.content).join('\n');
    calls.push({ key, text });
    if (key === silent) return null;
    const model = key === 'eye' ? 'claude-test' : 'other-family-test';
    if (text.includes('Сейчас экзамен') || text.includes('Сейчас сортировка')) return { text: `{"p": ${text.includes('GOOD') ? 0.9 : 0.1}, "reason": "по стандарту"}`, model };
    const yes = text.includes('урок-да') || (text.includes('урок-спор') && key === 'eye');
    return { text: `\`\`\`json\n{"verdict": "${yes ? 'accept' : 'reject'}", "p": ${yes ? 0.8 : 0.2}, "reason": "${yes ? 'следует из шагов' : 'не следует из шагов'}"}\n\`\`\``, model };
  };
  return { ask, calls };
};

/** Real past decisions to examine the keys on: 8 letters released, 8 taken out with a reason, 6 good and 6 bad marks. */
function seedDecisions(agentId: number): void {
  const db = app.ctx.db;
  const now = app.clock.now().toISOString();
  const letter = db.prepare("INSERT INTO agent_outbox (region, mailbox, lead_id, to_addr, subject, body, status, issues, error, created_at) VALUES ('us', 'us.2', ?, ?, ?, ?, ?, ?, ?, ?)");
  for (let i = 0; i < 8; i += 1) {
    letter.run(1000 + i, `a${i}@x.example`, `GOOD subject ${i}`, `Hi,\n\nThe booking link on cafe${i}.example opens a blank page; I can fix it for $149.\n\nLulu, madetobetouched\nul. Przykładowa 1, 00-001 Wrocław, Poland`, 'sent', '[правка Глаза] тема короче', '', now);
    letter.run(2000 + i, `b${i}@x.example`, `BAD subject ${i}`, `Hi,\n\nYour site might get hacked any day now, and nobody books online there anyway.\n\nLulu, madetobetouched`, 'skipped', 'тема звучит как диагноз', 'снято Лливель: страшилка', now);
  }
  for (let i = 0; i < 6; i += 1) {
    const good = run(agentId, 'done', `GOOD result ${i}: found three real orders with links and budgets, each checked on the page.`);
    const bad = run(agentId, 'done', `BAD result ${i}: a long list of invented companies without a single address that was read.`);
    db.prepare("INSERT INTO agent_feedback (agent_id, task_id, verdict, note, created_at) VALUES (?, ?, 'good', 'хорошо', ?)").run(agentId, good, now);
    db.prepare("INSERT INTO agent_feedback (agent_id, task_id, verdict, note, created_at) VALUES (?, ?, 'bad', 'выдумка', ?)").run(agentId, bad, now);
  }
}

describe('habitat: the keys (pure)', () => {
  it('the two sides of the exam: what the share of right answers hides (27.12)', () => {
    const rows = (yes: number, ofYes: number, no: number, ofNo: number) => [
      ...Array.from({ length: ofYes }, (_, i) => ({ p: i < yes ? 0.8 : 0.3, truth: 1 as const })),
      ...Array.from({ length: ofNo }, (_, i) => ({ p: i < no ? 0.2 : 0.7, truth: 0 as const })),
    ];
    const exam = sides(rows(8, 12, 12, 12));
    expect([exam.yes, exam.no]).toEqual([[8, 12], [12, 12]]);
    expect(exam.kappa).toBeCloseTo(0.67, 2);
    // one who always says «no» is right half the time and knows nothing
    expect(sides(rows(0, 12, 12, 12)).kappa).toBe(0);
    expect(sides(rows(0, 0, 5, 5)).kappa).toBeNull();
    expect(sides([]).kappa).toBeNull();
  });

  it('reads a key’s word in JSON, as a bare «да»/«нет», and as a percentage', () => {
    expect(parseKeyWord('```json\n{"verdict":"accept","p":0.8,"reason":"по делу"}\n```')).toEqual({ verdict: 'accept', p: 0.8, reason: 'по делу' });
    expect(parseKeyWord('{"verdict":"нет","p":"30%"}')).toMatchObject({ verdict: 'reject', p: 0.3 });
    expect(parseKeyWord('{"p": 72}')).toMatchObject({ verdict: 'accept', p: 0.72 });
    expect(parseKeyWord('Да, урок следует из шагов')).toMatchObject({ verdict: 'accept', reason: 'урок следует из шагов' });
    expect(parseKeyWord('нетрудно сказать')).toBeNull();
    expect(parseKeyWord('не знаю')).toBeNull();
    expect(parseP('{"p":0.35,"reason":"x"}')).toEqual({ p: 0.35, reason: 'x' });
    expect(parseP('скорее 80%')).toMatchObject({ p: 0.8 });
  });

  it('gives the pair a word only when both keys spoke, and splits when they differ', () => {
    const yes = { verdict: 'accept' as const, p: 0.8, reason: '' };
    const no = { verdict: 'reject' as const, p: 0.2, reason: '' };
    expect(pairOf(yes, yes)).toBe('accept');
    expect(pairOf(no, no)).toBe('reject');
    expect(pairOf(yes, no)).toBe('split');
    expect(pairOf(yes, null)).toBeNull();
  });

  it('scores the exam and opens the right to decide only past the gate', () => {
    const rows = [
      { p: 0.9, truth: 1 as const },
      { p: 0.2, truth: 0 as const },
      { p: 0.6, truth: 0 as const },
      { p: 0.4, truth: 1 as const },
    ];
    expect(agreement(rows)).toBe(0.5);
    expect(brier(rows)).toBeCloseTo((0.01 + 0.04 + 0.36 + 0.36) / 4);
    expect(agreement([])).toBeNull();
    const score = (n: number, agree: number) => ({ n, agree, brier: 0.1 });
    const exam = (pair: number, each: number, n = 20) => ({ pair: score(n, pair), keys: { llivel: score(n, each), eye: score(n, each) } });
    expect(autonomy(null, 0).on).toBe(false);
    expect(autonomy(exam(0.9, 0.9, GATE.items - 1), 0).on).toBe(false);
    expect(autonomy(exam(0.79, 0.9), 0).on).toBe(false);
    expect(autonomy(exam(0.9, 0.6), 0).why).toContain('Ключ Лливель');
    expect(autonomy(exam(0.9, 0.9), GATE.overrides).on).toBe(false);
    expect(autonomy(exam(0.9, 0.9), GATE.overrides - 1).on).toBe(true);
  });

  it('shows a key what the site check found, never a decision, and marks a cut as the check’s own', () => {
    const notes = [
      '[us-finder 2026-10-18] score 1: Squarespace-шаблон',
      'site-check [2026-11-14]: no_booking (записи/заказа нет: смотрел главную)',
      'finding: could not find a way to book or order online on your website.',
      'presend [2026-11-16]: НЕ ОТПРАВЛЕНО: в письме «сайт медленный», а сейчас PageSpeed 43/100',
      'site-check [2026-11-20]: снято Лливель: страшилка',
      'страна сайта: US (TX 75231, телефон (469))',
      'просто заметка владельца',
    ].join('\n');
    expect(letterFacts(notes)).toEqual([
      '[us-finder 2026-10-18] score 1: Squarespace-шаблон',
      'site-check [2026-11-14]: no_booking (записи/заказа нет: смотрел главную)',
      'finding: could not find a way to book or order online on your website.',
      'страна сайта: US (TX 75231, телефон (469))',
    ]);
    const cut = cutForKey(`${'a'.repeat(900)}\n\n${'b'.repeat(900)}`, 1000);
    expect(cut.startsWith('a'.repeat(900))).toBe(true);
    expect(cut).not.toContain('b');
    expect(cut).toContain('дальше ещё 902 знака');
    expect(cut).toContain('обрыв здесь сделала проверка, а не агент');
    expect(cutForKey('коротко', 1000)).toBe('коротко');
    expect(LETTER_TAKEN_APART.test('ЛОЖЬ: письмо говорит, что сайт не открывается, а проверка его открыла')).toBe(true);
    expect(LETTER_TAKEN_APART.test('сплошной абзац (49 слов)\nперед отправкой: в письме «нет записи онлайн», а на сайте сейчас этого нет')).toBe(true);
    expect(LETTER_TAKEN_APART.test('тема звучит как диагноз')).toBe(false);
  });

  it('starts the exam by itself at night, or a day after it fell due', () => {
    const at = (s: string) => new Date(s);
    // the night is the owner's (Warsaw, UTC+1 in December), whatever zone the machine is on
    expect(examWindow(at('2026-12-12T00:30:00Z'), at('2026-12-11T19:00:00Z').getTime())).toBe(true);
    expect(examWindow(at('2026-12-11T19:10:00Z'), at('2026-12-11T19:00:00Z').getTime())).toBe(false);
    expect(examWindow(at('2026-12-11T21:30:00Z'), at('2026-12-11T21:00:00Z').getTime())).toBe(false); // 00:30 in Moscow, 22:30 in Wrocław
    expect(examWindow(at('2026-12-12T19:00:00Z'), at('2026-12-11T19:00:00Z').getTime())).toBe(true);
  });

  it('knows a rule from its near copy', () => {
    expect(ruleLikeness('Проверять адрес сайта перед письмом владельцу', 'проверять адрес сайта перед письмом владельцу!')).toBe(1);
    expect(ruleLikeness('Проверять адрес сайта перед письмом', 'Писать короче, без ссылок в первом письме')).toBeLessThan(0.3);
  });
});

describe('habitat: marks of a unit', () => {
  it('draws the same mirrored sigil for the same agent, never empty and never solid', () => {
    for (const seed of ['hunter', 'letters', 'pulse-trader', 'key:eye', 'key:llivel', 'a', '']) {
      const s = pixelSigil(seed);
      expect(s).toEqual(pixelSigil(seed));
      expect(s).toHaveLength(5);
      for (const row of s) expect(row).toEqual([...row].reverse());
      const half = s.flatMap((row) => row.slice(0, 3));
      const on = half.filter(Boolean).length;
      expect(on).toBeGreaterThanOrEqual(Math.ceil(15 / 3));
      expect(on).toBeLessThanOrEqual(Math.floor(30 / 3));
    }
    expect(pixelSigil('hunter')).not.toEqual(pixelSigil('letters'));
    expect(pixelSigil('memory', 7)).toHaveLength(7);
    expect(hash32('hunter')).toBe(hash32('hunter'));
  });

  it('codes a unit by its consonants and id, a class by its first letters, a band by its steadiness', () => {
    expect(unitCode('hunter', 7)).toMatch(/^HNT0007\d{2}$/);
    expect(unitCode('qa', 12)).toMatch(/^QXX0012\d{2}$/);
    expect(unitCode('hunter', 7)).toBe(unitCode('hunter', 7));
    expect(classCode('Разведка')).toBe('РАЗВ');
    expect(classCode('· ·')).toBe('—');
    expect([bandOf(null), bandOf(0.9), bandOf(0.5), bandOf(0.1)]).toEqual(['none', 'high', 'mid', 'low']);
  });
});

describe('habitat: the loop (2026-12-11)', () => {
  it('sorts lessons until the exam is passed, then decides by itself and puts the lesson on trial in the brief', async () => {
    app = createTestApp({ now: '2026-12-11T10:00:00', modules: ['altar', 'agents', 'habitat'] });
    const agent = idOf('hunter');
    const { ask, calls } = keys();
    const svc = new HabitatService(app.ctx, agentsService(app.ctx), ask);
    const task = run(agent, 'failed', 'Ничего не нашла: адрес сайта был с опечаткой');
    const first = lesson(agent, 'Проверять адрес сайта перед поиском', 'урок-да: сайт не открылся из-за опечатки', task);

    expect(await svc.reviewPending()).toBe(1);
    // no exam yet: the pair only sorts, the owner still decides on the Altar, and sees what the keys said
    expect(statusOf(first)).toBe('proposed');
    const entry = (await app.client(altarContract).board()).entries.find((e) => e.source === 'proposal' && e.id === first)!;
    expect(entry.issues).toHaveLength(2);
    expect(entry.issues.join('\n')).toMatch(/Ключ Глаза: да \(80/);
    // each key saw the run, never the other key's word
    const eyeCall = calls.find((c) => c.key === 'eye')!;
    expect(eyeCall.text).toContain('адрес сайта был с опечаткой');
    expect(eyeCall.text).not.toContain('следует из шагов');
    // reviewed once: not asked again
    expect(await svc.reviewPending()).toBe(0);
    // the screen shows each key's last word on the lesson by its title
    const words = svc.screen.state(null).keys.find((k) => k.id === 'eye')!.recent;
    expect(words).toEqual([expect.objectContaining({ verdict: 'accept', p: 0.8, title: 'Проверять адрес сайта перед поиском' })]);

    seedDecisions(agent);
    const exam = await svc.exam.runExam();
    expect(exam?.status).toBe('done');
    // all 16 letters (12 a side at most) and 5 + 5 marks on single tasks
    expect(exam?.summary?.pair).toMatchObject({ n: 26, agree: 1 });
    expect(exam?.summary?.models).toEqual({ llivel: 'other-family-test', eye: 'claude-test' });
    // the letter's footer and the reviewer's own note never reach the key
    const letterCall = calls.find((c) => c.text.includes('BAD subject'))!;
    expect(letterCall.text).not.toContain('Przykładowa');
    expect(letterCall.text).not.toContain('снято');
    expect(letterCall.text).toContain('тема звучит как диагноз');
    expect(svc.autonomy().on).toBe(true);

    // the exam passed: the waiting pair decides, the lesson goes on trial and into the agent's brief
    expect(statusOf(first)).toBe('approved');
    const state = svc.screen.state(null);
    expect(state.rules[0]).toMatchObject({ status: 'trial', source: 'keys', text: 'Проверять адрес сайта перед поиском' });
    expect(state.rules[0]!.words.map((w) => w.key).sort()).toEqual(['eye', 'llivel']);
    const brief = agentsService(app.ctx).brief(agent);
    expect(brief).toContain('Новые правила на пробе');
    expect(brief).toContain('Проверять адрес сайта перед поиском');
    // no correction was written as the owner's: the rule lives in the habitat and can be taken back out
    expect(app.ctx.db.prepare("SELECT COUNT(*) AS n FROM agent_feedback WHERE note LIKE 'Проверять адрес%'").get()).toEqual({ n: 0 });

    // both keys against: let go; split: waits for the owner
    const no = lesson(agent, 'Всегда писать длинные отчёты', 'урок-нет');
    app.clock.advanceDays(1);
    const split = lesson(agent, 'Спрашивать владельца о каждой мелочи', 'урок-спор');
    await svc.reviewPending();
    expect(statusOf(no)).toBe('dismissed');
    expect(statusOf(split)).toBe('proposed');
    expect(svc.screen.state(null).events.map((e) => e.kind)).toEqual(expect.arrayContaining(['trial', 'dismiss', 'split', 'exam']));

    // a third key of another family (15.12): a split is decided two against one; since 23.12 it checks both words
    const thirdSaw: string[] = [];
    const third = async (messages: { content: string }[]) => {
      thirdSaw.push(messages.map((m) => m.content).join('\n'));
      return { text: '{"verdict": "reject", "p": 0.25, "reason": "мелочи не к владельцу"}', model: 'third-family-test' };
    };
    const svc3 = new HabitatService(app.ctx, agentsService(app.ctx), ask, third);
    app.clock.advanceDays(1);
    const split2 = lesson(agent, 'Спрашивать владельца о каждой мелочи снова', 'урок-спор');
    await svc3.reviewPending();
    expect(statusOf(split2)).toBe('dismissed');
    // the split from before the third key (as #37, #38 waited from 14.12) gets its word in the same pass
    expect(statusOf(split)).toBe('dismissed');
    expect(thirdSaw).toHaveLength(2);
    expect(thirdSaw[0]).toContain('Третий ключ');
    expect(thirdSaw[0]).toContain('Два ключа разошлись. Один против: «не следует из шагов». Другой за: «следует из шагов»');
    expect(thirdSaw[0]).toContain('Проверь каждый довод по шагам');
    // asked once: nothing more to break a tie on
    await svc3.reviewPending();
    expect(thirdSaw).toHaveLength(2);
    // switched off: the split waits for the owner again
    app.ctx.settings.update('reverse', { mechanics: { ...app.ctx.settings.get().reverse.mechanics, thirdKey: false } });
    app.clock.advanceDays(1);
    const split3 = lesson(agent, 'Спрашивать владельца о каждой мелочи опять', 'урок-спор');
    await svc3.reviewPending();
    expect(statusOf(split3)).toBe('proposed');
    expect(thirdSaw).toHaveLength(2);
  });

  it('waits for both keys: one silent key is retried, then the lesson is the owner’s', async () => {
    app = createTestApp({ now: '2026-12-11T10:00:00', modules: ['agents', 'habitat'] });
    const agent = idOf('hunter');
    const svc = new HabitatService(app.ctx, agentsService(app.ctx), keys('llivel').ask);
    const p = lesson(agent, 'Проверять адрес сайта перед поиском', 'урок-да');
    await svc.reviewPending();
    await svc.reviewPending();
    expect(svc.screen.state(null).lessons[0]!.pair).toBe('');
    await svc.reviewPending();
    expect(svc.screen.state(null).lessons[0]!.pair).toBe('split');
    expect(statusOf(p)).toBe('proposed');
    expect(await svc.reviewPending()).toBe(0);
  });

  it('the guard sends a rule of an agent that works with no model to the code: nobody reads it there', () => {
    app = createTestApp({ now: '2026-12-20T10:00:00', modules: ['agents', 'habitat'] });
    const svc = new HabitatService(app.ctx, agentsService(app.ctx), keys().ask);
    const analyst = idOf('analyst');
    const now = app.clock.now().toISOString();
    for (let i = 0; i < 2; i += 1)
      app.ctx.db
        .prepare("INSERT INTO agent_tasks (agent_id, title, brief, status, result, log, created_at, updated_at) VALUES (?, 'Цифры недели', '', 'done', 'цифры', ?, ?, ?)")
        .run(analyst, `старт: Цифры недели\n${NO_MODEL_LOG}\n`, now, now);
    const put = app.ctx.db.prepare("INSERT INTO habitat_rules (agent_id, text, why, status, source, trial_from, created_at, updated_at) VALUES (?, ?, 'урок', 'trial', ?, ?, ?, ?)");
    const fromKeys = Number(put.run(analyst, 'Сравнивай наклон, а не средние', 'keys', now, now, now).lastInsertRowid);
    const his = Number(put.run(analyst, 'Пиши «не проверено», если снимков мало', 'owner', now, now, now).lastInsertRowid);
    expect(svc.evaluateTrials()).toEqual({ proven: 0, rolled: 2 });
    const rules = new Map(svc.screen.state(null).rules.map((r) => [r.id, r]));
    expect(rules.get(fromKeys)).toMatchObject({ status: 'rolled', decidedBy: 'guard' });
    expect(rules.get(fromKeys)!.note).toMatch(/без языковой модели/);
    // his own rule is put to him, not taken out
    expect(rules.get(his)).toMatchObject({ status: 'trial', decidedBy: 'guard' });
    expect(svc.evaluateTrials()).toEqual({ proven: 0, rolled: 0 });
    // an agent that answers with a model keeps its rule on trial
    expect(modelFree(app.ctx.db, idOf('hunter'))).toBe(false);
  });

  it('the guard keeps a rule that does no harm and rolls back one after which the agent does worse', async () => {
    app = createTestApp({ now: '2026-12-01T10:00:00', modules: ['agents', 'habitat'] });
    const svc = new HabitatService(app.ctx, agentsService(app.ctx), keys().ask);
    const worse = idOf('hunter');
    const fine = idOf('memory');
    for (let i = 0; i < 4; i += 1) run(worse, 'done', `Нашла заказ ${i}: бюджет и ссылка на страницу`);
    run(fine, 'done', 'Записала два факта в память');
    run(fine, 'failed', 'сорвалось');
    app.clock.advanceMinutes(60);
    const ruleWorse = svc.lessonRestore(lesson(worse, 'Читать каждую страницу дважды', 'урок'));
    const ruleFine = svc.lessonRestore(lesson(fine, 'Записывать источник рядом с фактом', 'урок'));
    expect(ruleWorse).toMatchObject({ status: 'trial', base: { runs: 4, useful: 4 } });

    app.clock.advanceMinutes(60);
    for (let i = 0; i < TRIAL_RUNS; i += 1) run(worse, i < 2 ? 'done' : 'failed', i < 2 ? `Нашла заказ ${i}: ссылка` : 'сорвалось');
    for (let i = 0; i < TRIAL_RUNS - 1; i += 1) run(fine, 'done', `Записала факт ${i} с источником`);
    expect(svc.evaluateTrials()).toEqual({ proven: 0, rolled: 1 });
    run(fine, 'done', 'Записала факт с источником');
    // a rule without a passed test is not made proven (rule-tests.ts)
    expect(svc.evaluateTrials()).toEqual({ proven: 0, rolled: 0 });
    const testRun = Number(app.ctx.db.prepare("INSERT INTO habitat_rule_test_runs (started_at, status) VALUES ('2026-12-01T12:00:00Z', 'done')").run().lastInsertRowid);
    const putTest = app.ctx.db.prepare("INSERT INTO habitat_rule_tests (run_id, rule_id, verdict, at) VALUES (?, ?, ?, '2026-12-01T12:00:00Z')");
    putTest.run(testRun, ruleFine.id, 'broken');
    expect(svc.evaluateTrials()).toEqual({ proven: 0, rolled: 0 });
    putTest.run(testRun, ruleFine.id, 'holds');
    expect(svc.evaluateTrials()).toEqual({ proven: 1, rolled: 0 });

    const rules = new Map(svc.screen.state(null).rules.map((r) => [r.id, r]));
    // the owner restored this lesson himself: the guard puts it to him, it does not take it out
    expect(rules.get(ruleWorse.id)).toMatchObject({ status: 'trial', decidedBy: 'guard' });
    expect(rules.get(ruleWorse.id)!.note).toMatch(/^под вопросом: после правила.*до него было 100/);
    expect(svc.evaluateTrials()).toEqual({ proven: 0, rolled: 0 });
    expect(svc.screen.state(null).events.filter((e) => e.kind === 'doubt')).toHaveLength(1);
    expect(rules.get(ruleFine.id)).toMatchObject({ status: 'proven', runs: TRIAL_RUNS });
    expect(agentsService(app.ctx).brief(worse)).toContain('Читать каждую страницу дважды');
    expect(agentsService(app.ctx).brief(fine)).toContain('Правила, которые система выучила');

    // the owner can put a rolled rule on trial again, and take any rule out
    expect(svc.ruleAct(ruleWorse.id, 'retry')).toMatchObject({ status: 'trial', runs: 0 });
    expect(svc.ruleAct(ruleFine.id, 'veto').status).toBe('vetoed');
    expect(agentsService(app.ctx).brief(fine)).not.toContain('Записывать источник рядом с фактом');
  });

  it('the owner’s corrections of the keys are counted, teach the keys, and take their right to decide away', async () => {
    app = createTestApp({ now: '2026-12-11T10:00:00', modules: ['agents', 'habitat'] });
    const agent = idOf('hunter');
    const { ask, calls } = keys();
    const svc = new HabitatService(app.ctx, agentsService(app.ctx), ask);
    seedDecisions(agent);
    await svc.exam.runExam();
    expect(svc.autonomy().on).toBe(true);

    // a rule the keys let in, taken out by the owner: one miss
    const a = lesson(agent, 'Отвечать только списком', 'урок-да');
    await svc.reviewPending();
    const rule = svc.screen.state(null).rules.find((r) => r.proposalId === a)!;
    svc.ruleAct(rule.id, 'veto');
    expect(svc.overrides14()).toBe(1);
    // a lesson the keys let go, brought back by the owner: the second miss — the right is gone until the next exam
    app.clock.advanceDays(1);
    const b = lesson(agent, 'Писать владельцу раз в день', 'урок-нет');
    await svc.reviewPending();
    expect(statusOf(b)).toBe('dismissed');
    expect(svc.lessonRestore(b)).toMatchObject({ status: 'trial', source: 'owner' });
    expect(svc.overrides14()).toBe(2);
    expect(svc.autonomy()).toMatchObject({ on: false });
    expect(svc.autonomy().why).toContain('поправил ключи 2 раза');

    // the next lesson is only sorted, and its keys are shown the owner's corrections
    app.clock.advanceDays(1);
    const c = lesson(agent, 'Сверять цены с прайсом', 'урок-да');
    await svc.reviewPending();
    expect(statusOf(c)).toBe('proposed');
    expect(calls.at(-1)!.text).toContain('Где ключи уже ошиблись');
    expect(calls.at(-1)!.text).toContain('Отвечать только списком');

    // the owner decides it on the Altar the same way as the keys: counted as agreement
    agentsService(app.ctx).ownerDesk.proposalAct(c, true);
    expect(svc.track()).toBe(1);
    expect(svc.screen.state(null).lessons.find((l) => l.proposalId === c)).toMatchObject({ decidedBy: 'owner', agreed: true });
  });

  it('sleeps once a day: merges near copies, puts aside trials with nothing to judge, keeps a summary', async () => {
    app = createTestApp({ now: '2026-11-01T10:00:00', modules: ['agents', 'habitat'] });
    const svc = new HabitatService(app.ctx, agentsService(app.ctx), keys().ask);
    const agent = idOf('hunter');
    const lonely = svc.lessonRestore(lesson(agent, 'Сохранять ссылку на каждый найденный заказ', 'урок'));
    app.ctx.db.prepare("UPDATE habitat_rules SET source = 'keys' WHERE id = ?").run(lonely.id);
    const his = svc.lessonRestore(lesson(agent, 'Писать валюту рядом с каждой суммой', 'урок владельца'));
    app.clock.advanceDays(31);
    const one = svc.lessonRestore(lesson(agent, 'Проверять адрес сайта перед письмом владельцу', 'урок'));
    const two = svc.lessonRestore(lesson(agent, 'проверять адрес сайта перед письмом владельцу!', 'урок 2'));
    app.ctx.db.prepare("INSERT INTO agent_feedback (agent_id, task_id, verdict, note, created_at) VALUES (?, NULL, 'bad', 'Не писать без проверки бюджета', ?)").run(agent, app.clock.now().toISOString());
    const taught = svc.lessonRestore(lesson(agent, 'не писать без проверки бюджета', 'урок 3'));

    expect(svc.night.sleepDue(app.clock.now())).toBe(true);
    const lines = svc.night.sleep();
    expect(lines.join('\n')).toContain('склеено повторов: 2');
    expect(lines.join('\n')).toContain('отложено проб без задач: 1');
    const status = new Map(svc.screen.state(null).rules.map((r) => [r.id, r.status]));
    expect(status.get(one.id)).toBe('trial');
    expect(status.get(two.id)).toBe('merged');
    expect(status.get(taught.id)).toBe('merged');
    expect(status.get(lonely.id)).toBe('idle');
    // the rule he approved himself stays in the card however rarely its agent works
    expect(status.get(his.id)).toBe('trial');
    expect(svc.night.sleepDue(app.clock.now())).toBe(false);
    expect(svc.screen.state(null).sleep.lines).toEqual(lines);
  });

  it('loads demo data that fills every part of the screen, and removes it to the last row', async () => {
    app = createTestApp({ now: '2026-12-11T10:00:00', modules: ['agents', 'habitat'] });
    loadDemoData(app.ctx);
    const state = await app.client(habitatContract).state();
    expect(state.loop).toMatchObject({ reviewed: 5, accepted: 3, rejected: 1, split: 1 });
    expect(state.rules.map((r) => r.status).sort()).toEqual(['proven', 'proven', 'rolled', 'trial', 'trial']);
    expect(state.exam.history).toHaveLength(2);
    // the card keeps the saved numbers of a run that has no answers to read again
    expect(state.exam.latest!.summary!.pair).toMatchObject({ n: 24, agree: 0.83 });
    expect(state.exam.forms!.forms.llivel.rough).toMatchObject({ flips: 1 });
    expect(state.keys.every((k) => k.recent.length === 3)).toBe(true);
    expect(state.units.some((u) => u.running)).toBe(true);
    removeDemoData(app.ctx);
    for (const table of ['habitat_rules', 'habitat_reviews', 'habitat_lessons', 'habitat_exam_runs', 'habitat_form_items', 'habitat_form_answers', 'habitat_log']) {
      expect((app.ctx.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n).toBe(0);
    }
  });

  it('shows the keys a cancelled correction as cancelled, and the agent’s other waiting lessons', async () => {
    app = createTestApp({ now: '2026-12-11T10:00:00', modules: ['agents', 'habitat'] });
    const writer = idOf('letters');
    app.ctx.db.prepare("INSERT INTO agent_feedback (agent_id, task_id, verdict, note, created_at) VALUES (?, NULL, 'bad', 'Ставить ссылку на портфолио в каждое письмо', ?)").run(writer, app.clock.now().toISOString());
    const { ask, calls } = keys();
    const svc = new HabitatService(app.ctx, agentsService(app.ctx), ask);
    lesson(writer, 'Не ставить ссылок в первое письмо', 'урок-да');
    lesson(writer, 'Писать первое письмо совсем без ссылок', 'урок-да');
    await svc.reviewPending();
    const first = calls.find((c) => c.text.includes('Предложенный урок агенту: «Не ставить ссылок'))!;
    expect(first.text).toContain('[ОТМЕНЕНО 01.12');
    expect(first.text).toContain('Другие уроки этому агенту');
    expect(first.text).toContain('Писать первое письмо совсем без ссылок');
  });

  it('asks a new set of questions: a run on the old set decides nothing, a batch of letters and a taken-apart letter stay out', async () => {
    app = createTestApp({ now: '2026-12-11T10:00:00', modules: ['agents', 'habitat'] });
    const db = app.ctx.db;
    const now = app.clock.now().toISOString();
    const agent = idOf('hunter');
    const writer = idOf('letters');
    const { ask, calls } = keys();
    const svc = new HabitatService(app.ctx, agentsService(app.ctx), ask);
    seedDecisions(agent);
    // the first set, as the morning chose it, and a perfect run on it
    const oldLetter = (db.prepare("SELECT id FROM agent_outbox WHERE status = 'sent' ORDER BY id LIMIT 1").get() as { id: number }).id;
    const batch = run(writer, 'done', 'GOOD batch: two letters, one released and one taken out');
    db.prepare("INSERT INTO agent_feedback (agent_id, task_id, verdict, note, created_at) VALUES (?, ?, 'good', 'хорошо', ?)").run(writer, batch, now);
    const itemOf = (domain: string, ref: number) => db.prepare('SELECT id, set_no FROM habitat_exam_items WHERE domain = ? AND ref_id = ?').get(domain, ref) as { id: number; set_no: number } | undefined;
    db.prepare("INSERT INTO habitat_exam_items (domain, ref_id, truth, created_at) VALUES ('letter', ?, 1, ?), ('task', ?, 1, ?)").run(oldLetter, now, batch, now);
    const oldItem = itemOf('letter', oldLetter)!.id;
    const perfect = { n: 24, agree: 1, brier: 0 };
    db.prepare("INSERT INTO habitat_exam_runs (started_at, finished_at, status, total, done, summary) VALUES (?, ?, 'done', 48, 48, ?)").run(now, now, JSON.stringify({ pair: perfect, keys: { llivel: perfect, eye: perfect } }));
    expect(svc.exam.examDue()).toBe(true);
    expect(svc.autonomy().on).toBe(false);
    // a letter the code checks took apart, and a correction that came from a lesson the owner accepted
    db.prepare("INSERT INTO agent_outbox (region, mailbox, lead_id, to_addr, subject, body, status, issues, error, created_at) VALUES ('us', 'us.2', 3000, 'c@x.example', 'BAD apart', ?, 'skipped', ?, 'снято: ложь', ?)").run(
      'Hi,\n\nYour site does not open at all; I can bring it back for $149 within a week.',
      'ЛОЖЬ: письмо говорит, что сайт не открывается, а проверка его открыла',
      now,
    );
    const failed = run(agent, 'failed', 'BAD пусто: отчёт без единой проверенной ссылки на заказ');
    agentsService(app.ctx).ownerDesk.proposalAct(lesson(agent, 'Открывать страницу заказа перед отчётом', 'урок', failed), true);

    const exam = await svc.exam.runExam();
    expect(exam?.status).toBe('done');
    expect(svc.screen.state(null).exam.items).toEqual({ letter: 16, task: 10 });
    expect(itemOf('letter', oldLetter)).toEqual({ id: oldItem, set_no: EXAM_SET });
    expect(itemOf('task', batch)!.set_no).toBe(1);
    expect(itemOf('task', failed)).toBeUndefined();
    expect(calls.some((c) => c.text.includes('BAD apart'))).toBe(false);
    expect(svc.autonomy().on).toBe(true);
    expect(svc.exam.examDue()).toBe(false);
    expect(svc.screen.state(null).events[0]!.text).toContain('пара угадала 100');
  });

  it('a run cut short by a silent key is not the week’s verdict: it is asked again in half a day', async () => {
    app = createTestApp({ now: '2026-12-11T10:00:00', modules: ['agents', 'habitat'] });
    seedDecisions(idOf('hunter'));
    const svc = new HabitatService(app.ctx, agentsService(app.ctx), keys('llivel').ask);
    expect((await svc.exam.runExam())?.status).toBe('failed');
    expect(svc.screen.state(null).events[0]!.text).toContain('не досдан');
    expect(svc.autonomy().on).toBe(false);
    expect(svc.exam.examDue()).toBe(false);
    app.clock.advanceMinutes(13 * 60);
    expect(svc.exam.examDue()).toBe(true);
  });

  it('with nothing to examine on, says so once and asks again in half a day, not on every tick', async () => {
    app = createTestApp({ now: '2026-12-11T10:00:00', modules: ['agents', 'habitat'] });
    const svc = new HabitatService(app.ctx, agentsService(app.ctx), keys().ask);
    expect(svc.exam.examDue()).toBe(true);
    expect(await svc.exam.runExam()).toBeNull();
    expect(svc.exam.examDue()).toBe(false);
    app.clock.advanceMinutes(13 * 60);
    expect(svc.exam.examDue()).toBe(true);
  });

  it('orders the held letters on the Altar by what the keys expect, and scores a letter again after an edit', async () => {
    app = createTestApp({ now: '2026-12-11T10:00:00', modules: ['leads', 'agents', 'altar', 'habitat'] });
    const db = app.ctx.db;
    const now = app.clock.now().toISOString();
    const held = (name: string, subject: string, body: string, notes = '', issues = ''): number => {
      const lead = Number(db.prepare("INSERT INTO leads (name, channel, contact, notes, created_at, updated_at) VALUES (?, 'email', ?, ?, ?, ?)").run(name, `${name.replace(/\W/g, '')}@x.example`, notes, now, now).lastInsertRowid);
      return Number(
        db
          .prepare("INSERT INTO agent_outbox (region, mailbox, lead_id, to_addr, subject, body, status, issues, error, created_at) VALUES ('us', 'us.2', ?, ?, ?, ?, 'held', ?, '', ?)")
          .run(lead, `${lead}@x.example`, subject, body, issues, now).lastInsertRowid,
      );
    };
    const a = held('Cafe A', 'BAD ordering', 'Hi,\n\nI could not find a way to order online on cafea.example.', 'site-check [2026-12-01]: no_booking (записи/заказа нет: смотрел главную)');
    const b = held('Cafe B', 'GOOD ordering', 'Hi,\n\nThe order button on cafeb.example opens a blank page.');
    const c = held('Cafe C', 'GOOD opening', 'Hi,\n\nYour site does not open.', '', 'ЛОЖЬ: письмо говорит, что сайт не открывается, а проверка его открыла');
    const d = held('Cafe D', 'plain', 'Hi,\n\nThe menu on cafed.example is a scanned photo.');
    const { ask, calls } = keys();
    const svc = new HabitatService(app.ctx, agentsService(app.ctx), ask);
    expect(await svc.exam.sortLetters(10)).toBe(3);
    // the key read what the site check found; a letter the checks took apart was left to its remark
    expect(calls.find((x) => x.text.includes('BAD ordering'))!.text).toContain('no_booking');
    expect(calls.some((x) => x.text.includes('GOOD opening'))).toBe(false);
    const e = held('Cafe E', 'later', 'Hi,\n\nThe booking form on cafee.example has no submit button.');
    const board = async () => (await app.client(altarContract).board()).entries.filter((x) => x.source === 'letter');
    // likely first, then not scored yet, then doubtful, then taken apart
    expect((await board()).map((x) => x.id)).toEqual([b, e, a, d, c]);
    expect((await board())[0]!.issues[0]).toMatch(/^Ключ Лливель: отпустить как есть — 90/);
    // a letter edited after its score waits for a new one
    db.prepare("UPDATE agent_outbox SET body = body || ' Edited.' WHERE id = ?").run(b);
    expect((await board()).find((x) => x.id === b)!.issues).toEqual([]);
    expect(await svc.exam.sortLetters(10)).toBe(2);
    expect((await board()).map((x) => x.id)).toEqual([b, a, d, e, c]);
    // what the reviewer then did is the keys' record on letters, told in the night summary
    db.prepare("UPDATE agent_outbox SET status = 'ready', issues = '' WHERE id = ?").run(b);
    db.prepare("UPDATE agent_outbox SET status = 'skipped', error = 'слабый повод' WHERE id = ?").run(d);
    expect(svc.exam.letterRecord()).toEqual({ scored: 4, decided: 2, agree: 1 });
    expect(svc.night.sleep().join('\n')).toMatch(/письма на Алтаре: ключи угадали 100\s%\sиз 2 решённых писем/);
  });

  it('serves the screen: modes, units, the loop and the exam through its contract', async () => {
    app = createTestApp({ now: '2026-12-11T10:00:00', modules: ['agents', 'habitat'] });
    const api = app.client(habitatContract);
    const agent = idOf('hunter');
    run(agent, 'done', 'Нашла два заказа с бюджетом');
    run(agent, 'failed', 'сорвалось');
    run(agent, 'done', 'Ничего не нашла');
    const state = await api.state();
    expect(state.mode).toBe('auto');
    expect(state.autonomy.on).toBe(false);
    const unit = state.units.find((u) => u.id === agent)!;
    expect(unit).toMatchObject({ runs14: 3, failed14: 1 });
    expect(unit.strip).toHaveLength(3);
    expect(state.loop.tasks).toBe(3);
    expect(state.departments.length).toBeGreaterThan(5);
    expect(await api.modeSet({ mode: 'sort' })).toBe('sort');
    expect((await api.state()).mode).toBe('sort');
    // no engine in the test app: the exam is refused with a reason, not started
    await expect(api.examRun()).rejects.toThrow(/движок/);
    expect(await api.sleepNow()).toEqual(expect.arrayContaining([expect.stringContaining('спокойная ночь')]));
  });
});

describe('habitat: the owner’s rules and repeats (2026-12-13)', () => {
  it('puts a lesson the owner approved on trial from his «да», tells it to the agent once, and never lets the guard take it out', async () => {
    app = createTestApp({ now: '2026-12-11T10:00:00', modules: ['agents', 'habitat'] });
    const agents = agentsService(app.ctx);
    const svc = new HabitatService(app.ctx, agents, keys().ask);
    const agent = idOf('hunter');
    for (let i = 0; i < 4; i += 1) run(agent, 'done', `Нашла заказ ${i}: бюджет и ссылка`);
    app.clock.advanceMinutes(60);
    const p = lesson(agent, 'Указывай у каждой находки путь к файлу и номер строки', 'сорвалось');
    agents.ownerDesk.proposalAct(p, true);
    const approvedAt = app.clock.now().toISOString();
    app.clock.advanceDays(2);
    svc.track();
    const rule = svc.screen.state(null).rules.find((r) => r.proposalId === p)!;
    expect(rule).toMatchObject({ status: 'trial', source: 'owner', trialFrom: approvedAt, base: { runs: 4, useful: 4 } });
    // the brief carries it once: as his correction, not again as a rule on trial
    const brief = agents.brief(agent);
    expect(brief.split('путь к файлу и номер строки').length - 1).toBe(1);
    // the sleep does not take the rule for a copy of its own correction
    svc.night.sleep();
    expect(svc.screen.state(null).rules.find((r) => r.id === rule.id)!.status).toBe('trial');
    // worse after it: put to the owner, kept in the brief
    for (let i = 0; i < TRIAL_RUNS; i += 1) run(agent, 'failed', 'сорвалось');
    svc.evaluateTrials();
    expect(svc.screen.state(null).rules.find((r) => r.id === rule.id)).toMatchObject({ status: 'trial', decidedBy: 'guard' });
    expect(agents.brief(agent)).toContain('путь к файлу и номер строки');
    // his veto takes it out of the brief, correction and all
    svc.ruleAct(rule.id, 'veto');
    expect(agents.brief(agent)).not.toContain('путь к файлу и номер строки');
  });

  it('a repeated mistake counts against the rule; at the second the new lesson goes to the keys and replaces it', async () => {
    app = createTestApp({ now: '2026-12-11T10:00:00', modules: ['agents', 'habitat'] });
    const agent = idOf('hunter');
    const { ask, calls } = keys();
    const svc = new HabitatService(app.ctx, agentsService(app.ctx), ask);
    seedDecisions(agent);
    await svc.exam.runExam();
    expect(svc.autonomy().on).toBe(true);
    const first = lesson(agent, 'Бери в отчёт только цифры, дословно найденные на странице с ценой', 'урок-да');
    await svc.reviewPending();
    const rule = svc.screen.state(null).rules.find((r) => r.proposalId === first)!;
    expect(rule.status).toBe('trial');

    // the same mistake again, told in other words: closed as a repeat, no key asked
    app.clock.advanceDays(1);
    const before = calls.length;
    const again = lesson(agent, 'Включай в отчёт только цифры, дословно найденные на открытой странице с ценой, с адресом', 'урок-да');
    await svc.reviewPending();
    expect(calls.length).toBe(before);
    expect(statusOf(again)).toBe('dismissed');
    expect(svc.screen.state(null).rules.find((r) => r.id === rule.id)).toMatchObject({ status: 'trial', repeats: 1 });
    expect(svc.screen.state(null).events.find((e) => e.kind === 'repeat')!.text).toContain('правилу минус (1 из 2)');

    // the second repeat: the rule did not work — the keys judge the new wording, told why
    app.clock.advanceDays(1);
    const third = lesson(agent, 'Перед отчётом сверяй каждую цифру со страницей с ценой: только дословно найденные цифры', 'урок-да');
    await svc.reviewPending();
    expect(calls.at(-1)!.text).toContain('не сработало: агент повторил ошибку 2 раза');
    expect(statusOf(third)).toBe('approved');
    const rules = new Map(svc.screen.state(null).rules.map((r) => [r.proposalId, r]));
    expect(rules.get(third)).toMatchObject({ status: 'trial', source: 'keys' });
    expect(rules.get(first)).toMatchObject({ status: 'merged', decidedBy: 'repeat' });
    expect(rules.get(first)!.note).toContain(`заменено правилом #${rules.get(third)!.id}`);
  });

  it('the owner’s rule that did not work is replaced only by his word', async () => {
    app = createTestApp({ now: '2026-12-11T10:00:00', modules: ['agents', 'habitat'] });
    const agent = idOf('hunter');
    const agents = agentsService(app.ctx);
    const svc = new HabitatService(app.ctx, agents, keys().ask);
    seedDecisions(agent);
    await svc.exam.runExam();
    const mine = lesson(agent, 'Пиши в отчёте адрес страницы рядом с каждой ценой', 'урок');
    agents.ownerDesk.proposalAct(mine, true);
    svc.track();
    app.clock.advanceDays(1);
    await svc.reviewPending();
    lesson(agent, 'Указывай адрес страницы рядом с каждой ценой в отчёте', 'урок-да');
    await svc.reviewPending();
    app.clock.advanceDays(1);
    const third = lesson(agent, 'Рядом с каждой ценой в отчёте ставь адрес страницы, где она найдена', 'урок-да');
    await svc.reviewPending();
    // the keys said yes, but the rule is his: the lesson waits on the Altar
    expect(statusOf(third)).toBe('proposed');
    agents.ownerDesk.proposalAct(third, true);
    svc.track();
    const rules = new Map(svc.screen.state(null).rules.map((r) => [r.proposalId, r]));
    expect(rules.get(mine)).toMatchObject({ status: 'merged', decidedBy: 'repeat' });
    expect(rules.get(third)).toMatchObject({ status: 'trial', source: 'owner' });
    const brief = agents.brief(agent);
    expect(brief).not.toContain('Пиши в отчёте адрес страницы рядом с каждой ценой');
    expect(brief).toContain('ставь адрес страницы, где она найдена');
  });

  it('the sleep finds rules that pull apart and writes what the week taught, once a week', async () => {
    app = createTestApp({ now: '2026-12-11T10:00:00', modules: ['agents', 'habitat'] });
    const svc = new HabitatService(app.ctx, agentsService(app.ctx), keys().ask);
    const agent = idOf('hunter');
    svc.lessonRestore(lesson(agent, 'Прикладывай ссылку на портфолио к каждому письму', 'урок'));
    svc.lessonRestore(lesson(agent, 'Не прикладывай ссылку на портфолио к письму', 'урок 2'));
    const lines = svc.night.sleep();
    expect(lines.join('\n')).toContain('правила тянут в разные стороны');
    expect(lines.join('\n')).toMatch(/за неделю: уроков 2, принято 2; новых правил на пробе 2/);
    app.clock.advanceDays(1);
    expect(svc.night.sleep().join('\n')).not.toContain('за неделю');
    app.clock.advanceDays(6);
    expect(svc.night.sleep().join('\n')).toContain('за неделю');
  });
});
