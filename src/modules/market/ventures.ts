import type { AppContext } from '@main/core/context';
import { hasTable } from '@main/db/util';
import { DeskError } from '@shared/ipc';
import { addDays, toDayKey, type DayKey } from '@shared/dates';
import type { ChannelTruth, VentureBoard, VentureCell, VentureExperiment, VentureOpportunity, VentureStats } from './contract';

/**
 * Opportunity → Experiment → Business cell (23.12). REVERSE looks at the requests of its own market (the Useme jobs the
 * gig feed read) and at what its own offers got back, and finds the kinds of work that keep coming, with their budget and
 * how many others compete for each. The owner picks one and tests it on a small budget: so many offers, so many days. A
 * paid order confirms it and the kind of work becomes a line of its own; no answer refutes it, and the record says so
 * plainly instead of keeping a nice idea alive. Nothing here sends anything: the offers of an experiment go out as every
 * offer does, after the owner's «yes».
 *
 * The families are kinds of work REVERSE can deliver, each told by the words of the request. Their names, who they are
 * for and what is not known about them are the screen's (VenturesView.tsx); the code keeps only how to recognise them.
 */
export const FAMILIES: readonly { key: string; match: RegExp; cats?: RegExp }[] = [
  { key: 'ai-assistant', match: /chat ?bot|czat ?bot|asystent\w* (?:ai|głosow|wirtualn\w* ai)|ai asystent|voice ?bot|bot\w* (?:na|do|dla) (?:stron|messeng|whatsapp|klient|instagram)/i },
  { key: 'automation', match: /\bn8n\b|make\.com|\bzapier\b|automatyzac|automatyzow|zautomatyz|integracj\w* (?:system|api|crm)/i },
  { key: 'ai-in-process', match: /\bAI\b|sztuczn\w* inteligenc|\bGPT\b|chat ?gpt|\bLLM\b|openai|\bagent\w* (?:ai|sztuczn)/i },
  { key: 'marketplace', match: /allegro|baselinker|\bxml\b|hurtowni|feed\w* produkt|integracj\w* (?:sklep|z allegro|z hurtowni)/i },
  { key: 'ai-seo', match: /\bseo\b|pozycjonow|widoczno\w* w (?:google|chat ?gpt|ai|wyszukiwar)|ai overview/i },
  { key: 'landing', match: /landing|one[ -]?page|wizytówk|strona (?:firmowa|internetowa|www)/i, cats: /Strony internetowe/i },
  { key: 'shop', match: /sklep\w* (?:internetow|online|www)|shopify|prestashop|woocommerce|shoper/i },
  { key: 'wp-care', match: /wordpress|elementor|wtyczk|\bdivi\b|poprawk\w* (?:na )?stron|aktualizac\w* stron/i },
  { key: 'webapp', match: /aplikacj\w* (?:web|internetow|przeglądark)|panel\w* (?:admin|klient)|system\w* (?:rezerwac|zarządz)|\bcrm\b|dashboard|\bsaas\b|\bmvp\b/i },
  { key: 'human-to-auto', match: /./, cats: /Wirtualna asystentura|Obsługa klienta|Sprzedaż i obsługa sprzedaży|Telemarketing/i },
];

/** the window the requests are counted in */
export const WINDOW_DAYS = 90;
/** fewer requests than this in the window: the numbers are shown, the verdict «мало данных» stands next to them */
export const FEW = 8;
/** an experiment's default size */
export const DEFAULTS = { offers: 10, hours: 8, days: 21 } as const;

export interface GigRow {
  id: number;
  title: string;
  summary: string;
  category: string;
  budget: string;
  offers: number;
  fetched_at: string;
}
export interface BidRow {
  gig_id: number | null;
  /** the request's title as the bid recorded it: the only trace of a request the feed never read */
  title: string;
  status: string;
  price: number | null;
  sent_on: string | null;
  created_at: string;
  replied_on: string | null;
}

