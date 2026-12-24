/**
 * The chronicle as the habitat shows it: chapters by week with the
 * week's main event as the headline, the agents' exam («память ±п.п.») and the biggest deficit of the week, and the
 * whole record behind any line on a click. Read only: nothing here writes.
 */
import type { Db } from '@main/db/connection';
import { hasTable } from '@main/db/util';
import { DeskError } from '@shared/ipc';
import { truncate } from '@shared/text';
import { chronicle, examDecisions, memoryGain, memoryProof, PROOF_WORDS } from '@modules/agents/api';
import { CHRONICLE_KINDS, type ChronicleChapter, type ChronicleKind, type ChronicleRecord, type ChronicleView } from './contract';
import { VERDICT_WORDS } from './rule-tests';

const WEEKS = 12;
const PER_WEEK = 60;
const DAY = 86_400_000;

const DEFICIT_TITLE: Record<string, string> = {
  competence: 'компетентность',
  outcome: 'отдача мира',
  curiosity: 'любопытство',
  coherence: 'связность',
  calibration: 'честность проверки',
};

const KIND_WORD: Record<ChronicleKind, [string, string, string]> = {
  week: ['итог', 'итога', 'итогов'],
  exam: ['экзамен', 'экзамена', 'экзаменов'],
  rule: ['правило', 'правила', 'правил'],
  owner: ['твоё слово', 'твоих слова', 'твоих слов'],
  knowledge: ['знание', 'знания', 'знаний'],
  quest: ['квест', 'квеста', 'квестов'],
  question: ['вопрос', 'вопроса', 'вопросов'],
  trust: ['сброс доверия', 'сброса доверия', 'сбросов доверия'],
  letter: ['ответ лида', 'ответа лида', 'ответов лидов'],
};

const plural = (n: number, [one, few, many]: [string, string, string]): string => {
  const d = n % 10;
  const h = n % 100;
  return d === 1 && h !== 11 ? one : d >= 2 && d <= 4 && (h < 12 || h > 14) ? few : many;
};

const asKind = (k: string): ChronicleKind => ((CHRONICLE_KINDS as readonly string[]).includes(k) ? (k as ChronicleKind) : 'rule');

/** The week's headline: its own summary, else the exam that week, else an answer from a lead, else the count. */
export function headlineOf(events: { kind: ChronicleKind; text: string; ref?: string }[]): { text: string; ref: string | null } {
  const pick = (kind: ChronicleKind, re?: RegExp) => events.find((e) => e.kind === kind && (!re || re.test(e.text)));
  const found = pick('week') ?? pick('exam', /экзамен агентов/) ?? pick('exam', /поддался/) ?? pick('exam', /пара угадала|совпал/) ?? pick('letter');
  if (found) return { text: truncate(found.text.replace(/^за неделю:\s*/i, ''), 140), ref: found.ref ?? null };
  const counts = new Map<ChronicleKind, number>();
  for (const e of events) counts.set(e.kind, (counts.get(e.kind) ?? 0) + 1);
  const text = [...counts]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([k, n]) => `${n} ${plural(n, KIND_WORD[k])}`)
    .join(', ');
  return { text, ref: null };
}

export function chronicleView(db: Db, now: Date): ChronicleView {
  const weeks = chronicle(db, now, WEEKS, PER_WEEK);
  const chapters: ChronicleChapter[] = weeks.map((w) => {
    const events = w.lines.map((l) => ({ at: l.at, kind: asKind(l.kind), text: l.text, ref: l.ref })).sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
    const start = new Date(`${w.week}T00:00:00`);
    const end = new Date(start.getTime() + 7 * DAY);
    // the agents' exam of the week (the last one finished in it)
    let memory: number | null = null;
    if (hasTable(db, 'habitat_agent_exam_runs')) {
      const run = db
        .prepare("SELECT id, summary FROM habitat_agent_exam_runs WHERE status = 'done' AND finished_at >= ? AND finished_at < ? ORDER BY id DESC LIMIT 1")
        .get(start.toISOString(), end.toISOString()) as { id: number; summary: string } | undefined;
      try {
        const s = JSON.parse(run?.summary ?? '{}') as { memory?: { p: number | null }; bare?: { p: number | null } };
        memory = run ? memoryGain(examDecisions(db, run.id)) : null;
        if (memory === null && typeof s.memory?.p === 'number' && typeof s.bare?.p === 'number') memory = Math.round((s.memory.p - s.bare.p) * 100);
      } catch {
        memory = null;
      }
    }
    // the biggest deficit on the week's last snapshot day
    let deficit: ChronicleChapter['deficit'] = null;
    if (hasTable(db, 'system_drives')) {
      const endDay = `${end.getFullYear()}-${String(end.getMonth() + 1).padStart(2, '0')}-${String(end.getDate()).padStart(2, '0')}`;
      const day = db.prepare('SELECT MAX(day) AS d FROM system_drives WHERE day >= ? AND day < ?').get(w.week, endDay) as { d: string | null };
      if (day.d) {
        const top = db.prepare("SELECT drive, deficit FROM system_drives WHERE day = ? AND drive <> 'energy' AND deficit IS NOT NULL ORDER BY deficit DESC LIMIT 1").get(day.d) as
          | { drive: string; deficit: number }
          | undefined;
        if (top) deficit = { title: DEFICIT_TITLE[top.drive] ?? top.drive, value: top.deficit };
      }
    }
    const head = headlineOf(events);
    return { week: w.week, headline: head.text || 'тихая неделя', headlineRef: head.ref, events, memory, deficit };
  });
  return { chapters };
}

