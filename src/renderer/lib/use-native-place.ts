import { useEffect, type RefObject } from 'react';
import { useLatest } from './use-latest';

export interface Place {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Whether nothing of the app lies over the place: a menu, a dialog or another panel there would be hidden by the page. */
function clear(el: HTMLElement, r: DOMRect): boolean {
  const inset = 6;
  return [
    [r.left + r.width / 2, r.top + r.height / 2],
    [r.left + inset, r.top + inset],
    [r.right - inset, r.top + inset],
    [r.left + inset, r.bottom - inset],
    [r.right - inset, r.bottom - inset],
  ].every(([x, y]) => el.contains(document.elementFromPoint(x!, y!)));
}

/**
 * Keeps a native page (a view the main process lays over the window) exactly on its place in the layout, which may move
 * at any time. `null` = the page is hidden. With `aside` it steps aside while something of the app lies over it.
 */
export function useNativePlace(host: RefObject<HTMLElement | null>, show: boolean, tell: (place: Place | null) => void, aside = false): void {
  const say = useLatest(tell);
  useEffect(() => {
    if (!show) {
      say.current(null);
      return;
    }
    let raf = 0;
    let last = '';
    const loop = () => {
      const el = host.current;
      const r = el?.getBoundingClientRect();
      if (el && r) {
        const seen = !aside || clear(el, r);
        const key = seen ? `${r.left},${r.top},${r.width},${r.height}` : 'aside';
        if (key !== last) {
          last = key;
          say.current(seen ? { x: r.left, y: r.top, w: r.width, h: r.height } : null);
        }
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [host, show, say, aside]);
}
