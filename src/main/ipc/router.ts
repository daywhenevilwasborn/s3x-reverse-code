import { profiler } from '../core/profile';
import {
  CHANNEL_PATTERN,
  DeskError,
  zodIssues,
  type Contract,
  type Envelope,
  type OutputOf,
  type ParsedInputOf,
  type Procedure,
} from '@shared/ipc';

/**
 * Transport-agnostic IPC router: channel lookup, zod validation of every input, uniform
 * result envelopes. `src/main/ipc/bridge.ts` connects it to `ipcMain`; tests call it directly.
 */
export interface CallMeta {
  channel: string;
}

type AnyHandler = (input: unknown, meta: CallMeta) => unknown;

export type Handler<P> = (input: ParsedInputOf<P>, meta: CallMeta) => OutputOf<P> | Promise<OutputOf<P>>;
export type Handlers<C extends Contract> = { [K in keyof C['procedures']]: Handler<C['procedures'][K]> };

export interface Implementation {
  readonly contract: Contract;
  readonly handlers: Readonly<Record<string, AnyHandler>>;
}

/** Binds handlers to a contract with full input/output typing. */
export function implement<C extends Contract>(contract: C, handlers: Handlers<C>): Implementation {
  return { contract, handlers: handlers as unknown as Record<string, AnyHandler> };
}

interface Route {
  namespace: string;
  procedure: Procedure;
  handler: AnyHandler;
}

export interface RouterHooks {
  onMutation?(namespace: string, channel: string): void;
  onError?(channel: string, error: unknown): void;
}

export class Router {
  private readonly routes = new Map<string, Route>();

  constructor(private readonly hooks: RouterHooks = {}) {}

  register(impl: Implementation): void {
    const { contract, handlers } = impl;
    for (const method of Object.keys(handlers)) {
      if (!(method in contract.procedures)) throw new Error(`handler "${contract.namespace}.${method}" has no procedure in the contract`);
    }
    for (const [method, procedure] of Object.entries(contract.procedures)) {
      const channel = `${contract.namespace}.${method}`;
      if (!CHANNEL_PATTERN.test(channel)) throw new Error(`invalid channel name: ${channel}`);
      if (this.routes.has(channel)) throw new Error(`duplicate channel: ${channel}`);
      const handler = handlers[method];
      if (typeof handler !== 'function') throw new Error(`missing handler for ${channel}`);
      this.routes.set(channel, { namespace: contract.namespace, procedure, handler });
    }
  }

  has(channel: string): boolean {
    return this.routes.has(channel);
  }

  channels(): string[] {
    return [...this.routes.keys()].sort();
  }

  async dispatch(channel: unknown, input: unknown): Promise<Envelope<unknown>> {
    if (typeof channel !== 'string' || !CHANNEL_PATTERN.test(channel)) {
      return { ok: false, error: { code: 'UNKNOWN_CHANNEL', message: 'invalid channel' } };
    }
    const route = this.routes.get(channel);
    if (!route) return { ok: false, error: { code: 'UNKNOWN_CHANNEL', message: `unknown channel ${channel}` } };

    const parsed = route.procedure.input.safeParse(input);
    if (!parsed.success) {
      return { ok: false, error: { code: 'VALIDATION', message: 'invalid input', issues: zodIssues(parsed.error) } };
    }
    try {
      const data = await profiler.time('ipc', channel, () => route.handler(parsed.data, { channel }));
      if (route.procedure.kind === 'mutation') this.hooks.onMutation?.(route.namespace, channel);
      return { ok: true, data };
    } catch (error) {
      if (error instanceof DeskError) return { ok: false, error: error.toShape() };
      this.hooks.onError?.(channel, error);
      return { ok: false, error: { code: 'INTERNAL', message: 'internal error' } };
    }
  }
}
