import { awaySections, awayText, type AwaySection, type BrokenJob } from './away';
import { FixPricesSchema } from '@shared/settings';
import { nowIso } from '@main/core/clock';
import { hasTable } from '@main/db/util';
import { toDayKey, ownerHour } from '@shared/dates';
import type { AgentTaskStatus } from './contract';
import { asMailbox, isWriter, mailboxOfWriter, type MailboxId } from './mail/outbox-types';
import { seriesKey } from './cardinal/stall';
import { callStock, idleDuties } from './cardinal/idle-duties';
import { passwordReadable } from './mail/mail-reach';
import { type WorkKind } from './run/dispatch';
import { QUEST_BRIEF } from './cardinal/system-learning';
import { queueQuestionScout } from './cardinal/questions';
import type { AgentsService, AgentsServiceDeps } from './service';
import { OWNER_WAITS } from './owner-waits';

/**
 * The office's own day, part of the agents service: the routine jobs it queues by itself each morning, the scout that
 * finds work nobody asked for, and the «while you were away» report.
 */
export class OfficeDay {
  constructor(
    private readonly svc: AgentsService,
    private readonly deps: AgentsServiceDeps,
  ) {}

  /** The brief of the weekly market check: our current prices and where to compare them. */
  marketBrief(): string {
    let prices = FixPricesSchema.parse({});
    try {
      const raw = (this.deps.db.prepare("SELECT value FROM settings WHERE key = 'outreach'").get() as { value: string } | undefined)?.value;
      if (raw) prices = FixPricesSchema.parse((JSON.parse(raw) as { fixPrices?: unknown }).fixPrices ?? {});
    } catch {
      /* defaults */
    }
    const line = (r: 'us' | 'pl', cur: string) => Object.entries(prices[r]).map(([k, v]) => `${k} ${r === 'us' ? '$' : ''}${v}${cur}`).join(', ');
    return [
      `Наш прайс починок. США: ${line('us', '')}. Польша: ${line('pl', ' zł')}.`,
      // 29.12: the marketplaces answer a program with 403 (27.12: four pages of Fiverr, four refusals), so they are not asked for
      'Сверь с открытым рынком США и Польши: прайсы веб-студий, фрилансеров и служб поддержки сайтов, где цена стоит прямо в тексте страницы (запросы вроде «website repair pricing», «fix SSL certificate price», «naprawa strony cennik», «aktualizacja WordPress cennik»). Fiverr, Upwork и Useme не открывай: программу они не пускают. На каждую позицию до 3–5 реальных цен со ссылками [n], где мы относительно рынка.',
      'Медиану считай только из двух и более найденных цен и помечай, из чего она: «150 zł (посчитано: 100 и 199)». Одна цена: так и пиши, «1 цена», без медианы и без совета менять нашу.',
      'Итог: таблица «позиция → рынок (мин/медиана/макс) → наша цена → совет (оставить / поднять / снизить, на сколько и почему)». Только то, что прочитано; чего не нашёл — «не проверено». Цены сам не меняй: решает Lelouch.',
    ].join('\n');
  }

  /**
   * a mailbox that is switched on, was checked and whose password this computer can read: only then is a writer's daily
   * letters task worth starting (a password saved on another computer reads back empty, nothing could go out)
   */
  mailboxReady(id: string): boolean {
    const r = this.deps.db.prepare("SELECT enabled, verified_at FROM agent_mailboxes WHERE id = ?").get(id) as { enabled: number; verified_at: string | null } | undefined;
    const box = asMailbox(id);
    return Boolean(r?.enabled && r.verified_at) && box !== null && passwordReadable(this.deps, box);
  }

  /**
   * The open result of the same recurring job that still waits for the owner (no new output while the last one is
   * unread). The script writer's weekly ideas waited unseen five Sundays in a row and a sixth was being written; a job
   * whose last result nobody looked at makes no new one until it is looked at. Letter writers are not held here: their
   * waiting tasks wait for letters, and the mailbox balance governs them.
   */
  waitingOfSeries(agentId: number, slug: string, title: string): number | null {
    if (isWriter(slug)) return null;
    const key = seriesKey({ agent: slug, title });
    const rows = this.deps.db.prepare("SELECT id, title FROM agent_tasks WHERE agent_id = ? AND status = 'waiting' ORDER BY id DESC").all(agentId) as { id: number; title: string }[];
    return rows.find((r) => seriesKey({ agent: slug, title: r.title }) === key)?.id ?? null;
  }

