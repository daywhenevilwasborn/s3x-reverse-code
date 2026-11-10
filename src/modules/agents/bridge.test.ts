import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BridgeClient, readUsage } from './bridge';

describe('session bridge (REVERSE side)', () => {
  it('reads limits and context of both accounts, and treats a reset window as empty', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'usage-'));
    const now = Date.UTC(2026, 10, 10, 20, 0, 0);
    const future = Math.floor(now / 1000) + 3600;
    const past = Math.floor(now / 1000) - 60;
    writeFileSync(
      join(dir, 'llivel.json'),
      JSON.stringify({ account: 'llivel', at: 'x', five_hour: { used_percentage: 22.4, resets_at: future }, seven_day: { used_percentage: 6, resets_at: future }, context: { used_percentage: 41.6 }, model: 'Opus' }),
    );
    writeFileSync(join(dir, 'eye.json'), JSON.stringify({ account: 'eye', five_hour: { used_percentage: 90, resets_at: past }, seven_day: null }));
    writeFileSync(join(dir, 'broken.json'), '{half');
    const u = await readUsage(dir, now);
    const l = u.find((x) => x.account === 'llivel')!;
    expect(l.fiveHour?.pct).toBe(22);
    expect(l.context).toBe(42);
    expect(l.model).toBe('Opus');
    const e = u.find((x) => x.account === 'eye')!;
    expect(e.fiveHour?.pct).toBe(0);
    expect(e.week).toBeNull();
    expect(e.context).toBeNull();
    expect(u).toHaveLength(2);
  });

  it('gives nothing for a missing usage folder', async () => {
    expect(await readUsage(join(tmpdir(), 'no-such-usage-dir-xyz'))).toEqual([]);
  });

  it('reports a bridge that is not installed without trying to start it', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'bridge-'));
    const c = new BridgeClient(dir, join(dir, 'usage'), 'definitely-not-node');
    expect(c.installed).toBe(false);
    const info = await c.info();
    expect(info).toMatchObject({ installed: false, running: false, port: null, token: null, sessions: [] });
    await expect(c.start('llivel', 'continue')).rejects.toThrow('мост не установлен');
  });
});
