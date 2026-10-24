import { DeskError, type Contract, type InputOf, type OutputOf } from '@shared/ipc';

type Args<P> = undefined extends InputOf<P> ? [input?: InputOf<P>] : [input: InputOf<P>];

export type Api<C extends Contract> = {
  [K in keyof C['procedures']]: (...args: Args<C['procedures'][K]>) => Promise<OutputOf<C['procedures'][K]>>;
};

export const bridgeAvailable = (): boolean => typeof window !== 'undefined' && typeof window.desk?.invoke === 'function';

/** Typed client for one contract; errors come back as DeskError. */
export function api<C extends Contract>(contract: C): Api<C> {
  const client: Record<string, (input?: unknown) => Promise<unknown>> = {};
  for (const method of Object.keys(contract.procedures)) {
    client[method] = async (input?: unknown) => {
      if (!bridgeAvailable()) throw new DeskError('UNAVAILABLE', 'desk bridge is not available');
      const result = await window.desk.invoke(`${contract.namespace}.${method}`, input);
      if (result.ok) return result.data;
      throw new DeskError(result.error.code, result.error.message, result.error.issues);
    };
  }
  return client as Api<C>;
}
