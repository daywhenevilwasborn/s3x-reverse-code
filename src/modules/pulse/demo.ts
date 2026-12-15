import type { AppContext } from '@main/core/context';
import { checklist, scoreOf } from './checklist';
import type { Candle, SafetyReport, Stage } from './sources';
import { packCandles, runBacktests } from './backtest';
import { type LabStatus } from './lab';
import { familyOf, toStrategy, type Genome } from './lab-genome';

/** The lab in the demo: one strategy on each step of the ladder, learning trades on the demo coins, a rising curve. */
function seedLabDemo(ctx: AppContext, rnd: () => number): void {
  const now = ctx.clock.now().getTime();
  const at = (minutesAgo: number) => new Date(now - minutesAgo * 60_000).toISOString();
  const base: Genome = { age: 3, vol: 2, move: [1, 2, 0], dip: null, mcap: null, score: null, tp: 5, sl: 2, hold: 3, trail: 0, arm: 1 };
  const rows: { g: Genome; status: LabStatus; why: string; train: [number, number]; valid: [number, number]; fwd: [number, number, number] }[] = [
    { g: base, status: 'admitted', why: 'вперёд: 38 учебных сделок, +9.4% в среднем, 2.6 ст. ошибки ≥ планки 2.1', train: [84, 12.1], valid: [36, 7.9], fwd: [38, 9.4, 2.6] },
    { g: { ...base, move: null, dip: [2, 1], tp: 4, trail: 2 }, status: 'shadow', why: 'история: старые +6.2% (61), новые +4.1% (27) → учебные сделки вперёд', train: [61, 6.2], valid: [27, 4.1], fwd: [17, 3.8, 1.1] },
    { g: { ...base, move: null, mcap: 1, tp: 8, trail: 3 }, status: 'shadow', why: 'история: старые +18.4% (52), новые +11.0% (22) → учебные сделки вперёд', train: [52, 18.4], valid: [22, 11], fwd: [6, -4.2, -0.5] },
    { g: { ...base, score: 3, move: null }, status: 'tried', why: 'на новых монетах, которых не видела, в минус', train: [44, 3.1], valid: [19, -6.5], fwd: [0, 0, 0] },
    { g: { ...base, age: 0, move: null, tp: 3 }, status: 'dropped', why: 'вперёд в минус: 31 учебных сделок, −7.7% в среднем', train: [120, 4.4], valid: [48, 1.2], fwd: [31, -7.7, -1.9] },
  ];
  const put = ctx.db.prepare(
    `INSERT OR IGNORE INTO pulse_lab (id, family, name, about, strategy, genome, born_at, status, status_at, status_why, judged_at, coins, train_n, train_mean, train_robust, train_z, valid_n, valid_mean, score, fwd_n, fwd_mean, fwd_robust, fwd_z, fwd_sum)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const ids: string[] = [];
  for (const [i, r] of rows.entries()) {
    const s = toStrategy(r.g);
    ids.push(s.id);
    const res = put.run(s.id, familyOf(r.g), s.name, s.about, JSON.stringify(s), JSON.stringify(r.g), at(600), r.status, at(40 + i * 30), r.why, at(5), 140, r.train[0], r.train[1], r.train[1] * 0.8, 2.2, r.valid[0], r.valid[1], 2 - i * 0.3, r.fwd[0], r.fwd[0] ? r.fwd[1] : null, r.fwd[0] ? r.fwd[1] * 0.85 : null, r.fwd[0] ? r.fwd[2] : null, r.fwd[0] * r.fwd[1]);
    if (res.changes) ctx.demo.track('pulse_lab', Number(res.lastInsertRowid));
  }
  const coins = ctx.db.prepare('SELECT id, symbol FROM pulse_tokens ORDER BY id DESC LIMIT 14').all() as { id: number; symbol: string }[];
  const trade = ctx.db.prepare(
    'INSERT OR IGNORE INTO pulse_shadow (strategy, token_id, symbol, opened_at, entry_price, liq_usd, tp, sl, hold_until, best_mult, last_mult, status, closed_at, exit_mult, exit_reason, pnl_pct) VALUES (?, ?, ?, ?, 1, 40000, 50, 20, ?, ?, ?, ?, ?, ?, ?, ?)',
  );
  for (const [i, c] of coins.entries()) {
    const open = i < 4;
    const mult = open ? 0.9 + rnd() * 0.5 : [1.5, 0.8, 1.25, 0.8, 1.5, 1.1][i % 6]!;
    const reason = open ? null : mult >= 1.5 ? 'тейк' : mult <= 0.8 ? 'стоп' : 'время';
    const res = trade.run(ids[i % 3]!, c.id, c.symbol, at(30 + i * 9), at(-60), Math.max(1, mult), mult, open ? 'open' : 'closed', open ? null : at(i * 7), open ? null : mult, reason, open ? null : Math.round((mult * 0.95 - 1) * 1000) / 10);
    if (res.changes) ctx.demo.track('pulse_shadow', Number(res.lastInsertRowid));
  }
  const run = ctx.db.prepare('INSERT INTO pulse_lab_runs (at, tried, coins, shadow, admitted, fwd_trades, best_fwd, positive_fwd) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  for (let k = 0; k < 36; k++) {
    const r = run.run(at((36 - k) * 10), 400 + k * 260, 140, Math.min(12, 2 + Math.floor(k / 3)), k > 28 ? 1 : 0, k * 9, k > 6 ? Math.round((k / 4 - 1) * 10) / 10 : null, Math.max(0, Math.floor((k - 6) / 6)));
    ctx.demo.track('pulse_lab_runs', Number(r.lastInsertRowid));
  }
}

/** Demo board for the preview and for «Загрузить демо»: made-up coins in all three stages, a log, news, the market. */
export function seedPulseDemo(ctx: AppContext): number {
  const now = ctx.clock.now().getTime();
  const at = (minutesAgo: number) => new Date(now - minutesAgo * 60_000).toISOString();
  let seed = 7;
  const rnd = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  const names = ['VOID', 'CHROME', 'NOVA', 'SPADE', 'RAVEN', 'ORBIT', 'GLINT', 'HUSH', 'PULSE', 'FRAME', 'MOTH', 'ECHO', 'THORN', 'MIRROR', 'ASH', 'LUMEN', 'SIGIL', 'DRIFT', 'NOCT', 'VEIL'];
  const put = ctx.db.prepare(
    `INSERT OR IGNORE INTO pulse_tokens (mint, symbol, name, pool, dex, stage, found_via, created_at, first_seen_at, updated_at, price_usd, mcap_usd, liquidity_usd,
       vol_m5, vol_h1, vol_h24, chg_m5, chg_h1, chg_h24, buys_h1, sells_h1, dex_paid, checklist, score, checked_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const ev = ctx.db.prepare('INSERT INTO pulse_events (at, source, kind, text, token_id) VALUES (?, ?, ?, ?, ?)');
  let n = 0;
  const b58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  for (let i = 0; i < 140; i++) {
    const stage: Stage = i % 3 === 0 ? 'migrated' : i % 3 === 1 ? 'new' : 'final';
    const mint = `Demo${Array.from({ length: 36 }, () => b58[Math.floor(rnd() * b58.length)]).join('')}`;
    const sym = `${names[i % names.length]}${i >= names.length ? Math.floor(i / names.length) : ''}`;
    const mcap = stage === 'new' ? 2000 + rnd() * 25_000 : stage === 'final' ? 30_000 + rnd() * 35_000 : 60_000 + rnd() ** 2 * 3_000_000;
    const vol = mcap * (0.05 + rnd() * 0.6);
    const buys = Math.round(20 + rnd() * 600);
    const sells = Math.round(buys * (0.5 + rnd() * 0.9));
    const ageMin = stage === 'new' ? 2 + rnd() * 40 : stage === 'final' ? 20 + rnd() * 200 : 120 + rnd() * 1300;
    const checked = rnd() > 0.25;
    const safety: SafetyReport | null = checked
      ? {
          holders: Math.round(50 + rnd() * 4000),
          top10Pct: Math.round((8 + rnd() * 40) * 10) / 10,
          top1Pct: Math.round((1 + rnd() * 9) * 10) / 10,
          top2Pct: Math.round((1 + rnd() * 5) * 10) / 10,
          devPct: Math.round(rnd() ** 3 * 120) / 10,
          insiderPct: Math.round(rnd() ** 2 * 300) / 10,
          linkedPct: Math.round(rnd() ** 3 * 200) / 10,
          linkedNetworks: Math.round(rnd() * 4),
          mintAuthority: rnd() > 0.96,
          freezeAuthority: false,
          rugged: false,
          risks: [],
          launchpad: 'Pump.Fun',
        }
      : null;
    const dexPaid = rnd() > 0.6;
    const rules = checklist({ safety, dexPaid, buysH1: buys, sellsH1: sells });
    const info = put.run(
      mint,
      sym,
      `${sym} demo`,
      `Pool${mint.slice(4, 30)}`,
      stage === 'migrated' ? 'pumpswap' : 'pumpfun',
      stage,
      i % 4 === 0 ? 'trending' : 'new-pools',
      at(ageMin),
      at(Math.min(ageMin, 60)),
      at(rnd() * 3),
      mcap / 1e9,
      mcap,
      stage === 'migrated' ? mcap * 0.12 : null,
      vol * 0.06,
      vol,
      vol * 4,
      (rnd() - 0.5) * 30,
      (rnd() - 0.4) * 120,
      (rnd() - 0.3) * 300,
      buys,
      sells,
      dexPaid ? 1 : 0,
      safety ? JSON.stringify(rules) : null,
      safety ? scoreOf(rules, false) : null,
      checked ? at(rnd() * 30) : null,
    );
    if (!info.changes) continue;
    const id = Number(info.lastInsertRowid);
    ctx.demo.track('pulse_tokens', id);
    n++;
    // a made-up price story for the history tab: a pump that fades, a slow bleed, or a rug (rows go with the token)
    if (i % 4 !== 0 && ageMin >= 120) {
      const born = now - ageMin * 60_000;
      const count = Math.min(288, Math.floor(ageMin / 5));
      const fate = rnd();
      const rugAt = 6 + Math.floor(rnd() * (count - 6));
      const p0 = mcap / 1e9 / 3;
      let p = p0;
      const cs: Candle[] = [];
      for (let k = 0; k < count; k++) {
        const o = p;
        const drift = fate < 0.5 && k < 30 ? 0.035 : -0.006;
        p = Math.max(p0 * 1e-4, p * Math.exp(drift + (rnd() - 0.5) * 0.2));
        if (fate < 0.18 && k === rugAt) p *= 0.03;
        cs.push({ t: born + k * 300_000, o, h: Math.max(o, p) * (1 + rnd() * 0.06), l: Math.min(o, p) * (1 - rnd() * 0.06), c: p, v: (vol / 60) * (k < 36 ? 3 : 0.6) * rnd() });
      }
      const { data } = packCandles(cs, born);
      const hi = cs.reduce((a, c) => (c.h > a.h ? c : a), cs[0]!);
      const lo = Math.min(...cs.map((c) => c.l));
      ctx.db
        .prepare('INSERT INTO pulse_candles (token_id, fetched_at, born_at, covers_h, p0, supply, data, candles, max_mult, min_mult, last_mult, peak_min) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(id, at(1), new Date(born).toISOString(), Math.min(24, ageMin / 60), cs[0]!.o, 1e9, data, cs.length, hi.h / cs[0]!.o, lo / cs[0]!.o, cs[cs.length - 1]!.c / cs[0]!.o, Math.round((hi.t - born) / 60_000));
      if (safety) ctx.db.prepare('INSERT INTO pulse_checks (token_id, at, score, checklist) VALUES (?, ?, ?, ?)').run(id, new Date(born + 6 * 60_000).toISOString(), scoreOf(rules, false), JSON.stringify(rules));
    }
    if (i < 30) {
      const e = ev.run(at(i * 0.7), i % 3 === 0 ? 'rugcheck' : 'gt-new', i % 3 === 0 ? 'check' : 'token', i % 3 === 0 ? `${sym} · ${scoreOf(rules, false) ?? '?'}/100` : `${sym} · на кривой pumpfun · $${Math.round(mcap / 1000)}k`, id);
      ctx.demo.track('pulse_events', Number(e.lastInsertRowid));
    }
  }
  const rep = runBacktests(ctx.db, { now: ctx.clock.now(), solUsd: 70.6, fr: { feePct: 1, haircutPct: 1.5, prioritySol: 0.0005 } });
  ctx.demo.track('pulse_backtests', Number(ctx.db.prepare('INSERT INTO pulse_backtests (at, tokens, report) VALUES (?, ?, ?)').run(rep.at, rep.tokens, JSON.stringify(rep)).lastInsertRowid));
  seedLabDemo(ctx, rnd);
  const m = ctx.db.prepare('INSERT INTO pulse_macro (at, fear_greed, fg_label, total_cap, cap_chg_24h, btc_dom, sol_usd) VALUES (?, ?, ?, ?, ?, ?, ?)').run(at(3), 10, 'Extreme Fear', 2.03e12, -5.9, 58.4, 70.6);
  ctx.demo.track('pulse_macro', Number(m.lastInsertRowid));
  const news = ctx.db.prepare('INSERT OR IGNORE INTO pulse_news (source, ext_id, title, url, summary, posted_at, seen_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
  for (const [i, title] of ['Solana memecoin volume climbs as the market shakes', 'Bitcoin ETFs see outflows for a third week', 'Pump.fun launches pass 10,000 a day again'].entries()) {
    const r = news.run('cointelegraph', `demo-${i}`, title, `https://example.com/demo-${i}`, '', at(30 + i * 50), at(30 + i * 50));
    if (r.changes) ctx.demo.track('pulse_news', Number(r.lastInsertRowid));
  }
  return n;
}
