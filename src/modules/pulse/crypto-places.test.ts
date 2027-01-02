import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { seat } from './crypto';
import { CRYPTO } from './crypto-config';
import { cryptoDemoBoard } from './crypto-demo';

let app: TestApp;
afterEach(() => app?.close());

describe('the places of the crypto learners (02.01)', () => {
  it('near copies and the crowded side go back to wait; the admitted and the most experienced stay', () => {
    app = createTestApp({ now: '2027-01-02T12:00:00Z', modules: ['pulse'] });
    const db = app.ctx.db;
    const put = db.prepare("INSERT INTO pulse_crypto_lab (id, name, genome, status, fwd_n, score, shadow_at, created_at) VALUES (?, ?, ?, ?, ?, 1, 1, '2026-12-01')");
    const g = (side: string, a: number, tp: number) => JSON.stringify({ fam: 'trend', side, a, b: 50, btc: 0, vol: 0, session: -1, tp, sl: 5, trail: 0, hold: 24 });
    put.run('adm', 'adm', g('short', 8, 99), 'admitted', 40);
    for (let i = 0; i < 20; i++) put.run(`kin${i}`, 'x', g('short', 8, i), 'shadow', i);
    for (let i = 0; i < 40; i++) put.run(`s${i}`, 'x', g('short', 100 + i, 1), 'shadow', 50);
    put.run('long', 'x', g('long', 8, 1), 'shadow', 0);
    const places = seat(db, '2027-01-02T12:00:00Z');
    const left = (db.prepare("SELECT id FROM pulse_crypto_lab WHERE status IN ('shadow', 'admitted')").all() as { id: string }[]).map((r) => r.id);
    expect(left).toContain('adm');
    expect(left).toContain('long');
    expect(left.filter((id) => id !== 'long')).toHaveLength(CRYPTO.shadow.sideMax);
    expect(left).not.toContain('kin0');
    expect(places.fits(JSON.parse(g('short', 200, 1)))).toBe(false);
    expect(places.fits(JSON.parse(g('long', 20, 1)))).toBe(true);
    // what waits keeps its right to a place and starts its record anew
    expect(db.prepare("SELECT status, fwd_n, shadow_at FROM pulse_crypto_lab WHERE id = 'kin0'").get()).toEqual({ status: 'tried', fwd_n: 0, shadow_at: null });
  });

  it('the account shows what BTC did in the same time', () => {
    app = createTestApp({ now: '2027-01-02T12:00:00Z', modules: ['pulse'] });
    const db = app.ctx.db;
    const H = 3_600_000;
    const bar = db.prepare("INSERT INTO pulse_bars (pair, t, o, h, l, c, v) VALUES ('BTCUSDT', ?, 1, 1, 1, ?, 1)");
    bar.run(0, 100);
    bar.run(10 * H, 105);
    expect(cryptoDemoBoard(db).btcPct).toBeNull();
    db.prepare(
      "INSERT INTO pulse_crypto_paper (strategy, name, pair, side, hour_t, opened_at, entry, ref, qty, size_usd, stop0, target, trail, peak, hold_until, marked_at, last, funded_to, fee_usd) VALUES ('a', 'a', 'BTCUSDT', 'short', ?, ?, 1, 1, 1, 100, 2, NULL, 0, 1, 1, 1, 1, 1, 0)",
    ).run(H, H);
    expect(cryptoDemoBoard(db).btcPct).toBe(5);
    // nothing open any more: what BTC did after the last close is not the account's time
    bar.run(20 * H, 50);
    db.prepare("UPDATE pulse_crypto_paper SET status = 'closed', closed_at = ?, pnl_usd = 0, pnl_pct = 0").run(12 * H);
    expect(cryptoDemoBoard(db).btcPct).toBe(5);
  });
});