/** «3000,00 PLN» → 3000; another currency or no number → null. */
export function budgetOf(text: string): number | null {
  if (!text || (/[A-Z]{3}/.test(text) && !/PLN|zł/i.test(text))) return null;
  const m = /(\d[\d\s]*)(?:[.,]\d+)?/.exec(text);
  const n = m ? Number(m[1]!.replace(/\s/g, '')) : NaN;
  return Number.isFinite(n) && n > 0 ? n : null;
}

const median = (xs: number[]): number | null => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : Math.round((s[mid - 1]! + s[mid]!) / 2);
};

export const inFamily = (key: string, g: Pick<GigRow, 'title' | 'summary' | 'category'>): boolean => {
  const f = FAMILIES.find((x) => x.key === key);
  if (!f) return false;
  if (f.cats && !f.cats.test(g.category)) return false;
  return f.match.test(`${g.title} ${g.summary}`);
};

/**
 * Whether one of our offers belongs to the family: by its request when the feed read that request, else by the
 * request's title the bid kept. Since 19.12 the Useme feed stands behind a wall, and the offers sent from the browser
 * have no request row (23.12: 45 of 291, among them the first offer of the Allegro experiment, which counted 0).
 * A family told by its category alone (no words of its own) cannot be told from a title.
 */
export function bidIn(key: string, b: Pick<BidRow, 'gig_id' | 'title'>, ids: ReadonlySet<number>): boolean {
  if (b.gig_id !== null) return ids.has(b.gig_id);
  const f = FAMILIES.find((x) => x.key === key);
  if (!f || (f.cats && f.match.source === '.')) return false;
  return f.match.test(b.title);
}

/** A bid «answered»: the client wrote back or chose it. */
const answered = (b: BidRow): boolean => Boolean(b.replied_on) || b.status === 'chosen' || b.status === 'won';

/** The numbers of one family over the window: demand, budget, competition, and what our own offers got. */
export function statsOf(key: string, gigs: readonly GigRow[], bids: readonly BidRow[], now: Date): VentureStats {
  const since = new Date(now.getTime() - WINDOW_DAYS * 86_400_000).toISOString();
  const mine = gigs.filter((g) => inFamily(key, g));
  const recent = mine.filter((g) => g.fetched_at >= since);
  const ids = new Set(mine.map((g) => g.id));
  const ours = bids.filter((b) => bidIn(key, b, ids));
  const budgets = recent.map((g) => budgetOf(g.budget)).filter((x): x is number => x !== null);
  const offers = recent.map((g) => g.offers).filter((x) => x > 0);
  const firstSeen = recent.reduce<string | null>((a, g) => (a === null || g.fetched_at < a ? g.fetched_at : a), null);
  // a month of the window, or less when the feed began later
  const spanDays = firstSeen ? Math.max(14, Math.min(WINDOW_DAYS, (now.getTime() - new Date(firstSeen).getTime()) / 86_400_000)) : WINDOW_DAYS;
  return {
    requests: recent.length,
    perMonth: Math.round((recent.length / spanDays) * 30 * 10) / 10,
    budget: median(budgets),
    budgets: budgets.length,
    competitors: median(offers),
    bids: ours.length,
    answered: ours.filter(answered).length,
    won: ours.filter((b) => b.status === 'won').length,
    lost: ours.filter((b) => b.status === 'lost' || b.status === 'withdrawn').length,
  };
}

/**
 * Rough demand per competitor: the zloty a month of this kind of work, divided by how many offers each request gets. A
 * family without its own budgets takes the market's median; it is a ranking, not a forecast.
 */
export const roomOf = (s: VentureStats, marketBudget: number): number => Math.round((s.perMonth * (s.budget ?? marketBudget)) / ((s.competitors ?? 20) + 1));

/** Of `n` tries none came through: the true share is most likely below 3/n (the rule of three, 95 %). */
export const upperBound = (hits: number, n: number): number | null => (n === 0 ? null : hits === 0 ? Math.min(1, 3 / n) : null);

