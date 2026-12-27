/**
 * The day of S3X://SYSTEM told in Llivel's voice: what I noticed, where the balance is off, what I
 * did by myself, what I propose. Code reads it from the records, no model: every line carries the numbers it stands on
 * (a count with its day, #letter, #task, the job that broke and since when), so the story cannot be made up. It describes
 * the state of the system; it claims no feelings. It replaces the morning summary's bare counters, which listed eight
 * «ждёт да» lines of the same writer every morning and said nothing about what was wrong.
 */
import type { AppContext } from '@main/core/context';
import { hasTable } from '@main/db/util';
import { toDayKey, weekdayIndex } from '@shared/dates';
import { SUPPLY_FLOOR, writableFirstLetters } from '@modules/leads/api';
import { asMailbox, isWriter } from '../mail/outbox-types';
import { dayMonth, holidayResume, sendDaysBetween } from '../mail/send-window';
import type { AgentsService } from '../service';
import { checkAudit, doubtfulChecks } from './check-audit';
import { precedentsEffect } from './precedents';
import { reviewStats } from '../run/code-review';
import { lettersOf } from './letters-fate';
import { questDeficits, snapshotDrives, systemDrives } from './drives';
import { trainLeadValue } from './lead-value';
import { SCOUT_SLUG } from './system-learning';
import { TRUST_TITLE, trustLadder } from './trust';

export interface Reflection {
  noticed: string[];
  skew: string[];
  did: string[];
  propose: string[];
}

const DAY = 86_400_000;
/** «11.12» */
const ddmm = (iso: string): string => `${iso.slice(8, 10)}.${iso.slice(5, 7)}`;
const count = (ctx: AppContext, sql: string, ...args: unknown[]): number => (ctx.db.prepare(sql).get(...args) as { n: number } | undefined)?.n ?? 0;
const plural = (n: number, one: string, few: string, many: string): string => {
  const d = n % 10;
  const h = n % 100;
  return d === 1 && h !== 11 ? one : d >= 2 && d <= 4 && (h < 12 || h > 14) ? few : many;
};

