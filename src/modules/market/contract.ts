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


/** One family of requests over the window: demand, budget, competition, and what our own offers got. */
export interface VentureStats {
  requests: number;
  perMonth: number;
  /** the middle budget in zł, of `budgets` requests that named one */
  budget: number | null;
  budgets: number;
  /** the middle number of offers a request gets */
  competitors: number | null;
  bids: number;
  answered: number;
  won: number;
  lost: number;
}

/** A kind of work that keeps being asked for, with the owner's word on it. */
export interface VentureOpportunity {
  family: string;
  status: 'open' | 'testing' | 'cell' | 'closed' | 'dismissed';
  note: string;
  stats: VentureStats;
  /** zł a month per competitor: a ranking, not a forecast */
  room: number;
  /** too few requests to say much */
  few: boolean;
  /** none of our closed offers here won: our share is most likely below this */
  ourBelow: number | null;
}

/** A small test of one opportunity, within the limits the owner set. */
export interface VentureExperiment {
  id: number;
  family: string;
  hypothesis: string;
  maxOffers: number;
  maxHours: number;
  startsOn: string;
  endsOn: string;
  status: 'running' | 'confirmed' | 'refuted' | 'stopped';
  verdict: string;
  offers: number;
  answered: number;
  won: number;
  closedAt: string | null;
}

/** A line of work born of a paid pilot. */
export interface VentureCell {
  id: number;
  family: string;
  offer: string;
  price: number | null;
  status: 'active' | 'closed';
  createdAt: string;
  closedAt: string | null;
  offers: number;
  won: number;
  revenue: number;
}

/** A channel as it stands: how many went, got an answer, got an order; with none, the share is most likely below `below`. */
export interface ChannelTruth {
  channel: 'useme' | 'letters';
  tries: number;
  closed: number;
  answered: number;
  won: number;
  below: number | null;
}

export interface VentureBoard {
  opportunities: VentureOpportunity[];
  experiments: VentureExperiment[];
  cells: VentureCell[];
  truth: ChannelTruth[];
  /** the newest request read; the site's wall for programs, when it went up */
  dataUntil: string | null;
  wallSince: string | null;
  windowDays: number;
}

export const marketContract = defineContract('market', {
  board: query(NoInput).returns<MarketBoard>(),
  history: query(z.object({ id: zId })).returns<{ at: string; score: number; shopSalesYr: number; results: number | null; via: string }[]>(),
  add: mutation(z.object({ items: z.array(KeywordInput).min(1).max(50) })).returns<{ added: number }>(),
  setActive: mutation(z.object({ id: zId, active: z.boolean() })).returns<MarketRow>(),
  remove: mutation(z.object({ id: zId })).returns<{ ok: true }>(),
  /** measure one phrase now (needs the key) */
  scan: mutation(z.object({ id: zId })).returns<MarketRow>(),
  importBrowser: mutation(z.object({ items: z.array(BrowserMeasure).min(1).max(200) })).returns<{ keywords: number; measurements: number }>(),
  /** Opportunity → Experiment → Business cell */
  ventures: query(NoInput).returns<VentureBoard>(),
  ventureStart: mutation(z.object({ family: z.string().min(1).max(40), hypothesis: z.string().min(10).max(1000), maxOffers: z.number().int().min(1).max(40), maxHours: z.number().int().min(1).max(80), days: z.number().int().min(3).max(60) })).returns<VentureBoard>(),
  ventureStop: mutation(z.object({ id: zId })).returns<VentureBoard>(),
  ventureCell: mutation(z.object({ experimentId: zId, offer: z.string().max(1000) })).returns<VentureBoard>(),
  ventureCellClose: mutation(z.object({ id: zId })).returns<VentureBoard>(),
  ventureDecide: mutation(z.object({ family: z.string().min(1).max(40), status: z.enum(['open', 'dismissed']), note: z.string().max(300).optional() })).returns<VentureBoard>(),
});
