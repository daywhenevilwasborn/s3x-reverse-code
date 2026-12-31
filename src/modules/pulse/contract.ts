import { z } from 'zod';
import { defineContract, mutation, NoInput, query } from '@shared/ipc';
import { zId } from '@shared/schemas';
import type { RuleResult } from './checklist';
import type { PaperAccount, PaperBoard, PaperTrade } from './paper';
import type { EdgeReport } from './analysis';
import type { BacktestReport } from './backtest';
import type { LabBoard } from './lab';
import type { WorldBoard } from './world';
import type { WorldLive } from './worldLive';
import type { CryptoBoard } from './crypto';
import type { CryptoDemoBoard } from './crypto-demo';
import type { DepthLive, DepthMap, DepthTile, TradeReplay } from './depth';
import type { WalletsBoard } from './wallets';
import type { RiskRules } from './risk';
import type { Stage } from './sources';

export type { WorldLive };

/** One token on the board, the way a card shows it. */
export interface PulseToken {
  id: number;
  mint: string;
  symbol: string;
  name: string;
  image: string;
  stage: Stage;
  dex: string;
  foundVia: string;
  createdAt: string | null;
  firstSeenAt: string;
  priceUsd: number | null;
  mcapUsd: number | null;
  liquidityUsd: number | null;
  volM5: number | null;
  volH1: number | null;
  chgM5: number | null;
  chgH1: number | null;
  chgH24: number | null;
  buysH1: number | null;
  sellsH1: number | null;
  dexPaid: boolean;
  boosts: number;
  score: number | null;
  checklist: RuleResult[] | null;
  checkedAt: string | null;
  rugged: boolean;
  tracked: boolean;
  /** the token on DexScreener, for a look in the browser */
  url: string;
}

export interface PulseEvent {
  id: number;
  at: string;
  source: string;
  kind: 'token' | 'news' | 'macro' | 'check' | 'error';
  text: string;
  tokenId: number | null;
}

export interface PulseNews {
  id: number;
  source: string;
  title: string;
  url: string;
  summary: string;
  postedAt: string | null;
}

export interface PulseMacro {
  at: string;
  fearGreed: number | null;
  fgLabel: string;
  totalCap: number | null;
  capChg24h: number | null;
  btcDom: number | null;
  solUsd: number | null;
}

export interface PulseSource {
  id: string;
  label: string;
  lastAt: string | null;
  lastOkAt: string | null;
  lastError: string | null;
  items: number;
}

/** a token as one point of the «brain» cloud */
export interface PulseDot {
  id: number;
  stage: Stage;
  symbol: string;
  score: number | null;
  volH1: number | null;
  mcapUsd: number | null;
  chgH1: number | null;
}

export interface PulseBoard {
  columns: Record<Stage, PulseToken[]>;
  /** the living tokens for the brain's clouds, busiest first */
  cloud: PulseDot[];
  events: PulseEvent[];
  news: PulseNews[];
  macro: PulseMacro | null;
  sources: PulseSource[];
  stats: { tokens: number; checked: number; snapshots: number; today: number; tracked: number };
  /** the collector runs (setting); off = nothing is fetched */
  running: boolean;
}

/** the Pulse department of the office, as the «Агенты» tab shows it */
export interface PulseOffice {
  lessons: { id: number; at: string; text: string; rule: string | null; active: boolean }[];
  edge1: EdgeReport;
  edge6: EdgeReport;
  /** the paper results of each trader (owner, agent:…) */
  byAgent: { by: string; /** a lab strategy by its name */ name?: string; closed: number; wins: number; pnlSol: number }[];
  /** the latest tasks of the department's agents */
  tasks: { id: number; agent: string; title: string; status: string; updatedAt: string; result: string }[];
}

/** the history tab: what is kept, and the last replay of the strategies over it */
export interface PulseHistory {
  report: BacktestReport | null;
  coverage: { tokens: number; candles: number; waiting: number; oldest: string | null; readAtH: number[] };
  runs: { at: string; tokens: number }[];
  risk: RiskRules;
}