  /**
   * Results that wait for the owner and will not be looked at any more: of one recurring
   * job only the newest waits, the older ones are closed as replaced by it; a one-off result that waited two weeks is
   * closed for age. Each says so in its log; the result itself stays in the task. Letter writers are left to the outbox
   * (their tasks close themselves when their letters are decided). Returns how many were closed.
   */
  settleUnseen(now: Date): number {
    const rows = this.deps.db
      .prepare("SELECT t.id, t.agent_id AS agentId, a.slug, t.title, t.updated_at AS at FROM agent_tasks t JOIN agents a ON a.id = t.agent_id WHERE t.status = 'waiting' ORDER BY t.id DESC")
      .all() as { id: number; agentId: number; slug: string; title: string; at: string }[];
    const newest = new Map<string, number>();
    const old = new Date(now.getTime() - 14 * 86_400_000).toISOString();
    let closed = 0;
    for (const r of rows) {
      if (isWriter(r.slug)) continue;
      const key = seriesKey({ agent: r.slug, title: r.title });
      const fresher = newest.get(key);
      if (fresher === undefined) newest.set(key, r.id);
      const why = fresher !== undefined ? `закрыта без просмотра: ту же работу сделала более свежая #${fresher}, она и ждёт тебя` : r.at < old ? 'закрыта за давностью: ждала тебя больше двух недель; результат остался в задаче' : '';
      if (!why) continue;
      try {
        this.svc.appendLog(r.id, why, 'result');
        this.svc.setTask(r.id, 'done');
        closed += 1;
      } catch {
        // gone meanwhile
      }
    }
    return closed;
  }

