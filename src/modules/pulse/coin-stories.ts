/**
 * What became of every coin: the price story of its first day, whether its pool was still there a day later, and the
 * strategies tried on all of it (the replay). The collector (service.ts) says when each is read.
 */
import { nowIso } from '@main/core/clock';
import type { AppContext } from '@main/core/context';
import type { Db } from '@main/db/connection';
import { cleanCandles, packCandles, type BacktestReport } from './backtest';
import type { PulseEvent, PulseHistory } from './contract';
import { FATE, fateOf, reservesOf } from './fate';
import { runBacktestsSoft } from './history-cache';
import type { PaperDesk } from './paper';
import { RISK } from './risk';
import { GT, parseOhlcv, type Candle } from './sources';

/** price stories read per minute: GeckoTerminal answers 429 to bursts long before its published limit */
const HISTORY_PER_TICK = 6;
const HISTORY_GAP_MS = 2_500;
/** a coin's story is read at these ages, hours: early for a first verdict, then its whole first day */
const HISTORY_AT_H = [2, 24];
/**
 * coins worth a story: checked, followed, or traded at least this much in a day. The same floor as a live entry's
 * volume: a higher one kept only the coins that went on to trade, so early entries looked better than they are.
 */
const HISTORY_MIN_VOL24 = 1_000;
/** stories older than this are dropped (the replay's verdicts stay in pulse_backtests) */
const HISTORY_KEEP_MS = 30 * 86_400_000;
const STEP_MS = 5 * 60_000;

/** What this part takes from its service. */
interface Collector {
  paper: PaperDesk;
  get: (url: string) => Promise<Response>;
  event: (source: string, kind: PulseEvent['kind'], text: string) => void;
}

export class CoinStories {
  private readonly db: Db;

  constructor(
    private readonly ctx: AppContext,
    private readonly of: Collector,
  ) {
    this.db = ctx.db;
  }

  private now(): string {
    return nowIso(this.ctx.clock);
  }
  private nowMs(): number {
    return this.ctx.clock.now().getTime();
  }

  /**
   * The price story of coins that traded: 5-minute candles of their first day (GeckoTerminal OHLCV), read at 2, 8 and
   * 24 hours of age, a few pools a minute. A pool the source does not know is noted as read, so the queue moves on.
   */
  async readCandles(): Promise<number> {
    const now = this.nowMs();
    const iso = (ms: number) => new Date(ms).toISOString();
    const [a, c] = HISTORY_AT_H.map((h) => iso(now - h * 3_600_000));
    const due = this.db
      .prepare(
        `SELECT t.id, t.pool, COALESCE(t.created_at, t.first_seen_at) AS born, t.mcap_usd, t.price_usd
         FROM pulse_tokens t LEFT JOIN pulse_candles k ON k.token_id = t.id
         WHERE t.pool <> '' AND (t.checklist IS NOT NULL OR t.tracked = 1 OR COALESCE(t.vol_h24, 0) >= ?)
           AND COALESCE(t.created_at, t.first_seen_at) >= ?
           AND ((k.token_id IS NULL AND COALESCE(t.created_at, t.first_seen_at) <= ?)
             OR (k.covers_h < ? AND COALESCE(t.created_at, t.first_seen_at) <= ?))
         ORDER BY (k.token_id IS NULL) DESC, born ASC LIMIT ?`,
      )
      .all(HISTORY_MIN_VOL24, iso(now - 72 * 3_600_000), a, HISTORY_AT_H[1], c, HISTORY_PER_TICK) as {
      id: number;
      pool: string;
      born: string;
      mcap_usd: number | null;
      price_usd: number | null;
    }[];
    let n = 0;
    for (const [i, d] of due.entries()) {
      if (i) await this.ctx.clock.wait(HISTORY_GAP_MS);
      const born = new Date(d.born).getTime();
      const end = Math.min(now, born + 24 * 3_600_000);
      const limit = Math.min(1000, Math.ceil((end - born) / STEP_MS) + 3);
      const res = await this.of.get(`${GT}/pools/${d.pool}/ohlcv/minute?aggregate=5&limit=${limit}&currency=usd&before_timestamp=${Math.floor(end / 1000) + 300}`);
      if (res.status === 404) {
        this.save(d.id, born, born + 24 * 3_600_000, [], null);
        continue;
      }
      // too many requests: not a failure, the queue simply waits for the next minute
      if (res.status === 429) break;
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      // prints nobody could trade at are cut off here too, so the global picture (×2, ×5) is not flattered by them
      const candles = cleanCandles(parseOhlcv(await res.json()).filter((x) => x.t >= born - STEP_MS && x.t <= end));
      this.save(d.id, born, end, candles, d.mcap_usd && d.price_usd ? d.mcap_usd / d.price_usd : null);
      n++;
    }
    return n;
  }

