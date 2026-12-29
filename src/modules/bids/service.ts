import { isChallenge, refused, walled } from '@main/core/site-pause';
import { addDays, toDayKey, type DayKey } from '@shared/dates';
import { DeskError } from '@shared/ipc';
import { usemePayout } from '@shared/payout';
import { nowIso } from '@main/core/clock';
import type { AppContext } from '@main/core/context';
import { defined, hasTable } from '@main/db/util';
import { offerKindOf } from '@shared/offer-kind';
import { SILENT_AFTER_DAYS, type ClosedCheck, type ClosedReason, type ClosedUndo, type NoticesResult, type BidOutcomeRow, type BidOutcomes, type Bid, type BidCreate, type BidPatch, type BidStatus, type BidSummary } from './contract';
import { readClosedMail, type NamedOffer } from './useme-mail';
import { readClosedNotices, titleKey, type ClosedNotice } from './useme-notices';
import { readUsemeJobPage, usemeJobId } from './useme-page';

type Deps = Pick<AppContext, 'db' | 'clock' | 'activity' | 'http' | 'log' | 'state'>;

const FEED_UA = 'S3X-REVERSE/0.1 (personal desk; reads public feeds)';

/** An order must look closed on two looks at least this far apart before its offer becomes «отказ». */
export const CLOSED_CONFIRM_HOURS = 2;
/** A page that is gone (404) may be back tomorrow: an order its client edits goes through moderation again. */
export const GONE_CONFIRM_HOURS = 24;

interface Row {
  id: number;
  platform: Bid['platform'];
  title: string;
  client: string;
  url: string;
  price: number;
  currency: Bid['currency'];
  days: number | null;
  sent_on: string;
  status: BidStatus;
  followup_on: string | null;
  notes: string;
  gig_id: number | null;
  replied_on: string | null;
  answer: Bid['answer'];
  answer_why: string;
  created_at: string;
  updated_at: string;
}

interface UsemeOffer extends NamedOffer {
  status: BidStatus;
  sentOn: DayKey;
}

export interface MailClosings {
  notices: string;
  ids: number[];
  /** the offers that will become «отказ» */
  titles: string[];
  /** closings that belong to no single offer */
  unknown: string[];
}

const daysBetween = (from: DayKey, to: DayKey): number => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

export class BidsService {
  constructor(private readonly deps: Deps) {}

  private get db() {
    return this.deps.db;
  }

  today(): DayKey {
    return toDayKey(this.deps.clock.now());
  }

