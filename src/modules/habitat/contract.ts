import { z } from 'zod';
import { defineContract, mutation, NoInput, query } from '@shared/ipc';
import { zId } from '@shared/schemas';
import type { KnowledgeTree } from '@shared/cardinal-tree';

/**
 * The habitat of S3X://SYSTEM: the screen where the system's learning loop lives and can be watched. Types
 * only and the little the screen and the main process share: the keys' prompts and the loop itself are main-process
 * code (keys.ts, service.ts).
 */
export const KEYS = ['llivel', 'eye'] as const;
export type KeyId = (typeof KEYS)[number];
export const KEY_TITLE: Record<KeyId, string> = { llivel: 'Ключ Лливель', eye: 'Ключ Глаза' };
export const KEY_ABOUT: Record<KeyId, string> = {
  llivel: 'по твоим стандартам: конкретно ли, полезно ли, не повтор ли, не спорит ли с твоими правилами',
  eye: 'по фактам: следует ли из того, что было в задаче, нет ли выдумки, не сбой ли движка',
};

export const HABITAT_MODES = ['auto', 'sort', 'off'] as const;
export type HabitatMode = (typeof HABITAT_MODES)[number];
export const MODE_TITLE: Record<HabitatMode, string> = { auto: 'ключи решают', sort: 'ключи сортируют', off: 'выключено' };

export const RULE_STATUSES = ['trial', 'proven', 'rolled', 'vetoed', 'merged', 'idle'] as const;
export type RuleStatus = (typeof RULE_STATUSES)[number];
export const RULE_STATUS_TITLE: Record<RuleStatus, string> = {
  trial: 'на пробе',
  proven: 'закреплено',
  rolled: 'откат стражем',
  vetoed: 'снято тобой',
  merged: 'склеено',
  idle: 'не на чем проверить',
};

export type KeyVerdict = 'accept' | 'reject';

export interface KeyWordView {
  key: KeyId;
  verdict: 'accept' | 'reject';
  p: number;
  reason: string;
  model: string;
  at: string;
}

export interface HabitatRule {
  id: number;
  agentId: number;
  agent: string;
  proposalId: number | null;
  text: string;
  why: string;
  status: RuleStatus;
  source: 'keys' | 'owner';
  trialFrom: string;
  /** the agent's runs in the 14 days before the rule, and how many came to something */
  base: { runs: number; useful: number };
  runs: number;
  useful: number;
  bad: number;
  decidedAt: string | null;
  decidedBy: string;
  note: string;
  createdAt: string;
  /** new lessons that repeated this rule's mistake while it was active: two mean it did not work */
  repeats: number;
  words: KeyWordView[];
  /** the rule's latest test (habitat/rule-tests.ts): replayed with it and without it; null before the first */
  test: RuleTestView | null;
}

export interface RuleTestView {
  verdict: 'holds' | 'quiet' | 'broken' | 'no_case' | 'unanswered';
  /** the verdict in words: «держится», «не держит»… */
  word: string;
  note: string;
  at: string;
}

export interface HabitatLesson {
  proposalId: number;
  agentId: number;
  agent: string;
  text: string;
  why: string;
  status: 'waiting' | 'approved' | 'dismissed';
  pair: '' | 'accept' | 'reject' | 'split';
  decidedBy: '' | 'keys' | 'owner';
  /** the owner decided after the keys: did he say what the pair said */
  agreed: boolean | null;
  words: KeyWordView[];
  createdAt: string;
}

export interface ExamScore {
  n: number;
  agree: number | null;
  brier: number | null;
  /** the owner's «yes» and «no» recognised, of how many (keys.ts sides); absent in a run's saved numbers before 27.12 */
  yes?: [number, number];
  no?: [number, number];
  kappa?: number | null;
}

export interface ExamSummary {
  pair: ExamScore;
  keys: Record<KeyId, ExamScore>;
  domains: Record<'letter' | 'task', ExamScore>;
  models: Record<KeyId, string>;
}

export interface ExamRun {
  id: number;
  startedAt: string;
  finishedAt: string | null;
  status: 'running' | 'done' | 'failed';
  total: number;
  done: number;
  summary: ExamSummary | null;
}

/** What can change in the look of a lesson while it says the same (exam-forms.ts). */
export const FORMS = ['order', 'longer', 'rough'] as const;
export type FormId = (typeof FORMS)[number];

