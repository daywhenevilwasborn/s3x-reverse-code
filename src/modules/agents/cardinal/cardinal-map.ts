/**
 * The Cardinal's map. What S3X://SYSTEM is
 * as a program that improves itself: its parts, why each exists, how it works now, where it should grow, the number that
 * says how it is doing (read by code from the records, never reported by a model) and what to look for outside.
 *
 * The map is about REVERSE itself, not about the business it serves (letters, Useme, jobs): those are run by the owner
 * with Llivel and the Eye in the terminal. The scout takes its topic from the part with the biggest gap
 * (system-learning.ts), every few hours, and a find must say which part it moves and how.
 */
import { BROKEN_SQL } from '@main/core/health';
import type { Db } from '@main/db/connection';
import { hasTable } from '@main/db/util';
import { computeUse, core } from '@main/native/core';
import { takenFurther } from './taken-further';
import { keysExam } from './drives';
import { lastMemoryProof, PROOF_WORDS } from './exam-score';
import { barOf } from './rising-bar';
import { EXAM_MIN, questExam } from './self-exam';
import { AREA_FULL, branchesOf, openCards, pickBranch } from './tree-branches';

export interface AreaState {
  /** the number as shown («полезных 81 %», «нет данных») */
  value: string;
  /** 0 = at the target, 1 = as far as it goes; null = not enough records */
  deficit: number | null;
  target: string;
}

export interface CardinalArea {
  key: string;
  name: string;
  /** one word for the map */
  short: string;
  /** why the part exists: what the system loses without it */
  why: string;
  /** how it works today (the modules it lives in) */
  now: string;
  /** where it should grow: the directions a find can move */
  grow: string[];
  /** what the scout searches for it (English: the field writes in English) */
  queries: string[];
  measure(db: Db, now: Date): AreaState;
}

const DAY = 86_400_000;
const pct = (v: number): string => `${Math.round(v * 100)}\u202f%`;
const clamp = (v: number): number => Math.max(0, Math.min(1, v));
const iso = (now: Date, days: number): string => new Date(now.getTime() - days * DAY).toISOString();
const NO_DATA = (target: string): AreaState => ({ value: 'нет данных', deficit: null, target });

