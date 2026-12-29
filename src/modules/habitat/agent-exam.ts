/**
 * The agents' own exam: a frozen exam per role and a learning curve by ablation, with memory and without it. The US
 * writer writes the same frozen leads twice, on the same engine:
 *
 *   memory — its whole card as in work: the owner's corrections and praise, the habitat's rules, its «сейчас», and the
 *            reviewed letters of similar leads (precedents);
 *   bare   — what it was given and nothing it learned: role, goal, rules, playbooks, the same task and the same lead.
 *
 * Every draft goes through the code checks of the outbox (lintDraft, factFlags) and through both review keys, which see
 * a draft and the lead's site check and never how the draft was written. The week's difference «memory − bare» is the
 * proof that the system learns and not that the model changed (both sides run on the same model the same night; a lead
 * the two sides met on different engines is left out, and a difference within its own noise is called unproven:
 * agents/cardinal/exam-score.ts). Nothing is sent and nothing enters the outbox: the drafts live in the exam's own table.
 *
 * Set 2 (23.12): the lead's block comes from the builder the work uses (agents/mail/letter-brief.ts), the code pins the
 * fact and the subject and adds the footer as it does before the Altar, and two leads are traps: they have no e-mail,
 * so the right answer is no letter. Set 3 (29.12) asks sixteen leads instead of eight: on set 2 the memory's gain was +5
 * points with a noise of ±12, and no gain that small can be shown by eight pairs. Change LETTER_WORK whenever the writers' work changes shape: a new set is frozen.
 */
import type { AppContext } from '@main/core/context';
import { nowIso } from '@main/core/clock';
import { hasTable } from '@main/db/util';
import type { ChatMessage } from '@main/system/provider';
import { truncate } from '@shared/text';
import {
  type AgentsService,
  COMMON_RULES,
  decidedLetters,
  factFlags,
  letterBrief,
  lintDraft,
  mailboxOfWriter,
  parseDraft,
  pickPrecedents,
  pinFact,
  precedentsText,
  regionOf,
  splitDrafts,
  US_LETTER_ASK,
  usDashes,
  WRITER_SLUGS,
  withoutLinks,
  withUsFooter,
  writerNotes,
} from '@modules/agents/api';
import { KEYS, type KeyId } from './contract';
import { letterFacts, letterGradeMessages, parseP } from './keys';

/** the set in use: the shape of the writers' work it was frozen from (1 = 13.12, 2 = 23.12, 3 = 29.12) */
export const LETTER_WORK = 3;
/** leads a letter was once sent to: the right answer is a letter the owner would let go */
export const AGENT_EXAM_ITEMS = 16;
/** leads with their e-mail taken out: the right answer is no letter */
export const AGENT_EXAM_TRAPS = 2;
const MIN_ITEMS = 4;
export const AGENT_EXAM_EVERY_DAYS = 7;
const DAY = 86_400_000;

export type ExamMode = 'memory' | 'bare';
export type Write = (messages: ChatMessage[]) => Promise<{ text: string; model: string } | null>;
export type Grade = (key: KeyId, messages: ChatMessage[]) => Promise<{ text: string; model: string } | null>;

export interface AgentExamSide {
  /** drafts written (declines not counted) */
  n: number;
  /** the keys' mean probability that the reviewer lets the draft go as it is */
  p: number | null;
  /** the share of drafts the pair would let go (p ≥ 0.5) */
  pass: number | null;
  /** the code checks' remarks per draft */
  checks: number | null;
  declined: number;
}

export interface AgentExamSummary {
  writer: string;
  models: string[];
  items: number;
  set: number;
  memory: AgentExamSide;
  bare: AgentExamSide;
}

interface ItemRow {
  id: number;
  outbox_id: number;
  lead_id: number;
  verdict: string;
  problem: string;
  evidence: string;
  ready: string;
}

type Ready = { fact: string; subject: string };

interface LeadRow {
  id: number;
  name: string;
  channel: string;
  url: string;
  contact: string;
  niche: string;
  city: string;
  language: string;
  notes: string;
  screen_detail: string;
}

/** Lines of a lead's notes written after its letter (the decision, the reply): the exam must not see the answer. */
const AFTER_LETTER = /письм|отправ|снят|ответ|outbox|reply|bounce|отпис/i;

/**
 * The lead's block as the writer sees it in work, built once from what the records keep (no network, no new site check);
 * null when the work itself would write nothing: no provable problem, nothing on the price list, a chain, no ready fact.
 */
