import { describe, expect, it } from 'vitest';
import { BOOT_STAGES, bootLines } from './BootLog';

describe('the boot log of the title screen (01.12, after the S3X site loader)', () => {
  it('comes in order with the bar and ends when the bar is full', () => {
    const at = BOOT_STAGES.map((s) => s.at);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(at[0]).toBe(0);
    expect(at.at(-1)).toBe(1);
  });

  it('picks one wording per stage, the coherence a number from 66 to 99', () => {
    const lo = bootLines(() => 0);
    const hi = bootLines(() => 0.999);
    expect(lo).toHaveLength(BOOT_STAGES.length);
    expect(lo[0]!.text).toBe('signal detected');
    expect(hi.at(-1)!.text).toBe('reverse side: open');
    expect(lo[4]!.text).toBe('shell coherence: 66%');
    expect(hi[4]!.text).toBe('shell coherence: 99%');
  });

  it('speaks the system, never the lore, and fits the column', () => {
    for (const s of BOOT_STAGES)
      for (const l of s.lines) {
        expect(l).not.toMatch(/сигил|sigil|layer00/i);
        expect(l.length).toBeLessThan(26);
      }
  });
});
