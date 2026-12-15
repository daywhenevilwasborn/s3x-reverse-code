import { useLayoutEffect, useRef } from 'react';

/**
 * A ref that always holds the latest `value`, for animation loops, timers and listeners that live
 * longer than one render. It is written after commit (layout effect), never during render, so a
 * render that React throws away cannot leak into it.
 */
export function useLatest<T>(value: T): { readonly current: T } {
  const ref = useRef(value);
  useLayoutEffect(() => {
    ref.current = value;
  });
  return ref;
}
