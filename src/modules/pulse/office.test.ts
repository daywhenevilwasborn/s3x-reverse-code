import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { edgeReport } from './analysis';
import { VARIANTS } from './backtest';
import { checklist, scoreOf } from './checklist';
import { activeLessons, applyReviewer, applyTrader, jsonBlock, lessonTopic, traderCandidates, traderRecipe } from './office';
import type { SafetyReport } from './sources';

let app: TestApp;
afterEach(() => app?.close());

const SOL = 'So11111111111111111111111111111111111111112';
const safety = (over: Partial<SafetyReport> = {}): SafetyReport => ({
  holders: 400,
  top10Pct: 18,
  top1Pct: 3,
  top2Pct: 2.5,
  devPct: 0.5,
  insiderPct: 4,
  linkedPct: 0,
  linkedNetworks: 0,
  mintAuthority: false,
  freezeAuthority: false,
  rugged: false,
  risks: [],
  launchpad: 'Pump.Fun',
  ...over,
});

let n = 0;
function token(a: TestApp, s: SafetyReport, extra: { vol?: number; checkedAgo?: number } = {}): number {
  const now = a.ctx.clock.now().getTime();
  const rules = checklist({ safety: s, dexPaid: true, buysH1: 80, sellsH1: 40 });
  const mint = `Mint${String(++n).padStart(4, '0')}${'x'.repeat(30)}`.slice(0, 40).replace(/x/g, 'A');
  return Number(
    a.ctx.db
      .prepare(
        `INSERT INTO pulse_tokens (mint, symbol, stage, first_seen_at, updated_at, created_at, vol_h1, buys_h1, sells_h1, dex_paid, checklist, score, checked_at, mcap_usd)
         VALUES (?, ?, 'final', ?, ?, ?, ?, 80, 40, 1, ?, ?, ?, 40000)`,
      )
      .run(mint, `T${n}`, new Date(now - 3_600_000).toISOString(), new Date(now).toISOString(), new Date(now - 3_600_000).toISOString(), extra.vol ?? 20_000, JSON.stringify(rules), scoreOf(rules, false), new Date(now - (extra.checkedAgo ?? 10) * 60_000).toISOString()).lastInsertRowid,
  );
}

const quotes = (url: string): Response => {
  if (!url.includes('/quote')) return new Response('nope', { status: 404 });
  const u = new URL(url);
  const amount = Number(u.searchParams.get('amount'));
  return Response.json({ outAmount: String(u.searchParams.get('inputMint') === SOL ? amount * 1000 : Math.floor(amount / 1000)), priceImpactPct: '0.01' });
};