export function dayReflection(ctx: AppContext, svc: AgentsService, now: Date): Reflection {
  const r: Reflection = { noticed: [], skew: [], did: [], propose: [] };
  const since = new Date(now.getTime() - DAY).toISOString();
  const today = now.toISOString().slice(0, 10);
  const yesterday = new Date(now.getTime() - DAY).toISOString().slice(0, 10);

  // the replies come first: they are what all the rest is for
  const replies = ctx.db
    .prepare("SELECT id, title FROM agent_tasks WHERE title LIKE 'Ответ лиду #%' AND created_at >= ? ORDER BY id")
    .all(since) as { id: number; title: string }[];
  if (replies.length) r.noticed.push(`ответили лиды: ${replies.slice(0, 4).map((t) => `${t.title.replace(/^Ответ лиду\s*/, '')} (черновик ответа — задача #${t.id})`).join('; ')}`);

  if (hasTable(ctx.db, 'agent_outbox')) {
    const sent = count(ctx, "SELECT COUNT(*) AS n FROM agent_outbox WHERE status = 'sent' AND sent_at >= ?", since);
    if (sent) r.noticed.push(`за сутки ушло ${sent} ${plural(sent, 'письмо', 'письма', 'писем')}`);
    const held = count(ctx, "SELECT COUNT(*) AS n FROM agent_outbox WHERE status = 'held'");
    if (held) r.noticed.push(`на проверке ${held} ${plural(held, 'письмо', 'письма', 'писем')}: на Алтаре сверху те, что вероятнее отпустить`);
    const ready = ctx.db.prepare("SELECT mailbox, COUNT(*) AS n FROM agent_outbox WHERE status = 'ready' GROUP BY mailbox").all() as { mailbox: string | null; n: number }[];
    const stuck = ready.filter((b) => {
      const box = asMailbox(b.mailbox);
      return box !== null && !svc.officeDay.mailboxReady(box);
    });
    for (const b of stuck) r.skew.push(`${b.n} ${plural(b.n, 'письмо готово', 'письма готовы', 'писем готовы')} к отправке из ящика ${b.mailbox}, но с этого компьютера не уйдут: пароль ящика сохранён на другом`);
    if (stuck.length) r.propose.push('на главном компьютере свести базу: готовые письма уйдут сами, каждое после перепроверки сайта');
    // 50 letters stood ready and the summary said nothing — letters that wait days are the news
    const readyAll = ready.reduce((a, b) => a + b.n, 0);
    const lastSent = (ctx.db.prepare("SELECT MAX(sent_at) AS at FROM agent_outbox WHERE status = 'sent'").get() as { at: string | null }).at;
    const idleDays = lastSent ? Math.floor((now.getTime() - Date.parse(lastSent)) / DAY) : null;
    // the holidays are a pause by decision, not a skew: the summary says when letters go again, and the days they could
    // not go do not count as idle ones
    const holidays = ctx.settings.get().reverse.mechanics.holidays;
    const resume = holidays ? holidayResume('us', now) : null;
    if (readyAll && resume) r.noticed.push(`праздники: ${readyAll} ${plural(readyAll, 'письмо ждёт', 'письма ждут', 'писем ждут')}, ящики США снова шлют с ${dayMonth(resume)}`);
    else if (readyAll && !stuck.length && idleDays !== null && idleDays >= 3 && sendDaysBetween('us', new Date(Date.parse(lastSent!)), now, holidays) >= 3)
      r.skew.push(`${readyAll} ${plural(readyAll, 'письмо готово', 'письма готовы', 'писем готовы')}, а последнее ушло ${ddmm(lastSent!)} (${idleDays} ${plural(idleDays, 'день', 'дня', 'дней')} назад); ящик шлёт пн–пт с 15:00 по Варшаве, когда компьютер включён`);
    // what the letters bring back (quality.ts lettersOf): many sent and not one answer is the biggest skew of all
    const out = lettersOf(ctx.db);
    const answered = out.outcomes.reply + out.outcomes.optout;
    if (out.sent >= 30 && answered === 0)
      r.skew.push(`из ${out.sent} отправленных писем ни одного ответа (автоответов ${out.outcomes.autoreply}, вернулось ${out.outcomes.bounce}); разбивка по темам — «Качество» → «отдача писем»`);
    else if (answered) r.noticed.push(`письма: ответили ${out.outcomes.reply}, отказались ${out.outcomes.optout} из ${out.sent} отправленных`);
  }

  // S3X://SYSTEM learns only while its scout brings finds (system-learning.ts): an empty round or a silent archive is said
  const scout = ctx.db
    .prepare("SELECT t.id, t.result FROM agent_tasks t JOIN agents a ON a.id = t.agent_id WHERE a.slug = ? AND t.status = 'done' AND t.updated_at >= ? AND t.title NOT LIKE 'Вопрос системы%' ORDER BY t.id DESC LIMIT 1")
    .get(SCOUT_SLUG, since) as { id: number; result: string } | undefined;
  if (scout && /Находок нет|Поиск сейчас недоступен|Ничего нового/.test(scout.result)) r.skew.push(`разведчик системы вернулся без находок (задача #${scout.id}): ${scout.result.split('\n')[0]!.replace(/[*_`]/g, '').slice(0, 140)}`);
  if (hasTable(ctx.db, 'archive_items')) {
    const lastFind = (ctx.db.prepare('SELECT MAX(created_at) AS at FROM archive_items').get() as { at: string | null }).at;
    const quiet = lastFind ? Math.floor((now.getTime() - Date.parse(lastFind)) / DAY) : null;
    if (quiet !== null && quiet >= 3) r.skew.push(`архив S3X://SYSTEM молчит: последняя находка ${ddmm(lastFind!)} (${quiet} ${plural(quiet, 'день', 'дня', 'дней')})`);
  }

  if (hasTable(ctx.db, 'leads')) {
    const stock = writableFirstLetters(ctx.db, 'en');
    const lastSearch = hasTable(ctx.db, 'finder_auto') ? (ctx.db.prepare('SELECT cell, at FROM finder_auto ORDER BY at DESC LIMIT 1').get() as { cell: string; at: string } | undefined) : undefined;
    if (stock < SUPPLY_FLOOR) {
      r.skew.push(`для первых писем США в очереди ${stock} ${plural(stock, 'лид', 'лида', 'лидов')} при пороге ${SUPPLY_FLOOR}${lastSearch ? `; поиск новых мест последний раз ${ddmm(lastSearch.at)} (${lastSearch.cell.replace('|', ', ')})` : ''}`);
      const builders = count(
        ctx,
        "SELECT COUNT(*) AS n FROM leads WHERE language = 'en' AND channel = 'email' AND contact <> '' AND do_not_contact = 0 AND status = 'new' AND screen_state IN ('weak', 'strong') AND coalesce(json_extract(screen_detail, '$.builder'), '') <> ''",
      );
      if (builders >= 50) r.propose.push(`${builders} лидов США на конструкторах (Squarespace, Wix, GoDaddy…) лежат без письма: продать им починку нечего, пока нет второго продукта для таких сайтов. Выбор продукта за тобой (вопрос с 21.11)`);
    }
    const declined = count(ctx, 'SELECT COUNT(*) AS n FROM leads WHERE notes LIKE ? OR notes LIKE ?', `%[автор писем ${ddmm(today)},%`, `%[автор писем ${ddmm(yesterday)},%`);
    if (declined) r.did.push(`убрала из очереди ${declined} ${plural(declined, 'лид', 'лида', 'лидов')}, которым автор писем сам отказал: причина у каждого в заметках`);
  }

  // Claude is the one engine with a real ceiling here (the Eye's Pro): yesterday's requests and who took them
  const claude = ctx.db.prepare("SELECT slot, name, req_cap AS cap FROM agent_engines WHERE enabled = 1 AND (name LIKE 'Claude%' OR model IN ('sonnet', 'opus', 'haiku'))").all() as { slot: number; name: string; cap: number }[];
  // the habitat's keys answer on Claude too (the night's exam alone took 48 of the 83): their share is told apart
  const keys = (table: string): number =>
    hasTable(ctx.db, table) ? count(ctx, `SELECT COUNT(*) AS n FROM ${table} WHERE substr(at, 1, 10) = ? AND (model IN ('sonnet', 'opus', 'haiku') OR model LIKE 'claude%')`, yesterday) : 0;
  const habitat = { exam: keys('habitat_exam_answers'), lessons: keys('habitat_reviews'), letters: keys('habitat_letter_scores') };
  const habitatAll = habitat.exam + habitat.lessons + habitat.letters;
  for (const e of claude) {
    const used = count(ctx, 'SELECT req AS n FROM agent_engine_days WHERE day = ? AND slot = ?', yesterday, e.slot);
    if (!used) continue;
    const top = ctx.db
      .prepare("SELECT a.name, COUNT(*) AS n FROM agent_tasks t JOIN agents a ON a.id = t.agent_id WHERE t.engine_slot = ? AND substr(t.updated_at, 1, 10) = ? GROUP BY a.name ORDER BY n DESC LIMIT 3")
      .all(e.slot, yesterday) as { name: string; n: number }[];
    const share = [
      habitatAll && claude.length === 1 ? `ключи «Среды» ${habitatAll} (${[habitat.exam ? `экзамен ${habitat.exam}` : '', habitat.lessons ? `уроки ${habitat.lessons}` : '', habitat.letters ? `письма ${habitat.letters}` : ''].filter(Boolean).join(', ')})` : '',
      top.length ? `задачи Офиса, больше всего — ${top.map((t) => `${t.name} ${t.n}`).join(', ')}` : '',
    ].filter(Boolean);
    r.noticed.push(`${e.name} ${ddmm(yesterday)}: ${used}${e.cap ? ` из ${e.cap}` : ''} ${plural(e.cap || used, 'запрос', 'запроса', 'запросов')}${share.length ? `; ${share.join('; ')}` : ''}`);
  }

  // whether the similar decisions shown to the writers help (precedents.ts), once enough of their letters are decided
  const eff = precedentsEffect(ctx.db, new Date(now.getTime() - 30 * DAY).toISOString());
  if (eff.with.decided >= 5) {
    const pct = (a: number, b: number) => (b ? Math.round((a / b) * 100) : 0);
    const was = eff.without.decided ? ` (без них ${pct(eff.without.accepted, eff.without.decided)}% из ${eff.without.decided})` : '';
    r.noticed.push(
      `письма с похожими решениями: из ${eff.with.decided} решённых принято ${pct(eff.with.accepted, eff.with.decided)}%${was}, цель ≥55%; проверки разобрали ${pct(eff.with.caught, eff.with.letters)}% (без них ${pct(eff.without.caught, eff.without.letters)}%)`,
    );
    if (eff.without.decided >= 5 && pct(eff.with.accepted, eff.with.decided) + 10 < pct(eff.without.accepted, eff.without.decided))
      r.propose.push('похожие решения пока не помогают письмам: посмотреть, какие случаи подбираются (строки «похожие решения для …» в журнале задачи)');
  }

  // the checks checked (check-audit.ts): a letter check the reviewers overrule more often than they agree with
  const doubtful = doubtfulChecks(checkAudit(ctx.db, new Date(now.getTime() - 30 * DAY).toISOString()));
  for (const c of doubtful.slice(0, 2))
    r.skew.push(`проверка писем «${c.kind}» ошибается чаще, чем права: за 30 дней поверх её пометки отпустили ${c.overruled} ${plural(c.overruled, 'письмо', 'письма', 'писем')}, с ней сняли ${c.upheld}${c.example ? ` (последнее — письмо #${c.example})` : ''}`);
  if (doubtful.length) r.propose.push(`перепроверить ${doubtful.length === 1 ? 'эту проверку' : 'эти проверки'} на настоящих письмах (как 11.12: «ЛОЖЬ: сайт не открывается» стояла на письмах про битую картинку)`);

  // the Eye's second look at REVERSE's commits (code-review.ts): how often it found something
  const rev = reviewStats(ctx.db, since);
  if (rev.reviewed) {
    const pct = Math.round((rev.issues / rev.reviewed) * 100);
    r.noticed.push(
      `Глаз проверил ${rev.reviewed} ${plural(rev.reviewed, 'коммит', 'коммита', 'коммитов')} REVERSE: с замечаниями ${rev.issues} (${pct}%)${rev.bugs ? `, точно сломано в ${rev.bugs}` : ''}${rev.unclear ? `, неясно ${rev.unclear}` : ''}${rev.waiting ? `; ждут проверки ещё ${rev.waiting}` : ''}`,
    );
    if (rev.issues) r.propose.push(`замечания Глаза ждут терминала: ${rev.latest.map((l) => `${l.sha} «${l.subject}» (${l.n})`).join('; ')} — Лливель читает их через MCP code_reviews и чинит`);
  }

  for (const b of ctx.health.outside().slice(0, 4)) r.noticed.push(`${b.label}: закрыто с той стороны${b.failingSince ? ` с ${ddmm(b.failingSince)}` : ''}, чинить у нас нечего, проверяю раз в сутки`);

  for (const b of ctx.health.broken().slice(0, 4)) {
    r.skew.push(`${b.label}: ${b.lastError}${b.failingSince ? ` (с ${ddmm(b.failingSince)})` : ''}`);
    // what the job itself says to do, when it is something for a person (a stall's hint only points at its task)
    if (b.hint && !b.label.startsWith('застой:')) r.propose.push(`${b.label}: ${b.hint}`);
  }

  // the lead value model (lead-value.ts): trains by itself once enough leads answered; said when it changes state
  const value = trainLeadValue(ctx.db, now);
  if (value.trainedAt && value.trainedAt >= new Date(now.getTime() - 86_400_000).toISOString())
    r.noticed.push(
      `модель ценности лидов обучилась на ${value.rows} письмах (ответов ${value.positives}): качество на отложенных ${value.auc === null ? '—' : value.auc.toFixed(2)}${value.state === 'useful' ? ' — уже лучше случая, может расставлять очередь (включаешь ты)' : ' — пока не лучше случая'}`,
    );

  // the system's deficits (drives.ts): the two biggest are said, and the day's snapshot is kept for the trend
  const drives = systemDrives(ctx.db, now);
  snapshotDrives(ctx.db, now, drives);
  // said on the quests' day (Sunday) or when a deficit grew by a fifth in a week, not every morning the same
  const grew = drives.filter((d) => d.id !== 'energy' && d.deficit !== null && d.before !== null && d.deficit - d.before >= 0.2);
  const aims = now.getDay() === 0 ? questDeficits(drives, 2) : grew;
  if (aims.length)
    r.noticed.push(
      `${now.getDay() === 0 ? 'самые большие дефициты системы' : 'дефицит вырос за неделю'}: ${aims.map((d) => `${d.title} ${d.value} при уставке ${d.target}`).join('; ')} — на них нацелены квесты (Офис → Качество)`,
    );

  const altar = (hasTable(ctx.db, 'altar_items') ? count(ctx, "SELECT COUNT(*) AS n FROM altar_items WHERE status = 'waiting'") : 0) + count(ctx, "SELECT COUNT(*) AS n FROM agent_proposals WHERE status = 'proposed'");
  if (altar) r.noticed.push(`на Алтаре ждут тебя: ${altar}`);
  // on Mondays, the week of offers (bids): what went out, what got an answer, and all of them so far (22.12)
  if (hasTable(ctx.db, 'bids') && weekdayIndex(toDayKey(now)) === 0) {
    const weekAgo = toDayKey(new Date(now.getTime() - 7 * DAY));
    const n = (sql: string, ...args: unknown[]): number => (ctx.db.prepare(sql).get(...args) as { n: number }).n;
    const worked = "(replied_on IS NOT NULL OR status IN ('chosen', 'won'))";
    const sent = n("SELECT COUNT(*) AS n FROM bids WHERE status <> 'withdrawn' AND sent_on >= ?", weekAgo);
    const all = n("SELECT COUNT(*) AS n FROM bids WHERE status <> 'withdrawn'");
    if (all) {
      const answered = n(`SELECT COUNT(*) AS n FROM bids WHERE ${worked} AND (replied_on >= ? OR (replied_on IS NULL AND updated_at >= ?))`, weekAgo, weekAgo);
      r.noticed.push(`оферты за неделю: ушло ${sent}, ответили ${answered}; всего ответили ${n(`SELECT COUNT(*) AS n FROM bids WHERE ${worked}`)} из ${all}, выбрали ${n("SELECT COUNT(*) AS n FROM bids WHERE status IN ('chosen', 'won')")} (подробно: Лиды → Исходы)`);
    }
  }
  // the daily duties that went to nobody (idle-duties.ts): said in the summary while they stay on Mondays
  try {
    const idle = JSON.parse(svc.meta('idle_duties') ?? '[]') as { agent: string; title: string; answered: number }[];
    if (idle.length)
      r.skew.push(`работа без получателя, теперь раз в неделю: ${idle.map((d) => `${d.agent} «${d.title.replace(/\s*\(ежедневно\)$/, '')}» (${d.answered} результатов за 30 дней, в дело ни одного)`).join('; ')} — нужен тот, кто ими пользуется, или пусть так и остаётся`);
  } catch {
    // an unreadable note is no reason to lose the summary
  }
  // the trust ladder (trust.ts): a step earned or lost since the last summary is said once, with what it stands on
  const ladder = trustLadder(ctx.db, now, ctx.settings.get().reverse.autonomy);
  let was: Record<string, number> = {};
  try {
    was = JSON.parse(ctx.state.get('trust.levels') ?? '{}') as Record<string, number>;
  } catch {
    was = {};
  }
  for (const t of ladder) {
    const before = was[t.agent];
    if (before === undefined || before === t.level) continue;
    if (t.level > before) r.noticed.push(`${t.agent} поднялся по лестнице доверия: «${TRUST_TITLE[t.level]}» — ${t.streak} дел подряд дошли до дела`);
    else r.skew.push(`${t.agent} опустился по лестнице доверия до «${TRUST_TITLE[t.level]}»${t.broke ? `: ${t.broke}` : ''}`);
  }
  // the night's sorting of the agents' memory (memory-sleep.ts), said the morning after
  try {
    const sleep = JSON.parse(ctx.state.get('memory.sleep.last') ?? 'null') as { day: string; agents: number; folded: number; back: number } | null;
    if (sleep && sleep.day === toDayKey(now) && (sleep.folded || sleep.back))
      r.did.push(`ночью свела память ${sleep.agents} ${plural(sleep.agents, 'агента', 'агентов', 'агентов')}: склеено повторов ${sleep.folded}, вернулось забытых поправок ${sleep.back}`);
  } catch {
    // an unreadable note of the night is no reason to lose the summary
  }
  ctx.state.set('trust.levels', JSON.stringify(Object.fromEntries(ladder.map((t) => [t.agent, t.level]))));
  // the Cardinal's loop stops at the gate: quests nobody decided for a week give the headquarters nothing to be judged on
  if (hasTable(ctx.db, 'archive_quests')) {
    const stale = ctx.db
      .prepare("SELECT MIN(q.created_at) AS oldest, COUNT(*) AS n FROM archive_quests q JOIN agent_proposals p ON p.id = q.proposal_id WHERE p.status = 'proposed' AND q.who IN ('terminal', 'office') AND q.created_at <= ?")
      .get(new Date(now.getTime() - 7 * DAY).toISOString()) as { oldest: string | null; n: number };
    if (stale.n)
      r.skew.push(
        `квестов S3X://SYSTEM ждут твоего «да» дольше недели: ${stale.n} (старший с ${ddmm(stale.oldest!)}) — пока квест не решён и не сделан, штаб не сдаёт свой экзамен (карта → «Самопроверка»)`,
      );
  }
  const waiting = (ctx.db.prepare("SELECT a.slug FROM agent_tasks t JOIN agents a ON a.id = t.agent_id WHERE t.status = 'waiting'").all() as { slug: string }[]).filter((t) => !isWriter(t.slug)).length;
  if (waiting) r.noticed.push(`ждут твоего «да» в Офисе: ${waiting} (задачи писем не считаю: они ждут сами письма)`);

  // what the balance did by itself: the routine's «skip» decisions of the last day
  const balance = ctx.db.prepare("SELECT reason FROM agent_decisions WHERE source = 'routine' AND kind = 'skip' AND at >= ? ORDER BY id").all(since) as { reason: string }[];
  for (const reason of [...new Set(balance.map((d) => d.reason))].slice(-3)) r.did.push(reason);
  // engines switched off because they want payment or a new key (runner.ts): the decision is the owner's
  const off = ctx.db.prepare("SELECT params FROM activity WHERE module = 'agents' AND kind = 'engine.off' AND at >= ? ORDER BY id").all(since) as { params: string }[];
  for (const o of off) {
    const p = JSON.parse(o.params || '{}') as { name?: string; error?: string };
    r.did.push(`выключила движок ${p.name ?? '?'} до твоего решения: нужна оплата или ключ (${p.error ?? ''}) — включить в Офис → Движки`);
  }

  return r;
}

/** The reflection as the morning summary's text; the counters of the office follow it in one line. */
export function reflectionText(r: Reflection, day: string): string {
  const part = (title: string, lines: string[]) => (lines.length ? `${title}\n${lines.map((l) => `- ${l}`).join('\n')}` : '');
  const body = [part('Что я заметила:', r.noticed), part('Где перекос:', r.skew), part('Что сделала сама:', r.did), part('Что предлагаю:', r.propose)].filter(Boolean).join('\n\n');
  return `**Сводка Лливель · ${ddmm(day)}**\n\n${body || 'Ничего заметного: всё идёт своим ходом.'}`;
}

