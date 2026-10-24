import { z } from 'zod';
import type { DayKey } from '@shared/dates';
import { defineContract, mutation, NoInput, query } from '@shared/ipc';
import { zDayKey, zId, zTitle, zUrlOrEmpty } from '@shared/schemas';

export const BID_PLATFORMS = ['useme', 'fiverr', 'upwork', 'freelancer', 'pph', 'other'] as const;
export type BidPlatform = (typeof BID_PLATFORMS)[number];
export const BID_STATUSES = ['sent', 'chosen', 'won', 'lost', 'withdrawn'] as const;
export type BidStatus = (typeof BID_STATUSES)[number];
export const BID_CURRENCIES = ['PLN', 'USD', 'EUR'] as const;
export type BidCurrency = (typeof BID_CURRENCIES)[number];

/** an offer that has been waiting this long without an answer is "silent" */
export const SILENT_AFTER_DAYS = 2;

export interface Bid {
  id: number;
  platform: BidPlatform;
  title: string;
  client: string;
  url: string;
  price: number;
  currency: BidCurrency;
  days: number | null;
  sentOn: DayKey;
  status: BidStatus;
  followUpOn: DayKey | null;
  notes: string;
  /** what is left in the hand (Useme in PLN only: its commission and tax); null when it cannot be told */
  netEstimate: number | null;
  /** days since the offer was sent, only while it waits for an answer */
  waitingDays: number | null;
  createdAt: string;
  updatedAt: string;
}

const bidFields = z.object({
  platform: z.enum(BID_PLATFORMS),
  title: zTitle,
  client: z.string().trim().max(120),
  url: zUrlOrEmpty,
  price: z.number().min(0).max(10_000_000),
  currency: z.enum(BID_CURRENCIES),
  days: z.number().int().min(1).max(365).nullable(),
  sentOn: zDayKey,
  status: z.enum(BID_STATUSES),
  followUpOn: zDayKey.nullable(),
  notes: z.string().max(3000),
});
export const BidCreateSchema = bidFields.partial().required({ title: true });
export const BidPatchSchema = bidFields.partial();
export type BidCreate = z.output<typeof BidCreateSchema>;
export type BidPatch = z.output<typeof BidPatchSchema>;

export interface BidSummary {
  waiting: number;
  silent: number;
  /** estimated net of the offers still waiting / chosen, in PLN (Useme only) */
  waitingNet: number;
  wonNet: number;
}

export const bidsContract = defineContract('bids', {
  list: query(z.object({ statuses: z.array(z.enum(BID_STATUSES)).max(5).optional() }).prefault({})).returns<Bid[]>(),
  summary: query(NoInput).returns<BidSummary>(),
  create: mutation(BidCreateSchema).returns<Bid>(),
  update: mutation(z.object({ id: zId, patch: BidPatchSchema })).returns<Bid>(),
  remove: mutation(z.object({ id: zId })).returns<void>(),
});
