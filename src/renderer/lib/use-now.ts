import { useEffect, useState } from 'react';

/**
 * The current time in milliseconds, refreshed every `everyMs` (`null` pauses it, e.g. while a panel
 * is hidden; it catches up at once when resumed). Render code reads time from here instead of
 * calling `Date.now()`, so a render stays pure and "how long ago" labels keep moving on their own.
 */
export function useNow(everyMs: number | null = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (everyMs === null) return;
    const tick = () => setNow(Date.now());
    const first = window.setTimeout(tick, 0);
    const id = window.setInterval(tick, everyMs);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(id);
    };
  }, [everyMs]);
  return now;
}

/**
 * True while the moment `at` (a `Date.now()` stamp) is less than `ms` old. Flips to false by one
 * timer at the right moment instead of polling, so a "fresh signal" dot costs one render.
 */
export function useRecent(at: number | null | undefined, ms: number): boolean {
  const [staleAt, setStaleAt] = useState<number | null>(() => (at != null && Date.now() - at >= ms ? at : null));
  useEffect(() => {
    if (at == null) return;
    const t = window.setTimeout(() => setStaleAt(at), Math.max(0, at + ms - Date.now()));
    return () => window.clearTimeout(t);
  }, [at, ms]);
  return at != null && staleAt !== at;
}
