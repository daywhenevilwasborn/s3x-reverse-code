import type { AppContext } from '@main/core/context';
import { toDayKey } from '@shared/dates';
import { vaultService } from '@modules/notes/api';
import { Archive, type ArchiveItem } from './archive';

/**
 * What the system knows, where the owner reads his own notes (24.12; the plan of S3X://SYSTEM kept it as «a copy of the
 * archive in Obsidian»). Once a day the archive's rules, knowledge and checked finds are written as one note in the
 * system's own folder of the vault. Raw and dropped finds stay out. A note the owner edited is his: it is left alone.
 */
export const VAULT_NOTE = 'Знания системы';

const outcome = (i: ArchiveItem): string =>
  i.settled === 'taken' ? `Стало: ${i.settledNote || 'вошло в REVERSE'}` : i.settled === 'dropped' ? `Не взяли: ${i.settledNote || 'посмотрели, не нужно'}` : '';

const card = (i: ArchiveItem): string => {
  const link = /^https?:\/\//.test(i.url) ? i.url : '';
  return [`### ${i.title.replace(/\s+/g, ' ').trim()}`, i.summary.trim(), i.benefit.trim() && `**Зачем нам:** ${i.benefit.trim()}`, outcome(i), [`#${i.id}`, i.createdAt.slice(0, 10), link].filter(Boolean).join(' · ')].filter(Boolean).join('\n\n');
};

/** The note's text; the same archive gives the same text, so nothing is written when nothing changed. Pure. */
export function archiveNote(items: readonly ArchiveItem[]): string {
  const part = (title: string, about: string, list: readonly ArchiveItem[]): string[] => (list.length ? [`## ${title}: ${list.length}`, about, ...list.map(card)] : []);
  const of = (layer: ArchiveItem['layer']) => items.filter((i) => i.layer === layer).sort((a, b) => b.id - a.id);
  const known = of('knowledge');
  return `${[
    '---\ntags: [reverse, знания]\n---',
    `# ${VAULT_NOTE}`,
    'Эту заметку раз в день пишет REVERSE из архива Кардинала. Поправишь её сам, и система больше не будет её трогать; выключается в Настройках → Механики.',
    ...part('Правила', 'Ты сказал «да», агенты работают по ним.', of('rule')),
    ...part('Знания, которые ждут дела', 'Проверены, но в REVERSE ещё ничего не изменили.', known.filter((i) => !i.settled)),
    ...part('Знания с ответом', 'По каждому решено: взяли или нет, и почему.', known.filter((i) => i.settled)),
    ...part('Проверенные находки', 'Факт подтверждён, польза под вопросом.', of('checked')),
  ].join('\n\n')}\n`;
}

/** Once a day, with the office's quarter-hour pass. Returns the note's path when it was written or still is current. */
export function vaultCopyPass(ctx: AppContext, now: Date): string | null {
  if (!ctx.settings.get().reverse.mechanics.vaultCopy) return null;
  const day = toDayKey(now);
  if (ctx.state.get('vault.copy.day') === day) return null;
  const vault = vaultService(ctx);
  if (!vault.status().exists || !vault.status().systemFolder) return null;
  ctx.state.set('vault.copy.day', day);
  const archive = new Archive(ctx.db, () => now);
  const items = (['rule', 'knowledge', 'checked'] as const).flatMap((layer) => archive.list({ layer, limit: 100 }));
  const kept = vault.keep(VAULT_NOTE, archiveNote(items), ctx.state.get('vault.copy.stamp') ?? null);
  if (!kept) return null;
  ctx.state.set('vault.copy.stamp', kept.stamp);
  return kept.path;
}
