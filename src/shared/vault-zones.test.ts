import { describe, expect, it } from 'vitest';
import { folderMayOpen, frontmatterClosed, inFolder, normalizeFolder, systemMayWrite, zoneOf, type ZoneConfig } from './vault-zones';

const cfg: ZoneConfig = { shared: ['⚡Llivel/projects', 'br3nd'], closed: ['br3nd/private'], system: 'REVERSE' };

describe('vault zones', () => {
  it('closes everything that is not named', () => {
    expect(zoneOf('Тенеллия.md', cfg)).toBe('closed');
    expect(zoneOf('last words last people.md', cfg)).toBe('closed');
    expect(zoneOf('⚡Llivel/memory/index.md', cfg)).toBe('closed');
  });

  it('opens shared folders and their children, not look-alike names', () => {
    expect(zoneOf('⚡Llivel/projects/s3x-lore.md', cfg)).toBe('shared');
    expect(zoneOf('br3nd/a/b.md', cfg)).toBe('shared');
    expect(zoneOf('br3nd-old/x.md', cfg)).toBe('closed');
  });

  it('the closed list beats shared; frontmatter can close a single note', () => {
    expect(zoneOf('br3nd/private/x.md', cfg)).toBe('closed');
    expect(zoneOf('br3nd/x.md', cfg, { reverse: 'private' })).toBe('closed');
    expect(zoneOf('br3nd/x.md', cfg, { reverse: 'share' })).toBe('shared');
    expect(frontmatterClosed({ reverse: ['mine'] })).toBe(true);
    expect(frontmatterClosed({})).toBe(false);
  });

  it('frontmatter can never open a closed zone', () => {
    expect(zoneOf('Тенеллия.md', cfg, { reverse: 'share' })).toBe('closed');
  });

  it('the system folder is its own zone and the only place it writes', () => {
    expect(zoneOf('REVERSE/signals/001.md', cfg)).toBe('system');
    expect(systemMayWrite('REVERSE/a.md', cfg)).toBe(true);
    expect(systemMayWrite('br3nd/a.md', cfg)).toBe(false);
    expect(systemMayWrite('REVERSE/a.md', { ...cfg, system: '' })).toBe(false);
  });

  it('normalizes folders typed by hand and supports whole-vault sharing explicitly', () => {
    expect(normalizeFolder('\\⚡Llivel\\projects\\')).toBe('⚡Llivel/projects');
    expect(inFolder('a/b.md', '.')).toBe(true);
    expect(zoneOf('x.md', { shared: ['.'], closed: [], system: '' })).toBe('shared');
  });

  it('lets the scan skip closed branches but still reach nested open folders', () => {
    expect(folderMayOpen('⚡Llivel', cfg)).toBe(true); // parent of a shared folder
    expect(folderMayOpen('⚡Llivel/memory', cfg)).toBe(false);
    expect(folderMayOpen('⚡Llivel/projects/deep', cfg)).toBe(true);
    expect(folderMayOpen('stats', cfg)).toBe(false);
    expect(folderMayOpen('br3nd/private', cfg)).toBe(false);
    expect(folderMayOpen('REVERSE', cfg)).toBe(true);
  });
});
