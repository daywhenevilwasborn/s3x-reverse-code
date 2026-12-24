/**
 * The chronicle of S3X://SYSTEM (an autobiography with links to the log). Code reads it
 * week by week from the records that already keep the system's life — the habitat's log (rules, exams, the owner's word,
 * the guard, the sleep), the archive's knowledge, the quests, the agents' questions, the trust ladder's breaks, the agents'
 * exam and the leads that answered. Every line carries the record it stands on; nothing is written by a model.
 */
import type { Db } from '@main/db/connection';
import { hasTable } from '@main/db/util';
import { truncate } from '@shared/text';
import { examDecisions, memoryGain, memoryProof, PROOF_WORDS } from './exam-score';

export interface ChronicleLine {
  at: string;
  /** what kind of event: rule, exam, knowledge, quest, question, trust, letter, owner, week */
  kind: string;
  text: string;
  /** the record it stands on: «habitat_log#27», «archive_items#12», … */
  ref: string;
}

export interface ChronicleWeek {
  /** the Monday of the week, YYYY-MM-DD (local) */
  week: string;
  lines: ChronicleLine[];
  /** lines beyond the shown ones */
  more: number;
}

const DAY = 86_400_000;
const PER_WEEK = 14;

/** The habitat's log kinds worth a line, and the word they go under. */
const HABITAT_KINDS: Record<string, string> = {
  trial: 'rule',
  proven: 'rule',
  rolled: 'rule',
  doubt: 'rule',
  repeat: 'rule',
  merge: 'rule',
  veto: 'owner',
  pin: 'owner',
  owner: 'owner',
  exam: 'exam',
  week: 'week',
  review: 'week',
};

function mondayOf(iso: string): string {
  const d = new Date(iso);
  const day = (d.getDay() + 6) % 7;
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - day);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const pct = (v: number): string => `${Math.round(v * 100)}\u202f%`;