  /**
   * The factory's own day: once a day (from 08:00, only while autorun is on) the routine jobs are queued by themselves —
   * morning summary, engine report, the project checks and letters for the next leads.
   * `letterRoom`: how many drafts a mailbox can take today. A full one gets no letters tasks: with 72 letters waiting
   * through the holidays, six tasks a day only said «писем не готовлю» (27.12). Letters sent during the day do not open
   * room (they count as sent), so the morning's answer holds all day.
   */
  dailyRoutines(letterRoom: (mailbox: MailboxId) => { room: number; reason: string } = () => ({ room: 1, reason: '' })): number {
    const now = this.deps.clock.now();
    const day = toDayKey(now);
    if (this.svc.meta('autorun') !== '1' || ownerHour(now) < 8 || this.svc.meta('routine_day') === day) return 0;
    const full = new Map<MailboxId, string>();
    const canWrite = (id: MailboxId): boolean => {
      if (!this.mailboxReady(id)) return false;
      const { room, reason } = letterRoom(id);
      if (room > 0) return true;
      full.set(id, reason);
      return false;
    };
    const unseen = this.settleUnseen(now);
    if (unseen) this.svc.ownerDesk.decide('routine', 'skip', null, null, `закрыла неувиденные результаты: ${unseen} (от каждой работы ждёт одна, самая свежая; разовые старше двух недель — за давностью)`);
    const jobs: [string, string, string, WorkKind?][] = [
      ['dispatcher', 'Отчёт по движкам (ежедневно)', 'Состояние движков и бюджет на сегодня.'],
      ['qa', 'Прогнать typecheck и тесты (ежедневно)', 'run_check typecheck и test.'],
      ['llivel', 'Утренняя сводка по офису (ежедневно)', 'Что я заметила за сутки, где перекос, что сделала сама, что предлагаю; ниже счётчики офиса.'],
      ['ledger', 'Учёт отправок (ежедневно)', 'Сколько отправлено, лимиты, follow-up к сроку.'],
      ['hunter', 'Свежие заказы (ежедневно)', 'Новые заказы за сутки по оценке модуля «Заказы».'],
      ['market', 'Рынок: куда входить и что наблюдать дальше (ежедневно)', 'market_board: прочитай замеры. Итог: 3–5 ниш «входить» с цифрами, что изменилось (trend), и добавь market_add 10–15 новых узких фраз рядом с сильными нишами. Ничего не публиковать.'],
    ];
    // a writer whose mailbox is off writes nothing: its daily task only said so every morning
    if (canWrite('pl')) jobs.push(['letters-pl', 'Письма трём следующим лидам Польши (ежедневно)', 'queue_leads language=pl, только приглашающие предложения. Ничего не отправлять.']);
    // the front office's auditor asks the assistants again once a week (Monday): who came into their answers, who fell out
    if (now.getDay() === 1) jobs.push(['fo-auditor', 'Ревизор ИИ: перепроверить рынки старше недели (еженедельно)', 'fo_ask по рынкам, где ответы старше 7 дней: кто появился, кто пропал.']);
    // demos change rarely: their review is weekly (Sunday), the tokens of the week go to letters and offers
    if (now.getDay() === 0) jobs.push(['demo-reviewer', 'Разобрать следующие три демо-сайта (еженедельно)', 'Следующие демо по кругу: проверка качества и метрики кода.']);
    // the market agent (decided 2026-11-03): every Monday our fix prices against the open market
    if (now.getDay() === 1) jobs.push(['scout', 'Рынок цен: сверка прайса починок (еженедельно)', this.marketBrief()]);
    if (now.getDay() === 0) {
      jobs.push(['memory', 'Память за неделю (еженедельно)', 'Что изменилось в хранилище за неделю.']);
      jobs.push(['scriptwriter', 'Идеи постов на неделю (еженедельно)', 'Три идеи для ТГК или рилс: одна строка хука и один смысл на каждую. Только черновик, без публикации.']);
    }
    if (now.getDay() === 0) jobs.push(['janitor', 'Уборка: что копится (еженедельно)', 'Счётчики и предложения, что почистить.']);
    // two of the silent agents get their week back: the code of REVERSE read for risky places on Thursday, and the
    // new interface work of recent.design gathered on Saturday for the day the look of REVERSE is taken up again
    if (now.getDay() === 4) jobs.push(['security', 'Аудит кода REVERSE по шаблонам риска (еженедельно)', 'Поиск мест риска в коде и оценка каждого: безопасно / проверить / риск.']);
    if (now.getDay() === 6) jobs.push(['curator', 'Референсы интерфейсов с recent.design (еженедельно)', 'Новые работы раздела Interface — в заметку системы.']);
    // S3X://SYSTEM learns by itself: the scout every morning, the quests every Sunday (earlier when
    // knowledge piles up, system-learning.ts); «стоп саморазвитию» (meta selfdev = 0) holds only these, «Тишина» all
    if (this.svc.meta('selfdev') !== '0') {
      // the scout runs by the Cardinal's map every few hours (main.ts scoutRhythm), not once a morning
      if (now.getDay() === 0) jobs.push(['llivel', 'Квесты саморазвития (еженедельно)', QUEST_BRIEF, 'plan']);
    }
    // a daily duty nobody takes further goes to Mondays only (cardinal/idle-duties.ts); its first useful result brings it back
    const idle = this.deps.settings.get().reverse.mechanics.idleDuties ? idleDuties(this.deps.db, now, jobs.filter(([, t]) => t.includes('(ежедневно)')).map(([slug, title]) => ({ slug, title }))) : [];
    this.svc.setMeta('idle_duties', JSON.stringify(idle.map((d) => ({ agent: d.agent, title: d.title, answered: d.answered }))));
    const slowed = now.getDay() === 1 ? [] : idle;
    if (slowed.length) this.svc.ownerDesk.decide('routine', 'skip', null, null, `не ставлю сегодня, результат никто не брал в дело ${slowed.length > 1 ? 'у этих работ' : 'у этой работы'} (теперь раз в неделю, по понедельникам): ${slowed.map((d) => `${d.agent} «${d.title}»`).join(', ')}`);
    let made = 0;
    const held: string[] = [];
    for (const [slug, title, brief, kind] of jobs) {
      if (slowed.some((d) => d.slug === slug && d.title === title)) continue;
      const row = this.deps.db.prepare('SELECT id, name FROM agents WHERE slug = ?').get(slug) as { id: number; name: string } | undefined;
      if (!row) continue;
      const waiting = this.waitingOfSeries(row.id, slug, title);
      if (waiting !== null) {
        held.push(`${row.name} (#${waiting})`);
        continue;
      }
      this.svc.createTask(row.id, title, brief, { ...(kind ? { kind } : {}), duty: true });
      made += 1;
    }
    // the office checks itself twice a week (Monday, Thursday), not every day: the days are for work that brings something in
    const healthDay = now.getDay() === 1 || now.getDay() === 4;
    const healthAgents = new Set(['dogfood', 'auditor']);
    for (const r of this.deps.db.prepare('SELECT r.agent_id AS agentId, r.title, r.brief, a.slug FROM agent_routines r JOIN agents a ON a.id = r.agent_id WHERE r.on_ = 1').all() as { agentId: number; title: string; brief: string; slug: string }[]) {
      if (healthAgents.has(r.slug)) continue; // the health conveyor already runs these two
      // a letter writer whose mailbox cannot send writes nothing: its own routine would only say so twice a day
      const box = mailboxOfWriter(r.slug);
      if (box && !canWrite(box)) continue;
      const waiting = this.waitingOfSeries(r.agentId, r.slug, `${r.title} (ежедневно)`);
      if (waiting !== null) {
        held.push(`«${r.title}» (#${waiting})`);
        continue;
      }
      this.svc.createTask(r.agentId, `${r.title} (ежедневно)`, r.brief, { duty: true });
      made += 1;
    }
    if (held.length) this.svc.ownerDesk.decide('routine', 'skip', null, null, `не ставлю, прошлый результат ещё ждёт тебя: ${held.join(', ')}`);
    // questions of the system left waiting (yesterday's cap, a broken chain) get the scout again (questions.ts)
    if (this.svc.meta('selfdev') !== '0' && hasTable(this.deps.db, 'system_questions') && queueQuestionScout(this.deps.db, () => this.deps.clock.now(), this.svc) !== null) made += 1;
    // the front office every day: new companies for the caller in Orlando and around, then the call briefs
    // the US letters conveyor writes for the first mailbox: while it is off, its run only reported «nothing to do» every day
    const daily = healthDay ? ['health'] : [];
    if (canWrite('us')) daily.push('letters');
    for (const [id, reason] of full) this.svc.ownerDesk.decide('routine', 'skip', null, null, `писем для ящика ${id} не заказываю: ${reason}`);
    if (this.deps.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'fo_prospects'").get()) {
      const stock = this.deps.settings.get().reverse.mechanics.idleDuties ? callStock(this.deps.db, now) : null;
      if (stock === null) daily.push('frontoffice');
      else this.svc.ownerDesk.decide('routine', 'skip', null, null, `фронт-офис отдыхает: готовых шпаргалок ${stock}, а звонков не было больше недели; первый звонок вернёт его`);
    }
    for (const slug of daily) {
      this.svc.startPipeline(slug, 'ежедневный запуск');
      made += 1;
    }
    if (now.getDay() === 1) {
      this.svc.startPipeline('weekly', 'недельный круг');
      made += 1;
    }
    this.svc.setMeta('routine_day', day);
    this.scout();
    this.svc.ownerDesk.decide('routine', 'fire', null, null, `дневной круг: поставила ${made} задач`);
    return made;
  }

