import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { stressGate, stressRead, stressStep } from './stress';

let app: TestApp | null = null;
afterEach(() => {
  app?.close();
  app = null;
});

describe('the market\'s alarm in steps', () => {
  it('steps by SOL, the whole market and fear; nothing known is calm', () => {
    expect(stressStep({ solChg: null, capChg: null, fear: null })).toBe('calm');
    expect(stressStep({ solChg: -3, capChg: -1, fear: 45 })).toBe('calm');
    expect(stressStep({ solChg: -9, capChg: null, fear: null })).toBe('tense');
    expect(stressStep({ solChg: null, capChg: null, fear: 15 })).toBe('tense');
    expect(stressStep({ solChg: -16, capChg: -2, fear: 50 })).toBe('panic');
    expect(stressStep({ solChg: 2, capChg: -11, fear: 50 })).toBe('panic');
  });

  it('reads SOL\'s day from the macro rows and writes a change of step once; off is calm', () => {
    app = createTestApp({ now: '2026-12-15T12:00:00Z' });
    const row = app.ctx.db.prepare("INSERT INTO pulse_macro (at, fear_greed, fg_label, total_cap, cap_chg_24h, btc_dom, sol_usd) VALUES (?, ?, '', NULL, ?, NULL, ?)");
    row.run('2026-12-14T11:00:00Z', 40, -1, 200);
    row.run('2026-12-15T11:30:00Z', 30, -2, 182);
    expect(stressRead(app.ctx.db)).toEqual({ solChg: -9, capChg: -2, fear: 30 });
    expect(stressGate(app.ctx)).toEqual({ step: 'tense', size: 0.5 });
    expect(stressGate(app.ctx)).toEqual({ step: 'tense', size: 0.5 });
    expect(app.ctx.db.prepare("SELECT COUNT(*) AS n FROM activity WHERE kind = 'pulse.stress'").get()).toEqual({ n: 1 });
    app.ctx.settings.update('reverse', { mechanics: { ...app.ctx.settings.get().reverse.mechanics, stressSteps: false } });
    expect(stressGate(app.ctx)).toEqual({ step: 'calm', size: 1 });
  });
});