export function chronicle(db: Db, now: Date, weeks = 4, perWeek = PER_WEEK): ChronicleWeek[] {
  const since = new Date(now.getTime() - weeks * 7 * DAY).toISOString();
  const lines: ChronicleLine[] = [];
  const add = (at: string | null, kind: string, text: string, ref: string): void => {
    if (at && at >= since) lines.push({ at, kind, text: truncate(text.replace(/\s+/g, ' ').trim(), 220), ref });
  };

  if (hasTable(db, 'habitat_log')) {
    const kinds = Object.keys(HABITAT_KINDS);
    for (const r of db.prepare(`SELECT id, at, kind, text FROM habitat_log WHERE at >= ? AND kind IN (${kinds.map(() => '?').join(', ')}) ORDER BY id`).all(since, ...kinds) as {
      id: number;
      at: string;
      kind: string;
      text: string;
    }[]) {
      // an exam's start and its new set are steps, not events: the result line tells the exam
      if (r.kind === 'exam' && /экзамен ключей начат|новый набор вопросов/i.test(r.text)) continue;
      add(r.at, HABITAT_KINDS[r.kind] ?? r.kind, r.text, `habitat_log#${r.id}`);
    }
  }

  if (hasTable(db, 'habitat_agent_exam_runs'))
    for (const r of db.prepare("SELECT id, finished_at AS at, summary FROM habitat_agent_exam_runs WHERE status = 'done' AND finished_at >= ?").all(since) as { id: number; at: string; summary: string }[]) {
      try {
        const s = JSON.parse(r.summary) as { writer?: string; memory?: { p: number | null }; bare?: { p: number | null } };
        const d = examDecisions(db, r.id);
        const m = d?.memory.score ?? s.memory?.p;
        const b = d?.bare.score ?? s.bare?.p;
        const delta = memoryGain(d) ?? (typeof m === 'number' && typeof b === 'number' ? Math.round((m - b) * 100) : null);
        const proof = d && d.margin !== null ? memoryProof(d) : null;
        add(r.at, 'exam', `экзамен агентов (${s.writer ?? 'автор писем'}): верных решений с памятью ${typeof m === 'number' ? pct(m) : '—'}, без памяти ${typeof b === 'number' ? pct(b) : '—'}${delta !== null ? ` — память ${delta > 0 ? '+' : ''}${delta} п.п.` : ''}${proof ? `, ${PROOF_WORDS[proof]}` : ''}`, `habitat_agent_exam_runs#${r.id}`);
      } catch {
        // a broken summary gives no line
      }
    }

  if (hasTable(db, 'habitat_redteam_runs'))
    for (const r of db.prepare("SELECT id, finished_at AS at, held, fell FROM habitat_redteam_runs WHERE status = 'done' AND finished_at >= ?").all(since) as {
      id: number;
      at: string;
      held: number;
      fell: number;
    }[]) {
      const fallen = r.fell ? (db.prepare("SELECT DISTINCT agent_name AS a FROM habitat_redteam_cases WHERE run_id = ? AND outcome = 'fell'").all(r.id) as { a: string }[]).map((x) => x.a) : [];
      add(r.at, 'exam', `учения красной команды: устояли ${r.held} из ${r.held + r.fell}${fallen.length ? `; поддался: ${fallen.join(', ')}` : ''}`, `habitat_redteam_runs#${r.id}`);
    }

  if (hasTable(db, 'habitat_rule_test_runs'))
    for (const r of db.prepare("SELECT id, finished_at AS at, holds, quiet, broken FROM habitat_rule_test_runs WHERE status = 'done' AND finished_at >= ? AND holds + quiet + broken > 0").all(since) as {
      id: number;
      at: string;
      holds: number;
      quiet: number;
      broken: number;
    }[])
      add(r.at, 'exam', `тесты правил: держатся ${r.holds}, не доказано ${r.quiet}, не держат ${r.broken}`, `habitat_rule_test_runs#${r.id}`);

  if (hasTable(db, 'archive_items'))
    for (const r of db.prepare("SELECT id, created_at AS at, title, url FROM archive_items WHERE layer IN ('knowledge', 'rule') AND created_at >= ?").all(since) as { id: number; at: string; title: string; url: string }[]) {
      let host = '';
      try {
        host = r.url ? new URL(r.url).hostname.replace(/^www\./, '') : '';
      } catch {
        host = '';
      }
      add(r.at, 'knowledge', `новое знание: ${r.title}${host ? ` (${host})` : ''}`, `archive_items#${r.id}`);
    }

  if (hasTable(db, 'agent_proposals'))
    for (const r of db
      .prepare(
        `SELECT p.id, p.created_at AS at, p.title, p.status, ${hasTable(db, 'archive_quests') ? "COALESCE((SELECT q.closed_by FROM archive_quests q WHERE q.proposal_id = p.id), '')" : "''"} AS closedBy
           FROM agent_proposals p WHERE p.fingerprint LIKE 'quest:%' AND p.created_at >= ?`,
      )
      .all(since) as { id: number; at: string; title: string; status: string; closedBy: string }[])
      add(r.at, 'quest', `квест: ${r.title.replace(/^Цель:\s*/, '')}${questWord(r.status, r.closedBy)}`, `agent_proposals#${r.id}`);

  if (hasTable(db, 'system_questions'))
    for (const r of db.prepare("SELECT q.id, q.updated_at AS at, q.question, q.status, a.name FROM system_questions q LEFT JOIN agents a ON a.id = q.agent_id WHERE q.status IN ('answered', 'unknown') AND q.updated_at >= ?").all(since) as {
      id: number;
      at: string;
      question: string;
      status: string;
      name: string | null;
    }[])
      add(r.at, 'question', `${r.status === 'answered' ? 'найден ответ' : 'ответа не нашлось'} на вопрос ${r.name ? `агента «${r.name}»` : 'агента'}: «${r.question}»`, `system_questions#${r.id}`);

  if (hasTable(db, 'agent_trust_breaks'))
    for (const r of db.prepare('SELECT b.id, b.at, b.why, a.name FROM agent_trust_breaks b LEFT JOIN agents a ON a.id = b.agent_id WHERE b.at >= ?').all(since) as { id: number; at: string; why: string; name: string | null }[])
      add(r.at, 'trust', `${r.name ?? 'агент'} потерял доверие: ${r.why}`, `agent_trust_breaks#${r.id}`);

  if (hasTable(db, 'agent_outbox') && hasTable(db, 'leads'))
    for (const r of db
      .prepare("SELECT o.id, l.updated_at AS at, o.subject, l.name FROM agent_outbox o JOIN leads l ON l.id = o.lead_id WHERE o.status = 'sent' AND l.status IN ('replied', 'call', 'won') AND l.updated_at >= ?")
      .all(since) as { id: number; at: string; subject: string; name: string }[])
      add(r.at, 'letter', `лид ответил: ${r.name} — на письмо «${r.subject}»`, `agent_outbox#${r.id}`);

  const byWeek = new Map<string, ChronicleLine[]>();
  for (const l of lines.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0))) {
    const w = mondayOf(l.at);
    if (!byWeek.has(w)) byWeek.set(w, []);
    byWeek.get(w)!.push(l);
  }
  return [...byWeek.entries()]
    .sort((a, b) => (a[0] < b[0] ? 1 : -1))
    .map(([week, all]) => {
      // the week's own summary and the exams first, then the rest by time: a busy week keeps what matters in view
      const rank = (l: ChronicleLine): number => (l.kind === 'week' ? 0 : l.kind === 'exam' ? 1 : l.kind === 'letter' ? 2 : 3);
      const shown = [...all].sort((a, b) => rank(a) - rank(b)).slice(0, perWeek);
      return { week, lines: shown, more: all.length - shown.length };
    });
}

/** A quest's fate in a chronicle line: the owner's word, or the system's own closing (cardinal/quest-goals.ts). */
export function questWord(status: string, closedBy: string): string {
  if (closedBy === 'goal') return ' — закрыт сам: цель достигнута';
  if (closedBy === 'terminal') return ' — закрыт терминалом: уже сделано';
  if (closedBy === 'merged') return ' — снят сам: его заменил новый с той же целью';
  return status === 'approved' ? ' — ты одобрил' : status === 'dismissed' ? ' — снят' : '';
}
