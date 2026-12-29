import { nowIso, type Clock } from '@main/core/clock';
import type { Db } from '@main/db/connection';
import { hasTable } from '@main/db/util';
import { DeskError } from '@shared/ipc';
import type { GigVerdict, GigVerdictStats, JudgedOrder } from './contract';
import { scoreGig } from './sources';

/**
 * Orders judged by a terminal (29.12). Useme shows its orders to a browser only, so a terminal reads them in the owner's
 * browser and writes down here what it thought of each one; the owner answers yes or no, and his answers with their
 * reasons are read before the next orders are judged. Nothing here is sent anywhere.
 */
interface VerdictRow {
  gig_id: number;
  fit: number;
  why: string;
  price: number | null;
  days: number | null;
  judged_at: string;
  answer: GigVerdict['answer'];
  answer_why: string;
  answered_at: string | null;
}

const toVerdict = (r: VerdictRow): GigVerdict => ({
  fit: r.fit === 1,
  why: r.why,
  price: r.price,
  days: r.days,
  judgedAt: r.judged_at,
  answer: r.answer,
  answerWhy: r.answer_why,
  answeredAt: r.answered_at,
});

/** What an action changed, to put it back: the verdict and the order as they were (null = there was none). */
export interface VerdictUndo {
  gigId: number;
  verdict: VerdictRow | null;
  gig: { status: string; budget: string; summary: string; company: string; offers: number | null; posted_at: string | null } | null;
}

/** Where an order lives: Useme by the number at the end of its address, any other board by its host and address. */
export function orderKey(url: string): { source: string; extId: string } {
  const u = new URL(url);
  const host = u.hostname.replace(/^www\./, '');
  const useme = /([0-9]{5,})\/?$/.exec(u.pathname)?.[1];
  return host === 'useme.com' && useme ? { source: 'useme', extId: useme } : { source: host, extId: `${host}${u.pathname.replace(/\/+$/, '')}${u.search}` };
}

