import { z } from 'zod';
import { defineContract, mutation, NoInput, query } from '@shared/ipc';
import { zId, zTitle } from '@shared/schemas';

export const CATEGORIES = ['ai', 'mail', 'tools', 'domain', 'work', 'other'] as const;
export type Category = (typeof CATEGORIES)[number];

export interface MoneyItem {
  id: number;
  kind: 'expense' | 'income';
  name: string;
  amount: number;
  currency: string;
  period: 'month' | 'year' | 'once';
  startOn: string;
  priceChangeOn: string | null;
  after: number | null;
  endOn: string | null;
  category: Category;
  notes: string;
  /** the next charge from today, in the item's currency and in dollars */
  next: { on: string; amount: number; usd: number | null } | null;
  /** what it costs a month in dollars right now (a yearly item / 12, a one-off 0) */
  monthlyUsd: number | null;
}

export interface MonthTotal {
  key: string;
  expenseUsd: number;
  /** expense charges of the month already taken from the card (after ~2 a.m. of their day) */
  spentUsd: number;
  incomeUsd: number;
  /** paid client projects of the month, already in incomeUsd */
  projectsUsd: number;
  net: number;
  /** amounts that could not be converted (no rate) */
  unconverted: string[];
}

export interface ClaudeAccount {
  account: string;
  /** when the snapshot was written (an interactive session answered) */
  at: string | null;
  fiveHour: { pct: number; resetsAt: string } | null;
  week: { pct: number; resetsAt: string } | null;
}

export interface EngineUse {
  slot: number;
  name: string;
  model: string;
  enabled: boolean;
  today: { req: number; tokens: number };
  caps: { req: number; tokens: number };
  month: { req: number; tokens: number };
  resting: string | null;
  lastError: string;
}

/** One line of work over the last 30 days: what the agents spent on it and what came back. */
export interface DirectionUse {
  key: string;
  name: string;
  req: number;
  tokens: number;
  minutes: number;
  tasks: number;
  results: { label: string; value: number }[];
  /** tokens per main result (an answer, a chosen offer, a finished task); null while there is none */
  perResult: number | null;
  mainLabel: string;
}

export interface MoneySummary {
  today: string;
  rates: { pln: number | null; eur: number | null; onDate: string | null };
  month: MonthTotal;
  nextMonth: MonthTotal;
  /** every expense charge already taken since the first item, at today's rates */
  spentTotal: { from: string | null; usd: number; charges: number };
  items: MoneyItem[];
  upcoming: { on: string; name: string; amount: number; currency: string; usd: number | null }[];
  claude: ClaudeAccount[];
  engines: EngineUse[];
  directions: DirectionUse[];
}

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, { message: 'dayKey' });
const amount = z.number().min(0).max(1_000_000);

export const MoneyItemSchema = z.object({
  kind: z.enum(['expense', 'income']),
  name: zTitle,
  amount,
  currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/),
  period: z.enum(['month', 'year', 'once']),
  startOn: day,
  priceChangeOn: day.nullable(),
  after: amount.nullable(),
  endOn: day.nullable(),
  category: z.enum(CATEGORIES),
  notes: z.string().max(2000),
});
export type MoneyItemInput = z.output<typeof MoneyItemSchema>;

export const moneyContract = defineContract('money', {
  summary: query(NoInput).returns<MoneySummary>(),
  save: mutation(z.object({ id: zId.nullable(), item: MoneyItemSchema })).returns<MoneyItem>(),
  remove: mutation(z.object({ id: zId })).returns<void>(),
  /** Fetches today's NBP rates (USD, EUR … in PLN). */
  refreshRates: mutation(NoInput).returns<MoneySummary['rates']>(),
});
