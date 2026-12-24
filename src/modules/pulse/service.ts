import { profiler } from '@main/core/profile';
import { FATE, fateOf, reservesOf } from './fate';
import { clustersStep } from './cluster';
import { collectAttention, collectBets, collectShips, collectSky, worldBoard, type WorldBoard } from './world';
import { cryptoBoard, cryptoForward, cryptoLabStep, type CryptoBoard } from './crypto';
import { cryptoDemoBoard, cryptoDemoStep, type CryptoDemoBoard } from './crypto-demo';
import { collectCandles, collectFunding, warmSeries } from './crypto-data';
import { walletsFind, walletsStep } from './wallets';
import { DeskError } from '@shared/ipc';
import type { AppContext } from '@main/core/context';
import { nowIso } from '@main/core/clock';
import type { Db } from '@main/db/connection';
import { checklist, redFlags, scoreOf, type DevHistory, type RuleResult } from './checklist';
import { PaperDesk } from './paper';
import { runBacktestsSoft } from './history-cache';
import { cleanCandles, packCandles, type BacktestReport, type Friction } from './backtest';
import { labBoard, labForward, labRejudge, labStep, type LabBoard, type LabStatus } from './lab';
import { type Family } from './lab-genome';
import { shadowStep } from './shadow';
import { autoTrade } from './live';
import { RISK } from './risk';
import type { PulseBoard, PulseDot, PulseEvent, PulseHistory, PulseMacro, PulseNews, PulseSource, PulseToken } from './contract';
import { LAUNCH, launchTurn, readLaunch, type LaunchShares } from './launch';
import {
  CG_GLOBAL_URL,
  DEXS,
  FNG_URL,
  GT,
  JUP_PRICE,
  NEWS_FEEDS,
  parseCgGlobal,
  parseDexListed,
  parseDexPairs,
  parseFng,
  parseGeckoPools,
  parseJupPrice,
  parseOhlcv,
  parseRss,
  parseRugcheck,
  RUGCHECK,
  SOL_MINT,
  type Candle,
  stageOf,
  type PoolInfo,
  type Stage,
} from './sources';

/**
 * The collector. Every source has its own pace, kept well under its free limit (GeckoTerminal ≈30 a minute,
 * DexScreener 60–300, rugcheck unpublished, so gently). The scheduler calls `tick` once a minute; a source runs when
 * its time has come. Everything read is written down — tokens, what happened to them after, news, the market — so the
 * office can later learn from history instead of from a feeling.
 */
interface SourceDef {
  id: string;
  label: string;
  everyMin: number;
  /** a faster pace while something is still missing (e.g. the first full fill), minutes */
  soonerMin?: (db: Db) => number | null;
}
export const SOURCES: SourceDef[] = [
  { id: 'gt-new', label: 'GeckoTerminal · новые пулы', everyMin: 1 },
  { id: 'gt-trending', label: 'GeckoTerminal · в тренде', everyMin: 3 },
  { id: 'dex-listed', label: 'DexScreener · профили и бусты', everyMin: 5 },
  { id: 'dex-refresh', label: 'DexScreener · цены токенов', everyMin: 1 },
  { id: 'rugcheck', label: 'Rugcheck · проверка токенов', everyMin: 1 },
  { id: 'dev-fill', label: 'Rugcheck · разработчики монет, проверенных до 05.12 (дозаполнение)', everyMin: 1 },
  { id: 'macro', label: 'Рынок · страх/жадность, капитализация, SOL', everyMin: 15 },
  { id: 'news', label: 'Новости · RSS', everyMin: 10 },
  { id: 'paper', label: 'Демо-счёт · оценка позиций и входы допущенных стратегий', everyMin: 1 },
  { id: 'history', label: 'GeckoTerminal · история цены (свечи)', everyMin: 1 },
  { id: 'clusters', label: 'Helius · кто пополнил крупных держателей новой монеты (связанные и свежие кошельки)', everyMin: 3 },
  { id: 'fate', label: 'GeckoTerminal · судьба монет истории: жив пул или слит (через сутки после запуска)', everyMin: 1 },
  { id: 'backtest', label: 'Проверка стратегий на истории', everyMin: 60 },
  { id: 'lab', label: 'Лаборатория · поиск новых стратегий на истории', everyMin: 1 },
  { id: 'shadow', label: 'Учебные сделки · каждая стратегия-кандидат торгует вперёд', everyMin: 1 },
  { id: 'world-bets', label: 'Мир · рынки предсказаний (Polymarket)', everyMin: 15 },
  { id: 'world-sky', label: 'Мир · самолёты в воздухе (OpenSky)', everyMin: 16 },
  { id: 'world-attention', label: 'Мир · что читают люди (Wikipedia)', everyMin: 180 },
  {
    id: 'world-ships',
    label: 'Мир · суда через проливы (IMF PortWatch)',
    everyMin: 360,
    // until the year with vessel types is in, every 20 minutes (a refused answer is not waited out for 6 hours)
    soonerMin: (db) => ((db.prepare("SELECT COUNT(*) AS n FROM pulse_world WHERE kind = 'ship' AND extra LIKE '{%'").get() as { n: number }).n < 28 * 200 ? 20 : null),
  },
  { id: 'crypto-candles', label: 'Крипта · часовые свечи 40 монет (Binance, открытые данные)', everyMin: 10 },
  { id: 'crypto-funding', label: 'Крипта · фандинг бессрочных фьючерсов (Binance, открытые данные)', everyMin: 60 },
  { id: 'wallets', label: 'Кошельки · сделки отслеживаемых кошельков и учебные копии (Solana, Helius)', everyMin: 1 },
  { id: 'wallets-find', label: 'Кошельки · поиск кандидатов: первые покупатели взлетевших монет', everyMin: 120 },
  { id: 'crypto-lab', label: 'Крипта · поиск стратегий на двух годах истории', everyMin: 2 },
  { id: 'crypto-shadow', label: 'Крипта · учебные сделки кандидатов вперёд', everyMin: 5 },
  { id: 'crypto-demo', label: 'Крипта · демо-счёт: допущенные стратегии торгуют фьючерсами по живым ценам (лонг и шорт)', everyMin: 2 },
];

