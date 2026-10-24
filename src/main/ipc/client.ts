import { DeskError, type Contract, type InputOf, type OutputOf } from '@shared/ipc';
import type { Router } from './router';

type Args<P> = undefined extends InputOf<P> ? [input?: InputOf<P>] : [input: InputOf<P>];

export type RouterClient<C extends Contract> = {
  [K in keyof C['procedures']]: (...args: Args<C['procedures'][K]>) => Promise<OutputOf<C['procedures'][K]>>;
};

/** In-process typed client over the router (tests and the eval runner use it like the renderer would). */
export function routerClient<C extends Contract>(router: Router, contract: C): RouterClient<C> {
  const client: Record<string, (input?: unknown) => Promise<unknown>> = {};
  for (const method of Object.keys(contract.procedures)) {
    client[method] = async (input?: unknown) => {
      const result = await router.dispatch(`${contract.namespace}.${method}`, input);
      if (result.ok) return result.data;
      throw new DeskError(result.error.code, result.error.message, result.error.issues);
    };
  }
  return client as RouterClient<C>;
}
