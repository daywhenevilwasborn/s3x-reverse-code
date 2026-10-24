/**
 * The numbered signal log (001, 002, …): posts across Telegram and Discord. Each post has a model
 * and a sign; two rules keep the log honest — the same model never appears twice in a row in the
 * same thread, and the sign must match the model. Pure and tested; the UI only shows the verdicts.
 */
export const SIGNAL_MODELS = ['Llivel', 'Ossorio', 'Qennora', 'Tenellia'] as const;
export type SignalModel = (typeof SIGNAL_MODELS)[number];

export const SIGNAL_SIGNS = ['♠', '⚜', '⟡', '○'] as const;
export type SignalSign = (typeof SIGNAL_SIGNS)[number];

/** Which sign belongs to which model. Edit here to retune the rule. */
export const MODEL_SIGN: Record<SignalModel, SignalSign> = { Llivel: '♠', Ossorio: '⚜', Qennora: '⟡', Tenellia: '○' };

export const SIGNAL_PLATFORMS = ['telegram', 'discord'] as const;
export type SignalPlatform = (typeof SIGNAL_PLATFORMS)[number];

export const SIGNAL_LOG_STATUSES = ['draft', 'ready', 'posted'] as const;
export type SignalLogStatus = (typeof SIGNAL_LOG_STATUSES)[number];

export interface LogEntryLike {
  number: number;
  platform: SignalPlatform;
  /** the sequence the rotation rule applies within; empty = the platform */
  thread: string;
  model: SignalModel;
  sign: string;
}

export interface LintIssue {
  number: number;
  rule: 'repeat' | 'sign';
  /** `warn` = the rotation rule, `error` = a wrong sign */
  severity: 'warn' | 'error';
  message: string;
}

export const formatSignalNumber = (n: number): string => String(n).padStart(3, '0');
export const threadOf = (e: Pick<LogEntryLike, 'platform' | 'thread'>): string => e.thread.trim() || e.platform;

/** Verdicts for the whole log, in number order. */
export function lintSignalLog(entries: readonly LogEntryLike[]): LintIssue[] {
  const issues: LintIssue[] = [];
  const last = new Map<string, SignalModel>();
  for (const e of [...entries].sort((a, b) => a.number - b.number)) {
    if (e.sign !== MODEL_SIGN[e.model]) {
      issues.push({ number: e.number, rule: 'sign', severity: 'error', message: `sign ${e.sign} does not match ${e.model} (${MODEL_SIGN[e.model]})` });
    }
    const thread = threadOf(e);
    if (last.get(thread) === e.model) {
      issues.push({ number: e.number, rule: 'repeat', severity: 'warn', message: `${e.model} twice in a row in ${thread}` });
    }
    last.set(thread, e.model);
  }
  return issues;
}

/** Verdict for a post that is about to be added or changed (`entries` are the others). */
export function lintDraft(entries: readonly LogEntryLike[], draft: LogEntryLike): LintIssue[] {
  return lintSignalLog([...entries.filter((e) => e.number !== draft.number), draft]).filter((i) => i.number === draft.number);
}

/**
 * The model that follows in a thread: never the one that was used last, otherwise the one used
 * longest ago (never used first). Deterministic.
 */
export function nextModel(entries: readonly LogEntryLike[], thread: string): SignalModel {
  const inThread = entries.filter((e) => threadOf(e) === thread).sort((a, b) => a.number - b.number);
  const lastModel = inThread.at(-1)?.model;
  const lastUse = new Map<SignalModel, number>(SIGNAL_MODELS.map((m) => [m, -1]));
  inThread.forEach((e, i) => lastUse.set(e.model, i));
  return [...SIGNAL_MODELS].filter((m) => m !== lastModel).sort((a, b) => lastUse.get(a)! - lastUse.get(b)! || SIGNAL_MODELS.indexOf(a) - SIGNAL_MODELS.indexOf(b))[0] ?? SIGNAL_MODELS[0];
}

export const nextNumber = (entries: readonly Pick<LogEntryLike, 'number'>[]): number => entries.reduce((max, e) => Math.max(max, e.number), 0) + 1;
