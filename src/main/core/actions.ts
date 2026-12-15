import type { z } from 'zod';
import { DeskError, zodIssues } from '@shared/ipc';
import { mechanicOfKind } from '@shared/mechanics';
import { truncate } from '@shared/text';
import type { ActionSource, ActionStatus, JournalEntryDto, PendingActionDto } from '@shared/types';
import type { Db } from '../db/connection';
import type { ActivityLog } from './activity';
import { nowIso, type Clock } from './clock';
import type { EventBus } from './events';
import type { Logger } from './logger';

/**
 * ConfirmedAction mechanism.
 *
 * Anything that writes on behalf of the assistant or reaches the outside world (Discord webhook,
 * HTTP POST) is described by an `ActionKind`, queued as `pending` and executed ONLY by
 * `confirm()`, which is reachable solely from the `actions.confirm` IPC handler — i.e. from a click
 * in the UI. The assistant's tool layer never receives this queue, only a `propose` function.
 */
export interface ActionKind<P = unknown> {
  /** Unique id, `<module>.<verb>` (e.g. `discord.post`). */
  readonly kind: string;
  readonly module: string;
  /** True when executing it sends data outside this PC. */
  readonly outbound: boolean;
  /** True when the assistant may propose it. */
  readonly assistant: boolean;
  readonly schema: z.ZodType<P>;
  /** Short human summary shown in the pending list (Russian, from ru.ts). */
  describe(payload: P): { title: string; preview: string };
  /** Performs the action; the returned text is stored as the result. */
  execute(payload: P): Promise<string | undefined> | string | undefined;
  /**
   * Only for reversible INTERNAL changes (never together with `outbound`): the Eye may do this on
   * its own once the autonomy setting reaches `level`, and the change lands in the decision
   * journal with an Undo. Everything without this block always waits for a click.
   */
  autonomy?: {
    /** autonomy level (1–4) from which the Eye does it without asking */
    level: number;
    /** finer rule on the payload (e.g. a status change is not allowed, a note is) */
    allows?(payload: P): boolean;
    /** performs the change and returns what is needed to reverse it */
    run(payload: P): { message: string; undo: unknown };
    /** reverses a change recorded by `run` */
    undo(data: unknown): string;
  };
}

export function defineAction<P>(kind: ActionKind<P>): ActionKind<P> {
  return kind;
}

/** Marker object passed by the IPC layer when the user clicked "confirm". */
export interface UserConfirmation {
  readonly by: 'user';
}

export interface ProposeInput {
  kind: string;
  payload: unknown;
  source: ActionSource;
  note?: string;
  /** the office agent that proposes it: its own trust, not the owner's level alone, decides the autopilot */
  agentId?: number;
}

/**
 * The trust ladder (modules/agents/cardinal/trust.ts): the level an office agent earned for a kind of action, and the break that
 * takes it away. The owner's autonomy level stays the ceiling; outbound kinds never reach the autopilot at all.
 */
export interface AgentTrust {
  level(agentId: number, kind: string): number;
  broke(agentId: number, kind: string, why: string): void;
}

export interface ActionKindInfo {
  kind: string;
  module: string;
  outbound: boolean;
  assistant: boolean;
}

interface Row {
  id: number;
  kind: string;
  module: string;
  title: string;
  preview: string;
  payload: string;
  outbound: number;
  source: string;
  status: string;
  note: string;
  created_at: string;
  decided_at: string | null;
  executed_at: string | null;
  result: string | null;
  error: string | null;
}

const toDto = (row: Row): PendingActionDto => {
  let payload: unknown = null;
  try {
    payload = JSON.parse(row.payload);
  } catch {
    payload = null;
  }
  return {
    id: row.id,
    kind: row.kind,
    module: row.module,
    title: row.title,
    preview: row.preview,
    payload,
    outbound: row.outbound === 1,
    source: row.source as ActionSource,
    status: row.status as ActionStatus,
    note: row.note,
    createdAt: row.created_at,
    decidedAt: row.decided_at,
    executedAt: row.executed_at,
    result: row.result,
    error: row.error,
  };
};

/** The entity an action is about (`lead:12`), so the Summary can send a pulse there. */
function refOf(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object') return null;
  const p = payload as Record<string, unknown>;
  for (const [key, type] of [['leadId', 'lead'], ['projectId', 'project'], ['taskId', 'task']] as const) {
    if (typeof p[key] === 'number') return `${type}:${p[key]}`;
  }
  return null;
}

