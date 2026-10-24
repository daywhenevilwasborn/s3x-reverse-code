import type { z } from 'zod';
import type { DayKey } from '@shared/dates';
import type { Settings } from '@shared/settings';
import type { ReadOnlyDb } from '../db/readonly';

/** What a read-only assistant tool can see. There is deliberately no write path in here. */
export interface ToolContext {
  readonly db: ReadOnlyDb;
  readonly now: Date;
  readonly today: DayKey;
  readonly settings: Settings;
  /** The user's latest message; guardrails use it to detect explicit intent (e.g. private notes). */
  readonly userText: string;
}

/**
 * A tool the model may call. Arguments are validated with zod before `run`; the result must be
 * JSON-serialisable and carry record ids (`id`) so the answer can cite them.
 */
export interface AssistantTool<A = unknown> {
  readonly name: string;
  /** English description for the model. */
  readonly description: string;
  readonly args: z.ZodType<A>;
  /** Record type used in citations, e.g. `lead` -> [lead:12]. */
  readonly recordType: string;
  run(args: A, ctx: ToolContext): unknown;
  /**
   * Record ids the answer may cite after this call. Default: `id` of the top-level object and of
   * objects in top-level arrays (or in arrays one level down, e.g. { leads: [...] }).
   */
  cites?(result: unknown): number[];
}

export function defineTool<A>(tool: AssistantTool<A>): AssistantTool<A> {
  return tool;
}