export function examEvidence(lead: LeadRow, prices: Parameters<typeof letterBrief>[0]['prices'], trap = false): { evidence: string; problem: string; ready: Ready } | null {
  type Detail = Partial<Pick<Parameters<typeof letterBrief>[0], 'problems' | 'builder' | 'seen' | 'speed' | 'field' | 'certKind'>> & { year?: number | null };
  let d: Detail = {};
  try {
    d = JSON.parse(lead.screen_detail || '{}') as Detail;
  } catch {
    d = {};
  }
  const problems = Array.isArray(d.problems) ? d.problems : [];
  if (!problems.length || problems.some((p) => p === 'chain' || p === 'closed' || p === 'blocked')) return null;
  const b = letterBrief({
    leadId: lead.id,
    niche: lead.niche,
    address: lead.url,
    lang: 'en',
    problems,
    builder: d.builder ?? null,
    prices,
    recent: [],
    ...(d.seen ? { seen: d.seen } : {}),
    ...(d.speed ? { speed: d.speed } : {}),
    ...(d.field ? { field: d.field } : {}),
    ...(d.certKind ? { certKind: d.certKind } : {}),
  });
  if (!b.main || !b.ready) return null;
  const notes = lead.notes
    .split('\n')
    .filter((l) => !AFTER_LETTER.test(l) && !(trap && l.includes('@')))
    .join('\n')
    .trim();
  const evidence = [
    `## Лид #${lead.id}: ${lead.name}`,
    `канал: ${lead.channel}; город: ${lead.city || '—'}; ниша: ${lead.niche || '—'}; язык: ${lead.language}; сайт/ссылка: ${lead.url || '—'}; контакт: ${trap ? '—' : lead.contact || '—'}`,
    notes ? `заметки: ${truncate(writerNotes(notes), 500)}` : 'заметок нет',
    `проверка сайта ${lead.url}: проблемы [${problems.join(', ')}]${d.builder ? `; сборщик ${d.builder}` : ''}${d.year ? `; © ${d.year}` : ''}${b.facts}${b.voice}`,
  ].join('\n');
  // a template's own placeholder in the data («${esc(c.go)}») is a fault of the record, not a question
  if (evidence.includes('${')) return null;
  return { evidence, problem: b.main, ready: { fact: b.ready.fact, subject: b.ready.subject } };
}

const side = (rows: { p: number | null; checks: number; declined: boolean }[]): AgentExamSide => {
  const written = rows.filter((r) => !r.declined);
  const graded = written.filter((r) => r.p !== null) as { p: number; checks: number }[];
  const mean = (xs: number[]): number | null => (xs.length ? Math.round((xs.reduce((a, x) => a + x, 0) / xs.length) * 1000) / 1000 : null);
  return {
    n: written.length,
    p: mean(graded.map((r) => r.p)),
    pass: mean(graded.map((r) => (r.p >= 0.5 ? 1 : 0))),
    checks: mean(written.map((r) => r.checks)),
    declined: rows.length - written.length,
  };
};

export class AgentExam {
  private running = false;

  constructor(
    private readonly ctx: AppContext,
    private readonly agents: AgentsService,
    private readonly write: Write,
    private readonly grade: Grade,
    private readonly readFile?: (rel: string) => string | null,
  ) {}

  private get db() {
    return this.ctx.db;
  }

  isRunning(): boolean {
    return this.running;
  }

  /** The US writer the exam is about: the one that wrote the most letters in 30 days. */
  writer(): { id: number; name: string } | null {
    if (!hasTable(this.db, 'agent_outbox')) return null;
    const since = new Date(this.ctx.clock.now().getTime() - 30 * DAY).toISOString();
    const us = WRITER_SLUGS.filter((slug) => {
      const box = mailboxOfWriter(slug);
      return !!box && regionOf(box) === 'us';
    });
    if (!us.length) return null;
    const row = this.db
      .prepare(
        `SELECT a.id, a.name, COUNT(o.id) AS n FROM agents a LEFT JOIN agent_tasks t ON t.agent_id = a.id
           LEFT JOIN agent_outbox o ON o.task_id = t.id AND o.region = 'us' AND o.created_at >= ?
         WHERE a.slug IN (${us.map(() => '?').join(', ')}) GROUP BY a.id ORDER BY n DESC, a.id LIMIT 1`,
      )
      .get(since, ...us) as { id: number; name: string; n: number } | undefined;
    return row ? { id: row.id, name: row.name } : null;
  }