describe('pulse office', () => {
  it('candidates are clean, scored, trading and recently checked', () => {
    app = createTestApp({ now: '2026-11-28T13:00:00', modules: ['pulse'] });
    const good = token(app, safety());
    const whale = token(app, safety({ top1Pct: 30, top10Pct: 60 }));
    const linked = token(app, safety({ linkedPct: 40 }));
    const quiet = token(app, safety(), { vol: 100 });
    const stale = token(app, safety(), { checkedAgo: 600 });
    const ids = traderCandidates(app.ctx).map((c) => c.id);
    expect(ids).toEqual([good]);
    expect(ids).not.toContain(whale);
    expect(ids).not.toContain(linked);
    expect(ids).not.toContain(quiet);
    expect(ids).not.toContain(stale);
    expect(traderRecipe(app.ctx).evidence).toContain(`#${good} `);
  });

  it('the trader is held to its limits by code, whatever the model says', async () => {
    app = createTestApp({ now: '2026-11-28T13:00:00', modules: ['pulse'] });
    app.http.handler = quotes;
    const a = token(app, safety());
    const b = token(app, safety());
    const c = token(app, safety());
    const bad = token(app, safety({ devPct: 30 }));
    // the lab admitted one strategy (forward, on learning trades); the trader may enter only under it, and only when its entry holds now
    const ck = VARIANTS.find((v) => v.id === 'ck-tp50-sl20')!;
    app.ctx.db
      .prepare("INSERT INTO pulse_lab (id, family, name, about, strategy, born_at, status, fwd_n, fwd_z) VALUES (?, 'seed', ?, ?, ?, '2026-11-28T12:00:00Z', 'admitted', 40, 3)")
      .run(ck.id, ck.name, ck.about, JSON.stringify(ck));
    const answer = `\`\`\`json
{"decisions":[
  {"tokenId":${bad},"strategy":"ck-tp50-sl20","sizeSol":1,"reason":"разработчик держит много, но график красивый"},
  {"tokenId":${a},"strategy":"ck-tp50-sl20","sizeSol":50,"takeProfitPct":300,"stopLossPct":80,"reason":"чистый чек-лист, покупателей вдвое больше"},
  {"tokenId":${b},"strategy":"early-momentum","reason":"стратегия, которую история не допустила"},
  {"tokenId":${c},"strategy":"ck-tp50-sl20","reason":"Dex paid, топ-10 18%, инсайдеров 4%"},
  {"tokenId":${b},"strategy":"ck-tp50-sl20","reason":"третий вход за раз, лимит"}
]}
\`\`\``;
    const out = await applyTrader(app.ctx, answer);
    expect(out[0]).toContain('не из списка кандидатов');
    // the size, the take and the stop come from the code and the strategy, not from the model
    expect(out[1]).toMatch(/куплено на демо 0\.20\d SOL, тейк \+50%, стоп −20%/);
    expect(out[2]).toContain('не допущена к демо-счёту');
    expect(out[3]).toContain('куплено на демо');
    expect(out[4]).toContain('больше 2 входов');
    const trades = app.ctx.db.prepare("SELECT opened_by, size_sol FROM pulse_paper_trades WHERE status = 'open'").all() as { opened_by: string; size_sol: number }[];
    expect(trades).toHaveLength(2);
    expect(trades.every((t) => t.opened_by === 'agent:pulse-trader')).toBe(true);
    expect(await applyTrader(app.ctx, 'не вхожу: кандидаты слабые')).toEqual(['входов нет']);
  });

  it('the reviewer writes lessons and retires the ones the data disproved', () => {
    app = createTestApp({ now: '2026-11-28T13:00:00', modules: ['pulse'] });
    app.ctx.db.prepare("INSERT INTO pulse_lessons (at, text) VALUES ('2026-11-27T10:00:00Z', 'старый урок')").run();
    const out = applyReviewer(app.ctx, 'Разбор.\n```json\n{"lessons":[{"text":"инсайдеры > 15% → 4 из 5 в минус: не входить","rule":"insiders","trades":[1,2]},{"text":"x"}],"retire":[1]}\n```');
    expect(out).toEqual(['урок: инсайдеры > 15% → 4 из 5 в минус: не входить', 'снят урок #1']);
    const active = app.ctx.db.prepare('SELECT text FROM pulse_lessons WHERE active = 1').all() as { text: string }[];
    expect(active.map((l) => l.text)).toEqual(['инсайдеры > 15% → 4 из 5 в минус: не входить']);
    expect(jsonBlock('no json here')).toBeNull();
  });

  it('a newer lesson about the same rule, state and horizon takes the place of the older one (24.12)', () => {
    expect(lessonTopic('bots_red_flag_6h')).toBe(lessonTopic('bots_rf_6h_conservative'));
    expect(lessonTopic('bots_red_flag_1h')).not.toBe(lessonTopic('bots_red_flag_6h'));
    expect(lessonTopic('score_40_69')).not.toBe(lessonTopic('score_70_100'));
    expect(lessonTopic('lab_forward')).not.toBe(lessonTopic('lab_admission'));
    app = createTestApp({ now: '2026-12-24T21:00:00', modules: ['pulse'] });
    const put = app.ctx.db.prepare('INSERT INTO pulse_lessons (at, text, rule) VALUES (?, ?, ?)');
    put.run('2026-12-20T10:00:00Z', 'боты, старые цифры', 'bots_red_flag_6h');
    put.run('2026-12-21T10:00:00Z', 'боты, новее', 'bots_rf_6h_conservative');
    put.run('2026-12-21T11:00:00Z', 'без темы', null);
    // the Trader reads the newest on each subject even before the next evening
    expect(activeLessons(app.ctx).map((l) => l.text)).toEqual(['без темы', 'боты, новее']);
    const out = applyReviewer(app.ctx, '```json\n{"lessons":[{"text":"боты, сегодняшние цифры","rule":"bots_red_flag_6h_safe"}],"retire":[]}\n```');
    expect(out).toEqual(['урок: боты, сегодняшние цифры', 'заменены новыми о том же: #2, #1']);
    expect(activeLessons(app.ctx).map((l) => l.text)).toEqual(['боты, сегодняшние цифры', 'без темы']);
  });

  it('the history tells how each score band did after the check', () => {
    app = createTestApp({ now: '2026-11-28T13:00:00', modules: ['pulse'] });
    const put = app.ctx.db.prepare('INSERT INTO pulse_snapshots (token_id, at, price_usd) VALUES (?, ?, ?)');
    const t0 = app.ctx.clock.now().getTime() - 8 * 3_600_000;
    const mk = (score: number, after: number) => {
      const s = safety();
      const id = token(app, s);
      app.ctx.db.prepare('UPDATE pulse_tokens SET score = ?, checked_at = ? WHERE id = ?').run(score, new Date(t0).toISOString(), id);
      put.run(id, new Date(t0).toISOString(), 1);
      put.run(id, new Date(t0 + 60 * 60_000).toISOString(), after);
    };
    mk(80, 2.5);
    mk(75, 1.2);
    mk(20, 0.1);
    const r = edgeReport(app.ctx.db, 60);
    expect(r.all.n).toBe(3);
    expect(r.byScore.find((b) => b.bucket === '70–100')!.outcome).toMatchObject({ n: 2, doubled: 50 });
    expect(r.byScore.find((b) => b.bucket === '0–39')!.outcome).toMatchObject({ n: 1, died: 100 });
  });
});

