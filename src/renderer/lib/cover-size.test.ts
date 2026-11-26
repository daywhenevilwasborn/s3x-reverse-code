import { describe, expect, it } from 'vitest';
import { coverSize } from './cover-size';

type Canvas = { style: { width: string; height: string } };

/** a scrolling box measured the way the browser does it: the canvas inside counts towards its scroll size */
function box(view: { w: number; h: number }, content: { w: number; h: number }, canvas: Canvas) {
  const px = (v: string) => Number.parseFloat(v) || 0;
  return {
    get clientWidth() {
      return view.w;
    },
    get scrollWidth() {
      return Math.max(view.w, content.w, px(canvas.style.width));
    },
    get scrollHeight() {
      return Math.max(view.h, content.h, px(canvas.style.height));
    },
  };
}

describe('the menu plate canvas', () => {
  it('is as wide as the menu shows, not as wide as a fresh canvas (300 px)', () => {
    const canvas: Canvas = { style: { width: '300px', height: '150px' } };
    expect(coverSize(box({ w: 211, h: 894 }, { w: 211, h: 1166 }, canvas), canvas)).toEqual({ w: 211, h: 1166 });
  });

  it('follows the content down instead of keeping its own old height', () => {
    const canvas: Canvas = { style: { width: '211px', height: '1400px' } };
    expect(coverSize(box({ w: 211, h: 894 }, { w: 211, h: 1166 }, canvas), canvas)).toEqual({ w: 211, h: 1166 });
  });

  it('fills a menu that is taller than its sections', () => {
    const canvas: Canvas = { style: { width: '0px', height: '0px' } };
    expect(coverSize(box({ w: 211, h: 1000 }, { w: 211, h: 600 }, canvas), canvas)).toEqual({ w: 211, h: 1000 });
  });
});
