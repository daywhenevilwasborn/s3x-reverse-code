import { z } from 'zod';

// No eval / new Function anywhere: zod's JIT is disabled in both processes.
z.config({ jitless: true });

/**
 * Typed IPC contracts.
 *
 * A contract is a namespace plus a map of procedures. Every procedure carries a zod schema for its
 * input (validated in the main process before any handler runs) and a phantom output type used by the
 * renderer client. Channel name on the wire: `<namespace>.<method>`.
 */
export type ProcedureKind = 'query' | 'mutation' | 'command';

export interface Procedure<I extends z.ZodType = z.ZodType, O = unknown> {
  readonly kind: ProcedureKind;
  readonly input: I;
  /** Phantom field: carries the output type, never set at runtime. */
  readonly __output?: O;
}

function builder<I extends z.ZodType>(kind: ProcedureKind, input: I) {
  return {
    returns: <O>(): Procedure<I, O> => ({ kind, input }),
  };
}

/** Read-only call. */
export const query = <I extends z.ZodType>(input: I) => builder('query', input);
/** Changes data of the namespace; the router broadcasts `data:changed` after it succeeds. */
export const mutation = <I extends z.ZodType>(input: I) => builder('mutation', input);
/** Side effect that does not change stored data (window controls, clipboard, open link). */
export const command = <I extends z.ZodType>(input: I) => builder('command', input);

/** Input schema for procedures without arguments. */
export const NoInput = z.void();

export type ProcedureMap = Record<string, Procedure>;

export interface Contract<NS extends string = string, P extends ProcedureMap = ProcedureMap> {
  readonly namespace: NS;
  readonly procedures: P;
}

export function defineContract<NS extends string, P extends ProcedureMap>(
  namespace: NS,
  procedures: P,
): Contract<NS, P> {
  return { namespace, procedures };
}

export type InputOf<P> = P extends Procedure<infer I, unknown> ? z.input<I> : never;
export type ParsedInputOf<P> = P extends Procedure<infer I, unknown> ? z.output<I> : never;
export type OutputOf<P> = P extends Procedure<z.ZodType, infer O> ? O : never;

export const channelOf = (namespace: string, method: string): string => `${namespace}.${method}`;

export { CHANNEL_PATTERN } from './wire';

export const ERROR_CODES = [
  'VALIDATION',
  'NOT_FOUND',
  'CONFLICT',
  'FORBIDDEN',
  'LIMIT',
  'UNAVAILABLE',
  'INTERNAL',
  'UNKNOWN_CHANNEL',
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

export interface ErrorIssue {
  /** Dotted path of the offending field, '' for the root. */
  path: string;
  /** zod issue code (`too_small`, `invalid_type`, `custom`, ...). */
  code: string;
  /** For custom refinements this is a stable message key (see `ru.validation`), otherwise zod's text. */
  message: string;
}

export interface DeskErrorShape {
  code: ErrorCode;
  message: string;
  issues?: ErrorIssue[];
}

export type Envelope<T> = { ok: true; data: T } | { ok: false; error: DeskErrorShape };

/** Error type thrown by services/handlers (main) and re-thrown by the renderer client. */
export class DeskError extends Error {
  readonly code: ErrorCode;
  readonly issues: ErrorIssue[] | undefined;

  constructor(code: ErrorCode, message: string, issues?: ErrorIssue[]) {
    super(message);
    this.name = 'DeskError';
    this.code = code;
    this.issues = issues;
  }

  toShape(): DeskErrorShape {
    return this.issues ? { code: this.code, message: this.message, issues: this.issues } : { code: this.code, message: this.message };
  }
}

export function zodIssues(error: z.ZodError): ErrorIssue[] {
  return error.issues.map((issue) => ({
    path: issue.path.map(String).join('.'),
    code: issue.code,
    message: issue.message,
  }));
}
