/**
 * The agents' own exam (13.12, the plan «Живое обучение»: «замороженные экзамены по каждой роли и кривая обучения с
 * абляцией — с памятью / без памяти»). The US writer writes the same frozen leads twice, on the same engine:
 *
 *   memory — its whole card as in work: the owner's corrections and praise, the habitat's rules, its «сейчас», and the
 *            reviewed letters of similar leads (precedents);
 *   bare   — what it was given and nothing it learned: role, goal, rules, playbooks, the same task and the same lead.
 *
 * Every draft goes through the code checks of the outbox (lintDraft, factFlags) and through both review keys, which see
 * a draft and the lead's site check and never how the draft was written. The week's difference «memory − bare» is the
 * proof that the system learns and not that the model changed (both sides run on the same model the same night).
 * Nothing is sent and nothing enters the outbox: the drafts live in the exam's own table.
 */
import type { AppContext } from '@main/core/context';
import { nowIso } from '@main/core/clock';
import { hasTable } from '@main/db/util';
import type { ChatMessage } from '@main/system/provider';
import { truncate } from '@shared/text';
import { fixOffers, isOrderingNiche, lintDraft, momentFor, splitDrafts, voiceFor } from '@modules/agents/letter-style';
import { factFlags, parseDraft } from '@modules/agents/outbox';
import { decidedLetters, pickPrecedents, precedentsText } from '@modules/agents/precedents';
import { US_LETTER_ASK } from '@modules/agents/recipes';
import { COMMON_RULES } from '@modules/agents/runner';
import { mailboxOfWriter, regionOf, WRITER_SLUGS } from '@modules/agents/outbox-types';
import type { AgentsService } from '@modules/agents/service';
import { KEYS, type KeyId } from './contract';
import { letterFacts, letterGradeMessages, parseP } from './keys';

export const AGENT_EXAM_ITEMS = 6;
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
}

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

