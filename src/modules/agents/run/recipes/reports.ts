import { leadsService } from '@modules/leads/api';
import { vaultService } from '@modules/notes/api';
import { truncate } from '@shared/text';
import { dayReflection, reflectionText } from '../../cardinal/reflection';
import { OWNER_WAITS, SEND_QUEUE_SQL } from '../../owner-waits';
import type { Ctx, Recipe } from './recipe';

/** Reports counted by code from the tables; a model only puts them into words, or is not asked at all. */

/** Engines and today's budget, straight from the table: no model needed. */
export function enginesReport(c: Ctx): Recipe {
  const rows = c.svc.engineBook.engines((slot) => c.hasKey(slot));
  const lines = rows.map((e) => {
    const state = !e.enabled ? 'выключен' : !e.hasKey ? 'нет ключа' : e.cooldownUntil && new Date(e.cooldownUntil).getTime() > Date.now() ? `отдыхает до ${e.cooldownUntil}` : 'готов';
    const reqs = e.reqCap ? `${e.dayReq}/${e.reqCap} запросов` : `${e.dayReq} запросов`;
    const toks = e.tokenCap ? `${e.dayTokens}/${e.tokenCap} токенов` : `${e.dayTokens} токенов`;
    return `- №${e.slot} ${e.name} (${e.model}): ${state}; сегодня ${reqs}, ${toks}; всего ок ${e.ok}, сбоев ${e.fail}${e.lastError ? `; последняя ошибка: ${truncate(e.lastError.replace(/\s+/g, ' '), 120)}` : ''}`;
  });
  const ready = rows.filter((e) => e.enabled && e.hasKey).length;
  return { ask: null, evidence: lines.join('\n'), final: `**Движки**\n\n${lines.join('\n') || '- движков нет'}\n\nСо своим ключом и включено: ${ready}. Когда дневной лимит выбран, движок сам пропускается, работа идёт дальше на следующем.` };
}

/**
 * The morning summary: the day told in Llivel's voice from the records (reflection.ts) — what I noticed, where
 * the balance is off, what I did by myself, what I propose — then the office's counters in one line.
 */
export function morningSummary(c: Ctx): Recipe {
  const tasks = c.svc.tasks();
  const by = (st: string) => tasks.filter((t) => t.status === st).length;
  const n = (sql: string): number => (c.ctx.db.prepare(sql).get() as { n: number }).n;
  // approved letters wait for the mailbox, not for him: 40 such tasks were told as «ждут «да»» every morning (27.12)
  const owner = n(`SELECT COUNT(*) AS n FROM agent_tasks t WHERE ${OWNER_WAITS}`);
  const letters = n(SEND_QUEUE_SQL);
  const now = c.ctx.clock.now();
  const text = reflectionText(dayReflection(c.ctx, c.svc, now), now.toISOString());
  const ready = c.svc.engineBook.engines((slot) => c.hasKey(slot)).filter((e) => e.enabled && e.hasKey).map((e) => e.name);
  const counts = `Офис: в очереди ${by('queued')}, в работе ${by('running')}, ждут «да» ${owner}${letters ? `, писем одобрено и ждут ящика ${letters}` : ''}, готово ${by('done')}, сбоев ${by('failed')}. Движки, готовые здесь: ${ready.join(', ') || 'нет'}.`;
  return { ask: null, evidence: text, final: `${text}\n\n${counts}` };
}

/** Sends and meters of today straight from the leads module: nothing guessed. */
export function ledgerDay(c: Ctx): Recipe {
  const snap = leadsService(c.ctx).snapshot();
  const meters = snap.meters.map((m) => `- ${m.channel}: отправлено ${m.sent} из ${m.limit}`);
  const db = c.ctx.db;
  const day = (offset: number): string => new Date(c.ctx.clock.now().getTime() - offset * 86_400_000).toISOString().slice(0, 10);
  const sent = (d: string): number => (db.prepare("SELECT COUNT(*) AS n FROM outreach_log WHERE substr(sent_at, 1, 10) = ?").get(d) as { n: number }).n;
  const lines = [`сегодня отправлено: ${sent(day(0))}, вчера: ${sent(day(1))}`, `follow-up к сроку: ${snap.followUpsDue}, в очереди: ${snap.queued}, ещё можно сегодня: ${snap.contactable}`, ...meters];
  const body = lines.map((l) => (l.startsWith('-') ? l : `- ${l}`)).join('\n');
  return { ask: null, evidence: body, final: `**Учёт отправок**\n\n${body}\n\nЧисла из REVERSE (лиды, журнал отправок). Отметки об отправке ставит человек.` };
}

/** Last 7 days vs the 7 before, by channel and by results. Code only; the strategist judges it. */
export function weeklyStats(c: Ctx): Recipe {
  const db = c.ctx.db;
  const since = (d: number): string => new Date(c.ctx.clock.now().getTime() - d * 86_400_000).toISOString();
  const rows = (a: number, b: number): { channel: string; n: number }[] =>
    db.prepare('SELECT channel, COUNT(*) AS n FROM outreach_log WHERE sent_at > ? AND sent_at <= ? GROUP BY channel ORDER BY n DESC').all(since(a), since(b)) as { channel: string; n: number }[];
  const fmt = (r: { channel: string; n: number }[]): string => (r.length ? r.map((x) => `${x.channel} ${x.n}`).join(', ') : 'ничего');
  const status = db.prepare('SELECT status, COUNT(*) AS n FROM leads GROUP BY status ORDER BY n DESC').all() as { status: string; n: number }[];
  const bids = db.prepare('SELECT status, COUNT(*) AS n FROM bids GROUP BY status').all() as { status: string; n: number }[];
  const lines = [`отправлено за последние 7 дней: ${fmt(rows(7, 0))}`, `за 7 дней до этого: ${fmt(rows(14, 7))}`, `лиды по статусам: ${status.map((x) => `${x.status} ${x.n}`).join(', ') || 'нет'}`, `оферты: ${bids.map((x) => `${x.status} ${x.n}`).join(', ') || 'нет'}`];
  const body = lines.map((l) => `- ${l}`).join('\n');
  return { ask: null, evidence: body, final: `**Цифры недели**\n\n${body}\n\nСравнение без выводов: выводы делает Стратег.` };
}

/** What changed in the vault this week: titles only, nothing private is opened. */
export function memoryDigest(c: Ctx): Recipe {
  const notes = vaultService(c.ctx).scan().notes;
  const week = c.ctx.clock.now().getTime() - 7 * 86_400_000;
  const fresh = notes.filter((n) => n.mtimeMs > week).sort((a, b) => b.mtimeMs - a.mtimeMs);
  const byFolder = new Map<string, number>();
  for (const n of fresh) byFolder.set(n.folder || '.', (byFolder.get(n.folder || '.') ?? 0) + 1);
  const lines = [`заметок в зоне системы: ${notes.length}, изменено за неделю: ${fresh.length}`, ...[...byFolder.entries()].slice(0, 6).map(([f, n]) => `папка ${f}: ${n}`), ...fresh.slice(0, 10).map((n) => `• ${n.title} (${n.path})`)];
  const body = lines.join('\n');
  return { ask: null, evidence: body, final: `**Память за неделю**\n\n${body}\n\nСмотрю только то, что открыто системе. Личное в корне хранилища не читается.` };
}
