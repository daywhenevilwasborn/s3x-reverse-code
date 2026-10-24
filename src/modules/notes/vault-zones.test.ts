import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { settingsContract } from '@modules/settings/contract';
import { notesContract } from './contract';

let app: TestApp;
let dir: string;
afterEach(() => {
  app?.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

const files = {
  'Private diary.md': 'my life',
  'Brand/voice.md': '# Voice\n[[Secret]]',
  'Brand/hidden.md': '---\nreverse: private\n---\nnot for the system',
  'Brand/drafts/wip.md': 'wip',
  'Personal/Secret.md': 'closed',
};

function vault() {
  dir = mkdtempSync(join(tmpdir(), 's3x-zones-'));
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(dir, path, '..'), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  app = createTestApp({ modules: ['notes', 'settings'] });
  return app.client(notesContract);
}
const point = (patch: Record<string, unknown> = {}) => app.client(settingsContract).update({ section: 'reverse', patch: { vaultPath: dir, ...patch } });

describe('vault zones', () => {
  it('with nothing shared the whole vault stays closed: no notes, no read, no save', async () => {
    const notes = vault();
    await point();
    expect((await notes.vaultScan()).notes).toEqual([]);
    await expect(notes.vaultRead({ path: 'Private diary.md' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(notes.vaultWrite({ path: 'Private diary.md', content: 'x', baseMtimeMs: 0 })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect((await notes.vaultFolders()).map((f) => [f.path, f.zone])).toEqual([
      ['Brand', 'closed'],
      ['Brand/drafts', 'closed'],
      ['Personal', 'closed'],
    ]);
  });

  it('only shared folders are scanned and readable; a closed subfolder and `reverse: private` stay hidden', async () => {
    const notes = vault();
    await point({ vaultShared: ['Brand'], vaultClosed: ['Brand/drafts'] });
    expect((await notes.vaultScan()).notes.map((n) => [n.path, n.zone])).toEqual([['Brand/voice.md', 'shared']]);
    expect((await notes.vaultRead({ path: 'Brand/voice.md' })).content).toContain('Voice');
    for (const path of ['Private diary.md', 'Personal/Secret.md', 'Brand/drafts/wip.md', 'Brand/hidden.md']) {
      await expect(notes.vaultRead({ path })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    }
    // the link to a closed note stays an unresolved ghost, never its content
    expect((await notes.vaultScan()).notes[0]!.links).toEqual([{ target: 'Secret', heading: null, alias: null }]);
    expect((await notes.vaultFolders()).map((f) => [f.path, f.zone])).toEqual([
      ['Brand', 'shared'],
      ['Brand/drafts', 'closed'],
      ['Personal', 'closed'],
    ]);
  });

  it('the system writes only into its own folder, never over a file, and the owner sees it as a system note', async () => {
    const notes = vault();
    await point({ vaultShared: ['Brand'], vaultSystem: 'REVERSE/notes' });
    const first = await notes.vaultCreate({ name: 'Signal 001', content: '# 001' });
    const second = await notes.vaultCreate({ name: 'Signal 001.md', content: '# again' });
    expect([first.path, second.path]).toEqual(['REVERSE/notes/Signal 001.md', 'REVERSE/notes/Signal 001-2.md']);
    expect(readFileSync(join(dir, 'REVERSE', 'notes', 'Signal 001.md'), 'utf8')).toBe('# 001');
    expect((await notes.vaultScan()).notes.map((n) => [n.path, n.zone]).sort()).toEqual([
      ['Brand/drafts/wip.md', 'shared'],
      ['Brand/voice.md', 'shared'],
      ['REVERSE/notes/Signal 001-2.md', 'system'],
      ['REVERSE/notes/Signal 001.md', 'system'],
    ]);
    // path characters in the name cannot take the note out of the system folder
    const sneaky = await notes.vaultCreate({ name: '../../Personal/Secret', content: 'x' });
    expect(sneaky.path.startsWith('REVERSE/notes/')).toBe(true);
    expect(readFileSync(join(dir, 'Personal', 'Secret.md'), 'utf8')).toBe('closed');
  });

  it('writing is off when the system folder is empty', async () => {
    const notes = vault();
    await point({ vaultShared: ['Brand'], vaultSystem: '' });
    await expect(notes.vaultCreate({ name: 'x', content: 'x' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});
