import type { AppContext } from '@main/core/context';
import { nowIso } from '@main/core/clock';
import { hasTable } from '@main/db/util';
import { edgeReport, edgeText } from './analysis';
import { HARD_FLAGS, type RuleResult } from './checklist';
import { PaperDesk } from './paper';
import { applyRisk, dayPnl, dayStart, RISK } from './risk';
import { backtestText, type BacktestReport } from './backtest';
import { LAB, labAdmitted, labText } from './lab';
import { liveCoin, liveSignal } from './live';

/**
 * The Pulse department of the agents' office.
 * The office's own way: code gathers the facts, the model is asked once to judge them (agents/run/recipes.ts), and what the
 * model decides is checked by code before it touches anything. Four roles:
 *   pulse-news      Новостник — what moves the market today, from the news and the market numbers;
 *   pulse-scout     Скаут — the best-checked coins of the day, and what became of yesterday's picks (it checks itself);
 *   pulse-trader    Трейдер (демо) — picks paper entries from candidates the code found, under the lessons; code enforces
 *                   the limits and places them on the paper account (virtual SOL, no wallet);
 *   pulse-reviewer  Ревизор — reads the closed paper trades and the history's verdict on each rule, writes lessons.
 */
export const PULSE_AGENTS = ['pulse-news', 'pulse-scout', 'pulse-trader', 'pulse-reviewer'] as const;

export interface PulseRecipe {
  ask: string;
  evidence: string;
}

/** hard limits of the trader, whatever the model says; the size itself comes from the risk rules (risk.ts) */
export const TRADER_LIMITS = { maxEntries: 2, maxOpen: 10, minSizeSol: 0.05, minScore: 60, defaultTp: 100, defaultSl: 40 };

const usd = (n: number | null) => (n === null ? '—' : n >= 1e6 ? `$${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `$${Math.round(n / 1e3)}k` : `$${Math.round(n)}`);
const pct = (n: number | null) => (n === null ? '—' : `${n > 0 ? '+' : ''}${Math.round(n)}%`);

interface Cand {
  id: number;
  symbol: string;
  stage: string;
  created_at: string | null;
  first_seen_at: string;
  mcap_usd: number | null;
  liquidity_usd: number | null;
  vol_h1: number | null;
  chg_m5: number | null;
  chg_h1: number | null;
  buys_h1: number | null;
  sells_h1: number | null;
  score: number | null;
  checklist: string | null;
  dex_paid: number;
}

const rulesOf = (c: { checklist: string | null }): RuleResult[] => {
  try {
    return c.checklist ? (JSON.parse(c.checklist) as RuleResult[]) : [];
  } catch {
    return [];
  }
};

/** The coins a trader may look at now: checked lately, scored well, none of the hard red flags, really trading. */
export function traderCandidates(ctx: AppContext, limit = 12): Cand[] {
  const since = new Date(ctx.clock.now().getTime() - 3 * 3_600_000).toISOString();
  const rows = ctx.db
    .prepare(
      `SELECT id, symbol, stage, created_at, first_seen_at, mcap_usd, liquidity_usd, vol_h1, chg_m5, chg_h1, buys_h1, sells_h1, score, checklist, dex_paid
       FROM pulse_tokens WHERE rugged = 0 AND checklist IS NOT NULL AND checked_at >= ? AND score >= ? AND COALESCE(vol_h1, 0) >= 2000
         AND id NOT IN (SELECT token_id FROM pulse_paper_trades WHERE status = 'open' AND token_id IS NOT NULL)
       ORDER BY score DESC, vol_h1 DESC LIMIT 60`,
    )
    .all(since, TRADER_LIMITS.minScore) as Cand[];
  return rows.filter((c) => !rulesOf(c).some((r) => r.state === 'bad' && HARD_FLAGS.has(r.id))).slice(0, limit);
}

function candLine(c: Cand, now: number): string {
  const rules = rulesOf(c);
  const warn = rules.filter((r) => r.state === 'warn').map((r) => `${r.id}${r.value === null ? '' : `=${r.value}`}`);
  const bad = rules.filter((r) => r.state === 'bad').map((r) => r.id);
  const age = Math.round((now - new Date(c.created_at ?? c.first_seen_at).getTime()) / 60_000);
  return `#${c.id} ${c.symbol || '?'} · ${c.stage} · ${age} мин · кап ${usd(c.mcap_usd)} · ликв ${usd(c.liquidity_usd)} · объём 1ч ${usd(c.vol_h1)} · 5м ${pct(c.chg_m5)} · 1ч ${pct(c.chg_h1)} · покупки/продажи ${c.buys_h1 ?? '—'}/${c.sells_h1 ?? '—'} · оценка ${c.score}${c.dex_paid ? ' · Dex paid' : ''}${warn.length ? ` · на грани: ${warn.join(', ')}` : ''}${bad.length ? ` · флаги: ${bad.join(', ')}` : ''}`;
}

