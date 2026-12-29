import type { AppContext } from '@main/core/context';
import { hasTable } from '@main/db/util';
import { AltarService } from '@modules/altar/api';
import { truncate } from '@shared/text';
import type { Ctx, Recipe } from './recipe';

/** Freelance orders: the best new ones go to the owner's desk, answered ones leave it. */

/**
 * The hunter's report ends in a decision, not in text: the strong fresh Useme orders go on the Altar, one card
 * each, for the owner's yes or no. A yes means the Eye writes the offer by the price list and shows it before sending.
 */
export const GIG_ALTAR_SCORE = 6;

/** cards one hunter's run puts on the Altar at most */
const GIG_ALTAR_MAX = 5;

/** The number Useme gives a job (…/jobs/<slug>,148587/): one job under a changed slug, a lost slash or a query. */
export function usemeJobKey(url: string): string {
  const u = url.trim();
  return u.match(/,(\d{4,})\/?(?:[?#].*)?$/)?.[1] ?? u.replace(/[?#].*$/, '').replace(/\/+$/, '').toLowerCase();
}

/**
 * The hunter's Useme cards the owner already answered elsewhere (twenty cards waited 10–20 days, three of them
 * for jobs already bid on in «Заказы», and one job stood twice because its «оферт уже: N» had changed the card's
 * fingerprint): a job with a bid is published with its address, a job skipped in «Заказы» is let go. Returns every
 * job that has a card in any state or a bid, so no job is put up again.
 */
export function settleUsemeCards(c: { ctx: AppContext }, altar: AltarService): Set<string> {
  const db = c.ctx.db;
  const bid = new Set<string>();
  if (hasTable(db, 'bids')) {
    const join = hasTable(db, 'gigs') ? "SELECT b.url, COALESCE(g.url, '') AS gig FROM bids b LEFT JOIN gigs g ON g.id = b.gig_id" : "SELECT url, '' AS gig FROM bids";
    for (const r of db.prepare(join).all() as { url: string; gig: string }[]) for (const u of [r.url, r.gig]) if (u) bid.add(usemeJobKey(u));
  }
  const skipped = hasTable(db, 'gigs') ? new Set((db.prepare("SELECT url FROM gigs WHERE source = 'useme' AND status = 'skip'").all() as { url: string }[]).map((r) => usemeJobKey(r.url))) : new Set<string>();
  const taken = new Set(bid);
  for (const item of db.prepare("SELECT id, status, body FROM altar_items WHERE pipeline = 'useme' ORDER BY id").all() as { id: number; status: string; body: string }[]) {
    const url = /^Заказ: (\S+)/m.exec(item.body)?.[1];
    if (!url) continue;
    const job = usemeJobKey(url);
    taken.add(job);
    if (bid.has(job) && (item.status === 'waiting' || item.status === 'approved')) {
      if (item.status === 'waiting') altar.decide(item.id, 'approve', 'оферта на этот заказ уже отправлена (видно в «Заказах»)');
      try {
        altar.published(item.id, url);
      } catch {
        // a card changed after its yes keeps waiting for a new yes: nothing to settle
      }
    } else if (skipped.has(job) && item.status === 'waiting') altar.decide(item.id, 'reject', 'заказ пропущен в «Заказах»');
  }
  return taken;
}

export function gigsToAltar(c: Pick<Ctx, 'ctx'>): number {
  if (!hasTable(c.ctx.db, 'altar_items')) return 0;
  const since = new Date(c.ctx.clock.now().getTime() - 36 * 3_600_000).toISOString();
  const rows = c.ctx.db
    .prepare("SELECT title, company, budget, url, score, offers, category, summary FROM gigs WHERE source = 'useme' AND status = 'new' AND score >= ? AND fetched_at > ? AND (offers IS NULL OR offers <= 40) ORDER BY score DESC LIMIT 30")
    .all(GIG_ALTAR_SCORE, since) as { title: string; company: string; budget: string; url: string; score: number; offers: number | null; category: string; summary: string }[];
  const hunter = c.ctx.db.prepare("SELECT id FROM agents WHERE slug = 'hunter'").get() as { id: number } | undefined;
  const altar = new AltarService(c.ctx);
  const taken = settleUsemeCards(c, altar);
  let put = 0;
  for (const g of rows) {
    if (put >= GIG_ALTAR_MAX) break;
    const job = usemeJobKey(g.url);
    if (taken.has(job)) continue;
    taken.add(job);
    const body = [
      `Заказ: ${g.url}`,
      `Заказчик: ${g.company || '—'} · бюджет: ${g.budget || 'do negocjacji'} · оферт уже: ${g.offers ?? '?'} · оценка ${g.score}/10`,
      '',
      truncate(g.summary, 600),
      '',
      'Да — Глаз читает задание целиком (и вложения), пишет оферту по прайсу портфолио и показывает её тебе перед отправкой. Нет — заказ пропускаем.',
    ].join('\n');
    const item = altar.submit({ kind: 'other', pipeline: 'useme', niche: g.category.toLowerCase().slice(0, 60), title: truncate(`Оферта на Useme: ${g.title}`, 150), body, files: [], price: null, currency: '' }, hunter ? { agentId: hunter.id } : {});
    if (!item.duplicate) put += 1;
  }
  return put;
}

/** Fresh orders worth a look, scored by the gigs module. */
export function freshGigs(c: Ctx): Recipe {
  const since = new Date(c.ctx.clock.now().getTime() - 36 * 3_600_000).toISOString();
  // positions (employment) are not orders: for months this list was «Support Engineer», «Frontend at a corporation»
  const rows = c.ctx.db.prepare("SELECT title, company, budget, url, score, source FROM gigs WHERE status = 'new' AND kind <> 'job' AND score >= 3 AND fetched_at > ? ORDER BY score DESC LIMIT 8").all(since) as { title: string; company: string; budget: string; url: string; score: number; source: string }[];
  const body = rows.length ? rows.map((g) => `- [${g.score}] ${g.title}${g.company ? ` · ${g.company}` : ''}${g.budget ? ` · ${g.budget}` : ''} (${g.source}) ${g.url}`).join('\n') : '- свежих заказов за последние сутки нет (или ленты не отвечали)';
  const put = gigsToAltar(c);
  const altar = put ? `\n\nНа Алтарь на «да» положено: ${put} (подходящие заказы Useme). «Да» = Глаз пишет оферту по прайсу и показывает её перед отправкой.` : '';
  return { ask: null, evidence: body, final: `**Свежие заказы**\n\n${body}${altar}\n\nОценка и фильтр у модуля «Заказы»; отклик отправляет человек.` };
}
