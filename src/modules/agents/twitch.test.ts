import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { twitchStatus } from './twitch';

describe('twitch clip workers in their own column (2026-11-06)', () => {
  it('reads the pool, the edits and each worker last line from the folder; null without the folder', () => {
    expect(twitchStatus(join(tmpdir(), 'no-such-twitch-dir'))).toBeNull();
    const dir = mkdtempSync(join(tmpdir(), 'twitch-'));
    writeFileSync(
      join(dir, 'state.json'),
      JSON.stringify({
        chats: { '1': {} },
        scanned: { a: { date: '04.11' }, b: { skipped: 'старше 3 дней' } },
        kills: { 'a:1': { edit: null }, 'a:2': { edit: 'e1' }, 'a:3': { edit: null } },
        clips: { e1: { kind: 'edit', status: 'posted' }, c1: { status: 'new' } },
      }),
    );
    writeFileSync(join(dir, 'agent.log'), '06.11 02:10:00 Охотник: a — своих убийств 3\n06.11 02:40:00 Монтажёр: свободных фрагментов 2 (< 4), жду следующего стрима\n');
    const t = twitchStatus(dir, Date.now() + 10 * 60_000)!;
    expect(t.running).toBe(false);
    expect(t.streamsScanned).toBe(1);
    expect([t.killsFree, t.killsUsed]).toEqual([2, 1]);
    expect(t.edits).toEqual({ made: 1, fresh: 0, posted: 1, skipped: 0 });
    expect(t.workers.find((w) => w.name === 'Монтажёр')!.last).toContain('жду следующего стрима');
    expect(t.workers.find((w) => w.name === 'Доставка')!.last).toBe('ещё не работал');
  });
});