export function activeLessons(ctx: AppContext, limit = 12): { id: number; text: string }[] {
  if (!hasTable(ctx.db, 'pulse_lessons')) return [];
  const rows = ctx.db.prepare('SELECT id, text, rule FROM pulse_lessons WHERE active = 1 ORDER BY at DESC, id DESC').all() as { id: number; text: string; rule: string | null }[];
  return freshest(rows).slice(0, limit).map(({ id, text }) => ({ id, text }));
}

const ABOUT_RULE = /^(top10|top2|dev|insiders|linked|snipers|bundlers|authority|dexpaid|flow|bots|devhistory|score|hold)$/;

/**
 * What a lesson is about: the checklist rule, its state and the horizon. The reviewer names the same thing anew every
 * evening (bots_red_flag_6h, bots_rf_6h_conservative, bots_red_flag_6h_safe), so 47 lessons stood where about half said
 * the same with older numbers. A name that starts with no known rule stays its own subject.
 */
export function lessonTopic(rule: string | null): string | null {
  if (!rule) return null;
  const words = rule.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  if (!words[0] || !ABOUT_RULE.test(words[0])) return rule.toLowerCase();
  const state = words.find((w) => ['red', 'rf', 'norm', 'warn'].includes(w));
  const bands = words.slice(1).filter((w) => /^\d+$/.test(w));
  return [words[0], state === 'rf' ? 'red' : state, words.find((w) => /^\d+h$/.test(w)), ...bands].filter(Boolean).join(' ');
}

/** Of the lessons on one subject only the newest (`rows` come newest first). */
function freshest<T extends { rule: string | null }>(rows: T[]): T[] {
  const seen = new Set<string>();
  return rows.filter((l) => {
    const topic = lessonTopic(l.rule);
    if (topic === null) return true;
    if (seen.has(topic)) return false;
    seen.add(topic);
    return true;
  });
}

function macroLine(ctx: AppContext): string {
  const m = ctx.db.prepare('SELECT fear_greed, fg_label, cap_chg_24h, sol_usd FROM pulse_macro ORDER BY at DESC LIMIT 1').get() as { fear_greed: number | null; fg_label: string; cap_chg_24h: number | null; sol_usd: number | null } | undefined;
  return m ? `Рынок: страх/жадность ${m.fear_greed ?? '—'} (${m.fg_label}), капитализация за 24ч ${pct(m.cap_chg_24h)}, SOL $${m.sol_usd?.toFixed(2) ?? '—'}.` : 'Рынок: замеров ещё нет.';
}

/** the last replay of the strategies over the history (service.ts writes it every six hours) */
export function lastReplay(ctx: AppContext): BacktestReport | null {
  if (!hasTable(ctx.db, 'pulse_backtests')) return null;
  const r = ctx.db.prepare('SELECT report FROM pulse_backtests ORDER BY id DESC LIMIT 1').get() as { report: string } | undefined;
  try {
    return r ? (JSON.parse(r.report) as BacktestReport) : null;
  } catch {
    return null;
  }
}

// ── recipes ─────────────────────────────────────────────────────────────────

export function newsRecipe(ctx: AppContext): PulseRecipe {
  const since = new Date(ctx.clock.now().getTime() - 12 * 3_600_000).toISOString();
  const news = ctx.db.prepare('SELECT source, title FROM pulse_news WHERE COALESCE(posted_at, seen_at) >= ? ORDER BY COALESCE(posted_at, seen_at) DESC LIMIT 40').all(since) as { source: string; title: string }[];
  return {
    ask: 'Ты Новостник отдела «Пульс». По заголовкам и цифрам рынка ниже: 3–5 пунктов, что сейчас двигает крипторынок (с номером заголовка [n]), отдельно — есть ли что-то про Solana и мемкоины, и общее настроение: риск-он / риск-офф / неясно, одной строкой с причиной. Только то, что есть в данных; не выдумывать цифры и события. Советов «купить X» не давать.',
    evidence: [macroLine(ctx), '', 'Заголовки за 12 часов:', ...news.map((n, i) => `[${i + 1}] ${n.source}: ${n.title}`)].join('\n') || 'нет новостей',
  };
}