export class ActionQueue {
  private readonly kinds = new Map<string, ActionKind>();
  private trust: AgentTrust | null = null;

  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly events: EventBus,
    private readonly activity: ActivityLog,
    private readonly log: Logger,
    /** current autonomy level (settings → Глаз); 0 = the Eye only proposes */
    private readonly autonomy: () => number = () => 0,
  ) {}

  /** Set by the agents module at start: the earned level of each office agent. */
  setTrust(trust: AgentTrust | null): void {
    this.trust = trust;
  }

  register(kind: ActionKind): void {
    if (this.kinds.has(kind.kind)) throw new Error(`duplicate action kind ${kind.kind}`);
    this.kinds.set(kind.kind, kind);
  }

  kindInfo(): ActionKindInfo[] {
    return [...this.kinds.values()].map(({ kind, module, outbound, assistant }) => ({ kind, module, outbound, assistant }));
  }

  definition(kind: string): ActionKind | undefined {
    return this.kinds.get(kind);
  }

  definitions(): ActionKind[] {
    return [...this.kinds.values()];
  }

  propose(input: ProposeInput): PendingActionDto {
    const def = this.kinds.get(input.kind);
    if (!def) throw new DeskError('NOT_FOUND', `unknown action kind "${input.kind}"`);
    if (input.source === 'assistant' && !def.assistant) {
      throw new DeskError('FORBIDDEN', `action "${input.kind}" cannot be proposed by the assistant`);
    }
    const parsed = def.schema.safeParse(input.payload);
    if (!parsed.success) throw new DeskError('VALIDATION', `invalid payload for "${input.kind}"`, zodIssues(parsed.error));
    const { title, preview } = def.describe(parsed.data);
    const info = this.db
      .prepare(
        `INSERT INTO pending_actions (kind, module, title, preview, payload, outbound, source, status, note, created_at, agent_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)`,
      )
      .run(
        def.kind,
        def.module,
        truncate(title, 200),
        truncate(preview, 2000),
        JSON.stringify(parsed.data),
        def.outbound ? 1 : 0,
        input.source,
        truncate(input.note ?? '', 500),
        nowIso(this.clock),
        input.agentId ?? null,
      );
    const id = Number(info.lastInsertRowid);
    this.activity.add('core', 'action.proposed', { kind: def.kind, title: truncate(title, 120), source: input.source }, id);
    this.changed();
    if (input.source === 'assistant') this.tryAutopilot(id, def, parsed.data, input.agentId);
    return this.require(id);
  }

  /**
   * The only place where something happens without a click: a reversible internal change proposed
   * by the Eye, at an autonomy level that allows it. Outbound kinds can never reach here.
   */
  private tryAutopilot(id: number, def: ActionKind, payload: unknown, agentId?: number): void {
    const auto = def.autonomy;
    // an office agent gets the level it earned, never above the owner's (the trust ladder)
    const owner = this.autonomy();
    const level = agentId !== undefined && this.trust ? Math.min(owner, this.trust.level(agentId, def.kind)) : owner;
    if (!auto || def.outbound || level < auto.level || level <= 0) return;
    if (auto.allows && !auto.allows(payload)) return;
    const row = this.require(id);
    try {
      const { message, undo } = auto.run(payload);
      const now = nowIso(this.clock);
      this.db.prepare("UPDATE pending_actions SET status = 'done', decided_at = ?, executed_at = ?, result = ?, note = ? WHERE id = ?").run(now, now, truncate(message, 2000), truncate(row.note ? `${row.note} · auto` : 'auto', 500), id);
      this.db
        .prepare('INSERT INTO decision_journal (at, action_id, kind, module, title, message, level, undo, agent_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(now, id, def.kind, def.module, truncate(row.title, 200), truncate(message, 500), level, JSON.stringify(undo ?? null), agentId ?? null);
      this.activity.add('core', 'eye.did', { kind: def.kind, title: truncate(row.title, 120) }, id);
      this.changed();
    } catch (error) {
      this.log.warn(`autopilot for action #${id} (${def.kind}) failed; it stays pending`, error);
    }
  }

  journal(limit = 100): JournalEntryDto[] {
    return (
      this.db.prepare('SELECT * FROM decision_journal ORDER BY id DESC LIMIT ?').all(limit) as {
        id: number;
        at: string;
        action_id: number | null;
        kind: string;
        module: string;
        title: string;
        message: string;
        level: number;
        status: 'done' | 'undone' | 'failed';
        undone_at: string | null;
      }[]
    ).map((r) => ({ id: r.id, at: r.at, actionId: r.action_id, kind: r.kind, module: r.module, title: r.title, message: r.message, level: r.level, status: r.status, undoneAt: r.undone_at }));
  }

  /**
   * A reversible change the system makes by itself, as part of a mechanic the owner switched on (shared/mechanics.ts):
   * no proposal and no autonomy level — the mechanic's switch is the permission — but the same journal entry with its
   * inverse as the Eye's own changes, so it can be undone one by one or all together. Only internal kinds with an
   * `autonomy` block, never outbound ones. Returns the message, or null when the change did not happen (it is logged).
   */
  systemChange(kind: string, payload: unknown): string | null {
    const def = this.kinds.get(kind);
    if (!def?.autonomy || def.outbound) throw new Error(`${kind} is not a reversible internal change`);
    if (!mechanicOfKind(kind)) throw new Error(`${kind} belongs to no mechanic (shared/mechanics.ts)`);
    const parsed = def.schema.safeParse(payload);
    if (!parsed.success) throw new DeskError('VALIDATION', `invalid payload for "${kind}"`, zodIssues(parsed.error));
    const { title } = def.describe(parsed.data);
    try {
      const { message, undo } = def.autonomy.run(parsed.data);
      const id = Number(
        this.db
          .prepare('INSERT INTO decision_journal (at, action_id, kind, module, title, message, level, undo, agent_id) VALUES (?, NULL, ?, ?, ?, ?, 0, ?, NULL)')
          .run(nowIso(this.clock), def.kind, def.module, truncate(title, 200), truncate(message, 500), JSON.stringify(undo ?? null)).lastInsertRowid,
      );
      this.activity.add('core', 'system.did', { kind: def.kind, title: truncate(title, 120) }, id);
      this.changed();
      return message;
    } catch (error) {
      this.log.warn(`system change ${kind} failed`, error);
      return null;
    }
  }

  /** Undoes everything a mechanic changed that is still in force, newest first. Only the Settings button reaches this. */
  undoMechanic(prefix: string): { undone: number; failed: number } {
    const ids = (
      this.db.prepare("SELECT id FROM decision_journal WHERE status = 'done' AND substr(kind, 1, length(?)) = ? ORDER BY id DESC").all(prefix, prefix) as {
        id: number;
      }[]
    ).map((r) => r.id);
    let undone = 0;
    let failed = 0;
    for (const id of ids) {
      try {
        this.undo(id);
        undone += 1;
      } catch (error) {
        failed += 1;
        this.log.warn(`undo of journal #${id} failed`, error);
      }
    }
    return { undone, failed };
  }

  /** Per journal prefix: changes in force, undone ones and the last one (the Settings list of mechanics). */
  changesByPrefix(prefixes: readonly string[]): { prefix: string; alive: number; undone: number; lastAt: string | null }[] {
    const stmt = this.db.prepare(
      "SELECT SUM(status = 'done') AS alive, SUM(status = 'undone') AS undone, MAX(at) AS last FROM decision_journal WHERE substr(kind, 1, length(?)) = ?",
    );
    return prefixes.map((prefix) => {
      const r = stmt.get(prefix, prefix) as { alive: number | null; undone: number | null; last: string | null };
      return { prefix, alive: r.alive ?? 0, undone: r.undone ?? 0, lastAt: r.last };
    });
  }

  /** Reverses something the Eye did on its own. Only the UI's Undo button reaches this. */
  undo(journalId: number): JournalEntryDto {
    const row = this.db.prepare('SELECT * FROM decision_journal WHERE id = ?').get(journalId) as { id: number; kind: string; undo: string; status: string; title: string; agent_id: number | null } | undefined;
    if (!row) throw new DeskError('NOT_FOUND', `journal entry #${journalId} not found`);
    if (row.status !== 'done') throw new DeskError('CONFLICT', `entry #${journalId} is already ${row.status}`);
    const def = this.kinds.get(row.kind);
    if (!def?.autonomy) throw new DeskError('CONFLICT', 'this change cannot be undone');
    let data: unknown = null;
    try {
      data = JSON.parse(row.undo);
    } catch {
      data = null;
    }
    try {
      def.autonomy.undo(data);
      this.db.prepare("UPDATE decision_journal SET status = 'undone', undone_at = ? WHERE id = ?").run(nowIso(this.clock), journalId);
      this.activity.add('core', mechanicOfKind(row.kind) ? 'system.undone' : 'eye.undone', { kind: row.kind, title: truncate(row.title, 120) }, journalId);
      if (row.agent_id !== null) this.trust?.broke(row.agent_id, row.kind, `владелец отменил «${truncate(row.title, 80)}»`);
    } catch (error) {
      this.db.prepare("UPDATE decision_journal SET status = 'failed' WHERE id = ?").run(journalId);
      throw error instanceof DeskError ? error : new DeskError('CONFLICT', error instanceof Error ? error.message : 'undo failed');
    }
    this.changed();
    return this.journal(500).find((e) => e.id === journalId)!;
  }

  get(id: number): PendingActionDto | null {
    const row = this.db.prepare('SELECT * FROM pending_actions WHERE id = ?').get(id) as Row | undefined;
    return row ? toDto(row) : null;
  }

  private require(id: number): PendingActionDto {
    const dto = this.get(id);
    if (!dto) throw new DeskError('NOT_FOUND', `action #${id} not found`);
    return dto;
  }

  list(filter: { statuses?: readonly ActionStatus[]; limit?: number } = {}): PendingActionDto[] {
    const limit = filter.limit ?? 100;
    const statuses = filter.statuses ?? [];
    const rows = (
      statuses.length > 0
        ? this.db
            .prepare(`SELECT * FROM pending_actions WHERE status IN (${statuses.map(() => '?').join(',')}) ORDER BY id DESC LIMIT ?`)
            .all(...statuses, limit)
        : this.db.prepare('SELECT * FROM pending_actions ORDER BY id DESC LIMIT ?').all(limit)
    ) as Row[];
    return rows.map(toDto);
  }

  pendingCount(): number {
    return (this.db.prepare("SELECT COUNT(*) AS n FROM pending_actions WHERE status = 'pending'").get() as { n: number }).n;
  }

  /** Executes a pending (or previously failed) action. Only the UI confirm handler calls this. */
  async confirm(id: number, confirmation: UserConfirmation): Promise<PendingActionDto> {
    if (confirmation.by !== 'user') throw new DeskError('FORBIDDEN', 'actions are executed only after a user confirmation');
    const claimed = this.db
      .prepare("UPDATE pending_actions SET status = 'executing', decided_at = ?, error = NULL WHERE id = ? AND status IN ('pending', 'failed')")
      .run(nowIso(this.clock), id);
    if (claimed.changes === 0) {
      const existing = this.require(id);
      throw new DeskError('CONFLICT', `action #${id} is already ${existing.status}`);
    }
    this.changed();
    const action = this.require(id);
    const def = this.kinds.get(action.kind);
    const finish = (status: 'done' | 'failed', result: string | null, error: string | null) => {
      this.db
        .prepare('UPDATE pending_actions SET status = ?, executed_at = ?, result = ?, error = ? WHERE id = ?')
        .run(status, nowIso(this.clock), result, error, id);
      this.activity.add('core', status === 'done' ? 'action.done' : 'action.failed', { kind: action.kind, title: truncate(action.title, 120), ref: refOf(action.payload) }, id);
      this.changed();
    };
    if (!def) {
      finish('failed', null, 'unknown action kind');
      return this.require(id);
    }
    // the payload is re-validated: the database file is user-editable
    const parsed = def.schema.safeParse(action.payload);
    if (!parsed.success) {
      finish('failed', null, 'payload no longer valid');
      return this.require(id);
    }
    try {
      const result = await def.execute(parsed.data);
      finish('done', result ? truncate(result, 2000) : null, null);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.log.warn(`action #${id} (${action.kind}) failed`, error);
      finish('failed', null, truncate(message, 500));
    }
    return this.require(id);
  }

  reject(id: number): PendingActionDto {
    const info = this.db
      .prepare("UPDATE pending_actions SET status = 'rejected', decided_at = ? WHERE id = ? AND status IN ('pending', 'failed')")
      .run(nowIso(this.clock), id);
    if (info.changes === 0) {
      const existing = this.require(id);
      throw new DeskError('CONFLICT', `action #${id} is already ${existing.status}`);
    }
    const action = this.require(id);
    this.activity.add('core', 'action.rejected', { kind: action.kind, title: truncate(action.title, 120) }, id);
    const agentId = (this.db.prepare('SELECT agent_id FROM pending_actions WHERE id = ?').get(id) as { agent_id: number | null } | undefined)?.agent_id ?? null;
    if (agentId !== null) this.trust?.broke(agentId, action.kind, `владелец отклонил «${truncate(action.title, 80)}»`);
    this.changed();
    return action;
  }

  /** Removes finished (done/rejected) entries; returns how many were deleted. */
  clearFinished(): number {
    const n = this.db.prepare("DELETE FROM pending_actions WHERE status IN ('done', 'rejected')").run().changes;
    if (n > 0) this.changed();
    return n;
  }

  /** After a crash an action may be stuck in `executing`; mark it failed so the user can retry it. */
  recoverInterrupted(): number {
    return this.db
      .prepare("UPDATE pending_actions SET status = 'failed', error = 'interrupted' WHERE status = 'executing'")
      .run().changes;
  }

  private changed(): void {
    this.events.emit({ type: 'actions:changed', pending: this.pendingCount() });
    this.events.emit({ type: 'data:changed', namespace: 'actions' });
  }
}
