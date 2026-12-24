import { statSync } from 'node:fs';
import type { AppContext } from '../core/context';

/**
 * The write-ahead log's own watch. SQLite folds the log back into the base every thousand pages (about 4 MB), unless some
 * connection keeps a read open: then the log grows without end, and every read gets slower. The size alone says it.
 * Over WAL_BIG a passive checkpoint is tried (it waits for nobody); if the log stays that big, the trouble goes to the
 * job health like any other broken job. Knowledge cards #34 and #66 of the archive.
 */
export const WAL_BIG = 64 * 1024 * 1024;

const sizeOf = (file: string): number => {
  try {
    return statSync(`${file}-wal`).size;
  } catch {
    return 0; // no log: an in-memory base, or a base closed cleanly
  }
};

export function walWatch(ctx: Pick<AppContext, 'db' | 'health'>, size: (file: string) => number = sizeOf): 'small' | 'folded' | 'stuck' {
  const label = 'журнал записи базы (WAL)';
  const bytes = size(ctx.db.name);
  if (bytes < WAL_BIG) {
    ctx.health.ok('db.wal', label);
    return 'small';
  }
  // folded pages are written over, the file keeps its size until the log starts anew: pages left behind are the sign
  const r = (ctx.db.pragma('wal_checkpoint(PASSIVE)') as { busy: number; log: number; checkpointed: number }[])[0];
  if (r && r.busy === 0 && r.checkpointed >= r.log) {
    ctx.health.ok('db.wal', label);
    return 'folded';
  }
  ctx.health.fail('db.wal', label, {
    error: `журнал вырос до ${Math.round(bytes / 1024 / 1024)} МБ и не сворачивается: перенесено ${r?.checkpointed ?? 0} из ${r?.log ?? 0} страниц`,
    hint: 'какая-то программа держит чтение базы открытым (второе окно, скрипт, копия MCP-сервера): закрой её или перезапусти REVERSE',
  });
  return 'stuck';
}