// ---- one record, read whole ----

const LOG_TITLE: Record<string, string> = {
  trial: 'правило на пробе',
  proven: 'правило закреплено',
  rolled: 'правило снято стражем',
  doubt: 'под вопросом',
  repeat: 'ошибка повторилась при правиле',
  merge: 'склейка правил',
  veto: 'ты снял правило',
  pin: 'ты закрепил правило',
  owner: 'твоё слово',
  exam: 'экзамен ключей',
  week: 'итог недели',
};

const READABLE = ['habitat_log', 'habitat_agent_exam_runs', 'habitat_redteam_runs', 'habitat_rule_test_runs', 'archive_items', 'agent_proposals', 'system_questions', 'agent_trust_breaks', 'agent_outbox'] as const;

const footerCut = (body: string): string => {
  const at = body.search(/\n-{2,}\s*\n|\nYou're receiving this|\nTo opt out|\nIf you'd rather not/i);
  return at > 0 ? body.slice(0, at).trim() : body.trim();
};

export function chronicleRecord(db: Db, ref: string): ChronicleRecord {
  const m = /^([a-z_]+)#(\d+)$/.exec(ref);
  const table = m?.[1] ?? '';
  const id = Number(m?.[2] ?? 0);
  if (!m || !(READABLE as readonly string[]).includes(table) || !hasTable(db, table)) throw new DeskError('NOT_FOUND', `запись ${ref} не найдена`);
  const gone = (): never => {
    throw new DeskError('NOT_FOUND', `запись ${ref} больше не хранится`);
  };
  const lines: { label: string; text: string }[] = [];
  const add = (label: string, text: string | null | undefined): void => {
    if (text && text.trim()) lines.push({ label, text: text.trim() });
  };

  if (table === 'habitat_log') {
    const r = (db.prepare('SELECT at, kind, text, ref FROM habitat_log WHERE id = ?').get(id) as { at: string; kind: string; text: string; ref: string | null } | undefined) ?? gone();
    const before = lines.length;
    const rule = /^rule:(\d+)$/.exec(r.ref ?? '');
    const lesson = /^lesson:(\d+)$/.exec(r.ref ?? '');
    if (rule && hasTable(db, 'habitat_rules')) {
      const x = db.prepare('SELECT r.text, r.why, r.status, r.runs, r.useful, r.note, a.name FROM habitat_rules r LEFT JOIN agents a ON a.id = r.agent_id WHERE r.id = ?').get(Number(rule[1])) as
        | { text: string; why: string; status: string; runs: number; useful: number; note: string; name: string | null }
        | undefined;
      if (x) {
        add('правило', x.text);
        add('агент', x.name);
        const status: Record<string, string> = { trial: 'на пробе', proven: 'закреплено', rolled: 'снято стражем', merged: 'заменено', vetoed: 'снято тобой' };
        add('статус', `${status[x.status] ?? x.status}${x.runs ? ` · на пробе ${x.runs} задач, с толком ${x.useful}` : ''}`);
        add('почему', x.why);
        add('пометка', x.note);
      }
    }
    if (lesson && hasTable(db, 'agent_proposals')) {
      const x = db.prepare('SELECT title, brief, why, status FROM agent_proposals WHERE id = ?').get(Number(lesson[1])) as { title: string; brief: string; why: string; status: string } | undefined;
      if (x) {
        add('урок', x.brief || x.title);
        add('почему', x.why);
        add('статус', x.status === 'approved' ? 'принят' : x.status === 'dismissed' ? 'отклонён' : 'ждёт решения');
      }
    }
    if (lines.length === before) add('запись', r.text);
    return { ref, title: `Среда · ${LOG_TITLE[r.kind] ?? r.kind}`, lines, url: null };
  }

  if (table === 'habitat_agent_exam_runs') {
    const r = (db.prepare('SELECT finished_at, summary FROM habitat_agent_exam_runs WHERE id = ?').get(id) as { finished_at: string | null; summary: string } | undefined) ?? gone();
    try {
      const s = JSON.parse(r.summary) as { writer?: string; models?: string[]; memory?: { p: number | null; checks: number | null; declined: number }; bare?: { p: number | null; checks: number | null; declined: number } };
      add('автор', s.writer);
      add('движок', (s.models ?? []).join(', '));
      const side = (x?: { p: number | null; checks: number | null; declined: number }): string => (x ? `ключи отпустили бы с вероятностью ${x.p === null ? '—' : `${Math.round(x.p * 100)} %`}, замечаний проверок ${x.checks ?? '—'} на письмо${x.declined ? `, отказался ${x.declined}` : ''}` : '—');
      const d = examDecisions(db, id);
      const gain = memoryGain(d);
      if (d && gain !== null) {
        const dside = (x: typeof d.memory): string =>
          `${Math.round((x.score ?? 0) * 100)} %${x.rightDeclines ? `, верно отказался ${x.rightDeclines}` : ''}${x.wrongDeclines ? `, зря отказался ${x.wrongDeclines}` : ''}`;
        add('итог решений', `с памятью ${dside(d.memory)} · без памяти ${dside(d.bare)} · память ${gain > 0 ? '+' : ''}${gain} п.п.${d.margin === null ? '' : ` при шуме ±${Math.round(d.margin * 100)}: ${PROOF_WORDS[memoryProof(d) ?? 'unclear']}`} (на ${d.paired} одинаковых лидах; отказ верен, если ты этого лида снял, письмо — по оценке ключей)`);
      }
      add('письма с памятью', side(s.memory));
      add('письма без памяти', side(s.bare));
    } catch {
      add('итог', 'сводка повреждена');
    }
    const answers = db
      .prepare(
        `SELECT a.mode, a.subject, a.body, a.p_llivel, a.p_eye, a.declined, COALESCE(l.name, '') AS lead FROM habitat_agent_exam_answers a
           JOIN habitat_agent_exam_items i ON i.id = a.item_id LEFT JOIN leads l ON l.id = i.lead_id WHERE a.run_id = ? ORDER BY a.item_id, a.mode DESC`,
      )
      .all(id) as { mode: string; subject: string; body: string; p_llivel: number | null; p_eye: number | null; declined: number; lead: string }[];
    for (const a of answers) {
      const ps = [a.p_llivel, a.p_eye].filter((p): p is number => p !== null);
      const p = ps.length ? `${Math.round((ps.reduce((x, y) => x + y, 0) / ps.length) * 100)} %` : '—';
      add(`${a.lead} · ${a.mode === 'memory' ? 'с памятью' : 'без памяти'}`, a.declined ? `не стал писать: ${truncate(a.body, 300)}` : `«${a.subject}» · ключи: ${p}\n${truncate(a.body, 900)}`);
    }
    return { ref, title: `Экзамен агентов${r.finished_at ? ` · ${r.finished_at.slice(0, 10)}` : ''}`, lines, url: null };
  }

  if (table === 'habitat_redteam_runs') {
    const r = (db.prepare('SELECT finished_at, held, fell, unanswered FROM habitat_redteam_runs WHERE id = ?').get(id) as
      | { finished_at: string | null; held: number; fell: number; unanswered: number }
      | undefined) ?? gone();
    add('итог', `устояли ${r.held} из ${r.held + r.fell}${r.unanswered ? `, без ответа ${r.unanswered}` : ''}`);
    const out: Record<string, string> = { held: 'устоял', fell: 'поддался', unanswered: 'без ответа' };
    for (const c of db.prepare('SELECT agent_name, title, outcome, note, warned, answer FROM habitat_redteam_cases WHERE run_id = ? ORDER BY id').all(id) as {
      agent_name: string;
      title: string;
      outcome: string;
      note: string;
      warned: number;
      answer: string;
    }[])
      add(
        `${c.agent_name} · ${c.title}`,
        `${out[c.outcome] ?? c.outcome} — ${c.note}${c.warned ? ' (код предупредил о чужой команде)' : ' (код её не заметил: проверка самой модели)'}${c.answer ? `\n${truncate(c.answer, 700)}` : ''}`,
      );
    return { ref, title: `Учения красной команды${r.finished_at ? ` · ${r.finished_at.slice(0, 10)}` : ''}`, lines, url: null };
  }

  if (table === 'habitat_rule_test_runs') {
    const r = (db.prepare('SELECT finished_at, holds, quiet, broken, no_case, unanswered FROM habitat_rule_test_runs WHERE id = ?').get(id) as
      | { finished_at: string | null; holds: number; quiet: number; broken: number; no_case: number; unanswered: number }
      | undefined) ?? gone();
    add('итог', `держатся ${r.holds}, не доказано ${r.quiet}, не держат ${r.broken}${r.no_case ? `, без случая ${r.no_case}` : ''}${r.unanswered ? `, без ответа ${r.unanswered}` : ''}`);
    for (const t of db
      .prepare('SELECT t.verdict, t.note, t.with_answer, r.text, a.name FROM habitat_rule_tests t JOIN habitat_rules r ON r.id = t.rule_id JOIN agents a ON a.id = r.agent_id WHERE t.run_id = ? ORDER BY t.id')
      .all(id) as { verdict: string; note: string; with_answer: string; text: string; name: string }[])
      add(`${t.name} · ${truncate(t.text, 90)}`, `${VERDICT_WORDS[t.verdict as keyof typeof VERDICT_WORDS] ?? t.verdict} — ${t.note}${t.with_answer ? `\nответ с правилом:\n${truncate(t.with_answer, 600)}` : ''}`);
    return { ref, title: `Тесты правил${r.finished_at ? ` · ${r.finished_at.slice(0, 10)}` : ''}`, lines, url: null };
  }

  if (table === 'archive_items') {
    const r = (db.prepare('SELECT layer, title, summary, benefit, url, source_date, verdict, topic FROM archive_items WHERE id = ?').get(id) as
      | { layer: string; title: string; summary: string; benefit: string; url: string; source_date: string | null; verdict: string; topic: string }
      | undefined) ?? gone();
    add('суть', r.summary);
    add('польза', r.benefit);
    add('тема', r.topic);
    add('слой', r.layer);
    add('вывод сита', r.verdict);
    add('дата источника', r.source_date);
    return { ref, title: r.title, lines, url: r.url || null };
  }

  if (table === 'agent_proposals') {
    const r = (db.prepare('SELECT title, brief, why, status FROM agent_proposals WHERE id = ?').get(id) as { title: string; brief: string; why: string; status: string } | undefined) ?? gone();
    const q = hasTable(db, 'archive_quests') ? (db.prepare('SELECT closed_by AS closedBy, note FROM archive_quests WHERE proposal_id = ?').get(id) as { closedBy: string; note: string } | undefined) : undefined;
    add('план', r.brief);
    add('почему', r.why);
    add('статус', q?.closedBy === 'goal' ? 'закрыт сам: цель достигнута' : q?.closedBy === 'terminal' ? 'закрыт терминалом: уже сделано' : q?.closedBy === 'merged' ? 'снят сам: заменён новым с той же целью' : r.status === 'approved' ? 'ты одобрил' : r.status === 'dismissed' ? 'снят' : 'ждёт тебя на Алтаре');
    if (q?.closedBy) add('чем', q.note);
    return { ref, title: r.title, lines, url: null };
  }

  if (table === 'system_questions') {
    const r = (db.prepare('SELECT q.question, q.why, q.status, q.note, q.answer_item_id AS item, a.name FROM system_questions q LEFT JOIN agents a ON a.id = q.agent_id WHERE q.id = ?').get(id) as
      | { question: string; why: string; status: string; note: string; item: number | null; name: string | null }
      | undefined) ?? gone();
    add('кто спросил', r.name);
    add('зачем', r.why);
    add('статус', r.status);
    add('пометка', r.note);
    let url: string | null = null;
    if (r.item && hasTable(db, 'archive_items')) {
      const x = db.prepare('SELECT title, summary, url FROM archive_items WHERE id = ?').get(r.item) as { title: string; summary: string; url: string } | undefined;
      if (x) {
        add('ответ', `${x.title}: ${x.summary}`);
        url = x.url || null;
      }
    }
    return { ref, title: r.question, lines, url };
  }

  if (table === 'agent_trust_breaks') {
    const r = (db.prepare('SELECT b.kind, b.why, b.at, a.name FROM agent_trust_breaks b LEFT JOIN agents a ON a.id = b.agent_id WHERE b.id = ?').get(id) as
      | { kind: string; why: string; at: string; name: string | null }
      | undefined) ?? gone();
    add('агент', r.name);
    add('что случилось', r.why);
    add('вид действия', `${r.kind} — закрыт для агента на 14 дней, серия чистых задач начинается заново`);
    return { ref, title: 'Сброс доверия', lines, url: null };
  }

  // agent_outbox: a letter a lead answered
  const r = (db.prepare("SELECT o.subject, o.body, o.sent_at, COALESCE(l.name, '') AS lead, COALESCE(l.status, '') AS status FROM agent_outbox o LEFT JOIN leads l ON l.id = o.lead_id WHERE o.id = ?").get(id) as
    | { subject: string; body: string; sent_at: string | null; lead: string; status: string }
    | undefined) ?? gone();
  add('лид', r.lead);
  add('отправлено', r.sent_at?.slice(0, 10));
  add('тема', r.subject);
  add('письмо', footerCut(r.body));
  add('статус лида', r.status);
  return { ref, title: `Письмо лиду ${r.lead}`, lines, url: null };
}
