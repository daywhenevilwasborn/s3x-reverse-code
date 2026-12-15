import { describe, expect, it } from 'vitest';
import { archetypeOf, LAYERS, levelOf, XP_EVENTS } from './levels';

const base = { done: 0, good: 0, bad: 0, failed: 0, waiting: 0 };

describe('layers of the office', () => {
  it('starts at AWAKEN and climbs by what was really achieved', () => {
    expect(levelOf(base).layer.name).toBe('AWAKEN');
    expect(levelOf({ ...base, done: 4 }).layer.name).toBe('CODE'); // 12 xp: volume counts little
    expect(levelOf({ ...base, done: 4, good: 3 }).layer.name).toBe('SIGNAL'); // 57 xp: the owner's «good» moves it
    expect(levelOf({ ...base, done: 100 }).layer.name).toBe('VOID');
  });

  it('weighs a real answer far above volume, and a bad address below zero effect', () => {
    const drafts = levelOf({ ...base, done: 4 }).xp;
    const answered = levelOf({ ...base, done: 4, bonus: XP_EVENTS.replied + XP_EVENTS.won }).xp;
    expect(answered).toBeGreaterThan(drafts * 4);
    expect(levelOf({ ...base, bonus: XP_EVENTS.bounce }).xp).toBe(0);
  });

  it('a permit opens a layer by hand but never lowers an earned one', () => {
    expect(levelOf({ ...base, grant: 3 }).layer.name).toBe('FLOW');
    expect(levelOf({ ...base, grant: 3 }).permit).toBe(3);
    expect(levelOf({ ...base, done: 100, grant: 1 }).layer.name).toBe('VOID');
  });

  it('every layer gives more than the one before, and the four archetypes cover the departments', () => {
    for (let i = 1; i < LAYERS.length; i += 1) {
      expect(LAYERS[i]!.steps).toBeGreaterThan(LAYERS[i - 1]!.steps);
      expect(LAYERS[i]!.dayRuns).toBeGreaterThan(LAYERS[i - 1]!.dayRuns);
      expect(LAYERS[i]!.letters).toBeGreaterThanOrEqual(LAYERS[i - 1]!.letters);
    }
    expect(archetypeOf('guard')).toBe('hush');
    expect(archetypeOf('clients')).toBe('pulse');
    expect(archetypeOf('build')).toBe('frame');
    expect(archetypeOf('core')).toBe('glitch');
  });

  it('trust: unseen only from FLOW and while the owner keeps approving', async () => {
    const { mayGoUnseen } = await import('./levels');
    expect(mayGoUnseen(2, { approved: 20, rejected: 0 })).toBe(false);
    expect(mayGoUnseen(3, { approved: 12, rejected: 0 })).toBe(false);
    expect(mayGoUnseen(3, { approved: 19, rejected: 1 })).toBe(true);
    expect(mayGoUnseen(4, { approved: 18, rejected: 2 })).toBe(false);
  });
});