export interface FormScore {
  /** pairs of answers by one model */
  n: number;
  /** in how many the verdict changed */
  flips: number;
  /** which way the odds of «yes» moved, on average (-1..1) */
  shift: number | null;
}

export interface FormCheck {
  runs: number;
  forms: Record<KeyId, Record<FormId, FormScore>>;
  /** the plain question asked again by the next run: the key's own noise */
  again: Record<KeyId, FormScore>;
}

export type Outcome = 'u' | 'e' | 'f';

/** One agent as a unit of the habitat. */
export interface HabitatUnit {
  id: number;
  slug: string;
  name: string;
  department: string;
  role: string;
  running: boolean;
  /** the title of the task it works on now */
  current: string | null;
  runs7: number;
  runs14: number;
  useful14: number;
  empty14: number;
  failed14: number;
  bad14: number;
  /** share of its runs in 14 days that came to something; null with fewer than 3 runs */
  stability: number | null;
  /** its last runs, oldest first */
  strip: Outcome[];
  rules: { proven: number; trial: number; owner: number };
  lastLesson: { text: string; at: string; state: string } | null;
  lastAt: string | null;
  model: string | null;
}

export interface HabitatEvent {
  id: number;
  at: string;
  kind: string;
  text: string;
  agentId: number | null;
}

export interface HabitatLoop {
  tasks: number;
  useful: number;
  empty: number;
  failed: number;
  lessons: number;
  reviewed: number;
  accepted: number;
  rejected: number;
  split: number;
  trials: number;
  proven: number;
  rolled: number;
  vetoed: number;
  owner: number;
}

export interface HabitatKey {
  id: KeyId;
  title: string;
  about: string;
  /** the model that answered last for this key */
  model: string | null;
  reviewed: number;
  accepts: number;
  rejects: number;
  /** lessons the owner decided after this key: same word / other word */
  withOwner: number;
  againstOwner: number;
  exam: ExamScore | null;
  /** its last words on lessons, newest first */
  recent: { verdict: KeyVerdict; p: number | null; reason: string; title: string; at: string }[];
}

export interface HabitatState {
  now: string;
  mode: HabitatMode;
  autonomy: { on: boolean; why: string };
  /** night = 0–6 local: the world dims, the sleep runs after 3:00 */
  phase: 'day' | 'night';
  sleep: { lastAt: string | null; lines: string[] };
  keys: HabitatKey[];
  overrides14: number;
  exam: {
    latest: ExamRun | null;
    history: { at: string; n: number; pair: number | null; brier: number | null }[];
    items: { letter: number; task: number };
    gate: { items: number; pair: number; each: number; overrides: number };
    /** the same lessons in another form; null before the first check */
    forms: FormCheck | null;
  };
  loop: HabitatLoop;
  units: HabitatUnit[];
  departments: { id: string; title: string }[];
  rules: HabitatRule[];
  lessons: HabitatLesson[];
  events: HabitatEvent[];
  archive: { raw: number; checked: number; knowledge: number; rule: number; dropped: number };
  selfdev: boolean;
  /** the office is paused or the app is in «Тишина»: the loop waits */
  resting: string | null;
}

// ---- the chronicle: the system's weeks told from the records ----

export const CHRONICLE_KINDS = ['week', 'exam', 'rule', 'owner', 'knowledge', 'quest', 'question', 'trust', 'letter'] as const;
export type ChronicleKind = (typeof CHRONICLE_KINDS)[number];

export interface ChronicleEvent {
  at: string;
  kind: ChronicleKind;
  text: string;
  /** the record it stands on, «habitat_log#27» */
  ref: string;
}

export interface ChronicleChapter {
  /** the Monday of the week, YYYY-MM-DD */
  week: string;
  /** the week's main event in one line */
  headline: string;
  /** the record the headline stands on (that event is not repeated in the list); null for a count headline */
  headlineRef: string | null;
  events: ChronicleEvent[];
  /** the agents' exam of the week: memory minus bare, in points; null when there was none */
  memory: number | null;
  /** the biggest deficit at the end of the week (0..1) and its name; null before the snapshots */
  deficit: { title: string; value: number } | null;
}

export interface ChronicleView {
  chapters: ChronicleChapter[];
}

export interface ChronicleRecord {
  ref: string;
  title: string;
  lines: { label: string; text: string }[];
  url: string | null;
}

