import type { AppContext } from '@main/core/context';
import type { AgentsService } from '../../service';
import type { AgentToolbox } from '../tools';

/** One lead of a letters batch: its data, and the subject and first sentence the code has made for it (letter-facts.ts). */
export interface LetterPart {
  leadId: number;
  name: string;
  evidence: string;
  ready?: { fact: string; subject: string };
}

/**
 * Recipes: for work a program can do, a program does it. The model is asked once, at the end, to judge
 * what was found — instead of spending a dozen steps (and the day's tokens) walking there itself.
 */
export interface Recipe {
  /** what the model is asked to do with the evidence; null = the recipe's own text is the whole answer (no model at all) */
  ask: string | null;
  evidence: string;
  /** the final text when no model is needed; with `parts`, a note that goes under the written pieces */
  final?: string;
  /** nothing came out for the owner to approve (a full queue, no drafts): the task is done, not «ждёт «да»» (31 such hung there) */
  nothing?: boolean;
  /**
   * Separate pieces, each written by its own model call that sees only this piece (one lead per letter): a writer that
   * sees three leads at once carries facts from one to another.
   */
  parts?: LetterPart[];
}

export interface Ctx {
  ctx: AppContext;
  svc: AgentsService;
  hasKey: (slot: number) => boolean;
  taskTitle: string;
  taskBrief: string;
  box: AgentToolbox;
  emit: (kind: string, text: string) => void;
}
