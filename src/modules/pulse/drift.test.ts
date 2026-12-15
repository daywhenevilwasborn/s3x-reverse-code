import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { DRIFT, driftGate, psi } from './drift';

let app: TestApp | null = null;
afterEach(() => {
  app?.close();
  app = null;
});

const spread = (n: number, f: (i: number) => number) => Array.from({ length: n }, (_, i) => f(i));

describe('the drift guard', () => {
  it('measures the same market as near zero and a shifted one over the stop line', () => {
    const ref = spread(1000, (i) => i % 100);
    expect(psi(ref, spread(300, (i) => (i * 7) % 100))).toBeLessThan(DRIFT.watch);
    expect(psi(ref, spread(300, (i) => 80 + (i % 20)))).toBeGreaterThan(DRIFT.stop);
  });

  it('holds new entries while the market drifts, opens again when it comes back, and is off with its switch', () => {
    app = createTestApp({ now: '2026-12-15T12:00:00Z' });
    const db = app.ctx.db;
    const tok = Number(db.prepare("INSERT INTO pulse_tokens (mint, symbol, first_seen_at, updated_at) VALUES ('MintMadeUp', 'MU', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')").run().lastInsertRowid);
    const check = db.prepare("INSERT INTO pulse_checks (token_id, at, score, checklist, rugged) VALUES (?, ?, ?, '[]', 0)");
    for (let i = 0; i < 400; i++) check.run(tok, new Date(Date.parse('2026-12-02T00:00:00Z') + i * 2_400_000).toISOString(), i % 100);
    // the last day: only high scores
    for (let i = 0; i < 80; i++) check.run(tok, new Date(Date.parse('2026-12-14T13:00:00Z') + i * 600_000).toISOString(), 85 + (i % 15));
    const g = driftGate(app.ctx);
    expect(g.hold).toBe(true);
    expect(g.drift?.psi).toBeGreaterThan(DRIFT.stop);
    expect(db.prepare("SELECT COUNT(*) AS n FROM activity WHERE kind = 'pulse.drift.hold'").get()).toEqual({ n: 1 });
    // two days later the high scores are in the reference, the last day is mixed again
    app.clock.advanceDays(2);
    for (let i = 0; i < 80; i++) check.run(tok, new Date(app.clock.now().getTime() - i * 900_000).toISOString(), (i * 13) % 100);
    expect(driftGate(app.ctx).hold).toBe(false);
    app.ctx.settings.update('reverse', { mechanics: { ...app.ctx.settings.get().reverse.mechanics, driftGuard: false } });
    expect(driftGate(app.ctx)).toEqual({ hold: false, drift: null });
  });
});
