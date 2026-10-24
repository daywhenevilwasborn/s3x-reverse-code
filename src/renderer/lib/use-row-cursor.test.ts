import { describe, expect, it } from 'vitest';
import { moveCursor } from './use-row-cursor';

describe('row cursor', () => {
  it('moves one row, clamps at both ends and jumps by pages', () => {
    expect(moveCursor(0, 5, 'ArrowDown')).toBe(1);
    expect(moveCursor(4, 5, 'ArrowDown')).toBe(4);
    expect(moveCursor(0, 5, 'ArrowUp')).toBe(0);
    expect(moveCursor(2, 50, 'PageDown')).toBe(12);
    expect(moveCursor(2, 50, 'End')).toBe(49);
    expect(moveCursor(7, 50, 'Home')).toBe(0);
    expect(moveCursor(3, 10, 'j')).toBe(4);
  });
  it('ignores other keys and empty lists', () => {
    expect(moveCursor(0, 5, 'x')).toBeNull();
    expect(moveCursor(0, 0, 'ArrowDown')).toBeNull();
  });
});
