import { ru } from '@renderer/i18n/ru';
import { api } from '@renderer/lib/api';
import { useQuery } from '@renderer/lib/use-query';
import { useApp } from '@renderer/store/app';
import { useNav } from '@renderer/store/nav';
import { notesContract } from './contract';

const notes = api(notesContract);

/** Notes of the vault that name this entity in their `desk:` frontmatter (`desk: lead:12`). */
export function LinkedNotes({ type, id }: { type: 'lead' | 'project' | 'task' | 'client'; id: number }) {
  const enabled = useApp((s) => s.modules.includes('notes'));
  const found = useQuery(() => (enabled ? notes.vaultByEntity({ type, id }).catch(() => []) : Promise.resolve([])), [enabled, type, id], ['vault', 'settings']);
  const list = found.data ?? [];
  if (list.length === 0) return null;
  return (
    <div className="stack stack--tight">
      <div className="caps dim">{ru.vault.linkedNotes}</div>
      {list.map((n) => (
        <button key={n.path} type="button" className="vault__link" onClick={() => useNav.getState().go('notes', { path: n.path })}>
          ⟡ {n.title}
        </button>
      ))}
    </div>
  );
}
