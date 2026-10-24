import { describe, expect, it } from 'vitest';
import { MAX_TOASTS, pushToast, toastLayout, toastSpec } from './toast';

describe('toast card', () => {
  it('derives tone and label from the kind and drops the log prefix', () => {
    expect(toastSpec({ title: '> сигнал получен', body: ' Новый пользователь ', kind: 'signals' })).toEqual({ tone: 'new', label: 'signal', title: 'сигнал получен', meta: 'Новый пользователь' });
    expect(toastSpec({ title: 'x', body: '', kind: 'followUps' }).tone).toBe('info');
    expect(toastSpec({ title: 'x', body: '', kind: 'tasks' }).tone).toBe('neutral');
    expect(toastSpec({ title: 'x', body: '', tone: 'ok' }).tone).toBe('ok');
    expect(toastSpec({ title: '>', body: '' }).title).toBe('—');
  });
});

describe('toast stack', () => {
  const area = { x: 0, y: 0, width: 1920, height: 1040 };
  it('stacks upwards from the bottom-right corner, never more than three', () => {
    const p = toastLayout(area, 5);
    expect(p).toHaveLength(MAX_TOASTS);
    expect(p[0]).toEqual({ x: 1920 - 340 - 12, y: 1040 - 92 - 12 });
    expect(p[1]!.y).toBeLessThan(p[0]!.y);
    expect(p[1]!.x).toBe(p[0]!.x);
  });
  it('respects a work area that does not start at the origin (taskbar on the left, second screen)', () => {
    expect(toastLayout({ x: 1920, y: 40, width: 1280, height: 700 }, 1)[0]).toEqual({ x: 1920 + 1280 - 340 - 12, y: 40 + 700 - 92 - 12 });
  });
  it('drops the oldest beyond the limit', () => {
    let stack: number[] = [];
    const dropped: number[] = [];
    for (const id of [1, 2, 3, 4]) {
      const r = pushToast(stack, id);
      stack = r.stack;
      dropped.push(...r.dropped);
    }
    expect(stack).toEqual([2, 3, 4]);
    expect(dropped).toEqual([1]);
  });
});
