import type { LaunchShares } from './launch';
import type { SafetyReport } from './sources';

/**
 * The memecoin checklist, the way an experienced trader reads a coin, with their limits.
 * Every rule says what it measured and against what, so the screen can show it and the office can later test, on our
 * own history, whether each rule actually tells the winners from the rest. Rules without data stay "unknown" — never
 * guessed. Snipers and bundlers come from the coin's launch read on the chain (launch.ts), when it could be read.
 */
export type RuleState = 'ok' | 'warn' | 'bad' | 'unknown';

export interface RuleResult {
  id: RuleId;
  /** the measured value, % or a count; null when unknown */
  value: number | null;
  state: RuleState;
}

export type RuleId = 'top10' | 'top2' | 'dev' | 'insiders' | 'linked' | 'snipers' | 'bundlers' | 'authority' | 'dexPaid' | 'flow' | 'bots' | 'devHistory';

export interface RuleDef {
  id: RuleId;
  /** the author's limit in words, for the screen */
  limit: string;
  /** how much the rule weighs in the score */
  weight: number;
}

export const RULES: RuleDef[] = [
  { id: 'top10', limit: '≤ 25–30%', weight: 3 },
  { id: 'top2', limit: 'каждый ≤ 4–5%', weight: 2 },
  { id: 'dev', limit: '≤ 5%, лучше ≈ 0', weight: 3 },
  { id: 'insiders', limit: '≤ 15–20%', weight: 2 },
  { id: 'linked', limit: 'нет связанных кошельков', weight: 3 },
  { id: 'snipers', limit: '≤ 15–20%', weight: 2 },
  { id: 'bundlers', limit: '≤ 30–40%', weight: 2 },
  { id: 'authority', limit: 'mint и freeze отключены', weight: 3 },
  { id: 'dexPaid', limit: 'оплачен — хороший знак', weight: 1 },
  { id: 'flow', limit: 'покупателей больше, чем продавцов', weight: 1 },
  // many buys from few wallets, the same small sums every few seconds — bots
  { id: 'bots', limit: '≤ 3 покупки на одного покупателя за час', weight: 1 },
  // (check the developer's record): the coins this wallet launched before, as
  // Pulse saw them. A dev who rugged before, or launched three and more with none migrated, launches the next one alike
  { id: 'devHistory', limit: 'без рагов; не 3+ монеты без миграции', weight: 2 },
];

/** below `ok` is fine, between `ok` and `bad` is a warning, above `bad` is a red flag */
const band = (v: number | null, ok: number, bad: number): RuleState => (v === null ? 'unknown' : v <= ok ? 'ok' : v <= bad ? 'warn' : 'bad');

export interface ChecklistInput {
  safety: SafetyReport | null;
  dexPaid: boolean;
  buysH1: number | null;
  sellsH1: number | null;
  /** unique buyers over the hour (absent in old callers) */
  buyersH1?: number | null;
  /** the developer's earlier coins as Pulse saw them (null: the checker did not name the developer) */
  devHistory?: DevHistory | null;
  /** who bought in the launch block and right after it (null: not read) */
  launch?: LaunchShares | null;
}

/** The coins one wallet launched before this one, counted from Pulse's own base at the moment of the check. */
export interface DevHistory {
  /** earlier coins of the same developer */
  coins: number;
  /** of them: rugged (the checker said so, or the liquidity was pulled) */
  rugs: number;
  /** of them: migrated off the launchpad curve */
  migrated: number;
}

/**
 * The developer's past: a rug before is a red flag; three and more coins with none migrated is a serial launcher, a red
 * flag too; one or two that went nowhere is a warning; a migrated coin and no rugs is fine. A first coin (none seen
 * before) is unknown: Pulse sees only part of the market, a clean slate proves nothing.
 */
export function devRule(h: DevHistory | null | undefined): RuleResult {
  if (!h) return { id: 'devHistory', value: null, state: 'unknown' };
  const state: RuleState = h.rugs > 0 ? 'bad' : h.coins === 0 ? 'unknown' : h.migrated > 0 ? 'ok' : h.coins >= 3 ? 'bad' : 'warn';
  return { id: 'devHistory', value: h.coins, state };
}

