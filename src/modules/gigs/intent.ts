import type { AppContext } from '@main/core/context';
import { hasTable } from '@main/db/util';
import { truncate } from '@shared/text';
import { AltarService } from '../altar/service';

/**
 * Intent leads (task 4, 18.11): people who write «[Hiring] need a website / a logo / a bot» are the warmest leads there
 * are, and on Reddit the first good replies win within hours. So a strong fresh post goes on the Altar right after the
 * hourly refresh instead of waiting for the hunter's morning round. A yes means the Eye writes a short reply by the price
 * list and shows it; the owner sends it from his own account (a DM or a comment, as the post asks). One card per post.
 */
export const INTENT_ALTAR_SCORE = 6;
/** Older posts already have their freelancer; a reply after half a day is noise. */
export const INTENT_FRESH_HOURS = 12;
/** At most this many cards per refresh, so a busy hour cannot flood the Altar. */
const INTENT_PER_ROUND = 3;

interface IntentRow {
  title: string;
  budget: string;
  url: string;
  score: number;
  summary: string;
  source: string;
  postedAt: string | null;
}

function ago(iso: string | null, now: number): string {
  if (!iso) return 'время не указано';
  const h = Math.max(0, Math.round((now - Date.parse(iso)) / 3_600_000));
  return h < 1 ? 'меньше часа назад' : `${h} ч назад`;
}

/** The budget the poster wrote in the title or text ("$700 design budget", "$1,000 flat"), when the feed has none. */
export function budgetOf(budget: string, title: string, summary: string): string {
  if (budget) return budget;
  const m = /\$\s?\d[\d,.]*(\s?(k|\/h(r|our)?|per hour|\/hr|flat|budget))?/i.exec(`${title} ${summary}`);
  return m ? m[0].trim() : 'не указан';
}

export function intentToAltar(ctx: AppContext): number {
  if (!hasTable(ctx.db, 'altar_items') || !hasTable(ctx.db, 'gigs')) return 0;
  const now = ctx.clock.now().getTime();
  const since = new Date(now - INTENT_FRESH_HOURS * 3_600_000).toISOString();
  const rows = ctx.db
    .prepare(
      `SELECT title, budget, url, score, summary, source, posted_at AS postedAt FROM gigs
       WHERE source LIKE 'reddit-%' AND status = 'new' AND score >= ? AND posted_at > ?
       ORDER BY score DESC, posted_at DESC LIMIT ?`,
    )
    .all(INTENT_ALTAR_SCORE, since, INTENT_PER_ROUND) as IntentRow[];
  if (rows.length === 0) return 0;
  const hunter = hasTable(ctx.db, 'agents') ? (ctx.db.prepare("SELECT id FROM agents WHERE slug = 'hunter'").get() as { id: number } | undefined) : undefined;
  const altar = new AltarService(ctx);
  let put = 0;
  for (const g of rows) {
    const where = g.source.replace(/^reddit-/, 'r/');
    const body = [
      `Пост: ${g.url}`,
      `Где: ${where} · опубликован ${ago(g.postedAt, now)} · бюджет: ${budgetOf(g.budget, g.title, g.summary)} · оценка ${g.score}/10`,
      '',
      truncate(g.summary, 600),
      '',
      'Да — Глаз читает пост целиком и пишет короткий отклик: что сделаем, срок, цена по прайсу портфолио, 1–2 работы для примера. Показывает тебе; отправляешь сам со своего Reddit (ответ автору или комментарий — как просит пост). Нет — пропускаем.',
    ].join('\n');
    const item = altar.submit(
      { kind: 'other', pipeline: 'reddit', niche: where.slice(0, 60), title: truncate(`Отклик на Reddit: ${g.title}`, 150), body, files: [], price: null, currency: '' },
      hunter ? { agentId: hunter.id } : {},
    );
    if (!item.duplicate) put += 1;
  }
  return put;
}