export function scoutRecipe(ctx: AppContext): PulseRecipe {
  const now = ctx.clock.now().getTime();
  const day = new Date(now - 24 * 3_600_000).toISOString();
  const best = ctx.db
    .prepare(
      `SELECT t.id, t.symbol, t.stage, t.score, t.checklist, t.mcap_usd, t.vol_h24, t.chg_h24,
              (SELECT mcap_usd FROM pulse_snapshots s WHERE s.token_id = t.id ORDER BY at ASC LIMIT 1) AS first_mcap
       FROM pulse_tokens t WHERE t.checked_at >= ? AND t.score IS NOT NULL ORDER BY t.score DESC, t.vol_h24 DESC LIMIT 15`,
    )
    .all(day) as { id: number; symbol: string; stage: string; score: number; checklist: string | null; mcap_usd: number | null; vol_h24: number | null; chg_h24: number | null; first_mcap: number | null }[];
  // its own picks of the last report, and what became of them: the scout checks itself
  const prev = ctx.state.get('pulse.scout.picks');
  let self = 'Прошлых выборов нет.';
  if (prev) {
    try {
      const ids = JSON.parse(prev) as number[];
      const rows = ids.map((id) => ctx.db.prepare('SELECT symbol, mcap_usd, rugged FROM pulse_tokens WHERE id = ?').get(id) as { symbol: string; mcap_usd: number | null; rugged: number } | undefined).filter(Boolean);
      const at = JSON.parse(ctx.state.get('pulse.scout.mcaps') ?? '{}') as Record<string, number>;
      self = rows.length ? rows.map((r, i) => `${r!.symbol}: кап тогда ${usd(at[String(ids[i])] ?? null)}, сейчас ${usd(r!.mcap_usd)}${r!.rugged ? ' (RUG)' : ''}`).join('\n') : 'Прошлые выборы больше не в базе (забыты как мёртвые).';
    } catch {
      self = 'Прошлые выборы не прочитались.';
    }
  }
  ctx.state.set('pulse.scout.picks', JSON.stringify(best.slice(0, 5).map((b) => b.id)));
  ctx.state.set('pulse.scout.mcaps', JSON.stringify(Object.fromEntries(best.slice(0, 5).map((b) => [String(b.id), b.mcap_usd ?? 0]))));
  return {
    ask: 'Ты Скаут отдела «Пульс». 1) Сначала честно: что стало с твоими прошлыми выборами (рост/падение/раг) и что это говорит о чек-листе. 2) Из списка ниже — 3–5 самых чистых монет суток с короткой причиной по правилам чек-листа (топ-10, разработчик, инсайдеры, связанные кошельки, поток покупок), и чем каждая рискует. Только цифры из данных. Это исследование, не совет покупать.',
    evidence: [macroLine(ctx), '', 'Что стало с прошлыми выборами:', self, '', 'Лучшие по проверке за сутки:', ...best.map((b) => `#${b.id} ${b.symbol} · ${b.stage} · оценка ${b.score} · кап ${usd(b.mcap_usd)} (при первом замере ${usd(b.first_mcap)}) · объём 24ч ${usd(b.vol_h24)} · 24ч ${pct(b.chg_h24)} · флаги: ${rulesOf(b).filter((r) => r.state === 'bad').map((r) => r.id).join(', ') || 'нет'}`)].join('\n'),
  };
}

