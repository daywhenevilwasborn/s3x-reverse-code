import type { AppContext } from './context';

/** Memoises one service instance per app context (tests create many contexts). */
export function perContext<T>(factory: (ctx: AppContext) => T): (ctx: AppContext) => T {
  const cache = new WeakMap<AppContext, T>();
  return (ctx) => {
    let value = cache.get(ctx);
    if (value === undefined) {
      value = factory(ctx);
      cache.set(ctx, value);
    }
    return value;
  };
}