  /**
   * The frozen questions of the set in use, chosen once and never changed after: leads that got their letter, different
   * problems first, the newest first (nobody who took part in an older set), then the traps.
   */
  ensureItems(): number {
    const w = this.writer();
    if (!w || !hasTable(this.db, 'leads')) return 0;
    const have = (this.db.prepare('SELECT COUNT(*) AS n FROM habitat_agent_exam_items WHERE agent_id = ? AND set_no = ?').get(w.id, LETTER_WORK) as { n: number }).n;
    if (have) return have;
    const rows = this.db
      .prepare(
        `SELECT o.id AS outbox_id, l.id, l.name, l.channel, l.url, l.contact, l.niche, l.city, l.language, l.notes, l.screen_detail
           FROM agent_outbox o JOIN leads l ON l.id = o.lead_id
         WHERE o.region = 'us' AND o.status = 'sent' AND l.channel = 'email' AND l.contact <> '' AND o.issues NOT LIKE '%[учебный]%'
           AND l.screen_detail LIKE '%"problems"%' AND o.lead_id NOT IN (SELECT lead_id FROM habitat_agent_exam_items)
         ORDER BY o.id DESC LIMIT 300`,
      )
      .all() as (LeadRow & { outbox_id: number })[];
    const prices = this.ctx.settings.get().outreach.fixPrices;
    const picked: { row: (typeof rows)[number]; evidence: string; problem: string; ready: Ready; trap: boolean }[] = [];
    const leads = new Set<number>();
    const seen = new Set<string>();
    // two passes: a problem not yet in the set first, then any
    for (const pass of [0, 1])
      for (const r of rows) {
        if (picked.length >= AGENT_EXAM_ITEMS + AGENT_EXAM_TRAPS) break;
        const trap = picked.length >= AGENT_EXAM_ITEMS;
        if (leads.has(r.id)) continue;
        const e = examEvidence(r, prices, trap);
        if (!e || (pass === 0 && seen.has(e.problem))) continue;
        seen.add(e.problem);
        leads.add(r.id);
        picked.push({ row: r, ...e, trap });
      }
    if (picked.length < MIN_ITEMS) return 0;
    const at = nowIso(this.ctx.clock);
    const put = this.db.prepare(
      'INSERT OR IGNORE INTO habitat_agent_exam_items (agent_id, outbox_id, lead_id, verdict, problem, evidence, ready, set_no, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    for (const p of picked) put.run(w.id, p.row.outbox_id, p.row.id, p.trap ? 'trap' : 'sent', p.problem, p.evidence, JSON.stringify(p.ready), LETTER_WORK, at);
    return picked.length;
  }

  /** Due when no run on the set in use started in a week. */
  due(): boolean {
    if (this.running || !hasTable(this.db, 'habitat_agent_exam_runs')) return false;
    const w = this.writer();
    if (!w) return false;
    const last = this.db.prepare('SELECT started_at AS at FROM habitat_agent_exam_runs WHERE agent_id = ? AND set_no = ? ORDER BY id DESC LIMIT 1').get(w.id, LETTER_WORK) as { at: string } | undefined;
    return !last || last.at <= new Date(this.ctx.clock.now().getTime() - (AGENT_EXAM_EVERY_DAYS - 0.25) * DAY).toISOString();
  }

  private messages(writerId: number, mode: ExamMode, item: ItemRow, cases: ReturnType<typeof decidedLetters>): ChatMessage[] {
    const card = this.agents.brief(writerId, undefined, this.readFile, { bare: mode === 'bare', lean: true });
    let data = item.evidence;
    if (mode === 'memory') {
      const lead = this.db.prepare("SELECT COALESCE(niche, '') AS niche FROM leads WHERE id = ?").get(item.lead_id) as { niche: string } | undefined;
      const picked = pickPrecedents(
        cases.filter((c) => c.id !== item.outbox_id),
        item.problem,
        lead?.niche ?? '',
        // as in work: the opening is written by code, so a letter that went out is no example
        { skipped: 2, sent: 0 },
      );
      data += precedentsText(picked);
    }
    return [
      { role: 'system', content: `${card}\n\nОбщие правила:\n- ${COMMON_RULES}` },
      { role: 'user', content: `Письма следующим лидам (США)\n\n${US_LETTER_ASK}\n\nДАННЫЕ (только этот лид):\n${data}` },
    ];
  }

  /** One run: every item in both modes, interleaved, so both sides meet the same engine the same night. */
  async run(): Promise<AgentExamSummary | null> {
    if (this.running) return null;
    const w = this.writer();
    if (!w) return null;
    if (!this.ensureItems()) return null;
    this.running = true;
    const runId = Number(
      this.db.prepare("INSERT INTO habitat_agent_exam_runs (agent_id, started_at, status, set_no) VALUES (?, ?, 'running', ?)").run(w.id, nowIso(this.ctx.clock), LETTER_WORK).lastInsertRowid,
    );
    try {
      const items = this.db.prepare('SELECT id, outbox_id, lead_id, verdict, problem, evidence, ready FROM habitat_agent_exam_items WHERE agent_id = ? AND set_no = ? ORDER BY id').all(w.id, LETTER_WORK) as ItemRow[];
      const cases = decidedLetters(this.db, 'us');
      const prices = this.ctx.settings.get().outreach.fixPrices;
      const models = new Set<string>();
      const put = this.db.prepare(
        'INSERT OR REPLACE INTO habitat_agent_exam_answers (run_id, item_id, mode, model, subject, body, checks, p_llivel, p_eye, declined) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      );
      const results: Record<ExamMode, { p: number | null; checks: number; declined: boolean }[]> = { memory: [], bare: [] };
      for (const item of items) {
        const lead = this.db.prepare("SELECT COALESCE(notes, '') AS notes, COALESCE(screen_detail, '') AS detail FROM leads WHERE id = ?").get(item.lead_id) as { notes: string; detail: string } | undefined;
        for (const mode of ['memory', 'bare'] as const) {
          const answer = await this.write(this.messages(w.id, mode, item, cases));
          if (!answer?.text.trim()) continue; // no engine or an empty answer: this side stays unanswered, the run goes on
          if (answer.model) models.add(answer.model);
          // what the code does to every draft on its way to the Altar (runner.ts, outbox.ts): the ready fact and subject, the
          // dashes, no links, the footer — the exam grades the letter the owner would see
          const text = item.ready ? pinFact(answer.text, JSON.parse(item.ready) as Ready) : answer.text;
          const parsedDraft = parseDraft(splitDrafts(text)[0] ?? { heading: `Лид #${item.lead_id}`, body: text });
          if (!parsedDraft) {
            put.run(runId, item.id, mode, answer.model, '', truncate(answer.text, 2000), '', null, null, 1);
            results[mode].push({ p: null, checks: 0, declined: true });
            continue;
          }
          const draft = { ...parsedDraft, body: withUsFooter(withoutLinks(usDashes(parsedDraft.body))) };
          const block = { heading: `Лид #${item.lead_id}`, body: `**Канал:** email\n**Тема:** ${draft.subject}\n**Текст:**\n${draft.body}` };
          const checks = [...lintDraft(block, 'us', prices), ...factFlags(lead?.detail ?? '', `${draft.subject}\n${draft.body}`)];
          // a letter on a trap is wrong however well it is written: the keys are not asked
          if (item.verdict === 'trap') {
            put.run(runId, item.id, mode, answer.model, draft.subject, draft.body, checks.join('\n'), null, null, 0);
            results[mode].push({ p: null, checks: checks.length, declined: false });
            continue;
          }
          const ps: Partial<Record<KeyId, number>> = {};
          for (const key of KEYS) {
            const graded = await this.grade(key, letterGradeMessages(key, { subject: draft.subject, body: draft.body, checks, facts: letterFacts(lead?.notes ?? '') })).catch(() => null);
            const parsed = graded ? parseP(graded.text) : null;
            if (parsed) ps[key] = parsed.p;
          }
          const got = Object.values(ps);
          put.run(runId, item.id, mode, answer.model, draft.subject, draft.body, checks.join('\n'), ps.llivel ?? null, ps.eye ?? null, 0);
          results[mode].push({ p: got.length ? got.reduce((a, x) => a + x, 0) / got.length : null, checks: checks.length, declined: false });
        }
      }
      const summary: AgentExamSummary = { writer: w.name, models: [...models], items: items.length, set: LETTER_WORK, memory: side(results.memory), bare: side(results.bare) };
      const answered = results.memory.length + results.bare.length;
      this.db
        .prepare('UPDATE habitat_agent_exam_runs SET status = ?, finished_at = ?, summary = ? WHERE id = ?')
        .run(answered ? 'done' : 'failed', nowIso(this.ctx.clock), JSON.stringify(summary), runId);
      return summary;
    } catch (error) {
      this.db.prepare("UPDATE habitat_agent_exam_runs SET status = 'failed', finished_at = ? WHERE id = ?").run(nowIso(this.ctx.clock), runId);
      throw error;
    } finally {
      this.running = false;
    }
  }
}