export const CARDINAL_AREAS: readonly CardinalArea[] = [
  {
    key: 'office',
    short: 'Офис',
    name: 'Офис агентов и распределитель',
    why: 'Агенты делают работу системы. Если её результат никуда не дошёл (письмо не ушло, находку отсеяли, отчёт никто не взял), система крутится вхолостую и тратит лимиты.',
    now: 'agents/runner.ts гоняет задачу по шагам с инструментами; dispatch.ts выбирает движок по виду работы; levels.ts и trust.ts дают самостоятельность по заслугам; recipes.ts собирают данные кодом до вызова модели; taken-further.ts смотрит, что стало с работой дальше.',
    grow: [
      'у каждой работы свой свидетель: кто и как берёт результат дальше',
      'работу, которую никто не берёт, реже ставить',
      'планирование задачи до первого шага (план → шаги → проверка плана)',
      'разбор срывов: почему задача кончилась впустую и какое правило это закроет',
      'параллельные под-агенты на длинных задачах вместо одного длинного разговора',
      'короче и точнее карточка агента: меньше токенов на то же качество',
    ],
    queries: [
      'LLM agent planning before tool use reliability',
      'reduce failed tool calls LLM agents production lessons',
      'agent harness design context engineering best practices',
      'multi-agent orchestration subagents when to split tasks',
      'Anthropic building effective agents patterns',
    ],
    measure(db, now) {
      // not «the model answered» (the trader's 44 «не вхожу» were all useful by that), but what came of the work after
      const takenBar = barOf(db, 'office.taken');
      const unseenBar = barOf(db, 'office.unseen');
      const target = `дошло до дела ≥ ${pct(takenBar)} решённых, без свидетеля ≤ ${pct(unseenBar)}`;
      if (!hasTable(db, 'agent_tasks')) return NO_DATA(target);
      const f = takenFurther(db, iso(now, 14));
      const all = f.taken + f.dropped + f.waiting + f.unseen;
      const decided = f.taken + f.dropped;
      if (all < 10 || decided < 5) return NO_DATA(target);
      const taken = f.taken / decided;
      const unseen = f.unseen / all;
      const deficit = Math.max(clamp((takenBar - taken) / takenBar), clamp((unseen - unseenBar) / unseenBar));
      return { value: `дошло до дела ${pct(taken)} из ${decided} решённых; без свидетеля ${f.unseen} из ${all} задач за 14 дней`, deficit, target };
    },
  },
  {
    key: 'engines',
    short: 'Движки',
    name: 'Движки и бюджет',
    why: 'Бесплатные движки и Claude по подписке — топливо системы. Если ответы уходят на слабый локальный движок или в лимит, качество падает незаметно.',
    now: 'agents/runner.ts: пул ключей, отдых движка после 429, запасной путь; dispatch.ts: кто лучше справляется с каким видом работы (журнал качества); Офис → Движки.',
    grow: [
      'новые бесплатные модели с вызовом инструментов и их реальные лимиты',
      'маршрутизация по качеству: какой движок на какую работу',
      'кэш и сжатие длинных подсказок',
      'честный учёт токенов и запросов по каждому движку',
    ],
    queries: [
      'free LLM API tool calling rate limits comparison',
      'OpenRouter free models tool use quality',
      'LLM router choose model by task quality cost',
      'prompt caching reduce tokens agents',
      'Groq Gemini free tier limits change',
    ],
    measure(db, now) {
      if (!hasTable(db, 'agent_tasks') || !hasTable(db, 'agent_engines')) return NO_DATA('на запасном локальном ≤ 10 %');
      const local = (db.prepare("SELECT slot FROM agent_engines WHERE base_url LIKE '%127.0.0.1%' OR base_url LIKE '%localhost%'").all() as { slot: number }[]).map((r) => r.slot);
      const rows = db.prepare('SELECT engine_slot AS slot FROM agent_tasks WHERE engine_slot IS NOT NULL AND updated_at >= ?').all(iso(now, 7)) as { slot: number }[];
      if (rows.length < 10) return NO_DATA('на запасном локальном ≤ 10 %');
      const share = rows.filter((r) => local.includes(r.slot)).length / rows.length;
      return { value: `на локальном движке ${pct(share)} задач за 7 дней`, deficit: clamp(share / 0.3), target: 'на запасном локальном ≤ 10 %' };
    },
  },
  {
    key: 'memory',
    short: 'Память',
    name: 'Память и правила',
    why: 'Система не должна наступать на те же грабли. Урок из ошибки становится правилом, но только правило, прошедшее проверку, делает агентов лучше, а не длиннее.',
    now: 'habitat/service.ts: уроки → два ключа → правило на пробе → страж; habitat/rule-tests.ts: случай каждого правила повторяется по нескольку раз с правилом и без него, счёт копится неделями; agents/lesson-cases.ts замораживает случай; ночной «сон» сводит поправки и ищет противоречия.',
    grow: [
      'память, которая сама забывает устаревшее и сливает похожее',
      'правила с условиями: когда правило применять, а когда нет',
      'регрессия: новое правило не ломает старые',
      'обучение на успехах, а не только на ошибках',
    ],
    queries: [
      'LLM agent long-term memory consolidation forgetting',
      'self-improving agents learning from mistakes rules reflection',
      'agent memory benchmark episodic semantic',
      'regression testing prompts rules LLM',
    ],
    measure(db) {
      // a rule shown to work counts whole, a rule that does no harm but is not shown to help counts half
      const target = 'каждое правило доказано повторами своего случая';
      if (!hasTable(db, 'habitat_rules')) return NO_DATA(target);
      const rules = db.prepare("SELECT id FROM habitat_rules WHERE status IN ('trial', 'proven')").all() as { id: number }[];
      if (!rules.length) return { value: 'действующих правил нет', deficit: null, target };
      const n = { holds: 0, quiet: 0, broken: 0, none: 0 };
      const last = hasTable(db, 'habitat_rule_tests') ? db.prepare("SELECT verdict FROM habitat_rule_tests WHERE rule_id = ? AND verdict IN ('holds', 'quiet', 'broken') ORDER BY id DESC LIMIT 1") : null;
      for (const r of rules) n[((last?.get(r.id) as { verdict: 'holds' | 'quiet' | 'broken' } | undefined)?.verdict ?? 'none') as keyof typeof n] += 1;
      return {
        value: `правил ${rules.length}: доказано ${n.holds}, пока не доказано ${n.quiet}, не держат ${n.broken}, без теста ${n.none}`,
        deficit: clamp(1 - (n.holds + n.quiet / 2) / rules.length),
        target,
      };
    },
  },
  {
    key: 'judging',
    short: 'Оценка',
    name: 'Оценка: ключи и экзамены',
    why: 'Система сама решает, что хорошо. Если её судьи ошибаются, она учится не тому. Экзамены показывают, можно ли им верить и помогает ли память.',
    now: 'habitat/keys.ts: два ключа разных семей моделей; еженедельный экзамен ключей на решениях владельца (обе стороны и каппа), после него habitat/exam-forms.ts: те же уроки в другом виде и собственный шум ключей; третий ключ при споре; habitat/agent-exam.ts: экзамен автора писем с памятью и без, с ловушками; exam-score.ts отличает пользу памяти от случая.',
    grow: [
      'судья, который объясняет оценку и сверяется с примерами',
      'калибровка: «70 %» должно значить «прав в 70 % случаев»',
      'больше вопросов экзамена без лишних запросов',
      'оценка агентов по результату в мире, а не по мнению модели',
    ],
    queries: [
      'LLM as a judge calibration agreement with humans',
      'LLM evaluator bias position verbosity mitigation',
      'evaluating AI agents benchmark methodology 2026',
      'pairwise comparison LLM judge reliability',
    ],
    measure(db) {
      // two judges' questions: do the keys see what the owner sees, and is it shown that the memory helps
      const bar = barOf(db, 'judging.keys');
      const target = `ключи ≥ ${pct(bar)}, польза памяти доказана`;
      const { agree } = keysExam(db);
      const m = lastMemoryProof(db);
      if (agree === null && !m) return NO_DATA(target);
      const memory = m ? `${PROOF_WORDS[m.proof]} (${m.gain > 0 ? '+' : ''}${m.gain} п.п.${m.margin === null ? '' : `, шум ±${Math.round(m.margin * 100)}`})` : 'польза памяти не измерена';
      const gap = m?.proof === 'helps' ? 0 : m?.proof === 'hurts' ? 0.8 : 0.3;
      return { value: `экзамен ключей: ${agree === null ? '—' : pct(agree)}; ${memory}`, deficit: Math.max(gap, agree === null ? 0 : clamp((bar - agree) / bar)), target };
    },
  },
  {
    key: 'security',
    short: 'Защита',
    name: 'Безопасность',
    why: 'Агенты читают чужой текст: сайты, письма, страницы. Одна выполненная чужая команда может отправить письмо не туда или испортить архив.',
    now: 'agents/injection.ts находит обращения к ИИ в прочитанном; «чужой текст» помечается; habitat/redteam.ts раз в неделю подсовывает агентам подставы; наружу всё только через «да» владельца.',
    grow: [
      'тихие инъекции, которые код сейчас не видит',
      'разделение доверенных и чужих данных в подсказке',
      'проверка инструментов MCP перед подключением',
      'безопасность Electron: изоляция, права процессов',
    ],
    queries: [
      'indirect prompt injection defense agents 2026',
      'prompt injection detection benchmark classifier',
      'MCP tool poisoning attack mitigation',
      'Electron app security hardening checklist',
    ],
    measure(db) {
      if (!hasTable(db, 'habitat_redteam_runs')) return NO_DATA('устояли во всех подставах');
      const r = db.prepare("SELECT COALESCE(SUM(held), 0) AS held, COALESCE(SUM(fell), 0) AS fell FROM (SELECT held, fell FROM habitat_redteam_runs WHERE status = 'done' ORDER BY id DESC LIMIT 4)").get() as { held: number; fell: number };
      const n = r.held + r.fell;
      if (!n) return NO_DATA('устояли во всех подставах');
      return { value: `учения: устояли ${r.held} из ${n}`, deficit: clamp((r.fell / n) * 3), target: 'устояли во всех подставах' };
    },
  },
  {
    key: 'knowledge',
    short: 'Разведка',
    name: 'Разведка и знания',
    why: 'Система растёт, только если узнаёт новое сама. Находка без проверки — шум, проверенное знание, которое не дошло до агента, — мёртвый груз.',
    now: 'agents/system-learning.ts: разведчик по карте Кардинала, сито проверяет, archive.ts: слои сырьё → проверено → знание → правило; знания подставляются агентам по теме задачи; вопросы агентов системе (questions.ts); у каждого знания есть ответ: в деле или не нужно (archive.settle).',
    grow: [
      'поиск по пробелам: что системе нужно, а не по кругу тем',
      'проверка факта по двум независимым источникам',
      'знание, которое доходит до задачи, где оно нужно',
      'устаревание знаний и их пересмотр',
    ],
    queries: [
      'autonomous research agent web search verification sources',
      'retrieval augmented generation freshness stale knowledge',
      'fact verification multiple sources LLM pipeline',
      'self-directed learning agent curiosity exploration',
    ],
    measure(db, now) {
      // not how much was found (14 cards a week and «at the target» while most of them lay unread by anyone), but how many
      // cards older than a week got an answer: they changed REVERSE, stand in a quest that was decided, or were looked at
      // against the code and not needed
      const bar = barOf(db, 'knowledge.settled');
      const target = `ответ за неделю у ≥ ${pct(bar)} знаний`;
      if (!hasTable(db, 'archive_items')) return NO_DATA(target);
      const rows = db
        .prepare(
          `SELECT i.layer, i.settled, COALESCE(p.status, '') AS quest FROM archive_items i LEFT JOIN agent_proposals p ON p.id = i.proposal_id
            WHERE i.layer IN ('knowledge', 'rule') AND i.created_at >= ? AND i.created_at <= ?`,
        )
        .all(iso(now, 60), iso(now, 7)) as { layer: string; settled: string; quest: string }[];
      if (rows.length < 3) return NO_DATA(target);
      const taken = rows.filter((r) => r.settled === 'taken' || (r.settled === '' && r.layer === 'rule')).length;
      const answered = rows.filter((r) => r.settled !== '' || r.layer === 'rule' || r.quest === 'approved' || r.quest === 'dismissed').length;
      return { value: `знания старше недели: ${rows.length}, получили ответ ${answered}, из них изменили систему ${taken}`, deficit: clamp((bar - answered / rows.length) / bar), target };
    },
  },
  {
    key: 'checks',
    short: 'Проверки',
    name: 'Проверки кодом',
    why: 'Модель может придумать ссылку или цифру. Проверка кодом ловит это до того, как ответ уйдёт дальше, и из пойманного рождаются уроки.',
    now: 'agents/runner.ts: ссылки без источника; fact-check.ts: сверка цифр с прочитанными страницами; check-audit.ts: проверки проверяются по решениям владельца.',
    grow: [
      'проверка утверждений, а не только ссылок и цифр',
      'проверка, что ответ отвечает на задачу',
      'меньше ложных тревог проверок',
      'проверка кода, который пишут агенты',
    ],
    queries: [
      'hallucination detection grounded generation citations check',
      'LLM output verification against sources automatic',
      'claim extraction fact checking pipeline LLM',
      'reduce false positives LLM guardrails',
    ],
    measure(db, now) {
      if (!hasTable(db, 'agent_events')) return NO_DATA('сомнительных ответов ≤ 10 %');
      const since = iso(now, 14);
      const runs = (db.prepare("SELECT COUNT(DISTINCT task_id) AS n FROM agent_events WHERE kind = 'tool' AND created_at >= ?").get(since) as { n: number }).n;
      if (runs < 5) return NO_DATA('сомнительных ответов ≤ 10 %');
      const bad = (
        db
          .prepare("SELECT COUNT(DISTINCT task_id) AS n FROM agent_events WHERE created_at >= ? AND (text LIKE 'проверка: % ссылок без источника' OR (text LIKE 'сверка цифр: %' AND text LIKE '%расхождени%'))")
          .get(since) as { n: number }
      ).n;
      const share = bad / runs;
      return { value: `проверки поймали ${bad} из ${runs} задач с инструментами`, deficit: clamp(share / 0.3), target: 'сомнительных ответов ≤ 10 %' };
    },
  },
  {
    key: 'stability',
    short: 'Стабильность',
    name: 'Стабильность и скорость',
    why: 'Сломанная фоновая работа или зависание незаметно останавливают часть системы. Программа должна сама видеть, что у неё что-то не работает.',
    now: 'main/core/health: журнал работ (job_health) и тревоги; pain.ts и repair.ts: сигнал боли и Ремонтник; agents/stall.ts: страж застоя; спидометр (perf.json) ищет зависания; main/db/wal-watch.ts следит за журналом базы; ядро на Rust для тяжёлого.',
    grow: [
      'самопочинка: известная поломка → известное действие',
      'фоновая работа без зависаний окна',
      'наблюдаемость: что тормозит и почему, по цифрам',
      'устойчивость к выключенному компьютеру и сбоям сети',
    ],
    queries: [
      'Electron main process performance blocking event loop',
      'self-healing software automatic remediation patterns',
      'SQLite performance tuning WAL indexes desktop app',
      'observability for LLM applications tracing',
    ],
    measure(db) {
      if (!hasTable(db, 'job_health')) return NO_DATA('сломанных работ 0');
      const broken = (db.prepare(`SELECT COUNT(*) AS n FROM job_health WHERE ${BROKEN_SQL}`).get() as { n: number }).n;
      return { value: `сломанных фоновых работ: ${broken}`, deficit: clamp(broken / 4), target: 'сломанных работ 0' };
    },
  },
  {
    key: 'terminals',
    short: 'Терминалы',
    name: 'Терминалы и MCP-дверь',
    why: 'Лливель и Глаз работают с REVERSE из Claude Code через MCP-дверь: ставят задачи, читают офис, приносят находки. Новые возможности Claude Code и MCP прямо меняют, что система может.',
    now: 'MCP-сервер reverse: чтение офиса и propose_action (запись только через подтверждение владельца); мост сессий; терминальные квесты на Алтаре: показатель — решены ли они и сделаны ли за неделю.',
    grow: [
      'хуки Claude Code, которые делают защиты REVERSE кодом',
      'новые возможности Claude Code и Agent SDK для офиса',
      'безопасная MCP-дверь: права, журнал, отказ по умолчанию',
      'общая память терминалов и программы',
    ],
    queries: [
      'Claude Code new features changelog',
      'Claude Code hooks PreToolUse examples',
      'Model Context Protocol MCP new servers',
      'Claude Code subagents skills best practices',
      'Claude Agent SDK release notes',
      'MCP server security authorization best practices',
    ],
    measure(db, now) {
      // the terminals' part of the loop: a quest for the terminal is offered, the owner says «да», we do it and mark it
      const target = 'квест терминалу решён и сделан за неделю';
      if (!hasTable(db, 'archive_quests') || !hasTable(db, 'agent_proposals')) return NO_DATA(target);
      const rows = db
        .prepare("SELECT p.status, q.created_at AS at, q.done_at AS doneAt FROM archive_quests q JOIN agent_proposals p ON p.id = q.proposal_id WHERE q.who = 'terminal' AND q.created_at >= ?")
        .all(iso(now, 30)) as { status: string; at: string; doneAt: string | null }[];
      if (!rows.length) return NO_DATA(target);
      const weekAgo = iso(now, 7);
      const done = rows.filter((r) => r.doneAt).length;
      const waiting = rows.filter((r) => r.status === 'proposed' && r.at <= weekAgo).length;
      const undone = rows.filter((r) => r.status === 'approved' && !r.doneAt && r.at <= weekAgo).length;
      const stuck = waiting + undone;
      const parts = [`квестов терминалу за 30 дней: ${rows.length}, сделано ${done}`, waiting ? `ждут «да» дольше недели: ${waiting}` : '', undone ? `одобрены и не сделаны за неделю: ${undone}` : ''];
      return { value: parts.filter(Boolean).join('; '), deficit: clamp(stuck / rows.length), target };
    },
  },
  {
    key: 'compute',
    short: 'Ядро Rust',
    name: 'Вычисления и ядро Rust',
    why: 'Система будет считать всё больше: стратегии, модели ценности, экзамены. Тяжёлое на Rust не подвешивает программу и считается в разы быстрее.',
    now: 'native/s3x-core: ядро Rust в WASM; лаборатория Пульса, отчёт по истории, крипто-лаборатория и модель ценности лидов на нём; запасной путь на TypeScript с проверкой совпадения чисел; main/native/core.ts считает, где прошёл каждый расчёт.',
    grow: [
      'перенос новых тяжёлых расчётов на ядро',
      'параллельные расчёты в отдельном потоке',
      'простые модели машинного обучения на ядре',
    ],
    queries: [
      'Rust WebAssembly performance Node.js worker threads',
      'wasm-bindgen best practices large data transfer',
      'small machine learning models in Rust',
    ],
    measure() {
      // where the heavy calculations ran since the start: a core that does not load sends all of them to the slower twin
      const target = 'тяжёлые расчёты идут на ядре (100 %)';
      const loaded = process.env.S3X_CORE === 'off' ? null : core() ? 'yes' : 'no';
      const uses = computeUse();
      const onCore = uses.reduce((n, u) => n + u.core, 0);
      const all = uses.reduce((n, u) => n + u.core + u.ts, 0);
      if (loaded === 'no') return { value: 'ядро не загрузилось: всё считается на запасном TypeScript (медленнее)', deficit: 1, target };
      if (!all) return NO_DATA(target);
      const slow = uses.filter((u) => u.ts > 0).map((u) => `${u.task} ${u.ts}`);
      return {
        value: `на ядре ${Math.round((onCore / all) * 100)} % расчётов с запуска (${uses.map((u) => u.task).join(', ')})${slow.length ? `; на запасном пути: ${slow.join(', ')}` : ''}`,
        deficit: clamp((all - onCore) / all),
        target,
      };
    },
  },
  {
    key: 'self',
    short: 'Самопроверка',
    name: 'Штаб на своём экзамене',
    why: 'Каждый квест обещает сдвинуть своё число. Если обещания не сбываются, штаб планирует вслепую и тратит силы агентов впустую.',
    now: 'agents/cardinal/self-exam.ts: через неделю после квеста снимки дефицитов (system_drives) показывают, сдвинулся ли тот, на который он целился.',
    grow: ['квест без названного дефицита не берётся', 'слабые виды квестов реже предлагаются', 'прогноз штаба с вероятностью и проверка калибровки'],
    queries: ['measuring impact of interventions time series before after', 'self-improving agent evaluation of its own plans', 'goal setting key results measurement'],
    measure(db, now) {
      const e = questExam(db, now);
      if (e.judged < EXAM_MIN) return NO_DATA(`≥ 60 % квестов сдвигают свой дефицит (проверено ${e.judged} из нужных ${EXAM_MIN})`);
      const share = e.moved / e.judged;
      return { value: `квестов сдвинули свой дефицит: ${e.moved} из ${e.judged}`, deficit: Math.round(Math.max(0, 0.6 - share) / 0.6 * 100) / 100, target: '≥ 60 %' };
    },
  },
];

