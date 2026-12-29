import { z } from 'zod';
import type { DayKey } from '@shared/dates';
import { defineContract, mutation, NoInput, query } from '@shared/ipc';
import { zDayKey, zId, zTitle, zUrlOrEmpty } from '@shared/schemas';

export const BID_PLATFORMS = ['useme', 'fiverr', 'upwork', 'freelancer', 'pph', 'other'] as const;
export type BidPlatform = (typeof BID_PLATFORMS)[number];
export const BID_STATUSES = ['sent', 'chosen', 'won', 'lost', 'withdrawn'] as const;
export type BidStatus = (typeof BID_STATUSES)[number];
/** what came back from the client; '' = nothing yet */
export const BID_ANSWERS = ['', 'question', 'sample', 'refused'] as const;
export type BidAnswer = (typeof BID_ANSWERS)[number];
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
  /** the order on the board this offer answers (Заказы), when it is known */
  gigId: number | null;
  /** the day the client wrote back (a question, a talk), whether or not they chose us */
  repliedOn: DayKey | null;
  answer: BidAnswer;
  /** the client's words or reason, in short */
  answerWhy: string;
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
  gigId: zId.nullable(),
  repliedOn: zDayKey.nullable(),
  answer: z.enum(BID_ANSWERS),
  answerWhy: z.string().trim().max(400),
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

export interface BidOutcomeRow {
  key: string;
  /** offers sent (withdrawn ones do not count) */
  sent: number;
  /** the client wrote back, chose us or the job was done: the earliest sign the offer worked */
  replied: number;
  /** the client picked us, or the job was done */
  chosen: number;
  lost: number;
}

/** What the sent offers have produced so far; with a handful of them the numbers say little, but this is where it starts to show what works. */
export interface BidOutcomes {
  totals: { sent: number; replied: number; chosen: number; lost: number; waiting: number };
  byKind: BidOutcomeRow[];
  byPrice: BidOutcomeRow[];
  byPlatform: BidOutcomeRow[];
  /** by how many other offers the order already had when we looked (Useme shows it) */
  byCompetition: BidOutcomeRow[];
  /** by how fast after the order was posted our offer went out */
  bySpeed: BidOutcomeRow[];
  /** plain sentences drawn from the numbers above; only said when there are enough offers behind them */
  insights: string[];
}

/** Why a waiting offer became «отказ»: its order was taken down, its listing ran out, or the client closed it early. */
export type ClosedReason = 'removed' | 'expired' | 'closed';

/** What a look at the orders of waiting offers found. */
export interface ClosedCheck {
  checked: number;
  failed: number;
  closed: { id: number; title: string; reason: ClosedReason }[];
  /** orders seen closed for the first time: their offers become «отказ» when the next look, hours later, sees the same */
  pending: number;
  /** Useme (Cloudflare) refused the pages, so the look stopped early instead of knocking again */
  stopped: boolean;
  /** Useme showed Cloudflare's browser check: only a person's browser gets in, so the look waits a day (not an error) */
  walled: boolean;
  /** nearly every order looked closed at once: more likely Useme changed its page, so nothing was marked */
  suspicious: boolean;
}

/** An offer as it was before its order's closing was written down: enough to put it back. */
export interface ClosedUndo {
  id: number;
  notes: string;
  followUpOn: DayKey | null;
}

/** What a pasted page of Useme's own notices («Zlecenie … zostało zamknięte») changed. */
export interface NoticesResult {
  /** closings found in the pasted text */
  notices: number;
  closed: { id: number; title: string }[];
  /** closings of offers that were already finished */
  known: number;
  /** closings that belong to no single waiting offer: the client renamed the order, or two offers share the title */
  unknown: string[];
  undo: ClosedUndo[];
}

export const zClosedUndo = z.array(z.object({ id: zId, notes: z.string().max(3000), followUpOn: zDayKey.nullable() })).min(1).max(200);

export const bidsContract = defineContract('bids', {
  list: query(z.object({ statuses: z.array(z.enum(BID_STATUSES)).max(5).optional() }).prefault({})).returns<Bid[]>(),
  summary: query(NoInput).returns<BidSummary>(),
  outcomes: query(NoInput).returns<BidOutcomes>(),
  /** Opens the public page of every waiting Useme offer and marks the ones whose order is gone, has run out, or was closed by the client. */
  checkClosed: mutation(NoInput).returns<ClosedCheck>(),
  /** Reads the notifications page the owner copied from his Useme account and marks the offers whose orders it says are closed. */
  closeByNotices: mutation(z.object({ pasted: z.string().min(1).max(2_000_000) })).returns<NoticesResult>(),
  /** Puts the offers closed by a paste back to waiting. */
  reopen: mutation(z.object({ undo: zClosedUndo })).returns<number>(),
  create: mutation(BidCreateSchema).returns<Bid>(),
  update: mutation(z.object({ id: zId, patch: BidPatchSchema })).returns<Bid>(),
  remove: mutation(z.object({ id: zId })).returns<void>(),
});