/** The lead's block as the writer sees it in work, built once from what the records keep (no network, no new site check). */
export function examEvidence(lead: LeadRow, prices: Parameters<typeof fixOffers>[3]): { evidence: string; problem: string } | null {
  let d: { problems?: string[]; builder?: string | null; year?: number | null } = {};
  try {
    d = JSON.parse(lead.screen_detail || '{}') as typeof d;
  } catch {
    d = {};
  }
  const problems = Array.isArray(d.problems) ? d.problems : [];
  if (!problems.length) return null;
  const notes = lead.notes
    .split('\n')
    .filter((l) => !AFTER_LETTER.test(l))
    .join('\n')
    .trim();
  const finding = /^finding:\s*(.+)$/m.exec(notes)?.[1]?.trim() ?? '';
  const platform = (p: string): boolean => !!d.builder && (p === 'slow' || p === 'outdated_cms');
  const fixable = problems.filter((p) => !platform(p));
  const offers = fixOffers(fixable, 'us', lead.niche, prices);
  const offer = offers[0];
  const more = offers.slice(1, 3).map((o) => o.also);
  const v = voiceFor(lead.id, [], more.length > 0 && !!offer);
  const what = offer && offer.problem === 'slow' ? v.slow : offer?.what;
  const finder = (finding || 'явной проблемы нет, не выдумывай').replace(/book or order/g, isOrderingNiche(lead.niche) ? 'order' : 'book');
  let site = `проверка сайта ${lead.url}: проблемы [${problems.join(', ')}]${d.builder ? `; сборщик ${d.builder}` : ''}${d.year ? `; © ${d.year}` : ''}; находка: ${finder}`;
  site += offer
    ? `\nПРЕДЛОЖЕНИЕ (путь А, цена из прайса, менять нельзя): ${what} — ${offer.price}`
    : '\nПРЕДЛОЖЕНИЕ: починки из прайса нет → путь Б (простой сайт одной фразой + короткий вопрос, без цены и без обещания превью)';
  if (offer && more.length) site += `\nЕЩЁ ЗАМЕТИЛА (одной фразой, без цен): ${more.join('; ')}`;
  const moment = offer ? momentFor(offer.problem, isOrderingNiche(lead.niche), lead.id) : null;
  if (moment) site += `\nМОМЕНТ (идея для второго предложения, перескажи своими словами): ${moment}`;
  site += `\nГОЛОС (бери дословно): представление после факта «${v.open}»${offer ? `; строка про новый сайт «${v.refresh}»` : ''}; вопрос в конце «${v.ask}»`;
  const evidence = [
    `## Лид #${lead.id}: ${lead.name}`,
    `канал: ${lead.channel}; город: ${lead.city || '—'}; ниша: ${lead.niche || '—'}; язык: ${lead.language}; сайт/ссылка: ${lead.url || '—'}; контакт: ${lead.contact || '—'}`,
    notes ? `заметки: ${truncate(notes, 500)}` : 'заметок нет',
    site,
  ].join('\n');
  return { evidence, problem: offer?.problem ?? fixable[0] ?? '' };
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

  /** The frozen questions: chosen once (half let go, half taken off, different problems first), never changed after. */
  ensureItems(): number {
    const w = this.writer();
    if (!w || !hasTable(this.db, 'leads')) return 0;
    const have = (this.db.prepare('SELECT COUNT(*) AS n FROM habitat_agent_exam_items WHERE agent_id = ?').get(w.id) as { n: number }).n;
    if (have) return have;
    const rows = this.db
      .prepare(
        `SELECT o.id AS outbox_id, o.status, l.id, l.name, l.channel, l.url, l.contact, l.niche, l.city, l.language, l.notes, l.screen_detail
           FROM agent_outbox o JOIN leads l ON l.id = o.lead_id
         WHERE o.region = 'us' AND l.channel = 'email' AND o.issues NOT LIKE '%[учебный]%'
           AND (o.status = 'sent' OR (o.status = 'skipped' AND o.error <> '')) AND l.screen_detail LIKE '%"problems"%'
         ORDER BY o.id DESC LIMIT 300`,
      )
      .all() as (LeadRow & { outbox_id: number; status: string })[];
    const prices = this.ctx.settings.get().outreach.fixPrices;
    const picked: { row: (typeof rows)[number]; evidence: string; problem: string }[] = [];
    const leads = new Set<number>();
    for (const verdict of ['sent', 'skipped']) {
      const seen = new Set<string>();
      const pool = rows.filter((r) => r.status === verdict);
      // two passes: a problem not yet in the set first, then any
      for (const pass of [0, 1])
        for (const r of pool) {
          if (picked.filter((p) => p.row.status === verdict).length >= AGENT_EXAM_ITEMS / 2) break;
          if (leads.has(r.id)) continue;
          const e = examEvidence(r, prices);
          if (!e || (pass === 0 && seen.has(e.problem))) continue;
          seen.add(e.problem);
          leads.add(r.id);
          picked.push({ row: r, ...e });
        }
    }
    if (picked.length < 4) return 0;
    const at = nowIso(this.ctx.clock);
    const put = this.db.prepare('INSERT OR IGNORE INTO habitat_agent_exam_items (agent_id, outbox_id, lead_id, verdict, problem, evidence, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
    for (const p of picked) put.run(w.id, p.row.outbox_id, p.row.id, p.row.status, p.problem, p.evidence, at);
    return picked.length;
  }

  /** Due when the set exists and no run finished (or started) in a week. */
  due(): boolean {
    if (this.running || !hasTable(this.db, 'habitat_agent_exam_runs')) return false;
    const w = this.writer();
    if (!w) return false;
    const last = this.db.prepare('SELECT started_at AS at FROM habitat_agent_exam_runs WHERE agent_id = ? ORDER BY id DESC LIMIT 1').get(w.id) as { at: string } | undefined;
    return !last || last.at <= new Date(this.ctx.clock.now().getTime() - (AGENT_EXAM_EVERY_DAYS - 0.25) * DAY).toISOString();
  }

  private messages(writerId: number, mode: ExamMode, item: ItemRow, cases: ReturnType<typeof decidedLetters>): ChatMessage[] {
    const card = this.agents.brief(writerId, undefined, this.readFile, { bare: mode === 'bare' });
    let data = item.evidence;
    if (mode === 'memory') {
      const lead = this.db.prepare("SELECT COALESCE(niche, '') AS niche FROM leads WHERE id = ?").get(item.lead_id) as { niche: string } | undefined;
      const picked = pickPrecedents(
        cases.filter((c) => c.id !== item.outbox_id),
        item.problem,
        lead?.niche ?? '',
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
      this.db.prepare("INSERT INTO habitat_agent_exam_runs (agent_id, started_at, status) VALUES (?, ?, 'running')").run(w.id, nowIso(this.ctx.clock)).lastInsertRowid,
    );
    try {
      const items = this.db.prepare('SELECT id, outbox_id, lead_id, verdict, problem, evidence FROM habitat_agent_exam_items WHERE agent_id = ? ORDER BY id').all(w.id) as ItemRow[];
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
          if (!answer) continue; // no engine: this side of the item stays unanswered, the run goes on
          if (answer.model) models.add(answer.model);
          const block = splitDrafts(answer.text)[0] ?? { heading: `Лид #${item.lead_id}`, body: answer.text };
          const draft = parseDraft(block);
          if (!draft) {
            put.run(runId, item.id, mode, answer.model, '', truncate(answer.text, 2000), '', null, null, 1);
            results[mode].push({ p: null, checks: 0, declined: true });
            continue;
          }
          const checks = [...lintDraft(block, 'us', prices), ...factFlags(lead?.detail ?? '', `${draft.subject}\n${draft.body}`)];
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
      const summary: AgentExamSummary = { writer: w.name, models: [...models], items: items.length, memory: side(results.memory), bare: side(results.bare) };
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