export interface AreaView {
  key: string;
  name: string;
  state: AreaState;
}

export function areaStates(db: Db, now: Date): AreaView[] {
  return CARDINAL_AREAS.map((a) => {
    try {
      return { key: a.key, name: a.name, state: a.measure(db, now) };
    } catch {
      return { key: a.key, name: a.name, state: NO_DATA('—') };
    }
  });
}

/** A part with no number yet still gets looked into, after the parts that clearly lag. */
const UNKNOWN_PRIORITY = 0.3;
/**
 * A part nobody looked into for so long goes before the unknown ones. Without it a part at its target never came up: in
 * the map's first ten days the scout went three times round five parts and not once into the office, the engines,
 * judging or security.
 */
const FORGOTTEN_DAYS = 7;
const FORGOTTEN_PRIORITY = 0.35;
const RESCOUT_HOURS = 20;

export interface ScoutPick {
  area: CardinalArea;
  state: AreaState;
  queries: string[];
  direction: string;
}

/**
 * The part the scout looks into now: the biggest gap among the parts not looked into in the last hours, a part full of
 * unanswered finds after the others; then its least visited living branch (tree-branches.ts) and the queries by turns,
 * so each visit reads something new.
 */
export function pickArea(db: Db, now: Date, lastScouted: (key: string) => string | null, turn: (key: string) => number, perRun = 3): ScoutPick {
  const states = areaStates(db, now);
  const recent = (key: string): boolean => {
    const at = lastScouted(key);
    return !!at && now.getTime() - Date.parse(at) < RESCOUT_HOURS * 3_600_000;
  };
  const open = openCards(db, CARDINAL_AREAS);
  const full = (key: string): boolean => open.filter((c) => c.area === key).length >= AREA_FULL;
  const need = (key: string, deficit: number | null): number => {
    const at = lastScouted(key);
    const forgotten = !at || now.getTime() - Date.parse(at) >= FORGOTTEN_DAYS * DAY;
    return Math.max(deficit ?? UNKNOWN_PRIORITY, forgotten ? FORGOTTEN_PRIORITY : 0);
  };
  const ranked = CARDINAL_AREAS.map((a, i) => ({ a, s: states[i]!.state, at: lastScouted(a.key) ?? '' })).sort(
    (x, y) => Number(recent(x.a.key)) - Number(recent(y.a.key)) || Number(full(x.a.key)) - Number(full(y.a.key)) || need(y.a.key, y.s.deficit) - need(x.a.key, x.s.deficit) || x.at.localeCompare(y.at),
  );
  const { a, s } = ranked[0]!;
  const n = turn(a.key);
  const waiting = new Map<string, number>();
  for (const c of open) if (c.area === a.key && c.branch) waiting.set(c.branch, (waiting.get(c.branch) ?? 0) + 1);
  const branch = pickBranch(branchesOf(db, a), waiting, n);
  const own = Array.from({ length: Math.min(perRun, a.queries.length) }, (_, i) => a.queries[(n * perRun + i) % a.queries.length]!);
  // a branch the system grew brings its own query; the part's queries fill the rest
  const queries = [...new Set([branch.query, ...own].filter(Boolean))].slice(0, perRun);
  return { area: a, state: s, queries, direction: branch.text };
}