/** What an experiment shows now, and the verdict once it has one: only a paid order confirms. */
export function judgeExperiment(e: { max_offers: number; ends_on: string }, offers: number, answers: number, won: number, today: DayKey): { status: VentureExperiment['status'] | null; verdict: string } {
  if (won > 0) return { status: 'confirmed', verdict: `платный заказ: ${won} из ${offers} оферт` };
  if (offers >= e.max_offers && answers === 0) return { status: 'refuted', verdict: `${offers} оферт, ни одного ответа: спрос на нас не подтвердился` };
  if (today > e.ends_on) return { status: 'refuted', verdict: `срок вышел: ${offers} оферт, ответов ${answers}, заказов 0` };
  return { status: null, verdict: '' };
}

interface ExpRow {
  id: number;
  family: string;
  hypothesis: string;
  max_offers: number;
  max_hours: number;
  starts_on: string;
  ends_on: string;
  status: VentureExperiment['status'];
  verdict: string;
  created_at: string;
  closed_at: string | null;
}
interface CellRow {
  id: number;
  family: string;
  experiment_id: number | null;
  offer: string;
  price: number | null;
  status: 'active' | 'closed';
  created_at: string;
  closed_at: string | null;
}

export class VenturesService {
  constructor(private readonly ctx: AppContext) {}

  private get db() {
    return this.ctx.db;
  }

  private now(): Date {
    return this.ctx.clock.now();
  }

  private gigs(): GigRow[] {
    if (!hasTable(this.db, 'gigs')) return [];
    return this.db
      .prepare("SELECT id, title, summary, COALESCE(category, '') AS category, COALESCE(budget, '') AS budget, COALESCE(offers, 0) AS offers, fetched_at FROM gigs WHERE source = 'useme'")
      .all() as GigRow[];
  }

  private bids(): BidRow[] {
    if (!hasTable(this.db, 'bids')) return [];
    return this.db.prepare("SELECT gig_id, COALESCE(title, '') AS title, status, price, sent_on, created_at, replied_on FROM bids").all() as BidRow[];
  }

  /** Useme offers and the first letters, as they stand: how many went, how many got an answer, how many an order. */
  private truth(bids: readonly BidRow[]): ChannelTruth[] {
    const closed = bids.filter((b) => ['won', 'lost', 'withdrawn'].includes(b.status));
    const won = bids.filter((b) => b.status === 'won').length;
    const out: ChannelTruth[] = [{ channel: 'useme', tries: bids.length, closed: closed.length, answered: bids.filter(answered).length, won, below: upperBound(won, closed.length) }];
    if (hasTable(this.db, 'leads')) {
      const r = this.db
        .prepare("SELECT COUNT(*) AS n, SUM(CASE WHEN status IN ('replied', 'call', 'won') THEN 1 ELSE 0 END) AS answered, SUM(CASE WHEN status = 'won' THEN 1 ELSE 0 END) AS won FROM leads WHERE last_contact_on IS NOT NULL")
        .get() as { n: number; answered: number | null; won: number | null };
      out.push({ channel: 'letters', tries: r.n, closed: r.n, answered: r.answered ?? 0, won: r.won ?? 0, below: upperBound(r.answered ?? 0, r.n) });
    }
    return out;
  }

  private experimentView(e: ExpRow, gigs: readonly GigRow[], bids: readonly BidRow[]): VentureExperiment {
    const ids = new Set(gigs.filter((g) => inFamily(e.family, g)).map((g) => g.id));
    const day = (b: BidRow) => (b.sent_on ?? b.created_at).slice(0, 10);
    const ours = bids.filter((b) => bidIn(e.family, b, ids) && day(b) >= e.starts_on && day(b) <= e.ends_on);
    return {
      id: e.id,
      family: e.family,
      hypothesis: e.hypothesis,
      maxOffers: e.max_offers,
      maxHours: e.max_hours,
      startsOn: e.starts_on,
      endsOn: e.ends_on,
      status: e.status,
      verdict: e.verdict,
      offers: ours.length,
      answered: ours.filter(answered).length,
      won: ours.filter((b) => b.status === 'won').length,
      closedAt: e.closed_at,
    };
  }

