import type { AppContext } from '@main/core/context';
import { FORMS, KEYS } from './contract';
import type { LessonCase } from './keys';
import { EXAM_SET } from './numbers';

/**
 * Demo rows for the habitat (Settings → demo data, the web preview, ui-check): a week of the office's runs, lessons
 * the keys judged, rules in every state, two exams and the stream. Rows are tracked by id for «remove demo data»; the
 * pair's outcome per lesson (keyed by its proposal) goes with the proposal by cascade. Made-up texts only.
 */
export function seedHabitatDemo(ctx: AppContext): void {
  const db = ctx.db;
  const now = ctx.clock.now().getTime();
  const at = (hoursAgo: number): string => new Date(now - hoursAgo * 3_600_000).toISOString();
  const idOf = (slug: string): number | null => (db.prepare('SELECT id FROM agents WHERE slug = ?').get(slug) as { id: number } | undefined)?.id ?? null;

  const useful = ['Нашла 3 заказа с бюджетом и ссылками, каждый открыла', 'Собрала 5 лидов с живыми сайтами и проверенным адресом', 'Разбор: 2 сделки по правилам, итог записан', 'Письма готовы: 4 черновика в очереди, факты сверены'];
  const empty = ['Сегодня писем не готовлю: нет подходящих лидов', 'Новых заказов не вышло найти: нечего сказать'];
  const plan: [string, number, number, number][] = [
    ['letters', 16, 0.75, 0.06],
    ['pulse-trader', 14, 0.5, 0.2],
    ['hunter', 9, 0.62, 0.12],
    ['pulse-news', 7, 0.86, 0],
    ['market', 6, 0.5, 0.17],
    ['qa', 6, 0.83, 0],
    ['dispatcher', 5, 1, 0],
    ['fo-hunter', 5, 0.4, 0.2],
    ['fo-coach', 4, 0.75, 0],
    ['ledger', 3, 0.67, 0],
    ['memory', 2, 0.5, 0.5],
  ];
  const task = db.prepare("INSERT INTO agent_tasks (agent_id, title, brief, status, result, created_at, updated_at, engine_slot, engine_model) VALUES (?, ?, '', ?, ?, ?, ?, 1, ?)");
  for (const [slug, total, share, failShare] of plan) {
    const agent = idOf(slug);
    if (agent === null) continue;
    for (let i = 0; i < total; i += 1) {
      const k = i / total;
      const status = k < failShare ? 'failed' : 'done';
      const result = status === 'failed' ? 'движок не ответил вовремя' : k < failShare + share ? useful[i % useful.length]! : empty[i % empty.length]!;
      const when = at(2 + ((i * 37 + slug.length * 11) % 150));
      const id = Number(task.run(agent, `Демо-задача ${i + 1}`, status, result, when, when, i % 3 ? 'sonnet' : 'nemotron-550b').lastInsertRowid);
      ctx.demo.track('agent_tasks', id);
    }
  }
  for (const slug of ['hunter', 'letters']) {
    const agent = idOf(slug);
    if (agent === null) continue;
    const id = Number(db.prepare("INSERT INTO agent_tasks (agent_id, title, brief, status, result, created_at, updated_at) VALUES (?, ?, '', 'running', '', ?, ?)").run(agent, slug === 'hunter' ? 'Заказы Useme: лента за утро' : 'Письма следующим лидам · сегодня', at(0.2), at(0.1)).lastInsertRowid);
    ctx.demo.track('agent_tasks', id);
  }

  // one finished run with its steps, for the task journal: what the agent chose, called and got back
  const scout = idOf('hunter');
  if (scout !== null) {
    const steps: [string, string, Record<string, unknown> | null][] = [
      ['start', 'старт: Заказы Useme: разбор утренней ленты', null],
      ['engine', 'распределитель: поиск и разбор заказов → сначала быстрый движок', null],
      ['engine', 'Nemotron (nemotron-550b): ответ, 1840 ток.', { engine: 'Nemotron', model: 'nemotron-550b', tokens: 1840, ms: 3200, step: 1 }],
      ['tool', 'useme_feed({"category":"strony-www","limit":20}) → {"jobs":[…]}', { tool: 'useme_feed', args: '{"category":"strony-www","limit":20}', result: '{"jobs":[{"id":1,"title":"Landing dla gabinetu","budget":"1500 zł"},{"id":2,"title":"Sklep WooCommerce","budget":"4000 zł"}],"total":2}', ok: true, ms: 840, step: 1 }],
      ['say', 'Два заказа подходят по бюджету, открываю оба, чтобы проверить, что они ещё открыты.', null],
      ['engine', 'Nemotron (nemotron-550b): ответ, 2210 ток.', { engine: 'Nemotron', model: 'nemotron-550b', tokens: 2210, ms: 2700, step: 2 }],
      ['tool', 'web_open({"url":"https://useme.example/job/1"}) → {"status":"open"…}', { tool: 'web_open', args: '{"url":"https://useme.example/job/1"}', result: '{"status":"open","offers":4,"deadline":"20.12"}', ok: true, ms: 1260, step: 2 }],
      ['tool', 'web_open({"url":"https://useme.example/job/2"}) → {"error":"timeout"}', { tool: 'web_open', args: '{"url":"https://useme.example/job/2"}', result: '{"error":"timeout after 15 s"}', ok: false, ms: 15000, step: 2 }],
      ['wait', 'Nemotron: сбой связи, повтор через 2,0 с', null],
      ['engine', 'Nemotron (nemotron-550b): ответ, 960 ток.', { engine: 'Nemotron', model: 'nemotron-550b', tokens: 960, ms: 1900, step: 3 }],
      ['result', 'в отчёт: 1 живой заказ, второй не открылся — помечен «проверить руками»', null],
    ];
    const t0 = now - 26 * 60_000;
    const id = Number(db.prepare("INSERT INTO agent_tasks (agent_id, title, brief, status, result, log, created_at, updated_at) VALUES (?, ?, '', 'done', ?, ?, ?, ?)").run(scout, 'Заказы Useme: разбор утренней ленты', 'Живой заказ: «Landing dla gabinetu», 1500 zł, до 20.12. Второй не открылся, проверить руками.', `${steps.map((x) => x[1]).join('\n')}\n`, new Date(t0).toISOString(), new Date(t0 + 40_000).toISOString()).lastInsertRowid);
    ctx.demo.track('agent_tasks', id);
    const ev = db.prepare('INSERT INTO agent_events (task_id, agent_id, peer_id, kind, text, created_at, meta) VALUES (?, ?, NULL, ?, ?, ?, ?)');
    steps.forEach(([kind, text, meta], i) => ev.run(id, scout, kind, text, new Date(t0 + i * 3500).toISOString(), meta ? JSON.stringify(meta) : null));
  }

  const hunter = idOf('hunter');
  const writer = idOf('letters');
  const trader = idOf('pulse-trader');
  if (hunter === null || writer === null || trader === null) return;
  const proposal = db.prepare("INSERT INTO agent_proposals (fingerprint, agent_id, title, brief, why, status, created_at, kind) VALUES (?, ?, ?, ?, ?, ?, ?, 'lesson')");
  const review = db.prepare("INSERT INTO habitat_reviews (item, item_id, key, verdict, p, reason, model, at) VALUES ('lesson', ?, ?, ?, ?, ?, ?, ?)");
  const words = (pid: number, l: [string, number, string], e: [string, number, string], hoursAgo: number): void => {
    ctx.demo.track('habitat_reviews', Number(review.run(pid, 'llivel', l[0], l[1], l[2], 'nemotron-550b', at(hoursAgo)).lastInsertRowid));
    ctx.demo.track('habitat_reviews', Number(review.run(pid, 'eye', e[0], e[1], e[2], 'sonnet', at(hoursAgo)).lastInsertRowid));
  };
  const lessons: { agent: number; text: string; why: string; status: string; hours: number; l: [string, number, string]; e: [string, number, string] }[] = [
    { agent: hunter, text: 'Открывать страницу заказа перед тем, как вносить его в отчёт', why: 'в отчёте был заказ, который уже закрыт', status: 'approved', hours: 70, l: ['accept', 0.82, 'конкретно и про его стандарт: только живые заказы'], e: ['accept', 0.78, 'в шагах заказ взят из ленты без открытия'] },
    { agent: writer, text: 'Не писать «нет онлайн-записи», если на сайте есть кнопка Book', why: 'проверка сайта нашла запись, письмо снято', status: 'approved', hours: 50, l: ['accept', 0.9, 'это его прошлое решение: ложный довод снимается'], e: ['accept', 0.86, 'проверка сайта в шагах нашла форму записи'] },
    { agent: trader, text: 'Не входить в монету без объёма за последний час', why: 'демо-сделка ушла в минус на пустом рынке', status: 'approved', hours: 30, l: ['accept', 0.74, 'полезно, не спорит с его правилами'], e: ['accept', 0.7, 'объём в шагах был почти нулевой'] },
    { agent: hunter, text: 'Всегда писать отчёт длиной в страницу', why: 'отчёт показался коротким', status: 'dismissed', hours: 20, l: ['reject', 0.2, 'длина не цель: он просит короче'], e: ['reject', 0.25, 'из шагов не следует, что короткий отчёт был ошибкой'] },
    { agent: writer, text: 'Спрашивать у владельца каждое письмо отдельно', why: 'письмо долго ждало в очереди', status: 'proposed', hours: 3, l: ['reject', 0.3, 'он уже смотрит очередь: лишнее трение'], e: ['accept', 0.6, 'письмо правда ждало двое суток'] },
  ];
  // the pair's outcome per lesson: these rows go with their proposals (ON DELETE CASCADE) when demo data is removed
  const pairRow = db.prepare('INSERT INTO habitat_lessons (proposal_id, agent_id, pair, tries, decided_by, created_at, updated_at) VALUES (?, ?, ?, 0, ?, ?, ?)');
  const pids: number[] = [];
  lessons.forEach((l, i) => {
    const pid = Number(proposal.run(`demo-lesson:${i}`, l.agent, l.text, l.text, l.why, l.status, at(l.hours)).lastInsertRowid);
    ctx.demo.track('agent_proposals', pid);
    words(pid, l.l, l.e, l.hours - 0.5);
    const pair = l.l[0] === l.e[0] ? l.l[0] : 'split';
    pairRow.run(pid, l.agent, pair, pair === 'split' ? '' : 'keys', at(l.hours - 0.5), at(l.hours - 0.5));
    pids.push(pid);
  });

  const rule = db.prepare(
    `INSERT INTO habitat_rules (agent_id, proposal_id, text, why, status, source, trial_from, base_runs, base_useful, runs, useful, bad, decided_at, decided_by, note, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const rules: [number, number | null, string, string, string, number, number, number, number, number, string | null, string, string][] = [
    [hunter, pids[0]!, lessons[0]!.text, lessons[0]!.why, 'proven', 70, 6, 3, 5, 4, at(20), 'guard', 'проба: 5 задач, с толком 80 %, до правила 50 %'],
    [writer, pids[1]!, lessons[1]!.text, lessons[1]!.why, 'trial', 50, 9, 6, 3, 3, null, '', ''],
    [trader, pids[2]!, lessons[2]!.text, lessons[2]!.why, 'trial', 30, 10, 5, 1, 0, null, '', ''],
    [writer, null, 'Ставить цену из прайса, а не придумывать свою', 'цена в письме не совпала с прайсом', 'proven', 160, 8, 5, 6, 5, at(110), 'guard', 'проба: 6 задач, с толком 83 %, до правила 63 %'],
    [trader, null, 'Входить только после двух зелёных свечей', 'сделка на первом же движении', 'rolled', 140, 9, 6, 5, 2, at(96), 'guard', 'после правила с толком 40 % задач, до него было 67 %'],
  ];
  for (const r of rules) {
    const [agent, pid, text, why, status, hours, baseRuns, baseUseful, runs, use, decidedAt, by, note] = r;
    const id = Number(rule.run(agent, pid, text, why, status, pid === null ? 'owner' : 'keys', at(hours), baseRuns, baseUseful, runs, use, 0, decidedAt, by, note, at(hours), decidedAt ?? at(hours)).lastInsertRowid);
    ctx.demo.track('habitat_rules', id);
  }

  const run = db.prepare(`INSERT INTO habitat_exam_runs (started_at, finished_at, status, total, done, summary, set_no) VALUES (?, ?, 'done', ?, ?, ?, ${EXAM_SET})`);
  const summary = (pair: number, l: number, e: number, brier: number) =>
    JSON.stringify({
      pair: { n: 24, agree: pair, brier },
      keys: { llivel: { n: 24, agree: l, brier: brier + 0.03 }, eye: { n: 24, agree: e, brier: brier - 0.02 } },
      domains: { letter: { n: 14, agree: pair - 0.04, brier: brier + 0.02 }, task: { n: 10, agree: pair + 0.05, brier: brier - 0.03 } },
      models: { llivel: 'nemotron-550b', eye: 'sonnet' },
    });
  const runs = [run.run(at(190), at(189.6), 48, 48, summary(0.71, 0.67, 0.75, 0.19)), run.run(at(22), at(21.7), 48, 48, summary(0.83, 0.79, 0.88, 0.14))].map((r) => Number(r.lastInsertRowid));
  for (const id of runs) ctx.demo.track('habitat_exam_runs', id);

  // the same lessons in another form, after both exams (the answers go with their run)
  const item = db.prepare('INSERT INTO habitat_form_items (proposal_id, lesson_case, created_at) VALUES (?, ?, ?)');
  const answer = db.prepare("INSERT INTO habitat_form_answers (run_id, item_id, key, form, verdict, p, model, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
  for (const [i, pid] of pids.slice(0, 4).entries()) {
    const l = lessons[i]!;
    const c: LessonCase = { agent: { name: 'агент', department: '', role: '' }, rules: ['писать короче', 'ставить дату у факта'], pending: [], task: null, why: l.why, lesson: l.text, misses: [] };
    const id = Number(item.run(pid, JSON.stringify(c), at(190)).lastInsertRowid);
    ctx.demo.track('habitat_form_items', id);
    for (const [week, runId] of runs.entries())
      for (const key of KEYS) {
        const yes = i !== 3;
        const form = FORMS[(week + i) % FORMS.length]!;
        const slipped = form === 'rough' && key === 'llivel' && i === 1;
        const model = key === 'eye' ? 'sonnet' : 'nemotron-550b';
        answer.run(runId, id, key, '', yes ? 'accept' : 'reject', yes ? 0.8 : 0.15, model, at(week ? 21.6 : 189.5));
        answer.run(runId, id, key, form, yes && !slipped ? 'accept' : 'reject', yes && !slipped ? 0.78 : 0.2, model, at(week ? 21.6 : 189.5));
      }
  }

  const log = db.prepare('INSERT INTO habitat_log (at, kind, text, agent_id) VALUES (?, ?, ?, ?)');
  const events: [number, string, string, number | null][] = [
    [190, 'exam', 'экзамен ключей: пара угадала 71 % из 24, Брайер 0.19; решать самим пока нельзя: пара угадала 71 %, нужно 80 %', null],
    [96, 'rolled', 'страж снял правило «Входить только после двух зелёных свечей»: после правила с толком 40 % задач, до него было 67 %', trader],
    [70, 'keys', `оба ключа за урок «${lessons[0]!.text}»`, hunter],
    [50, 'keys', `оба ключа за урок «${lessons[1]!.text}»`, writer],
    [30, 'trial', `урок «${lessons[2]!.text}» на пробе: 5 задач агента покажут, помогает ли`, trader],
    [22, 'exam', 'экзамен ключей: пара угадала 83 % из 24, Брайер 0.14; ключам можно решать самим', null],
    [20, 'proven', `правило закреплено: «${lessons[0]!.text}» (проба: 5 задач, с толком 80 %, до правила 50 %)`, hunter],
    [20, 'dismiss', `урок «${lessons[3]!.text}» отпущен ключами (вернуть можно в «Среде»)`, hunter],
    [3, 'split', `ключи разошлись на уроке «${lessons[4]!.text}»: решаешь ты (Алтарь)`, writer],
  ];
  for (const [hours, kind, text, agent] of events) ctx.demo.track('habitat_log', Number(log.run(at(hours), kind, text, agent).lastInsertRowid));
}
