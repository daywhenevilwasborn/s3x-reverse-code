/*
 * While anything scrolls, the decoration holds still (26.11, Lelouch: sections froze while scrolling; «пускай reverse
 * больше потребляет, но не фризит»). The page gets data-scrolling during a scroll and a moment after: CSS pauses the
 * endless animations (the frame's travelling glints cost a quarter of the frames on the long lists), the cosmos and the
 * lit glass skip their frames. The scroll itself then has the GPU and the main thread to itself.
 */
// how long after the last wheel step or scroll the decoration waits: long enough to cover the gap between the
// steps of a wheel turned on, short enough that the live pictures come back at once (26.11: 320 felt slow)
const QUIET_MS = 140;
let last = 0;
let timer = 0;

export function isScrolling(): boolean {
  return performance.now() - last < QUIET_MS;
}

export function startScrollingFlag(): () => void {
  const root = document.documentElement;
  const on = () => {
    last = performance.now();
    if (!('scrolling' in root.dataset)) root.dataset.scrolling = '';
    clearTimeout(timer);
    timer = window.setTimeout(() => delete root.dataset.scrolling, QUIET_MS);
  };
  window.addEventListener('scroll', on, { capture: true, passive: true });
  window.addEventListener('wheel', on, { capture: true, passive: true });
  return () => {
    window.removeEventListener('scroll', on, { capture: true });
    window.removeEventListener('wheel', on, { capture: true });
    clearTimeout(timer);
    delete root.dataset.scrolling;
  };
}
