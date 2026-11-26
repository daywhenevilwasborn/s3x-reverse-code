import { describe, expect, it } from 'vitest';
import { CARD, CARD_LOOKS, MAX_TOASTS, cardBox, pushToast, stackToasts, toastLayout, toastSpec } from './toast';

describe('toast card', () => {
  it('derives tone and label from the kind and drops the log prefix', () => {
    expect(toastSpec({ title: '> сигнал получен', body: ' Новый пользователь ', kind: 'signals' })).toEqual({ tone: 'new', look: 'gold', alarm: false, waiting: false, label: 'signal', title: 'сигнал получен', meta: 'Новый пользователь' });
    expect(toastSpec({ title: 'x', body: '', kind: 'followUps' }).tone).toBe('info');
    expect(toastSpec({ title: 'x', body: '', kind: 'tasks' }).tone).toBe('neutral');
    expect(toastSpec({ title: 'x', body: '', tone: 'ok' }).tone).toBe('ok');
    expect(toastSpec({ title: '>', body: '' }).title).toBe('—');
  });

  it('gives every kind its own chrome family: the ornament says who speaks, red glass only for alarms', () => {
    expect(toastSpec({ title: 'x', body: '', kind: 'agents', tone: 'info' })).toMatchObject({ look: 'blue', waiting: true, alarm: false });
    expect(toastSpec({ title: 'x', body: '', kind: 'agents', tone: 'ok' })).toMatchObject({ look: 'blue', waiting: false });
    for (const kind of ['followUps', 'deadlines', 'tasks'] as const) expect(toastSpec({ title: 'x', body: '', kind }).look).toBe('flame');
    expect(toastSpec({ title: 'Не работает', body: '', kind: 'system', tone: 'new' })).toMatchObject({ look: 'swirl', alarm: true });
    expect(toastSpec({ title: 'Снова работает', body: '', kind: 'system', tone: 'ok' }).alarm).toBe(false);
    // a fresh order is news (red dot), not an alarm
    expect(toastSpec({ title: 'x', body: '', kind: 'signals' })).toMatchObject({ look: 'gold', alarm: false });
  });
});

describe('chrome cards', () => {
  it('keep one capsule size in every family, ornaments around it', () => {
    for (const look of CARD_LOOKS) {
      const b = cardBox(look);
      expect(b.width - b.capL - b.capR).toBeCloseTo(CARD.capsuleW, 0);
      expect(b.height).toBeGreaterThan(CARD.bodyH);
      expect(b.width).toBeLessThan(640);
    }
  });
  it('stack with their capsules in one column, oldest at the bottom, inside the work area', () => {
    const area = { x: 0, y: 0, width: 1920, height: 1040 };
    const boxes = (['gold', 'swirl', 'blue'] as const).map((l) => cardBox(l));
    const p = stackToasts(area, boxes);
    const capsuleRight = p.map((q, i) => q.x + boxes[i]!.width - boxes[i]!.capR);
    expect(Math.max(...capsuleRight) - Math.min(...capsuleRight)).toBeLessThanOrEqual(1);
    expect(p[1]!.y).toBeLessThan(p[0]!.y);
    for (const [i, q] of p.entries()) {
      expect(q.x + boxes[i]!.width).toBeLessThanOrEqual(1920);
      expect(q.y + boxes[i]!.height).toBeLessThanOrEqual(1040);
    }
    // a lone card of any family stands at the edge (its ornament, not the widest family's, sets the gap)
    for (const look of CARD_LOOKS) {
      const box = cardBox(look);
      const [q] = stackToasts(area, [box]);
      expect(q!.x + box.width).toBe(1920 - 12);
    }
    // plain cards (the classic skin) keep to the right edge as before
    expect(stackToasts(area, [{ width: 340, height: 92 }])[0]).toEqual({ x: 1920 - 340 - 12, y: 1040 - 92 - 12 });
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
