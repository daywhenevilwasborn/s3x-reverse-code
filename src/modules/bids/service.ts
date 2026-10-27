import { addDays, toDayKey, type DayKey } from '@shared/dates';
import { DeskError } from '@shared/ipc';
import { usemePayout } from '@shared/payout';
import { nowIso } from '@main/core/clock';
import type { AppContext } from '@main/core/context';
import { defined, hasTable } from '@main/db/util';
import { offerKindOf } from '@modules/gigs/offer';
import { SILENT_AFTER_DAYS, type BidOutcomeRow, type BidOutcomes, type Bid, type BidCreate, type BidPatch, type BidStatus, type BidSummary } from './contract';

type Deps = Pick<AppContext, 'db' | 'clock' | 'activity'>;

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
  created_at: string;
  updated_at: string;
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
        `INSERT INTO bids (platform, title, client, url, price, currency, days, sent_on, status, followup_on, notes, gig_id, created_at, updated_at)
         VALUES (@platform, @title, @client, @url, @price, @currency, @days, @sentOn, @status, @followUpOn, @notes, @gigId, @now, @now)`,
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
    // a bid that is no longer waiting has nothing to follow up
    const followUpOn = next.status === 'sent' ? next.followUpOn : null;
    this.db
      .prepare(
        `UPDATE bids SET platform = @platform, title = @title, client = @client, url = @url, price = @price, currency = @currency,
           days = @days, sent_on = @sentOn, status = @status, followup_on = @followUpOn, notes = @notes, updated_at = @now WHERE id = @id`,
      )
      .run({ id, platform: next.platform, title: next.title, client: next.client, url: next.url, price: next.price, currency: next.currency, days: next.days, sentOn: next.sentOn, status: next.status, followUpOn, notes: next.notes, now: nowIso(this.deps.clock) });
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
    const group = (keyOf: (b: Bid) => string, order?: readonly string[]): BidOutcomeRow[] => {
      const rows = new Map<string, BidOutcomeRow>();
      for (const b of all) {
        const key = keyOf(b);
        const row = rows.get(key) ?? { key, sent: 0, chosen: 0, lost: 0 };
        row.sent += 1;
        if (b.status === 'chosen' || b.status === 'won') row.chosen += 1;
        if (b.status === 'lost') row.lost += 1;
        rows.set(key, row);
      }
      return [...rows.values()].sort((a, b) => (order ? order.indexOf(a.key) - order.indexOf(b.key) : b.sent - a.sent || a.key.localeCompare(b.key)));
    };
    const BANDS = ['до 500', '500–1500', '1500–3000', 'от 3000'] as const;
    const band = (b: Bid): string => (b.price < 500 ? BANDS[0] : b.price < 1500 ? BANDS[1] : b.price < 3000 ? BANDS[2] : BANDS[3]);
    return {
      totals: {
        sent: all.length,
        chosen: all.filter((b) => b.status === 'chosen' || b.status === 'won').length,
        lost: all.filter((b) => b.status === 'lost').length,
        waiting: all.filter((b) => b.status === 'sent').length,
      },
      byKind: group((b) => offerKindOf(gigs.get(b.gigId ?? -1) ?? { title: b.title, summary: '', category: '' })),
      byPrice: group(band, BANDS),
      byPlatform: group((b) => b.platform),
    };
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