  /** "While you were away": what the office did since the person last looked. Null when there is nothing to tell. */
  away(broken: readonly BrokenJob[] = []): { since: string; done: number; waiting: number; failed: number; resumed: number; top: { agent: string; title: string; status: AgentTaskStatus }[]; sections: AwaySection[]; text: string } | null {
    const seen = this.svc.meta('last_seen');
    if (!seen) {
      this.svc.setMeta('last_seen', nowIso(this.deps.clock));
      return null;
    }
    const count = (sql: string): number => (this.deps.db.prepare(sql).get(seen) as { n: number }).n;
    const done = count("SELECT COUNT(*) AS n FROM agent_tasks WHERE status = 'done' AND updated_at > ?");
    // what waits for him: not the letters tasks whose letters are approved and only wait for the autosender
    const waiting = (this.deps.db.prepare(`SELECT COUNT(*) AS n FROM agent_tasks t WHERE ${OWNER_WAITS}`).get() as { n: number }).n;
    const failed = count("SELECT COUNT(*) AS n FROM agent_tasks WHERE status = 'failed' AND updated_at > ?");
    const resumed = count("SELECT COUNT(*) AS n FROM agent_events WHERE kind = 'wait' AND text LIKE 'приложение было закрыто%' AND created_at > ?");
    // the rest of REVERSE (away.ts): calls, replies, letters, offers, the portfolio, orders, new leads, the Altar, broken jobs
    const sections = awaySections(this.deps.db, seen, broken);
    if (done + failed + resumed === 0 && waiting === 0 && sections.length === 0) return null;
    const top = (this.deps.db
      .prepare(`SELECT a.name AS agent, t.title, t.status FROM agent_tasks t JOIN agents a ON a.id = t.agent_id WHERE (t.status IN ('done', 'failed') AND t.updated_at > ?) OR (${OWNER_WAITS}) ORDER BY t.updated_at DESC LIMIT 8`)
      .all(seen) as { agent: string; title: string; status: AgentTaskStatus }[]);
    return { since: seen, done, waiting, failed, resumed, top, sections, text: awayText({ since: seen, done, waiting, failed, sections }) };
  }