describe('pulse office rhythm', () => {
  it('gives the department its tasks only when the office runs by itself, never twice while one waits', async () => {
    app = createTestApp({ now: '2026-11-28T21:30:00', modules: ['pulse', 'agents'] });
    const { scheduleOffice } = await import('./main');
    const { agentsService } = await import('../agents/services');
    const now = app.ctx.clock.now();
    expect(scheduleOffice(app.ctx, now)).toBe(0);
    agentsService(app.ctx).setMeta('autorun', '1');
    // the lab admitted a strategy: the trader has something to enter under
    const ck = VARIANTS.find((v) => v.id === 'ck-tp50-sl20')!;
    app.ctx.db
      .prepare("INSERT INTO pulse_lab (id, family, name, about, strategy, born_at, status, fwd_n, fwd_z) VALUES (?, 'seed', ?, ?, ?, '2026-11-28T12:00:00Z', 'admitted', 40, 3)")
      .run(ck.id, ck.name, ck.about, JSON.stringify(ck));
    expect(scheduleOffice(app.ctx, now)).toBe(4);
    const titles = (app.ctx.db.prepare("SELECT t.title FROM agent_tasks t JOIN agents a ON a.id = t.agent_id WHERE a.slug LIKE 'pulse-%' ORDER BY t.id").all() as { title: string }[]).map((r) => r.title);
    expect(titles).toEqual(['Пульс: что двигает рынок', 'Пульс: чистые монеты суток', 'Пульс: демо-входы', 'Пульс: разбор сделок и уроки']);
    // three hours later the trader is due again, but its task still waits: no second one
    expect(scheduleOffice(app.ctx, new Date(now.getTime() + 3.5 * 3_600_000))).toBe(0);
  });

  it('does not call the trader while no strategy is admitted: the code knows the answer (11.12)', async () => {
    app = createTestApp({ now: '2026-11-28T21:30:00', modules: ['pulse', 'agents'] });
    const { scheduleOffice } = await import('./main');
    const { agentsService } = await import('../agents/services');
    const office = agentsService(app.ctx);
    office.setMeta('autorun', '1');
    const now = app.ctx.clock.now();
    expect(scheduleOffice(app.ctx, now)).toBe(3);
    const trader = () => app.ctx.db.prepare("SELECT COUNT(*) AS n FROM agent_tasks t JOIN agents a ON a.id = t.agent_id WHERE a.slug = 'pulse-trader'").get() as { n: number };
    expect(trader().n).toBe(0);
    // written down once for the morning summary, not every hour
    for (let h = 1; h <= 5; h++) scheduleOffice(app.ctx, new Date(now.getTime() + h * 3_600_000 + 60_000));
    const skips = app.ctx.db.prepare("SELECT reason FROM agent_decisions WHERE source = 'routine' AND kind = 'skip'").all() as { reason: string }[];
    expect(skips).toHaveLength(1);
    expect(skips[0]!.reason).toMatch(/^Трейдера Пульса не зову: ни одна стратегия не допущена/);
    expect(trader().n).toBe(0);
    // the lab admits one: the next hour the trader is called
    const ck = VARIANTS.find((v) => v.id === 'ck-tp50-sl20')!;
    app.ctx.db
      .prepare("INSERT INTO pulse_lab (id, family, name, about, strategy, born_at, status, fwd_n, fwd_z) VALUES (?, 'seed', ?, ?, ?, '2026-11-28T12:00:00Z', 'admitted', 40, 3)")
      .run(ck.id, ck.name, ck.about, JSON.stringify(ck));
    scheduleOffice(app.ctx, new Date(now.getTime() + 6.5 * 3_600_000));
    expect(trader().n).toBe(1);
  });
});
