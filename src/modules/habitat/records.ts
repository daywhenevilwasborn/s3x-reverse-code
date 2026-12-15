import { type ExamRun, type KeyId, type RuleStatus } from './contract';
import { type Pair } from './keys';

// Rows of the habitat's tables as stored, and the small text helpers its parts share.

/** The part of a letter above the CAN-SPAM footer, which is the same under every letter and tells a key nothing. */
export const aboveFooter = (body: string): string => {
  const cut = body.search(/\n[ \t]*(?:\*\*)?Lulu,\s*madetobetouched|\n[^\n]*Przykładowa 1/i);
  return (cut >= 0 ? body.slice(0, cut) : body).trim();
};

/** The code checks' remarks only: a reviewer's own note ([правка Глаза], «снято Лливель») is the answer itself. */
export const checksOf = (issues: string): string[] =>
  (issues ? issues.split('\n') : []).map((x) => x.trim()).filter((x) => x && !x.startsWith('[') && !/лливель|глаз|lelouch|снят|отпущ/i.test(x));

export const pct = (v: number | null): string => (v === null ? '—' : `${Math.round(v * 100)}\u202f%`);

export interface RuleRow {
  id: number;
  agent_id: number;
  agent: string;
  proposal_id: number | null;
  text: string;
  why: string;
  status: RuleStatus;
  source: 'keys' | 'owner';
  trial_from: string;
  base_runs: number;
  base_useful: number;
  runs: number;
  useful: number;
  bad: number;
  decided_at: string | null;
  decided_by: string;
  note: string;
  created_at: string;
  repeats: number;
}

export interface ReviewRow {
  item_id: number;
  key: KeyId;
  verdict: 'accept' | 'reject';
  p: number;
  reason: string;
  model: string;
  at: string;
}

export interface LessonRow {
  proposal_id: number;
  agent_id: number;
  pair: '' | Pair;
  tries: number;
  decided_by: '' | 'keys' | 'owner';
  owner_verdict: string;
  agreed: number | null;
  owner_at: string | null;
  repeat_of: number | null;
  replaces: number | null;
}

export interface RunRow {
  id: number;
  started_at: string;
  finished_at: string | null;
  status: ExamRun['status'];
  total: number;
  done: number;
  summary: string;
}

export interface ExamItemRow {
  id: number;
  domain: 'letter' | 'task';
  ref_id: number;
  truth: 0 | 1;
}