export function checklist(input: ChecklistInput): RuleResult[] {
  const s = input.safety;
  const maxTop2 = s && s.top1Pct !== null ? Math.max(s.top1Pct, s.top2Pct ?? 0) : null;
  const flow = input.buysH1 !== null && input.sellsH1 !== null && input.buysH1 + input.sellsH1 >= 10 ? Math.round((input.buysH1 / (input.buysH1 + input.sellsH1)) * 100) : null;
  const perBuyer = input.buysH1 !== null && input.buysH1 >= 20 && input.buyersH1 ? Math.round((input.buysH1 / input.buyersH1) * 10) / 10 : null;
  return [
    { id: 'top10', value: s?.top10Pct ?? null, state: band(s?.top10Pct ?? null, 25, 30) },
    { id: 'top2', value: maxTop2, state: band(maxTop2, 4, 5) },
    { id: 'dev', value: s?.devPct ?? null, state: band(s?.devPct ?? null, 1, 5) },
    { id: 'insiders', value: s?.insiderPct ?? null, state: band(s?.insiderPct ?? null, 15, 20) },
    { id: 'linked', value: s ? s.linkedPct : null, state: s === null || s.linkedPct === null ? 'unknown' : s.linkedPct <= 2 ? 'ok' : s.linkedPct <= 10 ? 'warn' : 'bad' },
    { id: 'snipers', value: input.launch?.snipersPct ?? null, state: band(input.launch?.snipersPct ?? null, 15, 20) },
    { id: 'bundlers', value: input.launch?.bundlersPct ?? null, state: band(input.launch?.bundlersPct ?? null, 30, 40) },
    { id: 'authority', value: s ? Number(s.mintAuthority) + Number(s.freezeAuthority) : null, state: s === null ? 'unknown' : s.mintAuthority || s.freezeAuthority ? 'bad' : 'ok' },
    { id: 'dexPaid', value: input.dexPaid ? 1 : 0, state: input.dexPaid ? 'ok' : 'warn' },
    { id: 'flow', value: flow, state: flow === null ? 'unknown' : flow >= 55 ? 'ok' : flow >= 45 ? 'warn' : 'bad' },
    { id: 'bots', value: perBuyer, state: band(perBuyer, 3, 5) },
    devRule(input.devHistory),
  ];
}

/** points taken off for every red flag, on top of the rule's own share */
export const RED_FLAG_COST = 10;

const POINTS: Record<RuleState, number | null> = { ok: 1, warn: 0.5, bad: 0, unknown: null };

/**
 * 0..100 over the rules that could be measured (unknown ones drop out, they neither help nor hurt), minus a toll for
 * every red flag; a rugged coin or a live mint/freeze authority is 0 whatever else it shows. Null when almost nothing
 * could be measured.
 */
export function scoreOf(results: RuleResult[], rugged: boolean): number | null {
  if (rugged) return 0;
  if (results.some((r) => r.id === 'authority' && r.state === 'bad')) return 0;
  let got = 0;
  let max = 0;
  for (const r of results) {
    const p = POINTS[r.state];
    if (p === null) continue;
    const w = RULES.find((d) => d.id === r.id)!.weight;
    got += p * w;
    max += w;
  }
  if (max < 6) return null;
  // a red flag costs more than its share: one whale or a fat dev bag is enough to walk past a coin
  const flags = results.filter((r) => r.state === 'bad').length;
  return Math.max(0, Math.round((got / max) * 100) - flags * RED_FLAG_COST);
}

/** red flags of a check, for the log line */
/** red flags that rule a coin out of any entry, before a model or a strategy looks at it */
export const HARD_FLAGS: ReadonlySet<string> = new Set(['top10', 'top2', 'dev', 'linked', 'authority']);

export const redFlags = (results: RuleResult[]): RuleId[] => results.filter((r) => r.state === 'bad').map((r) => r.id);
