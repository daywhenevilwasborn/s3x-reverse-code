import type { AppContext } from '@main/core/context';
import { checklist, scoreOf } from './checklist';
import type { Candle, SafetyReport, Stage } from './sources';
import { packCandles, runBacktests } from './backtest';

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
  const m = ctx.db.prepare('INSERT INTO pulse_macro (at, fear_greed, fg_label, total_cap, cap_chg_24h, btc_dom, sol_usd) VALUES (?, ?, ?, ?, ?, ?, ?)').run(at(3), 10, 'Extreme Fear', 2.03e12, -5.9, 58.4, 70.6);
  ctx.demo.track('pulse_macro', Number(m.lastInsertRowid));
  const news = ctx.db.prepare('INSERT OR IGNORE INTO pulse_news (source, ext_id, title, url, summary, posted_at, seen_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
  for (const [i, title] of ['Solana memecoin volume climbs as the market shakes', 'Bitcoin ETFs see outflows for a third week', 'Pump.fun launches pass 10,000 a day again'].entries()) {
    const r = news.run('cointelegraph', `demo-${i}`, title, `https://example.com/demo-${i}`, '', at(30 + i * 50), at(30 + i * 50));
    if (r.changes) ctx.demo.track('pulse_news', Number(r.lastInsertRowid));
  }
  return n;
}