  private toBid(r: Row): Bid {
    return {
      id: r.id,
      platform: r.platform,
      title: r.title,
      client: r.client,
      url: r.url,
      price: r.price,
      currency: r.currency,
      days: r.days,
      sentOn: r.sent_on,
      status: r.status,
      followUpOn: r.followup_on,
      notes: r.notes,
      gigId: r.gig_id,
      repliedOn: r.replied_on ?? null,
      answer: r.answer,
      answerWhy: r.answer_why,
      netEstimate: r.platform === 'useme' && r.currency === 'PLN' && r.price > 0 ? usemePayout(r.price).net : null,
      waitingDays: r.status === 'sent' ? Math.max(0, daysBetween(r.sent_on, this.today())) : null,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  }

  list(statuses?: readonly BidStatus[]): Bid[] {
    const where = statuses?.length ? `WHERE status IN (${statuses.map(() => '?').join(',')})` : '';
    const rows = this.db.prepare(`SELECT * FROM bids ${where} ORDER BY CASE status WHEN 'sent' THEN 0 WHEN 'chosen' THEN 1 ELSE 2 END, sent_on DESC, id DESC`).all(...(statuses ?? [])) as Row[];
    return rows.map((r) => this.toBid(r));
  }

  find(id: number): Bid | null {
    const row = this.db.prepare('SELECT * FROM bids WHERE id = ?').get(id) as Row | undefined;
    return row ? this.toBid(row) : null;
  }

  get(id: number): Bid {
    const bid = this.find(id);
    if (!bid) throw new DeskError('NOT_FOUND', `bid #${id} not found`);
    return bid;
  }

  create(input: BidCreate): Bid {
    const sentOn = input.sentOn ?? this.today();
    const now = nowIso(this.deps.clock);
    const info = this.db
      .prepare(
        `INSERT INTO bids (platform, title, client, url, price, currency, days, sent_on, status, followup_on, notes, gig_id, replied_on, answer, answer_why, created_at, updated_at)
         VALUES (@platform, @title, @client, @url, @price, @currency, @days, @sentOn, @status, @followUpOn, @notes, @gigId, @repliedOn, @answer, @answerWhy, @now, @now)`,
      )
      .run({
        platform: input.platform ?? 'useme',
        title: input.title,
        client: input.client ?? '',
        url: input.url ?? '',
        price: input.price ?? 0,
        currency: input.currency ?? 'PLN',
        days: input.days ?? null,
        sentOn,
        status: input.status ?? 'sent',
        followUpOn: input.followUpOn === undefined ? addDays(sentOn, SILENT_AFTER_DAYS) : input.followUpOn,
        notes: input.notes ?? '',
        gigId: input.gigId ?? null,
        repliedOn: input.repliedOn ?? (input.answer ? this.today() : null),
        answer: input.answer ?? '',
        answerWhy: input.answerWhy ?? '',
        now,
      });
    const id = Number(info.lastInsertRowid);
    this.deps.activity.add('bids', 'bid.created', { title: input.title }, id);
    return this.get(id);
  }

  update(id: number, rawPatch: BidPatch): Bid {
    const current = this.get(id);
    const patch = defined(rawPatch);
    const next = { ...current, ...patch };
    // an answer written down means the client wrote back, whoever forgot to press «ответил»
    if (next.answer && !next.repliedOn) next.repliedOn = this.today();
    // a bid that is no longer waiting has nothing to follow up
    const followUpOn = next.status === 'sent' ? next.followUpOn : null;
    this.db
      .prepare(
        `UPDATE bids SET platform = @platform, title = @title, client = @client, url = @url, price = @price, currency = @currency,
           days = @days, sent_on = @sentOn, status = @status, followup_on = @followUpOn, notes = @notes, replied_on = @repliedOn, answer = @answer, answer_why = @answerWhy, updated_at = @now WHERE id = @id`,
      )
      .run({ id, platform: next.platform, title: next.title, client: next.client, url: next.url, price: next.price, currency: next.currency, days: next.days, sentOn: next.sentOn, status: next.status, followUpOn, notes: next.notes, repliedOn: next.repliedOn, answer: next.answer, answerWhy: next.answerWhy, now: nowIso(this.deps.clock) });
    if (next.repliedOn && !current.repliedOn) this.deps.activity.add('bids', 'bid.replied', { title: next.title }, id);
    if (next.status !== current.status) this.deps.activity.add('bids', 'bid.status', { title: next.title, status: next.status }, id);
    return this.get(id);
  }

  remove(id: number): void {
    const bid = this.get(id);
    this.db.prepare('DELETE FROM bids WHERE id = ?').run(id);
    this.deps.activity.add('bids', 'bid.deleted', { title: bid.title }, id);
  }

  /** Offers that have waited at least SILENT_AFTER_DAYS (or whose own follow-up date has come) without an answer. */
  silent(today: DayKey = this.today()): Bid[] {
    return this.list(['sent']).filter((b) => (b.waitingDays ?? 0) >= SILENT_AFTER_DAYS || (b.followUpOn !== null && b.followUpOn <= today));
  }

  /** Chosen/lost against sent, by kind of work (from the title), by price band and by platform. */
  outcomes(): BidOutcomes {
    const all = this.list().filter((b) => b.status !== 'withdrawn');
    // an offer that knows its order is classified by the order's own description, not only by the title it was saved under
    const gigs = new Map<number, { title: string; summary: string; category: string }>();
    if (hasTable(this.db, 'gigs') && all.some((b) => b.gigId !== null)) {
      for (const g of this.db.prepare('SELECT id, title, summary, category FROM gigs').all() as { id: number; title: string; summary: string; category: string }[]) gigs.set(g.id, g);
    }
    // the earliest sign an offer worked: the client wrote back, chose us, or the job was done
    const worked = (b: Bid): boolean => b.repliedOn !== null || b.status === 'chosen' || b.status === 'won';
    const group = (keyOf: (b: Bid) => string, order?: readonly string[]): BidOutcomeRow[] => {
      const rows = new Map<string, BidOutcomeRow>();
      for (const b of all) {
        const key = keyOf(b);
        const row = rows.get(key) ?? { key, sent: 0, replied: 0, chosen: 0, lost: 0 };
        row.sent += 1;
        if (worked(b)) row.replied += 1;
        if (b.status === 'chosen' || b.status === 'won') row.chosen += 1;
        if (b.status === 'lost') row.lost += 1;
        rows.set(key, row);
      }
      return [...rows.values()].sort((a, b) => (order ? order.indexOf(a.key) - order.indexOf(b.key) : b.sent - a.sent || a.key.localeCompare(b.key)));
    };
    // how many others had offered, and how quickly we did, from the order we answered
    const COMP = ['до 10', '10–40', 'больше 40', 'неизвестно'] as const;
    const SPEED = ['в первый час', 'до 6 часов', 'до суток', 'позже', 'неизвестно'] as const;
    const gigInfo = new Map<number, { offers: number | null; postedAt: string | null }>();
    if (hasTable(this.db, 'gigs') && all.some((b) => b.gigId !== null)) {
      for (const g of this.db.prepare('SELECT id, offers, posted_at AS postedAt FROM gigs').all() as { id: number; offers: number | null; postedAt: string | null }[]) gigInfo.set(g.id, g);
    }
    const competition = (b: Bid): string => {
      const o = gigInfo.get(b.gigId ?? -1)?.offers ?? null;
      return o === null ? COMP[3] : o < 10 ? COMP[0] : o <= 40 ? COMP[1] : COMP[2];
    };
    const speed = (b: Bid): string => {
      const posted = gigInfo.get(b.gigId ?? -1)?.postedAt;
      if (!posted) return SPEED[4];
      const hours = (Date.parse(b.createdAt) - Date.parse(posted)) / 3_600_000;
      if (!Number.isFinite(hours) || hours < 0) return SPEED[4];
      return hours <= 1 ? SPEED[0] : hours <= 6 ? SPEED[1] : hours <= 24 ? SPEED[2] : SPEED[3];
    };
    const BANDS = ['до 500', '500–1500', '1500–3000', 'от 3000'] as const;
    const band = (b: Bid): string => (b.price < 500 ? BANDS[0] : b.price < 1500 ? BANDS[1] : b.price < 3000 ? BANDS[2] : BANDS[3]);
    return {
      totals: {
        sent: all.length,
        replied: all.filter(worked).length,
        chosen: all.filter((b) => b.status === 'chosen' || b.status === 'won').length,
        lost: all.filter((b) => b.status === 'lost').length,
        waiting: all.filter((b) => b.status === 'sent').length,
      },
      byKind: group((b) => offerKindOf(gigs.get(b.gigId ?? -1) ?? { title: b.title, summary: '', category: '' })),
      byPrice: group(band, BANDS),
      byPlatform: group((b) => b.platform),
      byCompetition: group(competition, COMP),
      bySpeed: group(speed, SPEED),
      insights: [],
    };
  }

  /** Outcomes with plain sentences drawn from them (said only when enough offers are behind a number). */
  outcomesWithInsights(): BidOutcomes {
    const o = this.outcomes();
    const decided = o.totals.chosen + o.totals.lost;
    const out: string[] = [];
    if (o.totals.sent >= 5) {
      const answered = decided;
      out.push(
        o.totals.chosen === 0
          ? `Из ${o.totals.sent} оферт пока ни одну не выбрали, ответили на ${o.totals.replied} (отказ: ${o.totals.lost}, ждём: ${o.totals.waiting}). Это ещё не вывод: ответы на Useme идут неделями, а у нас нет реализованных заказов для клиентов, только демо.`
          : `Выбрали ${o.totals.chosen} из ${answered} решённых оферт (${Math.round((o.totals.chosen / Math.max(1, answered)) * 100)}%), ответили на ${o.totals.replied} из ${o.totals.sent}.`,
      );
    }
    // a client writing back is counted as the offer working: with no choices yet it is the only signal to learn from
    const rate = (r: BidOutcomeRow) => (r.sent > 0 ? r.replied / r.sent : 0);
    const pct = (r: BidOutcomeRow) => `${r.replied} из ${r.sent}`;
    const best = (rows: BidOutcomeRow[]) => [...rows].filter((r) => r.sent >= 8 && r.replied > 0 && r.key !== 'неизвестно').sort((a, b) => rate(b) - rate(a))[0];
    const bk = best(o.byKind);
    if (bk) out.push(`Лучше всего отвечают на «${bk.key}»: ${pct(bk)}.`);
    const bp = best(o.byPrice);
    if (bp) out.push(`По цене лучше всего отвечают в диапазоне ${bp.key} zł: ${pct(bp)}.`);
    const fast = o.bySpeed.find((r) => r.key === 'в первый час');
    const slow = o.bySpeed.find((r) => r.key === 'позже');
    if (fast && slow && fast.sent >= 3 && slow.sent >= 3 && fast.replied + slow.replied > 0) out.push(`Оферты в первый час: ответили ${pct(fast)}; позже суток: ${pct(slow)}.`);
    const crowd = o.byCompetition.find((r) => r.key === 'больше 40');
    if (crowd && crowd.sent >= 4 && crowd.replied === 0) out.push(`В заказы, где уже больше 40 оферт, мы отправили ${crowd.sent} раз и ни разу не получили ответа: шанс там низкий, лучше искать, где конкурентов меньше.`);
    const said = this.list().filter((b) => b.answer);
    const samples = said.filter((b) => b.answer === 'sample').length;
    if (samples) out.push(`Попросили пробу: ${samples}.`);
    const whys = said.filter((b) => b.answer === 'refused' && b.answerWhy).slice(0, 3);
    if (whys.length) out.push(`Почему отказали: ${whys.map((b) => `«${b.answerWhy}»`).join('; ')}.`);
    const stale = this.list(['sent']).filter((b) => (b.waitingDays ?? 0) >= 14).length;
    if (stale > 0) out.push(`Ждут ответа больше двух недель: ${stale}. Скорее всего заказчик выбрал другого: проверь и поставь «отказ», чтобы статистика была честной.`);
    return { ...o, insights: out };
  }

  private closedLook: Promise<ClosedCheck> | null = null;

  /**
   * Looks at the public page of every waiting Useme offer's order (`sent` only: «выбрали нас» is never touched).
   * - listing deadline passed → «отказ» at once;
   * - page gone (404/410) → «отказ» only when it is still gone GONE_CONFIRM_HOURS later: an offer of December was ended
   *   by one 404 while its order waited for moderation, and Useme still had it open three weeks later;
   * - the order stopped taking offers (its «Dodaj ofertę» link is gone, see useme-page.ts) → «отказ» only when a
   *   second look at least CLOSED_CONFIRM_HOURS later sees the same: a client who edits an order can send it back to
   *   moderation for a while, and one odd page must not end an offer;
   * - Useme/Cloudflare refusing a page stops the look at once (knocking on would only prolong the block);
   * - nearly every order closed at once means Useme more likely changed its page: nothing is marked then.
   * Pages are opened one by one with a pause (several seconds; a burst of requests got this computer blocked on).
   * A look already running is shared instead of starting a second one.
   */
  checkClosed(pace: 'background' | 'manual' = 'background'): Promise<ClosedCheck> {
    this.closedLook ??= this.lookAtClosed(pace).finally(() => {
      this.closedLook = null;
    });
    return this.closedLook;
  }

  private async lookAtClosed(pace: 'background' | 'manual'): Promise<ClosedCheck> {
    const rows = this.db
      .prepare("SELECT id, title, url, closed_seen_at AS closedSeenAt FROM bids WHERE platform = 'useme' AND status = 'sent' AND url LIKE '%/jobs/%' ORDER BY id")
      .all() as { id: number; title: string; url: string; closedSeenAt: string | null }[];
    const result: ClosedCheck = { checked: 0, failed: 0, closed: [], pending: 0, stopped: false, walled: false, suspicious: false };
    const today = this.today();
    const seenClosed: { row: (typeof rows)[number]; reason: 'removed' | 'closed' }[] = [];
    let open = 0;
    const setSeen = this.db.prepare('UPDATE bids SET closed_seen_at = ? WHERE id = ?');
    const markLost = (row: { id: number; title: string }, reason: ClosedReason) => {
      const why = reason === 'removed' ? 'заказ снят с площадки' : reason === 'expired' ? 'срок заказа на Useme истёк' : 'заказ на Useme закрыт, оферты больше не принимаются';
      this.markLost(this.get(row.id), `${why} (автопроверка)`);
      result.closed.push({ id: row.id, title: row.title, reason });
    };
    const pause = () => (pace === 'manual' ? 3_000 : 6_000) + Math.floor(Math.random() * 1_500);

    for (const [index, row] of rows.entries()) {
      if (index > 0) await this.deps.clock.wait(pause());
      let status: number;
      let html = '';
      let challenge = false;
      try {
        const response = await this.deps.http(row.url, { headers: { 'user-agent': FEED_UA }, signal: AbortSignal.timeout(20_000), redirect: 'follow' });
        status = response.status;
        if (status === 200 || status === 503 || status === 403) html = await response.text();
        else await response.body?.cancel().catch(() => undefined);
        challenge = status !== 200 && isChallenge(response, html);
      } catch (error) {
        result.failed += 1;
        this.deps.log.warn(`bids: could not look at ${row.url}`, error);
        continue;
      }
      if (status === 404 || status === 410) {
        result.checked += 1;
        seenClosed.push({ row, reason: 'removed' });
        continue;
      }
      if (challenge) {
        // the browser check: nothing was seen and nothing is marked; the look waits a day instead of failing
        result.walled = true;
        walled(this.deps, 'useme');
        this.deps.log.info(`bids: Useme shows Cloudflare's browser check (HTTP ${status}); the closed-order look waits a day`);
        break;
      }
      const page = status === 200 ? readUsemeJobPage(html, usemeJobId(row.url)) : null;
      if (status === 403 || status === 429 || page?.state === 'blocked' || (status === 503 && readUsemeJobPage(html).state === 'blocked')) {
        result.failed += 1;
        result.stopped = true;
        refused(this.deps, 'useme');
        this.deps.log.warn(`bids: Useme refused ${row.url} (HTTP ${status}); the closed-order look stops here`);
        break;
      }
      // a listing whose public deadline has passed is over, whatever else the page shows
      if (page?.validThrough && page.validThrough < today) {
        result.checked += 1;
        markLost(row, 'expired');
        continue;
      }
      if (!page || page.state === 'unknown') {
        result.failed += 1;
        continue;
      }
      result.checked += 1;
      if (page.state === 'closed') seenClosed.push({ row, reason: 'closed' });
      else {
        open += 1;
        if (row.closedSeenAt) setSeen.run(null, row.id);
      }
    }

    if (seenClosed.length >= 8 && seenClosed.length > 0.9 * (seenClosed.length + open)) {
      result.suspicious = true;
      return result;
    }
    const now = this.deps.clock.now().getTime();
    for (const { row, reason } of seenClosed) {
      const gap = (reason === 'removed' ? GONE_CONFIRM_HOURS : CLOSED_CONFIRM_HOURS) * 3_600_000;
      const first = row.closedSeenAt ? Date.parse(row.closedSeenAt) : Number.NaN;
      if (Number.isFinite(first) && now - first >= gap) markLost(row, reason);
      else {
        if (!row.closedSeenAt) setSeen.run(nowIso(this.deps.clock), row.id);
        result.pending += 1;
      }
    }
    return result;
  }

  /**
   * The closings Useme announced in the owner's account, pasted by him (see useme-notices.ts). A notice names the order
   * by its title only, so it counts for the one waiting offer with that title, sent no later than the day of the
   * closing. No such offer, or two of them: nothing is guessed, the title goes back to the owner. `ids` are offers he
   * or the Eye matched by hand (a client can rename an order).
   */
  closeByNotices(pasted: string, ids: readonly number[] = []): NoticesResult {
    const notices = readClosedNotices(pasted, this.today());
    const { closing, known, unknown } = this.matchNotices(notices);
    const result: NoticesResult = { notices: notices.length, closed: [], known, unknown, undo: [] };
    this.db.transaction(() => {
      for (const { id, on } of [...closing, ...ids.map((id) => ({ id, on: null }))]) {
        const bid = this.get(id);
        if (bid.status !== 'sent') continue;
        result.undo.push({ id, notes: bid.notes, followUpOn: bid.followUpOn });
        result.closed.push({ id, title: bid.title });
        this.markLost(bid, `заказ на Useme закрыт${on ? ` ${on}` : ''} (уведомление Useme)`);
      }
    })();
    return result;
  }

  private matchNotices(notices: readonly ClosedNotice[]): { closing: { id: number; on: DayKey | null }[]; known: number; unknown: string[] } {
    const byTitle = new Map<string, UsemeOffer[]>();
    const offers = this.usemeOffers();
    for (const o of offers) for (const key of new Set(o.titles.map(titleKey))) if (key) byTitle.set(key, [...(byTitle.get(key) ?? []), o]);
    const closing = new Map<number, DayKey | null>();
    let known = 0;
    const unknown: string[] = [];
    for (const { title, on } of notices) {
      const same = byTitle.get(titleKey(title)) ?? [];
      const waiting = same.filter((o) => o.status === 'sent' && !closing.has(o.id));
      // without a day, a finished offer under the same title may be the one the notice is about
      const fits = on ? waiting.filter((o) => o.sentOn <= on) : same.length === 1 ? waiting : [];
      if (fits.length === 1) closing.set(fits[0]!.id, on);
      else if (same.length > 0 && fits.length === 0 && (on || waiting.length === 0)) known += 1;
      else unknown.push(title);
    }
    return { closing: [...closing].map(([id, on]) => ({ id, on })), known, unknown };
  }

  /** Every Useme offer under each title it may be called by: its own and its order's. */
  private usemeOffers(): UsemeOffer[] {
    const orderTitle = hasTable(this.db, 'gigs') ? '(SELECT g.title FROM gigs g WHERE g.id = b.gig_id)' : 'NULL';
    const rows = this.db.prepare(`SELECT b.id, b.title, b.url, b.status, b.sent_on AS sentOn, ${orderTitle} AS orderTitle FROM bids b WHERE b.platform = 'useme'`).all() as {
      id: number;
      title: string;
      url: string;
      status: BidStatus;
      sentOn: DayKey;
      orderTitle: string | null;
    }[];
    return rows.map((r) => ({ id: r.id, status: r.status, sentOn: r.sentOn, number: usemeJobId(r.url), titles: [r.title, ...(r.orderTitle ? [r.orderTitle] : [])] }));
  }

  /**
   * What a letter of Useme (useme-mail.ts) closes: the payload for `bids.closed` and the offers it will end. Changes
   * nothing. Null: the letter is not about a closing.
   */
  mailClosings(mail: { subject: string; text: string; on: DayKey | null }): MailClosings | null {
    const offers = this.usemeOffers();
    const read = readClosedMail(mail, offers);
    if (!read) return null;
    const { closing, known, unknown } = this.matchNotices(read.notices);
    // the title comes first: a number or a second title in the letter may belong to another order it advertises
    const byName = closing.length > 0 || known > 0;
    const found = byName ? [] : offers.filter((o) => (read.byNumber.length ? read.byNumber : read.byTitle).includes(o.id));
    const waiting = found.filter((o) => o.status === 'sent');
    // two offers of one title, one of them finished: the letter may be about either; an order's number leaves no doubt
    const ids = waiting.length === 1 && (read.byNumber.length > 0 || found.length === 1) ? [waiting[0]!.id] : [];
    const settled = byName || ids.length > 0 || (found.length > 0 && waiting.length === 0);
    return {
      notices: read.notices.map((n) => `Zlecenie ${n.title} zostało zamknięte. ${n.on ?? ''}`.trim()).join('\n'),
      ids,
      titles: [...closing.map((c) => c.id), ...ids].map((id) => this.get(id).title),
      unknown: read.notices.length > 1 ? unknown : settled ? [] : [read.notices[0]?.title ?? mail.subject],
    };
  }

  /** Offers marked «отказ» whose orders Useme still lists as open: waiting again. Returns those that changed, as they were. */
  stillOpen(ids: readonly number[]): ClosedUndo[] {
    const lost = ids.map((id) => this.get(id)).filter((b) => b.status === 'lost');
    for (const b of lost) this.update(b.id, { status: 'sent', notes: `${b.notes}${b.notes ? ' | ' : ''}${this.today()}: на Useme заказ открыт, снова ждём` });
    return lost.map((b) => ({ id: b.id, notes: b.notes, followUpOn: null }));
  }

  /** Puts offers closed by mistake back to waiting, as they were. Returns how many were still closed. */
  reopen(undo: readonly ClosedUndo[]): number {
    let back = 0;
    for (const { id, notes, followUpOn } of undo) {
      if (this.find(id)?.status !== 'lost') continue;
      this.update(id, { status: 'sent', notes, followUpOn });
      back += 1;
    }
    return back;
  }

  private markLost(bid: Bid, why: string): void {
    this.update(bid.id, { status: 'lost', notes: `${bid.notes}${bid.notes ? ' | ' : ''}${this.today()}: ${why}` });
    this.db.prepare('UPDATE bids SET closed_seen_at = NULL WHERE id = ?').run(bid.id);
  }

  /**
   * Links the offers that were saved before offers knew their order: the number at the end of the offer's Useme address (`/jobs/some-title,146658/`) is the order's number on the board.
   * Safe to repeat; an offer whose order has left the board stays unlinked.
   */
  linkGigs(): number {
    if (!hasTable(this.db, 'gigs')) return 0;
    const rows = this.db.prepare("SELECT id, url FROM bids WHERE gig_id IS NULL AND platform = 'useme' AND url LIKE '%/jobs/%'").all() as { id: number; url: string }[];
    const find = this.db.prepare("SELECT id FROM gigs WHERE source = 'useme' AND ext_id = ?");
    const set = this.db.prepare('UPDATE bids SET gig_id = ? WHERE id = ?');
    let linked = 0;
    for (const row of rows) {
      const ext = /([0-9]{5,})\/?(?:[?#].*)?$/.exec(row.url)?.[1];
      const gig = ext ? (find.get(ext) as { id: number } | undefined) : undefined;
      if (gig) {
        set.run(gig.id, row.id);
        linked += 1;
      }
    }
    return linked;
  }

  summary(): BidSummary {
    const all = this.list();
    const net = (bids: Bid[]) => Math.round(bids.reduce((sum, b) => sum + (b.netEstimate ?? 0), 0));
    return {
      waiting: all.filter((b) => b.status === 'sent').length,
      silent: this.silent().length,
      waitingNet: net(all.filter((b) => b.status === 'sent' || b.status === 'chosen')),
      wonNet: net(all.filter((b) => b.status === 'won')),
    };
  }
}
