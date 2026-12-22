import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { REFRESH_PICK_SQL } from './service';

let app: TestApp;
afterEach(() => app?.close());

// the choice as it was before 22.12: one OR over the whole table
const AS_ONE_OR = `SELECT mint FROM pulse_tokens WHERE rugged = 0 AND (tracked = 1 OR (first_seen_at >= ? AND COALESCE(vol_h24, 0) >= 1000) OR (stage = 'migrated' AND COALESCE(vol_h24, 0) >= 20000)
   OR id IN (SELECT token_id FROM pulse_shadow WHERE status = 'open'))
 ORDER BY (id IN (SELECT token_id FROM pulse_shadow WHERE status = 'open')) DESC, tracked DESC, updated_at ASC LIMIT ?`;

describe('the price refresh picks its coins from indexes (22.12)', () => {
  it('the same coins in the same order as the one OR did, (the speed was measured on a copy of the real base: 750 → 85 ms)', () => {
    app = createTestApp({ now: '2026-12-22T12:00:00Z', modules: ['pulse'] });
    const db = app.ctx.db;
    const put = db.prepare('INSERT INTO pulse_tokens (mint, symbol, stage, first_seen_at, updated_at, rugged, tracked, vol_h24) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
    const coin = (mint: string, stage: string, seen: string, updated: string, rugged: number, tracked: number, vol: number | null) =>
      Number(put.run(mint, mint, stage, seen, updated, rugged, tracked, vol).lastInsertRowid);
    coin('Followed', 'new', '2026-12-01T00:00:00Z', '2026-12-22T11:00:00Z', 0, 1, null);
    coin('FreshLoud', 'new', '2026-12-22T08:00:00Z', '2026-12-22T09:00:00Z', 0, 0, 5000);
    coin('FreshQuiet', 'new', '2026-12-22T08:00:00Z', '2026-12-22T08:30:00Z', 0, 0, 10);
    coin('OldMigrated', 'migrated', '2026-12-01T00:00:00Z', '2026-12-20T00:00:00Z', 0, 0, 50_000);
    coin('OldSmall', 'migrated', '2026-12-01T00:00:00Z', '2026-12-19T00:00:00Z', 0, 0, 900);
    coin('Rugged', 'new', '2026-12-22T08:00:00Z', '2026-12-22T07:00:00Z', 1, 1, 9000);
    const traded = coin('Traded', 'new', '2026-12-01T00:00:00Z', '2026-12-22T11:30:00Z', 0, 0, 0);
    db.prepare("INSERT INTO pulse_shadow (strategy, token_id, opened_at, entry_price, tp, sl, hold_until) VALUES ('s', ?, '2026-12-22T10:00:00Z', 1, 2, 0.5, '2026-12-23T00:00:00Z')").run(traded);
    const since = '2026-12-21T12:00:00Z';
    const picked = (db.prepare(REFRESH_PICK_SQL).all(since, 100) as { mint: string }[]).map((r) => r.mint);
    expect(picked).toEqual(['Traded', 'Followed', 'OldMigrated', 'FreshLoud']);
    expect(db.prepare(REFRESH_PICK_SQL).all(since, 100)).toEqual(db.prepare(AS_ONE_OR).all(since, 100));
    expect(db.prepare(REFRESH_PICK_SQL).all(since, 2)).toEqual(db.prepare(AS_ONE_OR).all(since, 2));
  });
});
