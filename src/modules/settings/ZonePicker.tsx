import { inFolder, normalizeFolder, zoneOf, type VaultZone, type ZoneConfig } from '@shared/vault-zones';
import { Empty, Field, Input, Panel } from '@renderer/components/ui';
import { ru } from '@renderer/i18n/ru';
import { api } from '@renderer/lib/api';
import { cx } from '@renderer/lib/cx';
import { useQuery } from '@renderer/lib/use-query';
import { notesContract } from '@modules/notes/contract';

const notesApi = api(notesContract);

interface Props {
  shared: string[];
  closed: string[];
  system: string;
  onChange: (next: { shared: string[]; closed: string[]; system: string }) => void;
}

/** Zone of a folder as the settings currently describe it. */
const zoneOfFolder = (path: string, cfg: ZoneConfig): VaultZone => zoneOf(`${path}/_.md`, cfg);

/**
 * Which folders of the vault the system may see. Everything is closed until a folder is opened here;
 * a closed folder inside an open one is a "closed" entry; a note can also close itself with
 * `reverse: private` in its frontmatter. The system's own folder is the only place it writes.
 */
export function ZonePicker({ shared: sharedIn, closed: closedIn, system: systemIn, onChange }: Props) {
  // an older main process (before this setting existed) sends none of the three: treat as nothing shared
  const shared = sharedIn ?? [];
  const closed = closedIn ?? [];
  const system = systemIn ?? '';
  const folders = useQuery(() => notesApi.vaultFolders(), [], ['vault', 'settings']);
  const cfg: ZoneConfig = { shared, closed, system };
  const z = ru.settings.zones;

  const choose = (path: string, wanted: 'closed' | 'shared') => {
    const clean = (list: string[]) => list.map(normalizeFolder).filter((f) => f !== path && !inFolder(f, path));
    // drop every entry about this folder or below it, then add one only if its ancestors say otherwise
    let nextShared = clean(shared);
    let nextClosed = clean(closed);
    const without: ZoneConfig = { shared: nextShared, closed: nextClosed, system };
    const inherited = zoneOfFolder(path, without);
    if (wanted === 'shared' && inherited !== 'shared' && inherited !== 'system') nextShared = [...nextShared, path];
    if (wanted === 'closed' && inherited !== 'closed') nextClosed = [...nextClosed, path];
    onChange({ shared: nextShared, closed: nextClosed, system });
  };

  const whole = shared.map(normalizeFolder).includes('.');

  return (
    <Panel title={z.title}>
      <div className="stack">
        <div className="dim mono">&gt; {z.intro}</div>
        {whole && <div className="mono warn">&gt; {z.wholeWarning}</div>}
        {!folders.data || folders.data.length === 0 ? (
          <Empty>{z.noFolders}</Empty>
        ) : (
          <div className="stack stack--tight">
            {folders.data.map((f) => {
              const zone = zoneOfFolder(f.path, cfg);
              return (
                <div key={f.path} className="row" style={{ paddingLeft: f.depth * 20, justifyContent: 'space-between' }}>
                  <span className={cx('mono', zone === 'closed' && 'dim')}>{f.depth === 0 ? f.path : f.path.slice(f.path.lastIndexOf('/') + 1)}</span>
                  <span className="chips">
                    <button type="button" className={cx('chip', zone === 'closed' && 'chip--active')} onClick={() => choose(f.path, 'closed')}>
                      {z.closed}
                    </button>
                    <button type="button" className={cx('chip', zone === 'shared' && 'chip--active')} onClick={() => choose(f.path, 'shared')}>
                      {z.shared}
                    </button>
                    {zone === 'system' && <span className="chip chip--active chip--static">{z.system}</span>}
                  </span>
                </div>
              );
            })}
          </div>
        )}
        <Field label={z.systemLabel} hint={z.systemHint}>
          <Input mono value={system} placeholder="REVERSE" maxLength={300} onChange={(e) => onChange({ shared, closed, system: e.target.value })} />
        </Field>
        <div className="dim mono">&gt; {z.frontmatter}</div>
      </div>
    </Panel>
  );
}