/** tokens shown per column */
const COLUMN = 24;
/** a token is checked once it has lived this long (rugcheck cannot read one born seconds ago) */
const CHECK_AFTER_MS = 4 * 60_000;
/** and checked again after this long while it still trades */
const RECHECK_MS = 6 * 3_600_000;
/** checks per minute */
const CHECKS_PER_TICK = 2;
/** developers of coins checked before the developer rule existed, read per minute */
const CREATOR_FILL_PER_TICK = 2;
/** the day the creators' fill last found nothing to fill */
const DEV_FILL_EMPTY = 'pulse.devfill.empty';
/** DexScreener reads 30 tokens per request; this many requests per refresh */
const REFRESH_BATCHES = 6;
/** a snapshot per token at most this often */
const SNAPSHOT_EVERY_MS = 5 * 60_000;
/** a free source's «too many requests» (HTTP 429, or ArcGIS's error object with HTTP 200) */
export const RATE_LIMITED = /too many requests|rate limit|HTTP 429/i;
/**
 * How long a limited source rests before it is asked again: three minutes, doubled with every refusal in a row, six
 * hours at most. A flat six hours cost whole nights: GeckoTerminal lifts its limit within a minute, and one refusal
 * left the lab without new coins until the evening.
 */
export const limitRestMs = (refusals: number): number => Math.min(6 * 3_600_000, 3 * 60_000 * 2 ** Math.max(0, refusals - 1));
/** a limit that lasts this long is no pause any more: the source is marked broken */
const LIMIT_ALARM_MS = 48 * 3_600_000;

/** tokens that never traded seriously are forgotten after a day; the rest are history to learn from */
const FORGET_AFTER_MS = 24 * 3_600_000;
/** the sweep of old rows, not every minute */
const SWEEP_EVERY_MS = 10 * 60_000;
/**
 * The coins whose prices the refresh asks for: followed and lab-traded ones first, then the oldest-updated living ones.
 * Asked in parts, each from its own index (migration 023): as one OR the whole table was read, 750 ms of a frozen window.
 */
/**
 * The next coins to check: never checked first, then stale checks of live ones; the followed and the most traded first.
 * One ORDER over the whole table read 80 thousand coins every minute (110 ms); each part now comes from its own index
 * in the very order it is taken (migration 024: 0.1 ms), the same coins as before (pulse.test.ts).
 */
export function dueChecks(db: Db, ripe: string, stale: string, retry: string, limit: number): { id: number }[] {
  const fresh = db
    .prepare(
      `SELECT id FROM pulse_tokens INDEXED BY pulse_tokens_unchecked
        WHERE checked_at IS NULL AND rugged = 0 AND COALESCE(created_at, first_seen_at) <= ? AND COALESCE(vol_h24, vol_h1, 0) >= 500
        ORDER BY tracked DESC, COALESCE(vol_h1, 0) DESC LIMIT ?`,
    )
    .all(ripe, limit) as { id: number }[];
  if (fresh.length >= limit) return fresh;
  const again = db
    .prepare(
      `SELECT id FROM pulse_tokens INDEXED BY pulse_tokens_checked_live
        WHERE checked_at IS NOT NULL AND rugged = 0 AND COALESCE(created_at, first_seen_at) <= ?
          AND ((checked_at < ? AND COALESCE(vol_h1, 0) >= 5000) OR (checklist IS NULL AND checked_at < ?)) AND COALESCE(vol_h24, vol_h1, 0) >= 500
        ORDER BY tracked DESC, COALESCE(vol_h1, 0) DESC LIMIT ?`,
    )
    .all(ripe, stale, retry, limit - fresh.length) as { id: number }[];
  return [...fresh, ...again];
}

export const REFRESH_PICK_SQL = `SELECT t.mint FROM pulse_tokens t
  WHERE t.id IN (SELECT id FROM pulse_tokens WHERE tracked = 1
                 UNION ALL SELECT id FROM pulse_tokens WHERE first_seen_at >= ? AND vol_h24 >= 1000
                 UNION ALL SELECT id FROM pulse_tokens WHERE stage = 'migrated' AND vol_h24 >= 20000
                 UNION ALL SELECT token_id FROM pulse_shadow WHERE status = 'open')
    AND t.rugged = 0
  ORDER BY (t.id IN (SELECT token_id FROM pulse_shadow WHERE status = 'open')) DESC, t.tracked DESC, t.updated_at ASC LIMIT ?`;
const FORGET_BELOW_VOL24 = 5_000;
const KEEP_EVENTS = 3_000;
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
/** rugcheck builds a report for a fresh coin slowly */
const RUGCHECK_TIMEOUT_MS = 35_000;

interface TokenRow {
  id: number;
  mint: string;
  symbol: string;
  name: string;
  image: string;
  pool: string;
  dex: string;
  stage: Stage;
  found_via: string;
  created_at: string | null;
  first_seen_at: string;
  updated_at: string;
  price_usd: number | null;
  mcap_usd: number | null;
  liquidity_usd: number | null;
  vol_m5: number | null;
  vol_h1: number | null;
  vol_h24: number | null;
  chg_m5: number | null;
  chg_h1: number | null;
  chg_h24: number | null;
  buys_h1: number | null;
  sells_h1: number | null;
  buyers_h1: number | null;
  sellers_h1: number | null;
  dex_paid: number;
  boosts: number;
  checklist: string | null;
  score: number | null;
  checked_at: string | null;
  rugged: number;
  tracked: number;
}

const RUNNING_KEY = 'pulse.running';