  /**
   * The fate of the history's coins: a day after the launch, is the pool still there? Candles end silently when
   * the liquidity is pulled, so without this the backtest sold drained coins at their last price. 30 coins a minute,
   * oldest first: the backlog of the history is asked in about half a day, then each new coin a day after its launch.
   */
  async readFates(): Promise<number> {
    const ripe = new Date(this.nowMs() - FATE.afterMs).toISOString();
    const due = this.db
      .prepare(
        `SELECT c.token_id AS id, t.pool, (SELECT MAX(liquidity_usd) FROM pulse_snapshots s WHERE s.token_id = c.token_id) AS peak, t.liquidity_usd AS last
         FROM pulse_candles c JOIN pulse_tokens t ON t.id = c.token_id
         WHERE c.fate_at IS NULL AND c.candles >= 1 AND t.pool <> '' AND c.born_at <= ? ORDER BY c.born_at LIMIT ?`,
      )
      .all(ripe, FATE.perTick) as { id: number; pool: string; peak: number | null; last: number | null }[];
    const save = this.db.prepare('UPDATE pulse_candles SET fate = ?, fate_liq = ?, fate_at = ? WHERE token_id = ?');
    let n = 0;
    for (let i = 0; i < due.length; i += 30) {
      const batch = due.slice(i, i + 30);
      const url = `${GT}/pools/multi/${batch.map((d) => d.pool).join(',')}`;
      let res = await this.of.get(url);
      // too many requests (the candles share the limit): once more a little later, then the next tick
      if (res.status === 429) {
        await this.ctx.clock.wait(FATE.retryMs);
        res = await this.of.get(url);
      }
      if (res.status === 429) break;
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const reserves = reservesOf(await res.json());
      const at = this.now();
      for (const d of batch) {
        // the most it had before this answer: the snapshots' peak, or the last price list's value
        const peak = Math.max(d.peak ?? 0, d.last ?? 0) || null;
        const f = fateOf(reserves.get(d.pool), peak);
        save.run(f.fate, f.liq, at, d.id);
        n++;
      }
    }
    return n;
  }

  private save(id: number, born: number, end: number, candles: Candle[], supply: number | null): void {
    const { p0, data } = packCandles(candles, born);
    let max: number | null = null,
      min: number | null = null,
      last: number | null = null,
      peak: number | null = null;
    if (p0) {
      let hi = 0,
        lo = Number.POSITIVE_INFINITY,
        at = born;
      for (const x of candles) {
        if (x.h > hi) {
          hi = x.h;
          at = x.t;
        }
        lo = Math.min(lo, x.l);
      }
      const r = (v: number) => Math.round((v / p0) * 10_000) / 10_000;
      max = r(hi);
      min = r(lo);
      last = r(candles[candles.length - 1]!.c);
      peak = Math.max(0, Math.round((at - born) / 60_000));
    }
    this.db
      .prepare(
        `INSERT INTO pulse_candles (token_id, fetched_at, born_at, covers_h, step_min, p0, supply, data, candles, max_mult, min_mult, last_mult, peak_min)
         VALUES (?, ?, ?, ?, 5, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(token_id) DO UPDATE SET fetched_at = excluded.fetched_at, covers_h = excluded.covers_h, p0 = excluded.p0, supply = COALESCE(excluded.supply, pulse_candles.supply),
           data = excluded.data, candles = excluded.candles, max_mult = excluded.max_mult, min_mult = excluded.min_mult, last_mult = excluded.last_mult, peak_min = excluded.peak_min`,
      )
      .run(id, this.now(), new Date(born).toISOString(), Math.round(((end - born) / 3_600_000) * 100) / 100, p0, supply, data, candles.length, max, min, last, peak);
  }

