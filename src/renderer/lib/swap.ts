import { useLayoutEffect, useRef, type RefObject } from 'react';
import { transitionDirection } from './transition';

/**
 * Content that changes with a tab or a section comes in from the side it lies on, as whole screens do (stage--forward /
 * back in layout.css): after each commit the children of `ref` that were not there before are animated in, if `k`
 * changed since the last commit. No wrapper is needed, so no screen's layout changes; nothing moves on the first render
 * or when children come and go for another reason (data arriving).
 *
 * The slide is added to an element's own transform (composite 'add'), so a pane centred with a transform keeps it.
 */
export function useSwapIn(ref: RefObject<HTMLElement | null>, k: string, order: readonly string[], axis: 'x' | 'y' = 'x'): void {
  const last = useRef<{ k: string; kids: Set<Element> } | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const kids = new Set(Array.from(el.children));
    const prev = last.current;
    last.current = { k, kids };
    if (!prev || prev.k === k) return;
    swapIn(
      [...kids].filter((kid) => !prev.kids.has(kid)),
      transitionDirection(order, prev.k, k),
      axis,
    );
  });
}

/** Animate elements in from one side (or just fade them in for 'none' and with reduced motion). */
export function swapIn(els: readonly Element[], dir: 'forward' | 'back' | 'none', axis: 'x' | 'y' = 'x'): void {
  const root = document.documentElement;
  const reduced = root.dataset['motion'] === 'reduced' || matchMedia('(prefers-reduced-motion: reduce)').matches;
  const duration = parseFloat(getComputedStyle(root).getPropertyValue('--dur-page')) || 380;
  const easing = 'cubic-bezier(0.16, 0.8, 0.32, 1)';
  const d = reduced ? 0 : dir === 'forward' ? 22 : dir === 'back' ? -22 : 0;
  for (const el of els) {
    if (!(el instanceof HTMLElement) || typeof el.animate !== 'function') continue;
    el.animate([{ opacity: 0 }, { opacity: 1 }], { duration, easing });
    if (d) {
      const shift = axis === 'x' ? `translateX(${d}px)` : `translateY(${d}px)`;
      el.animate([{ transform: shift }, { transform: axis === 'x' ? 'translateX(0)' : 'translateY(0)' }], { duration, easing, composite: 'add' });
    }
  }
}
