import { useState, type KeyboardEvent } from 'react';

/** Next cursor position for a key press in a list of `count` rows, or null when the key is not handled. */
export function moveCursor(current: number, count: number, key: string): number | null {
  if (count <= 0) return null;
  switch (key) {
    case 'ArrowDown':
    case 'j':
      return Math.min(count - 1, current + 1);
    case 'ArrowUp':
    case 'k':
      return Math.max(0, current - 1);
    case 'Home':
      return 0;
    case 'End':
      return count - 1;
    case 'PageDown':
      return Math.min(count - 1, current + 10);
    case 'PageUp':
      return Math.max(0, current - 10);
    default:
      return null;
  }
}

/**
 * Keyboard navigation for a dense table: ↑/↓ (or j/k) move the cursor, Home/End/PageUp/PageDown
 * jump, Enter opens, Space selects. Put `onKeyDown` and `tabIndex={0}` on the scroll container.
 */
export function useRowCursor(count: number, handlers: { onOpen?: (index: number) => void; onToggle?: (index: number) => void } = {}) {
  const [cursor, setCursor] = useState(0);
  // A shorter list pulls the cursor back onto its last row, during this render rather than after it.
  const last = Math.max(0, count - 1);
  if (cursor > last) setCursor(last);
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    const target = e.target as HTMLElement;
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName) && target.getAttribute('type') !== 'checkbox') return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const next = moveCursor(cursor, count, e.key);
    if (next !== null) {
      e.preventDefault();
      setCursor(next);
      document.querySelector<HTMLElement>(`[data-row="${next}"]`)?.scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter' && count > 0) {
      e.preventDefault();
      handlers.onOpen?.(cursor);
    } else if (e.key === ' ' && count > 0 && handlers.onToggle) {
      e.preventDefault();
      handlers.onToggle(cursor);
    }
  };
  return { cursor, setCursor, onKeyDown };
}
