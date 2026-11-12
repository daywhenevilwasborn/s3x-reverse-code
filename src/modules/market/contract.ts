import { z } from 'zod';
import { defineContract, mutation, NoInput, query } from '@shared/ipc';
import { zId } from '@shared/schemas';
import type { Verdict } from './score';

export interface MarketShopRef {
  name: string;
  sales: number | null;
  since: number | null;
}

/** One watched phrase with its latest measurement. */
export interface MarketRow {
  id: number;
  keyword: string;
  niche: string;
  product: string;
  source: string;
  active: boolean;
  note: string;
  lastCheckedAt: string | null;
  measurements: number;
  via: string | null;
  results: number | null;
  medianUsd: number | null;
  shopSalesYr: number;
  youngWinners: number;
  /** sales a year of those young winners: how much a newcomer can take */
  youngSalesYr: number;
  /** leading shops with 50k+ sales: a newcomer cannot move them */
  giants: number;
  score: number | null;
  verdict: Verdict | null;
  /** score change against the previous measurement: the market moving under us */
  trend: number | null;
  topShops: MarketShopRef[];
}

export interface MarketStatus {
  hasKey: boolean;
  watching: number;
  measuredToday: number;
  lastScanAt: string | null;
  lastError: string | null;
  /** minutes between two measurements of the watch */
  everyMin: number;
}

export interface MarketBoard {
  rows: MarketRow[];
  status: MarketStatus;
  counts: Record<Verdict, number>;
}

export const KeywordInput = z.object({
  keyword: z.string().trim().toLowerCase().min(2).max(120),
  niche: z.string().trim().toLowerCase().max(60).prefault(''),
  product: z.string().trim().toLowerCase().max(60).prefault(''),
});
export type KeywordInput = z.output<typeof KeywordInput>;

/** A measurement read by hand in a browser (the first research), to start the history before the API key exists. */
export const BrowserMeasure = KeywordInput.extend({
  at: z.string().min(10).max(40),
  pages: z.number().int().min(0).max(1000),
  sampled: z.number().int().min(0).max(1000),
  medianPrice: z.number().min(0).nullable(),
  currency: z.string().max(3),
  shops: z.array(z.object({ name: z.string().max(80), sales: z.number().int().min(0).nullable(), since: z.number().int().min(2000).max(2100).nullable() })).max(20),
  note: z.string().max(500).prefault(''),
});
export type BrowserMeasure = z.output<typeof BrowserMeasure>;

export const marketContract = defineContract('market', {
  board: query(NoInput).returns<MarketBoard>(),
  history: query(z.object({ id: zId })).returns<{ at: string; score: number; shopSalesYr: number; results: number | null; via: string }[]>(),
  add: mutation(z.object({ items: z.array(KeywordInput).min(1).max(50) })).returns<{ added: number }>(),
  setActive: mutation(z.object({ id: zId, active: z.boolean() })).returns<MarketRow>(),
  remove: mutation(z.object({ id: zId })).returns<{ ok: true }>(),
  /** measure one phrase now (needs the key) */
  scan: mutation(z.object({ id: zId })).returns<MarketRow>(),
  importBrowser: mutation(z.object({ items: z.array(BrowserMeasure).min(1).max(200) })).returns<{ keywords: number; measurements: number }>(),
});
