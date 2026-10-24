import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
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

function vault(files: Record<string, string>) {
  dir = mkdtempSync(join(tmpdir(), 's3x-vault-'));
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(dir, path, '..'), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  app = createTestApp({ modules: ['notes', 'settings'] });
  return app.client(notesContract);
}
// the old tests are about reading and saving, so they share the whole vault; the zone tests below narrow it
const point = (patch: Record<string, unknown> = {}) => app.client(settingsContract).update({ section: 'reverse', patch: { vaultPath: dir, vaultShared: ['.'], ...patch } });

describe('vault', () => {
  it('says so when no vault is set, and rejects a relative path in settings', async () => {
    const notes = vault({});
    expect(await notes.vaultStatus()).toEqual({ path: '', exists: false, systemFolder: 'REVERSE' });
    expect((await notes.vaultScan()).notes).toEqual([]);
    await expect(app.client(settingsContract).update({ section: 'reverse', patch: { vaultPath: 'relative/dir' } })).rejects.toMatchObject({ code: 'VALIDATION' });
  });

  it('scans markdown files recursively, skips dot folders, parses links and desk links', async () => {
    const notes = vault({
      'Home.md': '# Home\n[[Brand]] [[Nowhere]] #hub',
      'Notes/Brand.md': '---\ndesk: lead:7\n---\nvoice',
      '.obsidian/workspace.md': 'ignored',
      'Notes/readme.txt': 'not a note',
    });
    await point();
    const scan = await notes.vaultScan();
    expect(scan.notes.map((n) => n.path)).toEqual(['Home.md', 'Notes/Brand.md']);
    expect(scan.notes[0]).toMatchObject({ tags: ['hub'], links: [{ target: 'Brand' }, { target: 'Nowhere' }] });
    expect(await notes.vaultByEntity({ type: 'lead', id: 7 })).toEqual([{ path: 'Notes/Brand.md', title: 'Brand' }]);
    expect(await notes.vaultByEntity({ type: 'lead', id: 8 })).toEqual([]);
  });

  it('read-only first: reading never writes; saving keeps a .bak and refuses a stale save', async () => {
    const notes = vault({ 'A.md': 'one' });
    await point();
    const opened = await notes.vaultRead({ path: 'A.md' });
    expect(opened.content).toBe('one');
    expect(existsSync(join(dir, 'A.md.bak'))).toBe(false);
    const saved = await notes.vaultWrite({ path: 'A.md', content: 'two', baseMtimeMs: opened.mtimeMs });
    expect(saved.backup).toBe('A.md.bak');
    expect(readFileSync(join(dir, 'A.md'), 'utf8')).toBe('two');
    expect(readFileSync(join(dir, 'A.md.bak'), 'utf8')).toBe('one');
    // somebody else edits the file meanwhile
    writeFileSync(join(dir, 'A.md'), 'edited elsewhere');
    utimesSync(join(dir, 'A.md'), new Date(), new Date(Date.now() + 5000));
    await expect(notes.vaultWrite({ path: 'A.md', content: 'three', baseMtimeMs: saved.mtimeMs })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(readFileSync(join(dir, 'A.md'), 'utf8')).toBe('edited elsewhere');
  });

  it('never leaves the vault: traversal, absolute paths, other extensions and symlinks are refused', async () => {
    const notes = vault({ 'A.md': 'x' });
    writeFileSync(join(dir, '..', 'outside-s3x-test.md'), 'secret');
    await point();
    for (const path of ['../outside-s3x-test.md', 'sub/../../outside-s3x-test.md', '/etc/passwd.md', 'A.txt', 'C:\\Windows\\x.md']) {
      await expect(notes.vaultRead({ path })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    }
    try {
      symlinkSync(join(dir, '..', 'outside-s3x-test.md'), join(dir, 'link.md'));
      await expect(notes.vaultRead({ path: 'link.md' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EPERM') throw error; // symlinks need rights on Windows
    }
    rmSync(join(dir, '..', 'outside-s3x-test.md'), { force: true });
  });

  it('does not create files: saving an unknown note is refused', async () => {
    const notes = vault({ 'A.md': 'x' });
    await point();
    await expect(notes.vaultWrite({ path: 'New.md', content: 'x', baseMtimeMs: 0 })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(existsSync(join(dir, 'New.md'))).toBe(false);
  });
});