  /** Stories past their age go. */
  forget(): void {
    this.db.prepare('DELETE FROM pulse_candles WHERE born_at < ?').run(new Date(this.nowMs() - HISTORY_KEEP_MS).toISOString());
  }

  /** Every strategy over the whole history now; the report is kept (the last ones show how verdicts move). */
  async runBacktest(): Promise<BacktestReport> {
    const a = this.of.paper.account();
    const sol = this.db.prepare('SELECT sol_usd FROM pulse_macro WHERE sol_usd IS NOT NULL ORDER BY at DESC LIMIT 1').get() as { sol_usd: number } | undefined;
    const report = await runBacktestsSoft(this.db, { now: this.ctx.clock.now(), solUsd: sol?.sol_usd ?? null, fr: { feePct: a.feePct, haircutPct: a.haircutPct, prioritySol: a.prioritySol } });
    this.db.prepare('INSERT INTO pulse_backtests (at, tokens, report) VALUES (?, ?, ?)').run(report.at, report.tokens, JSON.stringify(report));
    this.db.prepare('DELETE FROM pulse_backtests WHERE id <= (SELECT id FROM pulse_backtests ORDER BY id DESC LIMIT 1 OFFSET 60)').run();
    if (report.tokens) {
      const best = report.strategies.filter((s) => !s.baseline && s.trades >= 5).sort((x, y) => (y.stats.expectancySol ?? -1e9) - (x.stats.expectancySol ?? -1e9))[0];
      const e = best?.stats.expectancySol ?? null;
      this.of.event('backtest', 'check', `проверка стратегий на ${report.tokens} монетах${best && e !== null ? ` · лучшая по средней сделке: ${best.name} ${e > 0 ? '+' : ''}${e} SOL` : ' · сделок пока мало'}`);
    }
    return report;
  }

  lastBacktest(): BacktestReport | null {
    const r = this.db.prepare('SELECT report FROM pulse_backtests ORDER BY id DESC LIMIT 1').get() as { report: string } | undefined;
    if (!r) return null;
    try {
      return JSON.parse(r.report) as BacktestReport;
    } catch {
      return null;
    }
  }

  board(): PulseHistory {
    const now = this.nowMs();
    const c = this.db.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(candles), 0) AS candles, MIN(born_at) AS oldest FROM pulse_candles WHERE candles > 0').get() as { n: number; candles: number; oldest: string | null };
    const waiting = this.db
      .prepare(
        `SELECT COUNT(*) AS n FROM pulse_tokens t LEFT JOIN pulse_candles k ON k.token_id = t.id
         WHERE k.token_id IS NULL AND t.pool <> '' AND (t.checklist IS NOT NULL OR t.tracked = 1 OR COALESCE(t.vol_h24, 0) >= ?) AND COALESCE(t.created_at, t.first_seen_at) >= ?`,
      )
      .get(HISTORY_MIN_VOL24, new Date(now - 72 * 3_600_000).toISOString()) as { n: number };
    const runs = this.db.prepare('SELECT at, tokens FROM pulse_backtests ORDER BY id DESC LIMIT 12').all() as { at: string; tokens: number }[];
    return { report: this.lastBacktest(), coverage: { tokens: c.n, candles: c.candles, waiting: waiting.n, oldest: c.oldest, readAtH: HISTORY_AT_H }, runs, risk: RISK };
  }
}
