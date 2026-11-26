import { describe, expect, it } from 'vitest';
import { glassInsets } from './live-glass';

describe('the glass window of a picture frame', () => {
  it('maps the measured window through the border-image slices, widths and outsets', () => {
    // pick/list.png: slices 85, widths 30.6px, outsets 11.2 10.8 12.6 10.8 (chrome.css)
    const g = glassInsets('85 85 85 85 fill', '30.6px 30.6px 30.6px 30.6px', '11.2px 10.8px 12.6px 10.8px', { w: 401, h: 458, glass: [55, 60, 346, 406], r: 27.1 });
    const k = 30.6 / 85;
    expect(g!.insets[0]).toBeCloseTo(55 * k - 10.8, 5);
    expect(g!.insets[1]).toBeCloseTo(60 * k - 11.2, 5);
    expect(g!.insets[2]).toBeCloseTo((401 - 346) * k - 10.8, 5);
    expect(g!.insets[3]).toBeCloseTo((458 - 406) * k - 12.6, 5);
    expect(g!.radius).toBeCloseTo(27.1 * k, 5);
  });
  it('reads the short forms and gives up when there is no frame', () => {
    const g = glassInsets('85 fill', '30.6px', '0px', { w: 401, h: 458, glass: [55, 60, 346, 406], r: 27.1 });
    expect(g!.insets[0]).toBeCloseTo(55 * (30.6 / 85), 5);
    expect(glassInsets('100%', 'auto', '0', { w: 1, h: 1, glass: [0, 0, 1, 1], r: 0 })).toBeNull();
    expect(glassInsets('', '', '', { w: 1, h: 1, glass: [0, 0, 1, 1], r: 0 })).toBeNull();
  });
});
