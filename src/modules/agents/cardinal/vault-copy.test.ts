import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { settingsContract } from '@modules/settings/contract';
import { Archive } from './archive';
import { VAULT_NOTE, vaultCopyPass } from './vault-copy';

let app: TestApp;
let dir: string;
const day = (n: number) => new Date(Date.UTC(2026, 11, 24 + n, 10));
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'reverse-vault-'));
});
afterEach(() => {
  app?.close();
  rmSync(dir, { recursive: true, force: true });
});

async function start() {
  app = createTestApp({ now: day(0).toISOString() });
  await app.client(settingsContract).update({ section: 'reverse', patch: { vaultPath: dir, vaultSystem: 'Own/REVERSE' } });
  const archive = new Archive(app.ctx.db, () => app.clock.now());
  const add = (title: string, layer: string, settled = '') => {
    const { id } = archive.add({ title, what: `О чём: ${title}`, benefit: `Польза: ${title}`, url: `https://example.com/${encodeURIComponent(title)}` }, { foundBy: 'разведчик' });
    app.ctx.db.prepare('UPDATE archive_items SET layer = ?, settled = ?, settled_note = ? WHERE id = ?').run(layer, settled, settled ? 'в коде' : '', id);
  };
  return { add, file: join(dir, 'Own', 'REVERSE', `${VAULT_NOTE}.md`) };
}

describe('the archive in the owner’s vault (24.12)', () => {
  it('writes rules, knowledge and checked finds as one note; raw and dropped ones stay out', async () => {
    const { add, file } = await start();
    add('Правило об источниках', 'rule');
    add('Свежее знание', 'knowledge');
    add('Знание в деле', 'knowledge', 'taken');
    add('Сырьё', 'raw');
    add('Мусор', 'dropped');
    expect(vaultCopyPass(app.ctx, day(0))).toBe(`Own/REVERSE/${VAULT_NOTE}.md`);
    const text = readFileSync(file, 'utf8');
    expect(text).toContain('## Правила: 1');
    expect(text).toContain('### Свежее знание');
    expect(text).toContain('Стало: в коде');
    expect(text).not.toMatch(/Сырьё|Мусор/);
  });

  it('once a day, over its own note only; a note the owner changed is left as it is', async () => {
    const { add, file } = await start();
    add('Первое', 'knowledge');
    vaultCopyPass(app.ctx, day(0));
    add('Второе', 'knowledge');
    expect(vaultCopyPass(app.ctx, day(0))).toBeNull();
    expect(vaultCopyPass(app.ctx, day(1))).not.toBeNull();
    expect(readFileSync(file, 'utf8')).toContain('### Второе');
    writeFileSync(file, 'моя правка');
    expect(vaultCopyPass(app.ctx, day(2))).toBeNull();
    expect(readFileSync(file, 'utf8')).toBe('моя правка');
    expect(readdirSync(join(dir, 'Own', 'REVERSE'))).toHaveLength(1);
  });

  it('writes nothing when the mechanic is off or the vault is not set', async () => {
    const { add, file } = await start();
    add('Первое', 'knowledge');
    app.ctx.settings.update('reverse', { mechanics: { ...app.ctx.settings.get().reverse.mechanics, vaultCopy: false } } as never);
    expect(vaultCopyPass(app.ctx, day(0))).toBeNull();
    expect(existsSync(file)).toBe(false);
  });
});
