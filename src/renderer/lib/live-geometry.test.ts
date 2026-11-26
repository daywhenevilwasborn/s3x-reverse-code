import { describe, expect, it } from 'vitest';
import { plateLayout, type PartMeta } from './live-geometry';

// the thin button as cut from the sheet: 842 × 155, body 675 × 122
const thin: PartMeta = { W: 842, H: 155, glass: [146, 41, 692, 120], body: [83, 17, 758, 139] };

describe('a live part on its element', () => {
  it('puts the rim on the box and lets the thorns reach out past it', () => {
    const l = plateLayout(thin, 300, 30, 'body');
    const k = 30 / 122;
    expect(l.k).toBeCloseTo(k);
    expect(l.kx).toBeCloseTo(k);
    // the body maps exactly onto the 300 px box: its left edge at 0, its right edge at 300
    expect(l.left + 83 * l.kx).toBeCloseTo(0);
    expect(l.left + (758 + l.stretch) * l.kx).toBeCloseTo(300);
    expect(l.left).toBeLessThan(0);
    expect(l.top + 17 * l.k).toBeCloseTo(0);
    expect(l.top + 139 * l.k).toBeCloseTo(30);
    expect(l.stretch).toBeGreaterThan(0);
  });

  it('takes the plain middle out for a short button, keeping the caps whole', () => {
    const l = plateLayout(thin, 120, 30, 'body');
    expect(l.stretch).toBeLessThan(0);
    expect(l.kx).toBeCloseTo(l.k);
    expect(l.left + (758 + l.stretch) * l.kx).toBeCloseTo(120);
  });

  it('squeezes a button too short to keep both caps at their size', () => {
    const l = plateLayout(thin, 40, 30, 'body');
    const bodyLeft = 675 - 2.4 * 122;
    expect(l.stretch).toBeCloseTo(-bodyLeft);
    expect(l.kx).toBeLessThan(l.k);
    expect(l.left + (758 + l.stretch) * l.kx).toBeCloseTo(40);
  });

  it('draws a whole part over its element as it is', () => {
    const toggle: PartMeta = { W: 410, H: 180, glass: [76, 43, 329, 130], body: [43, 25, 366, 154] };
    expect(plateLayout(toggle, 50, 22, 'whole')).toEqual({ k: 22 / 180, kx: 50 / 410, stretch: 0, left: 0, top: 0, width: 50, height: 22 });
  });
});