  board(): VentureBoard {
    const now = this.now();
    const gigs = this.gigs();
    const bids = this.bids();
    const decided = new Map(
      (hasTable(this.db, 'venture_opportunities') ? (this.db.prepare('SELECT family, status, note FROM venture_opportunities').all() as { family: string; status: string; note: string }[]) : []).map((r) => [r.family, r]),
    );
    const since = new Date(now.getTime() - WINDOW_DAYS * 86_400_000).toISOString();
    const marketBudget = median(gigs.filter((g) => g.fetched_at >= since).map((g) => budgetOf(g.budget)).filter((x): x is number => x !== null)) ?? 1000;
    const experiments = (this.db.prepare('SELECT * FROM venture_experiments ORDER BY id DESC').all() as ExpRow[]).map((e) => this.experimentView(e, gigs, bids));
    const opportunities: VentureOpportunity[] = FAMILIES.map((f) => {
      const stats = statsOf(f.key, gigs, bids, now);
      const d = decided.get(f.key);
      const running = experiments.some((e) => e.family === f.key && e.status === 'running');
      const status: VentureOpportunity['status'] = running ? 'testing' : ((d?.status as VentureOpportunity['status'] | undefined) ?? 'open');
      return { family: f.key, status, note: d?.note ?? '', stats, room: roomOf(stats, marketBudget), few: stats.requests < FEW, ourBelow: upperBound(stats.won, stats.won + stats.lost) };
    }).sort((a, b) => Number(a.status === 'dismissed') - Number(b.status === 'dismissed') || b.room - a.room);
    const cells = (this.db.prepare('SELECT * FROM venture_cells ORDER BY id DESC').all() as CellRow[]).map((c): VentureCell => {
      const ids = new Set(gigs.filter((g) => inFamily(c.family, g)).map((g) => g.id));
      const since = c.created_at.slice(0, 10);
      const ours = bids.filter((b) => bidIn(c.family, b, ids) && (b.sent_on ?? b.created_at).slice(0, 10) >= since);
      const won = ours.filter((b) => b.status === 'won');
      return { id: c.id, family: c.family, offer: c.offer, price: c.price, status: c.status, createdAt: c.created_at, closedAt: c.closed_at, offers: ours.length, won: won.length, revenue: won.reduce((s, b) => s + (b.price ?? 0), 0) };
    });
    const fresh = gigs.reduce<string | null>((a, g) => (a === null || g.fetched_at > a ? g.fetched_at : a), null);
    return { opportunities, experiments, cells, truth: this.truth(bids), dataUntil: fresh, wallSince: this.ctx.state.get('site.wall.useme') ?? null, windowDays: WINDOW_DAYS };
  }