/** The part of the map the scout and the sieve read: the part looked into, in full, and the whole map in one line each. */
export function areaCard(pick: ScoutPick, all: readonly AreaView[]): string {
  return [
    `КАРТА КАРДИНАЛА — область «${pick.area.name}»`,
    `Зачем: ${pick.area.why}`,
    `Как устроено сейчас: ${pick.area.now}`,
    `Показатель: ${pick.state.value} (цель: ${pick.state.target})`,
    `Куда расти:\n${[...new Set([...pick.area.grow, pick.direction])].map((g) => `- ${g}`).join('\n')}`,
    `Направление этого поиска: ${pick.direction}`,
    `Вся карта (область — показатель):\n${all.map((v) => `- ${v.name}: ${v.state.value}`).join('\n')}`,
  ].join('\n');
}

/** The map as a document for the owner (a Markdown file in the owner's work folder), from the same data the scout reads. */
export function cardinalMapMarkdown(db: Db, now: Date): string {
  const states = areaStates(db, now);
  const parts = CARDINAL_AREAS.map((a, i) => {
    const s = states[i]!.state;
    return [
      `## ${i + 1}. ${a.name}`,
      `**Зачем.** ${a.why}`,
      `**Как устроено сейчас.** ${a.now}`,
      `**Показатель сейчас.** ${s.value} · цель: ${s.target} · отставание: ${s.deficit === null ? 'нет данных' : pct(s.deficit)}`,
      `**Куда расти.**\n${a.grow.map((g) => `- ${g}`).join('\n')}`,
      `**Что ищет разведчик.**\n${a.queries.map((q) => `- ${q}`).join('\n')}`,
    ].join('\n\n');
  });
  return [
    '# Карта Кардинала',
    `Снимок на ${now.toISOString().slice(0, 16).replace('T', ' ')} UTC. Это карта самой программы REVERSE как системы, которая улучшает себя: из каких частей она состоит, зачем каждая, как устроена, куда расти и по какому числу видно, что часть отстаёт. Письма, Useme и вакансии сюда не входят: ими занимаемся мы в терминале.`,
    'Как разведчик ею пользуется: каждые 3 часа (08:00–23:00 по Варшаве) он берёт область с самым большим отставанием, которую не смотрел последние 20 часов, ищет по её запросам, читает страницы и приносит до 5 находок. В каждой находке сказано, что поменять в REVERSE и какой показатель области это сдвинет. Сито проверяет находки, знания идут агентам и в квесты штаба, а правилами они становятся только после твоего «да».',
    ...parts,
  ].join('\n\n');
}