export function traderRecipe(ctx: AppContext): PulseRecipe {
  const now = ctx.clock.now().getTime();
  const paper = new PaperDesk(ctx).board();
  const cands = traderCandidates(ctx);
  const lessons = activeLessons(ctx);
  const edge = hasTable(ctx.db, 'pulse_snapshots') ? edgeText(edgeReport(ctx.db, 360)) : '';
  const ok = labAdmitted(ctx.db);
  return {
    ask: [
      ok.length
        ? `Допущены к демо-счёту учебными сделками вперёд (только под ними можно входить, тейк/стоп/трейлинг/срок задаёт стратегия): ${ok.map((s) => `${s.id} — ${s.about}`).join(' | ')}. Код сам входит по ним каждую минуту; ты можешь добавить вход, если сигнал стратегии на кандидате держится сейчас.`
        : `Ни одна стратегия ещё не допущена к демо-счёту (Лаборатория: история отбирает кандидатов, потом каждая торгует учебными сделками вперёд; допуск — от ${LAB.admit.minFwd} учебных сделок в плюс выше планки удачи). Входов НЕ делать: ответь пустым decisions и коротко напиши, какая стратегия Лаборатории ближе всего к допуску и чего ей не хватает.`,
      'Ты Трейдер ДЕМО-счёта отдела «Пульс» (виртуальные SOL, реальных денег нет). Реши, входить ли сейчас, только по данным ниже и по урокам Ревизора.',
      `Ограничения (код всё равно их проверит): не больше ${TRADER_LIMITS.maxEntries} входов за раз, только монеты из списка кандидатов (по номеру #id), открытых позиций всего не больше ${TRADER_LIMITS.maxOpen}. Не входить — тоже решение, если кандидаты слабые или уроки против.`,
      `Размер считает код по правилам риска: одна монета ≤ ${RISK.maxPositionPct}% счёта (раг забирает всё), потеря на стопе вместе с комиссиями ≤ ${RISK.maxStopLossPct}% счёта, все позиции вместе ≤ ${RISK.maxExposurePct}%, при минусе дня ${RISK.dailyStopPct}% входы стоп. Цель — терять меньше по объёму: важна не доля сделок в плюс, а сколько SOL приносит средняя сделка. Узкий стоп даёт больший размер, широкий — меньший; выбирай стоп по монете, а не ради размера.`,
      'Ответ: сначала блок ```json {"decisions":[{"tokenId":123,"strategy":"id-стратегии","reason":"..."}]}``` (пустой список, если не входишь), потом 2–4 строки, почему. В reason — конкретные цифры кандидата и какой урок за вход.',
    ].join('\n'),
    evidence: [
      macroLine(ctx),
      `Счёт: свободно ${paper.account.cashSol.toFixed(3)} SOL, стоимость ${paper.equitySol.toFixed(3)} SOL, закрыто сделок ${paper.stats.closed}, в плюс ${paper.stats.winRate ?? '—'}%, профит-фактор ${paper.stats.profitFactor ?? '—'}.`,
      `По объёму: средняя сделка ${paper.stats.expectancySol ?? '—'} SOL, средний выигрыш ${paper.stats.avgWinSol ?? '—'} SOL, средний проигрыш ${paper.stats.avgLossSol ?? '—'} SOL, худшая сделка ${paper.stats.worstSol ?? '—'} SOL (${paper.stats.worstPctOfEquity ?? '—'}% счёта). Сегодня: ${dayPnl(ctx.db, dayStart(ctx.clock.now())).toFixed(3)} SOL.`,
      `Открытые позиции (${paper.open.length}): ${paper.open.map((o) => `${o.symbol} ${o.valueSol === null ? '—' : pct(((o.valueSol - o.costSol) / o.costSol) * 100)}`).join(', ') || 'нет'}.`,
      '',
      `Уроки Ревизора (${lessons.length}):`,
      ...(lessons.length ? lessons.map((l) => `- ${l.text}`) : ['- пока нет: торгуем осторожно, малым размером']),
      '',
      'Что говорит история (как правила чек-листа предсказывали цену):',
      edge || 'истории пока мало',
      '',
      backtestText(lastReplay(ctx)),
      '',
      labText(ctx),
      '',
      `Кандидаты (${cands.length}; уже отсеяны монеты с флагами топ-10/топ-2/разработчик/связанные/права):`,
      ...(cands.length ? cands.map((c) => candLine(c, now)) : ['нет кандидатов: входить не в кого']),
    ].join('\n'),
  };
}