  /** The owner's «yes» to a test: its hypothesis, how many offers and days at most. */
  start(input: { family: string; hypothesis: string; maxOffers: number; maxHours: number; days: number }): VentureBoard {
    if (!FAMILIES.some((f) => f.key === input.family)) throw new DeskError('VALIDATION', 'нет такой группы заказов');
    if (this.db.prepare("SELECT 1 FROM venture_experiments WHERE family = ? AND status = 'running'").get(input.family)) throw new DeskError('CONFLICT', 'эксперимент по этой группе уже идёт');
    const today = toDayKey(this.now());
    this.db
      .prepare('INSERT INTO venture_experiments (family, hypothesis, max_offers, max_hours, starts_on, ends_on, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(input.family, input.hypothesis.trim(), input.maxOffers, input.maxHours, today, addDays(today, input.days), this.now().toISOString());
    this.setStatus(input.family, 'testing');
    return this.board();
  }

  /** The owner stops a test before its end: the record keeps what it had shown so far. */
  stop(id: number): VentureBoard {
    const e = this.db.prepare('SELECT * FROM venture_experiments WHERE id = ?').get(id) as ExpRow | undefined;
    if (!e || e.status !== 'running') throw new DeskError('CONFLICT', 'эксперимент уже закончен');
    const v = this.experimentView(e, this.gigs(), this.bids());
    this.db.prepare("UPDATE venture_experiments SET status = 'stopped', verdict = ?, closed_at = ? WHERE id = ?").run(`остановлен тобой: ${v.offers} оферт, ответов ${v.answered}, заказов ${v.won}`, this.now().toISOString(), id);
    this.setStatus(e.family, 'open');
    return this.board();
  }

  /** Every running test against its limits, once a day: a paid order confirms it, silence or the end of the term refutes it. */
  settle(): number {
    if (!hasTable(this.db, 'venture_experiments')) return 0;
    const rows = this.db.prepare("SELECT * FROM venture_experiments WHERE status = 'running'").all() as ExpRow[];
    if (!rows.length) return 0;
    const gigs = this.gigs();
    const bids = this.bids();
    const today = toDayKey(this.now());
    let n = 0;
    for (const e of rows) {
      const v = this.experimentView(e, gigs, bids);
      const j = judgeExperiment(e, v.offers, v.answered, v.won, today);
      if (!j.status) continue;
      this.db.prepare('UPDATE venture_experiments SET status = ?, verdict = ?, closed_at = ? WHERE id = ?').run(j.status, j.verdict, this.now().toISOString(), e.id);
      this.setStatus(e.family, j.status === 'confirmed' ? 'open' : 'closed');
      n += 1;
    }
    return n;
  }

  /** A confirmed test becomes a line of work: its offer, its price (what the paid orders paid, the middle one). */
  makeCell(experimentId: number, offer: string): VentureBoard {
    const e = this.db.prepare('SELECT * FROM venture_experiments WHERE id = ?').get(experimentId) as ExpRow | undefined;
    if (!e || e.status !== 'confirmed') throw new DeskError('CONFLICT', 'направлением становится только эксперимент с оплаченным заказом');
    const gigs = this.gigs();
    const ids = new Set(gigs.filter((g) => inFamily(e.family, g)).map((g) => g.id));
    const paid = this.bids().filter((b) => bidIn(e.family, b, ids) && b.status === 'won' && b.price !== null).map((b) => b.price!);
    this.db.prepare('INSERT INTO venture_cells (family, experiment_id, offer, price, created_at) VALUES (?, ?, ?, ?, ?)').run(e.family, e.id, offer.trim() || e.hypothesis, median(paid), this.now().toISOString());
    this.setStatus(e.family, 'cell');
    return this.board();
  }

  closeCell(id: number): VentureBoard {
    const c = this.db.prepare('SELECT family FROM venture_cells WHERE id = ? AND status = ?').get(id, 'active') as { family: string } | undefined;
    if (!c) throw new DeskError('CONFLICT', 'направление уже закрыто');
    this.db.prepare("UPDATE venture_cells SET status = 'closed', closed_at = ? WHERE id = ?").run(this.now().toISOString(), id);
    this.setStatus(c.family, 'closed');
    return this.board();
  }

  /** «Не наше» and back: the owner's word on a family, kept with his note. */
  decide(family: string, status: 'open' | 'dismissed', note = ''): VentureBoard {
    if (!FAMILIES.some((f) => f.key === family)) throw new DeskError('VALIDATION', 'нет такой группы заказов');
    this.setStatus(family, status, note);
    return this.board();
  }

  private setStatus(family: string, status: string, note?: string): void {
    this.db
      .prepare('INSERT INTO venture_opportunities (family, status, note, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT (family) DO UPDATE SET status = excluded.status, note = CASE WHEN ? IS NULL THEN note ELSE excluded.note END, updated_at = excluded.updated_at')
      .run(family, status, note ?? '', this.now().toISOString(), note ?? null);
  }
}