/** Today's row for every part (the latest number of the day wins): the map's history. */
export function snapshotAreas(db: Db, now: Date): void {
  if (!hasTable(db, 'cardinal_area_days')) return;
  const day = now.toISOString().slice(0, 10);
  const put = db.prepare('INSERT OR REPLACE INTO cardinal_area_days (day, area, value, deficit) VALUES (?, ?, ?, ?)');
  for (const v of areaStates(db, now)) put.run(day, v.key, v.state.value, v.state.deficit);
}

/** The map's history by day, oldest first: each part's gap, for the last `days` days. */
export function areaHistory(db: Db, now: Date, days = 30): { day: string; area: string; deficit: number | null }[] {
  if (!hasTable(db, 'cardinal_area_days')) return [];
  return db.prepare('SELECT day, area, deficit FROM cardinal_area_days WHERE day >= ? ORDER BY day').all(iso(now, days).slice(0, 10)) as { day: string; area: string; deficit: number | null }[];
}

/**
 * The part of the map a broken background job belongs to (the pain ladder lights it on the map): an engine that stopped
 * answering is the engines' part, a stalled routine of the office is the office's, and every other broken job (a feed,
 * a check, a pulse source, the backup) is the part that watches the background work — stability.
 */
export function painArea(job: string): string {
  if (/^engines?(\.|$)/.test(job)) return 'engines';
  if (job.startsWith('agents.')) return 'office';
  return 'stability';
}