const usd = (n: number | null): string => (n === null ? '—' : n >= 1e6 ? `$${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `$${Math.round(n / 1e3)}k` : `$${Math.round(n)}`);

export class PulseService {
  private readonly db: Db;
  private readonly due = new Map<string, number>();
  private busy = new Set<string>();
  readonly paper: PaperDesk;

  /** when this run of REVERSE began: learning trades wait for a fresh price after a restart or an update */
  private readonly upSince: number;

  constructor(private readonly ctx: AppContext) {
    this.upSince = ctx.clock.now().getTime();
    this.db = ctx.db;
    this.paper = new PaperDesk(ctx);
  }

  private now(): string {
    return nowIso(this.ctx.clock);
  }
  private nowMs(): number {
    return this.ctx.clock.now().getTime();
  }

  get running(): boolean {
    return this.ctx.state.get(RUNNING_KEY) !== '0';
  }
  setRunning(on: boolean): boolean {
    this.ctx.state.set(RUNNING_KEY, on ? '1' : '0');
    this.event('pulse', 'macro', on ? 'сборщик включён' : 'сборщик остановлен');
    return on;
  }

  // ── reading ────────────────────────────────────────────────────────────────

  private get(url: string, accept = 'application/json', timeoutMs = 20_000): Promise<Response> {
    return this.ctx.http(url, { headers: { accept, 'user-agent': 'Mozilla/5.0 (S3X REVERSE research)' }, signal: AbortSignal.timeout(timeoutMs) });
  }

  private async json(url: string): Promise<unknown> {
    const res = await this.get(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }

  /** The minute's work: every source whose time has come, one after another, never two of the same at once. */
  async tick(now: Date): Promise<void> {
    if (!this.running) return;
    const t = now.getTime();
    for (const s of SOURCES) {
      if ((this.due.get(s.id) ?? 0) > t || this.busy.has(s.id) || (this.restUntil.get(s.id) ?? 0) > t) continue;
      this.due.set(s.id, t + s.everyMin * 60_000 - 5_000);
      await this.run(s.id);
      const sooner = s.soonerMin?.(this.ctx.db) ?? null;
      if (sooner !== null) this.due.set(s.id, Math.min(this.due.get(s.id) ?? Infinity, t + sooner * 60_000 - 5_000));
    }
    this.forget();
  }

  /**
   * Every source now, whatever its pace (the «собрать сейчас» button) — except one that ran less than half a minute
   * ago: pressing twice must not trip a free API's limit (GeckoTerminal answers 429 at once).
   */
  async collectAll(): Promise<void> {
    const recent = new Date(this.nowMs() - 30_000).toISOString();
    const ranAt = new Map((this.db.prepare('SELECT id, last_at FROM pulse_sources').all() as { id: string; last_at: string | null }[]).map((r) => [r.id, r.last_at]));
    for (const s of SOURCES) {
      const last = ranAt.get(s.id);
      if (last && last > recent) continue;
      await this.run(s.id);
    }
  }

  /** a source that said «too many requests» rests (no query) until then; asking again at once only prolongs the limit */
  private readonly restUntil = new Map<string, number>();
  /** when a source's limit began, for the alarm when it never ends */
  private readonly limitedSince = new Map<string, number>();
  /** refusals in a row, for the length of the rest */
  private readonly refusals = new Map<string, number>();

  private async run(id: string): Promise<void> {
    const def = SOURCES.find((s) => s.id === id)!;
    if (this.busy.has(id)) return;
    this.busy.add(id);
    const at = this.now();
    try {
      const items = await profiler.time('jobs', `pulse.${id}`, () => this.collect(id));
      this.db
        .prepare('INSERT INTO pulse_sources (id, last_at, last_ok_at, last_error, items) VALUES (?, ?, ?, NULL, ?) ON CONFLICT(id) DO UPDATE SET last_at = excluded.last_at, last_ok_at = excluded.last_ok_at, last_error = NULL, items = pulse_sources.items + excluded.items')
        .run(id, at, at, items);
      this.limitedSince.delete(id);
      this.refusals.delete(id);
      this.ctx.health.ok(`pulse.${id}`, def.label);
    } catch (error) {
      const message = String(error instanceof Error ? error.message : error).slice(0, 160);
      this.db
        .prepare('INSERT INTO pulse_sources (id, last_at, last_error) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET last_at = excluded.last_at, last_error = excluded.last_error')
        .run(id, at, message);
      this.event(id, 'error', `${def.label}: ${message}`);
      const t = this.nowMs();
      // a free source's limit is a pause, not a breakage: it rests, and only a limit that never ends is an alarm
      if (RATE_LIMITED.test(message) && t - (this.limitedSince.get(id) ?? t) < LIMIT_ALARM_MS) {
        if (!this.limitedSince.has(id)) this.limitedSince.set(id, t);
        const n = (this.refusals.get(id) ?? 0) + 1;
        this.refusals.set(id, n);
        this.restUntil.set(id, t + limitRestMs(n));
        this.ctx.health.retire(`pulse.${id}`, `источник просит подождать (лимит запросов): отдых ${Math.round(limitRestMs(n) / 60_000)} мин`);
        return;
      }
      this.ctx.health.fail(`pulse.${id}`, def.label, { error: message, hint: 'источник Пульса не ответил; если повторяется — он мог сменить адрес или лимиты', after: 5 });
    } finally {
      this.busy.delete(id);
    }
  }

  private async collect(id: string): Promise<number> {
    switch (id) {
      case 'gt-new':
        return this.ingestPools(parseGeckoPools(await this.json(`${GT}/new_pools?page=1&include=base_token,dex`)), 'new-pools', true);
      case 'gt-trending':
        return this.ingestPools(parseGeckoPools(await this.json(`${GT}/trending_pools?page=1&include=base_token,dex`)), 'trending', true);
      case 'dex-listed':
        return this.collectListed();
      case 'dex-refresh':
        return this.refreshPrices();
      case 'rugcheck':
        return this.checkDue();
      case 'dev-fill':
        return this.fillCreators();
      case 'macro':
        return this.collectMacro();
      case 'news':
        return this.collectNews();
      case 'paper': {
        const marked = await this.paper.markAll();
        const entered = await autoTrade(this.ctx);
        return marked + entered.length;
      }
      case 'history':
        return this.collectHistory();
      case 'fate':
        return this.collectFates();
      case 'clusters':
        return clustersStep(this.ctx);
      case 'backtest': {
        const n = (await this.runBacktest()).tokens;
        const { fr, solUsd } = this.costs();
        await labRejudge(this.ctx, fr, solUsd);
        // the look back has just played the strategies on every new coin: the ladder moves on those too
        for (const line of labForward(this.ctx)) this.event('lab', 'check', `Лаборатория: ${line}`);
        return n;
      }
      case 'lab': {
        const { fr, solUsd } = this.costs();
        const r = await labStep(this.ctx, fr, solUsd);
        if (r.shadow) this.event('lab', 'check', `Лаборатория: ${r.shadow} ${r.shadow === 1 ? 'стратегия прошла' : 'стратегий прошли'} историю и начинают учебные сделки вперёд`);
        return r.tried;
      }
      case 'shadow': {
        const { fr, solUsd } = this.costs();
        const r = shadowStep(this.ctx, fr, solUsd, this.upSince);
        for (const line of r.ladder) this.event('lab', 'check', `Лаборатория: ${line}`);
        return r.opened + r.closed;
      }
      case 'world-bets':
        return collectBets(this.ctx);
      case 'world-sky':
        return collectSky(this.ctx);
      case 'world-attention':
        return collectAttention(this.ctx);
      case 'world-ships':
        return collectShips(this.ctx);
      case 'crypto-candles':
        return collectCandles(this.ctx);
      case 'crypto-funding':
        return collectFunding(this.ctx);
      case 'wallets':
        return walletsStep(this.ctx);
      case 'wallets-find': {
        const n = await walletsFind(this.ctx);
        if (n) this.event('lab', 'check', `Кошельки: найдено ${n} новых кандидатов — ранние покупатели взлетевших монет, под наблюдением`);
        return n;
      }
      case 'crypto-lab': {
        const r = await cryptoLabStep(this.ctx);
        if (r.shadow) this.event('lab', 'check', `Крипта: ${r.shadow} ${r.shadow === 1 ? 'стратегия прошла' : 'стратегий прошли'} историю и начинают учебные сделки вперёд`);
        return r.tried;
      }
      case 'crypto-demo': {
        const r = await cryptoDemoStep(this.ctx);
        for (const line of [...r.closed, ...r.opened]) this.event('lab', 'check', `Крипта · демо: ${line}`);
        return r.opened.length + r.closed.length;
      }
      case 'crypto-shadow': {
        await warmSeries(this.ctx.db);
        const lines = cryptoForward(this.ctx);
        for (const line of lines) this.event('lab', 'check', line);
        return lines.length;
      }
      default:
        return 0;
    }
  }

  // ── tokens ─────────────────────────────────────────────────────────────────

  /** Writes pools down: new tokens get a row and a log line, known ones get fresher numbers. */
  ingestPools(pools: PoolInfo[], via: string, announce: boolean): number {
    const now = this.now();
    let fresh = 0;
    const find = this.db.prepare('SELECT id FROM pulse_tokens WHERE mint = ?');
    for (const p of pools) {
      const had = find.get(p.mint) as { id: number } | undefined;
      const stage = stageOf(p.dex, p.mcapUsd);
      if (had) {
        this.update(had.id, p, stage, now);
        continue;
      }
      const id = Number(
        this.db
          .prepare(
            `INSERT INTO pulse_tokens (mint, symbol, name, image, pool, dex, stage, found_via, created_at, first_seen_at, updated_at,
              price_usd, mcap_usd, liquidity_usd, liq0, vol_m5, vol_h1, vol_h24, chg_m5, chg_h1, chg_h24, buys_h1, sells_h1, buyers_h1, sellers_h1)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(p.mint, p.symbol.slice(0, 40), p.name.slice(0, 80), p.image, p.pool, p.dex, stage, via, p.createdAt, now, now, p.priceUsd, p.mcapUsd, p.liquidityUsd, p.liquidityUsd, p.volM5, p.volH1, p.volH24, p.chgM5, p.chgH1, p.chgH24, p.buysH1, p.sellsH1, p.buyersH1, p.sellersH1).lastInsertRowid,
      );
      fresh++;
      if (announce) this.event(via, 'token', `${p.symbol || p.mint.slice(0, 6)} · ${stage === 'migrated' ? 'на пуле' : 'на кривой'} ${p.dex} · ${usd(p.mcapUsd)}`, id);
    }
    return fresh;
  }

  private update(id: number, p: PoolInfo, stage: Stage, now: string): void {
    // the stage only moves forward: a token that left the curve does not go back to it
    this.db
      .prepare(
        `UPDATE pulse_tokens SET
           symbol = CASE WHEN ? <> '' THEN ? ELSE symbol END, name = CASE WHEN ? <> '' THEN ? ELSE name END,
           image = CASE WHEN ? <> '' THEN ? ELSE image END,
           pool = CASE WHEN ? = 'migrated' OR stage <> 'migrated' THEN ? ELSE pool END,
           dex = CASE WHEN ? = 'migrated' OR stage <> 'migrated' THEN ? ELSE dex END,
           stage = CASE WHEN stage = 'migrated' THEN 'migrated' WHEN stage = 'final' AND ? = 'new' THEN 'final' ELSE ? END,
           updated_at = ?, price_usd = COALESCE(?, price_usd), mcap_usd = COALESCE(?, mcap_usd), liquidity_usd = COALESCE(?, liquidity_usd),
           liq0 = CASE WHEN liq0 IS NULL AND first_seen_at >= ? THEN ? ELSE liq0 END,
           vol_m5 = COALESCE(?, vol_m5), vol_h1 = COALESCE(?, vol_h1), vol_h24 = COALESCE(?, vol_h24),
           chg_m5 = COALESCE(?, chg_m5), chg_h1 = COALESCE(?, chg_h1), chg_h24 = COALESCE(?, chg_h24),
           buys_h1 = COALESCE(?, buys_h1), sells_h1 = COALESCE(?, sells_h1), buyers_h1 = COALESCE(?, buyers_h1), sellers_h1 = COALESCE(?, sellers_h1)
         WHERE id = ?`,
      )
      .run(p.symbol, p.symbol.slice(0, 40), p.name, p.name.slice(0, 80), p.image, p.image, stage, p.pool, stage, p.dex, stage, stage, now, p.priceUsd, p.mcapUsd, p.liquidityUsd,
        // the launch liquidity, when the first look came without one: only while the coin is fresh (30 min)
        new Date(this.nowMs() - 30 * 60_000).toISOString(), p.liquidityUsd, p.volM5, p.volH1, p.volH24, p.chgM5, p.chgH1, p.chgH24, p.buysH1, p.sellsH1, p.buyersH1, p.sellersH1, id);
    this.snapshot(id, p);
  }

  /** A point of the token's history, at most every few minutes. */
  private snapshot(id: number, p: PoolInfo, holders: number | null = null): void {
    const last = this.db.prepare('SELECT at FROM pulse_snapshots WHERE token_id = ? ORDER BY at DESC LIMIT 1').get(id) as { at: string } | undefined;
    if (last && this.nowMs() - new Date(last.at).getTime() < SNAPSHOT_EVERY_MS) return;
    this.db
      .prepare('INSERT INTO pulse_snapshots (token_id, at, price_usd, mcap_usd, liquidity_usd, vol_h1, buys_h1, sells_h1, holders) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, this.now(), p.priceUsd, p.mcapUsd, p.liquidityUsd, p.volH1, p.buysH1, p.sellsH1, holders);
  }

  /** Paid profiles and boosts on DexScreener: who spends money on attention. */
  private async collectListed(): Promise<number> {
    const [profiles, boosts] = await Promise.all([this.json(`${DEXS}/token-profiles/latest/v1`), this.json(`${DEXS}/token-boosts/top/v1`)]);
    const listed = [...parseDexListed(profiles).map((l) => ({ ...l, boosts: 0 })), ...parseDexListed(boosts)];
    const byMint = new Map<string, number>();
    for (const l of listed) byMint.set(l.mint, Math.max(byMint.get(l.mint) ?? 0, l.boosts));
    // the ones we do not know yet: their pairs in one request
    const known = new Set((this.db.prepare(`SELECT mint FROM pulse_tokens WHERE mint IN (${[...byMint.keys()].map(() => '?').join(',') || "''"})`).all(...byMint.keys()) as { mint: string }[]).map((r) => r.mint));
    const unknown = [...byMint.keys()].filter((m) => !known.has(m)).slice(0, 30);
    let fresh = 0;
    if (unknown.length) fresh = this.ingestPools(parseDexPairs(await this.json(`${DEXS}/tokens/v1/solana/${unknown.join(',')}`)), 'dex-listed', true);
    const mark = this.db.prepare('UPDATE pulse_tokens SET dex_paid = 1, boosts = MAX(boosts, ?) WHERE mint = ?');
    for (const [mint, b] of byMint) mark.run(b, mint);
    return fresh;
  }

  /** Fresh numbers for the tokens that still matter: followed ones first, then the oldest-updated living ones. */
  private async refreshPrices(): Promise<number> {
    const since = new Date(this.nowMs() - FORGET_AFTER_MS).toISOString();
    // the coins of open learning trades first: their exits need the live price
    const list = this.db.prepare(REFRESH_PICK_SQL).all(since, REFRESH_BATCHES * 30) as { mint: string }[];
    let n = 0;
    for (let i = 0; i < list.length; i += 30) {
      const batch = list.slice(i, i + 30).map((r) => r.mint);
      const pools = parseDexPairs(await this.json(`${DEXS}/tokens/v1/solana/${batch.join(',')}`));
      this.ingestPools(pools, 'dex-refresh', false);
      n += pools.length;
    }
    return n;
  }

  // ── safety checks ──────────────────────────────────────────────────────────

  /** The next tokens to check: never checked and old enough, the most traded first; then stale checks of live ones. */
  private async checkDue(): Promise<number> {
    const ripe = new Date(this.nowMs() - CHECK_AFTER_MS).toISOString();
    const stale = new Date(this.nowMs() - RECHECK_MS).toISOString();
    // the checker could not read it (too young): try again in half an hour
    const retry = new Date(this.nowMs() - 30 * 60_000).toISOString();
    const due = dueChecks(this.db, ripe, stale, retry, CHECKS_PER_TICK);
    let failed = 0;
    let last: unknown = null;
    for (const d of due) {
      try {
        await this.checkOne(d.id);
      } catch (e) {
        // one slow or broken answer must not block the queue: this coin waits half an hour, the next one goes
        failed++;
        last = e;
        this.db.prepare('UPDATE pulse_tokens SET checked_at = ? WHERE id = ?').run(this.now(), d.id);
      }
    }
    if (due.length && failed === due.length) throw last;
    return due.length - failed;
  }

  async checkOne(id: number): Promise<PulseToken> {
    const row = this.row(id);
    const res = await this.get(`${RUGCHECK}/${row.mint}/report`, 'application/json', RUGCHECK_TIMEOUT_MS);
    // a token too young or too odd for the checker: note it as checked, so the queue moves on
    const report = res.ok ? parseRugcheck(await res.json()) : null;
    if (report?.creator) this.db.prepare('UPDATE pulse_tokens SET creator = ? WHERE id = ?').run(report.creator, id);
    const devHistory = report?.creator ? this.devHistory(report.creator, id) : null;
    const launch = report ? await this.launchOf(id, row.mint, report.creator ?? null) : null;
    const results: RuleResult[] = checklist({ safety: report, dexPaid: row.dex_paid === 1, buysH1: row.buys_h1, sellsH1: row.sells_h1, buyersH1: row.buyers_h1, devHistory, launch });
    const score = report ? scoreOf(results, report.rugged) : null;
    this.db
      .prepare('UPDATE pulse_tokens SET checklist = ?, score = ?, checked_at = ?, rugged = ? WHERE id = ?')
      .run(report ? JSON.stringify(results) : null, score, this.now(), report?.rugged ? 1 : 0, id);
    // every check is kept: a replay judges a coin by what was known at the moment of entry
    if (report) this.db.prepare('INSERT INTO pulse_checks (token_id, at, score, checklist, rugged) VALUES (?, ?, ?, ?, ?)').run(id, this.now(), score, JSON.stringify(results), report.rugged ? 1 : 0);
    if (report?.holders) this.db.prepare('UPDATE pulse_snapshots SET holders = ? WHERE id = (SELECT id FROM pulse_snapshots WHERE token_id = ? ORDER BY at DESC LIMIT 1)').run(report.holders, id);
    const flags = redFlags(results);
    this.event('rugcheck', 'check', report ? `${row.symbol || row.mint.slice(0, 6)} · ${score ?? '?'}/100${flags.length ? ` · флаги: ${flags.join(', ')}` : ''}${report.rugged ? ' · RUGGED' : ''}` : `${row.symbol || row.mint.slice(0, 6)} · проверка не прочиталась (HTTP ${res.status})`, id);
    return this.token(id);
  }

  /**
   * The coin's launch (launch.ts): read once and kept; 'none' when its start was out of reach. Only with the mechanic
   * «Связки и снайперы» on, the owner's Helius key, a young coin and the day's cap not reached — otherwise unknown.
   */
  private async launchOf(id: number, mint: string, creator: string | null): Promise<LaunchShares | null> {
    const kept = (this.db.prepare('SELECT launch, COALESCE(created_at, first_seen_at) AS born FROM pulse_tokens WHERE id = ?').get(id) as { launch: string | null; born: string }) ?? null;
    if (kept?.launch) return kept.launch === 'none' ? null : (JSON.parse(kept.launch) as LaunchShares);
    if (!this.ctx.settings.get().reverse.mechanics.launchRead || !this.ctx.secrets.get('pulse.helius')) return null;
    if (kept && this.nowMs() - Date.parse(kept.born) > LAUNCH.maxAgeH * 3_600_000) {
      this.db.prepare("UPDATE pulse_tokens SET launch = 'none' WHERE id = ?").run(id);
      return null;
    }
    if (!launchTurn(this.ctx)) return null;
    try {
      const shares = await readLaunch(this.ctx, mint, creator);
      this.db.prepare('UPDATE pulse_tokens SET launch = ? WHERE id = ?').run(shares ? JSON.stringify(shares) : 'none', id);
      return shares;
    } catch {
      // the node refused or timed out: unknown this time, the next check tries again
      return null;
    }
  }

  /**
   * The coins this developer launched before this one, as Pulse knows them now: only what was known at the check goes
   * into it (the check is kept as it was), so a replay never learns from the future.
   */
  devHistory(creator: string, id: number): DevHistory {
    const r = this.db
      .prepare(
        `SELECT COUNT(*) AS coins, COALESCE(SUM(o.rugged = 1), 0) AS rugs, COALESCE(SUM(o.stage = 'migrated'), 0) AS migrated
           FROM pulse_tokens o, pulse_tokens t
          WHERE t.id = ? AND o.creator = ? AND o.id <> t.id AND COALESCE(o.created_at, o.first_seen_at) < COALESCE(t.created_at, t.first_seen_at)`,
      )
      .get(id, creator) as DevHistory;
    return { coins: Number(r.coins), rugs: Number(r.rugs), migrated: Number(r.migrated) };
  }

  /**
   * The coins checked before the developer was kept: their developer is read once, newest first, a few a
   * minute (rugcheck is unpublished, so gently). Only the name is kept: their old checks stay as they were.
   */
  private async fillCreators(): Promise<number> {
    // the fill is over once nothing is left: the empty search read 33 thousand coins every minute (60 ms), now once a day
    const day = this.now().slice(0, 10);
    if (this.ctx.state.get(DEV_FILL_EMPTY) === day) return 0;
    const due = this.db
      .prepare("SELECT id, mint FROM pulse_tokens WHERE creator IS NULL AND checklist IS NOT NULL ORDER BY COALESCE(created_at, first_seen_at) DESC LIMIT ?")
      .all(CREATOR_FILL_PER_TICK) as { id: number; mint: string }[];
    if (!due.length) this.ctx.state.set(DEV_FILL_EMPTY, day);
    let n = 0;
    for (const d of due) {
      const res = await this.get(`${RUGCHECK}/${d.mint}/report`, 'application/json', RUGCHECK_TIMEOUT_MS).catch(() => null);
      if (res && res.status === 429) break;
      const report = res?.ok ? parseRugcheck(await res.json()) : null;
      // '' = the checker did not say: not asked again
      this.db.prepare('UPDATE pulse_tokens SET creator = ? WHERE id = ?').run(report?.creator ?? '', d.id);
      if (report?.creator) n++;
    }
    return n;
  }

  // ── market and news ────────────────────────────────────────────────────────

  private async collectMacro(): Promise<number> {
    const [fng, global, price] = await Promise.allSettled([this.json(FNG_URL), this.json(CG_GLOBAL_URL), this.json(`${JUP_PRICE}?ids=${SOL_MINT}`)]);
    const f = fng.status === 'fulfilled' ? parseFng(fng.value) : { value: null, label: '' };
    const g = global.status === 'fulfilled' ? parseCgGlobal(global.value) : { totalCap: null, capChg24h: null, btcDom: null };
    const sol = price.status === 'fulfilled' ? parseJupPrice(price.value, SOL_MINT) : null;
    if (f.value === null && g.totalCap === null && sol === null) throw new Error('ни один источник рынка не ответил');
    this.db.prepare('INSERT INTO pulse_macro (at, fear_greed, fg_label, total_cap, cap_chg_24h, btc_dom, sol_usd) VALUES (?, ?, ?, ?, ?, ?, ?)').run(this.now(), f.value, f.label, g.totalCap, g.capChg24h, g.btcDom, sol);
    this.event('macro', 'macro', `страх/жадность ${f.value ?? '—'} ${f.label} · рынок ${g.capChg24h === null ? '—' : `${g.capChg24h > 0 ? '+' : ''}${g.capChg24h.toFixed(1)}%`} · SOL ${sol === null ? '—' : `$${sol.toFixed(2)}`}`);
    return 1;
  }

  private async collectNews(): Promise<number> {
    let fresh = 0;
    const put = this.db.prepare('INSERT OR IGNORE INTO pulse_news (source, ext_id, title, url, summary, posted_at, seen_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
    for (const feed of NEWS_FEEDS) {
      const res = await this.get(feed.url, 'application/rss+xml, application/xml, text/xml');
      if (!res.ok) continue;
      for (const item of parseRss(await res.text()).slice(0, 30)) {
        if (put.run(feed.id, item.extId, item.title, item.url, item.summary, item.postedAt, this.now()).changes) {
          fresh++;
          this.event(feed.id, 'news', item.title);
        }
      }
    }
    return fresh;
  }

  // ── housekeeping ───────────────────────────────────────────────────────────

  event(source: string, kind: PulseEvent['kind'], text: string, tokenId: number | null = null): void {
    this.db.prepare('INSERT INTO pulse_events (at, source, kind, text, token_id) VALUES (?, ?, ?, ?, ?)').run(this.now(), source, kind, text.slice(0, 300), tokenId);
  }

  /** when the tables were last swept, ms */
  private sweptAt = 0;

  /**
   * Tokens that never traded seriously go after a day; the log keeps its last few thousand lines. Every ten minutes:
   * the sweep reads whole tables, and what it removes is a day old or more, so a minute sooner changes nothing.
   */
  private forget(): void {
    if (this.nowMs() - this.sweptAt < SWEEP_EVERY_MS) return;
    this.sweptAt = this.nowMs();
    const before = new Date(this.nowMs() - FORGET_AFTER_MS).toISOString();
    this.db.prepare('DELETE FROM pulse_candles WHERE born_at < ?').run(new Date(this.nowMs() - HISTORY_KEEP_MS).toISOString());
    // a coin with a price story stays while the story does: the replay needs the losers as much as the winners
    this.db
      .prepare('DELETE FROM pulse_tokens WHERE tracked = 0 AND first_seen_at < ? AND COALESCE(vol_h24, 0) < ? AND id NOT IN (SELECT token_id FROM pulse_candles WHERE candles > 0)')
      .run(before, FORGET_BELOW_VOL24);
    this.db.prepare('DELETE FROM pulse_events WHERE id <= (SELECT id FROM pulse_events ORDER BY id DESC LIMIT 1 OFFSET ?)').run(KEEP_EVENTS);
    // snapshots come every 5 minutes now (the live signals need them); after two days a couple an hour are enough
    // for what reads old ones (the replay's liquidity at a moment)
    this.db.prepare("DELETE FROM pulse_snapshots WHERE at < ? AND strftime('%M', at) >= '10'").run(new Date(this.nowMs() - 2 * 86_400_000).toISOString());
  }

  track(id: number, on: boolean): PulseToken {
    this.row(id);
    this.db.prepare('UPDATE pulse_tokens SET tracked = ? WHERE id = ?').run(on ? 1 : 0, id);
    return this.token(id);
  }

  // ── the board ──────────────────────────────────────────────────────────────

  private row(id: number): TokenRow {
    const r = this.db.prepare('SELECT * FROM pulse_tokens WHERE id = ?').get(id) as TokenRow | undefined;
    if (!r) throw new DeskError('NOT_FOUND', 'нет такого токена');
    return r;
  }

  private toToken(r: TokenRow): PulseToken {
    let rules: RuleResult[] | null = null;
    try {
      rules = r.checklist ? (JSON.parse(r.checklist) as RuleResult[]) : null;
    } catch {
      rules = null;
    }
    return {
      id: r.id,
      mint: r.mint,
      symbol: r.symbol,
      name: r.name,
      image: r.image,
      stage: r.stage,
      dex: r.dex,
      foundVia: r.found_via,
      createdAt: r.created_at,
      firstSeenAt: r.first_seen_at,
      priceUsd: r.price_usd,
      mcapUsd: r.mcap_usd,
      liquidityUsd: r.liquidity_usd,
      volM5: r.vol_m5,
      volH1: r.vol_h1,
      chgM5: r.chg_m5,
      chgH1: r.chg_h1,
      chgH24: r.chg_h24,
      buysH1: r.buys_h1,
      sellsH1: r.sells_h1,
      dexPaid: r.dex_paid === 1,
      boosts: r.boosts,
      score: r.score,
      checklist: rules,
      checkedAt: r.checked_at,
      rugged: r.rugged === 1,
      tracked: r.tracked === 1,
      url: `https://dexscreener.com/solana/${r.pool || r.mint}`,
    };
  }

  token(id: number): PulseToken {
    return this.toToken(this.row(id));
  }

  // ── history and the replay ─────────────────────────────────────────────────

  /**
   * The price story of coins that traded: 5-minute candles of their first day (GeckoTerminal OHLCV), read at 2, 8 and
   * 24 hours of age, a few pools a minute. A pool the source does not know is noted as read, so the queue moves on.
   */
  private async collectHistory(): Promise<number> {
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
      const res = await this.get(`${GT}/pools/${d.pool}/ohlcv/minute?aggregate=5&limit=${limit}&currency=usd&before_timestamp=${Math.floor(end / 1000) + 300}`);
      if (res.status === 404) {
        this.saveCandles(d.id, born, born + 24 * 3_600_000, [], null);
        continue;
      }
      // too many requests: not a failure, the queue simply waits for the next minute
      if (res.status === 429) break;
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      // prints nobody could trade at are cut off here too, so the global picture (×2, ×5) is not flattered by them
      const candles = cleanCandles(parseOhlcv(await res.json()).filter((x) => x.t >= born - STEP_MS && x.t <= end));
      this.saveCandles(d.id, born, end, candles, d.mcap_usd && d.price_usd ? d.mcap_usd / d.price_usd : null);
      n++;
    }
    return n;
  }

  /**
   * The fate of the history's coins: a day after the launch, is the pool still there? Candles end silently when
   * the liquidity is pulled, so without this the backtest sold drained coins at their last price. 30 coins a minute,
   * oldest first: the backlog of the history is asked in about half a day, then each new coin a day after its launch.
   */
  private async collectFates(): Promise<number> {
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
      let res = await this.get(url);
      // too many requests (the candles share the limit): once more a little later, then the next tick
      if (res.status === 429) {
        await this.ctx.clock.wait(FATE.retryMs);
        res = await this.get(url);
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

  private saveCandles(id: number, born: number, end: number, candles: Candle[], supply: number | null): void {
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

  /** The costs of a trade as the demo account has them, and the SOL price: the lab and the learning trades use the same. */
  private costs(): { fr: Friction; solUsd: number } {
    const a = this.paper.account();
    const sol = this.db.prepare('SELECT sol_usd FROM pulse_macro WHERE sol_usd IS NOT NULL ORDER BY at DESC LIMIT 1').get() as { sol_usd: number } | undefined;
    return { fr: { feePct: a.feePct, haircutPct: a.haircutPct, prioritySol: a.prioritySol }, solUsd: sol?.sol_usd && sol.sol_usd > 0 ? sol.sol_usd : 150 };
  }

  lab(q: string, status: LabStatus | 'all' | 'live', family: Family | 'all'): LabBoard {
    return labBoard(this.ctx, q, status, family);
  }

  world(): WorldBoard {
    return worldBoard(this.ctx);
  }

  crypto(): CryptoBoard {
    return cryptoBoard(this.ctx);
  }

  cryptoDemo(): CryptoDemoBoard {
    return cryptoDemoBoard(this.ctx.db);
  }

  /** Every strategy over the whole history now; the report is kept (the last ones show how verdicts move). */
  async runBacktest(): Promise<BacktestReport> {
    const a = this.paper.account();
    const sol = this.db.prepare('SELECT sol_usd FROM pulse_macro WHERE sol_usd IS NOT NULL ORDER BY at DESC LIMIT 1').get() as { sol_usd: number } | undefined;
    const report = await runBacktestsSoft(this.db, { now: this.ctx.clock.now(), solUsd: sol?.sol_usd ?? null, fr: { feePct: a.feePct, haircutPct: a.haircutPct, prioritySol: a.prioritySol } });
    this.db.prepare('INSERT INTO pulse_backtests (at, tokens, report) VALUES (?, ?, ?)').run(report.at, report.tokens, JSON.stringify(report));
    this.db.prepare('DELETE FROM pulse_backtests WHERE id <= (SELECT id FROM pulse_backtests ORDER BY id DESC LIMIT 1 OFFSET 60)').run();
    if (report.tokens) {
      const best = report.strategies.filter((s) => !s.baseline && s.trades >= 5).sort((x, y) => (y.stats.expectancySol ?? -1e9) - (x.stats.expectancySol ?? -1e9))[0];
      const e = best?.stats.expectancySol ?? null;
      this.event('backtest', 'check', `проверка стратегий на ${report.tokens} монетах${best && e !== null ? ` · лучшая по средней сделке: ${best.name} ${e > 0 ? '+' : ''}${e} SOL` : ' · сделок пока мало'}`);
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

  historyBoard(): PulseHistory {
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

  history(id: number): { at: string; priceUsd: number | null; mcapUsd: number | null; volH1: number | null }[] {
    this.row(id);
    return (this.db.prepare('SELECT at, price_usd, mcap_usd, vol_h1 FROM pulse_snapshots WHERE token_id = ? ORDER BY at ASC LIMIT 500').all(id) as { at: string; price_usd: number | null; mcap_usd: number | null; vol_h1: number | null }[]).map((s) => ({
      at: s.at,
      priceUsd: s.price_usd,
      mcapUsd: s.mcap_usd,
      volH1: s.vol_h1,
    }));
  }

  board(): PulseBoard {
    const column = (stage: Stage, order: string) => (this.db.prepare(`SELECT * FROM pulse_tokens WHERE stage = ? AND rugged = 0 ORDER BY ${order} LIMIT ?`).all(stage, COLUMN) as TokenRow[]).map((r) => this.toToken(r));
    const day = new Date(this.nowMs() - 86_400_000).toISOString();
    const macro = this.db.prepare('SELECT * FROM pulse_macro ORDER BY at DESC LIMIT 1').get() as
      | { at: string; fear_greed: number | null; fg_label: string; total_cap: number | null; cap_chg_24h: number | null; btc_dom: number | null; sol_usd: number | null }
      | undefined;
    const srcRows = new Map((this.db.prepare('SELECT * FROM pulse_sources').all() as { id: string; last_at: string | null; last_ok_at: string | null; last_error: string | null; items: number }[]).map((s) => [s.id, s]));
    const count = (sql: string, ...args: unknown[]) => (this.db.prepare(sql).get(...args) as { n: number }).n;
    return {
      columns: {
        // new pairs: the youngest first; the final stretch and the migrated: the most traded first
        new: column('new', 'COALESCE(created_at, first_seen_at) DESC'),
        final: column('final', 'COALESCE(vol_h1, 0) DESC'),
        migrated: column('migrated', 'COALESCE(vol_h1, 0) DESC'),
      },
      cloud: (
        this.db
          .prepare(
            `SELECT id, stage, symbol, score, vol_h1, mcap_usd, chg_h1 FROM pulse_tokens WHERE rugged = 0 AND updated_at >= ?
             ORDER BY COALESCE(vol_h1, 0) DESC LIMIT 300`,
          )
          .all(day) as { id: number; stage: Stage; symbol: string; score: number | null; vol_h1: number | null; mcap_usd: number | null; chg_h1: number | null }[]
      ).map((r): PulseDot => ({ id: r.id, stage: r.stage, symbol: r.symbol, score: r.score, volH1: r.vol_h1, mcapUsd: r.mcap_usd, chgH1: r.chg_h1 })),
      events: (this.db.prepare('SELECT id, at, source, kind, text, token_id FROM pulse_events ORDER BY id DESC LIMIT 80').all() as { id: number; at: string; source: string; kind: PulseEvent['kind']; text: string; token_id: number | null }[]).map((e) => ({
        id: e.id,
        at: e.at,
        source: e.source,
        kind: e.kind,
        text: e.text,
        tokenId: e.token_id,
      })),
      news: (this.db.prepare('SELECT id, source, title, url, summary, posted_at FROM pulse_news ORDER BY COALESCE(posted_at, seen_at) DESC LIMIT 20').all() as { id: number; source: string; title: string; url: string; summary: string; posted_at: string | null }[]).map(
        (n): PulseNews => ({ id: n.id, source: n.source, title: n.title, url: n.url, summary: n.summary, postedAt: n.posted_at }),
      ),
      macro: macro ? ({ at: macro.at, fearGreed: macro.fear_greed, fgLabel: macro.fg_label, totalCap: macro.total_cap, capChg24h: macro.cap_chg_24h, btcDom: macro.btc_dom, solUsd: macro.sol_usd } satisfies PulseMacro) : null,
      sources: SOURCES.map((s): PulseSource => {
        const r = srcRows.get(s.id);
        return { id: s.id, label: s.label, lastAt: r?.last_at ?? null, lastOkAt: r?.last_ok_at ?? null, lastError: r?.last_error ?? null, items: r?.items ?? 0 };
      }),
      stats: {
        tokens: count('SELECT COUNT(*) AS n FROM pulse_tokens'),
        checked: count('SELECT COUNT(*) AS n FROM pulse_tokens WHERE checked_at IS NOT NULL'),
        snapshots: count('SELECT COUNT(*) AS n FROM pulse_snapshots'),
        today: count('SELECT COUNT(*) AS n FROM pulse_tokens WHERE first_seen_at >= ?', day),
        tracked: count('SELECT COUNT(*) AS n FROM pulse_tokens WHERE tracked = 1'),
      },
      running: this.running,
    };
  }
}