export const pulseContract = defineContract('pulse', {
  board: query(NoInput).returns<PulseBoard>(),
  token: query(z.object({ id: zId })).returns<{ token: PulseToken; history: { at: string; priceUsd: number | null; mcapUsd: number | null; volH1: number | null }[] }>(),
  /** run every source now (the button «собрать сейчас») */
  collect: mutation(NoInput).returns<{ ok: true }>(),
  /** the safety check of one token now */
  check: mutation(z.object({ id: zId })).returns<PulseToken>(),
  /** follow a token: its price is written down every few minutes */
  track: mutation(z.object({ id: zId, on: z.boolean() })).returns<PulseToken>(),
  setRunning: mutation(z.object({ on: z.boolean() })).returns<{ running: boolean }>(),

  // the paper account: virtual SOL, real Jupiter quotes, no wallet
  office: query(NoInput).returns<PulseOffice>(),
  setLesson: mutation(z.object({ id: zId, active: z.boolean() })).returns<{ ok: true }>(),
  paper: query(NoInput).returns<PaperBoard>(),
  paperBuy: mutation(
    z.object({
      tokenId: zId,
      sizeSol: z.number().min(0.01).max(1000),
      reason: z.string().trim().min(3).max(500),
      takeProfitPct: z.number().min(1).max(100_000).nullable(),
      stopLossPct: z.number().min(1).max(100).nullable(),
    }),
  ).returns<PaperTrade>(),
  paperSell: mutation(z.object({ id: zId, reason: z.string().max(200).prefault('') })).returns<PaperTrade>(),
  paperMark: mutation(z.object({ id: zId })).returns<PaperTrade>(),
  paperReset: mutation(z.object({ startSol: z.number().min(0.1).max(100_000) })).returns<PaperAccount>(),

  // the history: price stories of the coins and the replay of the strategies over them
  replay: query(NoInput).returns<PulseHistory>(),
  replayRun: mutation(NoInput).returns<BacktestReport>(),

  // the lab: the endless search, its learning trades, and the ladder to the demo account
  lab: query(
    z.object({
      q: z.string().max(100).prefault(''),
      status: z.enum(['all', 'live', 'tried', 'shadow', 'admitted', 'dropped']).prefault('all'),
      family: z.enum(['all', 'momentum', 'dip', 'mcap', 'checked', 'early', 'wave', 'seed']).prefault('all'),
    }),
  ).returns<LabBoard>(),

  // the world around the market: ships, the sky, bets, what people read — and what it means for memecoins
  world: query(NoInput).returns<WorldBoard>(),
  // the live map: a tile of the Earth's picture, the ships and aircraft right now, the key for the world's straits
  worldTile: query(z.object({ src: z.enum(['day', 'night']), z: z.number().int().min(0).max(14), x: z.number().int().min(0), y: z.number().int().min(0) })).returns<{ data: string; type: string } | null>(),
  worldLive: query(z.object({ since: z.number().min(0).optional() })).returns<WorldLive>(),
  // the big coins: their candles, the lab that learns on them, its learning trades
  crypto: query(NoInput).returns<CryptoBoard>(),
  // the crypto demo account: the admitted strategies on perpetuals at live prices, long and short (paper only)
  cryptoDemo: query(NoInput).returns<CryptoDemoBoard>(),
  // one demo trade on its candles
  cryptoTrade: query(z.object({ id: zId })).returns<TradeReplay>(),
  // the depth map: the market as tiles, a pair's order book over the hours, the same book now with its trades
  depthTiles: query(NoInput).returns<DepthTile[]>(),
  depthMap: query(z.object({ pair: z.string().max(20), hours: z.number().min(1).max(48) })).returns<DepthMap>(),
  depthLive: query(z.object({ pair: z.string().max(20) })).returns<DepthLive>(),
  // wallets watched on Solana and their learning copies (demo only)
  wallets: query(NoInput).returns<WalletsBoard>(),
  walletAdd: mutation(z.object({ address: z.string().trim().min(32).max(4000), label: z.string().trim().max(60).default('') })).returns<WalletsBoard>(),
  walletSet: mutation(z.object({ address: z.string().trim().min(32).max(44), status: z.enum(['watch', 'paused']) })).returns<WalletsBoard>(),
  walletRemove: mutation(z.object({ address: z.string().trim().min(32).max(44) })).returns<WalletsBoard>(),
  heliusKey: mutation(z.object({ key: z.string().trim().max(200) })).returns<{ set: boolean }>(),
  worldAisKey: mutation(z.object({ key: z.string().trim().max(200) })).returns<{ set: boolean }>(),
});