export class GigVerdicts {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
  ) {}

  private row(gigId: number): VerdictRow | null {
    return (this.db.prepare('SELECT * FROM gig_verdicts WHERE gig_id = ?').get(gigId) as VerdictRow | undefined) ?? null;
  }

  private gigState(gigId: number): VerdictUndo['gig'] {
    return (this.db.prepare('SELECT status, budget, summary, company, offers, posted_at FROM gigs WHERE id = ?').get(gigId) as VerdictUndo['gig'] | undefined) ?? null;
  }

  find(url: string): number | null {
    const k = orderKey(url);
    return (this.db.prepare('SELECT id FROM gigs WHERE source = ? AND ext_id = ?').get(k.source, k.extId) as { id: number } | undefined)?.id ?? null;
  }

  of(gigIds: readonly number[]): Map<number, GigVerdict> {
    if (!gigIds.length) return new Map();
    const rows = this.db.prepare(`SELECT * FROM gig_verdicts WHERE gig_id IN (${gigIds.map(() => '?').join(',')})`).all(...gigIds) as VerdictRow[];
    return new Map(rows.map((r) => [r.gig_id, toVerdict(r)]));
  }

  /** Writes down one read order; the owner's earlier answer on it stays. An order that does not suit leaves the new ones. */
  judge(o: JudgedOrder): VerdictUndo {
    const now = nowIso(this.clock);
    const key = orderKey(o.url);
    const had = this.find(o.url);
    const undo: VerdictUndo = { gigId: had ?? 0, verdict: had ? this.row(had) : null, gig: had ? this.gigState(had) : null };
    if (!had) {
      const r = this.db
        .prepare(
          `INSERT INTO gigs (source, ext_id, title, company, url, budget, summary, kind, score, posted_at, fetched_at, offers, category)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'request', ?, ?, ?, ?, '')`,
        )
        .run(key.source, key.extId, o.title, o.company, o.url, o.budget, o.summary, scoreGig(o.title, `${o.summary} ${o.company}`, 'request'), o.postedAt ?? null, now, o.offers ?? null);
      undo.gigId = Number(r.lastInsertRowid);
    } else {
      this.db
        .prepare(
          `UPDATE gigs SET budget = COALESCE(NULLIF(?, ''), budget), summary = COALESCE(NULLIF(?, ''), summary), company = COALESCE(NULLIF(?, ''), company),
             offers = COALESCE(?, offers), posted_at = COALESCE(?, posted_at) WHERE id = ?`,
        )
        .run(o.budget, o.summary, o.company, o.offers ?? null, o.postedAt ?? null, had);
    }
    this.db
      .prepare(
        `INSERT INTO gig_verdicts (gig_id, fit, why, price, days, judged_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(gig_id) DO UPDATE SET fit = excluded.fit, why = excluded.why, price = excluded.price, days = excluded.days, judged_at = excluded.judged_at`,
      )
      .run(undo.gigId, o.fit ? 1 : 0, o.why, o.price ?? null, o.days ?? null, now);
    if (!o.fit) this.db.prepare("UPDATE gigs SET status = 'skip' WHERE id = ? AND status = 'new'").run(undo.gigId);
    return undo;
  }

  /** The owner's yes or no on a judged order, with his reason. */
  answer(gigId: number, answer: 'yes' | 'no', why: string): VerdictUndo {
    const verdict = this.row(gigId);
    if (!verdict) throw new DeskError('NOT_FOUND', `заказ ${gigId} ещё не разобран`);
    const undo: VerdictUndo = { gigId, verdict, gig: this.gigState(gigId) };
    this.db.prepare('UPDATE gig_verdicts SET answer = ?, answer_why = ?, answered_at = ? WHERE gig_id = ?').run(answer, why, nowIso(this.clock), gigId);
    this.db.prepare("UPDATE gigs SET status = ? WHERE id = ? AND status <> 'applied'").run(answer === 'yes' ? 'saved' : 'skip', gigId);
    return undo;
  }

  /** A judged order that already has our offer waits for nobody's word. */
  markSent(): void {
    if (hasTable(this.db, 'bids')) this.db.prepare("UPDATE gigs SET status = 'applied' WHERE status <> 'applied' AND id IN (SELECT v.gig_id FROM gig_verdicts v JOIN bids b ON b.gig_id = v.gig_id)").run();
  }

  back(u: VerdictUndo): void {
    this.db.prepare('DELETE FROM gig_verdicts WHERE gig_id = ?').run(u.gigId);
    if (!u.gig) {
      if (hasTable(this.db, 'bids')) this.db.prepare('UPDATE bids SET gig_id = NULL WHERE gig_id = ?').run(u.gigId);
      this.db.prepare('DELETE FROM gigs WHERE id = ?').run(u.gigId);
    }
    else this.db.prepare('UPDATE gigs SET status = @status, budget = @budget, summary = @summary, company = @company, offers = @offers, posted_at = @posted_at WHERE id = @id').run({ ...u.gig, id: u.gigId });
    if (u.verdict)
      this.db
        .prepare(
          `INSERT INTO gig_verdicts (gig_id, fit, why, price, days, judged_at, answer, answer_why, answered_at)
           VALUES (@gig_id, @fit, @why, @price, @days, @judged_at, @answer, @answer_why, @answered_at)`,
        )
        .run(u.verdict);
  }

  /** From read orders to answers: how many suited, what the owner said, how many offers went and how many were answered. */
  stats(): GigVerdictStats {
    const bids = hasTable(this.db, 'bids');
    return this.db
      .prepare(
        `SELECT COUNT(*) AS judged, COALESCE(SUM(v.fit), 0) AS fit, COALESCE(SUM(v.answer = 'yes'), 0) AS yes, COALESCE(SUM(v.answer = 'no'), 0) AS no,
           COALESCE(SUM(v.fit = 1 AND v.answer = '' AND g.status IN ('new', 'saved')), 0) AS waiting,
           ${bids ? 'COALESCE(SUM(EXISTS (SELECT 1 FROM bids b WHERE b.gig_id = v.gig_id)), 0)' : '0'} AS sent,
           ${bids ? "COALESCE(SUM(EXISTS (SELECT 1 FROM bids b WHERE b.gig_id = v.gig_id AND (b.replied_on IS NOT NULL OR b.status IN ('chosen', 'won')))), 0)" : '0'} AS replied
         FROM gig_verdicts v JOIN gigs g ON g.id = v.gig_id`,
      )
      .get() as GigVerdictStats;
  }
}
