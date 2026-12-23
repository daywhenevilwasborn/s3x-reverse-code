import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { dueChecks, REFRESH_PICK_SQL } from './service';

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

  it('the next coins to check come from two indexes, the same coins in the same order as the one ORDER (23.12: 110 → 0.1 ms)', () => {
    app = createTestApp({ now: '2026-12-23T12:00:00Z', modules: ['pulse'] });
    const db = app.ctx.db;
    const put = db.prepare('INSERT INTO pulse_tokens (mint, symbol, stage, created_at, first_seen_at, updated_at, rugged, tracked, vol_h1, vol_h24, checked_at, checklist) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
    const coin = (mint: string, born: string, rugged: number, tracked: number, v1: number | null, v24: number | null, checked: string | null, list: string | null) =>
      put.run(mint, mint, 'new', born, born, born, rugged, tracked, v1, v24, checked, list);
    const old = '2026-12-23T08:00:00Z';
    coin('NewLoud', old, 0, 0, 9000, 20000, null, null);
    coin('NewFollowedQuiet', old, 0, 1, 100, 600, null, null);
    coin('NewTooYoung', '2026-12-23T11:59:00Z', 0, 1, 99999, 99999, null, null);
    coin('NewDead', old, 0, 0, 50, 100, null, null);
    coin('NewRugged', old, 1, 1, 99999, 99999, null, null);
    coin('NewNoVol', old, 0, 0, null, 800, null, null);
    coin('StaleLive', old, 0, 0, 7000, 9000, '2026-12-23T01:00:00Z', '[]');
    coin('StaleQuiet', old, 0, 0, 1000, 9000, '2026-12-23T01:00:00Z', '[]');
    coin('UnreadRetry', old, 0, 1, 10, 700, '2026-12-23T11:00:00Z', null);
    coin('FreshChecked', old, 0, 1, 9000, 9000, '2026-12-23T11:50:00Z', '[]');
    const oneOrder = `SELECT id FROM pulse_tokens WHERE rugged = 0 AND COALESCE(created_at, first_seen_at) <= ?
       AND (checked_at IS NULL OR (checked_at < ? AND COALESCE(vol_h1, 0) >= 5000) OR (checklist IS NULL AND checked_at < ?))
       AND COALESCE(vol_h24, vol_h1, 0) >= 500
     ORDER BY (checked_at IS NULL) DESC, tracked DESC, COALESCE(vol_h1, 0) DESC LIMIT ?`;
    const args = ['2026-12-23T11:56:00Z', '2026-12-23T06:00:00Z', '2026-12-23T11:30:00Z'] as const;
    for (const limit of [1, 2, 3, 4, 5, 10]) expect(dueChecks(db, ...args, limit)).toEqual(db.prepare(oneOrder).all(...args, limit));
    const name = (id: number) => (db.prepare('SELECT mint FROM pulse_tokens WHERE id = ?').get(id) as { mint: string }).mint;
    expect(dueChecks(db, ...args, 10).map((r) => name(r.id))).toEqual(['NewFollowedQuiet', 'NewLoud', 'NewNoVol', 'UnreadRetry', 'StaleLive']);
  });
});
