import { useState } from 'react';

/**
 * True during the render where `value` changed (compared with `Object.is`); with `onMount` the
 * first render counts as a change too. Lets a component adjust its own state while rendering, the
 * way React recommends for "reset this when that prop changes", instead of an effect that paints
 * a stale frame first:
 *
 *   if (useChanged(value) && !dirty) setDraft(value);
 */
export function useChanged<T>(value: T, onMount = false): boolean {
  const [seen, setSeen] = useState<{ value: T } | null>(onMount ? null : { value });
  if (seen !== null && Object.is(seen.value, value)) return false;
  setSeen({ value });
  return true;
}

/**
 * True on the render where a navigation lands on this screen: the first render, and every later
 * `go()` (each one carries a fresh `nonce`, even with the same params). Screens open the asked-for
 * tab or record right there, while rendering, so the first frame already shows it.
 */
export function useArrival(params: { nonce?: number }): boolean {
  return useChanged(params.nonce, true);
}
