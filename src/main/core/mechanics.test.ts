import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { actionsContract } from '@shared/contracts/core';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { settingsContract } from '@modules/settings/contract';
import { defineAction } from './actions';

let app: TestApp;
afterEach(() => app?.close());

/** A made-up mechanic change: it adds a word to a list, its inverse takes the word out. */
function withWordKind(words: string[]) {
  app.ctx.actions.register(
    defineAction({
      kind: 'mech.pain.word',
      module: 'agents',
      outbound: false,
      assistant: false,
      schema: z.object({ word: z.string() }),
      describe: (p) => ({ title: `слово ${p.word}`, preview: '' }),
      execute: () => undefined,
      autonomy: {
        level: 4,
        run: (p) => {
          words.push(p.word);
          return { message: `+${p.word}`, undo: { word: p.word } };
        },
        undo: (data) => {
          const { word } = data as { word: string };
          words.splice(words.lastIndexOf(word), 1);
          return `-${word}`;
        },
      },
    }),
  );
}

describe('mechanics: the system changes its records only with an inverse, and the owner can take it all back', () => {
  it('a system change lands in the journal at level 0 whatever the autonomy, and is undone one by one', async () => {
    app = createTestApp();
    await app.client(settingsContract).update({ section: 'reverse', patch: { autonomy: 0 } });
    const words: string[] = [];
    withWordKind(words);
    expect(app.ctx.actions.systemChange('mech.pain.word', { word: 'a' })).toBe('+a');
    const [entry] = await app.client(actionsContract).journal();
    expect(entry).toMatchObject({ kind: 'mech.pain.word', level: 0, actionId: null, status: 'done' });
    await app.client(actionsContract).undo({ id: entry!.id });
    expect(words).toEqual([]);
  });

  it('«откатить всё» undoes every change of the mechanic still in force, newest first, and counts them', async () => {
    app = createTestApp();
    const words: string[] = [];
    withWordKind(words);
    for (const word of ['a', 'b', 'c']) app.ctx.actions.systemChange('mech.pain.word', { word });
    const journal = await app.client(actionsContract).journal();
    await app.client(actionsContract).undo({ id: journal.find((e) => e.title === 'слово b')!.id });
    const before = (await app.client(actionsContract).mechanics()).find((m) => m.id === 'painLadder');
    expect(before).toMatchObject({ alive: 2, undone: 1 });

    expect(await app.client(actionsContract).undoMechanic({ id: 'painLadder' })).toEqual({ undone: 2, failed: 0 });
    expect(words).toEqual([]);
    expect((await app.client(actionsContract).mechanics()).find((m) => m.id === 'painLadder')).toMatchObject({ alive: 0, undone: 3 });
  });

  it('refuses kinds that are outbound, have no inverse or belong to no mechanic', () => {
    app = createTestApp();
    expect(() => app.ctx.actions.systemChange('discord.post', { content: 'x' })).toThrow(/reversible internal/);
    expect(() => app.ctx.actions.systemChange('task.create', { title: 'x' })).toThrow(/no mechanic/);
  });

  it('every mechanic is on by default and the switch is a setting', async () => {
    app = createTestApp();
    expect(app.ctx.settings.get().reverse.mechanics.painLadder).toBe(true);
    await app.client(settingsContract).update({ section: 'reverse', patch: { mechanics: { painLadder: false } } });
    expect(app.ctx.settings.get().reverse.mechanics.painLadder).toBe(false);
  });
});
