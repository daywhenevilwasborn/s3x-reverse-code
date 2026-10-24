import { DeskError } from '@shared/ipc';
import {
  lintDraft,
  lintSignalLog,
  MODEL_SIGN,
  nextModel,
  nextNumber,
  threadOf,
  type LintIssue,
  type LogEntryLike,
  type SignalLogStatus,
  type SignalModel,
  type SignalPlatform,
} from '@shared/signal-log';
import { nowIso } from '@main/core/clock';
import type { AppContext } from '@main/core/context';
import type { SignalLogEntry, SignalLogInput } from './contract';

interface Row {
  id: number;
  number: number;
  platform: SignalPlatform;
  thread: string;
  model: SignalModel;
  sign: string;
  text: string;
  photo_path: string;
  status: SignalLogStatus;
  created_at: string;
  updated_at: string;
}

const like = (r: Row): LogEntryLike => ({ number: r.number, platform: r.platform, thread: r.thread, model: r.model, sign: r.sign });

type Deps = Pick<AppContext, 'db' | 'clock' | 'activity'>;

/** The numbered log. The text of a post is the user's: the app stores it, lints it, never publishes it. */
export class SignalLogService {
  constructor(private readonly deps: Deps) {}

  private rows(): Row[] {
    return this.deps.db.prepare('SELECT * FROM signal_log ORDER BY number DESC').all() as Row[];
  }

  list(): SignalLogEntry[] {
    const rows = this.rows();
    const issues = lintSignalLog(rows.map(like));
    return rows.map((r) => this.toEntry(r, issues.filter((i) => i.number === r.number)));
  }

  private toEntry(r: Row, issues: LintIssue[]): SignalLogEntry {
    return { id: r.id, number: r.number, platform: r.platform, thread: r.thread, model: r.model, sign: r.sign, text: r.text, photoPath: r.photo_path, status: r.status, issues, createdAt: r.created_at, updatedAt: r.updated_at };
  }

  get(id: number): SignalLogEntry {
    const row = this.deps.db.prepare('SELECT * FROM signal_log WHERE id = ?').get(id) as Row | undefined;
    if (!row) throw new DeskError('NOT_FOUND', `signal #${id} not found`);
    return this.toEntry(row, lintSignalLog(this.rows().map(like)).filter((i) => i.number === row.number));
  }

  /** What comes next: the number, a model that keeps the rotation, its sign. */
  suggest(platform: SignalPlatform, thread = ''): { number: number; model: SignalModel; sign: string; thread: string } {
    const entries = this.rows().map(like);
    const model = nextModel(entries, threadOf({ platform, thread }));
    return { number: nextNumber(entries), model, sign: MODEL_SIGN[model], thread };
  }

  create(input: SignalLogInput): SignalLogEntry {
    const now = nowIso(this.deps.clock);
    const model = input.model ?? this.suggest(input.platform, input.thread ?? '').model;
    const sign = input.sign ?? MODEL_SIGN[model];
    const number = nextNumber(this.rows().map(like));
    const info = this.deps.db
      .prepare('INSERT INTO signal_log (number, platform, thread, model, sign, text, photo_path, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(number, input.platform, input.thread ?? '', model, sign, input.text ?? '', input.photoPath ?? '', input.status ?? 'draft', now, now);
    this.deps.activity.add('signals', 'signallog.added', { number }, Number(info.lastInsertRowid));
    return this.get(Number(info.lastInsertRowid));
  }

  update(id: number, patch: Partial<SignalLogInput>): SignalLogEntry {
    const cur = this.get(id);
    const next = { ...cur, ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)) } as SignalLogEntry;
    // the sign follows a changed model unless it was set explicitly in the same patch
    const sign = patch.sign ?? (patch.model && patch.model !== cur.model ? MODEL_SIGN[patch.model] : next.sign);
    this.deps.db
      .prepare('UPDATE signal_log SET platform = ?, thread = ?, model = ?, sign = ?, text = ?, photo_path = ?, status = ?, updated_at = ? WHERE id = ?')
      .run(next.platform, next.thread, next.model, sign, next.text, next.photoPath, next.status, nowIso(this.deps.clock), id);
    return this.get(id);
  }

  remove(id: number): void {
    this.get(id);
    this.deps.db.prepare('DELETE FROM signal_log WHERE id = ?').run(id);
  }

  /** Verdict for a post that is being edited, before it is saved. */
  lintFor(input: { number?: number; platform: SignalPlatform; thread?: string; model: SignalModel; sign: string }): LintIssue[] {
    const entries = this.rows().map(like);
    return lintDraft(entries, { number: input.number ?? nextNumber(entries), platform: input.platform, thread: input.thread ?? '', model: input.model, sign: input.sign });
  }
}
