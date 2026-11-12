import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BridgeClient, readUsage, turnFromLines } from './bridge';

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

describe('turnFromLines (voice turns read from a transcript)', () => {
  const at = (s: number) => new Date(Date.UTC(2026, 10, 12, 10, 0, s)).toISOString();
  const line = (o: object) => JSON.stringify(o);
  const user = (text: string, s: number) => line({ type: 'user', timestamp: at(s), message: { role: 'user', content: text } });
  const tool = (s: number) => line({ type: 'assistant', timestamp: at(s), message: { id: `m${s}`, stop_reason: 'tool_use', content: [{ type: 'tool_use' }] } });
  const said = (id: string, text: string, stop: string, s: number) => line({ type: 'assistant', timestamp: at(s), message: { id, stop_reason: stop, content: [{ type: 'text', text }] } });
  const since = Date.parse(at(10));

  it('is missing until the prompt shows up, working while tools run, done with the last words', () => {
    expect(turnFromLines([user('старое', 1)], 'Глаз, что с почтой?', since).state).toBe('missing');
    const working = [user('Глаз,  что с почтой?', 11), said('a', 'Смотрю.', 'tool_use', 12), tool(13), tool(14)];
    expect(turnFromLines(working, 'Глаз, что с почтой?', since)).toEqual({ state: 'working', steps: 2, text: '', said: ['Смотрю.'] });
    const done = [...working, said('z', 'Почта в порядке.', 'end_turn', 15), said('z', 'Писем 3.', 'end_turn', 15)];
    expect(turnFromLines(done, 'Глаз, что с почтой?', since)).toEqual({ state: 'done', steps: 2, text: 'Почта в порядке.\n\nПисем 3.', said: ['Смотрю.', 'Почта в порядке.', 'Писем 3.'] });
  });

  it('ignores the same words asked before the voice turn, side agents and the next prompt', () => {
    const lines = [user('привет', 2), said('o', 'старый ответ', 'end_turn', 3), user('привет', 12), line({ type: 'assistant', isSidechain: true, timestamp: at(13), message: { id: 's', stop_reason: 'end_turn', content: [{ type: 'text', text: 'агент' }] } }), user('дальше', 14), said('n', 'не тот', 'end_turn', 15)];
    expect(turnFromLines(lines, 'привет', since)).toEqual({ state: 'working', steps: 0, text: '', said: [] });
  });
});
