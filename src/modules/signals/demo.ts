import { nowIso } from '@main/core/clock';
import type { AppContext } from '@main/core/context';

export function seedSignalsDemo(ctx: AppContext): number {
  const now = ctx.clock.now().getTime();
  const at = (minutesAgo: number) => new Date(now - minutesAgo * 60_000).toISOString();
  const insert = ctx.db.prepare(
    'INSERT OR IGNORE INTO signals (source, external_id, type, title, body, url, ts, received_at, read) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
  );
  const rows: [string, string | null, string, string, string, string | null, string, number][] = [
    ['feed', 'demo-user-1042', 'user.registered', 'Новый пользователь на сайте: anna.k', 'Регистрация через форму предзаказа «Void».', null, at(12), 0],
    ['feed', 'demo-order-311', 'order.paid', 'Предзаказ #311 оплачен', 'Футболка «Void», размер M.', null, at(95), 0],
    ['webhook', null, 'backup.done', 'Резервная копия сайта создана', 'Скрипт на ПК: архив 48 МБ.', null, at(240), 1],
    ['feed', 'demo-user-1041', 'user.registered', 'Новый пользователь на сайте: m.wisniewski', '', null, at(1440), 1],
  ];
  for (const [source, externalId, type, title, body, url, ts, read] of rows) {
    const info = insert.run(source, externalId, type, title, body, url, ts, nowIso(ctx.clock), read);
    if (info.changes > 0) ctx.demo.track('signals', Number(info.lastInsertRowid));
  }

  // a short numbered log: the rotation holds, except for one entry (shown as an anomaly)
  const log = ctx.db.prepare(
    'INSERT OR IGNORE INTO signal_log (number, platform, thread, model, sign, text, photo_path, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  );
  const entries: [number, string, string, string, string, string][] = [
    [1, 'telegram', 'Llivel', '♠', '> signal. stable.', 'posted'],
    [2, 'telegram', 'Ossorio', '⚜', '> second layer. open.', 'posted'],
    [3, 'discord', 'Qennora', '⟡', '> thread 003 holds.', 'posted'],
    [4, 'telegram', 'Tenellia', '○', '> it was never outside.', 'ready'],
    [5, 'telegram', 'Tenellia', '○', '> again.', 'draft'],
  ];
  for (const [number, platform, model, sign, text, status] of entries) {
    const stamp = at((6 - number) * 1440);
    const info = log.run(number, platform, '', model, sign, text, '', status, stamp, stamp);
    if (info.changes > 0) ctx.demo.track('signal_log', Number(info.lastInsertRowid));
  }
  return rows.length + entries.length;
}