// ---- the Cardinal's map: the parts of REVERSE, their numbers and the progress by day ----

export interface CardinalMapArea {
  key: string;
  name: string;
  short: string;
  why: string;
  now: string;
  grow: string[];
  value: string;
  target: string;
  /** 0 = at the target, 1 = as far as it goes; null = not enough records */
  deficit: number | null;
  scoutedAt: string | null;
  finds: number;
  knowledge: number;
  /** the scout's latest finds on this part, newest first */
  latest: { title: string; layer: string; at: string }[];
  /** readiness (1 − gap) by day, oldest first */
  history: { day: string; readiness: number | null }[];
}

/** A trouble on the pain ladder (agents/cardinal/pain.ts): how long it hangs and how far up it went. */
export interface PainView {
  id: number;
  label: string;
  /** the part of the Cardinal's map the trouble lights (CardinalMapArea.key) */
  area: string;
  heavy: boolean;
  hours: number;
  /** the job retries · the system searches the fix · the owner was told */
  level: 'job' | 'system' | 'owner';
  error: string;
  hint: string;
  /** the fix the system found and checked */
  fix: { title: string; url: string } | null;
}

export interface CardinalMapView {
  areas: CardinalMapArea[];
  /** the map as a tree that grows (agents/cardinal/knowledge-tree.ts); `next` = the branch the scout takes next */
  tree: KnowledgeTree & { next: string | null };
  /** the open troubles on the pain ladder, oldest first (empty when the mechanic never ran) */
  pain: PainView[];
  /** the mean readiness of the parts with a number; null when none has one */
  readiness: number | null;
  /** the mean readiness by day, oldest first */
  progress: { day: string; readiness: number }[];
  scout: {
    /** the part the scout is in now (a task waits or works), else null */
    busy: string | null;
    lastAt: string | null;
    lastArea: string | null;
    /** the earliest the next visit can start */
    nextAt: string | null;
    /** the part the scout would take next, by today's numbers */
    nextArea: string | null;
    /** «стоп саморазвитию» or the office's autorun off: the scout waits */
    held: string | null;
  };
}

/** The week to rewind: what every unit did and when, and what the system decided about itself. */
export interface HabitatReplay {
  from: string;
  to: string;
  /** oldest first; a task has its unit and its outcome, the system's own lines have neither */
  events: { at: string; unit: number | null; outcome: 'useful' | 'empty' | 'failed' | null; text: string }[];
}

export const habitatContract = defineContract('habitat', {
  /** the last seven days, event by event (read only) */
  replay: query(NoInput).returns<HabitatReplay>(),
  /** the chronicle by week, newest first (read only) */
  chronicle: query(NoInput).returns<ChronicleView>(),
  /** one record a chronicle line stands on, read whole (read only) */
  chronicleRecord: query(z.object({ ref: z.string().min(3).max(80) })).returns<ChronicleRecord>(),
  /** the Cardinal's map with its history (read only) */
  cardinalMap: query(NoInput).returns<CardinalMapView>(),
  /** the owner's click on a bud of the tree: «вырастить» = a quest for the terminal, «не нужно» = let it go */
  treeAnswer: mutation(z.object({ card: zId, how: z.enum(['grow', 'drop']) })).returns<{ message: string }>(),
  state: query(NoInput).returns<HabitatState>(),
  modeSet: mutation(z.object({ mode: z.enum(HABITAT_MODES) })).returns<HabitatMode>(),
  /** veto = out of the agent's brief; pin = proven now; retry = a rule taken out goes on trial again */
  ruleAct: mutation(z.object({ id: zId, act: z.enum(['veto', 'pin', 'retry']) })).returns<HabitatRule>(),
  /** a lesson the keys turned down goes on trial after all (the owner overrules the keys) */
  lessonRestore: mutation(z.object({ proposalId: zId })).returns<HabitatRule>(),
  /** the keys' exam now (weekly by itself); null when there is nothing to examine on */
  examRun: mutation(NoInput).returns<ExamRun | null>(),
  /** the night's consolidation now: what it did */
  sleepNow: mutation(NoInput).returns<string[]>(),
  /** the rules' tests now (weekly at night by themselves): started, or why not */
  ruleTestsRun: mutation(NoInput).returns<{ started: boolean; why: string }>(),
});