  markSeen(): void {
    this.svc.setMeta('last_seen', nowIso(this.deps.clock));
  }

  /**
   * Scout (after StarNet's Scout): from what the person has already said, code (no model, no spend) stages ideas, each with its
   * reason. Two sources: work he marked «хорошо» (develop it further) and tasks that failed lately (try again). An idea is
   * proposed once; approving it queues the task, dismissing it denylists its fingerprint for good.
   */
  scout(): number {
    const norm = (t: string): string => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    const now = this.deps.clock.now().getTime();
    const since = (days: number): string => new Date(now - days * 86_400_000).toISOString();
    const open = new Set((this.deps.db.prepare("SELECT title FROM agent_tasks WHERE status IN ('queued', 'running', 'waiting')").all() as { title: string }[]).map((r) => norm(r.title)));
    const stage = (agentId: number, title: string, brief: string, why: string): boolean => {
      const fp = `${agentId}:${norm(title)}`;
      if (open.has(norm(title))) return false;
      const done = this.deps.db.prepare('INSERT OR IGNORE INTO agent_proposals (fingerprint, agent_id, title, brief, why, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(fp, agentId, title.slice(0, 200), brief.slice(0, 2000), why.slice(0, 400), nowIso(this.deps.clock));
      return done.changes > 0;
    };
    // an unanswered idea stays on the Altar until he answers it; nothing expires on its own
    let made = 0;
    const liked = this.deps.db
      .prepare("SELECT f.agent_id AS agentId, f.note, t.title FROM agent_feedback f JOIN agent_tasks t ON t.id = f.task_id WHERE f.verdict = 'good' AND f.created_at >= ? ORDER BY f.id DESC LIMIT 6")
      .all(since(30)) as { agentId: number; note: string; title: string }[];
    // A lesson on serial work («Учебные письма · тренировка 4», «Письма следующим лидам · сегодня 3») is already a rule and the
    // next batch comes anyway: «develop it» would only repeat the series. Only a one-off piece of work is offered further.
    const stem = (t: string): string => norm(t.replace(/\([^)]*\)/g, ' ').replace(/\d+|сегодня|догоняем день|тренировка/gi, ' '));
    const serial = (agentId: number, title: string): boolean =>
      (this.deps.db.prepare('SELECT title FROM agent_tasks WHERE agent_id = ?').all(agentId) as { title: string }[]).filter((r) => stem(r.title) === stem(title)).length > 1;
    for (const l of liked) if (!/^\s*\[урок/i.test(l.note) && !serial(l.agentId, l.title) && stage(l.agentId, `Развить: ${l.title.replace(/^Развить: /, '')}`, `Ты отметил прошлый результат «${l.title}» как хороший: «${l.note}». Сделай следующий шаг в том же направлении, не повторяя сделанное.`, `ты отметил «${l.title}» как хорошее: «${l.note.slice(0, 120)}»`)) made += 1;
    // «again» is offered only while the work is undone: once the task went through, or its plan reached the end without
    // it, or its goal's quest is closed, the card asks for something that is already there (two such cards waited on the
    // Altar on 24.12, a third till 27.12: the access to CrUX had worked for five days)
    const undone = this.deps.db.prepare("SELECT 1 FROM agent_tasks t WHERE t.id = ? AND t.status = 'failed' AND NOT EXISTS (SELECT 1 FROM agent_runs r WHERE r.id = t.run_id AND r.status = 'done') AND NOT EXISTS (SELECT 1 FROM agent_runs r JOIN agent_pipelines p ON p.id = r.pipeline_id JOIN archive_quests q ON q.task_id = CAST(substr(p.slug, 6) AS INTEGER) WHERE r.id = t.run_id AND p.slug LIKE 'goal-%' AND q.done_at IS NOT NULL)");
    for (const p of this.deps.db.prepare("SELECT id, why FROM agent_proposals WHERE status = 'proposed' AND title LIKE 'Ещё раз: %'").all() as { id: number; why: string }[]) {
      const task = /^задача #(\d+) упала/.exec(p.why)?.[1];
      if (task && !undone.get(Number(task))) this.deps.db.prepare('DELETE FROM agent_proposals WHERE id = ?').run(p.id);
    }
    // the system's own learning (scout, sieve, quests) comes back by itself: no «again» or «make it a routine» for it
    const failed = this.deps.db
      .prepare(
        "SELECT agent_id AS agentId, title, brief, id FROM agent_tasks WHERE status = 'failed' AND updated_at >= ? AND origin NOT LIKE 'rhythm:%' AND agent_id NOT IN (SELECT id FROM agents WHERE slug IN ('sys-scout', 'sys-sieve', 'sys-reviewer')) AND title NOT LIKE 'Квесты саморазвития%' ORDER BY updated_at DESC LIMIT 6",
      )
      .all(since(3)) as { agentId: number; title: string; brief: string; id: number }[];
    for (const f of failed) {
      if (f.title.startsWith('Ещё раз: ') || !undone.get(f.id)) continue;
      if (stage(f.agentId, `Ещё раз: ${f.title}`, f.brief, `задача #${f.id} упала за последние три дня и не повторялась`)) made += 1;
    }
    // skill ladder (done by hand three times → automate): the same job done again and again, no complaints, nothing outbound
    // — and not a job a schedule already runs (origin «rhythm:…»: four such ideas for the Pulse waited on the Altar)
    const repeated = this.deps.db
      .prepare(
        `SELECT t.agent_id AS agentId, t.title, t.brief, COUNT(*) AS n FROM agent_tasks t JOIN agents a ON a.id = t.agent_id
         WHERE t.status = 'done' AND a.outbound = 0 AND t.run_id IS NULL AND t.updated_at >= ? AND t.title NOT LIKE '%(ежедневно)%' AND t.title NOT LIKE '%(еженедельно)%'
           AND t.title NOT LIKE 'Сделать рутиной:%' AND t.title NOT LIKE 'Ещё раз:%' AND t.title NOT LIKE 'Развить:%'
           AND a.slug NOT IN ('sys-scout', 'sys-sieve', 'sys-reviewer') AND t.title NOT LIKE 'Квесты саморазвития%'
           AND NOT EXISTS (SELECT 1 FROM agent_feedback f WHERE f.task_id = t.id AND f.verdict = 'bad')
           AND NOT EXISTS (SELECT 1 FROM agent_tasks r WHERE r.agent_id = t.agent_id AND lower(r.title) = lower(t.title) AND r.origin LIKE 'rhythm:%')
         GROUP BY t.agent_id, lower(t.title) HAVING COUNT(*) >= 3 ORDER BY n DESC LIMIT 4`,
      )
      .all(since(30)) as { agentId: number; title: string; brief: string; n: number }[];
    const already = new Set((this.deps.db.prepare('SELECT agent_id AS a, title FROM agent_routines').all() as { a: number; title: string }[]).map((r) => `${r.a}:${norm(r.title)}`));
    for (const r of repeated) {
      if (already.has(`${r.agentId}:${norm(r.title)}`)) continue;
      if (stage(r.agentId, `Сделать рутиной: ${r.title}`, r.brief, `сделано ${r.n} раза за месяц без единой претензии — пора делать самой каждый день (отправки наружу это не касается)`)) made += 1;
    }
    if (made) this.svc.ownerDesk.decide('routine', 'fire', null, null, `разведка: ${made} новых предложений ждут твоего решения`);
    return made;
  }
}