export function reviewerRecipe(ctx: AppContext): PulseRecipe {
  const since = ctx.state.get('pulse.reviewer.since') ?? '1970-01-01T00:00:00.000Z';
  const trades = ctx.db
    .prepare("SELECT id, symbol, stage, opened_by, reason, rules_at_entry, score_at_entry, fear_greed, pnl_pct, best_pct, worst_pct, exit_reason FROM pulse_paper_trades WHERE status = 'closed' AND closed_at > ? ORDER BY closed_at LIMIT 40")
    .all(since) as { id: number; symbol: string; stage: string; opened_by: string; reason: string; rules_at_entry: string | null; score_at_entry: number | null; fear_greed: number | null; pnl_pct: number | null; best_pct: number | null; worst_pct: number | null; exit_reason: string | null }[];
  const lessons = activeLessons(ctx, 30);
  const edge1 = edgeText(edgeReport(ctx.db, 60));
  const edge6 = edgeText(edgeReport(ctx.db, 360));
  return {
    ask: [
      'Ты Ревизор отдела «Пульс». Разбери закрытые демо-сделки, то, что история говорит о правилах чек-листа, и проверку стратегий на истории. Найди, что повторяется у убыточных и у прибыльных, и запиши уроки для Трейдера. Смотри на объём, не на долю сделок в плюс: сколько SOL приносит средняя сделка и сколько забирает худшая. Стратегия, которая не лучше случайного входа, — не преимущество.',
      'Урок — одно правило в одну строку, проверяемое по данным («инсайдеры > 15% → 4 из 5 сделок в минус: не входить»). Не больше 5 новых. Если старый урок опровергнут данными — укажи его номер в retire. Вход, который в среднем теряет, не бывает «базовым» или «безопасным», даже если он лучше случайного: такой урок звучит «не входить».',
      'Ответ: сначала блок ```json {"lessons":[{"text":"...","rule":"insiders","trades":[1,2]}],"retire":[3]}```, потом 3–6 строк разбора. Только цифры из данных; если данных мало — так и напиши и уроков не выдумывай.',
    ].join('\n'),
    evidence: [
      `Действующие уроки: ${lessons.map((l) => `#${l.id} ${l.text}`).join(' | ') || 'нет'}`,
      '',
      `Закрытые сделки с прошлого разбора (${trades.length}):`,
      ...trades.map((t) => {
        const bad = rulesOf({ checklist: t.rules_at_entry }).filter((r) => r.state !== 'ok').map((r) => `${r.id}:${r.state}${r.value === null ? '' : `=${r.value}`}`);
        return `#${t.id} ${t.symbol} · ${t.stage} · ${t.opened_by} · оценка ${t.score_at_entry ?? '—'} · страх/жадность ${t.fear_greed ?? '—'} · итог ${pct(t.pnl_pct)} (лучшее ${pct(t.best_pct)}, худшее ${pct(t.worst_pct)}) · ${t.exit_reason ?? ''} · не норма: ${bad.join(', ') || 'всё норма'} · почему вошли: ${t.reason}`;
      }),
      '',
      'История правил (1 час):',
      edge1,
      '',
      'История правил (6 часов):',
      edge6,
      '',
      backtestText(lastReplay(ctx)),
      '',
      labText(ctx),
    ].join('\n'),
  };
}

// ── after the model ─────────────────────────────────────────────────────────

/** the first ```json block (or the first {...} object) of an answer */
export function jsonBlock(answer: string): unknown {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(answer);
  const raw = fenced ? fenced[1]! : (/\{[\s\S]*\}/.exec(answer)?.[0] ?? '');
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/** The trader's decisions, checked by code and placed on the paper account. Returns what happened, line by line. */
export async function applyTrader(ctx: AppContext, answer: string): Promise<string[]> {
  const j = jsonBlock(answer) as { decisions?: unknown } | null;
  const list = Array.isArray(j?.decisions) ? (j!.decisions as Record<string, unknown>[]) : [];
  if (!list.length) return ['входов нет'];
  const desk = new PaperDesk(ctx);
  const allowed = new Set(traderCandidates(ctx, 30).map((c) => c.id));
  const out: string[] = [];
  const since = dayStart(ctx.clock.now());
  let entries = 0;
  for (const d of list) {
    const b = desk.board();
    const id = Number(d['tokenId']);
    const reason = typeof d['reason'] === 'string' ? d['reason'].trim().slice(0, 400) : '';
    if (entries >= TRADER_LIMITS.maxEntries) {
      out.push(`#${id}: не вошла — больше ${TRADER_LIMITS.maxEntries} входов за раз`);
      continue;
    }
    if (b.open.length >= TRADER_LIMITS.maxOpen) {
      out.push(`#${id}: не вошла — уже ${b.open.length} открытых позиций`);
      continue;
    }
    if (!allowed.has(id)) {
      out.push(`#${id}: не вошла — не из списка кандидатов (или уже куплена)`);
      continue;
    }
    if (reason.length < 10) {
      out.push(`#${id}: не вошла — нет причины`);
      continue;
    }
    // only under a strategy the history admitted, and only when its entry holds on the coin right now
    const sid = typeof d['strategy'] === 'string' ? d['strategy'] : '';
    const strat = labAdmitted(ctx.db).find((s) => s.id === sid);
    if (!strat) {
      out.push(`#${id}: не вошла — стратегия «${sid || 'не указана'}» не допущена к демо-счёту`);
      continue;
    }
    const live = liveCoin(ctx, id);
    const why = live ? liveSignal(strat, live) : 'нет монеты';
    if (why) {
      out.push(`#${id}: не вошла — сигнал ${strat.id} сейчас не держится (${why})`);
      continue;
    }
    const tp = strat.tp;
    const sl = strat.sl;
    const asked = Number.POSITIVE_INFINITY;
    const openCostSol = b.open.reduce((s, o) => s + o.costSol, 0);
    const risk = applyRisk(asked, sl, { equitySol: b.equitySol, openCostSol, dayPnlSol: dayPnl(ctx.db, since) }, TRADER_LIMITS.minSizeSol);
    if (!risk.sizeSol) {
      out.push(`#${id}: не вошла — ${risk.why}`);
      continue;
    }
    try {
      const t = await desk.buy({ tokenId: id, sizeSol: Math.floor(risk.sizeSol * 1000) / 1000, reason, takeProfitPct: tp, stopLossPct: sl, by: 'agent:pulse-trader', strategy: strat.id, holdMin: strat.holdMin, ...(strat.trail ? { trailPct: strat.trail, trailArmPct: strat.trailArm ?? 0 } : {}) });
      entries++;
      out.push(`#${id} ${t.symbol}: куплено на демо ${t.costSol.toFixed(3)} SOL, тейк +${tp}%, стоп −${sl}%${risk.why ? ` (${risk.why})` : ''}`);
    } catch (e) {
      out.push(`#${id}: не вошла — ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return out;
}

/** The reviewer's lessons, saved (at most five new), and the ones it retired switched off. */
export function applyReviewer(ctx: AppContext, answer: string): string[] {
  const j = jsonBlock(answer) as { lessons?: unknown; retire?: unknown } | null;
  const now = nowIso(ctx.clock);
  const out: string[] = [];
  const lessons = Array.isArray(j?.lessons) ? (j!.lessons as Record<string, unknown>[]) : [];
  const put = ctx.db.prepare('INSERT INTO pulse_lessons (at, text, rule, trades) VALUES (?, ?, ?, ?)');
  for (const l of lessons.slice(0, 5)) {
    const text = typeof l['text'] === 'string' ? l['text'].trim().slice(0, 300) : '';
    if (text.length < 8) continue;
    const trades = Array.isArray(l['trades']) ? (l['trades'] as unknown[]).map(Number).filter(Number.isFinite).slice(0, 40) : [];
    put.run(now, text, typeof l['rule'] === 'string' ? l['rule'].slice(0, 30) : null, JSON.stringify(trades));
    out.push(`урок: ${text}`);
  }
  const retire = Array.isArray(j?.retire) ? (j!.retire as unknown[]).map(Number).filter(Number.isFinite).slice(0, 10) : [];
  for (const id of retire) if (ctx.db.prepare('UPDATE pulse_lessons SET active = 0 WHERE id = ? AND active = 1').run(id).changes) out.push(`снят урок #${id}`);
  // an older lesson on the same subject steps back for the newer one (its row stays: «вернуть» in Пульс → Агенты)
  const active = ctx.db.prepare('SELECT id, rule FROM pulse_lessons WHERE active = 1 ORDER BY at DESC, id DESC').all() as { id: number; rule: string | null }[];
  const keep = new Set(freshest(active).map((l) => l.id));
  const old = active.filter((l) => !keep.has(l.id));
  for (const l of old) ctx.db.prepare('UPDATE pulse_lessons SET active = 0 WHERE id = ?').run(l.id);
  if (old.length) out.push(`заменены новыми о том же: ${old.map((l) => `#${l.id}`).join(', ')}`);
  ctx.state.set('pulse.reviewer.since', now);
  return out.length ? out : ['новых уроков нет'];
}
